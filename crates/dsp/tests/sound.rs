// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
use feneq_dsp::*;
use std::f64::consts::TAU;

const RATE: f64 = 44_100.0;

fn band(kind: BandKind, freq: f64, gain_db: f64) -> Band {
    Band { kind, freq, gain_db, q: 0.707_099_974_155_426 }
}

/// Ten bands, some of them close to one another, and a lot of bass.
fn strong() -> Sound {
    use BandKind::*;
    let bands = [
        (LowShelf, 91.0, 29.7), (Bell, 20.0, -1.3), (Bell, 64.0, 5.1), (Bell, 114.0, -4.5), (Bell, 179.0, 6.5),
        (Bell, 584.0, -4.9), (Bell, 1273.0, 6.9), (Bell, 1676.0, -3.9), (Bell, 3782.0, -3.3), (HighShelf, 15_958.0, 18.4),
    ];
    Sound { bands: bands.map(|(k, f, g)| band(k, f, g)).to_vec(), limit: LimitMode::Hard, ..Sound::default() }
}

fn program(sound: &Sound) -> Program {
    Program::try_from(sound).unwrap()
}

fn run(sound: &Sound, input: &[[f32; 2]]) -> Vec<[f32; 2]> {
    let mut p = Processor::new(&program(sound), RATE);
    let mut out = input.to_vec();
    p.process(&mut out);
    out.drain(..p.latency_frames());
    out
}

fn sine(freq: f64, amp: f64, seconds: f64) -> Vec<[f32; 2]> {
    (0..(seconds * RATE) as usize).map(|i| [(amp * (TAU * freq * i as f64 / RATE).sin()) as f32; 2]).collect()
}

/// Amplitude of one frequency in the last second of the left channel.
fn level(signal: &[[f32; 2]], freq: f64) -> f64 {
    let tail = &signal[signal.len() - RATE as usize..];
    let (mut s, mut c) = (0.0, 0.0);
    for (i, f) in tail.iter().enumerate() {
        let (sin, cos) = (TAU * freq * i as f64 / RATE).sin_cos();
        s += f64::from(f[0]) * sin;
        c += f64::from(f[0]) * cos;
    }
    (s * s + c * c).sqrt() * 2.0 / tail.len() as f64
}

fn db(ratio: f64) -> f64 {
    20.0 * ratio.max(1e-12).log10()
}

fn peak(signal: &[[f32; 2]]) -> f64 {
    signal.iter().flatten().fold(0.0, |m, v| m.max(f64::from(v.abs())))
}

fn samples(bytes: &[u8]) -> Vec<f32> {
    bytes.as_chunks().0.iter().map(|b| f32::from_le_bytes(*b)).collect()
}

fn reference() -> (Vec<[f32; 2]>, Vec<f64>) {
    let input = samples(include_bytes!("data/reference-input.f32")).into_iter().map(|v| [v; 2]).collect();
    let output = samples(include_bytes!("data/reference-output.f32")).into_iter().map(f64::from).collect();
    (input, output)
}

fn error_db(ours: &[[f32; 2]], expected: &[f64]) -> f64 {
    let (mut error, mut power) = (0.0, 0.0);
    for (o, e) in ours.iter().zip(expected) {
        error += (f64::from(o[0]) - e).powi(2);
        power += e * e;
    }
    10.0 * (error / power).log10()
}

/// Chrome keeps filter memory in 32 bits, which alone puts about -88 dB of rounding noise into this curve.
/// The bar stays close above it: one band off by 0.01 dB already fails.
const CHROME_ROUNDING_DB: f64 = -80.0;

#[test]
fn matches_web_audio() {
    let (input, linear) = reference();
    // 20 dB down, so that nothing reaches full scale and only the curve is compared.
    let quiet = Sound { volume_db: -20.0, ..strong() };
    let expected: Vec<f64> = linear.iter().map(|v| v * 0.1).collect();
    let error = error_db(&run(&quiet, &input), &expected);
    println!("curve differs from Web Audio by {error:.1} dB");
    assert!(error < CHROME_ROUNDING_DB, "{error:.1} dB");

    let mut off = quiet;
    off.bands[6].gain_db += 0.01;
    assert!(error_db(&run(&off, &input), &expected) > CHROME_ROUNDING_DB, "the check must notice a tiny mistake");
}

#[test]
fn overload_is_cut_exactly_like_chrome_cuts_it() {
    let (input, linear) = reference();
    let loud = Sound { volume_db: 20.0, ..strong() };
    let expected: Vec<f64> = linear.iter().map(|v| (v * 10.0).clamp(-1.0, 1.0)).collect();
    assert!(expected.iter().filter(|v| v.abs() == 1.0).count() > 1000, "the reference must really overload");
    let error = error_db(&run(&loud, &input), &expected);
    println!("overload differs from clipped Web Audio by {error:.1} dB");
    assert!(error < CHROME_ROUNDING_DB, "{error:.1} dB");
}

#[test]
fn flat_settings_change_nothing() {
    let input = sine(997.0, 0.5, 0.3);
    let out = run(&Sound::default(), &input);
    assert!(out.iter().zip(&input).all(|(a, b)| (a[0] - b[0]).abs() < 1e-6));
}

#[test]
fn bypass_gives_the_original_in_step_with_the_processed_sound() {
    let input = sine(60.0, 0.4, 0.5);
    let mut p = Processor::new(&program(&strong()).with_bypass(true), RATE);
    let mut out = input.clone();
    p.process(&mut out);
    let late = p.latency_frames();
    assert!(out[late..].iter().zip(&input).all(|(a, b)| a == b));
}

