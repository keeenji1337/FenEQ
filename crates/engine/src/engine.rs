// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::mpsc::{RecvTimeoutError, Sender, channel};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use feneq_dsp::Program;
use serde::{Deserialize, Serialize};

use crate::error::{EngineError, Result};
use crate::journal::Journal;
use crate::places::{Seat, groups};
use crate::processes::{self, Processes};
use crate::capture::Capture;
use crate::listeners::{Ear, Listeners};
use crate::sessions::{self, Meter, Volume};
use crate::tap::{Snapshot, Tap};
use crate::thread::Thread;
use crate::worker::{Status, StreamState, Worker, lock};

/// Loudness is refreshed this often, the list of applications every few times.
const TICK: Duration = Duration::from_millis(50);
const TICKS_PER_SCAN: u32 = 6;
/// Enough for a picture; nobody hears this recording.
const PREVIEW_RATE: usize = 48_000;
const CREATE_NO_WINDOW: u32 = 0x0800_0000;
/// A guard that cannot live must not be started three times a second.
const GUARD_AGAIN: Duration = Duration::from_secs(5);

/// An application, by the name of its executable in lower case. Full paths change with every update of
/// programs like Discord, and settings must survive that.
#[derive(Clone, Debug, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(from = "String")]
pub struct AppId(String);

impl From<String> for AppId {
    fn from(name: String) -> Self {
        Self(name.to_lowercase())
    }
}

impl From<&str> for AppId {
    fn from(name: &str) -> Self {
        Self(name.to_lowercase())
    }
}

impl std::fmt::Display for AppId {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

/// An application that has opened a sound output.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct AudioApp {
    pub id: AppId,
    /// "Google Chrome" rather than "chrome.exe", if the program says so.
    pub title: Option<String>,
    /// Holds a sound stream open, even if it is silent at the moment. One that only listens to the others does not count.
    pub playing: bool,
    /// Loudest sample of its own right now, 0 to 1.
    pub level: f32,
}

pub struct Options {
    /// Where the volume journal lives.
    pub data_dir: PathBuf,
    /// Starts a process that calls [`guard`]. The folder is added as the last argument.
    pub guard: Command,
}

pub struct Engine {
    workers: Mutex<HashMap<AppId, Worker>>,
    journal: Arc<Mutex<Journal>>,
    apps: Arc<Mutex<Vec<AudioApp>>>,
    files: Arc<Mutex<HashMap<AppId, PathBuf>>>,
    enabled: Arc<Mutex<Vec<AppId>>>,
    preview: Arc<Mutex<Preview>>,
    guard: Arc<Mutex<Guard>>,
    /// Dropping it stops the watcher.
    watching: Option<Sender<()>>,
    watcher: Option<JoinHandle<()>>,
}

impl Engine {
    pub fn start(options: Options) -> Result<Self> {
        let journal = Arc::new(Mutex::new(Journal::acquire(&options.data_dir, Duration::from_secs(3))?));
        // Without the guard a crash could leave an application silent, so no guard means no engine.
        let guard = Arc::new(Mutex::new(Guard::start(options)?));

        let apps = Arc::new(Mutex::new(vec![]));
        let files = Arc::new(Mutex::new(HashMap::new()));
        let enabled = Arc::new(Mutex::new(vec![]));
        let (watching, stopped) = channel::<()>();
        let preview = Arc::new(Mutex::new(Preview::default()));
        let mut watch = Watch {
            apps: apps.clone(),
            files: files.clone(),
            enabled: enabled.clone(),
            journal: journal.clone(),
            preview: preview.clone(),
            guard: guard.clone(),
            gauges: vec![],
            listeners: Listeners::default(),
            titles: HashMap::new(),
            recorder: None,
        };
        let watcher = std::thread::Builder::new()
            .name("feneq-watch".into())
            .spawn(move || {
                if let Err(error) = sessions::com() {
                    log::error!("cannot watch applications: {error}");
                    return;
                }
                for tick in 0u32.. {
                    if tick.is_multiple_of(TICKS_PER_SCAN)
                        && let Err(error) = watch.scan()
                    {
                        log::warn!("cannot list applications: {error}");
                    }
                    watch.measure();
                    if stopped.recv_timeout(TICK) != Err(RecvTimeoutError::Timeout) {
                        return;
                    }
                }
            })
            .map_err(EngineError::Thread)?;
        Ok(Self { workers: Mutex::default(), journal, apps, files, enabled, preview, guard, watching: Some(watching), watcher: Some(watcher) })
    }

    /// Applications in the Windows volume mixer, refreshed about three times a second.
    pub fn apps(&self) -> Vec<AudioApp> {
        lock(&self.apps).clone()
    }

