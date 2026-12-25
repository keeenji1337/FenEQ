// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
//! What a sound setting belongs to. In the settings file and in the window it is a single string.

use feneq_engine::AppId;
use serde::{Deserialize, Serialize};

const SITE: &str = "site:";
const TAB: &str = "tab:";

#[derive(Clone, Debug, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(from = "String", into = "String")]
pub enum Target {
    /// "chrome.exe"
    App(AppId),
    /// "site:youtube.com", in every browser that has our extension.
    Site(String),
    /// "tab:<browser session>:<number>". Means nothing once that browser is closed.
    Tab(String),
}

impl From<String> for Target {
    fn from(text: String) -> Self {
        // Windows allows no colon in the name of a file, so an application cannot be taken for a site.
        if let Some(site) = text.strip_prefix(SITE) {
            Self::Site(site.to_lowercase())
        } else if let Some(tab) = text.strip_prefix(TAB) {
            Self::Tab(tab.into())
        } else {
            Self::App(text.into())
        }
    }
}

impl From<Target> for String {
    fn from(target: Target) -> Self {
        match target {
            Target::App(app) => app.to_string(),
            Target::Site(site) => format!("{SITE}{site}"),
            Target::Tab(tab) => format!("{TAB}{tab}"),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn is_the_same_after_a_trip_through_a_string() {
        for (text, target) in [
            ("chrome.exe", Target::App("chrome.exe".into())),
            ("site:youtube.com", Target::Site("youtube.com".into())),
            ("tab:4f2a:17", Target::Tab("4f2a:17".into())),
        ] {
            assert_eq!(Target::from(text.to_owned()), target);
            assert_eq!(String::from(target), text);
        }
        assert_eq!(Target::from("Site.exe".to_owned()), Target::App("site.exe".into()));
    }
}