#[test]
fn clean_limit_never_passes_the_ceiling_or_distorts() {
    let sound = Sound { limit: LimitMode::Clean, volume_db: 20.0, ..strong() };
    let out = run(&sound, &sine(50.0, 0.3, 3.0));
    assert!(peak(&out) < 1.0, "peak {}", peak(&out));
    let third = db(level(&out, 150.0) / level(&out, 50.0));
    assert!(third < -40.0, "third harmonic {third:.1} dB");
    let hard = run(&Sound { limit: LimitMode::Hard, ..sound }, &sine(50.0, 0.3, 3.0));
    assert!(db(level(&hard, 150.0) / level(&hard, 50.0)) > -12.0, "hard mode must keep the grit");
}

#[test]
fn clean_limit_catches_sudden_peaks_in_noise() {
    let mut seed = 7u32;
    let mut noise = || {
        seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        (f64::from(seed) / f64::from(u32::MAX) * 2.0 - 1.0) as f32
    };
    let input: Vec<[f32; 2]> = (0..88_200).map(|i| if i % 9000 < 40 { [noise() * 8.0, noise()] } else { [noise() * 0.1; 2] }).collect();
    assert!(peak(&run(&Sound::default(), &input)) < 1.0);
}

#[test]
fn meter_reports_how_far_over_the_top_it_is() {
    let mut p = Processor::new(&program(&Sound { volume_db: 12.0, ..Sound::default() }), RATE);
    assert!((p.process(&mut sine(1000.0, 1.0, 0.5)).over_db() - 12.0).abs() < 0.1);
    assert_eq!(p.process(&mut vec![[0.0; 2]; 4410]).over_db(), 0.0);
}

/// Largest jump in the slope of the wave: a click is a corner, a clean sine has none.
fn roughness(signal: &[[f32; 2]]) -> f64 {
    signal.windows(3).map(|w| (f64::from(w[2][0]) - 2.0 * f64::from(w[1][0]) + f64::from(w[0][0])).abs()).fold(0.0, f64::max)
}

#[test]
fn dragging_and_adding_points_does_not_click() {
    let mut sound = Sound { bands: vec![band(BandKind::Bell, 300.0, -6.0)], ..Sound::default() };
    let mut p = Processor::new(&program(&sound), RATE);
    let mut out = sine(200.0, 0.2, 4.0);
    for (step, chunk) in out.chunks_mut(735).enumerate() {
        match step {
            20..=60 => sound.bands[0].gain_db = -6.0 + (step - 20) as f64 * 0.45,
            61 => sound.bands.push(band(BandKind::LowShelf, 120.0, 9.0)),
            62 => sound.bands.push(band(BandKind::HighCut, 6000.0, 0.0)), // arrives while the last one still fades in
            90 => sound.bands[0].kind = BandKind::HighShelf,
            120 => sound.bands.clear(),
            150 => sound.depth.weight = 1.0,
            180 => sound.volume_db = -20.0,
            _ => {}
        }
        p.set(&program(&sound));
        p.process(chunk);
    }
    // The first chunk holds the start of the tone, which is a corner by itself.
    let out = &out[735..];
    let worst = out.chunks(735).enumerate().map(|(i, c)| (i, roughness(c))).fold((0, 0.0), |m, v| if v.1 > m.1 { v } else { m });
    println!("roughest in step {} at {:.5}, peak {:.2}", worst.0, worst.1, peak(out));
    // Loudest the 200 Hz tone gets here is about +12 dB.
    let smooth = roughness(&sine(200.0, 0.2 * 4.0, 0.2));
    assert!(roughness(out) < smooth * 2.0, "{} against {smooth}", roughness(out));
}

/// Another sound is chosen while this one plays: all the points change at once, some against each other.
#[test]
fn points_that_change_together_neither_click_nor_get_louder_on_the_way() {
    let bell = |freq, gain_db, q| Band { kind: BandKind::Bell, freq, gain_db, q };
    // Four sounds in which the line passes about 0 dB at 200 Hz, though each point there is very strong.
    let sounds: Vec<Sound> = [(0.0, 0.7), (30.0, 1.5), (-30.0, 0.7), (20.0, 6.0)]
        .iter()
        .map(|&(gain, q)| Sound {
            bands: vec![bell(200.0, gain, q), bell(200.0 * 1.01, -gain, q), Band { kind: BandKind::LowShelf, ..band(BandKind::LowShelf, 60.0, gain / 3.0) }],
            ..Sound::default()
        })
        .collect();
    let mut p = Processor::new(&program(&sounds[0]), RATE);
    let mut out = sine(200.0, 0.2, 4.0);
    for (step, chunk) in out.chunks_mut(735).enumerate() {
        // Every frame of the screen brings the points a little further.
        let (now, part) = ((step / 40) % sounds.len(), (step % 40) as f64 / 40.0);
        let (from, to) = (&sounds[now], &sounds[(now + 1) % sounds.len()]);
        let bands = from.bands.iter().zip(&to.bands).map(|(a, b)| Band { gain_db: a.gain_db + (b.gain_db - a.gain_db) * part, q: a.q + (b.q - a.q) * part, ..*a });
        p.set(&program(&Sound { bands: bands.collect(), ..Sound::default() }));
        p.process(chunk);
    }
    let out = &out[735..];
    let loudest = db(peak(out) / 0.2);
    println!("loudest {loudest:.1} dB, roughest {:.5}", roughness(out));
    assert!(loudest < 6.0, "{loudest} dB louder than before");
    assert!(roughness(out) < roughness(&sine(200.0, 0.2 * 2.0, 0.2)) * 1.5, "{}", roughness(out));
}

