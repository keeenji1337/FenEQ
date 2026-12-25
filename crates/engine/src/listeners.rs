// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
//! Tells the applications that play from those that only listen to the whole output, as OBS does while it
//! records the screen. Windows gives a listener a meter as well, and the meter shows what the others play.
//!
//! The one sure sign is a recording of the application alone: a listener leaves it empty.

use std::collections::{BTreeMap, HashMap};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU8, Ordering};
use std::time::{Duration, Instant};

use crate::capture::Capture;
use crate::error::Result;
use crate::sessions;

/// So many loud readings of the meter with nothing recorded, and the sound is not its own. About half a second.
const ENOUGH: u32 = 10;
/// But if nobody else sounds all that time, there is nothing to listen to: Windows does not let us record it.
/// About three seconds, because the sounds of Windows itself are on no list, and they are shorter.
const LONELY: u32 = 60;
/// Nobody holds a recording of an application that has fallen silent.
const QUIET: Duration = Duration::from_secs(2);
/// A recording that has not opened by now may never open.
const HUNG: Duration = Duration::from_secs(3);
/// A listener may start to play too: OBS has a switch for that.
const LISTENER_AGAIN: Duration = Duration::from_secs(10);
/// And one that has played may only listen by now.
const PLAYER_AGAIN: Duration = Duration::from_secs(60);
/// Whatever is quieter, about -100 dB, nobody hears and nobody sees.
const LOUD: f32 = 0.000_01;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub(crate) enum Answer {
    Opening,
    Nothing,
    Sound,
    /// It could not be recorded.
    Failed,
}

/// Listens to one application until the answer is clear.
pub(crate) trait Hear {
    fn answer(&self) -> Answer;
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Verdict {
    Plays,
    Listens,
}

struct Known<E> {
    verdict: Option<(Verdict, Instant)>,
    /// And since when it listens.
    ear: Option<(E, Instant)>,
    /// Loud readings since then, while others sounded and while nobody did.
    loud: u32,
    alone: u32,
    last_loud: Instant,
}

/// By process.
pub(crate) struct Listeners<E = Ear>(HashMap<u32, Known<E>>);

impl<E> Default for Listeners<E> {
    fn default() -> Self {
        Self(HashMap::new())
    }
}

impl<E: Hear> Listeners<E> {
    /// Takes the loudness of every process at one moment and leaves only what is its own sound: all or nothing.
    /// Before the first answer, nothing. `open` starts listening; `None` if that would tell nothing.
    pub fn own(&mut self, levels: &mut BTreeMap<u32, f32>, now: Instant, mut open: impl FnMut(u32) -> Option<E>) {
        let loud: Vec<u32> = levels.iter().filter(|(_, level)| **level >= LOUD).map(|(pid, _)| *pid).collect();
        // Those that only listen are no source for one another.
        let sources: Vec<u32> = loud.iter().copied().filter(|pid| !self.only_listens(*pid)).collect();
        for pid in loud {
            let known = self.0.entry(pid).or_insert(Known { verdict: None, ear: None, loud: 0, alone: 0, last_loud: now });
            known.last_loud = now;
            let fresh = known.verdict.is_some_and(|(verdict, since)| {
                now.duration_since(since) < if verdict == Verdict::Plays { PLAYER_AGAIN } else { LISTENER_AGAIN }
            });
            if !fresh && let Some(verdict) = known.ask(sources.iter().all(|source| *source == pid), now, || open(pid)) {
                known.verdict = Some((verdict, now));
            }
        }
        for known in self.0.values_mut() {
            known.rest(now);
        }
        for (pid, level) in levels {
            // The old answer holds until there is a new one.
            let plays = self.0.get(pid).and_then(|known| known.verdict).is_some_and(|(verdict, _)| verdict == Verdict::Plays);
            if *level < LOUD || !plays {
                *level = 0.0;
            }
        }
    }

    /// It is known to play nothing itself.
    pub fn only_listens(&self, pid: u32) -> bool {
        self.0.get(&pid).and_then(|known| known.verdict).is_some_and(|(verdict, _)| verdict == Verdict::Listens)
    }

