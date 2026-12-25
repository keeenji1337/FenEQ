// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
//! The icon by the clock and its menu. The menu is a small window with a page of ours: that of Windows
//! looks like a visitor from another program.

use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant};

use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, LogicalSize, Manager, PhysicalPosition, PhysicalSize, Rect, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

use windows::Win32::Foundation::HWND;
use windows::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, SetForegroundWindow};

use crate::taskbar::{self, Front, Handle, Look};
use crate::{frame, open_window};

const ICON: &str = "main";
/// Of its window. The page knows by it what to show.
pub const MENU: &str = "tray";
/// Between the menu and the taskbar, and to the edges of the screen.
const GAP: f64 = 8.0;
/// A page that has not answered after this will not.
const PATIENCE: Duration = Duration::from_secs(5);
/// But a new one may only be slow: on a busy computer a window takes up to 15 seconds.
const SLOW: Duration = Duration::from_secs(30);
/// The page answers with its size.
const HELLO: &str = "window.dispatchEvent(new Event('asked'))";
/// Right after the press the taskbar may still be coming to the front, over the menu. Nobody presses elsewhere that soon.
const UNREST: Duration = Duration::from_millis(400);
/// How often an open menu that is not in front looks whether it is time to go.
const WATCH: Duration = Duration::from_millis(30);

#[derive(Default)]
pub struct Menu(Mutex<Stage>);

#[derive(Default)]
struct Stage {
    making: bool,
    made: Option<Instant>,
    /// The page has been heard since then.
    answered: bool,
    /// Asked for, and since when. Shown as soon as the page answers.
    wanted: Option<(Icon, Instant)>,
    shown: Option<Instant>,
    /// There was no menu, and the user is asked what to do.
    asking: bool,
    /// The icon was pressed with the mouse, and not called by the keyboard.
    pointed: bool,
    /// Open, and the taskbar is in front instead of it.
    aside: bool,
    /// Which time the menu is open. Whoever watched over an earlier one has no say in this one.
    opening: u32,
    /// Who was in front before the icon was pressed.
    before: Option<Handle>,
}

impl Stage {
    /// A press on the icon. Says whether the menu has to be called: not if it is on its way, or if the user is being asked already.
    fn want(&mut self, icon: Icon, now: Instant) -> bool {
        if self.asking {
            return false;
        }
        let since = self.wanted.map(|(_, since)| since);
        self.wanted = Some((icon, since.unwrap_or(now)));
        since.is_none()
    }

    /// The menu called at `since` has not come yet, and nobody has changed their mind.
    fn late(&self, since: Instant) -> bool {
        self.wanted.is_some_and(|(_, wanted)| wanted == since)
    }

    /// The page will not answer any more. One that never has may only be slow.
    fn dead(&self, now: Instant) -> bool {
        self.answered || self.made.is_some_and(|since| now.duration_since(since) > SLOW)
    }
}

/// What a menu that is not in front does next. Nobody tells it that the user is busy with something else.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Next {
    Wait,
    /// The taskbar has lost the front to nobody's press, and would go away.
    Recall,
    Close,
    /// By the keyboard: whoever was in front before should have it again.
    Dismiss,
}

const fn next(look: Look, open: Duration) -> Next {
    let early = open.as_millis() < UNREST.as_millis();
    match look {
        Look { pressed: true, .. } => Next::Close,
        Look { escape: true, .. } => Next::Dismiss,
        Look { front: Front::Other, .. } if early => Next::Recall,
        Look { front: Front::Other, .. } => Next::Close,
        _ => Next::Wait,
    }
}

/// Where the icon is on the screen, in pixels.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Icon {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

impl Icon {
    /// With a little to spare: the pointer moves on while the menu is on its way.
    fn near(self, (x, y): (f64, f64)) -> bool {
        let spare = self.height;
        (self.x - spare..=self.x + self.width + spare).contains(&x) && (self.y - spare..=self.y + self.height + spare).contains(&y)
    }
}

impl From<Rect> for Icon {
    fn from(rect: Rect) -> Self {
        let (at, size) = (rect.position.to_physical::<f64>(1.0), rect.size.to_physical::<f64>(1.0));
        Self { x: at.x, y: at.y, width: size.width, height: size.height }
    }
}

/// The part of the screen that no taskbar covers.
#[derive(Clone, Copy, Debug)]
struct Area {
    left: f64,
    top: f64,
    right: f64,
    bottom: f64,
}

