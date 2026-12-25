// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
//! Click-free parameter changes.

/// Exponential approach to a target, stepped once per sample.
#[derive(Clone, Copy, Debug)]
pub(crate) struct Smooth {
    value: f64,
    target: f64,
    step: f64,
}

impl Smooth {
    pub fn new(value: f64, seconds: f64, sample_rate: f64) -> Self {
        Self { value, target: value, step: one_pole(seconds, sample_rate) }
    }
    pub fn set(&mut self, target: f64) {
        self.target = target;
    }
    #[inline]
    pub fn next(&mut self) -> f64 {
        self.value += (self.target - self.value) * self.step;
        if (self.target - self.value).abs() < 1e-6 {
            self.value = self.target;
        }
        self.value
    }
    /// Settled on zero: the stage it drives can be skipped.
    pub fn is_off(&self) -> bool {
        self.value == 0.0 && self.target == 0.0
    }
}

/// Coefficient of a one-pole filter with the given time constant.
pub(crate) fn one_pole(seconds: f64, sample_rate: f64) -> f64 {
    1.0 - (-1.0 / (seconds * sample_rate)).exp()
}

/// Peak follower with separate rise and fall times.
#[derive(Clone, Copy, Debug)]
pub(crate) struct Envelope {
    pub value: f64,
    attack: f64,
    release: f64,
}

impl Envelope {
    pub fn new(attack: f64, release: f64, sample_rate: f64) -> Self {
        Self { value: 0.0, attack: one_pole(attack, sample_rate), release: one_pole(release, sample_rate) }
    }
    #[inline]
    pub fn next(&mut self, level: f64) -> f64 {
        let step = if level > self.value { self.attack } else { self.release };
        self.value += (level - self.value) * step;
        self.value
    }
}

pub(crate) fn db_to_gain(db: f64) -> f64 {
    10f64.powf(db / 20.0)
}
