// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
//! What the installer asks for before it replaces or removes the program: nothing of ours may run any
//! more, and every application has to have its volume back.

use std::fs::File;
use std::io::{self, Write};
use std::os::windows::io::AsRawHandle;
use std::path::Path;
use std::time::{Duration, Instant};

use windows::Win32::Foundation::{CloseHandle, HANDLE};
use windows::Win32::System::Pipes::GetNamedPipeServerProcessId;
use windows::Win32::System::Threading::{OpenProcess, PROCESS_SYNCHRONIZE, PROCESS_TERMINATE, TerminateProcess, WaitForSingleObject};

use crate::link;

/// Enough to fade the sound out and save the settings.
const QUITTING: Duration = Duration::from_secs(10);
/// The installer is waiting for us, and the sound service of Windows may never answer.
const LIMIT: Duration = Duration::from_secs(30);

/// `false` if some application may have stayed turned down.
pub fn run(dir: &Path) -> bool {
    std::thread::spawn(|| {
        std::thread::sleep(LIMIT);
        log::error!("took too long");
        std::process::exit(1);
    });
    match ask_to_quit(dir) {
        Ok(()) => log::info!("the program has quit"),
        Err(error) if error.kind() == io::ErrorKind::NotFound => log::info!("the program is not running"),
        Err(error) => log::warn!("the program does not quit by itself: {error}"),
    }
    // Go-betweens of browsers, the guard, and the program if it hangs. A dying program may still start
    // another guard, hence several rounds.
    for _ in 0..10 {
        let left = feneq_engine::copies();
        if left.is_empty() {
            break;
        }
        for pid in left {
            if let Err(error) = end(pid) {
                log::warn!("process {pid} goes on: {error}");
            }
        }
    }
    match feneq_engine::give_back(dir, Duration::from_secs(3)) {
        Ok(all) => {
            log::info!("all volumes are back: {all}");
            all
        }
        Err(error) => {
            log::error!("volumes were not returned: {error}");
            false
        }
    }
}

fn ask_to_quit(dir: &Path) -> io::Result<()> {
    let start = Instant::now();
    let mut program = loop {
        match File::options().read(true).write(true).open(link::pipe(dir)) {
            // Somebody else is just connecting.
            Err(error) if error.kind() != io::ErrorKind::NotFound && start.elapsed() < Duration::from_secs(1) => std::thread::sleep(Duration::from_millis(20)),
            other => break other?,
        }
    };
    let mut pid = 0;
    unsafe { GetNamedPipeServerProcessId(HANDLE(program.as_raw_handle()), &mut pid) }?;
    let process = Process(unsafe { OpenProcess(PROCESS_SYNCHRONIZE, false, pid) }?);
    let message = br#"{"type":"quit"}"#;
    program.write_all(&(message.len() as u32).to_le_bytes())?;
    program.write_all(message)?;
    process.wait(QUITTING)
}

fn end(pid: u32) -> io::Result<()> {
    let process = Process(unsafe { OpenProcess(PROCESS_TERMINATE | PROCESS_SYNCHRONIZE, false, pid) }?);
    unsafe { TerminateProcess(process.0, 1) }?;
    process.wait(Duration::from_secs(2))
}

struct Process(HANDLE);

impl Process {
    fn wait(&self, patience: Duration) -> io::Result<()> {
        let result = unsafe { WaitForSingleObject(self.0, patience.as_millis() as u32) };
        if result.0 == 0 { Ok(()) } else { Err(io::ErrorKind::TimedOut.into()) }
    }
}

impl Drop for Process {
    fn drop(&mut self) {
        // Nothing useful can be done if closing fails.
        let _ = unsafe { CloseHandle(self.0) };
    }
}
