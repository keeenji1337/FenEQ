// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
//! Real Windows audio from end to end. Needs a sound output.
//! Everything plays about 94 dB below full scale, so the tests cannot be heard.

use std::cell::{Cell, RefCell};
use std::f64::consts::TAU;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread::{JoinHandle, sleep};
use std::time::{Duration, Instant};

use feneq_engine::{AppId, testing};
use wasapi::{AudioClient, DeviceEnumerator, Direction, SampleType, StreamMode, WaveFormat};

const LAB: &str = env!("CARGO_BIN_EXE_feneq-lab");
const TONE: f64 = 1000.0;
/// Low enough that even a bug which lets the player through at full volume stays harmless to ears.
const LEVEL: f64 = 0.002;
const QUIET: f32 = 0.01;
const DUCK: f32 = 0.0001;
const FLAT: &str = r#"{"bands":[],"volumeDb":0,"depth":{"weight":0,"punch":0,"density":0,"stage":0,"air":0},"limit":"clean"}"#;
const LOUDER: &str = r#"{"bands":[{"kind":"bell","freq":1000,"gainDb":6,"q":1}],"volumeDb":0,"depth":{"weight":0,"punch":0,"density":0,"stage":0,"air":0},"limit":"clean"}"#;

/// Engines give volumes back to everything turned down, so two at once would disturb each other.
static ONE_AT_A_TIME: Mutex<()> = Mutex::new(());

struct Killed(Child);
impl Drop for Killed {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

struct Bench {
    dir: PathBuf,
    player_exe: PathBuf,
    app: AppId,
    _turn: MutexGuard<'static, ()>,
}

impl Bench {
    fn new(name: &str) -> Self {
        let turn = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
        if let Ok(real) = std::env::var("LOCALAPPDATA").map(|d| Path::new(&d).join(feneq_engine::FOLDER).join("volumes.lock"))
            && let Ok(lock) = std::fs::File::options().write(true).open(real)
        {
            assert!(lock.try_lock().is_ok(), "close FenEQ before running these tests");
        }
        // The guard of the test before may still be at work, and it knows nothing of the volumes here.
        let guards = || Command::new("tasklist").args(["/fo", "csv", "/nh", "/fi", "imagename eq feneq-lab.exe"]).output().unwrap().stdout;
        wait("end to the guard of the test before", || !String::from_utf8_lossy(&guards()).contains("feneq-lab.exe"));
        let dir = Path::new(env!("CARGO_TARGET_TMPDIR")).join(name);
        std::fs::create_dir_all(&dir).unwrap();
        let exe = format!("fnq-{name}.exe");
        let player_exe = dir.join(&exe);
        std::fs::copy(LAB, &player_exe).unwrap();
        let _ = std::fs::remove_file(dir.join("volumes.json"));
        Self { dir, player_exe, app: AppId::from(exe.as_str()), _turn: turn }
    }

    fn player(&self, volume: Option<f32>) -> Killed {
        self.player_with(volume, |_| {})
    }

    fn player_with(&self, volume: Option<f32>, prepare: impl FnOnce(&mut Command)) -> Killed {
        let already = self.volumes().len();
        let mut command = Command::new(&self.player_exe);
        prepare(&mut command);
        command.args(["player", &TONE.to_string(), &LEVEL.to_string(), "60"]);
        if let Some(volume) = volume {
            command.arg(volume.to_string());
        }
        let child = Killed(command.spawn().unwrap());
        wait("the player to appear in the mixer", || self.volumes().len() > already);
        child
    }

    fn engine(&self) -> Running {
        let mut child = Command::new(LAB)
            .args(["run", &self.app.to_string()])
            .arg(&self.dir)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let recorder = Recorder::start(child.id());
        let input = child.stdin.take();
        let output = BufReader::new(child.stdout.take().unwrap());
        Running { child: Killed(child), input, output, recorder }
    }

    fn volumes(&self) -> Vec<f32> {
        testing::volumes(&self.app).unwrap()
    }

