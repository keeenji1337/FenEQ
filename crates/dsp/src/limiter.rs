// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
//! What happens above full scale: the bass, the voice and the top are pressed down apart, or everything is cut flat.
//!
//! One gain for the whole sound would make the voice quieter with every hit of the bass, and louder once
//! the bass is gone. Here the voice has a place of its own, and the bass takes what is left.

use crate::Frame;
use crate::biquad::{Coeffs, Memory};
use crate::smooth::{Smooth, one_pole};
use crate::sound::{LimitMode, Program};

/// Just under full scale, so later rounding cannot reach it.
pub(crate) const CEILING: f64 = 0.985;
const LOOK_AHEAD_SECONDS: f64 = 0.003;
const SETTINGS_SECONDS: f64 = 0.02;

/// High enough for the overtones of a bass: in the part of the voice they would press the voice down.
const BASS_BELOW_HZ: f64 = 200.0;
const TOP_ABOVE_HZ: f64 = 7500.0;
/// Overtones that bending gives the bass are kept up to here. Higher ones are the rasp of a torn speaker.
const WARM_BELOW_HZ: f64 = 300.0;

// Shares of the full scale in a sound made much louder than it was. Together they are more than there is:
// the parts seldom peak at once, and then the bass gives way.
const BASS_SHARE: f64 = 0.98;
const VOICE_SHARE: f64 = 0.85;
const TOP_SHARE: f64 = 0.7;

/// How the bass is held under its share, and all the parts together under the ceiling.
#[derive(Clone, Copy)]
struct Manner {
    /// How many times over its share a steady bass may go before it is bent, and how many a hit may.
    steady: f64,
    hit: f64,
    /// From which part of its share the bass is bent. The lower, the more overtones.
    bass_knee: f64,
    /// The same for the top. Cymbals are noise already: bent, they stay bright, and nobody hears it.
    top_hit: f64,
    top_knee: f64,
    /// How far over the ceiling the parts may add up, and from where the sum is bent.
    spare: f64,
    knee: f64,
    /// How far over the ceiling the voice and the top may add up before they are pressed once more.
    rest_spare: f64,
    /// The bass gives way to the voice down to here and no further.
    least: f64,
}

/// A steady bass stays a clean wave.
const CLEAN: Manner = Manner { steady: 0.95, hit: 2.0, bass_knee: 0.95, top_hit: 1.0, top_knee: 1.0, spare: 0.0, knee: 1.0, rest_spare: 0.0, least: 0.1 };
/// Close to a clean wave, only a little fuller, and the hits are let through. The top is bent rather than pressed:
/// it is what makes a voice clear.
const SOFT: Manner = Manner { steady: 1.15, hit: 2.5, bass_knee: 0.85, top_hit: 8.0, top_knee: 0.3, spare: 0.25, knee: 0.8, rest_spare: 0.3, least: 0.7 };
/// How far over the full scale the parts are let near the hard end. More would leave most of the slider without any effect.
const REACH_DB: f64 = 11.0;
/// From here the slider turns into cutting flat and nothing else.
const ONLY_HARD_FROM: f64 = 0.9;

/// Nothing to make room for: whatever fits is left as it is.
const AS_IT_IS: Manner = Manner { steady: 1.0, hit: 1.0, bass_knee: 1.0, top_hit: 1.0, top_knee: 1.0, spare: 0.0, knee: 1.0, rest_spare: 0.0, least: 0.25 };

impl Manner {
    fn towards(self, to: Self, part: f64) -> Self {
        let mix = |from: f64, to: f64| from + (to - from) * part;
        Self {
            steady: mix(self.steady, to.steady),
            hit: mix(self.hit, to.hit),
            bass_knee: mix(self.bass_knee, to.bass_knee),
            top_hit: mix(self.top_hit, to.top_hit),
            top_knee: mix(self.top_knee, to.top_knee),
            spare: mix(self.spare, to.spare),
            knee: mix(self.knee, to.knee),
            rest_spare: mix(self.rest_spare, to.rest_spare),
            least: mix(self.least, to.least),
        }
    }
}

/// Fixed-size delay line.
pub(crate) struct Delay {
    buffer: Vec<Frame>,
    at: usize,
}

impl Delay {
    pub fn new(frames: usize) -> Self {
        Self { buffer: vec![[0.0; 2]; frames.max(1)], at: 0 }
    }
    pub fn frames(&self) -> usize {
        self.buffer.len()
    }
    #[inline]
    pub fn next(&mut self, frame: Frame) -> Frame {
        let out = std::mem::replace(&mut self.buffer[self.at], frame);
        self.at = (self.at + 1) % self.buffer.len();
        out
    }
}