/// The strongest a point can be, up and down, is what the graph has drawn.
#[test]
fn the_strongest_points_sound_as_they_are_drawn() {
    for gain in [-30.0, -20.0, 20.0, 30.0] {
        for (kind, freq) in [(BandKind::Bell, 1000.0), (BandKind::LowShelf, 3000.0), (BandKind::HighShelf, 300.0)] {
            let sound = Sound { bands: vec![band(kind, freq, gain)], volume_db: -gain / 2.0, ..Sound::default() };
            let sound = Sound { volume_db: sound.volume_db.min(20.0), ..sound };
            let heard = db(level(&run(&sound, &sine(1000.0, 0.01, 2.0)), 1000.0) / 0.01);
            let drawn = response_db(&program(&sound), 1000.0, RATE) + sound.volume_db;
            assert!((heard - drawn).abs() < 0.2, "{kind:?} {gain}: {heard} instead of {drawn}");
        }
    }
}

/// Every control has to work while the sound plays, not only after a restart.
#[test]
fn each_control_works_on_the_fly_and_can_be_turned_back() {
    let depth = Depth::default();
    let changes = [
        ("punch", Sound { depth: Depth { punch: 1.0, ..depth }, ..Sound::default() }, false),
        ("density", Sound { depth: Depth { density: 1.0, ..depth }, ..Sound::default() }, false),
        ("stage", Sound { depth: Depth { stage: 1.0, ..depth }, ..Sound::default() }, false),
        ("weight", Sound { depth: Depth { weight: 1.0, ..depth }, ..Sound::default() }, false),
        ("air", Sound { depth: Depth { air: 1.0, ..depth }, ..Sound::default() }, false),
        ("volume", Sound { volume_db: 9.0, ..Sound::default() }, false),
        ("limit", Sound { limit: LimitMode::Hard, volume_db: 9.0, ..Sound::default() }, false),
        ("soft limit", Sound { limit: LimitMode::Soft, volume_db: 9.0, ..Sound::default() }, false),
        ("limit in between", Sound { limit: LimitMode::Upto(0.5), volume_db: 9.0, ..Sound::default() }, false),
        ("bypass", Sound { volume_db: -6.0, ..Sound::default() }, true),
    ];
    // Hits of a drum with a cymbal, a different sound on each side, loud enough for the limiter.
    let hit = |i: usize, freq: f64| {
        let t = i as f64 / RATE;
        (((TAU * freq * t).sin() * 0.7 + (TAU * 200.0 * freq * t).sin() * 0.08) * (-(t % 0.25) * 12.0).exp()) as f32
    };
    let second = |n: usize| -> Vec<[f32; 2]> { (0..RATE as usize).map(|i| i + n * RATE as usize).map(|i| [hit(i, 60.0), hit(i, 90.0)]).collect() };
    let far = |a: &[[f32; 2]], b: &[[f32; 2]]| a.iter().flatten().zip(b.iter().flatten()).fold(0.0, |m: f64, (a, b)| m.max(f64::from((a - b).abs())));
    for (name, sound, bypass) in changes {
        let (before, after) = (program(&Sound { volume_db: if bypass { -6.0 } else { 0.0 }, ..Sound::default() }), program(&sound).with_bypass(bypass));
        let always = |program: &Program| {
            let mut p = Processor::new(program, RATE);
            (0..5).map(second).map(|mut s| (p.process(&mut s), s).1).collect::<Vec<_>>()
        };
        let (never, constantly) = (always(&before), always(&after));
        let mut p = Processor::new(&before, RATE);
        let heard: Vec<_> = (0..5).map(second).enumerate().map(|(n, mut s)| {
            if n == 1 { p.set(&after) }
            if n == 3 { p.set(&before) }
            p.process(&mut s);
            s
        }).collect();
        assert!(far(&never[2], &constantly[2]) > 0.02, "{name}: the test sound does not show this control");
        assert!(far(&heard[2], &constantly[2]) < 0.002, "{name} is not applied: {}", far(&heard[2], &constantly[2]));
        assert!(far(&heard[4], &never[4]) < 0.002, "{name} is not turned back: {}", far(&heard[4], &never[4]));
    }
}

#[test]
fn latest_settings_win_after_a_burst_of_changes() {
    let mut p = Processor::new(&program(&Sound::default()), RATE);
    for n in 1..=8 {
        let bands = (0..n).map(|_| band(BandKind::Bell, 1000.0, 1.5)).collect();
        p.set(&program(&Sound { bands, ..Sound::default() }));
        p.process(&mut [[0.0; 2]; 64]);
    }
    let mut out = sine(1000.0, 0.05, 2.0);
    p.process(&mut out);
    assert!((db(level(&out, 1000.0) / 0.05) - 12.0).abs() < 0.05);
}

#[test]
fn survives_garbage_from_outside() {
    let mut p = Processor::new(&program(&strong()), RATE);
    let mut bad = vec![[f32::NAN, f32::INFINITY]; 500];
    bad.extend(vec![[f32::MAX, f32::MIN]; 500]);
    p.process(&mut bad);
    assert!(bad.iter().flatten().all(|v| v.is_finite() && v.abs() <= 1.0));
    let mut out = sine(1000.0, 0.01, 3.0);
    p.process(&mut out);
    let expected = level(&run(&strong(), &sine(1000.0, 0.01, 3.0)), 1000.0);
    assert!((level(&out, 1000.0) / expected - 1.0).abs() < 0.01, "must recover");
}

#[test]
fn silence_stays_silent_with_everything_on() {
    let depth = Depth { weight: 1.0, punch: 1.0, density: 1.0, stage: 1.0, air: 1.0 };
    let out = run(&Sound { depth, ..strong() }, &vec![[0.0; 2]; 44_100]);
    assert_eq!(peak(&out), 0.0);
}

