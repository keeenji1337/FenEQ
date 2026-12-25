// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
use std::path::PathBuf;

#[derive(Debug, thiserror::Error)]
pub enum EngineError {
    #[error("FenEQ is already running")]
    AlreadyRunning,
    #[error("cannot use {path}: {source}")]
    File { path: PathBuf, source: std::io::Error },
    #[error("cannot start the volume guard: {0}")]
    Guard(std::io::Error),
    #[error("cannot start a thread: {0}")]
    Thread(std::io::Error),
    #[error("Windows audio: {0}")]
    Windows(#[from] windows::core::Error),
    #[error("Windows audio: {0}")]
    Wasapi(#[from] wasapi::WasapiError),
    #[error("the application does not let its sound be recorded")]
    Unrecordable,
    #[error("the audio device stopped responding")]
    DeviceStalled,
}

pub(crate) type Result<T> = std::result::Result<T, EngineError>;
