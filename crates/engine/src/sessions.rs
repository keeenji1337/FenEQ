// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
//! Applications in the Windows volume mixer.

use std::sync::Arc;
use std::sync::atomic::{AtomicU32, Ordering};
use std::time::Duration;

use windows::Win32::Media::Audio::Endpoints::IAudioMeterInformation;
use windows::Win32::Media::Audio::*;
use windows::Win32::System::Com::{CLSCTX_ALL, CoCreateInstance, CoTaskMemFree};
use windows::core::{HRESULT, HSTRING, Interface, PWSTR, Ref, implement};

use crate::error::Result;
use crate::journal::Journal;
use crate::places::Seat;
use crate::processes::Processes;
use crate::store;
use crate::undo::{DUCK, is_ducked};

/// Volume slider of one application on one device.
#[derive(Clone)]
pub(crate) struct Volume(ISimpleAudioVolume);

/// Loudness of one application right now.
pub(crate) struct Meter(IAudioMeterInformation);

// SAFETY: audio session objects are free-threaded, and every thread that touches them is in the
// multithreaded COM apartment (see `com`).
unsafe impl Send for Volume {}
unsafe impl Sync for Volume {}
unsafe impl Send for Meter {}

impl Volume {
    pub fn get(&self) -> Result<f32> {
        Ok(unsafe { self.0.GetMasterVolume() }?)
    }
    pub fn set(&self, volume: f32) -> Result<()> {
        Ok(unsafe { self.0.SetMasterVolume(volume, std::ptr::null()) }?)
    }
    /// The mute button in the Windows mixer.
    pub fn muted(&self) -> bool {
        unsafe { self.0.GetMute() }.is_ok_and(|muted| muted.as_bool())
    }
    pub fn mute(&self, muted: bool) -> Result<()> {
        Ok(unsafe { self.0.SetMute(muted, std::ptr::null()) }?)
    }
}

impl Meter {
    /// Loudest sample of the last 10 ms, 0 to 1, whatever the volume slider and the mute button say.
    pub fn level(&self) -> f32 {
        // Closed a moment ago: silence is the right answer.
        unsafe { self.0.GetPeakValue() }.unwrap_or(0.0)
    }
}

pub(crate) struct Session {
    pub seat: Seat,
    pub volume: Volume,
    pub meter: Meter,
    control: Control,
}

struct Control(IAudioSessionControl2);
// SAFETY: as for `Volume`.
unsafe impl Send for Control {}

impl Session {
    /// Whether it plays now, not when it was listed.
    pub fn plays(&self) -> bool {
        unsafe { self.control.0.GetState() }.is_ok_and(|state| state == AudioSessionStateActive)
    }
}

/// Joins the calling thread to the multithreaded COM apartment.
pub(crate) fn com() -> Result<()> {
    wasapi::initialize_mta().ok()?;
    Ok(())
}

fn take(text: PWSTR) -> String {
    let copy = unsafe { text.to_string() }.unwrap_or_default();
    unsafe { CoTaskMemFree(Some(text.0.cast())) };
    copy
}

/// All live sessions on all connected outputs, except system sounds and this program.
pub(crate) fn all() -> Result<Vec<Session>> {
    let me = std::process::id();
    everything().map(|found| found.into_iter().filter(|s| s.seat.pid != me).collect())
}

/// Sliders of this very process.
pub(crate) fn own() -> Result<Vec<Volume>> {
    let me = std::process::id();
    everything().map(|found| found.into_iter().filter(|s| s.seat.pid == me).map(|s| s.volume).collect())
}

fn everything() -> Result<Vec<Session>> {
    let mut found = vec![];
    unsafe {
        let devices: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)?;
        let outputs = devices.EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE)?;
        for i in 0..outputs.GetCount()? {
            // An output can be unplugged between counting and reading; the others still matter.
            if let Err(error) = on_device(&outputs.Item(i)?, &mut found) {
                log::debug!("skipping an output: {error}");
            }
        }
    }
    Ok(found)
}

unsafe fn on_device(device: &IMMDevice, found: &mut Vec<Session>) -> Result<()> {
    unsafe {
        let id = take(device.GetId()?);
        let manager: IAudioSessionManager2 = device.Activate(CLSCTX_ALL, None)?;
        let sessions = manager.GetSessionEnumerator()?;
        for i in 0..sessions.GetCount()? {
            let control: IAudioSessionControl2 = sessions.GetSession(i)?.cast()?;
            let state = control.GetState()?;
            let (pid, shared) = owner(&control);
            if state == AudioSessionStateExpired || pid == 0 {
                continue;
            }
            found.push(Session {
                seat: Seat {
                    key: take(control.GetSessionIdentifier()?),
                    pid,
                    shared,
                    device: id.clone(),
                    active: state == AudioSessionStateActive,
                },
                volume: Volume(control.cast()?),
                meter: Meter(control.cast()?),
                control: Control(control),
            });
        }
    }
    Ok(())
}

/// AUDCLNT_S_NO_SINGLE_PROCESS, missing from the bindings.
const NO_SINGLE_PROCESS: HRESULT = HRESULT(0x0889_000D);

/// The process that opened the session, and whether others play through it too.
fn owner(control: &IAudioSessionControl2) -> (u32, bool) {
    let mut pid = 0;
    // Called past the wrapper, which hides the "several processes" answer: it is a kind of success.
    let answer = unsafe { (Interface::vtable(control).GetProcessId)(control.as_raw(), &mut pid) };
    (if answer.is_ok() { pid } else { 0 }, answer == NO_SINGLE_PROCESS)
}