#[test]
fn density_adds_bass_overtones_and_leaves_the_rest_alone() {
    let sound = Sound { depth: Depth { density: 1.0, ..Depth::default() }, ..Sound::default() };
    for amp in [0.02, 0.2] {
        let out = run(&sound, &sine(50.0, amp, 3.0));
        for overtone in [100.0, 150.0] {
            let got = db(level(&out, overtone) / amp);
            assert!((-14.0..0.0).contains(&got), "{overtone} Hz at {got:.1} dB for level {amp}");
        }
        // Everything above the two intended overtones stays well below them.
        assert!(db(level(&out, 250.0) / amp) < -20.0, "fifth at {:.1} dB", db(level(&out, 250.0) / amp));
    }
    let high = run(&sound, &sine(3000.0, 0.2, 2.0));
    assert!((db(level(&high, 3000.0) / 0.2)).abs() < 0.1);
}

#[test]
fn punch_lifts_the_hit_but_not_a_steady_tone() {
    let sound = Sound { depth: Depth { punch: 1.0, ..Depth::default() }, ..Sound::default() };
    let steady = run(&sound, &sine(90.0, 0.2, 3.0));
    assert!(db(level(&steady, 90.0) / 0.2).abs() < 1.5, "{:.2} dB", db(level(&steady, 90.0) / 0.2));
    let onset = peak(&steady[..(0.06 * RATE) as usize]);
    assert!(db(onset / 0.2) > 4.0, "{:.2} dB", db(onset / 0.2));
}

#[test]
fn stage_widens_sides_centres_bass_and_keeps_mono() {
    let sound = Sound { depth: Depth { stage: 1.0, ..Depth::default() }, ..Sound::default() };
    let mono = sine(400.0, 0.2, 1.5);
    assert!(run(&sound, &mono).iter().zip(&mono).all(|(a, b)| (a[0] - b[0]).abs() < 1e-6));
    let sides = |freq| sine(freq, 0.1, 2.0).into_iter().map(|f| [f[0], -f[1]]).collect::<Vec<_>>();
    assert!((db(level(&run(&sound, &sides(2000.0)), 2000.0) / 0.1) - 6.0).abs() < 0.5);
    assert!(db(level(&run(&sound, &sides(35.0)), 35.0) / 0.1) < -8.0);
}

#[test]
fn bad_settings_are_refused_or_pulled_into_range() {
    let with = |b: Band| Program::try_from(&Sound { bands: vec![b], ..Sound::default() });
    assert_eq!(with(band(BandKind::Bell, f64::NAN, 0.0)), Err(SoundError::NotFinite("band frequency")));
    assert_eq!(with(band(BandKind::Bell, 100.0, f64::INFINITY)), Err(SoundError::NotFinite("band gain")));
    let many = Sound { bands: vec![band(BandKind::Bell, 100.0, 1.0); MAX_BANDS + 1], ..Sound::default() };
    assert_eq!(Program::try_from(&many), Err(SoundError::TooManyBands(MAX_BANDS + 1)));
    let wild = with(Band { kind: BandKind::Bell, freq: -5.0, gain_db: 900.0, q: 0.0 }).unwrap();
    assert_eq!((wild.bands()[0].freq, wild.bands()[0].gain_db, wild.bands()[0].q), (10.0, 30.0, 0.1));
    let full = Sound { bands: vec![band(BandKind::Bell, 1000.0, 0.5); MAX_BANDS], ..Sound::default() };
    assert!((db(level(&run(&full, &sine(1000.0, 0.01, 2.0)), 1000.0) / 0.01) - 16.0).abs() < 0.1);
}

#[test]
fn works_at_every_common_sample_rate() {
    for rate in [8_000.0, 22_050.0, 48_000.0, 96_000.0, 192_000.0] {
        let mut p = Processor::new(&program(&Sound { depth: Depth { weight: 0.5, punch: 0.5, density: 0.5, stage: 0.5, air: 1.0 }, ..strong() }), rate);
        let mut out = vec![[0.3f32, -0.2]; rate as usize / 4];
        p.process(&mut out);
        assert!(out.iter().flatten().all(|v| v.is_finite() && v.abs() <= 1.0), "{rate} Hz");
    }
}

#[test]
fn settings_survive_a_round_trip_through_json() {
    let sound = Sound { depth: Depth { punch: 0.4, ..Depth::default() }, ..strong() };
    let json = serde_json::to_string(&sound).unwrap();
    assert_eq!(serde_json::from_str::<Sound>(&json).unwrap(), sound);
    assert_eq!(serde_json::from_str::<Sound>("{}").unwrap(), Sound::default());
}

/// Not a benchmark, a tripwire: the audio thread has 10 ms per 10 ms of sound and must use a small part of it.
#[test]
fn is_far_faster_than_real_time() {
    let bands = vec![band(BandKind::Bell, 1000.0, 1.0); MAX_BANDS];
    let depth = Depth { weight: 1.0, punch: 1.0, density: 1.0, stage: 1.0, air: 1.0 };
    let mut p = Processor::new(&program(&Sound { bands, depth, ..Sound::default() }), RATE);
    let mut audio = sine(80.0, 0.3, 4.0);
    let start = std::time::Instant::now();
    p.process(&mut audio);
    let share = start.elapsed().as_secs_f64() / 4.0;
    println!("uses {:.1}% of real time with everything on", share * 100.0);
    assert!(share < 0.25);
}

