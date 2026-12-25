// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
//! One thread that owns the engine and the settings. Orders from the window are carried out strictly
//! in the order they were given, and slow ones (fading an application out) never freeze the window.

use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender, SyncSender, channel, sync_channel};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError, RwLock};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use feneq_dsp::Program;
use feneq_engine::{AppId, AudioApp, Engine, EngineError, KnownApp, Options, StreamState, Trouble};
use serde::Serialize;

use crate::icons;
use crate::settings::{Preset, Settings, Source, Store, Strip};
use crate::spectrum::{POINTS, Spectrum, WINDOW};
use crate::tabs::{Event, Tab, Tabs, Wanted};
use crate::target::Target;
use crate::update::Newer;

/// Dragging a point changes the settings dozens of times a second; the disk gets the final result.
const SAVE_AFTER: Duration = Duration::from_millis(700);

/// After a failed attempt.
const SAVE_AGAIN: Duration = Duration::from_secs(5);

/// Windows waits five seconds for a program before it offers to kill it.
const RELEASE_PATIENCE: Duration = Duration::from_secs(4);

enum Order {
    /// Without a source its settings are forgotten.
    Source(Target, Option<Source>),
    Presets(Vec<Preset>, Strip),
    /// The user is holding the "original" button for this application, tab or site.
    Original(Option<Target>),
    /// Tabs have come or gone.
    Tabs,
    /// Windows is shutting down: give every volume back now, then answer.
    Release(SyncSender<()>),
    /// The shutdown was cancelled.
    Resume,
}

/// Everything the window redraws many times a second.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Picture {
    pub apps: Vec<Listed>,
    pub tabs: Vec<Tab>,
    /// Browsers whose tabs can be told apart.
    pub browsers: Vec<AppId>,
    /// The tab on which the user has just clicked our icon.
    pub picked: Option<Target>,
    #[serde(serialize_with = "rounded")]
    pub spectrum: [f32; POINTS],
    pub over_db: f64,
    pub notice: Option<String>,
    pub update: Option<Newer>,
}

#[derive(Serialize)]
pub struct Listed {
    #[serde(flatten)]
    app: AudioApp,
    /// Why it cannot be processed, though the user wants it to be.
    trouble: Option<String>,
}

fn explain(why: Trouble) -> String {
    let why = match why {
        Trouble::Unrecordable => "это приложение не отдаёт звук".into(),
        Trouble::Device => "устройство вывода не отвечает, пробую снова".into(),
        Trouble::TwoOutputs => "оно играет сразу на двух устройствах, их звук не разделить".into(),
        Trouble::Mixed(other) => format!("вместе с ним играет {other}, их звук не разделить"),
        Trouble::Other(error) => format!("ошибка Windows, пробую снова ({error})"),
    };
    format!("Пока без обработки: {why}")
}

/// Tenths of a decibel are plenty for a picture and make the message three times shorter.
fn rounded<S: serde::Serializer>(values: &[f32; POINTS], s: S) -> Result<S::Ok, S::Error> {
    s.collect_seq(values.iter().map(|v| (v * 10.0).round() as i32))
}

#[derive(Clone, Serialize)]
pub struct Start {
    pub settings: Settings,
    /// Nothing can be processed at all.
    pub failure: Option<String>,
}

struct Shared {
    /// Written only when the program ends; carrying out an order must not hold up the picture.
    engine: RwLock<Option<Engine>>,
    start: Mutex<Start>,
    notice: Mutex<Option<String>>,
    picked: Mutex<Option<Target>>,
}

pub struct Control {
    shared: Arc<Shared>,
    tabs: Arc<Tabs>,
    /// Emptied when the program ends: the thread stops once nobody can order anything.
    orders: Arc<Mutex<Option<Sender<Order>>>>,
    thread: Mutex<Option<JoinHandle<()>>>,
    drawing: Mutex<Drawing>,
}

#[derive(Default)]
struct Drawing {
    spectrum: Spectrum,
    position: usize,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    // Values behind these locks stay valid between statements.
    mutex.lock().unwrap_or_else(|e| e.into_inner())
}