/// Smallest of the last `window` values, in constant time per sample on average.
struct SlidingMin {
    /// (sample number, value), values rising from front to back.
    queue: Vec<(u64, f64)>,
    head: usize,
    len: usize,
    window: u64,
    now: u64,
}

impl SlidingMin {
    fn new(window: usize) -> Self {
        Self { queue: vec![(0, 1.0); window + 1], head: 0, len: 0, window: window as u64, now: 0 }
    }
    #[inline]
    fn next(&mut self, value: f64) -> f64 {
        let size = self.queue.len();
        while self.len > 0 && self.queue[(self.head + self.len - 1) % size].1 >= value {
            self.len -= 1;
        }
        self.queue[(self.head + self.len) % size] = (self.now, value);
        self.len += 1;
        if self.queue[self.head].0 + self.window <= self.now {
            self.head = (self.head + 1) % size;
            self.len -= 1;
        }
        self.now += 1;
        self.queue[self.head].1
    }
}

/// Presses one part of the sound under its ceiling, and is already down when the peak comes.
struct Press {
    delay: Delay,
    look_ahead: usize,
    lowest: SlidingMin,
    held: f64,
    /// Where the gain mostly is. Back to it after a single peak is quick, further up is slow,
    /// so the voice does not swell in every pause.
    usual: f64,
    quick: f64,
    slow: f64,
    /// Moving average over the look-ahead: the gain arrives at its lowest exactly with the peak.
    recent: Vec<f64>,
    recent_at: usize,
    recent_sum: f64,
}

impl Press {
    fn new([hold, quick, slow]: [f64; 3], sample_rate: f64) -> Self {
        let look_ahead = ((LOOK_AHEAD_SECONDS * sample_rate) as usize).max(2);
        Self {
            // The average spans `look_ahead` samples, so the peak leaves the delay as the average fills.
            delay: Delay::new(look_ahead - 1),
            look_ahead,
            lowest: SlidingMin::new(look_ahead + (hold * sample_rate) as usize),
            held: 1.0,
            usual: 1.0,
            quick: one_pole(quick, sample_rate),
            slow: one_pole(slow, sample_rate),
            recent: vec![1.0; look_ahead],
            recent_at: 0,
            recent_sum: look_ahead as f64,
        }
    }

    #[inline]
    fn next(&mut self, frame: Frame, needed: f64) -> Frame {
        let lowest = self.lowest.next(needed.min(1.0));
        self.usual += (lowest - self.usual) * self.slow;
        let step = if self.held < self.usual { self.quick } else { self.slow };
        self.held = if lowest < self.held { lowest } else { self.held + (lowest - self.held) * step };
        self.recent_sum += self.held - std::mem::replace(&mut self.recent[self.recent_at], self.held);
        self.recent_at += 1;
        if self.recent_at == self.look_ahead {
            // Adding and subtracting forever would let rounding errors pile up.
            self.recent_at = 0;
            self.recent_sum = self.recent.iter().sum();
        }
        let gain = self.recent_sum / self.look_ahead as f64;
        self.delay.next(frame).map(|v| v * gain)
    }
}

/// Takes a steady rumble down, but not at once: the hit that begins it goes through whole.
struct Settle {
    lowest: SlidingMin,
    gain: f64,
    down: f64,
    up: f64,
}

impl Settle {
    fn new(sample_rate: f64) -> Self {
        // Longer than half a wave of 20 Hz, or the gain would shake within every wave and distort it.
        Self { lowest: SlidingMin::new((0.026 * sample_rate) as usize), gain: 1.0, down: one_pole(0.08, sample_rate), up: one_pole(0.04, sample_rate) }
    }
    #[inline]
    fn next(&mut self, frame: Frame, needed: f64) -> Frame {
        let lowest = self.lowest.next(needed.min(1.0));
        self.gain += (lowest - self.gain) * if lowest < self.gain { self.down } else { self.up };
        frame.map(|v| v * self.gain)
    }
}

/// Parts the sound at one frequency. The two halves add up to exactly what came in, only later.
struct Split {
    filters: [Coeffs; 2],
    passes: [Pass; 2],
    whole: Delay,
}

/// What is left of the sound without its low part.
struct Pass {
    memory: [Memory; 2],
    delay: Delay,
}

impl Split {
    fn new(freq: f64, sample_rate: f64) -> Self {
        // A headset in a call may run at 8 kHz, which has no such top at all.
        let freq = freq.min(sample_rate * 0.4);
        // Of a Butterworth filter of the fourth order.
        let widths = [0.541_196_100_146_197, 1.306_562_964_876_377];
        // As late as the filter itself makes what is well below the frequency.
        let late = widths.iter().map(|q| 1.0 / q).sum::<f64>() / (std::f64::consts::TAU * freq) * sample_rate;
        let pass = || Pass { memory: Default::default(), delay: Delay::new(late.round() as usize) };
        let passes = [pass(), pass()];
        let whole = Delay::new(passes.iter().map(|p| p.delay.frames()).sum());
        Self { filters: widths.map(|q| Coeffs::low_pass_at(freq, q, sample_rate)), passes, whole }
    }