    fn wait_volume(&self, volume: f32) {
        let last = RefCell::new(Vec::new());
        wait_or(|| format!("volume {volume}, but {:?}", last.borrow()), || {
            let now = self.volumes();
            let ready = !now.is_empty() && now.iter().all(|v| close(*v, volume));
            last.replace(now);
            ready
        });
    }
}

struct Running {
    child: Killed,
    input: Option<ChildStdin>,
    output: BufReader<ChildStdout>,
    recorder: Recorder,
}

impl Running {
    fn send(&mut self, line: &str) {
        writeln!(self.input.as_mut().unwrap(), "{line}").unwrap();
    }
    fn status(&mut self) -> String {
        self.ask("status")
    }
    fn ask(&mut self, what: &str) -> String {
        self.send(what);
        let mut line = String::new();
        self.output.read_line(&mut line).unwrap();
        line
    }
    /// Waits until the engine's output holds the tone at this level, cleanly.
    fn wait_level(&self, expected: f64) {
        let last = Cell::new((0.0, 0.0));
        let report = || format!("tone at {expected:.3e}; heard {:.3e}, {:.0} dB above the rest", last.get().0, last.get().1);
        wait_or(report, || {
            let (level, clean) = tone(&self.recorder.tail(0.2), self.recorder.rate);
            last.set((level, clean));
            (level / expected - 1.0).abs() < 0.01 && clean > 60.0
        });
    }
    /// Orderly shutdown, as when the program is closed.
    fn close(mut self) {
        self.input = None;
        wait("the engine to exit", || self.child.0.try_wait().unwrap().is_some());
    }
}

fn close(a: f32, b: f32) -> bool {
    (a - b).abs() <= b * 0.01
}

fn wait(what: &str, ready: impl FnMut() -> bool) {
    wait_or(|| what.into(), ready);
}

fn wait_or(what: impl FnOnce() -> String, mut ready: impl FnMut() -> bool) {
    let start = Instant::now();
    while !ready() {
        assert!(start.elapsed() < Duration::from_secs(8), "no {}", what());
        sleep(Duration::from_millis(20));
    }
}

/// Everything one process plays.
struct Recorder {
    heard: Arc<Mutex<Vec<f32>>>,
    rate: usize,
    stop: Arc<AtomicBool>,
    thread: Option<JoinHandle<()>>,
}

impl Recorder {
    fn start(pid: u32) -> Self {
        wasapi::initialize_mta().ok().unwrap();
        let device = DeviceEnumerator::new().unwrap().get_default_device(Direction::Render).unwrap();
        let rate = device.get_iaudioclient().unwrap().get_mixformat().unwrap().get_samplespersec() as usize;
        let (heard, stop) = (Arc::new(Mutex::new(vec![])), Arc::new(AtomicBool::new(false)));
        let (sink, flag) = (heard.clone(), stop.clone());
        let thread = std::thread::spawn(move || {
            wasapi::initialize_mta().ok().unwrap();
            let mut client = AudioClient::new_application_loopback_client(pid, true).unwrap();
            let format = WaveFormat::new(32, 32, SampleType::Float, rate, 2, None);
            let mode = StreamMode::EventsShared { autoconvert: true, buffer_duration_hns: 0 };
            client.initialize_client(&format, Direction::Capture, mode, None).unwrap();
            let event = client.set_get_eventhandle().unwrap();
            let reader = client.get_audiocaptureclient().unwrap();
            client.start_stream().unwrap();
            while !flag.load(Ordering::Relaxed) {
                let _ = event.wait_for_event(100);
                while let Some(frames) = reader.get_next_packet_size().unwrap().filter(|n| *n > 0) {
                    let mut bytes = vec![0; frames as usize * 8];
                    let (read, info) = reader.read_from_device(&mut bytes).unwrap();
                    let samples = bytes[..read as usize * 8].as_chunks::<8>().0.iter();
                    let left = samples.map(|f| if info.flags.silent { 0.0 } else { f32::from_le_bytes([f[0], f[1], f[2], f[3]]) });
                    sink.lock().unwrap().extend(left);
                }
            }
        });
        Self { heard, rate, stop, thread: Some(thread) }
    }

    fn tail(&self, seconds: f64) -> Vec<f32> {
        let heard = self.heard.lock().unwrap();
        heard[heard.len().saturating_sub((seconds * self.rate as f64) as usize)..].to_vec()
    }
    fn position(&self) -> usize {
        self.heard.lock().unwrap().len()
    }
    fn peak_since(&self, start: usize) -> f32 {
        self.heard.lock().unwrap()[start..].iter().fold(0.0, |m, v| m.max(v.abs()))
    }
}

impl Drop for Recorder {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        let result = self.thread.take().unwrap().join();
        if !std::thread::panicking() {
            result.unwrap();
        }
    }
}