impl Control {
    /// `open` brings the window up, `quit` ends the program.
    pub fn start(dir: PathBuf, guard: Command, open: impl Fn() + Send + Sync + 'static, quit: impl Fn() + Send + Sync + 'static) -> std::io::Result<Self> {
        let link = dir.clone();
        let mut store = Store::new(&dir);
        let (settings, notice) = store.load();
        let (engine, failure) = match Engine::start(Options { data_dir: dir, guard }) {
            Ok(engine) => (Some(engine), None),
            Err(error) => {
                log::error!("the engine did not start: {error}");
                let why = match error {
                    EngineError::AlreadyRunning => "FenEQ уже запущен".into(),
                    other => format!("Ошибка: {other}"),
                };
                (None, Some(why))
            }
        };
        let shared = Arc::new(Shared {
            engine: RwLock::new(engine),
            start: Mutex::new(Start { settings: settings.clone(), failure }),
            notice: Mutex::new(notice),
            picked: Mutex::default(),
        });
        let (orders, queue) = channel();
        let orders = Arc::new(Mutex::new(Some(orders)));
        let tabs = {
            let (shared, orders) = (shared.clone(), orders.clone());
            Arc::new(Tabs::start(&link, move |event| match event {
                Event::Changed => {
                    if let Some(orders) = lock(&orders).as_ref() {
                        // Refused only while the program is closing.
                        let _ = orders.send(Order::Tabs);
                    }
                }
                Event::Picked(target) => {
                    *lock(&shared.picked) = Some(target);
                    open();
                }
                Event::Quit => quit(),
            }))
        };
        let mut worker = Worker { shared: shared.clone(), tabs: tabs.clone(), store, settings, original: None, released: false, save_at: None };
        let thread = std::thread::Builder::new().name("feneq-control".into()).spawn(move || worker.run(&queue))?;
        Ok(Self { shared, tabs, orders, thread: Mutex::new(Some(thread)), drawing: Mutex::default() })
    }

    pub fn state(&self) -> Start {
        lock(&self.shared.start).clone()
    }

    /// Settings that make no sense are refused here, before anything is changed.
    pub fn set_source(&self, target: Target, source: Option<Source>) -> Result<(), String> {
        if let Some(source) = &source {
            Program::try_from(&source.sound).map_err(|e| e.to_string())?;
        }
        self.send(Order::Source(target, source))
    }

    pub fn set_presets(&self, presets: Vec<Preset>, strip: Strip) -> Result<(), String> {
        for preset in &presets {
            Program::try_from(&preset.sound).map_err(|e| format!("{}: {e}", preset.name))?;
        }
        self.send(Order::Presets(presets, strip))
    }

    pub fn play_original(&self, target: Option<Target>) -> Result<(), String> {
        self.send(Order::Original(target))
    }

    fn send(&self, order: Order) -> Result<(), String> {
        let sent = lock(&self.orders).as_ref().is_some_and(|orders| orders.send(order).is_ok());
        if sent { Ok(()) } else { Err("программа закрывается".into()) }
    }

    /// The picture for a window that shows `target`. For a hidden window, `None` stops everything that
    /// is recorded only to be drawn.
    pub fn picture(&self, target: Option<&Target>) -> Picture {
        let mut picture = Picture {
            apps: vec![],
            tabs: self.tabs.list(),
            browsers: self.tabs.browsers(),
            picked: None,
            spectrum: [-120.0; POINTS],
            over_db: 0.0,
            notice: lock(&self.shared.notice).clone(),
            // Known to somebody else, like `picked`.
            update: None,
        };
        let app = if let Some(Target::App(app)) = target { Some(app) } else { None };
        let mut sound = [0.0; WINDOW];
        let mut heard = None;
        if let Some(engine) = self.shared.engine.read().unwrap_or_else(PoisonError::into_inner).as_ref() {
            engine.preview(app);
            let trouble = |app: &AppId| match engine.state(app) {
                Some(StreamState::Failed(why)) => Some(explain(why)),
                _ => None,
            };
            picture.apps = engine.apps().into_iter().map(|app| Listed { trouble: trouble(&app.id), app }).collect();
            if let Some(app) = app {
                heard = engine.sound(app, &mut sound);
                picture.over_db = engine.status(app).map_or(0.0, |status| status.over_db);
            }
        }
        let mut drawing = lock(&self.drawing);
        if let Some(heard) = heard {
            // A silent application sends nothing; its last sound must not stay on the screen.
            if heard.position != drawing.position {
                picture.spectrum = drawing.spectrum.read(&sound, heard.sample_rate);
            }
            drawing.position = heard.position;
        }
        self.tabs.watch(target.filter(|t| matches!(t, Target::Tab(_))));
        if let Some(Target::Tab(_)) = target {
            picture.over_db = self.tabs.over_db();
            if let Some(rate) = self.tabs.sound(&mut sound) {
                picture.spectrum = drawing.spectrum.read(&sound, rate);
            }
        }
        picture
    }

    /// A picture for the list: nothing if there is none yet, an error if it cannot be drawn. May take seconds.
    pub fn icon(&self, target: &Target) -> Result<Option<String>, String> {
        match target {
            Target::Tab(_) => Ok(None),
            Target::Site(host) => Ok(self.tabs.icon(host)),
            Target::App(app) => {
                let file = self.shared.engine.read().unwrap_or_else(PoisonError::into_inner).as_ref().and_then(|engine| engine.file(app));
                file.map(|file| icons::of_program(file).inspect_err(|error| log::warn!("no icon for {app}: {error}"))).transpose()
            }
        }
    }

