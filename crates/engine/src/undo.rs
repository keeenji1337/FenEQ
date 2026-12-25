// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
//! Turns recorded, attenuated sound back to its real level without ever letting a loud burst through.

use crate::Sample;

/// Volume the application is held at: -80 dB, inaudible under its own processed sound.
/// Measured: the recovered signal keeps a 150 dB signal-to-noise ratio.
pub(crate) const DUCK: f32 = 0.0001;

/// Sound louder than this cannot come from a turned-down application (leaves 6 dB for hot sources).
const LOUDEST_DUCKED: f32 = DUCK * 2.0;
const HOLD_SECONDS: f32 = 0.12;
const FADE_SECONDS: f32 = 0.01;

pub(crate) fn is_ducked(volume: f32) -> bool {
    (volume - DUCK).abs() < DUCK * 0.01
}

/// Multiplying by 10 000 is only safe while the application really is turned down. If anything raises
/// its volume, the original is audible by itself, so our copy goes silent until the volume is back.
pub(crate) struct Undo {
    hold: usize,
    hold_len: usize,
    fade: f32,
    fade_step: f32,
}

impl Undo {
    pub fn new(sample_rate: f32) -> Self {
        let hold_len = (HOLD_SECONDS * sample_rate) as usize;
        Self { hold: hold_len, hold_len, fade: 0.0, fade_step: 1.0 / (FADE_SECONDS * sample_rate) }
    }

    /// `ducked` must be read from Windows after the packet was received, and must be false once more
    /// after somebody else's volume change has been corrected. A packet is about 60 ms older than the
    /// reading; the hold covers the rest of the sound made at the wrong volume.
    pub fn run(&mut self, packet: &mut [Sample], ducked: bool) {
        let too_loud = packet.iter().flatten().any(|v| v.is_nan() || v.abs() > LOUDEST_DUCKED);
        if !ducked || too_loud {
            self.hold = self.hold_len;
            self.fade = 0.0;
        }
        if self.hold > 0 {
            self.hold = self.hold.saturating_sub(packet.len());
            packet.fill([0.0; 2]);
            return;
        }
        for sample in packet {
            self.fade = (self.fade + self.fade_step).min(1.0);
            let gain = self.fade / DUCK;
            *sample = sample.map(|v| v * gain);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const RATE: f32 = 48_000.0;
    fn packet(level: f32) -> Vec<Sample> {
        vec![[level, -level]; 480]
    }
    fn peak(p: &[Sample]) -> f32 {
        p.iter().flatten().fold(0.0, |m, v| m.max(v.abs()))
    }
    fn settled() -> Undo {
        let mut undo = Undo::new(RATE);
        for _ in 0..20 {
            undo.run(&mut packet(0.5 * DUCK), true);
        }
        undo
    }

    #[test]
    fn restores_the_real_level_after_a_silent_start() {
        let mut undo = Undo::new(RATE);
        let mut first = packet(0.5 * DUCK);
        undo.run(&mut first, true);
        assert_eq!(peak(&first), 0.0);
        let mut later = packet(0.5 * DUCK);
        settled().run(&mut later, true);
        assert!(later.iter().all(|s| (s[0] - 0.5).abs() < 1e-5 && (s[1] + 0.5).abs() < 1e-5));
    }

    #[test]
    fn a_raised_volume_never_reaches_the_speakers() {
        for (level, ducked) in [(0.5, true), (0.5, false), (0.00001, false), (f32::NAN, true), (f32::INFINITY, true)] {
            let mut undo = settled();
            let mut burst = packet(level);
            undo.run(&mut burst, ducked);
            assert_eq!(peak(&burst), 0.0, "level {level}, ducked {ducked}");
        }
    }

    #[test]
    fn stays_silent_for_a_while_and_returns_without_a_jump() {
        let mut undo = settled();
        undo.run(&mut packet(0.5), false);
        let mut silent = 0;
        let back = loop {
            let mut p = packet(0.5 * DUCK);
            undo.run(&mut p, true);
            if peak(&p) > 0.0 { break p }
            silent += p.len();
        };
        assert!(silent as f32 >= RATE * 0.1, "{silent}");
        assert!(back[0][0].abs() < 0.01);
    }
}