/// Turns the session down from `original`, which reaches the disk first. The journal stays locked
/// by the caller all this time, so nobody sees a record without a turned-down session.
pub(crate) fn duck(session: &Session, original: f32, journal: &mut Journal) -> Result<()> {
    journal.remember(&session.seat.key, original)?;
    session.volume.set(DUCK)
}

/// Gives the volume back, unless the user has already changed it. The record stays until
/// [`forget_returned`]: another copy of the application may still need it.
pub(crate) fn release(session: &Session, original: f32) -> Result<()> {
    if is_ducked(session.volume.get()?) { session.volume.set(original) } else { Ok(()) }
}

/// For a session that was turned down by somebody who is not there any more.
pub(crate) fn release_left_down(session: &Session, journal: &Journal) {
    if let Err(error) = release(session, original(&session.seat.key, journal)) {
        log::warn!("could not give a volume back, will try again: {error}");
    }
}

/// Only we use the turned-down value, so without a record the best guess is Windows' default.
pub(crate) fn original(key: &str, journal: &Journal) -> f32 {
    journal.get(key).unwrap_or(1.0)
}

/// Removes records nobody needs: the application is open and none of its copies is turned down.
/// A closed application keeps its record, because Windows keeps its turned-down volume: see [`correct_closed`].
pub(crate) fn forget_returned(sessions: &[Session], journal: &mut Journal) -> Result<()> {
    let returned = |key: &str| {
        let mut copies = sessions.iter().filter(|s| s.seat.key == key).peekable();
        copies.peek().is_some() && copies.all(|s| s.volume.get().is_ok_and(|now| !is_ducked(now)))
    };
    journal.retain(|key| !returned(key))
}

/// Between reading the remembered volume and showing up in the mixer a new session needs far less.
const OPENING: Duration = Duration::from_millis(100);

/// Gives volumes back to applications that were closed while turned down, by correcting what Windows
/// remembers about them. Those that are processed stay turned down: when opened again, they are taken
/// over without a burst of their own sound.
pub(crate) fn correct_closed(journal: &mut Journal, processed: impl Fn(&str) -> bool) -> Result<()> {
    let waiting: Vec<_> = journal.records().into_iter().filter(|(key, _)| !store::program(key).is_some_and(|name| processed(&name))).collect();
    if waiting.is_empty() {
        return Ok(());
    }
    let open = all()?;
    let mut corrected = vec![];
    for (key, _) in &waiting {
        if !open.iter().any(|s| s.seat.key == *key) && store::give_back(key, quietest(&waiting, key))? {
            corrected.push(key.as_str());
        }
    }
    if corrected.is_empty() {
        return Ok(());
    }
    // One that was opened in this very moment may have read the old volume, so its record stays. So does
    // that of a running one: its output may be unplugged, and come back with the old volume.
    std::thread::sleep(OPENING);
    let (open, running) = (all()?, Processes::now()?);
    let done = |key: &str| corrected.contains(&key) && !open.iter().any(|s| s.seat.key == key) && !store::program(key).is_some_and(|name| running.has(&name));
    journal.retain(|key| !done(key))
}

/// Windows calls the devices differently in its store, so with several of them it is not known which
/// volume belongs to which. Too quiet is easier to bear than too loud.
fn quietest(waiting: &[(String, f32)], key: &str) -> f32 {
    let same = waiting.iter().filter(|(other, _)| store::application(other) == store::application(key));
    same.map(|(_, volume)| *volume).fold(1.0, f32::min)
}

/// Counts sessions opened inside one recording, from the moment Windows creates them. Their sound is
/// recorded at once, but nobody has turned them down yet.
pub(crate) struct Arrivals {
    manager: IAudioSessionManager2,
    listener: IAudioSessionNotification,
}

// SAFETY: as for `Volume`.
unsafe impl Send for Arrivals {}

#[implement(IAudioSessionNotification)]
struct Listener {
    root: u32,
    arrived: Arc<AtomicU32>,
}

impl IAudioSessionNotification_Impl for Listener_Impl {
    fn OnSessionCreated(&self, new: Ref<IAudioSessionControl>) -> windows::core::Result<()> {
        let (pid, _) = owner(&new.ok()?.cast()?);
        if pid == self.root || Processes::now().is_ok_and(|p| p.inside(pid, self.root)) {
            self.arrived.fetch_add(1, Ordering::AcqRel);
        }
        Ok(())
    }
}

impl Arrivals {
    pub fn watch(device: &str, root: u32, arrived: Arc<AtomicU32>) -> Result<Self> {
        unsafe {
            let devices: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)?;
            let manager: IAudioSessionManager2 = devices.GetDevice(&HSTRING::from(device))?.Activate(CLSCTX_ALL, None)?;
            let listener: IAudioSessionNotification = Listener { root, arrived }.into();
            manager.RegisterSessionNotification(&listener)?;
            // Windows starts to notify only after the existing sessions have been counted.
            manager.GetSessionEnumerator()?.GetCount()?;
            Ok(Self { manager, listener })
        }
    }
}

impl Drop for Arrivals {
    fn drop(&mut self) {
        // The device may be gone already, and with it everybody who could notify.
        let _ = unsafe { self.manager.UnregisterSessionNotification(&self.listener) };
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn several_outputs_get_the_quietest_volume_of_their_application() {
        let waiting = [("a|x.exe", 1.0), ("b|x.exe", 0.3), ("b|y.exe", 0.1), ("a|z.exe", 0.7)].map(|(key, volume)| (key.to_owned(), volume));
        assert_eq!(["a|x.exe", "b|x.exe", "b|y.exe", "a|z.exe"].map(|key| quietest(&waiting, key)), [0.3, 0.3, 0.1, 0.7]);
    }
}