    /// Programs on the screen, to choose one that has not made a sound yet.
    pub fn programs(&self) -> Result<Vec<KnownApp>, String> {
        self.meet(feneq_engine::on_screen().map_err(|e| e.to_string())?)
    }

    /// One of them, by its file.
    pub fn program(&self, file: &Path) -> Result<Option<KnownApp>, String> {
        let name = || file.file_name().unwrap_or_default().to_string_lossy().into_owned();
        let found = feneq_engine::from_file(file).ok_or_else(|| format!("«{}» не похоже на программу со звуком", name()))?;
        Ok(self.meet(vec![found])?.pop())
    }

    /// Their files are read before this: whoever holds the engine holds up the end of the program.
    fn meet(&self, found: Vec<(KnownApp, PathBuf)>) -> Result<Vec<KnownApp>, String> {
        let engine = self.shared.engine.read().unwrap_or_else(PoisonError::into_inner);
        let engine = engine.as_ref().ok_or("обработка звука не запущена")?;
        Ok(found.into_iter().map(|(program, file)| (engine.meet(program.id.clone(), file), program).1).collect())
    }

    /// Given out once, to a window that is really looking.
    pub fn take_picked(&self) -> Option<Target> {
        lock(&self.shared.picked).take()
    }

    /// One line for the tray icon, which is all the user sees while the window is closed.
    pub fn summary(&self) -> String {
        if lock(&self.shared.start).failure.is_some() {
            return "FenEQ: обработка звука не запустилась".into();
        }
        let engine = self.shared.engine.read().unwrap_or_else(PoisonError::into_inner);
        let Some(engine) = engine.as_ref() else { return "FenEQ".into() };
        let start = lock(&self.shared.start);
        let failed = |target: &Target| matches!(target, Target::App(app) if matches!(engine.state(app), Some(StreamState::Failed(_))));
        let app = start.settings.sources.iter().find(|(target, _)| failed(target)).map(|(_, source)| source.title.clone());
        match app.or_else(|| self.tabs.list().into_iter().find(|tab| tab.trouble.is_some()).map(|tab| tab.title)) {
            Some(title) => format!("FenEQ: не получается обработать «{title}»"),
            None => "FenEQ".into(),
        }
    }

    /// Good news for the window. Trouble that is there already is more important.
    pub fn say(&self, text: String) {
        lock(&self.shared.notice).get_or_insert(text);
    }

    pub fn dismiss_notice(&self) {
        *lock(&self.shared.notice) = None;
    }

    /// Returns when every application has its volume back.
    pub fn release_all(&self) {
        let (done, answer) = sync_channel(1);
        if let Err(error) = self.send(Order::Release(done)) {
            log::warn!("nothing to release: {error}");
        } else if answer.recv_timeout(RELEASE_PATIENCE).is_err() {
            log::error!("some volumes may not be back before the program ends");
        }
    }

    pub fn resume(&self) {
        if let Err(error) = self.send(Order::Resume) {
            log::warn!("cannot resume: {error}");
        }
    }

    /// Saves the settings and gives every volume back. Returns when done.
    pub fn stop(&self) {
        *lock(&self.orders) = None;
        if let Some(thread) = lock(&self.thread).take()
            && thread.join().is_err()
        {
            log::error!("the control thread crashed; the volume guard will clean up");
        }
    }
}

struct Worker {
    shared: Arc<Shared>,
    tabs: Arc<Tabs>,
    store: Store,
    settings: Settings,
    original: Option<Target>,
    released: bool,
    save_at: Option<Instant>,
}

impl Worker {
    fn run(&mut self, orders: &Receiver<Order>) {
        self.apply_all();
        loop {
            let wait = self.save_at.map_or(Duration::from_secs(3600), |at| at.saturating_duration_since(Instant::now()));
            match orders.recv_timeout(wait) {
                Ok(order) => self.carry_out(order),
                Err(RecvTimeoutError::Timeout) => self.save(),
                Err(RecvTimeoutError::Disconnected) => {
                    self.save();
                    // Gives every volume back.
                    let engine = self.shared.engine.write().unwrap_or_else(PoisonError::into_inner).take();
                    drop(engine);
                    return;
                }
            }
        }
    }