    /// Remembers where a program lies. It may never have made a sound, or even been started.
    pub fn meet(&self, app: AppId, file: PathBuf) {
        lock(&self.files).insert(app, file);
    }

    /// The program file of an application that has been in the mixer since we started, or was met.
    pub fn file(&self, app: &AppId) -> Option<PathBuf> {
        lock(&self.files).get(app).cloned()
    }

    /// Starts processing the application, or changes its sound if it is processed already.
    pub fn enable(&self, app: &AppId, program: Program) -> Result<()> {
        let mut workers = lock(&self.workers);
        if workers.get(app).is_some_and(|worker| worker.set(program)) {
            return Ok(());
        }
        // Either new, or its thread has crashed. A crashed one goes first, together with what it held.
        workers.remove(app);
        {
            let mut enabled = lock(&self.enabled);
            if !enabled.contains(app) {
                enabled.push(app.clone());
            }
        }
        match Worker::start(app.0.clone(), program, self.journal.clone()) {
            Ok(worker) => {
                workers.insert(app.clone(), worker);
                Ok(())
            }
            Err(error) => {
                lock(&self.enabled).retain(|a| a != app);
                Err(error)
            }
        }
    }

    /// Returns once the application sounds as it did before.
    pub fn disable(&self, app: &AppId) {
        // Taken out first: other applications must not wait while this one fades out.
        let worker = lock(&self.workers).remove(app);
        drop(worker);
        lock(&self.enabled).retain(|a| a != app);
        self.finish("the guard will finish the journal");
    }

    /// Leaves nothing turned down that is not processed, open or closed.
    fn finish(&self, otherwise: &str) {
        let enabled = lock(&self.enabled);
        let mut journal = lock(&self.journal);
        if journal.is_empty() {
            return;
        }
        let mut work = || {
            sessions::com()?;
            sessions::forget_returned(&sessions::all()?, &mut journal)?;
            sessions::correct_closed(&mut journal, |name| enabled.contains(&name.into()))
        };
        if let Err(error) = work() {
            log::warn!("{otherwise}: {error}");
        }
    }

    /// Chooses the application whose original sound [`Engine::sound`] should return while it is not processed.
    pub fn preview(&self, app: Option<&AppId>) {
        let mut preview = lock(&self.preview);
        if preview.app.as_ref() != app {
            *preview = Preview { app: app.cloned(), tap: Arc::default() };
        }
    }

    /// The newest samples the listener hears from the application, for drawing. At most 16 384.
    pub fn sound(&self, app: &AppId, out: &mut [f32]) -> Option<Snapshot> {
        if let Some(worker) = lock(&self.workers).get(app) {
            return worker.sound(out);
        }
        let preview = lock(&self.preview);
        (preview.app.as_ref() == Some(app)).then(|| preview.tap.latest(out))
    }

    /// `None` if the application is not processed.
    pub fn state(&self, app: &AppId) -> Option<StreamState> {
        lock(&self.workers).get(app).map(Worker::state)
    }

    /// The same with measurements, which start anew with every call.
    pub fn status(&self, app: &AppId) -> Option<Status> {
        lock(&self.workers).get(app).map(Worker::status)
    }
}

impl Drop for Engine {
    fn drop(&mut self) {
        lock(&self.workers).clear();
        self.watching = None;
        if self.watcher.take().is_some_and(|w| w.join().is_err()) {
            log::error!("the watching thread crashed");
        }
        lock(&self.enabled).clear();
        self.finish("the guard will finish the journal");
    }
}

struct Guard {
    command: Command,
    process: Child,
    started: Instant,
}

impl Guard {
    fn start(Options { data_dir, guard: mut command }: Options) -> Result<Self> {
        use std::os::windows::process::CommandExt;
        command.arg(data_dir).creation_flags(CREATE_NO_WINDOW).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
        let process = command.spawn().map_err(EngineError::Guard)?;
        Ok(Self { command, process, started: Instant::now() })
    }

    /// While the engine lives, the guard only waits. If it has gone, something has killed it.
    fn check(&mut self) {
        if self.started.elapsed() < GUARD_AGAIN || matches!(self.process.try_wait(), Ok(None)) {
            return;
        }
        log::warn!("the volume guard has gone, starting another");
        self.started = Instant::now();
        match self.command.spawn() {
            Ok(process) => self.process = process,
            Err(error) => log::error!("no volume guard: {error}"),
        }
    }
}

#[derive(Default)]
struct Preview {
    app: Option<AppId>,
    tap: Arc<Tap>,
}