/// Over the middle of the icon, or under it where the taskbar is at the top. Always on the screen.
fn place(icon: Icon, (width, height): (f64, f64), area: Area, gap: f64) -> (f64, f64) {
    // A menu larger than the screen shows its beginning.
    let within = |v: f64, from: f64, to: f64| v.min(to).max(from);
    let above = icon.y.min(area.bottom) - gap - height;
    let y = if above >= area.top + gap { above } else { (icon.y + icon.height).max(area.top) + gap };
    let x = icon.x + icon.width / 2.0 - width / 2.0;
    (within(x, area.left + gap, area.right - gap - width), within(y, area.top + gap, area.bottom - gap - height))
}

pub fn build(app: &tauri::App) -> tauri::Result<()> {
    app.manage(Menu::default());
    let mut tray = TrayIconBuilder::with_id(ICON).tooltip("FenEQ").on_tray_icon_event(|tray, event| {
        let app = tray.app_handle();
        match event {
            TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } => {
                stage(app).wanted = None;
                open_window(app);
            }
            TrayIconEvent::Click { button: MouseButton::Right, button_state: MouseButtonState::Up, rect, .. } => ask(app, rect.into()),
            // It takes a moment to make, and the pointer comes before the press.
            TrayIconEvent::Enter { .. } => {
                remember(app);
                prepare(app);
            }
            TrayIconEvent::Move { .. } => remember(app),
            _ => {}
        }
    });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    Ok(())
}

/// Windows keeps the picture of a program that ended without taking its icon away.
pub fn show_icon(app: &AppHandle, visible: bool) {
    if let Some(tray) = app.tray_by_id(ICON)
        && let Err(error) = tray.set_visible(visible)
    {
        log::warn!("the tray icon stays as it was: {error}");
    }
}

pub fn tooltip(app: &AppHandle, text: &str) {
    if let Some(tray) = app.tray_by_id(ICON)
        && let Err(error) = tray.set_tooltip(Some(text))
    {
        log::warn!("the tray icon cannot say \"{text}\": {error}");
    }
}

fn stage(app: &AppHandle) -> MutexGuard<'_, Stage> {
    app.state::<Menu>().inner().0.lock().unwrap_or_else(|e| e.into_inner())
}

/// The press itself brings the taskbar to the front. It is there already if the icon is among the hidden ones.
fn remember(app: &AppHandle) {
    let window = taskbar::work().or_else(taskbar::under);
    let mut stage = stage(app);
    if !stage.aside && stage.wanted.is_none() {
        stage.before = window;
    }
}

/// Makes the window, hidden, if there is none.
fn prepare(app: &AppHandle) {
    {
        let mut stage = stage(app);
        if stage.making || app.get_webview_window(MENU).is_some() {
            return;
        }
        stage.making = true;
        stage.made = Some(Instant::now());
        stage.answered = false;
    }
    // Made where the event is handled, it would never be finished: both wait for the same thread.
    let handle = app.clone();
    let made = std::thread::Builder::new().name("feneq-menu".into()).spawn(move || {
        if let Err(error) = make(&handle) {
            fail(&handle, &error.to_string());
        }
        stage(&handle).making = false;
    });
    if let Err(error) = made {
        stage(app).making = false;
        fail(app, &error.to_string());
    }
}

fn make(app: &AppHandle) -> tauri::Result<()> {
    let window = WebviewWindowBuilder::new(app, MENU, WebviewUrl::default())
        .title("Меню FenEQ")
        .inner_size(312.0, 170.0)
        .decorations(false)
        .resizable(false)
        .skip_taskbar(true)
        .always_on_top(true)
        .shadow(true)
        .theme(Some(tauri::Theme::Dark))
        .background_color(tauri::window::Color(0x2a, 0x2a, 0x2d, 0xff))
        .focused(false)
        .visible(false);
    let window = crate::for_tests(window).build()?;
    if let Err(error) = frame::bare(&window) {
        log::info!("the menu keeps the outline of Windows: {error}");
    }
    Ok(())
}

fn ask(app: &AppHandle, icon: Icon) {
    let now = Instant::now();
    // Now and not when the page answers: the pointer goes on.
    let pointed = icon.near(taskbar::pointer_at());
    {
        let mut stage = stage(app);
        stage.pointed = pointed;
        if !stage.want(icon, now) {
            return;
        }
    }
    prepare(app);
    // One that is still loading tells its size by itself.
    if let Some(window) = app.get_webview_window(MENU)
        && let Err(error) = window.eval(HELLO)
    {
        log::warn!("the menu by the clock cannot be asked: {error}");
    }
    let handle = app.clone();
    let late = move || {
        std::thread::sleep(PATIENCE);
        if stage(&handle).late(now) {
            fail(&handle, "its page does not answer");
        }
    };
    if let Err(error) = std::thread::Builder::new().name("feneq-late".into()).spawn(late) {
        fail(app, &error.to_string());
    }
}

