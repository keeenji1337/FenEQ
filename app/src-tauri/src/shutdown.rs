// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
//! Windows remembers the volume of an application at the moment it closes. If the computer is shut
//! down while an application is turned down, it would be silent after the restart, so volumes go
//! back before that. Windows announces a shutdown only to windows, hence an invisible one.

use std::sync::OnceLock;

use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::WindowsAndMessaging::*;
use windows::core::w;

pub enum Shutdown {
    Starting,
    Cancelled,
}

type Listener = Box<dyn Fn(Shutdown) + Send + Sync>;
static LISTENER: OnceLock<Listener> = OnceLock::new();

/// `listener` runs on its own thread; Windows waits until it returns.
pub fn listen(listener: impl Fn(Shutdown) + Send + Sync + 'static) -> std::io::Result<()> {
    if LISTENER.set(Box::new(listener)).is_err() {
        return Ok(());
    }
    std::thread::Builder::new().name("feneq-shutdown".into()).spawn(|| {
        if let Err(error) = unsafe { run() } {
            log::error!("shutdown will go unnoticed: {error}");
        }
    })?;
    Ok(())
}

unsafe fn run() -> windows::core::Result<()> {
    unsafe {
        let instance = GetModuleHandleW(None)?.into();
        let class = WNDCLASSW { lpfnWndProc: Some(answer), hInstance: instance, lpszClassName: w!("FenEQ shutdown"), ..Default::default() };
        if RegisterClassW(&class) == 0 {
            return Err(windows::core::Error::from_thread());
        }
        // An ordinary window that is never shown: message-only ones are not told about shutdowns.
        let style = WINDOW_STYLE::default();
        CreateWindowExW(WS_EX_TOOLWINDOW, class.lpszClassName, w!("FenEQ"), style, 0, 0, 0, 0, None, None, Some(instance), None)?;
        let mut message = MSG::default();
        while GetMessageW(&mut message, None, 0, 0).as_bool() {
            DispatchMessageW(&message);
        }
    }
    Ok(())
}

unsafe extern "system" fn answer(window: HWND, message: u32, w: WPARAM, l: LPARAM) -> LRESULT {
    let tell = |what| {
        if let Some(listener) = LISTENER.get() {
            listener(what);
        }
    };
    match message {
        WM_QUERYENDSESSION => {
            tell(Shutdown::Starting);
            LRESULT(1)
        }
        WM_ENDSESSION if w.0 == 0 => {
            tell(Shutdown::Cancelled);
            LRESULT(0)
        }
        _ => unsafe { DefWindowProcW(window, message, w, l) },
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc::channel;
    use std::time::Duration;

    #[test]
    fn hears_a_shutdown_and_its_cancellation() {
        let (heard, news) = channel();
        let heard = std::sync::Mutex::new(heard);
        listen(move |what| heard.lock().unwrap().send(matches!(what, Shutdown::Starting)).unwrap()).unwrap();
        // The thread needs a moment to create its window.
        // FenEQ itself may be running, and must not hear this.
        let ours = || {
            let mut last = None;
            while let Ok(window) = unsafe { FindWindowExW(None, last, w!("FenEQ shutdown"), None) } {
                let mut owner = 0;
                unsafe { GetWindowThreadProcessId(window, Some(&mut owner)) };
                if owner == std::process::id() {
                    return Some(window);
                }
                last = Some(window);
            }
            None
        };
        let window = (0..100)
            .find_map(|_| {
                std::thread::sleep(Duration::from_millis(20));
                ours()
            })
            .unwrap();
        assert_eq!(unsafe { SendMessageW(window, WM_QUERYENDSESSION, None, None) }, LRESULT(1));
        unsafe { SendMessageW(window, WM_ENDSESSION, Some(WPARAM(0)), None) };
        let next = || news.recv_timeout(Duration::from_secs(2)).unwrap();
        assert_eq!((next(), next()), (true, false));
    }
}