/// State of the watching thread.
struct Watch {
    apps: Arc<Mutex<Vec<AudioApp>>>,
    files: Arc<Mutex<HashMap<AppId, PathBuf>>>,
    enabled: Arc<Mutex<Vec<AppId>>>,
    journal: Arc<Mutex<Journal>>,
    preview: Arc<Mutex<Preview>>,
    guard: Arc<Mutex<Guard>>,
    gauges: Vec<Gauge>,
    listeners: Listeners,
    /// By process, because reading a name means reading the program's file.
    titles: HashMap<u32, Option<String>>,
    recorder: Option<Recorder>,
}

/// What one session shows of its loudness.
struct Gauge {
    app: AppId,
    pid: u32,
    /// Recorded to learn whose sound it is. Where several processes play through one session, that with all of them.
    root: u32,
    meter: Meter,
    volume: Volume,
}

impl Gauge {
    /// A recording of an application turned down to nothing is empty, whether it plays or not.
    fn ear(&self) -> Option<Ear> {
        let silenced = self.volume.muted() || self.volume.get().is_ok_and(|volume| volume == 0.0);
        if silenced { None } else { Ear::open(self.root, PREVIEW_RATE) }
    }
}

struct Recorder {
    app: AppId,
    root: u32,
    tap: Arc<Tap>,
    thread: Thread,
}

impl Watch {
    /// Lists applications and gives the volume back to those left turned down that nobody processes now.
    fn scan(&mut self) -> Result<()> {
        lock(&self.guard).check();
        let processes = Processes::now()?;
        let sessions = sessions::all()?;
        {
            // Held to the end, so that nobody starts processing an application we are returning.
            let enabled = lock(&self.enabled);
            let mut journal = lock(&self.journal);
            for session in &sessions {
                if !processes.name(session.seat.pid).is_some_and(|name| enabled.contains(&name.into())) {
                    sessions::release_left_down(session, &journal);
                }
            }
            if let Err(error) = sessions::forget_returned(&sessions, &mut journal) {
                log::warn!("the volume journal was not cleaned, will try again: {error}");
            }
        }
        self.record(&sessions, &processes);
        let mut found: BTreeMap<AppId, AudioApp> = BTreeMap::new();
        self.gauges.clear();
        self.titles.retain(|pid, _| processes.name(*pid).is_some());
        self.listeners.keep(|pid| processes.name(pid).is_some());
        for session in sessions {
            let Seat { pid, active, .. } = session.seat;
            let Some(name) = processes.name(pid) else { continue };
            let id = AppId::from(name);
            let title = self.titles.entry(pid).or_insert_with(|| {
                let path = processes::path(pid)?;
                let title = processes::title(&path);
                // The latest one: an update may have moved the program to another folder.
                lock(&self.files).insert(id.clone(), path.into());
                title
            });
            let app = found.entry(id.clone()).or_insert_with(|| AudioApp { id: id.clone(), title: None, playing: false, level: 0.0 });
            app.title = app.title.take().or_else(|| title.clone());
            app.playing |= active && !self.listeners.only_listens(pid);
            self.gauges.push(Gauge { app: id, pid, root: session.seat.source(&processes), meter: session.meter, volume: session.volume });
        }
        *lock(&self.apps) = found.into_values().collect();
        Ok(())
    }

    fn measure(&mut self) {
        // The loudest session speaks for its process.
        let mut loudest: BTreeMap<u32, (&Gauge, f32)> = BTreeMap::new();
        for gauge in &self.gauges {
            let level = gauge.meter.level();
            let known = loudest.entry(gauge.pid).or_insert((gauge, level));
            if level > known.1 {
                *known = (gauge, level);
            }
        }
        let mut levels = loudest.iter().map(|(pid, (_, level))| (*pid, *level)).collect();
        self.listeners.own(&mut levels, Instant::now(), |pid| loudest[&pid].0.ear());
        for app in lock(&self.apps).iter_mut() {
            let mine = loudest.iter().filter(|(_, (gauge, _))| gauge.app == app.id);
            app.level = mine.map(|(pid, _)| levels[pid]).fold(0.0, f32::max);
        }
    }

    /// Keeps recording the application chosen for preview, if it plays and is not processed.
    fn record(&mut self, sessions: &[sessions::Session], processes: &Processes) {
        let playing = |app: &AppId| {
            let seats: Vec<Seat> = sessions.iter().map(|s| s.seat.clone()).collect();
            let group = groups(&app.0, &seats, processes).into_iter().find(|g| g.members.iter().any(|i| seats[*i].active));
            group.map(|g| g.place.root)
        };
        let (wanted, tap) = {
            let preview = lock(&self.preview);
            let app = preview.app.clone().filter(|app| !lock(&self.enabled).contains(app));
            (app.and_then(|app| playing(&app).map(|root| (app, root))), preview.tap.clone())
        };
        let running = self.recorder.as_ref().filter(|r| !r.thread.ended() && Arc::ptr_eq(&r.tap, &tap));
        if running.map(|r| (r.app.clone(), r.root)) == wanted {
            return;
        }
        self.recorder = None;
        let Some((app, root)) = wanted else { return };
        tap.set_rate(PREVIEW_RATE);
        let sink = tap.clone();
        let started = Thread::start("feneq-preview", move |ready, stop| {
            let capture = Capture::open(root, PREVIEW_RATE)?;
            ready(());
            capture.run(stop, |packet| sink.write(packet))
        });
        match started {
            Ok((thread, ())) => self.recorder = Some(Recorder { app, root, tap, thread }),
            Err(error) => log::warn!("no picture for {app}: {error}"),
        }
    }
}