/// Amplitude of the tone and how far everything else is below it, dB.
fn tone(sound: &[f32], rate: usize) -> (f64, f64) {
    let (mut re, mut im, mut total) = (0.0, 0.0, 0.0);
    // Whole periods only, otherwise the tone leaks into "everything else".
    let whole = sound.len() / (rate / 100) * (rate / 100);
    for (i, v) in sound[..whole].iter().enumerate() {
        let (sin, cos) = (TAU * TONE * i as f64 / rate as f64).sin_cos();
        re += f64::from(*v) * cos;
        im += f64::from(*v) * sin;
        total += f64::from(*v).powi(2);
    }
    let n = whole.max(1) as f64;
    let amplitude = 2.0 * (re * re + im * im).sqrt() / n;
    let rest = (total / n - amplitude * amplitude / 2.0).max(1e-30);
    (amplitude, 10.0 * (amplitude * amplitude / 2.0 / rest).log10())
}

#[test]
fn one_application_is_processed_and_its_neighbour_is_not() {
    let bench = Bench::new("sound");
    let neighbour_exe = bench.dir.join("fnq-neighbour.exe");
    std::fs::copy(LAB, &neighbour_exe).unwrap();
    let _player = bench.player(Some(QUIET));
    let _neighbour = Killed(
        Command::new(&neighbour_exe).args(["player", "700", &LEVEL.to_string(), "60", &QUIET.to_string()]).spawn().unwrap(),
    );
    let mut engine = bench.engine();
    let start = engine.recorder.position();
    engine.send(FLAT);
    let quiet = LEVEL * f64::from(QUIET);
    engine.wait_level(quiet);
    assert!(engine.status().contains("Playing"));
    bench.wait_volume(DUCK);
    let neighbour = testing::volumes(&"fnq-neighbour.exe".into()).unwrap();
    assert!(!neighbour.is_empty() && neighbour.iter().all(|v| close(*v, QUIET)), "{neighbour:?}");

    engine.send(LOUDER);
    engine.wait_level(quiet * 10f64.powf(6.0 / 20.0));
    engine.send(FLAT);
    engine.wait_level(quiet);
    sleep(Duration::from_millis(1500));
    assert!(f64::from(engine.recorder.peak_since(start)) < quiet * 2.2);
    let status = engine.status();
    assert!(status.contains("starved: 0"), "{status}");

    engine.send("off");
    // Answered once `off` is done, so nobody else has had time to repair the volume.
    assert!(engine.status().contains("None"));
    assert!(bench.volumes().iter().all(|v| close(*v, QUIET)));
    engine.close();
}

/// What the window draws: loudness of every application and the sound itself, processed or not.
#[test]
fn the_picture_is_right_with_and_without_processing() {
    let bench = Bench::new("picture");
    let player = bench.player(Some(QUIET));
    let mut engine = bench.engine();
    let near = |text: &str, expected: f64| {
        let number = text.trim().trim_start_matches("Some(").trim_end_matches(')').rsplit(' ').next().unwrap();
        number.parse::<f64>().is_ok_and(|v| (v / expected - 1.0).abs() < 0.02)
    };
    let check = |engine: &mut Running, sound: f64| {
        let (mut level, mut heard) = (String::new(), String::new());
        let begin = Instant::now();
        while begin.elapsed() < Duration::from_secs(8) {
            level = engine.ask("level");
            heard = engine.ask("sound");
            if near(&level, LEVEL) && near(&heard, sound) {
                return;
            }
            sleep(Duration::from_millis(20));
        }
        panic!("expected level {LEVEL} and sound {sound}, got {level}{heard}");
    };
    // Not processed: recorded as it leaves the application, that is, after its volume slider.
    check(&mut engine, LEVEL * f64::from(QUIET));
    bench.wait_volume(QUIET);
    // Processed: the application is turned down, but its loudness is still known.
    engine.send(FLAT);
    bench.wait_volume(DUCK);
    check(&mut engine, LEVEL);
    engine.send("off");
    check(&mut engine, LEVEL * f64::from(QUIET));
    // Silence must not leave the last sound on the screen.
    drop(player);
    wait("the picture to stop", || {
        let position = |text: String| text.split(')').next().unwrap().to_owned();
        let before = position(engine.ask("sound"));
        sleep(Duration::from_millis(100));
        before == position(engine.ask("sound"))
    });
    engine.close();
}

