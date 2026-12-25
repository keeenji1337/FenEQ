// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
//! Programs the user can see on the screen, whether they have made a sound yet or not.

use std::path::{Path, PathBuf};

use serde::Serialize;
use windows::Win32::Foundation::{HWND, LPARAM, TRUE};
use windows::Win32::Graphics::Dwm::{DWMWA_CLOAKED, DwmGetWindowAttribute};
use windows::Win32::UI::WindowsAndMessaging::{
    EnumWindows, FindWindowExW, GW_OWNER, GWL_EXSTYLE, GetWindow, GetWindowLongPtrW, GetWindowTextW, GetWindowThreadProcessId, IsWindowVisible,
    WS_EX_TOOLWINDOW,
};
use windows::core::{BOOL, w};

use crate::engine::AppId;
use crate::error::Result;
use crate::processes;

/// A program to choose from a list.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct KnownApp {
    pub id: AppId,
    pub title: String,
}

/// They have windows all the time, and nobody listens to them.
const PARTS_OF_WINDOWS: [&str; 5] = ["explorer.exe", "applicationframehost.exe", "textinputhost.exe", "systemsettings.exe", "shellexperiencehost.exe"];

/// Whether it is worth offering: neither a part of Windows nor ourselves.
fn worthy(program: &KnownApp) -> bool {
    let ours = std::env::current_exe().is_ok_and(|exe| exe.file_name().and_then(|name| name.to_str()).is_some_and(|name| program.id == name.into()));
    !ours && !PARTS_OF_WINDOWS.iter().any(|part| program.id == (*part).into())
}

/// A program that may never have been started. `None` if this cannot be one, or cannot be processed.
pub fn from_file(file: &Path) -> Option<(KnownApp, PathBuf)> {
    let executable = file.is_file() && file.extension().is_some_and(|e| e.eq_ignore_ascii_case("exe"));
    let program = of_file(file.to_str().filter(|_| executable)?, "").filter(worthy)?;
    Some((program, file.to_owned()))
}

/// By the file of the program, with the text of its window in case the file has no name inside.
fn of_file(path: &str, window: &str) -> Option<KnownApp> {
    let file = Path::new(path);
    let name = file.file_name()?.to_str()?;
    let title = processes::title(path).or_else(|| (!window.is_empty()).then(|| window.to_owned())).or_else(|| Some(file.file_stem()?.to_str()?.to_owned()))?;
    Some(KnownApp { id: name.into(), title })
}

/// Every program with a window, once, by title, together with its file. Reading the names takes a moment.
pub fn on_screen() -> Result<Vec<(KnownApp, PathBuf)>> {
    let mut windows: Vec<HWND> = vec![];
    unsafe { EnumWindows(Some(collect), LPARAM(&raw mut windows as isize)) }?;
    let mut found: Vec<(KnownApp, PathBuf)> = vec![];
    for window in windows {
        let Some(pid) = owner(window) else { continue };
        let Some((program, path)) = processes::path(pid).and_then(|path| Some((of_file(&path, &text(window))?, path))) else {
            log::info!("process {pid} with the window «{}» does not tell its file", text(window));
            continue;
        };
        if worthy(&program) && !found.iter().any(|(other, _)| other.id == program.id) {
            found.push((program, path.into()));
        }
    }
    found.sort_by_key(|(program, _)| program.title.to_lowercase());
    Ok(found)
}

unsafe extern "system" fn collect(window: HWND, list: LPARAM) -> BOOL {
    // SAFETY: `on_screen` passes its own list and waits for the end of the enumeration.
    unsafe { &mut *(list.0 as *mut Vec<HWND>) }.push(window);
    TRUE
}

fn process_of(window: HWND) -> u32 {
    let mut pid = 0;
    unsafe { GetWindowThreadProcessId(window, Some(&mut pid)) };
    pid
}

/// The process behind a window from the taskbar, `None` for all the other windows.
fn owner(window: HWND) -> Option<u32> {
    // First of all: a window of our own is asked for its text through its thread, which may be waiting for us.
    if process_of(window) == std::process::id() {
        return None;
    }
    unsafe {
        let tool = GetWindowLongPtrW(window, GWL_EXSTYLE) as u32 & WS_EX_TOOLWINDOW.0 != 0;
        let owned = GetWindow(window, GW_OWNER).is_ok_and(|owner| !owner.is_invalid());
        if tool || owned || !IsWindowVisible(window).as_bool() || text(window).is_empty() || cloaked(window) {
            return None;
        }
        // Programs from the store live inside a window of Windows itself.
        let inner = FindWindowExW(Some(window), None, w!("Windows.UI.Core.CoreWindow"), None).unwrap_or(window);
        Some(process_of(inner)).filter(|pid| *pid != 0)
    }
}

fn text(window: HWND) -> String {
    let mut buffer = [0u16; 256];
    let len = unsafe { GetWindowTextW(window, &mut buffer) };
    String::from_utf16_lossy(&buffer[..len.max(0) as usize]).trim().to_owned()
}

/// Windows keeps some windows "visible" that nobody can see.
fn cloaked(window: HWND) -> bool {
    let mut value = 0u32;
    let size = size_of::<u32>() as u32;
    unsafe { DwmGetWindowAttribute(window, DWMWA_CLOAKED, (&raw mut value).cast(), size) }.is_ok() && value != 0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_program_goes_by_the_best_name_there_is() {
        let explorer = format!("{}\\explorer.exe", std::env::var("SystemRoot").unwrap());
        let named = of_file(&explorer, "Documents").unwrap();
        assert_eq!(named.id, "explorer.exe".into());
        assert!(named.title != "Documents" && named.title.len() > 3, "{}", named.title);
        // No name inside the file: then the one on the window, then that of the file.
        let bare = |window| of_file("Z:\\Games\\CS2.exe", window).map(|p| (p.id, p.title));
        assert_eq!(bare("Counter-Strike 2"), Some(("cs2.exe".into(), "Counter-Strike 2".into())));
        assert_eq!(bare(""), Some(("cs2.exe".into(), "CS2".into())));
        assert_eq!(of_file("", "window"), None);
    }

    #[test]
    fn lists_each_program_once_and_no_parts_of_windows() {
        let found = on_screen().unwrap();
        for (i, (program, path)) in found.iter().enumerate() {
            assert!(!program.title.is_empty() && path.is_file(), "{program:?} {path:?}");
            assert!(!found[..i].iter().any(|(other, _)| other.id == program.id), "{program:?} twice");
            assert!(!PARTS_OF_WINDOWS.iter().any(|part| program.id == (*part).into()), "{program:?}");
        }
    }

    #[test]
    fn takes_only_the_file_of_a_program() {
        let dir = std::env::temp_dir().join(format!("fnq-files-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("folder.exe")).unwrap();
        for name in ["Game.EXE", "readme.txt", "explorer.exe"] {
            std::fs::write(dir.join(name), "").unwrap();
        }
        let taken = |name: &str| from_file(&dir.join(name)).map(|(program, file)| (program.id, program.title, file));
        assert_eq!(taken("Game.EXE"), Some(("game.exe".into(), "Game".into(), dir.join("Game.EXE"))));
        for name in ["readme.txt", "folder.exe", "nowhere.exe", "explorer.exe", ""] {
            assert_eq!(taken(name), None, "{name}");
        }
        assert!(from_file(&std::env::current_exe().unwrap()).is_none(), "ourselves");
        std::fs::remove_dir_all(dir).unwrap();
    }
}
