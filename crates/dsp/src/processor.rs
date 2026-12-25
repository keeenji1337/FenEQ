// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
//! The whole chain, in the order it is heard.

use crate::depth::{Density, Punch, Stage};
use crate::eq::Eq;
use crate::limiter::{Delay, Limiter};
use crate::smooth::{Smooth, db_to_gain};
use crate::sound::Program;
use crate::{BLOCK, Frame};

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Meter {
    /// Loudest sample before the limiter, 1.0 is full scale.
    pub before_limit: f64,
}

impl Meter {
    /// How far above full scale the sound went, dB. Zero when it fits.
    pub fn over_db(&self) -> f64 {
        if self.before_limit > 1.0 { 20.0 * self.before_limit.log10() } else { 0.0 }
    }
}

struct Stages {
    eq: Eq,
    punch: Punch,
    density: Density,
    stage: Stage,
    volume: Smooth,
    limiter: Limiter,
}

impl Stages {
    fn new(program: &Program, sample_rate: f64) -> Self {
        let depth = program.depth();
        Self {
            eq: Eq::new(program, sample_rate),
            punch: Punch::new(depth.punch, sample_rate),
            density: Density::new(depth.density, sample_rate),
            stage: Stage::new(depth.stage, sample_rate),
            volume: Smooth::new(db_to_gain(program.volume_db()), 0.02, sample_rate),
            limiter: Limiter::new(program, sample_rate),
        }
    }
}

pub struct Processor {
    stages: Stages,
    program: Program,
    original: Delay,
    /// 0 is processed, 1 is original.
    bypass: Smooth,
    sample_rate: f64,
}

impl Processor {
    pub fn new(program: &Program, sample_rate: f64) -> Self {
        let stages = Stages::new(program, sample_rate);
        Self {
            original: Delay::new(stages.limiter.latency()),
            bypass: Smooth::new(f64::from(program.bypass()), 0.008, sample_rate),
            stages,
            program: *program,
            sample_rate,
        }
    }

    /// Delay added to the sound. The same for the original, so comparing them does not jump in time.
    pub fn latency_frames(&self) -> usize {
        self.stages.limiter.latency()
    }

    /// Takes effect smoothly over the next few milliseconds.
    pub fn set(&mut self, program: &Program) {
        let depth = program.depth();
        self.program = *program;
        self.stages.eq.set(program);
        self.stages.punch.amount.set(depth.punch);
        self.stages.density.amount.set(depth.density);
        self.stages.stage.amount.set(depth.stage);
        self.stages.volume.set(db_to_gain(program.volume_db()));
        self.stages.limiter.set(program);
        self.bypass.set(f64::from(program.bypass()));
    }

    pub fn process(&mut self, frames: &mut [[f32; 2]]) -> Meter {
        let mut meter = Meter::default();
        for chunk in frames.chunks_mut(BLOCK) {
            self.block(chunk, &mut meter);
        }
        meter
    }

    fn block(&mut self, frames: &mut [[f32; 2]], meter: &mut Meter) {
        let mut buffer: [Frame; BLOCK] = [[0.0; 2]; BLOCK];
        let work = &mut buffer[..frames.len()];
        for (out, input) in work.iter_mut().zip(frames.iter()) {
            // One bad sample from outside would otherwise stay in the filters forever.
            *out = input.map(|v| if v.is_finite() { f64::from(v) } else { 0.0 });
        }
        let s = &mut self.stages;
        let dry = &mut self.original;
        let mut original: [Frame; BLOCK] = [[0.0; 2]; BLOCK];
        for (out, input) in original.iter_mut().zip(work.iter()) {
            *out = dry.next(*input);
        }
        s.eq.run(work);
        s.punch.run(work);
        s.density.run(work);
        s.stage.run(work);
        for frame in work.iter_mut() {
            let volume = s.volume.next();
            *frame = frame.map(|v| v * volume);
        }
        meter.before_limit = meter.before_limit.max(s.limiter.run(work));

        if work.iter().flatten().any(|v| !v.is_finite()) {
            // The chain is stuck on a non-number. Restarting allocates, which is acceptable once instead.
            self.stages = Stages::new(&self.program, self.sample_rate);
            work.fill([0.0; 2]);
        }
        for ((out, wet), dry) in frames.iter_mut().zip(work.iter()).zip(&original) {
            let bypass = self.bypass.next();
            for ch in 0..2 {
                // Exactly the original, down to the last bit, once the switch has finished.
                let v = if bypass == 1.0 { dry[ch] } else { wet[ch] + (dry[ch] - wet[ch]) * bypass };
                out[ch] = v as f32;
            }
        }
    }
}