/// OBS and the like record the whole output. Windows shows what they hear as if they played it.
#[test]
fn a_program_that_only_listens_is_not_heard() {
    let bench = Bench::new("listener");
    let neighbour_exe = bench.dir.join("fnq-neighbour.exe");
    std::fs::copy(LAB, &neighbour_exe).unwrap();
    let _listener = Killed(Command::new(&bench.player_exe).args(["listen", "60"]).spawn().unwrap());
    let _neighbour = Killed(
        Command::new(&neighbour_exe).args(["player", "700", &LEVEL.to_string(), "60", &QUIET.to_string()]).spawn().unwrap(),
    );
    let shown = || testing::meters(&bench.app).unwrap().into_iter().fold(0.0, f32::max);
    wait("the listener to seem loud", || shown() > 0.000_01);
    let mut engine = bench.engine();
    wait("the listener to be found out", || {
        let level = engine.ask("level");
        assert!(["None", "Some(0.0)"].contains(&level.trim()), "it plays nothing, but its level is {level}");
        engine.ask("playing").trim() == "Some(false)"
    });
    assert!(shown() > 0.000_01, "it does not seem loud any more, so this proves nothing");
    // Another copy of the same program, and this one does play.
    let _player = Killed(Command::new(&bench.player_exe).args(["player", "1000", &LEVEL.to_string(), "60", &QUIET.to_string()]).spawn().unwrap());
    wait("the player to be heard", || {
        let level = engine.ask("level");
        level.trim().trim_start_matches("Some(").trim_end_matches(')').parse::<f64>().is_ok_and(|v| (v / LEVEL - 1.0).abs() < 0.02)
    });
    wait("the player to be shown as playing", || engine.ask("playing").trim() == "Some(true)");
    engine.close();
}

/// A recording of an application turned down to nothing is empty too, but it does play.
#[test]
fn a_muted_player_is_not_taken_for_one_that_only_listens() {
    let bench = Bench::new("muted");
    let neighbour_exe = bench.dir.join("fnq-neighbour.exe");
    std::fs::copy(LAB, &neighbour_exe).unwrap();
    let _neighbour = Killed(
        Command::new(&neighbour_exe).args(["player", "700", &LEVEL.to_string(), "60", &QUIET.to_string()]).spawn().unwrap(),
    );
    let _player = bench.player(Some(QUIET));
    testing::set_mute(&bench.app, true).unwrap();
    let mut engine = bench.engine();
    wait("the player to be shown as playing", || engine.ask("playing").trim() == "Some(true)");
    // Twice as long as it takes to find a listener out.
    let begin = Instant::now();
    while begin.elapsed() < Duration::from_millis(1500) {
        assert_eq!(engine.ask("playing").trim(), "Some(true)");
        sleep(Duration::from_millis(50));
    }
    let level = engine.ask("level");
    testing::set_mute(&bench.app, false).unwrap();
    assert!(level.trim().trim_start_matches("Some(").trim_end_matches(')').parse::<f64>().is_ok_and(|v| v > 0.0), "its icon does not pulse: {level}");
    engine.close();
}

#[test]
fn closing_the_program_gives_the_volume_back() {
    let bench = Bench::new("close");
    let _player = bench.player(Some(QUIET));
    let mut engine = bench.engine();
    engine.send(FLAT);
    bench.wait_volume(DUCK);
    engine.close();
    bench.wait_volume(QUIET);
}

#[test]
fn a_crash_gives_the_volume_back_even_to_a_reopened_application() {
    let bench = Bench::new("crash");
    let player = bench.player(Some(QUIET));
    let mut engine = bench.engine();
    engine.send(FLAT);
    bench.wait_volume(DUCK);
    drop(engine); // killed, no chance to clean up
    bench.wait_volume(QUIET);

    let mut engine = bench.engine();
    engine.send(FLAT);
    bench.wait_volume(DUCK);
    drop(player); // Windows now remembers the turned-down volume
    wait("the player to leave the mixer", || bench.volumes().is_empty());
    drop(engine);
    let _player = bench.player(None);
    bench.wait_volume(QUIET);
}

