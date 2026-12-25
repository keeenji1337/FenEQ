// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod browsers;
mod control;
mod frame;
mod host;
mod icons;
mod link;
mod pick;
mod settings;
mod shutdown;
mod spectrum;
mod stop;
mod tabs;
mod target;
mod taskbar;
mod tray;
mod update;

use std::path::PathBuf;
use std::process::Command;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Mutex, PoisonError};
use std::time::{Duration, Instant};

use tauri::ipc::Channel;
use tauri::path::BaseDirectory;
use tauri::webview::PageLoadEvent;
use tauri::{AppHandle, Manager, RunEvent, State, WebviewWindow, WebviewWindowBuilder, WindowEvent};
use windows::Win32::UI::Shell::ShellExecuteW;
use windows::Win32::UI::WindowsAndMessaging::{IDYES, MB_ICONERROR, MB_ICONWARNING, MB_OK, MB_SETFOREGROUND, MB_TOPMOST, MB_YESNO, MessageBoxW, SW_SHOWNORMAL};
use windows::core::{HSTRING, w};
use tauri_plugin_autostart::{MacosLauncher, ManagerExt};
use tauri_plugin_log::{RotationStrategy, Target as LogTarget, TargetKind};

use control::{Control, Picture, Start};
use feneq_engine::KnownApp;
use settings::{Preset, Source, Strip};
use shutdown::Shutdown;
use target::Target;
use update::Updates;

const FRAME: Duration = Duration::from_millis(33);
const GUARD: &str = "--guard";
/// Passed by the installer. `FORGET` comes with it when the program is being removed.
const STOP: &str = "--stop";
const FORGET: &str = "--forget";
/// Passed when Windows starts the program by itself.
const HIDDEN: &str = "--hidden";
/// Where builds for tests keep their settings.
const TRIAL: &str = "app.feneq.check";
/// The big window.
const MAIN: &str = "main";

/// What the window shows right now.
#[derive(Default)]
struct Shown(Mutex<Option<Target>>);

/// Where the settings live.
struct Dir(PathBuf);

/// Counts window pages, so that a reloaded page replaces the old stream of pictures.
#[derive(Default)]
struct Page(AtomicU32);

#[tauri::command]
fn start(control: State<Control>) -> Start {
    control.state()
}

#[tauri::command]
fn set_source(control: State<Control>, target: Target, source: Option<Source>) -> Result<(), String> {
    control.set_source(target, source)
}

#[tauri::command]
fn set_presets(control: State<Control>, presets: Vec<Preset>, strip: Strip) -> Result<(), String> {
    control.set_presets(presets, strip)
}

#[tauri::command]
fn play_original(control: State<Control>, target: Option<Target>) -> Result<(), String> {
    control.play_original(target)
}

#[tauri::command]
fn show(shown: State<Shown>, target: Option<Target>) {
    *shown.0.lock().unwrap_or_else(PoisonError::into_inner) = target;
}

/// Windows may need seconds to draw it. Neither the window nor the tabs of a browser may wait that long.
#[tauri::command]
async fn icon(app: AppHandle, target: Target) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || app.state::<Control>().icon(&target)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
fn connect_browser(dir: State<Dir>) -> Result<(), String> {
    browsers::connect(&dir.0)
}

/// Shows the folder with the extension, ready to be dragged into the browser.
#[tauri::command]
fn show_extension(app: AppHandle) -> Result<(), String> {
    let folder = app.path().resolve("extension", BaseDirectory::Resource).map_err(|e| e.to_string())?;
    if !folder.join("manifest.json").exists() {
        return Err(format!("нет папки {}", folder.display()));
    }
    Command::new("explorer.exe").arg("/select,").arg(folder).spawn().map(drop).map_err(|e| e.to_string())
}

/// What the user may add to the list. Reading the names of dozens of programs takes a moment.
#[tauri::command]
async fn programs(app: AppHandle) -> Result<Vec<KnownApp>, String> {
    tauri::async_runtime::spawn_blocking(move || app.state::<Control>().programs()).await.map_err(|e| e.to_string())?
}

/// The same for a program that is not running.
#[tauri::command]
async fn pick_program(window: WebviewWindow) -> Result<Option<KnownApp>, String> {
    let handle = window.hwnd().map_err(|e| e.to_string())?.0 as isize;
    let pick = move || pick::program(handle)?.map_or(Ok(None), |file| window.state::<Control>().program(&file));
    tauri::async_runtime::spawn_blocking(pick).await.map_err(|e| e.to_string())?
}

#[tauri::command]
fn dismiss_notice(control: State<Control>) {
    control.dismiss_notice();
}

/// What the program says about itself in its settings.
#[derive(serde::Serialize)]
struct About {
    version: String,
    author: &'static str,
    /// Starts with Windows. `None` if Windows does not say.
    autostart: Option<bool>,
}

