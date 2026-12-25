// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
//! Asks for a program that is not running, with the window Windows has for it.

use std::path::{Path, PathBuf};

use windows::Win32::Foundation::{ERROR_CANCELLED, HWND};
use windows::Win32::System::Com::{CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize};
use windows::Win32::UI::Shell::Common::COMDLG_FILTERSPEC;
use windows::Win32::UI::Shell::{FOLDERID_Desktop, FOS_FILEMUSTEXIST, FOS_FORCEFILESYSTEM, FOS_NOCHANGEDIR, FileOpenDialog, IFileOpenDialog, IShellItem, KF_FLAG_DEFAULT, SHGetKnownFolderItem, SIGDN_FILESYSPATH};
use windows::core::{HRESULT, w};

/// Many shortcuts point at one of these, and the sound comes from the program it starts: Discord, Valorant,
/// a site kept as an application, a private window of Firefox.
const LAUNCHERS: [&str; 5] = ["update.exe", "updater.exe", "riotclientservices.exe", "chrome_proxy.exe", "private_browsing.exe"];

/// Returns once the user has chosen a file or changed their mind. `window` stays blocked until then.
pub fn program(window: isize) -> Result<Option<PathBuf>, String> {
    // The shell wants a thread of its own kind, as for icons.
    let ask = move || {
        unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) }.ok().map_err(|e| e.to_string())?;
        let answer = unsafe { ask(HWND(window as _)) };
        unsafe { CoUninitialize() };
        match answer {
            Ok(path) => Ok(Some(path)),
            Err(error) if error.code() == HRESULT::from_win32(ERROR_CANCELLED.0) => Ok(None),
            Err(error) => Err(error.to_string()),
        }
    };
    let thread = std::thread::Builder::new().name("feneq-pick".into()).spawn(ask).map_err(|e| e.to_string())?;
    let chosen = thread.join().map_err(|_| "окно выбора закрылось с ошибкой".to_owned())??;
    match chosen {
        Some(path) if launches(&path) => Err("этот ярлык только запускает её. Открой программу, включи в ней звук, и она появится в списке сама".into()),
        chosen => Ok(chosen),
    }
}

fn launches(path: &Path) -> bool {
    path.file_name().is_some_and(|name| LAUNCHERS.iter().any(|launcher| name.eq_ignore_ascii_case(launcher)))
}

unsafe fn ask(window: HWND) -> windows::core::Result<PathBuf> {
    unsafe {
        let dialog: IFileOpenDialog = CoCreateInstance(&FileOpenDialog, None, CLSCTX_INPROC_SERVER)?;
        dialog.SetTitle(w!("Какую программу добавить"))?;
        dialog.SetOkButtonLabel(w!("Добавить"))?;
        // Shortcuts are what people know, and Windows itself follows them to the program.
        dialog.SetFileTypes(&[COMDLG_FILTERSPEC { pszName: w!("Программы и ярлыки"), pszSpec: w!("*.exe;*.lnk") }])?;
        // We run for weeks, and a folder that is somebody's current one cannot be deleted.
        dialog.SetOptions(dialog.GetOptions()? | FOS_FORCEFILESYSTEM | FOS_FILEMUSTEXIST | FOS_NOCHANGEDIR)?;
        // Shortcuts of this user and of everybody together; the Start menu keeps them in two places. Without
        // it the window opens wherever it likes, which is no trouble.
        if let Ok(folder) = SHGetKnownFolderItem::<IShellItem>(&FOLDERID_Desktop, KF_FLAG_DEFAULT, None) {
            dialog.SetDefaultFolder(&folder)?;
        }
        dialog.Show(Some(window))?;
        let name = dialog.GetResult()?.GetDisplayName(SIGDN_FILESYSPATH)?;
        let path = PathBuf::from(String::from_utf16_lossy(name.as_wide()));
        CoTaskMemFree(Some(name.0.cast()));
        Ok(path)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_program_that_only_starts_another_is_not_taken_for_it() {
        for path in ["C:\\Users\\a\\AppData\\Local\\Discord\\Update.exe", "C:\\Riot Games\\Riot Client\\RiotClientServices.exe"] {
            assert!(launches(Path::new(path)), "{path}");
        }
        assert!(!launches(Path::new("C:\\Games\\update\\cs2.exe")) && !launches(Path::new("")));
    }
}
