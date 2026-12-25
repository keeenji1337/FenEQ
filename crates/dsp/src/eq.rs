// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
//! The band chain. Moving a point glides; adding, removing or retyping one cross-fades to a second chain.

use crate::biquad::{Coeffs, Memory};
use crate::smooth::one_pole;
use crate::sound::{Band, BandKind, MAX_BANDS, Program};
use crate::{BLOCK, Frame};

/// User bands plus the two shelves behind "weight" and "air".
const MAX_SLOTS: usize = MAX_BANDS + 2;
const GLIDE_SECONDS: f64 = 0.015;
const FADE_SECONDS: f64 = 0.04;

pub(crate) const WEIGHT: (f64, f64) = (45.0, 9.0);
pub(crate) const AIR: (f64, f64) = (11_000.0, 8.0);

/// Every filter the chain runs, in order.
fn slots_of(program: &Program) -> impl Iterator<Item = Band> + '_ {
    let depth = program.depth();
    let shelf = |kind, (freq, max_db): (f64, f64), amount: f64| Band { kind, freq, gain_db: max_db * amount, q: 1.0 };
    [shelf(BandKind::LowShelf, WEIGHT, depth.weight), shelf(BandKind::HighShelf, AIR, depth.air)]
        .into_iter()
        .chain(program.bands().iter().copied())
}

/// Gain of the whole chain at one frequency, dB: the curve on the graph.
pub fn response_db(program: &Program, freq: f64, sample_rate: f64) -> f64 {
    slots_of(program).map(|band| Coeffs::band(&band, sample_rate).response_db(freq, sample_rate)).sum()
}

#[derive(Clone, Copy)]
struct Slot {
    now: Band,
    target: Band,
    coeffs: Coeffs,
    memory: Memory,
}

impl Slot {
    fn new(band: Band, sample_rate: f64) -> Self {
        Self { now: band, target: band, coeffs: Coeffs::band(&band, sample_rate), memory: Memory::default() }
    }

    fn run(&mut self, frames: &mut [Frame], step: f64, sample_rate: f64) {
        if self.now == self.target {
            // A flat bell or shelf passes sound through exactly, but its memory must stay in step.
            for frame in frames.iter_mut() {
                *frame = self.memory.run(&self.coeffs, *frame);
            }
        } else {
            // Jumping to new coefficients once per block would be heard as a faint buzz.
            let from = self.coeffs;
            self.advance(step, sample_rate);
            let count = frames.len() as f64;
            for (i, frame) in frames.iter_mut().enumerate() {
                let coeffs = from.towards(&self.coeffs, (i + 1) as f64 / count);
                *frame = self.memory.run(&coeffs, *frame);
            }
        }
        self.memory.flush_denormals();
    }

    fn advance(&mut self, step: f64, sample_rate: f64) {
        // Frequency and width are heard as ratios, so they move along a logarithmic scale.
        let ratio = |now: f64, to: f64| now * (to / now).powf(step);
        let (n, t) = (&mut self.now, &self.target);
        n.freq = ratio(n.freq, t.freq);
        n.q = ratio(n.q, t.q);
        n.gain_db += (t.gain_db - n.gain_db) * step;
        let close = (n.gain_db - t.gain_db).abs() < 0.005
            && (n.freq / t.freq - 1.0).abs() < 1e-4
            && (n.q / t.q - 1.0).abs() < 1e-3;
        if close {
            *n = *t;
        }
        self.coeffs = Coeffs::band(&self.now, sample_rate);
    }
}

struct Chain {
    slots: [Slot; MAX_SLOTS],
    len: usize,
}

impl Chain {
    fn new(program: &Program, sample_rate: f64) -> Self {
        let idle = Slot::new(Band { kind: BandKind::Bell, freq: 1000.0, gain_db: 0.0, q: 1.0 }, sample_rate);
        let mut chain = Self { slots: [idle; MAX_SLOTS], len: 0 };
        chain.rebuild(program, sample_rate);
        chain
    }

    fn rebuild(&mut self, program: &Program, sample_rate: f64) {
        self.len = 0;
        for band in slots_of(program) {
            self.slots[self.len] = Slot::new(band, sample_rate);
            self.len += 1;
        }
    }

    fn has_shape_of(&self, program: &Program) -> bool {
        self.len == slots_of(program).count()
            && self.slots.iter().zip(slots_of(program)).all(|(slot, band)| slot.target.kind == band.kind)
    }

    fn aim(&mut self, program: &Program) {
        for (slot, band) in self.slots.iter_mut().zip(slots_of(program)) {
            slot.target = band;
        }
    }

    fn run(&mut self, frames: &mut [Frame], step: f64, sample_rate: f64) {
        for slot in &mut self.slots[..self.len] {
            slot.run(frames, step, sample_rate);
        }
    }
}

pub(crate) struct Eq {
    chains: [Chain; 2],
    active: usize,
    /// Frames of cross-fade already played, while one is running.
    fade: Option<usize>,
    fade_len: usize,
    /// Latest settings that arrived during a cross-fade.
    pending: Option<Program>,
    step: f64,
    sample_rate: f64,
}

impl Eq {
    pub fn new(program: &Program, sample_rate: f64) -> Self {
        Self {
            chains: [Chain::new(program, sample_rate), Chain::new(program, sample_rate)],
            active: 0,
            fade: None,
            fade_len: (FADE_SECONDS * sample_rate) as usize,
            pending: None,
            step: one_pole(GLIDE_SECONDS, sample_rate / BLOCK as f64),
            sample_rate,
        }
    }

    pub fn set(&mut self, program: &Program) {
        if self.fade.is_some() {
            self.pending = Some(*program);
        } else if self.chains[self.active].has_shape_of(program) {
            self.chains[self.active].aim(program);
        } else {
            self.chains[1 - self.active].rebuild(program, self.sample_rate);
            self.fade = Some(0);
        }
    }

    /// `frames` holds at most `BLOCK` frames.
    pub fn run(&mut self, frames: &mut [Frame]) {
        let Some(done) = self.fade else {
            self.chains[self.active].run(frames, self.step, self.sample_rate);
            return;
        };
        let mut incoming = [[0.0; 2]; BLOCK];
        let incoming = &mut incoming[..frames.len()];
        incoming.copy_from_slice(frames);
        self.chains[self.active].run(frames, self.step, self.sample_rate);
        self.chains[1 - self.active].run(incoming, self.step, self.sample_rate);
        for (i, (old, new)) in frames.iter_mut().zip(incoming.iter()).enumerate() {
            let t = ((done + i) as f64 / self.fade_len as f64).min(1.0);
            let mix = t * t * (3.0 - 2.0 * t);
            for ch in 0..2 {
                old[ch] += (new[ch] - old[ch]) * mix;
            }
        }
        let done = done + frames.len();
        if done < self.fade_len {
            self.fade = Some(done);
            return;
        }
        self.fade = None;
        self.active = 1 - self.active;
        if let Some(next) = self.pending.take() {
            self.set(&next);
        }
    }
}
