// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
//! Looks after one application: waits for it to play, takes its sound over, lets go when anything goes wrong.

use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender, channel};
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use feneq_dsp::{Processor, Program};
use rtrb::{Producer, RingBuffer};

use crate::capture::Capture;
use crate::error::{EngineError, Result};
use crate::journal::Journal;
use crate::places::{Group, Place, Seat, groups};
use crate::processes::Processes;
use crate::render::{Live, Render};
use crate::sessions::{self, Arrivals, Session, Volume};
use crate::tap::Snapshot;
use crate::thread::{Priority, Thread, hurry};
use crate::undo::{Undo, is_ducked};

const TICK: Duration = Duration::from_millis(15);
const SCAN: Duration = Duration::from_millis(200);
const RETRY: Duration = Duration::from_secs(2);
/// The answer will not change soon, and every attempt mutes the application for a moment.
const RETRY_UNRECORDABLE: Duration = Duration::from_secs(60);
/// Recording lags behind the loudness meter by about 60 ms.
const DEAF_AFTER: Duration = Duration::from_millis(1500);
/// A paused application gets its volume back after this long: if it is closed later, Windows
/// remembers the right volume.
const IDLE_RELEASE: Duration = Duration::from_secs(30);

#[derive(Clone, Debug, PartialEq)]
pub enum StreamState {
    /// The application is closed or silent.
    Waiting,
    Playing,
    /// Sound goes past us unchanged. A new attempt follows shortly.
    Failed(Trouble),
}

#[derive(Clone, Debug, PartialEq)]
pub enum Trouble {
    /// Windows gives us silence, or nothing usable, in place of the application's sound.
    Unrecordable,
    /// The application plays on two outputs at once. Both are recorded as one sound.
    TwoOutputs,
    /// The application has started another program, named here, and both play. They are recorded as one sound.
    Mixed(String),
    /// The output device is stuck or has gone.
    Device,
    Other(String),
}