#[tauri::command]
fn about(app: AppHandle) -> About {
    let autostart = app.autolaunch().is_enabled().inspect_err(|error| log::warn!("cannot tell whether autostart is on: {error}")).ok();
    About { version: app.package_info().version.to_string(), author: env!("CARGO_PKG_AUTHORS"), autostart }
}

#[tauri::command]
fn set_autostart(app: AppHandle, on: bool) -> Result<(), String> {
    let launch = app.autolaunch();
    let done = if on { launch.enable() } else { launch.disable() };
    done.map_err(|error| {
        log::error!("autostart was not changed: {error}");
        error.to_string()
    })
}

/// The folder with the settings and the log.
#[tauri::command]
fn show_data(dir: State<Dir>) -> Result<(), String> {
    Command::new("explorer.exe").arg(&dir.0).spawn().map(drop).map_err(|e| e.to_string())
}

/// The page of the project, in whatever browser the user has.
#[tauri::command]
fn show_project() -> Result<(), String> {
    let page = env!("CARGO_PKG_REPOSITORY");
    open_with_windows(page).map_err(|error| {
        log::warn!("the page of the project did not open: {error}");
        format!("{error} Адрес страницы: {page}")
    })
}

/// Explorer would say that all is well before it knows.
fn open_with_windows(what: &str) -> Result<(), windows::core::Error> {
    let result = unsafe { ShellExecuteW(None, w!("open"), &HSTRING::from(what), None, None, SW_SHOWNORMAL) };
    // Anything up to 32 is an error, says Windows.
    if result.0 as usize > 32 { Ok(()) } else { Err(windows::core::Error::from_thread()) }
}

/// Asked by the user, so the answer is told either way.
#[tauri::command]
async fn check_update(app: AppHandle) -> Result<bool, String> {
    update::look(&app).await
}

/// Ends the program if all goes well.
#[tauri::command]
async fn install_update(app: AppHandle) -> Result<(), String> {
    update::install(&app).await
}

#[tauri::command]
fn quit(app: AppHandle) {
    tray::dismiss(&app);
    app.exit(0);
}

#[tauri::command]
fn open_main(app: AppHandle) {
    tray::hide(&app);
    open_window(&app);
}

#[tauri::command]
fn size_tray(app: AppHandle, width: f64, height: f64) {
    tray::drawn(&app, width, height);
}

#[tauri::command]
fn close_tray(app: AppHandle) {
    tray::dismiss(&app);
}

/// Sends pictures until the page is gone.
#[tauri::command]
fn watch(handle: AppHandle, page: State<Page>, pictures: Channel<Picture>) -> Result<(), String> {
    let number = page.0.fetch_add(1, Ordering::Relaxed) + 1;
    let draw = move || {
        let mut visible = true;
        for tick in 0u32.. {
            std::thread::sleep(FRAME);
            if handle.state::<Page>().0.load(Ordering::Relaxed) != number {
                return;
            }
            if tick.is_multiple_of(8) {
                visible = handle
                    .get_webview_window(MAIN)
                    .is_some_and(|w| w.is_visible().unwrap_or(true) && !w.is_minimized().unwrap_or(false));
                if !visible {
                    // Stops recording an application only for the sake of its picture.
                    let _ = handle.state::<Control>().picture(None);
                }
            }
            if visible {
                let target = handle.state::<Shown>().0.lock().unwrap_or_else(PoisonError::into_inner).clone();
                let control = handle.state::<Control>();
                let picture = Picture { picked: control.take_picked(), update: handle.state::<Updates>().newer(), ..control.picture(target.as_ref()) };
                if pictures.send(picture).is_err() {
                    return;
                }
            }
        }
    };
    std::thread::Builder::new().name("feneq-picture".into()).spawn(draw).map_err(|e| e.to_string())?;
    Ok(())
}

/// The toolkit ignores WebView2's own variable; tests need a way to look inside a window.
fn for_tests<'a, M: Manager<tauri::Wry>>(window: WebviewWindowBuilder<'a, tauri::Wry, M>) -> WebviewWindowBuilder<'a, tauri::Wry, M> {
    match std::env::var("FENEQ_BROWSER_ARGS") {
        Ok(args) if cfg!(debug_assertions) => window.additional_browser_args(&args),
        _ => window,
    }
}