/// There is no menu. If nobody waits for it, the next press will try again.
fn fail(app: &AppHandle, error: &str) {
    log::error!("the menu by the clock did not open: {error}");
    let dead = {
        let mut stage = stage(app);
        if stage.wanted.take().is_none() {
            return;
        }
        stage.dead(Instant::now())
    };
    if dead
        && let Some(window) = app.get_webview_window(MENU)
        && let Err(error) = window.destroy()
    {
        log::warn!("the dead menu stays: {error}");
    }
    offer(app);
}

/// Without a menu there must still be a way out. Windows asks, because pages may be the very thing that does not work.
fn offer(app: &AppHandle) {
    stage(app).asking = true;
    let handle = app.clone();
    let question = move || {
        let leave = crate::confirm("Закрыть FenEQ? Звук программ станет обычным.\n\nЕсли нет, откроется окно программы.", "Меню FenEQ не открылось");
        stage(&handle).asking = false;
        if leave { handle.exit(0) } else { open_window(&handle) }
    };
    if let Err(error) = std::thread::Builder::new().name("feneq-question".into()).spawn(question) {
        log::error!("cannot even ask: {error}");
        stage(app).asking = false;
        open_window(app);
    }
}

/// Shows the menu if it is wanted. The page has just answered, so there is something to see.
fn show(app: &AppHandle, size: (f64, f64)) {
    let Some(window) = app.get_webview_window(MENU) else { return };
    let (icon, pointed) = {
        let mut stage = stage(app);
        let Some((icon, _)) = stage.wanted.take() else { return };
        stage.shown = Some(Instant::now());
        stage.aside = false;
        stage.opening = stage.opening.wrapping_add(1);
        (icon, stage.pointed)
    };
    let bar = if aside(forced(), pointed, taskbar::hides_itself) { taskbar::at(icon.x + icon.width / 2.0, icon.y + icon.height / 2.0) } else { None };
    let in_front = bar.is_none_or(Handle::to_front);
    if !in_front {
        log::warn!("the taskbar does not come to the front, so it may hide from under the menu");
    }
    let shown = put(&window, icon, size).and_then(|()| match bar {
        Some(bar) if in_front => show_aside(app, &window, bar),
        _ => {
            handle(&window)?.take_presses(true);
            window.show()?;
            to_front(&window)
        }
    });
    if let Err(error) = shown {
        log::error!("the menu by the clock was not shown: {error}");
        // Or half of it: visible, and with nobody to close it.
        hide(app);
        offer(app);
    }
}

/// Whether to leave the taskbar in front, because it would go away otherwise. Then the keyboard is not ours,
/// so whoever called the menu by the keyboard gets the usual one.
fn aside(forced: Option<bool>, pointed: bool, hides: impl FnOnce() -> bool) -> bool {
    forced.unwrap_or_else(|| pointed && hides())
}

/// The checks try both ways, whatever the taskbar of this computer does.
fn forced() -> Option<bool> {
    std::env::var("FENEQ_TASKBAR").ok().filter(|_| cfg!(debug_assertions)).map(|kind| kind == "hides")
}

fn handle(window: &WebviewWindow) -> tauri::Result<Handle> {
    Ok(HWND(window.hwnd()?.0).into())
}

fn show_aside(app: &AppHandle, window: &WebviewWindow, bar: Handle) -> tauri::Result<()> {
    let menu = handle(window)?;
    menu.take_presses(false);
    // The press that has called the menu is not one beside it.
    let _ = Look::at(menu);
    let opening = {
        let mut stage = stage(app);
        stage.aside = true;
        stage.opening
    };
    menu.show_aside().map_err(|error| std::io::Error::other(error.to_string()))?;
    let app = app.clone();
    std::thread::Builder::new().name("feneq-aside".into()).spawn(move || keep_aside(&app, opening, menu, bar))?;
    Ok(())
}

/// Until the menu is closed. It ends by itself if somebody else has closed it.
fn keep_aside(app: &AppHandle, opening: u32, menu: Handle, bar: Handle) {
    let since = Instant::now();
    let close: fn(&AppHandle) = loop {
        std::thread::sleep(WATCH);
        if !menu.visible() || stage(app).opening != opening {
            return;
        }
        match next(Look::at(menu), since.elapsed()) {
            Next::Wait => {}
            Next::Recall => drop(bar.to_front()),
            Next::Close => break hide,
            Next::Dismiss => break dismiss,
        }
    };
    // It is shown there too, so another press on the icon comes either before this or after it.
    let handle = app.clone();
    let closed = app.run_on_main_thread(move || {
        if stage(&handle).opening == opening {
            close(&handle);
        }
    });
    if let Err(error) = closed {
        log::warn!("the menu by the clock stays: {error}");
    }
}