    pub fn keep(&mut self, alive: impl Fn(u32) -> bool) {
        self.0.retain(|pid, _| alive(*pid));
    }
}

impl<E: Hear> Known<E> {
    fn ask(&mut self, alone: bool, now: Instant, open: impl FnOnce() -> Option<E>) -> Option<Verdict> {
        if self.ear.is_none() {
            self.ear = open().map(|ear| (ear, now));
            (self.loud, self.alone) = (0, 0);
        }
        // Without an ear the meter is all there is.
        let Some((ear, since)) = &self.ear else { return Some(Verdict::Plays) };
        let verdict = match ear.answer() {
            // It stays where it is: another one would hang as well, and nobody can end its thread.
            Answer::Opening => return (now.duration_since(*since) >= HUNG).then_some(Verdict::Plays),
            Answer::Sound | Answer::Failed => Verdict::Plays,
            Answer::Nothing => {
                *if alone { &mut self.alone } else { &mut self.loud } += 1;
                if self.loud >= ENOUGH {
                    Verdict::Listens
                } else if self.alone >= LONELY {
                    Verdict::Plays
                } else {
                    return None;
                }
            }
        };
        self.ear = None;
        Some(verdict)
    }

    /// Lets go of a recording that has told nothing before the application fell silent.
    fn rest(&mut self, now: Instant) {
        if now.duration_since(self.last_loud) >= QUIET {
            self.ear.take_if(|(ear, _)| ear.answer() != Answer::Opening);
        }
    }
}

/// Nobody waits for its thread: opening and closing take longer than one reading of the meters.
pub(crate) struct Ear {
    answer: Arc<AtomicU8>,
    stop: Arc<AtomicBool>,
}

impl Ear {
    pub fn open(pid: u32, sample_rate: usize) -> Option<Self> {
        let ear = Self { answer: Arc::new(AtomicU8::new(Answer::Opening as u8)), stop: Arc::default() };
        let (answer, stop) = (ear.answer.clone(), ear.stop.clone());
        let say = move |what: Answer| answer.store(what as u8, Ordering::Release);
        let listen = move || {
            let work = || -> Result<()> {
                sessions::com()?;
                let capture = Capture::open(pid, sample_rate)?;
                say(Answer::Nothing);
                capture.run(&stop, |packet| {
                    if packet.iter().flatten().any(|v| *v != 0.0) {
                        say(Answer::Sound);
                        stop.store(true, Ordering::Release);
                    }
                })
            };
            if let Err(error) = work() {
                log::info!("cannot tell whether process {pid} plays or only listens: {error}");
                say(Answer::Failed);
            }
        };
        match std::thread::Builder::new().name("feneq-ear".into()).spawn(listen) {
            Ok(_) => Some(ear),
            Err(error) => {
                log::warn!("cannot tell whether process {pid} plays or only listens: {error}");
                None
            }
        }
    }
}

impl Hear for Ear {
    fn answer(&self) -> Answer {
        let answer = self.answer.load(Ordering::Acquire);
        [Answer::Opening, Answer::Nothing, Answer::Sound].into_iter().find(|a| *a as u8 == answer).unwrap_or(Answer::Failed)
    }
}

impl Drop for Ear {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Release);
    }
}

#[cfg(test)]
mod tests {
    use std::cell::Cell;
    use std::rc::Rc;

    use super::*;

    const APP: u32 = 7;
    const OTHER: u32 = 8;
    const TICK: Duration = Duration::from_millis(50);

    impl Hear for Rc<Cell<Answer>> {
        fn answer(&self) -> Answer {
            self.get()
        }
    }

    struct Bench {
        listeners: Listeners<Rc<Cell<Answer>>>,
        ear: Rc<Cell<Answer>>,
        opened: u32,
        now: Instant,
    }