/// The browser has this core as a separate file, and it may be left behind. Its test compares it with this one;
/// to write it anew: `FENEQ_WRITE=1 cargo test -p feneq-dsp browser`, then `npm run extension`.
#[test]
fn the_browser_has_the_same_sound_to_compare_with() {
    let sound = Sound { limit: LimitMode::Upto(0.4), volume_db: 20.0, ..strong() };
    let mut p = Processor::new(&program(&sound), RATE);
    let mut out: Vec<[f32; 2]> = (0..128 * 100).map(|i| i as f64 / RATE).map(|t| [(0.05 * (TAU * 60.0 * t).sin() + 0.05 * (TAU * 900.0 * t).sin() + 0.01 * (TAU * 9000.0 * t).sin()) as f32; 2]).collect();
    p.process(&mut out);
    let now: Vec<f32> = out.iter().map(|f| f[0]).collect();
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/data/soft-output.f32");
    if std::env::var_os("FENEQ_WRITE").is_some() {
        std::fs::write(path, now.iter().flat_map(|v| v.to_le_bytes()).collect::<Vec<_>>()).unwrap();
    }
    let saved = samples(&std::fs::read(path).unwrap());
    assert_eq!(saved.len(), now.len());
    let far = saved.iter().zip(&now).fold(0.0f32, |m, (a, b)| m.max((a - b).abs()));
    assert!(far < 1e-4, "differs by {far}");
}

/// The window draws the curve with its own copy of the formulas. Both sides check themselves against
/// this file; to write it anew: `FENEQ_WRITE=1 cargo test -p feneq-dsp drawn`.
#[test]
fn the_drawn_curve_is_the_real_one() {
    let kinds = [BandKind::Bell, BandKind::LowShelf, BandKind::HighShelf, BandKind::LowCut, BandKind::HighCut];
    let mut sounds: Vec<Sound> = kinds
        .into_iter()
        .flat_map(|kind| [(40.0, 12.0, 0.4), (1500.0, -9.0, 3.0), (15_000.0, 6.0, 1.0)].map(|(freq, gain_db, q)| Band { kind, freq, gain_db, q }))
        .map(|band| Sound { bands: vec![band], ..Default::default() })
        .collect();
    sounds.push(Sound { depth: Depth { weight: 0.6, air: 0.8, ..Default::default() }, ..strong() });
    let freqs = [20.0, 45.0, 90.0, 300.0, 1000.0, 3000.0, 9000.0, 16_000.0, 20_000.0];
    let cases: Vec<_> = sounds
        .iter()
        .map(|sound| {
            let program = Program::try_from(sound).unwrap();
            let db = freqs.map(|f| (response_db(&program, f, 48_000.0) * 1000.0).round() / 1000.0);
            serde_json::json!({ "sound": sound, "db": db })
        })
        .collect();
    let now = serde_json::json!({ "sampleRate": 48_000, "freqs": freqs, "cases": cases });
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/data/response.json");
    if std::env::var_os("FENEQ_WRITE").is_some() {
        std::fs::write(path, serde_json::to_string_pretty(&now).unwrap()).unwrap();
    }
    let saved: serde_json::Value = serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
    assert_eq!(saved, now);
}

const VOICE_HZ: f64 = 1000.0;

/// The same voice, over a bass or alone.
fn voice_and_bass(voice: f64, bass: f64, with_bass: bool) -> Vec<[f32; 2]> {
    (0..(3.0 * RATE) as usize)
        .map(|i| {
            let t = i as f64 / RATE;
            let low = if with_bass { bass * (TAU * 50.0 * t).sin() } else { 0.0 };
            [(voice * (TAU * VOICE_HZ * t).sin() + low) as f32; 2]
        })
        .collect()
}

fn loud(limit: LimitMode) -> Sound {
    Sound { limit, volume_db: 20.0, ..Sound::default() }
}

/// The bass used to press the whole sound down, so a song jumped up wherever the bass stopped.
#[test]
fn the_voice_is_as_loud_with_the_bass_as_without_it() {
    for limit in [LimitMode::Clean, LimitMode::Soft] {
        let heard = |bass| level(&run(&loud(limit), &voice_and_bass(0.03, 0.4, bass)), VOICE_HZ);
        let jump = db(heard(false) / heard(true));
        println!("{limit:?}: the voice jumps by {jump:.2} dB");
        // It was 12.7 dB. In music, where the bass comes in hits, about half of this is left.
        assert!(jump.abs() < 2.5, "{limit:?}: {jump:.1} dB louder without the bass");
    }
}

/// Pressing the bass alone takes its body away. Soft gives it back, and does not tear the voice as the hard one does.
#[test]
fn a_soft_limit_fills_the_bass_and_keeps_the_voice_clean() {
    let heard = |limit| run(&loud(limit), &voice_and_bass(0.03, 0.4, true));
    let (clean, soft, hard) = (heard(LimitMode::Clean), heard(LimitMode::Soft), heard(LimitMode::Hard));
    let bass = |signal: &[[f32; 2]]| (1..=9).step_by(2).map(|n| level(signal, 50.0 * f64::from(n)).powi(2)).sum::<f64>();
    let fuller = 10.0 * (bass(&soft) / bass(&clean)).log10();
    // What the bass does to the voice is heard at both sides of it, two waves of the bass away.
    let torn = |signal: &[[f32; 2]]| db((level(signal, 900.0) + level(signal, 1100.0)) / level(signal, VOICE_HZ));
    println!("bass fuller by {fuller:.1} dB, voice torn: clean {:.1}, soft {:.1}, hard {:.1} dB", torn(&clean), torn(&soft), torn(&hard));
    assert!(fuller > 1.0, "only {fuller:.1} dB");
    assert!(torn(&soft) < torn(&hard) - 10.0, "{:.1} against {:.1}", torn(&soft), torn(&hard));
}

fn noise(count: usize, loudest: f64) -> Vec<[f32; 2]> {
    let mut seed = 11u32;
    let mut next = || {
        seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        ((f64::from(seed) / f64::from(u32::MAX) * 2.0 - 1.0) * loudest) as f32
    };
    (0..count).map(|_| [next(), next()]).collect()
}

