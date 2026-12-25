// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
//! What the user sets up (`Sound`) and its checked, fixed-size form for the audio thread (`Program`).

use serde::{Deserialize, Serialize};

pub const MAX_BANDS: usize = 32;

pub(crate) const FREQ_RANGE: (f64, f64) = (10.0, 22_000.0);
pub(crate) const GAIN_RANGE: (f64, f64) = (-30.0, 30.0);
pub(crate) const Q_RANGE: (f64, f64) = (0.1, 18.0);
pub(crate) const VOLUME_RANGE: (f64, f64) = (-60.0, 20.0);

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum BandKind {
    Bell,
    LowShelf,
    HighShelf,
    /// Removes everything below the frequency.
    LowCut,
    /// Removes everything above the frequency.
    HighCut,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Band {
    pub kind: BandKind,
    /// Hz
    pub freq: f64,
    /// Ignored by the cuts.
    pub gain_db: f64,
    /// Ignored by the shelves, as in Web Audio.
    pub q: f64,
}

/// The five depth controls, each from 0 (does nothing) to 1.
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Depth {
    pub weight: f64,
    pub punch: f64,
    pub density: f64,
    pub stage: f64,
    pub air: f64,
}

/// What happens to a sound that is over the full scale. Saved as a number from soft to hard;
/// settings of earlier versions have a word there.
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(from = "SavedLimit", into = "SavedLimit")]
pub enum LimitMode {
    /// Presses down without any overtones, even where that leaves the bass thin.
    #[default]
    Clean,
    /// At 0 presses down too, but keeps the bass full, and it does not tear the voice. At 1 cuts peaks flat, exactly
    /// what Chrome does to a sound that overloads. Between them, cuts flat as much as this allows and presses the rest.
    Upto(f64),
}

#[allow(non_upper_case_globals)]
impl LimitMode {
    pub const Soft: Self = Self::Upto(0.0);
    pub const Hard: Self = Self::Upto(1.0);
}

#[derive(Clone, Copy, Serialize, Deserialize)]
#[serde(untagged)]
enum SavedLimit {
    Hardness(f64),
    Word(LimitWord),
}

#[derive(Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
enum LimitWord {
    Clean,
    Soft,
    Hard,
}

impl From<SavedLimit> for LimitMode {
    fn from(saved: SavedLimit) -> Self {
        match saved {
            SavedLimit::Hardness(hardness) => Self::Upto(hardness),
            SavedLimit::Word(LimitWord::Clean) => Self::Clean,
            SavedLimit::Word(LimitWord::Soft) => Self::Soft,
            SavedLimit::Word(LimitWord::Hard) => Self::Hard,
        }
    }
}

impl From<LimitMode> for SavedLimit {
    fn from(limit: LimitMode) -> Self {
        match limit {
            LimitMode::Clean => Self::Word(LimitWord::Clean),
            LimitMode::Upto(hardness) => Self::Hardness(hardness),
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Sound {
    pub bands: Vec<Band>,
    pub volume_db: f64,
    pub depth: Depth,
    pub limit: LimitMode,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, thiserror::Error)]
pub enum SoundError {
    #[error("too many bands: {0}, the limit is {MAX_BANDS}")]
    TooManyBands(usize),
    #[error("{0} is not a number")]
    NotFinite(&'static str),
}

/// A `Sound` whose every value is finite and in range. `Copy` and fixed-size, so handing it to
/// the audio thread never allocates or frees there.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Program {
    bands: [Band; MAX_BANDS],
    len: usize,
    volume_db: f64,
    depth: Depth,
    limit: LimitMode,
    bypass: bool,
}

const NEUTRAL: Band = Band { kind: BandKind::Bell, freq: 1000.0, gain_db: 0.0, q: 1.0 };

impl Program {
    /// Sound passes through unchanged, with the same delay as processed sound.
    pub fn neutral() -> Self {
        Self {
            bands: [NEUTRAL; MAX_BANDS],
            len: 0,
            volume_db: 0.0,
            depth: Depth::default(),
            limit: LimitMode::Clean,
            bypass: false,
        }
    }

    /// Same settings, but the listener hears the original.
    pub fn with_bypass(mut self, bypass: bool) -> Self {
        self.bypass = bypass;
        self
    }

    pub fn bands(&self) -> &[Band] {
        &self.bands[..self.len]
    }
    pub fn volume_db(&self) -> f64 {
        self.volume_db
    }
    pub fn depth(&self) -> Depth {
        self.depth
    }
    pub fn limit(&self) -> LimitMode {
        self.limit
    }
    pub fn bypass(&self) -> bool {
        self.bypass
    }
}

fn within(value: f64, (low, high): (f64, f64), what: &'static str) -> Result<f64, SoundError> {
    if value.is_finite() { Ok(value.clamp(low, high)) } else { Err(SoundError::NotFinite(what)) }
}

impl TryFrom<&Sound> for Program {
    type Error = SoundError;

    /// Out-of-range numbers are pulled to the nearest limit; NaN, infinity and excess bands are errors.
    fn try_from(sound: &Sound) -> Result<Self, SoundError> {
        if sound.bands.len() > MAX_BANDS {
            return Err(SoundError::TooManyBands(sound.bands.len()));
        }
        let mut program = Self::neutral();
        for (slot, band) in program.bands.iter_mut().zip(&sound.bands) {
            *slot = Band {
                kind: band.kind,
                freq: within(band.freq, FREQ_RANGE, "band frequency")?,
                gain_db: within(band.gain_db, GAIN_RANGE, "band gain")?,
                q: within(band.q, Q_RANGE, "band width")?,
            };
        }
        program.len = sound.bands.len();
        program.volume_db = within(sound.volume_db, VOLUME_RANGE, "volume")?;
        program.limit = match sound.limit {
            LimitMode::Clean => LimitMode::Clean,
            LimitMode::Upto(hardness) => LimitMode::Upto(within(hardness, (0.0, 1.0), "limit")?),
        };
        let d = sound.depth;
        let unit = (0.0, 1.0);
        program.depth = Depth {
            weight: within(d.weight, unit, "weight")?,
            punch: within(d.punch, unit, "punch")?,
            density: within(d.density, unit, "density")?,
            stage: within(d.stage, unit, "stage")?,
            air: within(d.air, unit, "air")?,
        };
        Ok(program)
    }
}
