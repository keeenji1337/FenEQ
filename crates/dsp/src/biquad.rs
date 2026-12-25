// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
//! Second-order filters with the same formulas as Web Audio, so a preset sounds the same here and in the browser.

use std::f64::consts::{PI, SQRT_2};

use crate::Frame;
use crate::sound::{Band, BandKind};

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Coeffs {
    b0: f64,
    b1: f64,
    b2: f64,
    a1: f64,
    a2: f64,
}

impl Coeffs {
    pub(crate) fn band(band: &Band, sample_rate: f64) -> Self {
        // Above Nyquist the formulas fold over and boost the wrong frequencies.
        let w = 2.0 * PI * band.freq.min(sample_rate * 0.49) / sample_rate;
        let (sin, cos) = w.sin_cos();
        let a = 10f64.powf(band.gain_db / 40.0);
        let alpha = sin / (2.0 * band.q);
        let k = 2.0 * a.sqrt() * (sin / 2.0) * SQRT_2;
        let (up, down) = (a + 1.0, a - 1.0);
        match band.kind {
            BandKind::Bell => Self::normalized(
                [1.0 + alpha * a, -2.0 * cos, 1.0 - alpha * a],
                [1.0 + alpha / a, -2.0 * cos, 1.0 - alpha / a],
            ),
            BandKind::LowShelf => Self::normalized(
                [a * (up - down * cos + k), 2.0 * a * (down - up * cos), a * (up - down * cos - k)],
                [up + down * cos + k, -2.0 * (down + up * cos), up + down * cos - k],
            ),
            BandKind::HighShelf => Self::normalized(
                [a * (up + down * cos + k), -2.0 * a * (down + up * cos), a * (up + down * cos - k)],
                [up - down * cos + k, 2.0 * (down - up * cos), up - down * cos - k],
            ),
            BandKind::LowCut => Self::high_pass(sin, cos, band.q),
            BandKind::HighCut => Self::low_pass(sin, cos, band.q),
        }
    }

    pub(crate) fn low_pass_at(freq: f64, q: f64, sample_rate: f64) -> Self {
        let (sin, cos) = (2.0 * PI * freq / sample_rate).sin_cos();
        Self::low_pass(sin, cos, q)
    }

    pub(crate) fn high_pass_at(freq: f64, q: f64, sample_rate: f64) -> Self {
        let (sin, cos) = (2.0 * PI * freq / sample_rate).sin_cos();
        Self::high_pass(sin, cos, q)
    }

    /// 0 dB and zero phase at the centre, so adding it back to the source acts as a bell.
    pub(crate) fn band_pass_at(freq: f64, q: f64, sample_rate: f64) -> Self {
        let (sin, cos) = (2.0 * PI * freq / sample_rate).sin_cos();
        let alpha = sin / (2.0 * q);
        Self::normalized([alpha, 0.0, -alpha], [1.0 + alpha, -2.0 * cos, 1.0 - alpha])
    }

    fn low_pass(sin: f64, cos: f64, q: f64) -> Self {
        let alpha = sin / (2.0 * q);
        let edge = (1.0 - cos) / 2.0;
        Self::normalized([edge, 1.0 - cos, edge], [1.0 + alpha, -2.0 * cos, 1.0 - alpha])
    }

    fn high_pass(sin: f64, cos: f64, q: f64) -> Self {
        let alpha = sin / (2.0 * q);
        let edge = (1.0 + cos) / 2.0;
        Self::normalized([edge, -(1.0 + cos), edge], [1.0 + alpha, -2.0 * cos, 1.0 - alpha])
    }

    fn normalized(b: [f64; 3], a: [f64; 3]) -> Self {
        Self { b0: b[0] / a[0], b1: b[1] / a[0], b2: b[2] / a[0], a1: a[1] / a[0], a2: a[2] / a[0] }
    }

    /// Part of the way to other coefficients. Stable whenever both ends are: the set of stable
    /// (a1, a2) pairs is a triangle, and a straight line between two points in it never leaves it.
    #[inline]
    pub(crate) fn towards(&self, to: &Self, part: f64) -> Self {
        let mix = |from: f64, to: f64| from + (to - from) * part;
        Self {
            b0: mix(self.b0, to.b0),
            b1: mix(self.b1, to.b1),
            b2: mix(self.b2, to.b2),
            a1: mix(self.a1, to.a1),
            a2: mix(self.a2, to.a2),
        }
    }

    /// Gain at one frequency, dB.
    pub fn response_db(&self, freq: f64, sample_rate: f64) -> f64 {
        let (s1, c1) = (2.0 * PI * freq / sample_rate).sin_cos();
        let (s2, c2) = (4.0 * PI * freq / sample_rate).sin_cos();
        let power = |x0: f64, x1: f64, x2: f64| {
            (x0 + x1 * c1 + x2 * c2).powi(2) + (x1 * s1 + x2 * s2).powi(2)
        };
        10.0 * (power(self.b0, self.b1, self.b2) / power(1.0, self.a1, self.a2)).log10()
    }
}

/// Filter memory for one stereo signal (transposed direct form II: stays stable while coefficients move).
#[derive(Clone, Copy, Debug, Default)]
pub(crate) struct Memory {
    z1: Frame,
    z2: Frame,
}

impl Memory {
    #[inline]
    pub fn run(&mut self, c: &Coeffs, x: Frame) -> Frame {
        let mut y = [0.0; 2];
        for ch in 0..2 {
            y[ch] = c.b0 * x[ch] + self.z1[ch];
            self.z1[ch] = c.b1 * x[ch] - c.a1 * y[ch] + self.z2[ch];
            self.z2[ch] = c.b2 * x[ch] - c.a2 * y[ch];
        }
        y
    }

    /// Filters decaying into denormal numbers run tens of times slower. Called once per block.
    pub fn flush_denormals(&mut self) {
        for v in self.z1.iter_mut().chain(self.z2.iter_mut()) {
            if v.abs() < 1e-30 {
                *v = 0.0;
            }
        }
    }
}
