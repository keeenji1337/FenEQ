// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
//! New versions of the program. It finds them by itself and installs them when the user says so.
//!
//! This is the only thing FenEQ goes to the internet for: a small file next to the installer on the page of
//! the project says which version is the last one. Whatever is downloaded has to be signed with our key.

use std::path::Path;
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Manager};
use tauri_plugin_updater::{Error, Update, UpdaterExt};

use crate::control::Control;
use crate::tray;

/// Passed to the new version when it starts for the first time, together with the version that was here before.
const UPDATED: &str = "--updated=";

/// Windows may have just started, and there may be no network yet.
const FIRST: Duration = Duration::from_secs(5);
/// The program stays open for weeks.
const EVERY: Duration = Duration::from_secs(6 * 60 * 60);
const AGAIN: Duration = Duration::from_secs(30 * 60);
/// For the small file, and for a server that has stopped talking in the middle of the big one.
const PATIENCE: Duration = Duration::from_secs(20);
/// For all of the installer: 3 MB over a very bad line.
const DOWNLOAD: Duration = Duration::from_secs(15 * 60);

/// A newer version, as the window shows it.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Newer {
    pub version: String,
    /// Percent of it that is here already, once the user has asked for it.
    pub progress: Option<u8>,
}

#[derive(Default)]
struct State {
    found: Option<Update>,
    progress: Option<u8>,
}

#[derive(Default)]
pub struct Updates(Mutex<State>);

impl Updates {
    fn lock(&self) -> MutexGuard<'_, State> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub fn newer(&self) -> Option<Newer> {
        let state = self.lock();
        state.found.as_ref().map(|update| Newer { version: update.version.clone(), progress: state.progress })
    }
}

/// What to tell the user after an update. `None` if there was none.
pub fn outcome(args: &[String], version: &str) -> Option<String> {
    // The arguments of earlier updates come along, and the last one is about this one.
    let before = args.iter().rev().find_map(|arg| arg.strip_prefix(UPDATED))?;
    Some(if before == version {
        format!("Обновление не установилось, осталась версия {version}. Попробуй ещё раз или скачай FenEQ с его страницы")
    } else {
        format!("FenEQ обновлён до версии {version}")
    })
}

/// The installer cannot delete itself, and nobody else would: 3 MB more with every version.
fn tidy(temp: &Path, name: &str) -> std::io::Result<()> {
    for entry in std::fs::read_dir(temp)?.flatten() {
        let folder = entry.file_name();
        let ours = folder.to_str().and_then(|folder| folder.strip_prefix(name)?.strip_prefix('-')).is_some_and(|rest| rest.starts_with(|c: char| c.is_ascii_digit()) && rest.contains("-updater-"));
        // It may still be running; then it goes next time.
        if ours && let Err(error) = std::fs::remove_dir_all(entry.path()) {
            log::warn!("the installer of an update stays in {}: {error}", entry.path().display());
        }
    }
    Ok(())
}

/// Looks for a new version now and then. Nobody has asked for it, so trouble goes to the log only.
pub fn keep_looking(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(FIRST).await;
        if let Err(error) = tidy(&std::env::temp_dir(), &app.package_info().name) {
            log::warn!("nothing was tidied up after updates: {error}");
        }
        // A build for tests does not bother GitHub, and no news can come up in the middle of a test.
        if cfg!(debug_assertions) && elsewhere().is_none() {
            return;
        }
        loop {
            let pause = if look(&app).await.is_ok() { EVERY } else { AGAIN };
            tokio::time::sleep(pause).await;
        }
    });
}

/// Tests have a server of their own.
fn elsewhere() -> Option<Vec<tauri::Url>> {
    if !cfg!(debug_assertions) {
        return None;
    }
    std::env::var("FENEQ_UPDATES").ok().map(|url| vec![url.parse().expect("an address")])
}

