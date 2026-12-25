// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
//! A taskbar that hides itself stays on the screen only while the pointer is over it or while it is in front.
//! A menu that takes its place in front sends it away.

use windows::Win32::Foundation::{HWND, LPARAM, POINT, RECT};
use windows::Win32::Graphics::Dwm::{DWMWA_CLOAKED, DwmGetWindowAttribute};
use windows::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBD_EVENT_FLAGS, KEYBDINPUT, KEYEVENTF_KEYUP, SendInput, VIRTUAL_KEY, VK_ESCAPE, VK_LBUTTON, VK_MBUTTON, VK_RBUTTON};
use windows::Win32::UI::Shell::{ABM_GETSTATE, ABS_AUTOHIDE, APPBARDATA, SHAppBarMessage};
use windows::Win32::UI::WindowsAndMessaging::{
    EnumWindows, FindWindowW, GA_ROOT, GWL_EXSTYLE, GetAncestor, GetClassNameW, GetCursorPos, GetForegroundWindow, GetWindowLongPtrW, GetWindowRect, GetWindowThreadProcessId, HWND_TOPMOST, IsIconic, IsWindowVisible,
    SW_HIDE, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_SHOWWINDOW, SetForegroundWindow, SetWindowLongPtrW, SetWindowPos, ShowWindow, WINDOW_EX_STYLE, WS_EX_NOACTIVATE, WS_EX_TOPMOST, WindowFromPoint,
};
use windows::core::{BOOL, w};

/// A window, for another thread as well.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Handle(isize);

impl From<HWND> for Handle {
    fn from(window: HWND) -> Self {
        Self(window.0 as isize)
    }
}

impl Handle {
    const fn raw(self) -> HWND {
        HWND(self.0 as *mut _)
    }

    fn is_bar(self) -> bool {
        let mut name = [0u16; 32];
        let length = unsafe { GetClassNameW(self.raw(), &mut name) };
        let name = String::from_utf16_lossy(&name[..usize::try_from(length).unwrap_or(0)]);
        name == "Shell_TrayWnd" || name == "Shell_SecondaryTrayWnd"
    }

    fn thread(self) -> u32 {
        unsafe { GetWindowThreadProcessId(self.raw(), None) }
    }

    fn holds(self, at: POINT) -> bool {
        let mut place = RECT::default();
        unsafe { GetWindowRect(self.raw(), &raw mut place) }.is_ok() && (place.left..place.right).contains(&at.x) && (place.top..place.bottom).contains(&at.y)
    }

    pub fn visible(self) -> bool {
        unsafe { IsWindowVisible(self.raw()).as_bool() }
    }

    /// One that a user can see and work in, and not one that lies over all the others.
    fn usual(self) -> bool {
        let style = WINDOW_EX_STYLE(unsafe { GetWindowLongPtrW(self.raw(), GWL_EXSTYLE) } as u32);
        let mut cloaked = 0u32;
        // Those of the other desktops, and the sleeping ones of the store, are "visible" as well.
        let known = unsafe { DwmGetWindowAttribute(self.raw(), DWMWA_CLOAKED, (&raw mut cloaked).cast(), size_of::<u32>() as u32) };
        self.visible() && !unsafe { IsIconic(self.raw()).as_bool() } && !style.contains(WS_EX_TOPMOST) && !style.contains(WS_EX_NOACTIVATE) && (known.is_err() || cloaked == 0)
    }

    pub fn hide(self) {
        // Says whether it was visible before.
        let _ = unsafe { ShowWindow(self.raw(), SW_HIDE) };
    }

    pub fn to_front(self) -> bool {
        let come = || unsafe { SetForegroundWindow(self.raw()).as_bool() && GetForegroundWindow() == self.raw() };
        come() || {
            press_nothing();
            come()
        }
    }

    /// Whether a press on it makes it the window in front.
    pub fn take_presses(self, in_front: bool) {
        let style = WINDOW_EX_STYLE(unsafe { GetWindowLongPtrW(self.raw(), GWL_EXSTYLE) } as u32);
        let wanted = if in_front { style & !WS_EX_NOACTIVATE } else { style | WS_EX_NOACTIVATE };
        if wanted != style {
            unsafe { SetWindowLongPtrW(self.raw(), GWL_EXSTYLE, wanted.0 as isize) };
        }
    }

    /// Shows it over everything and leaves in front whoever is there.
    pub fn show_aside(self) -> windows::core::Result<()> {
        unsafe { SetWindowPos(self.raw(), Some(HWND_TOPMOST), 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW) }
    }
}

