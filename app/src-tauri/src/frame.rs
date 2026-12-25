// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
//! The edge Windows draws around a window that has no title bar of its own.

use tauri::WebviewWindow;
use windows::Win32::Foundation::HWND;
use windows::Win32::Graphics::Dwm::{DWMWA_BORDER_COLOR, DWMWA_COLOR_NONE, DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_ROUND, DwmSetWindowAttribute};

/// Takes the outline away and keeps the round corners. Windows 11 can do it, Windows 10 answers with an error.
pub fn bare(window: &WebviewWindow) -> Result<(), String> {
    let handle = HWND(window.hwnd().map_err(|e| e.to_string())?.0);
    let set = |what, value: u32| unsafe { DwmSetWindowAttribute(handle, what, (&raw const value).cast(), size_of::<u32>() as u32) };
    set(DWMWA_BORDER_COLOR, DWMWA_COLOR_NONE).and_then(|()| set(DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_ROUND.0 as u32)).map_err(|e| e.to_string())
}
