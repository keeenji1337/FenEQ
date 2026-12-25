// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
//! Command-line access to the engine, for tests and diagnosis.
//!
//!   feneq-lab apps
//!   feneq-lab run <app.exe> <data dir>          on stdin: a sound as JSON, off, status, level, playing, sound or guard; end of input stops
//!   feneq-lab volume <app.exe>                 its sliders in the Windows mixer
//!   feneq-lab guard <data dir>
//!   feneq-lab idle                             runs without a sound until the end of input
//!   feneq-lab player <Hz, or 0 for a beat> <level> <seconds> [<volume>]
//!   feneq-lab listen <seconds>                 hears the whole output and plays nothing, as OBS does
//!
//! A player also starts the program named in FNQ_ALSO, as a browser starts a video player. With FNQ_PAUSE
//! every line on stdin makes it close its stream (it says so on stdout), or open a new one, without exiting.

use std::io::BufRead;
use std::path::PathBuf;
use std::process::Command;
use std::f64::consts::TAU;
use std::time::{Duration, Instant};

use feneq_dsp::{Program, Sound};
use feneq_engine::{AppId, Engine, Options, guard, testing};
use wasapi::{DeviceEnumerator, Direction, SampleType, StreamMode, WaveFormat};

type Outcome = Result<(), Box<dyn std::error::Error>>;

struct Stderr;
impl log::Log for Stderr {
    fn enabled(&self, _: &log::Metadata) -> bool {
        true
    }
    fn log(&self, record: &log::Record) {
        eprintln!("{}: {}", record.level(), record.args());
    }
    fn flush(&self) {}
}

fn main() -> Outcome {
    log::set_logger(&Stderr).map_err(|e| e.to_string())?;
    log::set_max_level(log::LevelFilter::Info);
    let args: Vec<String> = std::env::args().skip(1).collect();
    match args.iter().map(String::as_str).collect::<Vec<_>>()[..] {
        ["apps"] => apps(),
        ["run", app, dir] => run(&app.into(), dir.into()),
        ["volume", app] => {
            println!("{:?}", testing::volumes(&app.into())?);
            Ok(())
        }
        ["guard", dir] => Ok(guard(dir.as_ref())?),
        ["idle"] => Ok(std::io::copy(&mut std::io::stdin(), &mut std::io::sink()).map(drop)?),
        ["player", hz, level, seconds] => player(hz.parse()?, level.parse()?, seconds.parse()?, None),
        ["player", hz, level, seconds, volume] => player(hz.parse()?, level.parse()?, seconds.parse()?, Some(volume.parse()?)),
        ["listen", seconds] => listen(seconds.parse()?),
        _ => Err("usage: feneq-lab apps | run <app.exe> <dir> | volume <app.exe> | guard <dir> | player <Hz> <level> <seconds> [<volume>] | listen <seconds>".into()),
    }
}

fn engine(dir: PathBuf) -> Result<Engine, Box<dyn std::error::Error>> {
    let mut guard = Command::new(std::env::current_exe()?);
    guard.arg("guard");
    Ok(Engine::start(Options { data_dir: dir, guard })?)
}

fn apps() -> Outcome {
    // The folder of the real program: two engines at once would undo each other's work.
    let engine = engine(PathBuf::from(std::env::var("LOCALAPPDATA")?).join(feneq_engine::FOLDER))?;
    std::thread::sleep(Duration::from_millis(500));
    for app in engine.apps() {
        println!("{} {:.4} {} {}", if app.playing { "playing" } else { "silent " }, app.level, app.id, app.title.unwrap_or_default());
    }
    Ok(())
}

fn run(app: &AppId, dir: PathBuf) -> Outcome {
    let engine = engine(dir)?;
    for line in std::io::stdin().lock().lines() {
        let line = line?;
        match line.trim() {
            "status" => println!("{:?}", engine.status(app)),
            "guard" => println!("{}", testing::guard_of(&engine)),
            "off" => engine.disable(app),
            "level" => println!("{:?}", engine.apps().iter().find(|a| a.id == *app).map(|a| a.level)),
            "playing" => println!("{:?}", engine.apps().iter().find(|a| a.id == *app).map(|a| a.playing)),
            // Loudest of the newest samples kept for drawing, and how far they have moved on.
            "sound" => {
                engine.preview(Some(app));
                let mut out = [0.0; 4096];
                let heard = engine.sound(app, &mut out);
                println!("{:?} {}", heard.map(|h| h.position), out.iter().fold(0.0f32, |m, v| m.max(v.abs())));
            }
            json => engine.enable(app, Program::try_from(&serde_json::from_str::<Sound>(json)?)?)?,
        }
    }
    Ok(())
}

