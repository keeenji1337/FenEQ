// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
//! Tabs of the browsers that have our extension. The extension reports them and processes their sound
//! itself; what each of them should sound like is decided here, in the program.

use std::collections::{BTreeSet, HashMap};
use std::path::Path;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use base64::Engine as _;
use feneq_dsp::Sound;
use feneq_engine::AppId;
use serde::{Deserialize, Serialize};
use tokio::net::windows::named_pipe::{NamedPipeServer, ServerOptions};
use tokio::sync::mpsc::{UnboundedSender, unbounded_channel};

use crate::icons;
use crate::link;
use crate::spectrum::WINDOW;
use crate::target::Target;

/// Pictures of the sound arrive thirty times a second. After this long without one there is no sound.
const STALE: Duration = Duration::from_millis(200);
const TRY_AGAIN: Duration = Duration::from_secs(2);
/// Sites with sound heard since the start. Nobody has so many, and memory has an end.
const MANY_ICONS: usize = 500;

pub enum Event {
    /// Tabs have come, gone, or moved to another site.
    Changed,
    /// The user has clicked our icon in the browser.
    Picked(Target),
    /// The program is about to be replaced or removed.
    Quit,
}

/// Found out by the extension, see `trouble` in `background.js`.
#[derive(Clone, Copy, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Trouble {
    /// The browser gives out the sound of such a tab only after a click on our icon.
    Click,
    /// Another extension has taken the tab.
    Busy,
    /// The page gave a player that goes through us a sound from another site.
    Silenced,
    Crashed,
    /// The extension does not understand our settings.
    Refused,
    #[serde(other)]
    Failed,
}

fn explain(why: Trouble) -> &'static str {
    match why {
        Trouble::Click => "Пока без обработки. Открой эту вкладку и нажми значок FenEQ справа от адреса",
        Trouble::Busy => "Пока без обработки: звук забрало другое расширение. Выключи его на этой вкладке и нажми значок FenEQ",
        Trouble::Silenced => "Браузер заглушил эту страницу. Перезагрузи её, и звук вернётся",
        Trouble::Crashed => "Пока без обработки: на этой странице что-то сломалось. Перезагрузи её",
        Trouble::Refused => "Расширение FenEQ в браузере старое. Нажми «Обновить» на странице расширений",
        Trouble::Failed => "Пока без обработки: браузер не отдал звук. Перезагрузи страницу и нажми значок FenEQ",
    }
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Tab {
    pub id: Target,
    pub site: Target,
    pub browser: AppId,
    pub title: String,
    pub playing: bool,
    pub level: f32,
    pub trouble: Option<&'static str>,
    /// Grows with every new picture of the site, 0 while there is none.
    pub icon: u32,
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
enum Said {
    Hello { session: String },
    Tabs { tabs: Vec<Reported> },
    Sound { tab: i64, rate: u32, data: String },
    /// The picture the browser shows next to the title.
    Icon { host: String, data: String },
    Pick { tab: i64 },
    /// From the installer, see `stop.rs`.
    Quit,
    /// From a newer extension.
    #[serde(other)]
    Unknown,
}

#[derive(Deserialize)]
struct Reported {
    id: i64,
    #[serde(default)]
    title: String,
    host: String,
    audible: bool,
    /// JSON has no infinity: the browser writes null instead.
    level: Option<f32>,
    loudest: Option<f32>,
    trouble: Option<Trouble>,
}

#[derive(Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
enum Say<'a> {
    /// The site is there because the tab may have moved on in the meantime.
    Apply { tab: i64, host: &'a str, sound: Option<&'a Sound>, bypass: bool },
    Watch { tab: Option<i64> },
    /// Switched on for good, so the extension can prepare for them.
    Sites { hosts: &'a BTreeSet<String> },
}

/// What a tab should sound like: nothing for the original, `true` while the original is only being compared.
pub type Wanted = Option<(Sound, bool)>;

struct Browser {
    link: u64,
    app: AppId,
    session: String,
    outbox: UnboundedSender<Vec<u8>>,
    tabs: Vec<Reported>,
    sent: HashMap<i64, Wanted>,
    watched: Option<i64>,
    heard: Vec<f32>,
    rate: u32,
    heard_at: Option<Instant>,
}

impl Browser {
    fn target(&self, tab: i64) -> Target {
        Target::Tab(format!("{}:{tab}", self.session))
    }

    fn find(&self, target: &Target) -> Option<&Reported> {
        self.tabs.iter().find(|tab| self.target(tab.id) == *target)
    }

    fn say(&self, what: &Say) {
        match serde_json::to_vec(what) {
            // Refused only when the link is already closing, and then there is nobody to tell.
            Ok(message) => drop(self.outbox.send(message)),
            Err(error) => log::error!("a message to the browser cannot be written: {error}"),
        }
    }

    fn describe(&self, tab: &Reported) -> Tab {
        let wanted = self.sent.get(&tab.id).is_some_and(Option::is_some);
        Tab {
            id: self.target(tab.id),
            site: Target::Site(tab.host.clone()),
            browser: self.app.clone(),
            title: tab.title.clone(),
            playing: tab.audible,
            level: tab.level.unwrap_or(0.0).clamp(0.0, 1.0),
            trouble: tab.trouble.filter(|why| wanted || *why == Trouble::Silenced).map(explain),
            icon: 0,
        }
    }

    fn hear(&mut self, tab: i64, rate: u32, data: &str) {
        if self.watched != Some(tab) {
            return;
        }
        let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(data) else {
            return log::warn!("the browser sent a broken picture");
        };
        let samples = bytes.as_chunks::<2>().0;
        let samples = &samples[samples.len().saturating_sub(WINDOW)..];
        self.heard.drain(..samples.len());
        self.heard.extend(samples.iter().map(|b| f32::from(i16::from_le_bytes(*b)) / 32767.0));
        self.rate = rate;
        self.heard_at = Some(Instant::now());
    }
}

#[derive(Default)]
struct State {
    browsers: Vec<Browser>,
    links: u64,
    watched: Option<Target>,
    sites: BTreeSet<String>,
    /// Pictures of sites, ready to be drawn, and how many times each has changed.
    icons: HashMap<String, (u32, String)>,
}

impl State {
    fn browser(&mut self, link: u64) -> Option<&mut Browser> {
        self.browsers.iter_mut().find(|b| b.link == link)
    }

    fn leave(&mut self, link: u64) {
        self.browsers.retain(|b| b.link != link);
    }
}

type Tell = Arc<dyn Fn(Event) + Send + Sync>;

pub struct Tabs(Arc<Mutex<State>>);

fn lock(state: &Mutex<State>) -> MutexGuard<'_, State> {
    // The state is valid between statements.
    state.lock().unwrap_or_else(|e| e.into_inner())
}

