// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
//! Depth controls that an equaliser curve cannot express: punch, density and stage.
//! Weight and air are plain shelves and live in the band chain.

use crate::Frame;
use crate::biquad::{Coeffs, Memory};
use crate::smooth::{Envelope, Smooth, db_to_gain, one_pole};

const AMOUNT_SECONDS: f64 = 0.02;
/// Below about -80 dBFS there is nothing to shape, only noise to amplify.
const SILENCE: f64 = 1e-4;

fn loudest(frame: Frame) -> f64 {
    frame[0].abs().max(frame[1].abs())
}

/// Makes kick hits stand out: lifts the 90 Hz region while its level is rising, tightens the tail after.
pub(crate) struct Punch {
    pub amount: Smooth,
    band: Coeffs,
    memory: Memory,
    fast: Envelope,
    average: f64,
    average_step: f64,
    gain: f64,
    gain_step: f64,
}

const PUNCH_LIFT_DB: f64 = 9.0;
const PUNCH_TIGHTEN_DB: f64 = 4.0;

impl Punch {
    pub fn new(amount: f64, sample_rate: f64) -> Self {
        Self {
            amount: Smooth::new(amount, AMOUNT_SECONDS, sample_rate),
            band: Coeffs::band_pass_at(90.0, 0.9, sample_rate),
            memory: Memory::default(),
            fast: Envelope::new(0.001, 0.05, sample_rate),
            average: 0.0,
            average_step: one_pole(0.08, sample_rate),
            gain: 1.0,
            gain_step: one_pole(0.0005, sample_rate),
        }
    }

    pub fn run(&mut self, frames: &mut [Frame]) {
        if self.amount.is_off() {
            return;
        }
        for frame in frames.iter_mut() {
            let amount = self.amount.next();
            let low = self.memory.run(&self.band, *frame);
            let fast = self.fast.next(loudest(low));
            self.average += (fast - self.average) * self.average_step;
            // Zero on a steady tone, positive on a hit, negative while it dies away.
            let rise_db = 20.0 * ((fast + SILENCE) / (self.average + SILENCE)).log10();
            let gain_db = (rise_db * 0.75).clamp(-PUNCH_TIGHTEN_DB, PUNCH_LIFT_DB) * amount;
            self.gain += (db_to_gain(gain_db) - self.gain) * self.gain_step;
            for ch in 0..2 {
                frame[ch] += low[ch] * (self.gain - 1.0);
            }
        }
        self.memory.flush_denormals();
    }
}

/// Adds overtones of the bass, so it is heard as thick even where the speaker cannot play the bass itself.
pub(crate) struct Density {
    pub amount: Smooth,
    low: [Coeffs; 2],
    low_memory: [Memory; 2],
    envelope: Envelope,
    shape: [Coeffs; 2],
    shape_memory: [Memory; 2],
}

const SECOND_HARMONIC: f64 = 0.45;
const THIRD_HARMONIC: f64 = 0.6;

impl Density {
    pub fn new(amount: f64, sample_rate: f64) -> Self {
        let q = std::f64::consts::FRAC_1_SQRT_2;
        Self {
            amount: Smooth::new(amount, AMOUNT_SECONDS, sample_rate),
            low: [Coeffs::low_pass_at(140.0, q, sample_rate); 2],
            low_memory: [Memory::default(); 2],
            envelope: Envelope::new(0.002, 0.1, sample_rate),
            shape: [Coeffs::high_pass_at(70.0, q, sample_rate), Coeffs::low_pass_at(900.0, q, sample_rate)],
            shape_memory: [Memory::default(); 2],
        }
    }

    pub fn run(&mut self, frames: &mut [Frame]) {
        if self.amount.is_off() {
            return;
        }
        for frame in frames.iter_mut() {
            let amount = self.amount.next();
            let mut low = *frame;
            for (memory, coeffs) in self.low_memory.iter_mut().zip(&self.low) {
                low = memory.run(coeffs, low);
            }
            let level = self.envelope.next(loudest(low));
            // Shaping the wave at a fixed size keeps the character the same for quiet and loud music.
            let mut overtones = low.map(|v| {
                let n = (v / (level + SILENCE)).clamp(-1.0, 1.0);
                let second = 2.0 * n * n - 1.0;
                let third = 4.0 * n * n * n - 3.0 * n;
                (SECOND_HARMONIC * second + THIRD_HARMONIC * third) * level
            });
            for (memory, coeffs) in self.shape_memory.iter_mut().zip(&self.shape) {
                overtones = memory.run(coeffs, overtones);
            }
            for ch in 0..2 {
                frame[ch] += overtones[ch] * amount;
            }
        }
        self.low_memory.iter_mut().chain(&mut self.shape_memory).for_each(Memory::flush_denormals);
    }
}

/// Spreads the stereo image and pulls the bass to the centre. Only the left-right difference is touched,
/// so mono material is unchanged and the result folds down to mono without losses.
pub(crate) struct Stage {
    pub amount: Smooth,
    bass: f64,
    bass_step: f64,
    body: f64,
    body_step: f64,
}

impl Stage {
    pub fn new(amount: f64, sample_rate: f64) -> Self {
        use std::f64::consts::TAU;
        Self {
            amount: Smooth::new(amount, AMOUNT_SECONDS, sample_rate),
            bass: 0.0,
            bass_step: one_pole(1.0 / (TAU * 150.0), sample_rate),
            body: 0.0,
            body_step: one_pole(1.0 / (TAU * 250.0), sample_rate),
        }
    }

    pub fn run(&mut self, frames: &mut [Frame]) {
        if self.amount.is_off() {
            return;
        }
        for frame in frames.iter_mut() {
            let amount = self.amount.next();
            let middle = (frame[0] + frame[1]) / 2.0;
            let side = (frame[0] - frame[1]) / 2.0;
            self.bass += (side - self.bass) * self.bass_step;
            let centred = side - amount * self.bass;
            self.body += (centred - self.body) * self.body_step;
            let wide = centred + amount * (centred - self.body);
            *frame = [middle + wide, middle - wide];
        }
        for v in [&mut self.bass, &mut self.body] {
            if v.abs() < 1e-30 {
                *v = 0.0;
            }
        }
    }
}