    fn frames(&self) -> usize {
        self.whole.frames()
    }

    #[inline]
    fn next(&mut self, frame: Frame) -> (Frame, Frame) {
        let mut above = frame;
        // Once leaves a boosted bass still louder than the voice.
        for pass in &mut self.passes {
            let half = pass.memory[0].run(&self.filters[0], above);
            let below = pass.memory[1].run(&self.filters[1], half);
            above = less(pass.delay.next(above), below);
        }
        (less(self.whole.next(frame), above), above)
    }

    fn flush_denormals(&mut self) {
        self.passes.iter_mut().flat_map(|p| &mut p.memory).for_each(Memory::flush_denormals);
    }
}

/// Bends a part of the sound, and lets through only that of the change which stays in its own place.
struct Bend {
    split: Split,
    late: Delay,
}

impl Bend {
    fn new(freq: f64, sample_rate: f64) -> Self {
        let split = Split::new(freq, sample_rate);
        Self { late: Delay::new(split.frames()), split }
    }
    /// The frame and the change below and above the frequency.
    #[inline]
    fn next(&mut self, frame: Frame, knee: f64, top: f64) -> (Frame, Frame, Frame) {
        let (below, above) = self.split.next(less(frame.map(|v| bend(v, knee, top)), frame));
        (self.late.next(frame), below, above)
    }
}

#[inline]
fn less(a: Frame, b: Frame) -> Frame {
    [a[0] - b[0], a[1] - b[1]]
}

#[inline]
fn more(a: Frame, b: Frame) -> Frame {
    [a[0] + b[0], a[1] + b[1]]
}

#[inline]
fn loudest(frame: Frame) -> f64 {
    frame[0].abs().max(frame[1].abs())
}

/// What keeps the frame under the ceiling.
#[inline]
fn under(ceiling: f64, frame: Frame) -> f64 {
    let peak = loudest(frame);
    if peak > ceiling { ceiling / peak } else { 1.0 }
}

/// Unchanged up to the knee, a part of the top, then bends and never passes the top.
#[inline]
fn bend(v: f64, knee: f64, top: f64) -> f64 {
    let (size, straight) = (v.abs(), top * knee.min(0.9999));
    let room = top - straight;
    if size <= straight { v } else { (straight + room * ((size - straight) / room).tanh()).copysign(v) }
}

pub(crate) struct Limiter {
    /// Untouched, for cutting it flat.
    whole: Delay,
    bass_split: Split,
    top_split: Split,
    bass_late: Delay,
    settle: Settle,
    bass: Press,
    bass_bend: Bend,
    voice: Press,
    voice_late: Delay,
    top: Press,
    top_bend: Bend,
    /// The top is bent sooner than the bass.
    rest_late: Delay,
    give_way: Press,
    /// Only for what the voice and the top come to together.
    rest: Press,
    /// 0 leaves everything that fits as it is, 1 makes room for a sound that is much louder than it was.
    push: Smooth,
    /// 0 is no limit for a part by itself, 1 is its share. Comes in slower than the look-ahead: a step would be a click.
    limited: Smooth,
    /// 0 is clean, 1 is soft.
    softness: Smooth,
    hardness: Smooth,
}

impl Limiter {
    pub fn new(program: &Program, sample_rate: f64) -> Self {
        let (bass_split, top_split) = (Split::new(BASS_BELOW_HZ, sample_rate), Split::new(TOP_ABOVE_HZ, sample_rate));
        // Seconds: how long the lowest gain is held, the quick way back, the slow one.
        let press = |times| Press::new(times, sample_rate);
        let (bass, give_way) = (press([0.015, 0.05, 0.05]), press([0.004, 0.06, 0.06]));
        let (bass_bend, top_bend) = (Bend::new(WARM_BELOW_HZ, sample_rate), Bend::new(TOP_ABOVE_HZ, sample_rate));
        let (softness, hardness) = manner(program);
        let parts = top_split.frames() + bass.delay.frames() + bass_bend.late.frames();
        Self {
            whole: Delay::new(bass_split.frames() + parts + give_way.delay.frames()),
            bass_late: Delay::new(top_split.frames()),
            voice_late: Delay::new(top_bend.late.frames()),
            rest_late: Delay::new(bass_bend.late.frames() - top_bend.late.frames()),
            bass_bend,
            top_bend,
            bass_split,
            top_split,
            settle: Settle::new(sample_rate),
            bass,
            voice: press([0.004, 0.08, 0.6]),
            top: press([0.002, 0.06, 0.4]),
            give_way,
            rest: press([0.004, 0.06, 0.06]),
            push: Smooth::new(push(program), SETTINGS_SECONDS, sample_rate),
            limited: Smooth::new(limited(program), SETTINGS_SECONDS, sample_rate),
            softness: Smooth::new(softness, SETTINGS_SECONDS, sample_rate),
            hardness: Smooth::new(hardness, 0.01, sample_rate),
        }
    }