impl Tabs {
    /// `tell` is called without any locks held.
    pub fn start(dir: &Path, tell: impl Fn(Event) + Send + Sync + 'static) -> Self {
        let state = Arc::new(Mutex::new(State::default()));
        tauri::async_runtime::spawn(listen(link::pipe(dir), state.clone(), Arc::new(tell)));
        Self(state)
    }

    pub fn list(&self) -> Vec<Tab> {
        let state = lock(&self.0);
        let icon = |host: &str| state.icons.get(host).map_or(0, |(number, _)| *number);
        state.browsers.iter().flat_map(|b| b.tabs.iter().map(|tab| Tab { icon: icon(&tab.host), ..b.describe(tab) })).collect()
    }

    pub fn icon(&self, host: &str) -> Option<String> {
        lock(&self.0).icons.get(host).map(|(_, picture)| picture.clone())
    }

    /// Browsers that have our extension.
    pub fn browsers(&self) -> Vec<AppId> {
        lock(&self.0).browsers.iter().map(|b| b.app.clone()).collect()
    }

    /// Brings every tab to what `wanted` says. Tells the browser only about differences.
    pub fn apply(&self, wanted: impl Fn(&Tab) -> Wanted) {
        for browser in &mut lock(&self.0).browsers {
            for i in 0..browser.tabs.len() {
                let (id, host) = (browser.tabs[i].id, &browser.tabs[i].host);
                let next = wanted(&browser.describe(&browser.tabs[i]));
                if browser.sent.get(&id).unwrap_or(&None) == &next {
                    continue;
                }
                let (sound, bypass) = next.as_ref().map_or((None, false), |(sound, bypass)| (Some(sound), *bypass));
                browser.say(&Say::Apply { tab: id, host, sound, bypass });
                browser.sent.insert(id, next);
            }
        }
    }

