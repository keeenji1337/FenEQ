// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
//! Lets browsers find this program. Done only when the user asks for it.

use std::io;
use std::path::{Path, PathBuf};

use serde_json::json;
use windows_registry::{CURRENT_USER, Key};

use crate::link::EXTENSION;

/// The same name is in the extension, `background.js`.
const HOST: &str = "app.feneq.desktop";

/// Edge, Brave, Opera and Vivaldi look here as well when their own place has nothing.
const KEY: &str = r"Software\Google\Chrome\NativeMessagingHosts";

fn manifest(dir: &Path) -> PathBuf {
    dir.join("browser.json")
}

/// Written to a file next to the settings. The registry only points at it.
fn write_manifest(dir: &Path, exe: &Path) -> io::Result<()> {
    std::fs::create_dir_all(dir)?;
    let content = json!({ "name": HOST, "description": "FenEQ", "path": exe, "type": "stdio", "allowed_origins": [EXTENSION] });
    std::fs::write(manifest(dir), serde_json::to_vec_pretty(&content)?)
}

pub fn connect(dir: &Path) -> Result<(), String> {
    connect_in(CURRENT_USER, dir).map_err(|error| format!("Windows не дала записать настройку связи: {error}"))
}

/// `root` is the user's part of the registry, except in tests.
fn connect_in(root: &Key, dir: &Path) -> Result<(), Box<dyn std::error::Error>> {
    write_manifest(dir, &std::env::current_exe()?)?;
    root.create(format!(r"{KEY}\{HOST}"))?.set_string("", manifest(dir).to_string_lossy())?;
    Ok(())
}

/// Once the user has allowed it, it is done again at every start: the program may have been moved, or
/// removed and installed anew.
pub fn refresh(dir: &Path) {
    if let Err(error) = refresh_in(CURRENT_USER, dir) {
        log::warn!("browsers may not find the program: {error}");
    }
}

fn refresh_in(root: &Key, dir: &Path) -> Result<(), Box<dyn std::error::Error>> {
    if manifest(dir).exists() { connect_in(root, dir) } else { Ok(()) }
}

/// The program is being removed. The file stays with the settings, in case it is installed again.
pub fn forget(dir: &Path) {
    if let Err(error) = forget_in(CURRENT_USER, dir) {
        log::warn!("the entry for browsers stays: {error}");
    }
}

fn forget_in(root: &Key, dir: &Path) -> windows_registry::Result<()> {
    let name = format!(r"{KEY}\{HOST}");
    let ours = root.open(&name).and_then(|key| key.get_string(""));
    if ours.is_ok_and(|path| Path::new(&path) == manifest(dir)) { root.remove_tree(name) } else { Ok(()) }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Everything in the manifest has to agree with the extension; the browser only says "not found".
    #[test]
    fn the_extension_and_the_program_know_each_other() {
        let dir = std::env::temp_dir().join(format!("fnq-browsers-{}", std::process::id()));
        write_manifest(&dir, Path::new(r"C:\Program Files\FenEQ\feneq.exe")).unwrap();
        let written: serde_json::Value = serde_json::from_slice(&std::fs::read(manifest(&dir)).unwrap()).unwrap();
        std::fs::remove_dir_all(dir).unwrap();
        assert_eq!(written["path"], r"C:\Program Files\FenEQ\feneq.exe");
        assert!(include_str!("../../../extension/background.js").contains(&format!("const HOST = '{}'", written["name"].as_str().unwrap())));

        let extension: serde_json::Value = serde_json::from_str(include_str!("../../../extension/manifest.json")).unwrap();
        let key = base64::Engine::decode(&base64::engine::general_purpose::STANDARD, extension["key"].as_str().unwrap()).unwrap();
        // The identifier is the beginning of the key's SHA-256, written with letters a to p.
        let id: String = sha256(&key)[..16].iter().flat_map(|b| [b >> 4, b & 15]).map(|half| char::from(b'a' + half)).collect();
        assert_eq!(written["allowed_origins"][0], format!("chrome-extension://{id}/"));
    }

    #[test]
    fn the_entry_for_browsers_comes_and_goes() {
        let place = format!(r"Software\fnq-test-{}", std::process::id());
        let root = CURRENT_USER.create(&place).unwrap();
        let dir = std::env::temp_dir().join(format!("fnq-entry-{}", std::process::id()));
        let entry = || root.open(format!(r"{KEY}\{HOST}")).and_then(|key| key.get_string("")).ok();

        // Nothing without the user's word.
        refresh_in(&root, &dir).unwrap();
        assert_eq!(entry(), None);
        connect_in(&root, &dir).unwrap();
        assert_eq!(entry().as_deref(), manifest(&dir).to_str());
        // Another copy of the program must not take the entry away.
        forget_in(&root, Path::new(r"C:\other")).unwrap();
        assert!(entry().is_some());
        forget_in(&root, &dir).unwrap();
        assert_eq!(entry(), None);
        forget_in(&root, &dir).unwrap();
        // Installed again.
        refresh_in(&root, &dir).unwrap();
        assert!(entry().is_some());

        std::fs::remove_dir_all(dir).unwrap();
        CURRENT_USER.remove_tree(place).unwrap();
    }

    fn sha256(data: &[u8]) -> [u8; 32] {
        use windows::Win32::Security::Cryptography::{BCRYPT_SHA256_ALG_HANDLE, BCryptHash};
        let mut hash = [0; 32];
        unsafe { BCryptHash(BCRYPT_SHA256_ALG_HANDLE, None, data, &mut hash) }.ok().unwrap();
        hash
    }
}