    impl Bench {
        fn new(answer: Answer) -> Self {
            Self { listeners: Listeners::default(), ear: Rc::new(Cell::new(answer)), opened: 0, now: Instant::now() }
        }
        /// What is believed after so many readings of a meter that shows `level`, while another application plays.
        fn after(&mut self, ticks: u32, level: f32) -> f32 {
            self.beside(0.5, ticks, level)
        }
        /// The same while that other one is as loud as `other`.
        fn beside(&mut self, other: f32, ticks: u32, level: f32) -> f32 {
            let mut own = 0.0;
            for _ in 0..ticks {
                self.now += TICK;
                let mut levels = BTreeMap::from([(APP, level), (OTHER, other)]);
                self.listeners.own(&mut levels, self.now, |pid| {
                    let heard = if pid == APP { self.ear.clone() } else { Rc::new(Cell::new(Answer::Sound)) };
                    self.opened += u32::from(pid == APP);
                    Some(heard)
                });
                own = levels[&APP];
            }
            own
        }
        /// Whether a recording is still held.
        fn listening(&self) -> bool {
            Rc::strong_count(&self.ear) > 1
        }
    }

    #[test]
    fn a_player_is_believed_as_soon_as_it_is_heard() {
        let mut bench = Bench::new(Answer::Opening);
        assert_eq!(bench.after(20, 0.5), 0.0);
        bench.ear.set(Answer::Nothing);
        assert_eq!(bench.after(3, 0.5), 0.0);
        assert!(!bench.listeners.only_listens(APP));
        bench.ear.set(Answer::Sound);
        assert_eq!(bench.after(1, 0.5), 0.5);
        assert_eq!(bench.after(1, 0.3), 0.3);
        assert_eq!(bench.after(1, 0.0), 0.0);
        assert_eq!(bench.opened, 1);
    }

    #[test]
    fn a_listener_is_not_believed() {
        let mut bench = Bench::new(Answer::Nothing);
        assert_eq!(bench.after(ENOUGH, 0.5), 0.0);
        assert!(bench.listeners.only_listens(APP));
        assert_eq!(bench.after(100, 0.5), 0.0);
        assert_eq!(bench.opened, 1);
    }

    /// Somebody who falls silent in the middle of the check has not been caught listening.
    #[test]
    fn silence_proves_nothing() {
        let mut bench = Bench::new(Answer::Nothing);
        bench.after(ENOUGH - 1, 0.5);
        bench.after(1000, 0.0);
        assert!(!bench.listeners.only_listens(APP));
        assert_eq!(bench.after(1, 0.0), 0.0);
    }

    #[test]
    fn a_listener_that_starts_to_play_is_noticed_and_stays_quiet_until_then() {
        let mut bench = Bench::new(Answer::Nothing);
        bench.after(ENOUGH, 0.5);
        let wait = LISTENER_AGAIN.as_millis().div_ceil(TICK.as_millis()) as u32;
        assert_eq!(bench.after(wait + 3, 0.5), 0.0);
        assert_eq!(bench.opened, 2);
        assert!(bench.listeners.only_listens(APP), "the old answer holds during the new check");
        bench.ear.set(Answer::Sound);
        assert_eq!(bench.after(1, 0.5), 0.5);
        assert!(!bench.listeners.only_listens(APP));
    }

    #[test]
    fn a_player_that_only_listens_now_is_noticed() {
        let mut bench = Bench::new(Answer::Sound);
        assert_eq!(bench.after(1, 0.5), 0.5);
        bench.ear.set(Answer::Nothing);
        let wait = PLAYER_AGAIN.as_millis().div_ceil(TICK.as_millis()) as u32;
        assert_eq!(bench.after(wait - 1, 0.5), 0.5);
        assert_eq!(bench.after(ENOUGH, 0.5), 0.0);
    }

    #[test]
    fn what_cannot_be_checked_is_believed() {
        let mut bench = Bench::new(Answer::Failed);
        assert_eq!(bench.after(1, 0.5), 0.5);
        let mut listeners: Listeners<Rc<Cell<Answer>>> = Listeners::default();
        let mut levels = BTreeMap::from([(APP, 0.5)]);
        listeners.own(&mut levels, Instant::now(), |_| None);
        assert_eq!(levels[&APP], 0.5);
    }