impl From<&EngineError> for Trouble {
    fn from(error: &EngineError) -> Self {
        match error {
            EngineError::Unrecordable => Self::Unrecordable,
            EngineError::DeviceStalled => Self::Device,
            other => Self::Other(other.to_string()),
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Status {
    pub state: StreamState,
    /// How far above full scale the sound went since the last call, dB.
    pub over_db: f64,
    /// Times the sound ran out since the start.
    pub starved: u64,
}

pub(crate) fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    // Every value behind these locks stays valid between statements, so a panic elsewhere does not spoil it.
    mutex.lock().unwrap_or_else(|e| e.into_inner())
}

/// What the outside sees of the application's thread.
struct Shared {
    state: Mutex<StreamState>,
    /// One for each recording; the one worth drawing comes first.
    lives: Mutex<Vec<Arc<Live>>>,
}

pub(crate) struct Worker {
    /// Dropping it is the order to stop.
    programs: Option<Sender<Program>>,
    shared: Arc<Shared>,
    thread: Option<JoinHandle<()>>,
}

impl Worker {
    pub fn start(app: String, program: Program, journal: Arc<Mutex<Journal>>) -> Result<Self> {
        let (programs, orders) = channel();
        let shared = Arc::new(Shared { state: Mutex::new(StreamState::Waiting), lives: Mutex::default() });
        let mut job = Job { app, program, journal, shared: shared.clone(), streams: vec![], blocked: vec![], idle: vec![] };
        let thread = std::thread::Builder::new()
            .name("feneq-app".into())
            .spawn(move || job.run(&orders))
            .map_err(EngineError::Thread)?;
        Ok(Self { programs: Some(programs), shared, thread: Some(thread) })
    }

    /// False: the thread has crashed, and only a new worker can help.
    #[must_use]
    pub fn set(&self, program: Program) -> bool {
        self.programs.as_ref().is_some_and(|p| p.send(program).is_ok())
    }

    pub fn sound(&self, out: &mut [f32]) -> Option<Snapshot> {
        lock(&self.shared.lives).first().map(|live| live.tap.latest(out))
    }

    pub fn state(&self) -> StreamState {
        if self.thread.as_ref().is_none_or(JoinHandle::is_finished) {
            return StreamState::Failed(Trouble::Other("internal error".into()));
        }
        lock(&self.shared.state).clone()
    }

    pub fn status(&self) -> Status {
        let lives = lock(&self.shared.lives);
        let loudest = lives.iter().map(|live| f32::from_bits(live.loudest.swap(0, Ordering::Relaxed))).fold(0.0, f32::max);
        Status {
            state: self.state(),
            over_db: if loudest > 1.0 { 20.0 * f64::from(loudest).log10() } else { 0.0 },
            starved: lives.iter().map(|live| live.starved.load(Ordering::Relaxed)).sum(),
        }
    }
}

impl Drop for Worker {
    /// Returns after the application has its volume back.
    fn drop(&mut self) {
        self.programs = None;
        if self.thread.take().is_some_and(|t| t.join().is_err()) {
            log::error!("an application thread crashed");
        }
    }
}

struct Job {
    app: String,
    program: Program,
    journal: Arc<Mutex<Journal>>,
    shared: Arc<Shared>,
    streams: Vec<Stream>,
    /// Failed a moment ago; the next attempt has to wait.
    blocked: Vec<Block>,
    /// Open, but not playing. Watched closely: until we notice, the original is heard.
    idle: Vec<Session>,
}

struct Block {
    place: Place,
    trouble: Trouble,
    until: Instant,
}

impl Job {
    fn run(&mut self, orders: &Receiver<Program>) {
        hurry();
        if let Err(error) = sessions::com() {
            self.report(StreamState::Failed((&error).into()));
            return;
        }
        let mut next_scan = Instant::now();
        loop {
            match orders.recv_timeout(TICK) {
                Ok(program) => {
                    self.program = orders.try_iter().last().unwrap_or(program);
                    for stream in &mut self.streams {
                        stream.pending = Some(self.program);
                    }
                }
                Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => {
                    self.streams.clear();
                    return;
                }
            }
            self.tick();
            let now = Instant::now();
            if now >= next_scan || self.idle.iter().any(Session::plays) || self.streams.iter().any(Stream::has_arrivals) {
                next_scan = now + SCAN;
                if let Err(error) = self.scan() {
                    log::warn!("{}: {error}", self.app);
                    self.idle.clear();
                    self.report(StreamState::Failed((&error).into()));
                    next_scan = now + RETRY;
                }
            }
        }
    }

    fn report(&self, state: StreamState) {
        *lock(&self.shared.state) = state;
    }

    fn tick(&mut self) {
        let mut failed = vec![];
        self.streams.retain_mut(|stream| match stream.tick() {
            Ok(()) => true,
            Err(error) => {
                failed.push((stream.place.clone(), error));
                false // gives the volume back
            }
        });
        for (place, error) in failed {
            self.block(place, &error);
            self.report(StreamState::Failed((&error).into()));
        }
    }

    fn block(&mut self, place: Place, error: &EngineError) {
        log::warn!("{}: {error}", self.app);
        let wait = if matches!(error, EngineError::Unrecordable) { RETRY_UNRECORDABLE } else { RETRY };
        self.blocked.push(Block { place, trouble: error.into(), until: Instant::now() + wait });
    }

    /// Compares what plays now with what is processed, and brings the second in line with the first.
    fn scan(&mut self) -> Result<()> {
        self.streams.iter_mut().for_each(Stream::before_listing);
        let processes = Processes::now()?;
        let sessions = sessions::all()?;
        let seats: Vec<Seat> = sessions.iter().map(|s| s.seat.clone()).collect();
        let groups = groups(&self.app, &seats, &processes);
        let mut sessions: Vec<Option<Session>> = sessions.into_iter().map(Some).collect();

        self.idle.clear();
        // Closed applications go first: their sessions may now belong to another group.
        self.streams.retain(|stream| groups.iter().any(|g| g.place == stream.place));
        self.blocked.retain(|b| b.until > Instant::now() && groups.iter().any(|g| g.place == b.place));
        let mut trouble = None;
        for Group { place, members, trouble: why } in groups {
            let members: Vec<Session> = members.into_iter().filter_map(|i| sessions[i].take()).collect();
            let playing = members.iter().any(|s| s.seat.active);
            let running = self.streams.iter().position(|s| s.place == place);
            if let Some(why) = why.filter(|_| playing) {
                running.map(|i| self.streams.remove(i));
                self.leave(members);
                trouble = trouble.or(Some(why));
            } else if let Some(i) = running {
                match self.streams[i].adopt(members) {
                    Ok(true) => {}
                    // Paused for long: the next scan finds it among the idle ones.
                    Ok(false) => drop(self.streams.remove(i)),
                    Err(error) => {
                        drop(self.streams.remove(i));
                        self.block(place, &error);
                    }
                }
            } else if playing && !self.blocked.iter().any(|b| b.place == place) {
                match Stream::start(place.clone(), self.program, self.journal.clone(), members) {
                    Ok(stream) => self.streams.push(stream),
                    Err(error) => self.block(place, &error),
                }
            } else {
                self.leave(members);
            }
        }
        self.publish(trouble.or_else(|| self.blocked.first().map(|b| b.trouble.clone())));
        Ok(())
    }

    /// Nothing holds these down now, so nothing may keep them turned down: a copy opened after another
    /// one was closed starts with the volume Windows has remembered.
    fn leave(&mut self, members: Vec<Session>) {
        let journal = lock(&self.journal);
        members.iter().for_each(|session| sessions::release_left_down(session, &journal));
        self.idle.extend(members.into_iter().filter(|s| !s.seat.active));
    }

    fn publish(&mut self, trouble: Option<Trouble>) {
        self.report(match trouble {
            Some(trouble) => StreamState::Failed(trouble),
            None if self.streams.is_empty() => StreamState::Waiting,
            None => StreamState::Playing,
        });
        // The picture stays with one stream until that falls silent and another does not.
        if self.streams.first().is_some_and(|s| !s.audible())
            && let Some(loud) = self.streams.iter().position(Stream::audible)
        {
            self.streams.swap(0, loud);
        }
        *lock(&self.shared.lives) = self.streams.iter().map(|s| s.live.clone()).collect();
    }
}

/// Notices that an application plays, but Windows gives us silence. While it is turned down, that
/// would mean no sound at all.
#[derive(Default)]
struct Deafness(Option<Instant>);

impl Deafness {
    fn check(&mut self, playing: bool, recorded: bool, now: Instant) -> bool {
        if recorded || !playing {
            self.0 = None;
        }
        // Quiet moments in between do not count: only sound that we should have heard does.
        playing && !recorded && now.duration_since(*self.0.get_or_insert(now)) > DEAF_AFTER
    }
}

/// A session we have turned down, and the volume its owner wants.
struct Held {
    session: Session,
    original: f32,
}

/// One recording and its playback. Dropping it gives every volume back.
struct Stream {
    place: Place,
    held: Vec<Held>,
    journal: Arc<Mutex<Journal>>,
    live: Arc<Live>,
    /// Volumes the recording thread checks before it amplifies anything.
    ducked: Arc<Mutex<Vec<Volume>>>,
    /// Somebody raised a volume and we have turned it down again. The sound of that moment is still on
    /// its way to us, though the volume already looks right.
    raised: Arc<AtomicBool>,
    arrivals: Arc<Newcomers>,
    /// How many had arrived when the current list of sessions was requested.
    listed: u32,
    _notifications: Arrivals,
    programs: Producer<Program>,
    pending: Option<Program>,
    last_active: Instant,
    deafness: Deafness,
    render: Thread,
    capture: Thread,
}

/// Sessions that Windows has created inside the recording, and how many of them have been turned down.
#[derive(Default)]
struct Newcomers {
    arrived: Arc<AtomicU32>,
    adopted: AtomicU32,
}

impl Newcomers {
    fn any(&self) -> bool {
        self.arrived.load(Ordering::Acquire) != self.adopted.load(Ordering::Acquire)
    }
}

impl Stream {
    fn start(place: Place, program: Program, journal: Arc<Mutex<Journal>>, sessions: Vec<Session>) -> Result<Self> {
        let live = Arc::new(Live::default());
        let (mut sound_in, sound_out) = RingBuffer::new(1 << 16);
        let (programs, program_queue) = RingBuffer::new(8);
        let (output, played) = (place.device.clone(), live.clone());
        let (render, sample_rate) = Thread::start("feneq-play", move |ready, stop| {
            let render = Render::open(&output)?;
            ready(render.sample_rate);
            let processor = Processor::new(&program, render.sample_rate as f64);
            render.run(processor, sound_out, program_queue, &played, stop)
        })?;
        let ducked = Arc::new(Mutex::new(vec![]));
        let arrivals = Arc::new(Newcomers::default());
        let notifications = Arrivals::watch(&place.device, place.root, arrivals.arrived.clone())?;
        let raised = Arc::new(AtomicBool::new(false));
        let (root, heard, volumes, newcomers, was_raised) = (place.root, live.clone(), ducked.clone(), arrivals.clone(), raised.clone());
        let (capture, ()) = Thread::start("feneq-record", move |ready, stop| {
            let capture = Capture::open(root, sample_rate)?;
            ready(());
            let _priority = Priority::raise();
            let mut undo = Undo::new(sample_rate as f32);
            capture.run(stop, |packet| {
                let safe = !was_raised.swap(false, Ordering::AcqRel) && !newcomers.any() && all_ducked(&volumes);
                undo.run(packet, safe);
                if packet.iter().any(|sample| *sample != [0.0; 2]) {
                    heard.recorded.store(true, Ordering::Relaxed);
                }
                for sample in packet {
                    // Full only if playing has stalled; the player catches up by skipping anyway.
                    let _ = sound_in.push(*sample);
                }
            })
        })?;
        let mut stream = Self {
            place,
            held: vec![],
            journal,
            live,
            ducked,
            raised,
            arrivals,
            listed: 0,
            _notifications: notifications,
            programs,
            pending: None,
            last_active: Instant::now(),
            deafness: Deafness::default(),
            render,
            capture,
        };
        // Both threads run, but play silence until the application is turned down.
        stream.adopt(sessions)?;
        Ok(stream)
    }

    fn has_arrivals(&self) -> bool {
        self.arrivals.any()
    }

    fn before_listing(&mut self) {
        self.listed = self.arrivals.arrived.load(Ordering::Acquire);
    }

    fn tick(&mut self) -> Result<()> {
        if let Some(program) = self.pending.take() {
            // A full queue means the player is busy; try again on the next tick.
            self.pending = self.programs.push(program).err().map(|rtrb::PushError::Full(p)| p);
        }
        for thread in [&mut self.render, &mut self.capture] {
            if thread.ended() {
                thread.join()?;
                return Err(EngineError::DeviceStalled);
            }
        }
        self.hold_volume()?;
        let recorded = self.live.recorded.swap(false, Ordering::Relaxed);
        if self.deafness.check(self.audible(), recorded, Instant::now()) { Err(EngineError::Unrecordable) } else { Ok(()) }
    }

    fn audible(&self) -> bool {
        self.held.iter().any(|h| h.session.meter.level() > 0.001 && !h.session.volume.muted())
    }

    /// Takes over the current list of sessions. False: the application has been paused for long.
    fn adopt(&mut self, sessions: Vec<Session>) -> Result<bool> {
        if sessions.iter().any(|s| s.seat.active) {
            self.last_active = Instant::now();
        }
        if self.last_active.elapsed() > IDLE_RELEASE {
            return Ok(false);
        }
        let before = std::mem::take(&mut self.held);
        {
            let journal = lock(&self.journal);
            for session in sessions {
                // An unreadable session has just closed.
                let Ok(now) = session.volume.get() else { continue };
                let known = before.iter().find(|h| h.session.seat.same_as(&session.seat)).map(|h| h.original);
                let original = if is_ducked(now) { known.unwrap_or_else(|| sessions::original(&session.seat.key, &journal)) } else { now };
                self.held.push(Held { session, original });
            }
        }
        // The first one decides the volume of our output.
        self.held.sort_by_key(|h| !h.session.seat.active);
        *lock(&self.ducked) = self.held.iter().map(|h| h.session.volume.clone()).collect();
        self.hold_volume()?;
        self.arrivals.adopted.store(self.listed, Ordering::Release);
        Ok(true)
    }

    /// Turns down whatever is not. If someone has moved the slider in the Windows mixer, that is their new volume.
    fn hold_volume(&mut self) -> Result<()> {
        for held in &mut self.held {
            // An unreadable session has just closed; the next scan removes it.
            if let Ok(now) = held.session.volume.get()
                && !is_ducked(now)
            {
                held.original = now;
                // Before turning down: afterwards the recording thread could look in between.
                self.raised.store(true, Ordering::Release);
                sessions::duck(&held.session, now, &mut lock(&self.journal))?;
            }
        }
        if let Some(first) = self.held.first() {
            self.live.set_user_volume(first.original);
        }
        Ok(())
    }
}

impl Drop for Stream {
    /// Fades our copy out, then gives the volumes back.
    fn drop(&mut self) {
        if let Err(error) = self.render.join() {
            log::warn!("while stopping: {error}");
        }
        for Held { session, original } in &self.held {
            if let Err(error) = sessions::release(session, *original) {
                // Stays in the journal; retried when the application shows up again.
                log::warn!("could not give the volume back yet: {error}");
            }
        }
    }
}

fn all_ducked(volumes: &Mutex<Vec<Volume>>) -> bool {
    let volumes = lock(volumes);
    // A session that cannot be read has just closed. Treat it as unsafe until the list is refreshed.
    !volumes.is_empty() && volumes.iter().all(|v| v.get().is_ok_and(is_ducked))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn deafness_is_noticed_only_while_the_application_really_plays() {
        let start = Instant::now();
        let run = |events: &dyn Fn(u64) -> (bool, bool)| {
            let mut deafness = Deafness::default();
            (0..300).position(|i| {
                let (playing, recorded) = events(i);
                deafness.check(playing, recorded, start + TICK * i as u32)
            })
        };
        assert_eq!(run(&|_| (true, false)), Some(101)); // 1.5 s
        assert_eq!(run(&|_| (true, true)), None);
        assert_eq!(run(&|_| (false, false)), None);
        assert_eq!(run(&|i| (true, i % 90 == 0)), None);
        assert_eq!(run(&|i| (i % 90 != 0, false)), None);
    }
}