/// Is there a newer version?
pub async fn look(app: &AppHandle) -> Result<bool, String> {
    let updates = app.state::<Updates>();
    // It is on its way already.
    if updates.lock().progress.is_some() {
        return Ok(true);
    }
    let leaving = app.clone();
    let mut updater = app.updater_builder();
    if let Some(endpoints) = elsewhere() {
        updater = updater.endpoints(endpoints).map_err(|error| error.to_string())?;
    }
    let updater = updater
        .timeout(PATIENCE)
        .configure_client(|client| client.read_timeout(PATIENCE))
        // Comes after the arguments of this launch, and the installer hands them all to the new version.
        .installer_arg(format!("{UPDATED}{}", app.package_info().version))
        .on_before_exit(move || {
            // The process ends at once after this: every volume has to be back, and the settings saved.
            leaving.state::<Control>().release_all();
            tray::show_icon(&leaving, false);
        })
        .build();
    let found = match updater {
        Ok(updater) => updater.check().await,
        Err(error) => Err(error),
    };
    let found = found.map_err(|error| {
        log::warn!("cannot tell whether there is a new version: {error}");
        explain(&error)
    })?;
    if let Some(update) = &found {
        log::info!("version {} is out, this is {}", update.version, update.current_version);
    }
    let mut state = updates.lock();
    let any = found.is_some();
    if state.progress.is_none() {
        state.found = found;
    }
    Ok(any)
}

/// Downloads the new version and gives way to its installer. Returns only if that did not work out.
pub async fn install(app: &AppHandle) -> Result<(), String> {
    let updates = app.state::<Updates>();
    let mut update = {
        let mut state = updates.lock();
        // Pressed twice.
        if state.progress.is_some() {
            return Ok(());
        }
        let Some(update) = state.found.clone() else { return Err("новой версии нет".into()) };
        state.progress = Some(0);
        update
    };
    update.timeout = Some(DOWNLOAD);
    let mut here = 0;
    let done = update.download(|part, all| {
        here += part as u64;
        updates.lock().progress = Some(percent(here, all));
    }, || {});
    let result = match done.await {
        Ok(installer) => {
            log::info!("version {} is here, its installer takes over", update.version);
            let result = update.install(installer);
            // Still here: the installer did not start, and the sound was let go for it.
            app.state::<Control>().resume();
            tray::show_icon(app, true);
            result
        }
        Err(error) => Err(error),
    };
    updates.lock().progress = None;
    result.map_err(|error| {
        log::error!("version {} was not installed: {error}", update.version);
        explain(&error)
    })
}

/// Servers do not always say how much there is.
fn percent(here: u64, all: Option<u64>) -> u8 {
    match all {
        Some(all) if all > 0 => (here.min(all) * 100 / all) as u8,
        _ => 0,
    }
}

const NONSENSE: &str = "GitHub ответил непонятно, попробуй позже";