/// For a few seconds after a crash the old window's files are still in use, so one refusal is not final.
fn create_window(app: &tauri::App) -> tauri::Result<()> {
    let config = &app.config().app.windows[0];
    let begin = Instant::now();
    let mut attempts = 0;
    loop {
        match for_tests(WebviewWindowBuilder::from_config(app, config)?).build() {
            Ok(window) => {
                if let Err(error) = frame::bare(&window) {
                    log::info!("the window keeps the outline of Windows: {error}");
                }
                log::info!("the window opened in {:.1} s", begin.elapsed().as_secs_f32());
                return Ok(());
            }
            Err(error) if attempts < 20 => {
                attempts += 1;
                log::warn!("the window did not open, attempt {attempts}: {error}");
                std::thread::sleep(Duration::from_millis(500));
            }
            Err(error) => return Err(error),
        }
    }
}

fn open_window(app: &AppHandle) {
    let Some(window) = app.get_webview_window(MAIN) else { return };
    for result in [window.unminimize(), window.show(), window.set_focus()] {
        if let Err(error) = result {
            log::warn!("cannot bring the window up: {error}");
        }
    }
}

/// The window may stay closed for weeks, so trouble has to show on the icon as well.
fn keep_tooltip(app: AppHandle) -> std::io::Result<()> {
    let update = move || {
        let mut shown = String::new();
        loop {
            std::thread::sleep(Duration::from_secs(2));
            let text = app.state::<Control>().summary();
            if text != shown {
                tray::tooltip(&app, &text);
                shown = text;
            }
        }
    };
    std::thread::Builder::new().name("feneq-tray".into()).spawn(update).map(drop)
}

/// The settings lie next to the lock that keeps two engines apart, and the browser's go-between has to
/// find the same folder, so the place does not depend on where the program lies. Tests point it elsewhere,
/// and if one forgets to, a build for tests still leaves the user's settings alone.
fn data_dir() -> Result<PathBuf, String> {
    match std::env::var_os("FENEQ_DATA") {
        Some(dir) => Ok(dir.into()),
        None => Ok(dirs::data_local_dir().ok_or("Windows не сказала, где хранить настройки")?.join(if cfg!(debug_assertions) { TRIAL } else { feneq_engine::FOLDER })),
    }
}

fn set_up(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let dir = data_dir()?;
    browsers::refresh(&dir);
    app.manage(Dir(dir.clone()));
    let mut guard = Command::new(std::env::current_exe()?);
    guard.arg(GUARD);
    let (opening, quitting) = (app.handle().clone(), app.handle().clone());
    app.manage(Control::start(dir, guard, move || open_window(&opening), move || quitting.exit(0))?);
    let handle = app.handle().clone();
    shutdown::listen(move |what| match what {
        Shutdown::Starting => handle.state::<Control>().release_all(),
        Shutdown::Cancelled => handle.state::<Control>().resume(),
    })?;
    // Sound first: a window can take seconds to open on a busy computer.
    tray::build(app)?;
    keep_tooltip(app.handle().clone())?;
    create_window(app)?;
    Ok(())
}

/// For failures before there is a window to show them in.
fn tell(text: &str) {
    let text = windows::core::HSTRING::from(text);
    unsafe { MessageBoxW(None, &text, w!("FenEQ"), MB_OK | MB_ICONERROR) };
}

/// The same with a question. Waits for the answer.
fn confirm(text: &str, title: &str) -> bool {
    let (text, title) = (windows::core::HSTRING::from(text), windows::core::HSTRING::from(title));
    unsafe { MessageBoxW(None, &text, &title, MB_YESNO | MB_ICONWARNING | MB_SETFOREGROUND | MB_TOPMOST) == IDYES }
}

/// The helpers have no window and no console, so each writes its troubles to a small file of its own.
struct SmallLog(Mutex<std::fs::File>);

impl SmallLog {
    fn install(dir: &std::path::Path, name: &str) {
        let Ok(file) = std::fs::File::create(dir.join(name)) else { return };
        if log::set_boxed_logger(Box::new(Self(Mutex::new(file)))).is_ok() {
            log::set_max_level(log::LevelFilter::Info);
        }
    }
}

