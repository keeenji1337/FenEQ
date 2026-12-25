// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
//! Per-application sound processing for Windows.
//!
//! Windows has no way to insert an effect into one application, so the engine turns the application
//! down to -80 dB, records it through process loopback, undoes the attenuation (the mixer works in
//! 32-bit float, nothing is lost), processes the sound and plays it on the same device.
//!
//! The attenuation outlives the application: Windows stores it. So every original volume is written
//! to a journal first, a separate guard process puts volumes back if the engine dies, and what Windows
//! has stored for applications closed in the meantime is corrected too.

mod bridge;
mod capture;
mod error;
mod journal;
mod listeners;
mod places;
mod processes;
mod programs;
mod render;
mod sessions;
mod store;
mod tap;
mod thread;
mod undo;
mod worker;

mod engine;

pub use engine::{AppId, AudioApp, Engine, Options, give_back, guard, testing};
pub use error::EngineError;
pub use processes::{copies, launcher};
pub use programs::{KnownApp, from_file, on_screen};
pub use tap::Snapshot;
pub use worker::{Status, StreamState, Trouble};

/// Where the program keeps its data, inside the local application data of the user. The installer offers
/// to delete the folder with this very name.
pub const FOLDER: &str = "app.feneq.desktop";

/// Stereo sample as Windows delivers it.
pub(crate) type Sample = [f32; 2];