/// A song that needs no pressing has to come out as it went in.
#[test]
fn what_fits_is_left_alone() {
    for limit in [LimitMode::Clean, LimitMode::Soft, LimitMode::Upto(0.5)] {
        // As loud as a finished song, and a quiet one made louder.
        for (volume_db, loudest) in [(0.0, 0.9), (20.0, 0.01)] {
            let input = noise(RATE as usize, loudest);
            let out = run(&Sound { limit, volume_db, ..Sound::default() }, &input);
            let gain = 10f64.powf(volume_db / 20.0);
            let far = out.iter().flatten().zip(input.iter().flatten()).map(|(a, b)| (f64::from(*a) - f64::from(*b) * gain).abs()).fold(0.0, f64::max);
            assert!(far < 1e-6, "{limit:?} at {volume_db} dB: changed by {far}");
        }
    }
}

#[test]
fn nothing_passes_full_scale_at_any_rate() {
    for rate in [8000.0, 16_000.0, 44_100.0, 48_000.0, 192_000.0] {
        for limit in [LimitMode::Clean, LimitMode::Soft, LimitMode::Upto(0.4), LimitMode::Upto(0.95), LimitMode::Hard] {
            for volume_db in [0.0, 5.0, 20.0] {
                let mut p = Processor::new(&program(&Sound { limit, volume_db, ..strong() }), rate);
                let mut out = noise(rate as usize / 2, 1.0);
                p.process(&mut out);
                assert!(out.iter().flatten().all(|v| v.is_finite() && v.abs() <= 1.0), "{limit:?} at {rate} Hz, {volume_db} dB: {}", peak(&out));
                assert!(peak(&out) > 0.5, "{limit:?} at {rate} Hz is too quiet: {}", peak(&out));
            }
        }
    }
}

/// The program adds this to what the capture itself takes.
#[test]
fn the_delay_stays_short() {
    for rate in [8000.0, 48_000.0, 192_000.0] {
        let late = Processor::new(&Program::neutral(), rate).latency_frames() as f64 / rate;
        assert!(late < 0.0145, "{:.1} ms at {rate} Hz", late * 1000.0);
    }
}

/// Everything the output has besides these tones, against the tones themselves.
fn dirt(sound: &Sound, tones: &[(f64, f64)]) -> f64 {
    let input: Vec<_> = (0..(3.0 * RATE) as usize)
        .map(|i| [tones.iter().map(|(freq, amp)| amp * (TAU * freq * i as f64 / RATE).sin()).sum::<f64>() as f32; 2])
        .collect();
    let out = run(sound, &input);
    let tail = &out[out.len() - RATE as usize..];
    let whole = tail.iter().map(|f| f64::from(f[0]).powi(2)).sum::<f64>() / tail.len() as f64;
    let wanted: f64 = tones.iter().map(|(freq, _)| level(&out, *freq).powi(2) / 2.0).sum();
    10.0 * ((whole - wanted).max(1e-14) / wanted).log10()
}

/// Too loud without the volume being up: by the top slider, by points that add up, by a sharp cut.
#[test]
fn a_soft_limit_does_not_tear_what_other_controls_made_too_loud() {
    let bell = |freq| band(BandKind::Bell, freq, 6.0);
    let sharp = Band { q: 11.0, ..band(BandKind::HighCut, 1000.0, 0.0) };
    let cases = [
        ("the top", Sound { depth: Depth { air: 1.0, ..Depth::default() }, ..Sound::default() }, vec![(1000.0, 0.45), (12_000.0, 0.45)]),
        ("points together", Sound { bands: vec![bell(900.0), bell(1000.0), bell(1100.0)], volume_db: -6.0, ..Sound::default() }, vec![(1000.0, 0.7)]),
        ("a sharp cut", Sound { bands: vec![sharp], ..Sound::default() }, vec![(1000.0, 0.7)]),
    ];
    for (name, sound, tones) in cases {
        let [soft, hard] = [LimitMode::Soft, LimitMode::Hard].map(|limit| dirt(&Sound { limit, ..sound.clone() }, &tones));
        println!("{name}: soft {soft:.0} dB, hard {hard:.0} dB");
        assert!(hard > -35.0, "{name}: not too loud at all, {hard:.0} dB");
        assert!(soft < -50.0, "{name}: {soft:.0} dB of dirt");
    }
}

/// A bass between the parts is in both of them.
#[test]
fn a_clean_limit_is_clean_at_any_pitch() {
    for freq in [40.0, 90.0, 120.0, 150.0, 180.0, 220.0, 400.0, 3000.0, 7500.0, 11_000.0] {
        let dirt = dirt(&loud(LimitMode::Clean), &[(freq, 0.3)]);
        assert!(dirt < -40.0, "{freq} Hz: {dirt:.0} dB of dirt");
    }
}

/// At 0 dB nothing is pressed, and from there on everything is ready to be. There must be no step between.
#[test]
fn the_volume_leaves_zero_without_a_click() {
    // A finished song: the bass by itself is higher than the whole.
    let song = |i: usize| ((TAU * 50.0 * i as f64 / RATE).sin() * 1.6).tanh() * 0.95 / 1.6f64.tanh();
    let input: Vec<_> = (0..(2.0 * RATE) as usize).map(|i| [song(i) as f32; 2]).collect();
    let steady = roughness(&input[4410..]);
    for limit in [LimitMode::Clean, LimitMode::Soft] {
        for volume_db in [0.1, 1.0, 20.0] {
            for (from, to) in [(0.0, volume_db), (volume_db, 0.0)] {
                let set = |volume_db| program(&Sound { limit, volume_db, ..Sound::default() });
                let mut p = Processor::new(&set(from), RATE);
                let mut out = input.clone();
                let (before, after) = out.split_at_mut(RATE as usize);
                p.process(before);
                p.set(&set(to));
                p.process(after);
                // A step here was 0.078 of the full scale.
                let corner = roughness(&out[4410..]) - steady;
                println!("{limit:?} {from} to {to} dB: a corner of {corner:.4}");
                assert!(corner < 0.01, "{limit:?} {from} to {to} dB: {corner}");
            }
        }
    }
}