/// Plays a tone like an ordinary application. `volume` presets its slider in the mixer.
fn player(hz: f64, level: f64, seconds: f64, volume: Option<f32>) -> Outcome {
    if std::env::var_os("FNQ_PAUSE").is_none() {
        return stream(hz, level, seconds, volume, || false);
    }
    let (pause, paused) = std::sync::mpsc::channel();
    std::thread::spawn(move || std::io::stdin().lock().lines().try_for_each(|_| pause.send(())));
    stream(hz, level, seconds, volume, || paused.try_recv().is_ok())?;
    loop {
        println!("stream closed");
        if paused.recv().is_err() {
            break;
        }
        stream(hz, level, seconds, None, || paused.try_recv().is_ok())?;
    }
    Ok(())
}

fn stream(hz: f64, level: f64, seconds: f64, volume: Option<f32>, enough: impl Fn() -> bool) -> Outcome {
    wasapi::initialize_mta().ok()?;
    let mut client = DeviceEnumerator::new()?.get_default_device(Direction::Render)?.get_iaudioclient()?;
    let rate = client.get_mixformat()?.get_samplespersec() as usize;
    let format = WaveFormat::new(32, 32, SampleType::Float, rate, 2, None);
    let mode = StreamMode::EventsShared { autoconvert: true, buffer_duration_hns: 0 };
    client.initialize_client(&format, Direction::Render, mode, None)?;
    if let Some(volume) = volume {
        // The session exists from this moment, and is still silent.
        testing::set_own_volume(volume)?;
    }
    let event = client.set_get_eventhandle()?;
    let writer = client.get_audiorenderclient()?;
    client.start_stream()?;
    if let Some(also) = std::env::var_os("FNQ_ALSO") {
        Command::new(also).args(["player", "700", &level.to_string(), "4", &volume.unwrap_or(1.0).to_string()]).env_remove("FNQ_ALSO").spawn()?;
    }
    let (start, mut n) = (Instant::now(), 0u64);
    while start.elapsed().as_secs_f64() < seconds && !enough() {
        let room = client.get_available_space_in_frames()?;
        let bytes: Vec<u8> = (0..room)
            .flat_map(|_| {
                n += 1;
                let t = n as f64 / rate as f64;
                let v = level * if hz > 0.0 { (TAU * hz * t).sin() } else { beat(t, n) };
                let v = v as f32;
                [v.to_le_bytes(), v.to_le_bytes()]
            })
            .flatten()
            .collect();
        writer.write_to_device(&bytes, None)?;
        let _ = event.wait_for_event(200);
    }
    client.stop_stream()?;
    Ok(())
}

/// Records the default output. Windows puts such a listener into the mixer next to those that play.
fn listen(seconds: f64) -> Outcome {
    wasapi::initialize_mta().ok()?;
    let device = DeviceEnumerator::new()?.get_default_device(Direction::Render)?;
    let mut client = device.get_iaudioclient()?;
    let format = client.get_mixformat()?;
    let mode = StreamMode::EventsShared { autoconvert: true, buffer_duration_hns: 0 };
    client.initialize_client(&format, Direction::Capture, mode, None)?;
    let event = client.set_get_eventhandle()?;
    let reader = client.get_audiocaptureclient()?;
    client.start_stream()?;
    let start = Instant::now();
    while start.elapsed().as_secs_f64() < seconds {
        let _ = event.wait_for_event(100);
        while let Some(frames) = reader.get_next_packet_size()?.filter(|n| *n > 0) {
            reader.read_from_device(&mut vec![0; frames as usize * format.get_blockalign() as usize])?;
        }
    }
    client.stop_stream()?;
    Ok(())
}

/// Something like music: a kick, a hat, a chord and a little noise.
fn beat(t: f64, n: u64) -> f64 {
    let since = t % 0.5;
    let noise = (n.wrapping_mul(0x9E37_79B9_7F4A_7C15) >> 32) as f64 / (1u64 << 31) as f64 - 1.0;
    let kick = (TAU * (50.0 * since + 6.0 * (1.0 - (-since * 30.0).exp()))).sin() * (-since * 9.0).exp();
    let hat = noise * (-((t + 0.25) % 0.5) * 45.0).exp();
    let chord: f64 = (1..=12).map(|k| (TAU * 110.0 * f64::from(k) * t).sin() / f64::from(k).powf(1.4)).sum();
    0.55 * kick + 0.08 * hat + 0.13 * chord + 0.004 * noise
}