/// Windows remembers the volume of a closed application, and nobody may be there when it is opened again:
/// the computer was restarted, or FenEQ was removed.
#[test]
fn a_closed_application_is_not_left_silent() {
    let bench = Bench::new("closed");
    let journal = || std::fs::read_to_string(bench.dir.join("volumes.json")).unwrap_or_default();
    let close_while_processed = |engine: &mut Running, player: Killed| {
        engine.send(FLAT);
        bench.wait_volume(DUCK);
        drop(player);
        wait("the player to leave the mixer", || bench.volumes().is_empty());
    };
    // The very first reading, before anybody could repair anything.
    let opens_at = || {
        let player = bench.player(None);
        let volumes = bench.volumes();
        assert!(volumes.iter().all(|v| close(*v, QUIET)), "opened at {volumes:?}");
        player
    };

    let player = bench.player(Some(QUIET));
    let mut engine = bench.engine();
    close_while_processed(&mut engine, player);
    engine.send("off");
    engine.status(); // answered once `off` is done
    assert_eq!(journal().trim(), "{}", "after switching off");
    let player = opens_at();

    close_while_processed(&mut engine, player);
    engine.close();
    assert_eq!(journal().trim(), "{}", "after closing the program");
    let player = opens_at();

    let mut engine = bench.engine();
    close_while_processed(&mut engine, player);
    drop(engine); // killed
    wait("the guard to finish", || journal().trim() == "{}");
    drop(opens_at());
}

/// An application whose headphones are unplugged runs on without a place in the mixer. Its volume may
/// come back together with the headphones, so it is not forgotten before the application has closed.
#[test]
fn a_running_application_is_not_forgotten() {
    let bench = Bench::new("unplugged");
    let journal = || std::fs::read_to_string(bench.dir.join("volumes.json")).unwrap_or_default();
    let player = bench.player(Some(QUIET));
    let mut engine = bench.engine();
    engine.send(FLAT);
    bench.wait_volume(DUCK);
    let running = Killed(Command::new(&bench.player_exe).arg("idle").stdin(Stdio::piped()).spawn().unwrap());
    drop(player);
    wait("the player to leave the mixer", || bench.volumes().is_empty());
    engine.close();
    sleep(Duration::from_millis(1500));
    assert!(journal().contains("fnq-unplugged.exe"), "{}", journal());
    drop(running);
    wait("the guard to finish", || journal().trim() == "{}");
    let _player = bench.player(None);
    assert!(bench.volumes().iter().all(|v| close(*v, QUIET)));
}

/// Browsers close their stream soon after a pause. The application goes on, and so may its old session.
#[test]
fn a_paused_application_is_not_left_silent() {
    let bench = Bench::new("paused");
    let mut player = bench.player_with(Some(QUIET), |command| {
        command.env("FNQ_PAUSE", "1").stdin(Stdio::piped()).stdout(Stdio::piped());
    });
    let mut button = player.0.stdin.take().unwrap();
    let mut said = BufReader::new(player.0.stdout.take().unwrap());
    // Pauses while processed, lets `stop` end the processing, and plays on.
    let mut pause = |how: &str, stop: &dyn Fn(Running)| {
        let mut engine = bench.engine();
        engine.send(FLAT);
        bench.wait_volume(DUCK);
        writeln!(button).unwrap();
        said.read_line(&mut String::new()).unwrap();
        println!("{how}: without a stream {:?}", bench.volumes());
        stop(engine);
        writeln!(button).unwrap();
        sleep(Duration::from_millis(300));
        println!("{how}: first at {:?}", bench.volumes());
        bench.wait_volume(QUIET);
        // And it stays there.
        sleep(Duration::from_millis(1500));
        assert!(bench.volumes().iter().all(|v| close(*v, QUIET)), "{how}: {:?}", bench.volumes());
    };
    pause("switched off", &|mut engine| {
        engine.send("off");
        engine.status(); // answered once `off` is done
        engine.close();
    });
    pause("closed", &|engine| engine.close());
    pause("killed", &|engine| drop(engine));
}

#[test]
fn a_reopened_application_is_picked_up_again() {
    let bench = Bench::new("reopen");
    let player = bench.player(Some(QUIET));
    let mut engine = bench.engine();
    engine.send(FLAT);
    let quiet = LEVEL * f64::from(QUIET);
    engine.wait_level(quiet);
    drop(player);
    wait("the engine to notice", || engine.status().contains("Waiting"));
    let start = engine.recorder.position();
    let _player = bench.player(None);
    engine.wait_level(quiet);
    assert!(f64::from(engine.recorder.peak_since(start)) < quiet * 1.1);
    engine.close();
}