fn tones(parts: &[(f64, f64)], seconds: f64) -> Vec<[f32; 2]> {
    (0..(seconds * RATE) as usize).map(|i| [parts.iter().map(|(freq, amp)| amp * (TAU * freq * i as f64 / RATE).sin()).sum::<f64>() as f32; 2]).collect()
}

/// A real bass has overtones, and they reach up to where the voice begins.
#[test]
fn the_voice_does_not_jump_whatever_the_bass_is() {
    let with = |voice: f64, bass: &[(f64, f64)]| [&[(VOICE_HZ, voice)], bass].concat();
    let heard = |sound: &Sound, parts: &[(f64, f64)]| db(level(&run(sound, &tones(parts, 3.0)), VOICE_HZ));
    let rich = |freq: f64| vec![(freq, 0.3), (freq * 2.0, 0.09), (freq * 3.0, 0.045), (freq * 4.0, 0.024)];
    // Overtones of the higher ones are the middle of the sound already.
    let basses = [rich(41.0), rich(50.0), rich(80.0), rich(100.0), vec![(140.0, 0.3)], vec![(180.0, 0.3)]];
    for bass in basses {
        let freq = bass[0].0;
        let jump = heard(&loud(LimitMode::Soft), &with(0.03, &[])) - heard(&loud(LimitMode::Soft), &with(0.03, &bass));
        println!("a bass of {freq} Hz: the voice jumps by {jump:.1} dB");
        assert!(jump.abs() < 3.0, "{jump:.1} dB with a bass of {freq} Hz");
    }
    // A voice that is over its own share as well.
    for volume_db in [6.0, 12.0, 20.0] {
        let sound = Sound { volume_db, ..loud(LimitMode::Soft) };
        let jump = heard(&sound, &with(0.4, &[])) - heard(&sound, &with(0.4, &[(50.0, 0.4)]));
        println!("at +{volume_db} dB a loud voice jumps by {jump:.1} dB");
        assert!(jump.abs() < 2.0, "{jump:.1} dB at +{volume_db} dB");
    }
}

/// The voice has less than the whole scale once the sound is made loud, but the slider must not feel turned around.
#[test]
fn more_volume_never_makes_the_voice_noticeably_quieter() {
    for parts in [&[(VOICE_HZ, 0.8)][..], &[(VOICE_HZ, 0.4), (50.0, 0.4)]] {
        let mut best = f64::NEG_INFINITY;
        for volume_db in [0.0, 1.0, 2.0, 3.0, 4.0, 6.0, 9.0, 12.0, 20.0] {
            let now = db(level(&run(&Sound { volume_db, ..loud(LimitMode::Soft) }, &tones(parts, 3.0)), VOICE_HZ));
            println!("+{volume_db} dB: {now:.1} dB");
            assert!(now > best - 1.7, "+{volume_db} dB: {now:.1} after {best:.1} dB");
            best = best.max(now);
        }
    }
}

/// How far a quiet voice is raised shortly after something loud, out of the 20 dB of the volume.
fn raised_after(loud_seconds: f64, loudness: f64) -> f64 {
    let at = |i: usize| (TAU * VOICE_HZ * i as f64 / RATE).sin();
    let (start, end) = (RATE as usize, ((1.0 + loud_seconds) * RATE) as usize);
    let input: Vec<_> = (0..end + RATE as usize).map(|i| [(at(i) * if (start..end).contains(&i) { loudness } else { 0.03 }) as f32; 2]).collect();
    let out = run(&loud(LimitMode::Soft), &input);
    let moment = end + (0.2 * RATE) as usize;
    db(peak(&out[moment..moment + 882]) / 0.03)
}

/// The voice must not swell in every pause, and a single click must not leave a hole.
#[test]
fn the_gain_comes_back_slowly_after_a_phrase_and_quickly_after_a_click() {
    let (phrase, click) = (raised_after(1.0, 0.5), raised_after(0.005, 0.5));
    println!("raised by {phrase:.1} dB after a phrase, by {click:.1} dB after a click");
    assert!(phrase < 16.5, "{phrase:.1} dB");
    assert!(click > 18.5, "{click:.1} dB");
}

/// The user's words: the bass is squeezed and does not open up. Cutting it flat is as full as a bass can get.
#[test]
fn a_soft_bass_is_nearly_as_strong_as_a_hard_one() {
    let odd = |signal: &[[f32; 2]]| (1..=9).step_by(2).map(|n| level(signal, 50.0 * f64::from(n)).powi(2)).sum::<f64>();
    let [soft, hard] = [LimitMode::Soft, LimitMode::Hard].map(|limit| odd(&run(&loud(limit), &tones(&[(50.0, 0.4)], 3.0))));
    let steady = 10.0 * (soft / hard).log10();
    // A drum twice a second, from 40 to 200 ms after each hit.
    let drum: Vec<_> = (0..(3.0 * RATE) as usize).map(|i| i as f64 / RATE).map(|t| [(0.4 * (TAU * 55.0 * t).sin() * (-(t % 0.5) * 8.0).exp()) as f32; 2]).collect();
    let body = |signal: &[[f32; 2]]| signal.iter().enumerate().filter(|(i, _)| (0.04..0.2).contains(&((*i as f64 / RATE) % 0.5))).map(|(_, f)| f64::from(f[0]).powi(2)).sum::<f64>();
    let [soft, hard] = [LimitMode::Soft, LimitMode::Hard].map(|limit| body(&run(&loud(limit), &drum)));
    let hits = 10.0 * (soft / hard).log10();
    println!("against the hard one: steady {steady:.1} dB, hits {hits:.1} dB");
    assert!(steady > -2.5, "steady {steady:.1} dB");
    assert!(hits > -2.5, "hits {hits:.1} dB");
}

