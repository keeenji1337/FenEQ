// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
//! Original volumes of the applications that are turned down right now, on disk.
//! Whoever holds the lock file (the engine, or the guard after its death) owns the journal.

use std::collections::BTreeMap;
use std::fs::{self, File, TryLockError};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use crate::error::{EngineError, Result};

pub(crate) struct Journal {
    path: PathBuf,
    entries: BTreeMap<String, f32>,
    _lock: File,
}

fn open_lock(dir: &Path) -> Result<File> {
    fs::create_dir_all(dir).map_err(|source| EngineError::File { path: dir.into(), source })?;
    let path = dir.join("volumes.lock");
    File::options()
        .create(true)
        .truncate(false)
        .write(true)
        .open(&path)
        .map_err(|source| EngineError::File { path, source })
}

impl Journal {
    /// The guard may be holding the journal for a moment, so this waits a little.
    pub fn acquire(dir: &Path, patience: Duration) -> Result<Self> {
        let lock = open_lock(dir)?;
        let start = Instant::now();
        loop {
            match lock.try_lock() {
                Ok(()) => return Self::load(dir, lock),
                Err(TryLockError::WouldBlock) if start.elapsed() < patience => std::thread::sleep(Duration::from_millis(50)),
                Err(TryLockError::WouldBlock) => return Err(EngineError::AlreadyRunning),
                Err(TryLockError::Error(source)) => return Err(EngineError::File { path: dir.join("volumes.lock"), source }),
            }
        }
    }

    /// Blocks until the current owner exits or dies.
    pub fn inherit(dir: &Path) -> Result<Self> {
        let lock = open_lock(dir)?;
        lock.lock().map_err(|source| EngineError::File { path: dir.join("volumes.lock"), source })?;
        Self::load(dir, lock)
    }

    fn load(dir: &Path, lock: File) -> Result<Self> {
        let path = dir.join("volumes.json");
        let entries = match fs::read(&path) {
            Ok(bytes) => match serde_json::from_slice::<BTreeMap<String, f32>>(&bytes) {
                Ok(entries) => entries,
                Err(error) => {
                    // Volumes left at the duck level are still recognised and go back to 100 %.
                    log::error!("volume journal is damaged, starting a new one: {error}");
                    BTreeMap::new()
                }
            },
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => BTreeMap::new(),
            Err(source) => return Err(EngineError::File { path, source }),
        };
        let entries = entries.into_iter().filter(|(_, v)| (0.0..=1.0).contains(v)).collect();
        Ok(Self { path, entries, _lock: lock })
    }

    pub fn get(&self, session: &str) -> Option<f32> {
        self.entries.get(session).copied()
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    pub fn records(&self) -> Vec<(String, f32)> {
        self.entries.iter().map(|(session, volume)| (session.clone(), *volume)).collect()
    }

    /// Returns only once the volume is safely on disk.
    pub fn remember(&mut self, session: &str, volume: f32) -> Result<()> {
        if self.entries.get(session) == Some(&volume) {
            return Ok(());
        }
        let previous = self.entries.insert(session.into(), volume);
        self.save().inspect_err(|_| {
            // Memory must not claim more than the disk holds.
            match previous {
                Some(v) => self.entries.insert(session.into(), v),
                None => self.entries.remove(session),
            };
        })
    }

    pub fn retain(&mut self, needed: impl Fn(&str) -> bool) -> Result<()> {
        let before = self.entries.len();
        self.entries.retain(|session, _| needed(session));
        if self.entries.len() < before { self.save() } else { Ok(()) }
    }

    fn save(&self) -> Result<()> {
        let temporary = self.path.with_extension("new");
        let write = || {
            let mut file = File::create(&temporary)?;
            file.write_all(&serde_json::to_vec_pretty(&self.entries)?)?;
            file.sync_all()?;
            fs::rename(&temporary, &self.path)
        };
        write().map_err(|source| EngineError::File { path: self.path.clone(), source })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Dir(PathBuf);
    impl Dir {
        fn new(name: &str) -> Self {
            let dir = std::env::temp_dir().join(format!("fnq-journal-{name}-{}", std::process::id()));
            let _ = fs::remove_dir_all(&dir);
            Self(dir)
        }
        fn journal(&self) -> Journal {
            Journal::acquire(&self.0, Duration::ZERO).unwrap()
        }
    }
    impl Drop for Dir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn survives_the_death_of_its_owner() {
        let dir = Dir::new("death");
        let mut first = dir.journal();
        first.remember("chrome", 0.6).unwrap();
        first.remember("player", 1.0).unwrap();
        first.retain(|session| session != "player").unwrap();
        drop(first);
        let second = dir.journal();
        assert_eq!((second.get("chrome"), second.get("player")), (Some(0.6), None));
    }

    #[test]
    fn has_one_owner_at_a_time() {
        let dir = Dir::new("owner");
        let first = dir.journal();
        assert!(matches!(Journal::acquire(&dir.0, Duration::from_millis(60)), Err(EngineError::AlreadyRunning)));
        let path = dir.0.clone();
        let heir = std::thread::spawn(move || Journal::inherit(&path).unwrap().is_empty());
        std::thread::sleep(Duration::from_millis(50));
        assert!(!heir.is_finished());
        drop(first);
        assert!(heir.join().unwrap());
    }

    #[test]
    fn a_damaged_file_or_absurd_volume_is_not_fatal() {
        let dir = Dir::new("damaged");
        fs::create_dir_all(&dir.0).unwrap();
        fs::write(dir.0.join("volumes.json"), b"{\"chrome\": 0.").unwrap();
        assert!(dir.journal().is_empty());
        fs::write(dir.0.join("volumes.json"), br#"{"a": 40.0, "b": -1.0, "c": 0.3}"#).unwrap();
        let journal = dir.journal();
        assert_eq!((journal.get("a"), journal.get("b"), journal.get("c")), (None, None, Some(0.3)));
    }

    #[test]
    fn a_failed_write_is_reported_and_not_remembered() {
        let dir = Dir::new("failed");
        let mut journal = dir.journal();
        fs::create_dir(dir.0.join("volumes.new")).unwrap(); // the temporary file cannot be created
        assert!(matches!(journal.remember("chrome", 0.5), Err(EngineError::File { .. })));
        assert_eq!(journal.get("chrome"), None);
    }
}
