// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
//! The most recent sound of one application, for drawing. Never blocks the audio thread.

use std::sync::atomic::{AtomicU32, AtomicUsize, Ordering};

use crate::Sample;

const LEN: usize = 1 << 14;

pub(crate) struct Tap {
    samples: Box<[AtomicU32]>,
    written: AtomicUsize,
    rate: AtomicU32,
}

impl Default for Tap {
    fn default() -> Self {
        Self { samples: (0..LEN).map(|_| AtomicU32::new(0)).collect(), written: AtomicUsize::new(0), rate: AtomicU32::new(0) }
    }
}

impl Tap {
    pub fn set_rate(&self, rate: usize) {
        self.rate.store(rate as u32, Ordering::Relaxed);
    }

    pub fn write(&self, frames: &[Sample]) {
        let start = self.written.load(Ordering::Relaxed);
        for (i, [left, right]) in frames.iter().enumerate() {
            self.samples[(start + i) % LEN].store(((left + right) / 2.0).to_bits(), Ordering::Relaxed);
        }
        self.written.store(start.wrapping_add(frames.len()), Ordering::Release);
    }

    /// Copies the newest samples, oldest first. A write in the middle of this mixes in a few newer
    /// samples, which cannot be seen on a graph.
    pub fn latest(&self, out: &mut [f32]) -> Snapshot {
        let written = self.written.load(Ordering::Acquire);
        let start = written.wrapping_sub(out.len());
        for (i, v) in out.iter_mut().enumerate() {
            *v = f32::from_bits(self.samples[start.wrapping_add(i) % LEN].load(Ordering::Relaxed));
        }
        Snapshot { sample_rate: self.rate.load(Ordering::Relaxed), position: written }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Snapshot {
    /// Zero if nothing has been heard yet.
    pub sample_rate: u32,
    /// Does not move while the application is silent.
    pub position: usize,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn returns_the_newest_samples_in_order() {
        let tap = Tap::default();
        tap.set_rate(48_000);
        let mut out = [9.0; 4];
        assert_eq!(tap.latest(&mut out).position, 0);
        assert_eq!(out, [0.0; 4]);
        for block in 0..100 {
            let frames: Vec<Sample> = (0..448).map(|i| [(block * 448 + i) as f32 + 1.0, (block * 448 + i) as f32 - 1.0]).collect();
            tap.write(&frames);
        }
        assert_eq!(tap.latest(&mut out), Snapshot { sample_rate: 48_000, position: 44_800 });
        assert_eq!(out, [44_796.0, 44_797.0, 44_798.0, 44_799.0]);
    }
}