impl log::Log for SmallLog {
    fn enabled(&self, _: &log::Metadata) -> bool {
        true
    }
    fn log(&self, record: &log::Record) {
        use std::io::Write;
        let time = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |t| t.as_secs());
        // A log that cannot be written has nowhere to complain.
        let _ = writeln!(self.0.lock().unwrap_or_else(PoisonError::into_inner), "{time} {}: {}", record.level(), record.args());
    }
    fn flush(&self) {}
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if let [flag, dir] = &args[..]
        && flag == GUARD
    {
        SmallLog::install(dir.as_ref(), "guard.log");
        let result = feneq_engine::guard(dir.as_ref());
        if let Err(error) = &result {
            log::error!("the guard gives up: {error}");
        }
        std::process::exit(result.is_err().into());
    }
    if args.first().is_some_and(|a| a == link::EXTENSION) {
        let result = data_dir().map_err(std::io::Error::other).and_then(|dir| host::run(&dir));
        if let Err(error) = &result {
            // The browser keeps this in its own log.
            eprintln!("FenEQ: {error}");
        }
        std::process::exit(result.is_err().into());
    }
    if args.first().is_some_and(|a| a == STOP) {
        let done = data_dir().is_ok_and(|dir| {
            SmallLog::install(&dir, "stop.log");
            if args.iter().any(|a| a == FORGET) {
                browsers::forget(&dir);
            }
            stop::run(&dir)
        });
        std::process::exit((!done).into());
    }
    let context = tauri::generate_context!();
    let updated = update::outcome(&args, &context.package_info().version.to_string());
    // Whoever has just pressed "update" waits for the window, however this program was started before.
    let hidden = args.iter().any(|a| a == HIDDEN) && updated.is_none();

    // Next to the settings, so that tests keep out of the user's log as well.
    let file = match data_dir() {
        Ok(dir) => TargetKind::Folder { path: dir.join("logs"), file_name: None },
        Err(_) => TargetKind::LogDir { file_name: None },
    };
    let logs = tauri_plugin_log::Builder::new()
        .targets([LogTarget::new(file), LogTarget::new(TargetKind::Stdout)])
        .level(log::LevelFilter::Info)
        .max_file_size(1_000_000)
        .rotation_strategy(RotationStrategy::KeepOne)
        .build();
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| open_window(app)))
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(logs)
        .plugin(tauri_plugin_autostart::init(MacosLauncher::LaunchAgent, Some(vec![HIDDEN])))
        .manage(Shown::default())
        .manage(Page::default())
        .manage(Updates::default())
        .invoke_handler(tauri::generate_handler![start, set_source, set_presets, play_original, show, icon, connect_browser, show_extension, dismiss_notice, programs, pick_program, about, set_autostart, show_data, show_project, check_update, install_update, quit, open_main, size_tray, close_tray, watch])
        .setup(move |app| {
            if let Err(error) = set_up(app) {
                // The toolkit would crash without a word.
                log::error!("the program did not start: {error}");
                if let Some(control) = app.try_state::<Control>() {
                    control.stop();
                }
                tell(&format!("FenEQ не запустился, звук приложений остаётся обычным.\n\n{error}"));
                std::process::exit(1);
            }
            if let Some(text) = &updated {
                log::info!("{text}");
                app.state::<Control>().say(text.clone());
            }
            update::keep_looking(app.handle().clone());
            Ok(())
        })
        .on_page_load(move |webview, page| {
            if webview.label() != MAIN {
                return;
            }
            if page.event() == PageLoadEvent::Finished {
                log::info!("the page is ready");
            }
            if !hidden && page.event() == PageLoadEvent::Finished {
                open_window(webview.app_handle());
            }
        })
        .on_window_event(|window, event| {
            match event {
                WindowEvent::CloseRequested { api, .. } if window.label() == tray::MENU => {
                    api.prevent_close();
                    tray::hide(window.app_handle());
                }
                WindowEvent::CloseRequested { api, .. } => {
                    // Keeps processing sound; the tray icon brings the window back.
                    api.prevent_close();
                    if let Err(error) = window.hide() {
                        log::warn!("cannot hide the window: {error}");
                    }
                }
                // A menu goes away as soon as anything else is pressed.
                WindowEvent::Focused(false) if window.label() == tray::MENU => tray::left(window.app_handle()),
                _ => {}
            }
        })
        .build(context);
    match app {
        Ok(app) => app.run(|app, event| {
            if let RunEvent::Exit = event {
                app.state::<Control>().stop();
            }
        }),
        Err(error) => {
            log::error!("the program did not start: {error}");
            tell(&format!("FenEQ не запустился.\n\n{error}"));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Once a copy started by a check showed the presets of whoever ran it.
    #[test]
    fn a_build_for_tests_leaves_the_real_settings_alone() {
        assert_eq!(std::env::var_os("FENEQ_DATA"), None);
        assert_eq!(data_dir().unwrap(), dirs::data_local_dir().unwrap().join("app.feneq.check"));
        assert_eq!(feneq_engine::FOLDER, "app.feneq.desktop");
    }

    /// Both come from the manifests, and an empty one would not stop the build.
    #[test]
    fn says_whose_program_it_is() {
        assert_eq!(env!("CARGO_PKG_AUTHORS"), "kenji1337");
        assert_eq!(env!("CARGO_PKG_REPOSITORY"), "https://github.com/keeenji1337/FenEQ");
    }

    /// Without this the window would stay silent when a page does not open.
    #[test]
    fn what_does_not_open_is_an_error() {
        let error = open_with_windows(r"C:\feneq\there is no such file.feneq").unwrap_err();
        assert_eq!(error.code(), windows::Win32::Foundation::ERROR_FILE_NOT_FOUND.to_hresult());
    }
}