/// Body of the guard process. Sleeps until the engine exits, then returns every volume it left turned
/// down. If Windows does not let the volume of a closed application be corrected, it gets it when it is
/// opened again, so this can take long.
pub fn guard(data_dir: &Path) -> Result<()> {
    sessions::com()?;
    // If this fails, the engine is alive and starts another guard.
    let mut journal = Some(Journal::inherit(data_dir)?);
    let mut last_error = String::new();
    loop {
        if let Some(mut journal) = journal.take() {
            let round = release_all(&mut journal);
            if journal.is_empty() {
                return Ok(());
            }
            complain(round, &mut last_error);
        }
        std::thread::sleep(Duration::from_secs(1));
        journal = match Journal::acquire(data_dir, Duration::ZERO) {
            Ok(journal) => Some(journal),
            // A new engine has started. It has its own guard.
            Err(EngineError::AlreadyRunning) => return Ok(()),
            // An antivirus or a backup may hold the file for a moment; volumes are still waiting.
            Err(error) => {
                complain(Err(error), &mut last_error);
                None
            }
        };
    }
}

/// The same at once, for the time when neither the engine nor the guard will run again. `false` if Windows
/// did not let some closed application be corrected.
pub fn give_back(data_dir: &Path, patience: Duration) -> Result<bool> {
    sessions::com()?;
    let start = Instant::now();
    let mut journal = Journal::acquire(data_dir, patience)?;
    loop {
        let round = release_all(&mut journal);
        if journal.is_empty() {
            return Ok(true);
        }
        if start.elapsed() > patience {
            let left: Vec<_> = journal.records().iter().map(|(key, _)| crate::store::program(key).unwrap_or_else(|| key.clone())).collect();
            log::warn!("still turned down: {}", left.join(", "));
            return round.map(|()| false);
        }
        std::thread::sleep(Duration::from_millis(200));
    }
}

fn release_all(journal: &mut Journal) -> Result<()> {
    let found = sessions::all()?;
    // One stubborn application must not keep the others waiting.
    let released = found.iter().map(|session| sessions::release(session, sessions::original(&session.seat.key, journal))).fold(Ok(()), Result::and);
    sessions::forget_returned(&found, journal)?;
    sessions::correct_closed(journal, |_| false)?;
    released
}

/// The guard may run for days, so the same trouble is written down once.
fn complain(result: Result<()>, last: &mut String) {
    let text = result.err().map(|e| e.to_string()).unwrap_or_default();
    if !text.is_empty() && text != *last {
        log::warn!("guard, will try again: {text}");
    }
    *last = text;
}

/// For the test bench only.
#[doc(hidden)]
pub mod testing {
    use super::*;

    /// Process number of the guard.
    pub fn guard_of(engine: &Engine) -> u32 {
        lock(&engine.guard).process.id()
    }
    pub fn volumes(app: &AppId) -> Result<Vec<f32>> {
        each(app, |s| s.volume.get())
    }
    /// Loudness as Windows itself shows it in the mixer.
    pub fn meters(app: &AppId) -> Result<Vec<f32>> {
        each(app, |s| Ok(s.meter.level()))
    }
    pub fn set_volume(app: &AppId, volume: f32) -> Result<()> {
        each(app, |s| s.volume.set(volume)).map(drop)
    }
    pub fn set_mute(app: &AppId, muted: bool) -> Result<()> {
        each(app, |s| s.volume.mute(muted)).map(drop)
    }
    /// Presets the slider of the calling process, which the engine itself never lists.
    pub fn set_own_volume(volume: f32) -> Result<()> {
        sessions::own()?.iter().try_for_each(|v| v.set(volume))
    }
    fn each<T>(app: &AppId, act: impl Fn(&sessions::Session) -> Result<T>) -> Result<Vec<T>> {
        sessions::com()?;
        let processes = Processes::now()?;
        let mut sessions = sessions::all()?;
        sessions.retain(|s| processes.name(s.seat.pid) == Some(app.0.as_str()));
        sessions.iter().map(act).collect()
    }
}