    /// Windows gives silence instead of some applications. Alone, such a one can only be the source itself.
    #[test]
    fn nobody_listens_to_nothing() {
        let mut bench = Bench::new(Answer::Nothing);
        assert_eq!(bench.beside(0.0, LONELY - 1, 0.5), 0.0, "a short sound of Windows proves nothing");
        assert_eq!(bench.beside(0.0, 1, 0.5), 0.5);
        assert!(!bench.listeners.only_listens(APP));
    }

    #[test]
    fn listeners_are_no_source_for_one_another() {
        let mut listeners = Listeners::default();
        let mut now = Instant::now();
        let mut hear = |other: f32, ticks: u32| {
            let mut levels = BTreeMap::new();
            for _ in 0..ticks {
                now += TICK;
                levels = BTreeMap::from([(1, 0.5), (2, 0.5), (3, other)]);
                listeners.own(&mut levels, now, |pid| Some(Rc::new(Cell::new(if pid == 3 { Answer::Sound } else { Answer::Nothing }))));
            }
            [1, 2, 3].map(|pid| levels[&pid])
        };
        assert_eq!(hear(0.5, ENOUGH + 1), [0.0, 0.0, 0.5]);
        // The player stops, and something that is on no list goes on for a while.
        assert_eq!(hear(0.0, ENOUGH + 1), [0.0, 0.0, 0.0]);
    }

    #[test]
    fn a_recording_is_not_held_after_the_sound() {
        let mut bench = Bench::new(Answer::Nothing);
        bench.after(3, 0.5);
        assert!(bench.listening());
        let quiet = QUIET.as_millis().div_ceil(TICK.as_millis()) as u32;
        bench.after(quiet - 1, 0.0);
        assert!(bench.listening(), "a pause between two words");
        bench.after(1, 0.0);
        assert!(!bench.listening());
        // The next sound is checked from the beginning.
        assert_eq!(bench.after(ENOUGH - 1, 0.5), 0.0);
        assert!(!bench.listeners.only_listens(APP));
        assert_eq!(bench.opened, 2);
    }

    #[test]
    fn a_recording_that_never_opens_is_not_waited_for_and_not_opened_again() {
        let mut bench = Bench::new(Answer::Opening);
        let hung = HUNG.as_millis().div_ceil(TICK.as_millis()) as u32;
        assert_eq!(bench.after(hung, 0.5), 0.0);
        assert_eq!(bench.after(1, 0.5), 0.5);
        let long = 3 * PLAYER_AGAIN.as_millis().div_ceil(TICK.as_millis()) as u32;
        assert_eq!(bench.after(long, 0.5), 0.5);
        bench.after(100, 0.0);
        assert_eq!((bench.opened, bench.listening()), (1, true));
        // It has opened after all.
        bench.ear.set(Answer::Nothing);
        assert_eq!(bench.after(long, 0.5), 0.0);
    }

    /// With the real sound of Windows. One more recording is opened every ten seconds while OBS records.
    #[test]
    fn a_real_recording_ends_with_its_ear() {
        let wait = |what: &str, ready: &dyn Fn() -> bool| {
            let begin = Instant::now();
            while !ready() {
                assert!(begin.elapsed() < Duration::from_secs(8), "no {what}");
                std::thread::sleep(Duration::from_millis(10));
            }
        };
        let ear = Ear::open(std::process::id(), 48_000).unwrap();
        wait("recording", &|| ear.answer() == Answer::Nothing);
        let held = Arc::downgrade(&ear.stop);
        drop(ear);
        wait("end of the recording", &|| held.strong_count() == 0);
    }

    #[test]
    fn a_closed_process_is_forgotten() {
        let mut bench = Bench::new(Answer::Nothing);
        bench.after(ENOUGH, 0.5);
        bench.listeners.keep(|pid| pid != APP);
        assert!(!bench.listeners.only_listens(APP));
        bench.ear.set(Answer::Sound);
        assert_eq!(bench.after(1, 0.5), 0.5);
    }
}