/// Windows lets only the program with the last key press say who is in front. This key exists on no keyboard and means nothing.
fn press_nothing() {
    let key = |flags| INPUT { r#type: INPUT_KEYBOARD, Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: VIRTUAL_KEY(0xE8), dwFlags: flags, ..Default::default() } } };
    unsafe { SendInput(&[key(KEYBD_EVENT_FLAGS(0)), key(KEYEVENTF_KEYUP)], size_of::<INPUT>() as i32) };
}

pub fn hides_itself() -> bool {
    let mut data = APPBARDATA { cbSize: size_of::<APPBARDATA>() as u32, ..Default::default() };
    unsafe { SHAppBarMessage(ABM_GETSTATE, &raw mut data) as u32 & ABS_AUTOHIDE != 0 }
}

fn pointer() -> POINT {
    let mut at = POINT::default();
    // Without a pointer it is in the corner, where nobody has pressed anything.
    let _ = unsafe { GetCursorPos(&raw mut at) };
    at
}

pub fn pointer_at() -> (f64, f64) {
    let at = pointer();
    (f64::from(at.x), f64::from(at.y))
}

/// The taskbar at this place. The hidden icons have a window of their own, and there it is the main one.
pub fn at(x: f64, y: f64) -> Option<Handle> {
    let there = Handle::from(unsafe { GetAncestor(WindowFromPoint(POINT { x: x as i32, y: y as i32 }), GA_ROOT) });
    if there.is_bar() { Some(there) } else { main() }
}

fn main() -> Option<Handle> {
    unsafe { FindWindowW(w!("Shell_TrayWnd"), None) }.ok().map(Handle::from)
}

/// The window in front, if it is somebody's work and not the taskbar with its own little windows.
pub fn work() -> Option<Handle> {
    let front = Handle::from(unsafe { GetForegroundWindow() });
    (front.0 != 0 && !front.is_bar() && main().is_none_or(|bar| bar.thread() != front.thread())).then_some(front)
}

/// The highest of the usual windows. It is what was in front, if now the taskbar is.
pub fn under() -> Option<Handle> {
    unsafe extern "system" fn look(window: HWND, found: LPARAM) -> BOOL {
        let this = Handle::from(window);
        if !this.usual() || main().is_some_and(|bar| bar.thread() == this.thread()) {
            return true.into();
        }
        unsafe { *(found.0 as *mut Option<Handle>) = Some(this) };
        false.into()
    }
    let mut found = None;
    // Stopped half way, it calls that an error.
    let _ = unsafe { EnumWindows(Some(look), LPARAM(&raw mut found as isize)) };
    found
}

/// Gives the front back to what was there, if the taskbar still has it. Should Windows refuse, the next press anywhere does the same.
pub fn give_back(to: Handle) {
    if Handle::from(unsafe { GetForegroundWindow() }).is_bar() && to.visible() && !unsafe { IsIconic(to.raw()).as_bool() } {
        to.to_front();
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Front {
    Bar,
    Menu,
    /// One window has just left, and the next one has not come yet.
    Nobody,
    Other,
}

/// What has happened since the last look.
#[derive(Clone, Copy, Debug)]
pub struct Look {
    pub front: Front,
    /// A button of the mouse, anywhere but in the menu.
    pub pressed: bool,
    pub escape: bool,
}

impl Look {
    pub fn at(menu: Handle) -> Self {
        let front = Handle::from(unsafe { GetForegroundWindow() });
        // The lowest bit: pressed and let go since the last question.
        let down = |key: u16| unsafe { GetAsyncKeyState(i32::from(key)) } != 0;
        // Each has to be asked, or it would be told about an old press the next time.
        let buttons = [VK_LBUTTON, VK_RBUTTON, VK_MBUTTON].map(|key| down(key.0));
        Self {
            front: match front {
                Handle(0) => Front::Nobody,
                front if front == menu => Front::Menu,
                front if front.is_bar() => Front::Bar,
                _ => Front::Other,
            },
            pressed: buttons.contains(&true) && !menu.holds(pointer()),
            escape: down(VK_ESCAPE.0),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Windows keeps the switch of its settings here: the lowest bit of the ninth byte.
    #[test]
    fn knows_whether_the_taskbar_of_this_computer_hides_itself() {
        let key = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Explorer\StuckRects3";
        let said = std::process::Command::new("reg").args(["query", key, "/v", "Settings"]).output().unwrap();
        let said = String::from_utf8_lossy(&said.stdout).into_owned();
        // A computer without a desktop has no taskbar either.
        let Some(bytes) = said.split_whitespace().last().filter(|v| v.len() > 18 && v.bytes().all(|b| b.is_ascii_hexdigit())) else { return };
        assert_eq!(hides_itself(), u8::from_str_radix(&bytes[16..18], 16).unwrap() & 1 == 1, "{bytes}");
    }

    #[test]
    fn the_window_under_the_taskbar_is_somebodys_work() {
        let Some(window) = under() else { return };
        assert!(window.usual() && !window.is_bar());
    }
}