    fn carry_out(&mut self, order: Order) {
        match order {
            Order::Source(target, source) => {
                if let Some(source) = source {
                    self.settings.sources.insert(target.clone(), source);
                } else {
                    self.settings.sources.remove(&target);
                }
                self.changed();
                self.apply(&target);
            }
            Order::Presets(presets, strip) => {
                self.settings.presets = presets;
                self.settings.strip = Some(strip);
                self.changed();
            }
            Order::Original(target) => {
                let before = std::mem::replace(&mut self.original, target.clone());
                for target in [before, target].into_iter().flatten() {
                    self.apply(&target);
                }
            }
            Order::Tabs => self.apply_tabs(),
            Order::Release(done) => {
                self.released = true;
                self.save();
                self.apply_all();
                // Nobody waits any more if this took too long.
                let _ = done.try_send(());
            }
            Order::Resume => {
                self.released = false;
                self.apply_all();
            }
        }
    }

    fn apply_all(&self) {
        for target in self.settings.sources.keys() {
            self.apply(target);
        }
    }

    fn apply(&self, target: &Target) {
        // A browser processed as a whole changes what its tabs should do, too.
        self.apply_tabs();
        let Target::App(app) = target else { return };
        let source = self.settings.sources.get(target).filter(|source| source.on && !self.released);
        let engine = self.shared.engine.read().unwrap_or_else(PoisonError::into_inner);
        let Some(engine) = engine.as_ref() else { return };
        let Some(source) = source else { return engine.disable(app) };
        let program = match Program::try_from(&source.sound) {
            Ok(program) => program.with_bypass(self.original.as_ref() == Some(target)),
            Err(error) => return self.notify(format!("Звук для «{}» испорчен: {error}", source.title)),
        };
        if let Err(error) = engine.enable(app, program) {
            self.notify(format!("Не удалось включить обработку «{}»: {error}", source.title));
        }
    }

    fn apply_tabs(&self) {
        let on = self.settings.sources.iter().filter(|(_, source)| source.on);
        self.tabs.prepare(on.filter_map(|(target, _)| if let Target::Site(site) = target { Some(site.clone()) } else { None }).collect());
        self.tabs.apply(|tab| wanted(&self.settings, self.original.as_ref(), tab));
    }

    fn changed(&mut self) {
        lock(&self.shared.start).settings = self.settings.clone();
        self.save_at.get_or_insert_with(|| Instant::now() + SAVE_AFTER);
    }

    fn save(&mut self) {
        if self.save_at.take().is_some()
            && let Err(error) = self.store.save(&self.settings)
        {
            self.save_at = Some(Instant::now() + SAVE_AGAIN);
            self.notify(format!("Не удалось сохранить настройки: {error}"));
        }
    }

    fn notify(&self, text: String) {
        log::error!("{text}");
        *lock(&self.shared.notice) = Some(text);
    }
}

/// Settings of the tab itself come before those of its site.
fn wanted(settings: &Settings, original: Option<&Target>, tab: &Tab) -> Wanted {
    let on = |target: &Target| settings.sources.get(target).is_some_and(|source| source.on);
    // Processed together with the whole browser; doing it twice would spoil the sound.
    if on(&Target::App(tab.browser.clone())) {
        return None;
    }
    let target = if settings.sources.contains_key(&tab.id) { &tab.id } else { &tab.site };
    let source = settings.sources.get(target).filter(|source| source.on)?;
    Some((source.sound.clone(), original == Some(target)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use feneq_dsp::Sound;

    #[test]
    fn a_tab_gets_its_own_sound_then_that_of_its_site_and_nothing_twice() {
        let (site, own, browser) = (Target::Site("youtube.com".into()), Target::Tab("a:1".into()), Target::App("chrome.exe".into()));
        let tab = Tab { id: own.clone(), site: site.clone(), browser: "chrome.exe".into(), title: String::new(), playing: true, level: 0.0, trouble: None, icon: 0 };
        let sound = |volume_db| Sound { volume_db, ..Default::default() };
        let source = |on, volume| Source { on, title: String::new(), preset: String::new(), changed: false, hidden: false, sound: sound(volume) };
        let mut settings = Settings::default();
        assert_eq!(wanted(&settings, None, &tab), None);

        settings.sources.insert(site.clone(), source(true, 1.0));
        assert_eq!(wanted(&settings, None, &tab), Some((sound(1.0), false)));
        assert_eq!(wanted(&settings, Some(&site), &tab), Some((sound(1.0), true)));
        settings.sources.insert(own.clone(), source(true, 2.0));
        assert_eq!(wanted(&settings, Some(&site), &tab), Some((sound(2.0), false)));
        // Switched off for this tab only.
        settings.sources.insert(own, source(false, 2.0));
        assert_eq!(wanted(&settings, None, &tab), None);

        settings.sources.insert(Target::Tab("a:1".into()), source(true, 2.0));
        settings.sources.insert(browser.clone(), source(true, 3.0));
        assert_eq!(wanted(&settings, None, &tab), None);
        settings.sources.insert(browser, source(false, 3.0));
        assert_eq!(wanted(&settings, None, &tab), Some((sound(2.0), false)));
    }
}
