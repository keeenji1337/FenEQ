// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
//! Sound processing core. Pure computation: no allocation, locking or I/O after construction,
//! so it is safe to call from a real-time audio thread and can be compiled to WebAssembly.

mod biquad;
mod depth;
mod eq;
mod limiter;
mod processor;
mod smooth;
mod sound;

pub use eq::response_db;
pub use processor::{Meter, Processor};
pub use sound::{Band, BandKind, Depth, LimitMode, MAX_BANDS, Program, Sound, SoundError};

/// One stereo sample. Processing runs in f64: a +30 dB shelf at 20 Hz is badly conditioned in f32.
pub(crate) type Frame = [f64; 2];

/// Parameters are updated once per this many frames.
pub(crate) const BLOCK: usize = 32;