/// The user's words: the bass in the soft mode is dirty, while the hard one is still clean at the same volume.
#[test]
fn a_soft_bass_is_clean() {
    let dirt = |limit, amp: f64, from: usize| {
        let out = run(&loud(limit), &tones(&[(50.0, amp)], 3.0));
        10.0 * ((from..80).map(|n| level(&out, 50.0 * n as f64).powi(2)).sum::<f64>() / level(&out, 50.0).powi(2)).log10()
    };
    // Just under the full scale: nothing has to be done to it yet.
    let fits = dirt(LimitMode::Soft, 0.08, 2);
    println!("a bass that fits: {fits:.0} dB of dirt");
    assert!(fits < -80.0, "{fits:.1} dB");
    for amp in [0.12, 0.2, 0.4, 0.8] {
        let [soft, rasp, hard] = [dirt(LimitMode::Soft, amp, 2), dirt(LimitMode::Soft, amp, 7), dirt(LimitMode::Hard, amp, 2)];
        println!("{amp}: soft {soft:.1} dB, of it above 300 Hz {rasp:.1}, hard {hard:.1}");
        assert!(soft < -20.0, "{soft:.1} dB at {amp}");
        assert!(rasp < -40.0, "{rasp:.1} dB above 300 Hz at {amp}");
    }
}

/// The user's words: the voice is not as clear. It is the top that makes it so, and cutting it flat leaves it bright.
#[test]
fn a_soft_limit_keeps_the_top_bright() {
    let bright = [(8600.0, 0.1), (10_100.0, 0.1), (12_300.0, 0.1)];
    for (voice, bass) in [(0.05, 0.0), (0.05, 0.2)] {
        let parts = [&bright[..], &[(VOICE_HZ, voice), (50.0, bass)]].concat();
        let top = |limit| { let out = run(&loud(limit), &tones(&parts, 3.0)); bright.iter().map(|(freq, _)| level(&out, *freq).powi(2)).sum::<f64>() };
        let lost = 10.0 * (top(LimitMode::Soft) / top(LimitMode::Hard)).log10();
        println!("the top against the hard one: {lost:.1} dB with a bass of {bass}");
        assert!(lost > -3.0, "{lost:.1} dB with a bass of {bass}");
    }
}

#[test]
fn a_limit_is_saved_as_a_number_and_read_as_a_word_too() {
    let read = |json: &str| serde_json::from_str::<Sound>(json).map(|sound| sound.limit).ok();
    assert_eq!(read(r#"{"limit":"clean"}"#), Some(LimitMode::Clean));
    assert_eq!(read(r#"{"limit":"soft"}"#), Some(LimitMode::Upto(0.0)));
    assert_eq!(read(r#"{"limit":"hard"}"#), Some(LimitMode::Upto(1.0)));
    assert_eq!(read(r#"{"limit":0.3}"#), Some(LimitMode::Upto(0.3)));
    assert_eq!(read(r#"{"limit":1}"#), Some(LimitMode::Upto(1.0)));
    assert_eq!(read(r#"{"limit":"loud"}"#), None);
    for limit in [LimitMode::Clean, LimitMode::Upto(0.0), LimitMode::Upto(0.35), LimitMode::Upto(1.0)] {
        assert_eq!(read(&serde_json::to_string(&loud(limit)).unwrap()), Some(limit));
    }
    assert!(Program::try_from(&loud(LimitMode::Upto(f64::NAN))).is_err());
    let of = |hardness| program(&loud(LimitMode::Upto(hardness))).limit();
    assert_eq!([of(-1.0), of(7.0)], [LimitMode::Soft, LimitMode::Hard]);
}

/// Every step of the slider is heard, and none is a leap.
#[test]
fn between_soft_and_hard_the_bass_grows_step_by_step() {
    let measure = |hardness: f64, voice: f64, bass: f64| {
        let out = run(&loud(LimitMode::Upto(hardness)), &tones(&[(50.0, bass), (VOICE_HZ, voice)], 3.0));
        assert!(peak(&out) <= 1.0, "{hardness}: {}", peak(&out));
        [db(level(&out, 50.0)), db(level(&out, VOICE_HZ))]
    };
    let steps: Vec<_> = (0..=10).map(|i| measure(f64::from(i) / 10.0, 0.05, 0.3)).collect();
    println!("bass and voice: {steps:.1?}");
    for (i, pair) in steps.windows(2).enumerate() {
        assert!((-0.2..2.0).contains(&(pair[1][0] - pair[0][0])), "the bass from {i} to {}: {pair:.1?}", i + 1);
        assert!((-3.0..0.5).contains(&(pair[1][1] - pair[0][1])), "the voice from {i} to {}: {pair:.1?}", i + 1);
    }
    // What the slider is for: in the middle a sound a little too loud is as strong as when cut flat, and one far too loud keeps the voice.
    let [[middle, _], [hard, _]] = [0.5, 1.0].map(|h| measure(h, 0.02, 0.14));
    assert!((middle - hard).abs() < 0.7, "{middle:.1} against {hard:.1} dB");
    let [[_, middle], [_, hard]] = [0.5, 1.0].map(|h| measure(h, 0.05, 0.6));
    println!("the voice far over the scale: {middle:.1} in the middle, {hard:.1} dB when hard");
    assert!(middle > hard + 4.0, "{middle:.1} against {hard:.1} dB");
}
