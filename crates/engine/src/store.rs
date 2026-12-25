// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
//! Volumes that Windows remembers for closed applications. There is no official way to them, so this
//! touches only what it recognises completely: a number that nobody but us could have put there.

use windows_registry::{CURRENT_USER, Type};

use crate::error::Result;
use crate::undo::is_ducked;

const STORE: &str = r"Software\Microsoft\Internet Explorer\LowRegistry\Audio\PolicyConfig\PropertyStore";
/// Where one application on one device keeps its slider: a PROPVARIANT with a 32-bit float.
const SLIDER: (&str, &str) = ("{219ED5A0-9CBF-4F3A-B927-37C9E5C5F14F}", "3");
const FLOAT: [u8; 8] = [4, 0, 0, 0, 0, 0, 0, 0];

/// The part of a session's name that stands for the application. The part before it is the device, which
/// the store calls differently.
pub(crate) fn application(session: &str) -> &str {
    session.split_once('|').map_or(session, |(_, app)| app)
}

/// "player.exe" for `{0.0.0…}.{…}|\Device\HarddiskVolume3\Player.exe%b{…}`.
pub(crate) fn program(session: &str) -> Option<String> {
    let path = application(session).split_once("%b")?.0;
    Some(path.rsplit('\\').next()?.to_lowercase())
}

/// The volume in a stored value, if it has the form we know.
fn volume(value: &[u8]) -> Option<f32> {
    let (head, rest) = value.split_first_chunk::<8>()?;
    (value.len() == 24 && *head == FLOAT).then(|| f32::from_le_bytes([rest[0], rest[1], rest[2], rest[3]]))
}

/// Gives a closed application its volume back on every device where it was left turned down. `false` if
/// that cannot be told for sure: Windows writes every change down at once, so an application we have
/// turned down has an entry, and its slider has the form we know.
pub(crate) fn give_back(session: &str, original: f32) -> Result<bool> {
    let store = CURRENT_USER.open(STORE)?;
    let mut known = false;
    for name in store.keys()? {
        let Ok(entry) = store.open(&name) else { continue };
        if !entry.get_string("").is_ok_and(|kept| application(&kept) == application(session)) {
            continue;
        }
        known = true;
        // Without a slider it opens at full volume: nobody has ever moved it.
        let Ok(slider) = entry.options().read().write().open(SLIDER.0) else { continue };
        let value = slider.get_value(SLIDER.1)?;
        let Some(now) = volume(&value) else { return Ok(false) };
        if is_ducked(now) {
            let mut value = value.to_vec();
            value[8..12].copy_from_slice(&original.to_le_bytes());
            slider.set_bytes(SLIDER.1, Type::Bytes, &value)?;
        }
    }
    Ok(known)
}

#[cfg(test)]
mod tests {
    use super::*;

    const SESSION: &str = r"{0.0.0.00000000}.{6d94c5a9}|\Device\HarddiskVolume3\Programs\Player.exe%b{00000000-0000-0000-0000-000000000000}";

    #[test]
    fn knows_the_program_of_a_session() {
        assert_eq!(program(SESSION).as_deref(), Some("player.exe"));
        assert_eq!(program("{0.0.0}.{6d94}|#%b{0}").as_deref(), Some("#"));
        assert_eq!(program("nonsense"), None);
    }

    #[test]
    fn reads_only_the_form_it_knows() {
        let mut value = [0; 24];
        value[0] = 4;
        value[8..12].copy_from_slice(&0.25f32.to_le_bytes());
        assert_eq!(volume(&value), Some(0.25));
        assert_eq!(volume(&value[..23]), None);
        value[0] = 5;
        assert_eq!(volume(&value), None);
        assert_eq!(volume(&[]), None);
    }

    #[test]
    fn does_not_know_a_program_that_never_played() {
        assert!(!give_back(r"{0}.{0}|\Device\Nowhere\fnq-never.exe%b{0}", 1.0).unwrap());
    }
}