    pub fn latency(&self) -> usize {
        self.whole.frames()
    }

    pub fn set(&mut self, program: &Program) {
        let (softness, hardness) = manner(program);
        self.push.set(push(program));
        self.limited.set(limited(program));
        self.softness.set(softness);
        self.hardness.set(hardness);
    }

    /// Returns the loudest sample seen before limiting.
    pub fn run(&mut self, frames: &mut [Frame]) -> f64 {
        let mut peak = 0.0f64;
        for frame in frames.iter_mut() {
            peak = peak.max(loudest(*frame));
            let (push, hard) = (self.push.next(), self.hardness.next());
            let manner = AS_IT_IS.towards(CLEAN.towards(SOFT, self.softness.next()), push);
            let from_one = |to: f64| 1.0 + (to - 1.0) * push;
            // Where nothing is made louder the whole fits already, even if a part of it alone would not.
            let limited = self.limited.next().max(1e-6);
            let share = |of_all: f64| CEILING * from_one(of_all / CEILING) / limited;

            // Between soft and hard everything may go over by so much, and what is over is cut flat.
            // Slower at first: that is where the voice begins to give way.
            let reach = 10f64.powf(hard.powf(1.3) * REACH_DB / 20.0);
            let share = |of_all: f64| share(of_all) * reach;
            let only_hard = ((hard - ONLY_HARD_FROM) / (1.0 - ONLY_HARD_FROM)).clamp(0.0, 1.0);

            let whole = self.whole.next(*frame);
            let (bass, rest) = self.bass_split.next(*frame);
            let (voice, top) = self.top_split.next(rest);
            let bass = self.bass_late.next(bass);

            let limit = share(BASS_SHARE);
            let bass = self.settle.next(bass, under(limit * manner.steady, bass));
            let bass = self.bass.next(bass, under(limit * manner.hit, bass));
            let (bass, warmth, _) = self.bass_bend.next(bass, manner.bass_knee, limit);
            let bass = more(bass, warmth);
            let voice = self.voice.next(voice, under(share(VOICE_SHARE), voice));
            let voice = self.voice_late.next(voice);
            let limit = share(TOP_SHARE);
            let top = self.top.next(top, under(limit * manner.top_hit, top));
            let (top, _, shine) = self.top_bend.next(top, manner.top_knee, limit);
            let rest = self.rest_late.next(more(voice, more(top, shine)));

            let fits = (CEILING + manner.spare) * reach;
            let (mut needed, mut rest_needed) = (1.0f64, 1.0f64);
            for ch in 0..2 {
                if (bass[ch] + rest[ch]).abs() > fits {
                    // What the rest leaves of the full scale, on the side where the bass is now.
                    let left = fits - rest[ch] * bass[ch].signum();
                    needed = needed.min(left.max(manner.least * reach) / bass[ch].abs().max(1e-9));
                    // A trace of the same tone is always left in the bass.
                    rest_needed = rest_needed.min(under(fits * 0.99 * (1.0 + manner.rest_spare), rest));
                }
            }
            let bass = self.give_way.next(bass, needed);
            let rest = self.rest.next(rest, rest_needed);
            for ch in 0..2 {
                let pressed = bend(bass[ch] + rest[ch], manner.knee + (1.0 - manner.knee) * hard, CEILING);
                frame[ch] = pressed + (whole[ch].clamp(-1.0, 1.0) - pressed) * only_hard;
            }
        }
        self.bass_split.flush_denormals();
        self.top_split.flush_denormals();
        self.bass_bend.split.flush_denormals();
        self.top_bend.split.flush_denormals();
        peak
    }
}

/// Softness and hardness.
fn manner(program: &Program) -> (f64, f64) {
    match program.limit() {
        LimitMode::Clean => (0.0, 0.0),
        LimitMode::Upto(hardness) => (1.0, hardness),
    }
}

/// How much louder than the original the strongest part of the sound can get: 0 is "not at all", 1 is "by 12 dB and more".
fn push(program: &Program) -> f64 {
    let strongest = program.bands().iter().fold(0.0f64, |most, band| most.max(band.gain_db));
    ((program.volume_db() + strongest) / 12.0).clamp(0.0, 1.0)
}

/// Softly from nothing, so that 0.1 dB is no different from none.
fn limited(program: &Program) -> f64 {
    (push(program) * 20.0).min(1.0)
}