#[test]
fn moving_the_slider_changes_loudness_without_a_burst() {
    let bench = Bench::new("slider");
    let _player = bench.player(Some(QUIET));
    let mut engine = bench.engine();
    engine.send(FLAT);
    let quiet = LEVEL * f64::from(QUIET);
    engine.wait_level(quiet);
    let start = engine.recorder.position();
    testing::set_volume(&bench.app, QUIET * 2.0).unwrap();
    engine.wait_level(quiet * 2.0);
    bench.wait_volume(DUCK);
    // Without protection this would jump 20 times louder.
    assert!(f64::from(engine.recorder.peak_since(start)) < quiet * 2.2);
    engine.close();
    bench.wait_volume(QUIET * 2.0);
}

/// Windows files the volumes of both copies under one name.
#[test]
fn two_copies_of_one_application_keep_their_own_volumes() {
    let bench = Bench::new("copies");
    let _one = bench.player(Some(QUIET));
    let _two = bench.player(Some(QUIET * 3.0));
    let sorted = || {
        let mut now = bench.volumes();
        now.sort_by(f32::total_cmp);
        now
    };
    let mut engine = bench.engine();
    engine.send(FLAT);
    bench.wait_volume(DUCK);
    // Two equal tones add up to anything between their difference and their sum.
    let quiet = LEVEL * f64::from(QUIET);
    let mut heard = (0.0, 0.0);
    wait_or(|| "clean sound of both copies".into(), || {
        heard = tone(&engine.recorder.tail(0.2), engine.recorder.rate);
        (quiet * 1.9..quiet * 4.1).contains(&heard.0) && heard.1 > 60.0
    });
    engine.send("off");
    // Answered once `off` is done, so nobody else has had time to repair a volume.
    engine.status();
    let now = sorted();
    assert!(now.len() == 2 && close(now[0], QUIET) && close(now[1], QUIET * 3.0), "{now:?}");

    engine.send(FLAT);
    bench.wait_volume(DUCK);
    drop(engine); // killed; only one volume could be written down for both
    wait("the volumes to come back", || bench.volumes().iter().all(|v| !close(*v, DUCK)));
    let now = sorted();
    assert!(now.iter().all(|v| (QUIET * 0.99..QUIET * 3.01).contains(v)), "{now:?}");
}

#[test]
fn muting_in_the_mixer_is_not_mistaken_for_a_failure() {
    let bench = Bench::new("mute");
    let _player = bench.player(Some(QUIET));
    // Windows remembers it from a run that was broken off in the middle.
    testing::set_mute(&bench.app, false).unwrap();
    let mut engine = bench.engine();
    engine.send(FLAT);
    let quiet = LEVEL * f64::from(QUIET);
    engine.wait_level(quiet);
    testing::set_mute(&bench.app, true).unwrap();
    sleep(Duration::from_millis(2500));
    let status = engine.status();
    testing::set_mute(&bench.app, false).unwrap();
    assert!(status.contains("Playing"), "{status}");
    engine.wait_level(quiet);
    engine.close();
}

/// Windows records a process together with everything it has started.
#[test]
fn a_program_started_by_the_application_does_not_silence_it() {
    let bench = Bench::new("mixed");
    let other = AppId::from("fnq-other.exe");
    let other_exe = bench.dir.join("fnq-other.exe");
    std::fs::copy(LAB, &other_exe).unwrap();
    let _player = bench.player_with(Some(QUIET), |command| {
        command.env("FNQ_ALSO", &other_exe);
    });
    wait("the other program to play", || !testing::volumes(&other).unwrap().is_empty());
    let mut engine = bench.engine();
    engine.send(FLAT);
    wait("the engine to refuse", || engine.status().contains("Mixed"));
    assert!(bench.volumes().iter().chain(&testing::volumes(&other).unwrap()).all(|v| close(*v, QUIET)));
    // The other program closes after four seconds.
    bench.wait_volume(DUCK);
    engine.wait_level(LEVEL * f64::from(QUIET));
    engine.close();
}

#[test]
fn a_killed_guard_is_replaced() {
    let bench = Bench::new("guard");
    let _player = bench.player(Some(QUIET));
    let mut engine = bench.engine();
    engine.send(FLAT);
    bench.wait_volume(DUCK);
    let first = engine.ask("guard");
    assert!(Command::new("taskkill").args(["/f", "/pid", first.trim()]).stdout(Stdio::null()).status().unwrap().success());
    wait("another guard", || engine.ask("guard") != first);
    // The new one needs a moment to reach the journal.
    sleep(Duration::from_millis(500));
    drop(engine);
    bench.wait_volume(QUIET);
}