fn put(window: &WebviewWindow, icon: Icon, (width, height): (f64, f64)) -> tauri::Result<()> {
    let middle = (icon.x + icon.width / 2.0, icon.y + icon.height / 2.0);
    let Some(monitor) = window.monitor_from_point(middle.0, middle.1)?.or(window.primary_monitor()?) else { return Ok(()) };
    let (scale, free) = (monitor.scale_factor(), monitor.work_area());
    let (left, top) = (f64::from(free.position.x), f64::from(free.position.y));
    let area = Area { left, top, right: left + f64::from(free.size.width), bottom: top + f64::from(free.size.height) };
    let size = (width * scale, height * scale);
    let (x, y) = place(icon, size, area, GAP * scale);
    let to = PhysicalPosition::new(x.round() as i32, y.round() as i32);
    // Moved first: on a screen of another scale Windows changes the size by itself.
    window.set_position(to)?;
    window.set_size(PhysicalSize::new(size.0.round() as u32, size.1.round() as u32))?;
    // Around what is seen there is an edge that is not.
    let (seen, all) = (window.inner_position()?, window.outer_position()?);
    window.set_position(PhysicalPosition::new(to.x - (seen.x - all.x), to.y - (seen.y - all.y)))
}

/// Whoever answers a press on an icon may come to the front, and Windows lets it. The toolkit does not count on
/// that: it presses Alt, and the taskbar takes that for a call.
fn to_front(window: &WebviewWindow) -> tauri::Result<()> {
    let handle = HWND(window.hwnd()?.0);
    let done = unsafe { SetForegroundWindow(handle).as_bool() && GetForegroundWindow() == handle };
    if done { Ok(()) } else { window.set_focus() }
}

/// Something else has come to the front.
pub fn left(app: &AppHandle) {
    if stage(app).aside {
        return;
    }
    let early = stage(app).shown.is_some_and(|since| since.elapsed() < UNREST);
    if early && let Some(window) = app.get_webview_window(MENU) {
        if let Err(error) = to_front(&window) {
            log::warn!("the menu by the clock is behind something: {error}");
        }
        return;
    }
    hide(app);
}

pub fn hide(app: &AppHandle) {
    {
        let mut stage = stage(app);
        stage.shown = None;
        stage.aside = false;
    }
    let Some(window) = app.get_webview_window(MENU) else { return };
    // The toolkit does not know of a menu shown aside, and would not hide it. Told nothing, it would not show the next one.
    if let Err(error) = window.hide().and_then(|()| handle(&window).map(Handle::hide)) {
        log::warn!("the menu by the clock stays: {error}");
    }
}

/// Escape, or a choice after which there is nothing to see. What the user was busy with is in front again,
/// and the taskbar may go.
pub fn dismiss(app: &AppHandle) {
    let (aside, before) = {
        let stage = stage(app);
        (stage.aside, stage.before)
    };
    hide(app);
    if aside && let Some(before) = before {
        taskbar::give_back(before);
    }
}