fn explain(error: &Error) -> String {
    match error {
        // An answer cut in the middle is called a decoding error, too, so the reason has to be looked at.
        Error::Reqwest(error) if std::error::Error::source(error).is_some_and(|why| why.is::<serde_json::Error>()) => NONSENSE.into(),
        Error::Serialization(_) | Error::Semver(_) | Error::UrlParse(_) | Error::TargetNotFound(_) | Error::TargetsNotFound(_) => NONSENSE.into(),
        Error::Reqwest(error) if error.is_timeout() => "GitHub отвечает слишком медленно, попробуй позже".into(),
        Error::Reqwest(_) => "нет связи с GitHub".into(),
        Error::ReleaseNotFound | Error::Network(_) => "GitHub не отдаёт новую версию, попробуй позже".into(),
        Error::Minisign(_) | Error::Base64(_) | Error::SignatureUtf8(_) | Error::MissingSignedVersion | Error::SignedVersionMismatch { .. } => "скачанный файл не прошёл проверку, он не установлен".into(),
        Error::Io(_) => "Windows не дала запустить установщик, возможно, мешает антивирус. Попробуй ещё раз или скачай FenEQ с его страницы".into(),
        _ => "что-то пошло не так, подробности в журнале. Попробуй ещё раз или скачай FenEQ с его страницы".into(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn counts_what_is_here() {
        assert_eq!([percent(0, Some(300)), percent(150, Some(300)), percent(299, Some(300)), percent(300, Some(300))], [0, 50, 99, 100]);
        // More than was promised, nothing promised, an empty file.
        assert_eq!([percent(301, Some(300)), percent(150, None), percent(0, Some(0))], [100, 0, 0]);
    }

    #[test]
    fn explains_in_words_of_the_user() {
        assert_eq!(explain(&Error::ReleaseNotFound), "GitHub не отдаёт новую версию, попробуй позже");
        assert_eq!(explain(&Error::TargetsNotFound(vec![])), NONSENSE);
        // Whatever it is, never the English words of a library.
        for error in [Error::Io(std::io::Error::other("a sharing violation occurred")), Error::InvalidUpdaterFormat] {
            assert!(explain(&error).ends_with("скачай FenEQ с его страницы"), "{error}");
        }
        for error in [Error::SignatureUtf8("?".into()), Error::MissingSignedVersion, Error::SignedVersionMismatch { signed: "1.0.0".into(), announced: "1.1.0".into() }] {
            assert_eq!(explain(&error), "скачанный файл не прошёл проверку, он не установлен");
        }
    }

    #[test]
    fn says_what_has_become_of_an_update() {
        let args = |all: &[&str]| all.iter().map(|arg| arg.to_string()).collect::<Vec<_>>();
        assert_eq!(outcome(&args(&["--hidden"]), "1.1.0"), None);
        assert_eq!(outcome(&args(&["--updated=1.0.0"]), "1.1.0").unwrap(), "FenEQ обновлён до версии 1.1.0");
        // Two updates in a row, and the second one has not worked out.
        assert!(outcome(&args(&["--hidden", "--updated=1.0.0", "--updated=1.1.0"]), "1.1.0").unwrap().starts_with("Обновление не установилось, осталась версия 1.1.0"));
    }

    #[test]
    fn tidies_up_after_itself_and_nobody_else() {
        let temp = std::env::temp_dir().join(format!("feneq-tidy-{}", std::process::id()));
        let all = ["FenEQ-1.1.0-updater-a1B2", "FenEQ-updater-notes", "FenEQ Check-1.0.1-updater-x", "Other-1.1.0-updater-x", "FenEQ-1.1.0"];
        for folder in all {
            std::fs::create_dir_all(temp.join(folder)).unwrap();
            std::fs::write(temp.join(folder).join("file.exe"), "x").unwrap();
        }
        tidy(&temp, "FenEQ").unwrap();
        assert_eq!(all.map(|folder| temp.join(folder).exists()), [false, true, true, true, true]);
        std::fs::remove_dir_all(&temp).unwrap();
        assert!(tidy(&temp, "FenEQ").is_err());
    }

    /// The key and the address the program trusts. With another key no installed copy would ever update again.
    #[test]
    fn looks_where_the_releases_are() {
        let config: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let updater = &config["plugins"]["updater"];
        assert_eq!(updater["endpoints"], serde_json::json!([format!("{}/releases/latest/download/latest.json", env!("CARGO_PKG_REPOSITORY"))]));
        assert_eq!(updater["requireSignedVersion"], true);
        assert_eq!(updater["dangerousInsecureTransportProtocol"], serde_json::Value::Null);
        assert_eq!(updater["pubkey"], "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IDAxMDRGNDA2M0RDMUZDNDUKUldSRi9NRTlCdlFFQVY4UVhnQ3ExOWt4VHhQcmVJbTZ4UUVzc0R0YTIrY1NEdmRJMWt2WC9vNlQK");
    }
}
