// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
//! Turns the latest sound into the picture behind the curve.

use std::f32::consts::TAU;
use std::sync::Arc;

use realfft::{RealFftPlanner, RealToComplex};

/// Points across the graph, evenly spaced on its logarithmic scale.
pub const POINTS: usize = 111;
/// The graph's edges, Hz. The same numbers are in `src/scale.ts`.
const LOW: f32 = 15.0;
const HIGH: f32 = 24_000.0;
/// Enough samples to tell 20 Hz from 30 Hz.
pub const WINDOW: usize = 8192;
const SILENCE: f32 = -120.0;

pub struct Spectrum {
    fft: Arc<dyn RealToComplex<f32>>,
    window: Vec<f32>,
    input: Vec<f32>,
    output: Vec<realfft::num_complex::Complex<f32>>,
    scratch: Vec<realfft::num_complex::Complex<f32>>,
    power: Vec<f32>,
}

impl Default for Spectrum {
    fn default() -> Self {
        let fft = RealFftPlanner::new().plan_fft_forward(WINDOW);
        Self {
            // Hann. The factor 2 / sum(window) makes a full-scale tone read 0 dB.
            window: (0..WINDOW).map(|i| (0.5 - 0.5 * (TAU * i as f32 / WINDOW as f32).cos()) * 4.0 / WINDOW as f32).collect(),
            input: fft.make_input_vec(),
            output: fft.make_output_vec(),
            scratch: fft.make_scratch_vec(),
            power: vec![0.0; WINDOW / 2 + 1],
            fft,
        }
    }
}

impl Spectrum {
    /// Loudest tone near each point of the graph, dB below full scale.
    pub fn read(&mut self, sound: &[f32; WINDOW], sample_rate: u32) -> [f32; POINTS] {
        if sample_rate == 0 {
            return [SILENCE; POINTS];
        }
        for ((out, v), w) in self.input.iter_mut().zip(sound).zip(&self.window) {
            *out = if v.is_finite() { v * w } else { 0.0 };
        }
        self.fft
            .process_with_scratch(&mut self.input, &mut self.output, &mut self.scratch)
            .expect("buffers are made by the same plan");
        for (power, bin) in self.power.iter_mut().zip(&self.output) {
            *power = bin.norm_sqr();
        }
        let hz_per_bin = sample_rate as f32 / WINDOW as f32;
        let ratio = HIGH / LOW;
        std::array::from_fn(|i| {
            let edge = |x: f32| LOW * ratio.powf(x / (POINTS - 1) as f32) / hz_per_bin;
            let power = self.loudest(edge(i as f32 - 0.5), edge(i as f32 + 0.5));
            (10.0 * power.max(1e-12).log10()).max(SILENCE)
        })
    }

    /// Bass bins are wider than the points, so there the value is read between bins.
    fn loudest(&self, from: f32, to: f32) -> f32 {
        let last = self.power.len() - 1;
        if from >= last as f32 {
            return 0.0;
        }
        let between = |at: f32| {
            let i = (at as usize).min(last - 1);
            let t = (at - i as f32).clamp(0.0, 1.0);
            self.power[i] * (1.0 - t) + self.power[i + 1] * t
        };
        let inside = (from.ceil() as usize..=(to.floor() as usize).min(last)).map(|i| self.power[i]);
        inside.fold(between(from).max(between(to.min(last as f32))), f32::max)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tone(hz: f32, level: f32, rate: f32) -> [f32; WINDOW] {
        std::array::from_fn(|i| level * (TAU * hz * i as f32 / rate).sin())
    }
    fn at(hz: f32) -> usize {
        ((hz / LOW).ln() / (HIGH / LOW).ln() * (POINTS - 1) as f32).round() as usize
    }

    #[test]
    fn a_tone_shows_at_its_place_and_level() {
        let mut spectrum = Spectrum::default();
        for rate in [44_100.0, 48_000.0, 96_000.0] {
            for hz in [50.0, 1000.0, 12_000.0] {
                let picture = spectrum.read(&tone(hz, 0.1, rate), rate as u32);
                let peak = (0..POINTS).max_by(|a, b| picture[*a].total_cmp(&picture[*b])).unwrap();
                assert!(peak.abs_diff(at(hz)) <= 1, "{hz} Hz at {rate}: point {peak}");
                assert!((picture[peak] + 20.0).abs() < 1.6, "{hz} Hz at {rate}: {}", picture[peak]);
                assert!(picture[at(hz * 4.0).min(POINTS - 1)] < -60.0 || hz * 4.0 > HIGH);
            }
        }
    }

    #[test]
    fn silence_garbage_and_missing_sound_are_flat() {
        let mut spectrum = Spectrum::default();
        assert!(spectrum.read(&[0.0; WINDOW], 48_000).iter().all(|v| *v == SILENCE));
        assert!(spectrum.read(&[f32::NAN; WINDOW], 48_000).iter().all(|v| *v == SILENCE));
        assert!(spectrum.read(&[1.0; WINDOW], 0).iter().all(|v| *v == SILENCE));
        // A slow device has nothing above half its rate.
        assert_eq!(spectrum.read(&tone(1000.0, 1.0, 16_000.0), 16_000)[POINTS - 1], SILENCE);
    }
}