/// The page has been drawn, and this is how large it came out.
pub fn drawn(app: &AppHandle, width: f64, height: f64) {
    if !(width >= 1.0 && height >= 1.0) {
        return log::warn!("the menu by the clock has come out {width} by {height}");
    }
    stage(app).answered = true;
    show(app, (width, height));
    // Open already, it grows where it stands.
    if let Some(window) = app.get_webview_window(MENU)
        && window.is_visible().unwrap_or(false)
        && let Err(error) = window.set_size(LogicalSize::new(width, height))
    {
        log::warn!("the menu by the clock keeps its size: {error}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const MENU_SIZE: (f64, f64) = (300.0, 170.0);
    /// A screen of 1920 by 1080 with the taskbar at the bottom.
    const USUAL: Area = Area { left: 0.0, top: 0.0, right: 1920.0, bottom: 1032.0 };
    const fn icon(x: f64, y: f64) -> Icon {
        Icon { x, y, width: 24.0, height: 40.0 }
    }

    #[test]
    fn pressing_again_does_not_put_the_rescue_off() {
        let (mut stage, first) = (Stage::default(), Instant::now());
        assert!(stage.want(icon(1.0, 1.0), first));
        assert!(!stage.want(icon(2.0, 1.0), first + PATIENCE / 2));
        assert!(stage.late(first));
        assert_eq!(stage.wanted.unwrap().0, icon(2.0, 1.0), "the icon may have moved");
    }

    #[test]
    fn a_menu_nobody_waits_for_is_not_late() {
        let (mut stage, first) = (Stage::default(), Instant::now());
        stage.want(icon(1.0, 1.0), first);
        // It has come, or the user has opened the window instead.
        stage.wanted = None;
        assert!(!stage.late(first));
        let second = first + Duration::from_secs(1);
        assert!(stage.want(icon(1.0, 1.0), second));
        assert!(!stage.late(first) && stage.late(second));
    }

    #[test]
    fn one_question_at_a_time() {
        let mut stage = Stage { asking: true, ..Stage::default() };
        assert!(!stage.want(icon(1.0, 1.0), Instant::now()));
        assert!(stage.wanted.is_none());
    }

    #[test]
    fn a_slow_menu_is_not_a_dead_one() {
        let made = Instant::now();
        let mut stage = Stage { made: Some(made), ..Stage::default() };
        assert!(!stage.dead(made + PATIENCE) && !stage.dead(made + Duration::from_secs(20)));
        assert!(stage.dead(made + SLOW * 2));
        stage.answered = true;
        assert!(stage.dead(made + PATIENCE));
    }

    #[test]
    fn a_menu_that_is_not_in_front_knows_when_to_go() {
        let look = Look { front: Front::Bar, pressed: false, escape: false };
        let long = UNREST * 2;
        for front in [Front::Bar, Front::Menu, Front::Nobody] {
            assert_eq!(next(Look { front, ..look }, long), Next::Wait, "{front:?}");
        }
        assert_eq!(next(Look { front: Front::Other, ..look }, long), Next::Close);
        // The program that was in front may take a moment to let the taskbar have it.
        assert_eq!(next(Look { front: Front::Other, ..look }, UNREST / 2), Next::Recall);
        // A press is a press, however soon and whoever is in front.
        for front in [Front::Bar, Front::Other] {
            assert_eq!(next(Look { front, pressed: true, escape: false }, UNREST / 2), Next::Close);
        }
        assert_eq!(next(Look { escape: true, ..look }, UNREST / 2), Next::Dismiss);
    }

    #[test]
    fn a_menu_called_from_the_keyboard_is_told_by_the_pointer() {
        let icon = icon(1500.0, 1036.0);
        assert!(icon.near((1512.0, 1050.0)) && icon.near((1500.0, 1010.0)));
        assert!(!icon.near((1512.0, 700.0)) && !icon.near((900.0, 1050.0)));
    }

    #[test]
    fn only_a_taskbar_that_hides_itself_is_left_in_front_and_only_for_the_mouse() {
        assert!(aside(None, true, || true));
        assert!(!aside(None, true, || false) && !aside(None, false, || true) && !aside(None, false, || false));
        assert!(aside(Some(true), false, || false) && !aside(Some(false), true, || true));
    }

    #[test]
    fn stands_over_the_icon_and_off_the_taskbar() {
        assert_eq!(place(icon(1500.0, 1036.0), MENU_SIZE, USUAL, 8.0), (1362.0, 854.0));
    }

    #[test]
    fn never_leaves_the_screen() {
        assert_eq!(place(icon(1890.0, 1036.0), MENU_SIZE, USUAL, 8.0).0, 1612.0);
        // The second screen, to the left of the first.
        let second = Area { left: -1920.0, top: 0.0, right: 0.0, bottom: 1032.0 };
        assert_eq!(place(icon(-1915.0, 1036.0), MENU_SIZE, second, 8.0).0, -1912.0);
    }

    #[test]
    fn stands_over_an_icon_among_the_hidden_ones() {
        // They have a window of their own above the taskbar.
        assert_eq!(place(icon(1500.0, 900.0), MENU_SIZE, USUAL, 8.0).1, 722.0);
    }

    #[test]
    fn goes_under_a_taskbar_at_the_top_and_beside_one_at_the_side() {
        let top = Area { top: 48.0, bottom: 1080.0, ..USUAL };
        assert_eq!(place(icon(1500.0, 4.0), MENU_SIZE, top, 8.0).1, 56.0);
        let left = Area { left: 62.0, ..USUAL };
        assert_eq!(place(icon(10.0, 900.0), MENU_SIZE, left, 8.0), (70.0, 722.0));
    }

    #[test]
    fn begins_on_the_screen_even_if_it_does_not_fit() {
        let tiny = Area { left: 0.0, top: 0.0, right: 200.0, bottom: 100.0 };
        assert_eq!(place(icon(100.0, 100.0), MENU_SIZE, tiny, 8.0), (8.0, 8.0));
    }
}
