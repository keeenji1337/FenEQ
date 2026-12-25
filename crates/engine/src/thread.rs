// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::sync_channel;
use std::thread::JoinHandle;

use windows::Win32::Foundation::HANDLE;
use windows::Win32::System::Threading::{
    AvRevertMmThreadCharacteristics, AvSetMmThreadCharacteristicsW, GetCurrentThread, SetThreadPriority, THREAD_PRIORITY_HIGHEST,
};
use windows::core::w;

use crate::error::{EngineError, Result};
use crate::sessions;

/// An audio thread that is stopped and waited for when dropped.
pub(crate) struct Thread {
    stop: Arc<AtomicBool>,
    handle: Option<JoinHandle<Result<()>>>,
}

impl Thread {
    /// Runs `body` on the new thread (audio objects stay where they are made) until it calls the
    /// function it is given, which reports that everything is open.
    pub fn start<T: Send + 'static>(
        name: &str,
        body: impl FnOnce(&dyn Fn(T), &AtomicBool) -> Result<()> + Send + 'static,
    ) -> Result<(Self, T)> {
        let stop = Arc::new(AtomicBool::new(false));
        let (ready, answer) = sync_channel(1);
        let flag = stop.clone();
        let handle = std::thread::Builder::new()
            .name(name.into())
            .spawn(move || {
                sessions::com()?;
                // Moved in, so that a thread that ends early closes the channel and wakes the caller.
                let ready = ready;
                body(&|value| drop(ready.send(value)), &flag)
            })
            .map_err(EngineError::Thread)?;
        let mut thread = Self { stop, handle: Some(handle) };
        match answer.recv() {
            Ok(value) => Ok((thread, value)),
            Err(_) => Err(thread.join().err().unwrap_or(EngineError::DeviceStalled)),
        }
    }

    pub fn join(&mut self) -> Result<()> {
        self.stop.store(true, Ordering::Release);
        match self.handle.take().map(JoinHandle::join) {
            Some(Ok(result)) => result,
            Some(Err(_)) => Err(EngineError::Thread(std::io::Error::other("audio thread crashed"))),
            None => Ok(()),
        }
    }

    pub fn ended(&self) -> bool {
        self.handle.as_ref().is_none_or(JoinHandle::is_finished)
    }
}

impl Drop for Thread {
    fn drop(&mut self) {
        if let Err(error) = self.join() {
            log::warn!("audio thread: {error}");
        }
    }
}

/// Real-time priority for the current thread, for as long as this lives.
pub(crate) struct Priority(Option<HANDLE>);

impl Priority {
    pub fn raise() -> Self {
        let mut task = 0;
        let handle = unsafe { AvSetMmThreadCharacteristicsW(w!("Pro Audio"), &mut task) };
        Self(handle.inspect_err(|error| log::warn!("no real-time priority, sound may stutter under load: {error}")).ok())
    }
}

impl Drop for Priority {
    fn drop(&mut self) {
        if let Some(handle) = self.0 {
            // The thread is ending; Windows cleans up regardless.
            let _ = unsafe { AvRevertMmThreadCharacteristics(handle) };
        }
    }
}

/// For a thread that is not real-time, but must not wait behind a game or a build that takes the whole processor.
pub(crate) fn hurry() {
    if let Err(error) = unsafe { SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_HIGHEST) } {
        log::warn!("no raised priority: {error}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_failed_start_is_reported_and_a_started_thread_is_stopped() {
        let failed = Thread::start::<()>("t", |_, _| Err(EngineError::AlreadyRunning));
        assert!(matches!(failed, Err(EngineError::AlreadyRunning)));
        let crashed = Thread::start::<()>("t", |_, _| panic!("expected by the test"));
        assert!(matches!(crashed, Err(EngineError::Thread(_))));

        let done = Arc::new(AtomicBool::new(false));
        let flag = done.clone();
        let (thread, answer) = Thread::start("t", move |ready, stop| {
            ready(7);
            while !stop.load(Ordering::Acquire) {
                std::thread::yield_now();
            }
            flag.store(true, Ordering::Release);
            Ok(())
        })
        .unwrap();
        assert_eq!(answer, 7);
        assert!(!thread.ended());
        drop(thread);
        assert!(done.load(Ordering::Acquire));
    }
}