    /// Tells every browser which sites are switched on.
    pub fn prepare(&self, sites: BTreeSet<String>) {
        let mut state = lock(&self.0);
        if state.sites != sites {
            state.sites = sites;
            let what = Say::Sites { hosts: &state.sites };
            state.browsers.iter().for_each(|b| b.say(&what));
        }
    }

    /// Chooses the tab whose sound is drawn.
    pub fn watch(&self, target: Option<&Target>) {
        let mut state = lock(&self.0);
        if state.watched.as_ref() == target {
            return;
        }
        state.watched = target.cloned();
        for browser in &mut state.browsers {
            rewatch(browser, target);
        }
    }

    /// The latest sound of the watched tab. Gives its sample rate, or nothing if the tab is silent.
    pub fn sound(&self, out: &mut [f32; WINDOW]) -> Option<u32> {
        let state = lock(&self.0);
        let browser = state.browsers.iter().find(|b| b.watched.is_some() && b.heard_at.is_some_and(|at| at.elapsed() < STALE))?;
        out.copy_from_slice(&browser.heard);
        Some(browser.rate)
    }

    /// How far the watched tab goes above full scale before the limiter.
    pub fn over_db(&self) -> f64 {
        let state = lock(&self.0);
        let loudest = state.watched.as_ref().and_then(|t| state.browsers.iter().find_map(|b| b.find(t))).and_then(|tab| tab.loudest);
        loudest.map_or(0.0, |v| (20.0 * f64::from(v).max(1.0).log10()).min(99.0))
    }
}

fn rewatch(browser: &mut Browser, target: Option<&Target>) {
    let next = target.and_then(|t| browser.find(t)).map(|tab| tab.id);
    if browser.watched != next {
        browser.watched = next;
        browser.heard.fill(0.0);
        browser.heard_at = None;
        browser.say(&Say::Watch { tab: next });
    }
}

async fn listen(pipe: String, state: Arc<Mutex<State>>, tell: Tell) {
    let mut complained = false;
    let mut first = true;
    loop {
        // Only the current user can write to it; others on this computer and in the network are refused.
        let accepted = async {
            let server = ServerOptions::new().first_pipe_instance(first).create(&pipe)?;
            server.connect().await?;
            std::io::Result::Ok(server)
        };
        match accepted.await {
            Ok(server) => {
                (complained, first) = (false, false);
                tauri::async_runtime::spawn(serve(server, state.clone(), tell.clone()));
            }
            Err(error) => {
                if !complained {
                    log::error!("browsers cannot reach the program: {error}");
                }
                complained = true;
                tokio::time::sleep(TRY_AGAIN).await;
            }
        }
    }
}

/// Which program started the process on the other side of the pipe.
fn caller(server: &NamedPipeServer) -> Option<AppId> {
    use std::os::windows::io::AsRawHandle;
    let mut pid = 0;
    let handle = windows::Win32::Foundation::HANDLE(server.as_raw_handle());
    unsafe { windows::Win32::System::Pipes::GetNamedPipeClientProcessId(handle, &mut pid) }.ok()?;
    feneq_engine::launcher(pid)
}

async fn serve(server: NamedPipeServer, state: Arc<Mutex<State>>, tell: Tell) {
    let app = caller(&server).unwrap_or_else(|| "chrome.exe".into());
    log::info!("{app} is connected");
    let (mut from, mut to) = tokio::io::split(server);
    let (outbox, mut waiting) = unbounded_channel::<Vec<u8>>();
    let link = {
        let mut state = lock(&state);
        state.links += 1;
        state.links
    };
    let write = async {
        while let Some(message) = waiting.recv().await {
            if link::write(&mut to, &message).await.is_err() {
                break;
            }
        }
    };
    let read = async {
        while let Ok(message) = link::read(&mut from).await {
            match serde_json::from_slice(&message) {
                Ok(said) => understand(said, link, &app, &outbox, &state, &tell),
                Err(error) => log::warn!("{app} sent something strange: {error}"),
            }
        }
    };
    tokio::select! { () = write => {}, () = read => {} }
    log::info!("{app} is gone");
    lock(&state).leave(link);
    tell(Event::Changed);
}

