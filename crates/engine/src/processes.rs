// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
//! Which processes belong to one application.

use std::collections::HashMap;

use windows::Win32::Foundation::{CloseHandle, FILETIME, HANDLE};
use windows::Win32::System::Diagnostics::ToolHelp::*;
use windows::Win32::System::Threading::{
    GetProcessTimes, OpenProcess, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION, QueryFullProcessImageNameW,
};
use windows::Win32::Storage::FileSystem::{GetFileVersionInfoSizeW, GetFileVersionInfoW, VerQueryValueW};
use windows::core::{PCWSTR, PWSTR, w};

use crate::engine::AppId;
use crate::error::Result;

struct Handle(HANDLE);
impl Drop for Handle {
    fn drop(&mut self) {
        // Nothing useful can be done if closing fails.
        let _ = unsafe { CloseHandle(self.0) };
    }
}

pub(crate) struct Process {
    pub parent: u32,
    /// Lower case, for example "chrome.exe".
    pub name: String,
}

pub(crate) struct Processes(HashMap<u32, Process>);

impl Processes {
    pub fn now() -> Result<Self> {
        let mut found = HashMap::new();
        unsafe {
            let snapshot = Handle(CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0)?);
            let mut entry = PROCESSENTRY32W { dwSize: size_of::<PROCESSENTRY32W>() as u32, ..Default::default() };
            let mut more = Process32FirstW(snapshot.0, &mut entry);
            while more.is_ok() {
                let len = entry.szExeFile.iter().position(|c| *c == 0).unwrap_or(entry.szExeFile.len());
                let name = String::from_utf16_lossy(&entry.szExeFile[..len]).to_lowercase();
                found.insert(entry.th32ProcessID, Process { parent: entry.th32ParentProcessID, name });
                more = Process32NextW(snapshot.0, &mut entry);
            }
        }
        Ok(Self(found))
    }

    pub fn name(&self, pid: u32) -> Option<&str> {
        self.0.get(&pid).map(|p| p.name.as_str())
    }

    /// Whether a program with this name is running.
    pub fn has(&self, name: &str) -> bool {
        self.0.values().any(|p| p.name == name)
    }

    /// Topmost process that satisfies `wanted`, going up from `pid` while the program stays the same.
    /// `pid` itself if there is none.
    pub fn topmost(&self, pid: u32, wanted: impl Fn(u32) -> bool) -> u32 {
        let name = self.name(pid);
        self.ancestors(pid).take_while(|up| self.name(*up) == name).filter(|up| wanted(*up)).last().unwrap_or(pid)
    }

    /// Whether `pid` was started by `root`, directly or through other programs.
    pub fn inside(&self, pid: u32, root: u32) -> bool {
        self.ancestors(pid).any(|up| up == root)
    }

    fn launcher(&self, pid: u32) -> Option<&str> {
        self.ancestors(pid).filter_map(|up| self.name(up)).find(|name| *name != "cmd.exe")
    }

    /// From the parent up.
    fn ancestors(&self, pid: u32) -> impl Iterator<Item = u32> {
        // As long as the number of processes at most, even if the data loops.
        std::iter::successors(Some(pid), |pid| self.parent(*pid)).skip(1).take(self.0.len())
    }

    /// Windows reuses process numbers, so a recorded "parent" may be a newer stranger.
    fn parent(&self, pid: u32) -> Option<u32> {
        let parent = self.0.get(&pid)?.parent;
        let known = parent != pid && self.0.contains_key(&parent);
        let older = match (started(pid), started(parent)) {
            (Some(child), Some(parent)) => parent <= child,
            // Windows refused to tell, so believe the link.
            _ => true,
        };
        (known && older).then_some(parent)
    }

    #[cfg(test)]
    pub fn table<const N: usize>(rows: [(u32, u32, &str); N]) -> Self {
        Self(rows.map(|(pid, parent, name)| (pid, Process { parent, name: name.into() })).into())
    }
}

/// The program that started this process. The command line in between does not count: older browsers
/// start their helpers through it.
pub fn launcher(pid: u32) -> Option<AppId> {
    let processes = match Processes::now() {
        Ok(processes) => processes,
        Err(error) => {
            log::warn!("cannot tell who started process {pid}: {error}");
            return None;
        }
    };
    processes.launcher(pid).map(AppId::from)
}

/// Other processes that run the same file as this one.
pub fn copies() -> Vec<u32> {
    let own = std::process::id();
    let (Some(file), Ok(processes)) = (path(own), Processes::now()) else { return vec![] };
    let name = processes.name(own);
    let mut found: Vec<u32> = processes.0.keys().copied().filter(|pid| *pid != own && processes.name(*pid) == name).collect();
    found.retain(|pid| path(*pid).is_some_and(|other| other.eq_ignore_ascii_case(&file)));
    found
}

fn open(pid: u32) -> Option<Handle> {
    unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) }.ok().map(Handle)
}

fn started(pid: u32) -> Option<u64> {
    let process = open(pid)?;
    let mut times = [FILETIME::default(); 4];
    let [created, exited, kernel, user] = &mut times;
    unsafe { GetProcessTimes(process.0, created, exited, kernel, user) }.ok()?;
    Some(u64::from(created.dwHighDateTime) << 32 | u64::from(created.dwLowDateTime))
}

