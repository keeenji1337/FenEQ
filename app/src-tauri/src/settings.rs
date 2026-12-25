// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
//! What the user has set up, kept between launches.

use std::collections::BTreeMap;
use std::fs::{self, File};
use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};
use std::time::Duration;

use feneq_dsp::Sound;
use serde::{Deserialize, Serialize};

use crate::target::Target;

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    pub sources: BTreeMap<Target, Source>,
    /// Saved by the user. The built-in ones live in the window.
    pub presets: Vec<Preset>,
    /// Missing until the user changes any preset, and in files of version 0.1.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub strip: Option<Strip>,
}

/// How the user has arranged the presets, their own and the built-in ones together. By name.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Strip {
    pub order: Vec<String>,
    /// Built-in ones that were deleted.
    pub removed: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Source {
    pub on: bool,
    /// Shown while the application is closed.
    pub title: String,
    /// Preset the sound came from.
    pub preset: String,
    /// The sound has been adjusted since the preset was chosen.
    pub changed: bool,
    /// Taken off the list by the user. It comes back by itself when it plays, with the same sound.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub hidden: bool,
    pub sound: Sound,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Preset {
    pub name: String,
    pub sound: Sound,
}

pub struct Store {
    path: PathBuf,
    /// The file holds settings we could not read. It has to be moved aside before anything is written.
    unread: bool,
}

/// An antivirus or a backup may hold the file for a moment.
fn read(path: &Path) -> std::io::Result<Vec<u8>> {
    for _ in 0..10 {
        match fs::read(path) {
            Err(error) if error.kind() != ErrorKind::NotFound => std::thread::sleep(Duration::from_millis(100)),
            done => return done,
        }
    }
    fs::read(path)
}

impl Store {
    pub fn new(dir: &Path) -> Self {
        Self { path: dir.join("settings.json"), unread: false }
    }

    /// A file that cannot be understood is kept under another name, never overwritten.
    /// The second value tells the user about it.
    pub fn load(&mut self) -> (Settings, Option<String>) {
        let bytes = match read(&self.path) {
            Ok(bytes) => bytes,
            Err(error) if error.kind() == ErrorKind::NotFound => return Default::default(),
            Err(error) => {
                log::error!("settings were not read: {error}");
                self.unread = true;
                return (Settings::default(), Some(format!("Не удалось прочитать настройки: {error}. Перезапусти FenEQ, они на месте")));
            }
        };
        match serde_json::from_slice(&bytes) {
            Ok(settings) => (settings, None),
            Err(error) => {
                log::error!("settings are damaged: {error}");
                self.unread = true;
                let kept = match self.set_aside() {
                    Ok(aside) => format!("старый файл сохранён: {}", aside.display()),
                    Err(error) => format!("старый файл не удалось отложить: {error}"),
                };
                (Settings::default(), Some(format!("Настройки повреждены, начинаем с чистых; {kept}")))
            }
        }
    }

    /// Finds a free name, so that an earlier copy is not lost either.
    fn set_aside(&mut self) -> std::io::Result<PathBuf> {
        let name = |n: u32| self.path.with_extension(if n == 1 { "old.json".into() } else { format!("old{n}.json") });
        let aside = (1..).map(name).find(|path| !path.exists()).unwrap_or_else(|| name(1));
        fs::rename(&self.path, &aside)?;
        self.unread = false;
        Ok(aside)
    }

    pub fn save(&mut self, settings: &Settings) -> std::io::Result<()> {
        if self.unread {
            self.set_aside()?;
        }
        if let Some(dir) = self.path.parent() {
            fs::create_dir_all(dir)?;
        }
        let temporary = self.path.with_extension("new");
        let mut file = File::create(&temporary)?;
        // Numbers of tabs are given out anew by the next browser session.
        let mut lasting = settings.clone();
        lasting.sources.retain(|target, _| !matches!(target, Target::Tab(_)));
        file.write_all(&serde_json::to_vec_pretty(&lasting)?)?;
        file.sync_all()?;
        fs::rename(&temporary, &self.path)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use feneq_dsp::{Band, BandKind};

    fn dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("fnq-settings-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        dir
    }

    fn sample() -> Settings {
        let sound = Sound { bands: vec![Band { kind: BandKind::LowShelf, freq: 91.0, gain_db: 29.7, q: 0.7 }], volume_db: 20.0, ..Default::default() };
        let source = Source { on: true, title: "Google Chrome".into(), preset: "Мой".into(), changed: true, hidden: true, sound: sound.clone() };
        Settings { sources: [(Target::App("Chrome.exe".into()), source)].into(), presets: vec![Preset { name: "Мой".into(), sound }], strip: Some(Strip { order: vec!["Мой".into(), "Для ночи".into()], removed: vec!["Обычный".into()] }) }
    }

    #[test]
    fn comes_back_the_same_after_a_restart() {
        let dir = dir("round");
        let mut store = Store::new(&dir);
        assert_eq!(store.load(), (Settings::default(), None));
        store.save(&sample()).unwrap();
        store.save(&sample()).unwrap();
        assert_eq!(store.load(), (sample(), None));
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_site_is_remembered_and_a_tab_is_not() {
        let dir = dir("tabs");
        let mut settings = sample();
        let source = settings.sources.values().next().unwrap().clone();
        settings.sources.insert(Target::Site("youtube.com".into()), source.clone());
        let expected = settings.clone();
        settings.sources.insert(Target::Tab("a:1".into()), source);
        let mut store = Store::new(&dir);
        store.save(&settings).unwrap();
        assert_eq!(store.load(), (expected, None));
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_damaged_file_is_set_aside_and_reported() {
        let dir = dir("damaged");
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("settings.json"), "{\"sources\": {").unwrap();
        let (settings, notice) = Store::new(&dir).load();
        assert_eq!(settings, Settings::default());
        assert!(notice.unwrap().contains("settings.old.json"));
        assert_eq!(fs::read_to_string(dir.join("settings.old.json")).unwrap(), "{\"sources\": {");
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_file_from_another_version_loses_nothing_it_can_keep() {
        let dir = dir("version");
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("settings.json"), r#"{"presets":[{"name":"A","sound":{"volumeDb":3,"future":1}}],"future":true}"#).unwrap();
        let (settings, notice) = Store::new(&dir).load();
        assert_eq!((settings.presets[0].sound.volume_db, notice), (3.0, None));
        fs::remove_dir_all(dir).unwrap();
    }

    /// Another program holds the file, and the user goes on changing things.
    #[test]
    fn settings_that_could_not_be_read_are_never_overwritten() {
        use std::os::windows::fs::OpenOptionsExt;
        let dir = dir("locked");
        Store::new(&dir).save(&sample()).unwrap();
        let holder = File::options().read(true).share_mode(0).open(dir.join("settings.json")).unwrap();
        let mut store = Store::new(&dir);
        let (settings, notice) = store.load();
        assert!(settings == Settings::default() && notice.is_some());
        assert!(store.save(&Settings::default()).is_err());
        drop(holder);
        store.save(&Settings::default()).unwrap();
        store.save(&Settings::default()).unwrap();
        assert_eq!(Store::new(&dir).load(), (Settings::default(), None));
        fs::rename(dir.join("settings.old.json"), dir.join("settings.json")).unwrap();
        assert_eq!(Store::new(&dir).load(), (sample(), None));

        // Held only for a moment: nobody notices.
        let holder = File::options().read(true).share_mode(0).open(dir.join("settings.json")).unwrap();
        let release = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(250));
            drop(holder);
        });
        assert_eq!(Store::new(&dir).load(), (sample(), None));
        release.join().unwrap();
        fs::remove_dir_all(dir).unwrap();
    }

    const NOW: &str = include_str!("../../test/settings-now.json");

    /// A file with nothing left at its default. The window reads the same sample.
    #[test]
    fn a_complete_file_is_understood() {
        comes_back_the_same("sample", NOW);
    }

    /// The same settings as version 0.1 wrote them: the limit was a word then.
    #[test]
    fn a_complete_file_of_version_0_1_is_understood() {
        comes_back("sample-0.1", include_str!("../../test/settings-0.1.json"), NOW);
    }

    /// The window decides what is off the list, and has to find it under the same name after a restart.
    #[test]
    fn what_was_taken_off_the_list_stays_off() {
        comes_back_the_same("hidden", include_str!("../../test/settings-hidden.json"));
    }

    fn comes_back_the_same(name: &str, text: &str) {
        comes_back(name, text, text);
    }

    fn comes_back(name: &str, text: &str, as_text: &str) {
        let dir = dir(name);
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("settings.json"), text).unwrap();
        let (settings, notice) = Store::new(&dir).load();
        assert_eq!(notice, None);
        let same = |a: &str, b: &str| assert_eq!(serde_json::from_str::<serde_json::Value>(a).unwrap(), serde_json::from_str::<serde_json::Value>(b).unwrap());
        same(&serde_json::to_string(&settings).unwrap(), as_text);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_failed_save_is_reported() {
        let dir = dir("failed");
        fs::create_dir_all(dir.join("settings.new")).unwrap();
        assert!(Store::new(&dir).save(&sample()).is_err());
        fs::remove_dir_all(dir).unwrap();
    }
}