fn understand(said: Said, link: u64, app: &AppId, outbox: &UnboundedSender<Vec<u8>>, state: &Mutex<State>, tell: &Tell) {
    let mut state = lock(state);
    let event = match said {
        Said::Hello { session } => {
            // The extension has restarted before its old connection was noticed to be dead.
            state.browsers.retain(|b| b.session != session && b.link != link);
            state.browsers.push(Browser {
                link,
                app: app.clone(),
                session,
                outbox: outbox.clone(),
                tabs: vec![],
                sent: HashMap::new(),
                watched: None,
                heard: vec![0.0; WINDOW],
                rate: 0,
                heard_at: None,
            });
            if let Some(browser) = state.browsers.last() {
                browser.say(&Say::Sites { hosts: &state.sites });
            }
            Some(Event::Changed)
        }
        Said::Tabs { tabs } => {
            let watched = state.watched.clone();
            let Some(browser) = state.browser(link) else { return };
            let same = tabs.len() == browser.tabs.len() && tabs.iter().zip(&browser.tabs).all(|(a, b)| a.id == b.id && a.host == b.host);
            // The extension forgets the sound of a tab that moves to another site.
            browser.sent.retain(|id, _| {
                let host = |list: &[Reported]| list.iter().find(|t| t.id == *id).map(|t| t.host.clone());
                host(&tabs).is_some() && host(&tabs) == host(&browser.tabs)
            });
            browser.tabs = tabs;
            rewatch(browser, watched.as_ref());
            (!same).then_some(Event::Changed)
        }
        Said::Sound { tab, rate, data } => {
            if let Some(browser) = state.browser(link) {
                browser.hear(tab, rate, &data);
            }
            None
        }
        Said::Icon { host, data } => {
            match icons::of_site(&data) {
                None => log::warn!("the browser sent a broken picture of {host}"),
                Some(_) if state.icons.len() >= MANY_ICONS && !state.icons.contains_key(&host) => {}
                Some(picture) => {
                    let (number, old) = state.icons.entry(host).or_default();
                    if *old != picture {
                        (*number, *old) = (*number + 1, picture);
                    }
                }
            }
            None
        }
        Said::Pick { tab } => state.browser(link).map(|b| Event::Picked(b.target(tab))),
        Said::Quit => Some(Event::Quit),
        Said::Unknown => None,
    };
    drop(state);
    if let Some(event) = event {
        tell(event);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::sync::mpsc::UnboundedReceiver;

    struct Link(u64, Tabs, UnboundedSender<Vec<u8>>, UnboundedReceiver<Vec<u8>>);

    impl Link {
        fn new(number: u64, tabs: &Tabs) -> Self {
            let (outbox, inbox) = unbounded_channel();
            Self(number, Tabs(tabs.0.clone()), outbox, inbox)
        }
        /// As the extension writes it.
        fn say(&self, json: &str) {
            let tell: Tell = Arc::new(|_| {});
            understand(serde_json::from_str(json).unwrap(), self.0, &"chrome.exe".into(), &self.2, &self.1.0, &tell);
        }
        fn tabs(&self, tabs: &[(i64, &str)]) {
            let one = |(id, host): &(i64, &str)| {
                format!(r#"{{"id":{id},"title":"Song","host":"{host}","audible":true,"level":null,"loudest":2,"trouble":"click"}}"#)
            };
            self.say(&format!(r#"{{"type":"tabs","tabs":[{}]}}"#, tabs.iter().map(one).collect::<Vec<_>>().join(",")));
        }
        /// Everything sent to the extension since the last time, except the list of sites.
        fn told(&mut self) -> Vec<serde_json::Value> {
            let all = std::iter::from_fn(|| self.3.try_recv().ok());
            all.map(|m| serde_json::from_slice(&m).unwrap()).filter(|m: &serde_json::Value| m["type"] != "sites").collect()
        }
    }

    fn louder(_: &Tab) -> Wanted {
        Some((Sound { volume_db: 6.0, ..Default::default() }, false))
    }

    #[test]
    fn tells_a_tab_what_has_changed_and_nothing_else() {
        let tabs = Tabs(Arc::default());
        let mut link = Link::new(1, &tabs);
        link.say(r#"{"type":"hello","session":"s"}"#);
        link.tabs(&[(7, "a.com")]);
        tabs.apply(louder);
        tabs.apply(louder);
        let told = link.told();
        assert_eq!(told.len(), 1, "{told:?}");
        assert_eq!(told[0]["host"], "a.com");
        assert_eq!((&told[0]["tab"], &told[0]["sound"]["volumeDb"], &told[0]["bypass"]), (&7.into(), &6.0.into(), &false.into()));
        // On another site the extension starts with the original again.
        link.tabs(&[(7, "b.com")]);
        tabs.apply(louder);
        assert_eq!(link.told().len(), 1);
        tabs.apply(|_| None);
        assert!(link.told()[0]["sound"].is_null());
        tabs.apply(|_| None);
        assert_eq!(link.told().len(), 0);
    }

    #[test]
    fn a_restarted_extension_replaces_its_old_self() {
        let tabs = Tabs(Arc::default());
        let (mut old, mut new) = (Link::new(1, &tabs), Link::new(2, &tabs));
        for link in [&old, &new] {
            link.say(r#"{"type":"hello","session":"s"}"#);
            link.tabs(&[(7, "a.com")]);
        }
        assert_eq!(tabs.list().len(), 1);
        tabs.apply(louder);
        assert_eq!((old.told().len(), new.told().len()), (0, 1));
        lock(&tabs.0).leave(1);
        assert_eq!(tabs.list().len(), 1);
        // Late words from the old one mean nothing.
        old.tabs(&[]);
        assert_eq!(tabs.list().len(), 1);
    }

    #[test]
    fn two_browsers_do_not_mix_up_their_tabs() {
        let tabs = Tabs(Arc::default());
        let (mut one, mut two) = (Link::new(1, &tabs), Link::new(2, &tabs));
        one.say(r#"{"type":"hello","session":"a"}"#);
        two.say(r#"{"type":"hello","session":"b"}"#);
        one.tabs(&[(7, "a.com")]);
        two.tabs(&[(7, "a.com")]);
        let second = Target::Tab("b:7".into());
        tabs.apply(|tab| if tab.id == second { louder(tab) } else { None });
        assert_eq!((one.told().len(), two.told().len()), (0, 1));
        tabs.watch(Some(&second));
        assert_eq!((one.told().len(), two.told()[0]["tab"].as_i64()), (0, Some(7)));
        assert!((tabs.over_db() - 6.02).abs() < 0.01);
    }

    #[test]
    fn draws_only_the_watched_tab() {
        let tabs = Tabs(Arc::default());
        let mut link = Link::new(1, &tabs);
        let picture = |tab: i64, samples: &[i16]| {
            let bytes: Vec<u8> = samples.iter().flat_map(|v| v.to_le_bytes()).collect();
            let data = base64::engine::general_purpose::STANDARD.encode(bytes);
            format!(r#"{{"type":"sound","tab":{tab},"rate":48000,"data":"{data}"}}"#)
        };
        let mut out = [0.0; WINDOW];
        // Chosen before the browser is even there.
        tabs.watch(Some(&Target::Tab("s:7".into())));
        link.say(r#"{"type":"hello","session":"s"}"#);
        link.tabs(&[(7, "a.com"), (8, "a.com")]);
        assert_eq!(link.told()[0]["tab"], 7);
        link.say(&picture(8, &[32767; 100]));
        assert_eq!(tabs.sound(&mut out), None);
        link.say(&picture(7, &[32767; 100]));
        assert_eq!((tabs.sound(&mut out), out[WINDOW - 101], out[WINDOW - 100]), (Some(48_000), 0.0, 1.0));
        // Longer than the picture, empty, cut in the middle of a sample, not a picture at all.
        link.say(&picture(7, &[-32767; WINDOW + 5]));
        link.say(&picture(7, &[]));
        link.say(r#"{"type":"sound","tab":7,"rate":48000,"data":"AAAA"}"#);
        link.say(r#"{"type":"sound","tab":7,"rate":48000,"data":"?"}"#);
        assert_eq!((tabs.sound(&mut out), out[0], out[WINDOW - 1]), (Some(48_000), -1.0, 0.0));
        tabs.watch(Some(&Target::Tab("s:8".into())));
        assert_eq!(tabs.sound(&mut out), None);
    }

    #[test]
    fn trouble_is_told_only_to_those_who_want_the_sound_changed() {
        let tabs = Tabs(Arc::default());
        let link = Link::new(1, &tabs);
        link.say(r#"{"type":"hello","session":"s"}"#);
        link.tabs(&[(7, "a.com")]);
        assert_eq!((tabs.list()[0].trouble, tabs.list()[0].level), (None, 0.0));
        tabs.apply(louder);
        assert_eq!(tabs.list()[0].trouble, Some(explain(Trouble::Click)));
        // It is silent now, whatever the user wants. The title is missing while a page loads.
        tabs.apply(|_| None);
        link.say(r#"{"type":"tabs","tabs":[{"id":7,"host":"a.com","audible":false,"level":0,"loudest":0,"trouble":"silenced"}]}"#);
        assert_eq!(tabs.list()[0].trouble, Some(explain(Trouble::Silenced)));
    }

    #[test]
    fn keeps_one_picture_of_a_site_and_tells_when_it_changes() {
        let tabs = Tabs(Arc::default());
        let link = Link::new(1, &tabs);
        link.say(r#"{"type":"hello","session":"s"}"#);
        link.tabs(&[(7, "a.com"), (8, "b.com")]);
        let numbers = || tabs.list().iter().map(|tab| tab.icon).collect::<Vec<_>>();
        assert_eq!((numbers(), tabs.icon("a.com")), (vec![0, 0], None));
        let send = |rest: &[u8]| {
            let data = base64::engine::general_purpose::STANDARD.encode([b"\x89PNG\r\n\x1a\n", rest].concat());
            link.say(&format!(r#"{{"type":"icon","host":"a.com","data":"{data}"}}"#));
            format!("data:image/png;base64,{data}")
        };
        let first = send(b"1");
        send(b"1");
        assert_eq!((numbers(), tabs.icon("a.com")), (vec![1, 0], Some(first)));
        let second = send(b"2");
        link.say(r#"{"type":"icon","host":"a.com","data":"not a picture"}"#);
        assert_eq!((numbers(), tabs.icon("a.com")), (vec![2, 0], Some(second)));
    }

    #[test]
    fn a_newer_extension_is_not_a_catastrophe() {
        let tabs = Tabs(Arc::default());
        let link = Link::new(1, &tabs);
        link.tabs(&[(7, "a.com")]); // before "hello"
        assert!(tabs.list().is_empty());
        link.say(r#"{"type":"hello","session":"s","version":9}"#);
        link.say(r#"{"type":"news","text":"hi"}"#);
        link.say(r#"{"type":"tabs","tabs":[{"id":7,"title":"","host":"a.com","audible":true,"level":0,"loudest":0,"trouble":"tired","more":1}]}"#);
        tabs.apply(louder);
        assert_eq!(tabs.list()[0].trouble, Some(explain(Trouble::Failed)));
    }

    #[test]
    fn serves_several_browsers_over_real_pipes() {
        use tokio::net::windows::named_pipe::ClientOptions;
        tauri::async_runtime::block_on(async {
            let dir = std::env::temp_dir().join(format!("fnq-pipes-{}", std::process::id()));
            let tabs = Tabs::start(&dir, |_| {});
            tabs.prepare(["a.com".to_owned()].into());
            let join = async |session: &str| loop {
                match ClientOptions::new().open(link::pipe(&dir)) {
                    Err(_) => tokio::time::sleep(Duration::from_millis(5)).await,
                    Ok(mut pipe) => {
                        link::write(&mut pipe, format!(r#"{{"type":"hello","session":"{session}"}}"#).as_bytes()).await.unwrap();
                        assert_eq!(link::read(&mut pipe).await.unwrap(), br#"{"type":"sites","hosts":["a.com"]}"#);
                        break pipe;
                    }
                }
            };
            let (one, _two) = (join("a").await, join("b").await);
            assert_eq!(tabs.browsers().len(), 2);
            drop(one);
            let begin = Instant::now();
            while tabs.browsers().len() > 1 {
                assert!(begin.elapsed() < Duration::from_secs(5));
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
            // There is always room for one more.
            let _three = join("c").await;
            assert_eq!(tabs.browsers().len(), 2);
        });
    }
}