pub(crate) fn path(pid: u32) -> Option<String> {
    let process = open(pid)?;
    let mut buffer = [0u16; 1024];
    let mut len = buffer.len() as u32;
    unsafe { QueryFullProcessImageNameW(process.0, PROCESS_NAME_WIN32, PWSTR(buffer.as_mut_ptr()), &mut len) }.ok()?;
    Some(String::from_utf16_lossy(&buffer[..len as usize]))
}

/// Name the program gives itself, for example "Google Chrome".
pub(crate) fn title(path: &str) -> Option<String> {
    let path: Vec<u16> = path.encode_utf16().chain([0]).collect();
    let path = PCWSTR(path.as_ptr());
    unsafe {
        let size = GetFileVersionInfoSizeW(path, None);
        if size == 0 {
            return None;
        }
        // u32 keeps the block aligned for the structures inside.
        let mut info = vec![0u32; size.div_ceil(4) as usize];
        GetFileVersionInfoW(path, None, size, info.as_mut_ptr().cast()).ok()?;
        let query = |name: PCWSTR| {
            let (mut value, mut len) = (std::ptr::null_mut(), 0);
            VerQueryValueW(info.as_ptr().cast(), name, &mut value, &mut len).as_bool().then_some((value, len as usize))
        };
        let (languages, bytes) = query(w!("\\VarFileInfo\\Translation"))?;
        let languages = std::slice::from_raw_parts(languages.cast::<[u16; 2]>(), bytes / 4);
        languages.iter().find_map(|[language, page]| {
            let name = format!("\\StringFileInfo\\{language:04x}{page:04x}\\FileDescription");
            let name: Vec<u16> = name.encode_utf16().chain([0]).collect();
            let (text, len) = query(PCWSTR(name.as_ptr()))?;
            let text = String::from_utf16_lossy(std::slice::from_raw_parts(text.cast::<u16>(), len));
            let text = text.trim_end_matches('\0').trim();
            (!text.is_empty()).then(|| text.to_owned())
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // Far above any real process number.
    const N: u32 = 4_000_000_000;

    #[test]
    fn finds_the_main_process_of_a_browser() {
        let t = Processes::table([(N + 4, 0, "explorer.exe"), (N + 10, N + 4, "chrome.exe"), (N + 11, N + 10, "chrome.exe"), (N + 12, N + 11, "chrome.exe")]);
        assert_eq!(t.topmost(N + 12, |_| true), N + 10);
        assert_eq!(t.topmost(N + 12, |pid| pid == N + 11), N + 11);
        assert_eq!(t.topmost(N + 12, |_| false), N + 12);
        assert_eq!(t.topmost(N + 10, |_| true), N + 10);
        assert_eq!(t.topmost(N + 999, |_| true), N + 999);
        assert!(t.inside(N + 12, N + 4) && !t.inside(N + 4, N + 12) && !t.inside(N + 12, N + 12));
    }

    #[test]
    fn finds_the_browser_behind_its_helper() {
        let t = Processes::table([
            (N + 1, 0, "explorer.exe"),
            (N + 2, N + 1, "msedge.exe"),
            (N + 3, N + 2, "cmd.exe"),
            (N + 4, N + 3, "feneq.exe"),
            (N + 5, N + 2, "feneq.exe"),
            (N + 6, N + 999, "feneq.exe"),
        ]);
        assert_eq!([N + 4, N + 5, N + 6].map(|pid| t.launcher(pid)), [Some("msedge.exe"), Some("msedge.exe"), None]);
    }

    #[test]
    fn is_not_fooled_by_loops() {
        let looped = Processes::table([(N + 1, N + 2, "a.exe"), (N + 2, N + 1, "a.exe"), (N + 3, N + 3, "a.exe")]);
        assert!([N + 1, N + 2].contains(&looped.topmost(N + 1, |_| true)));
        assert_eq!(looped.topmost(N + 3, |_| true), N + 3);
        assert!(!looped.inside(N + 1, N + 3));
    }

    #[test]
    fn is_not_fooled_by_a_reused_number() {
        let mut child = std::process::Command::new("cmd").args(["/c", "pause"]).stdin(std::process::Stdio::piped()).stdout(std::process::Stdio::null()).spawn().unwrap();
        let (me, newer) = (std::process::id(), child.id());
        // As if this process had been started by its own child.
        let t = Processes::table([(me, newer, "a.exe"), (newer, N, "a.exe")]);
        let fooled = t.topmost(me, |_| true);
        child.kill().unwrap();
        child.wait().unwrap();
        assert_eq!(fooled, me);
    }

    #[test]
    fn reads_the_name_a_program_gives_itself() {
        let explorer = format!("{}\\explorer.exe", std::env::var("SystemRoot").unwrap());
        assert!(title(&explorer).is_some_and(|t| t.len() > 3 && !t.contains('\0')));
        assert_eq!(title(&std::env::current_exe().unwrap().to_string_lossy()), None);
        assert_eq!(title("Z:\\missing.exe"), None);
    }

    #[test]
    fn sees_this_very_process() {
        let me = std::process::id();
        let all = Processes::now().unwrap();
        let exe = std::env::current_exe().unwrap();
        assert_eq!(all.name(me).unwrap(), exe.file_name().unwrap().to_string_lossy().to_lowercase());
        assert_eq!(path(me).unwrap().to_lowercase(), exe.to_string_lossy().to_lowercase());
    }
}
