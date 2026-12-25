// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
//! Carries sound from the recording thread to the playing thread, whose packets never line up.

use rtrb::Consumer;

use crate::Sample;

const SLIP_LEN: u32 = 1024;
const FADE_FRAMES: f32 = 256.0;

/// Reads with a safety reserve. If the reserve creeps away from its size, speeds up or slows down by
/// 0.1 % for a moment (under 2 cents, inaudible); otherwise samples pass through untouched.
pub(crate) struct Bridge {
    reserve: usize,
    average: f64,
    playing: bool,
    fade: f32,
    window: [Sample; 4],
    /// Position between window[1] and window[2], in 1/SLIP_LEN of a sample.
    phase: u32,
    slip: Slip,
    /// Last sample played. Fades from here when the sound runs out.
    tail: Sample,
    /// Times the sound ran out: a gap if the application was playing, normal if it paused.
    pub starved: u64,
}

#[derive(Clone, Copy, PartialEq)]
enum Slip {
    None,
    Faster(u32),
    Slower(u32),
}

impl Bridge {
    pub fn new(reserve: usize) -> Self {
        Self { reserve, average: 0.0, playing: false, fade: 0.0, window: [[0.0; 2]; 4], phase: 0, slip: Slip::None, tail: [0.0; 2], starved: 0 }
    }

    pub fn read(&mut self, source: &mut Consumer<Sample>, out: &mut [Sample]) {
        if out.is_empty() {
            return;
        }
        let mut ready = source.slots();
        let normal = out.len() + self.reserve;
        if !self.playing {
            if ready < normal {
                self.fade_away(out);
                return;
            }
            self.restart(normal);
        }
        if ready > normal + self.reserve * 4 {
            // The player was stalled. Skipping beats playing late from now on.
            for _ in 0..ready - normal {
                let _ = source.pop();
            }
            self.restart(normal);
        }
        if ready > normal + self.reserve / 2 && self.window == [[0.0; 2]; 4] {
            // Nobody hears it when silence gets shorter, so extra delay goes at once.
            while ready > normal && source.peek().is_ok_and(|next| *next == [0.0; 2]) {
                let _ = source.pop();
                ready -= 1;
            }
            self.average = ready as f64;
        }
        self.average += (ready.min(normal + self.reserve * 4) as f64 - self.average) * 0.02;
        self.choose_slip(normal as f64);

        for i in 0..out.len() {
            let Some(sample) = self.next(source) else {
                self.starved += 1;
                self.playing = false;
                self.fade_away(&mut out[i..]);
                return;
            };
            self.fade = (self.fade + 1.0 / FADE_FRAMES).min(1.0);
            self.tail = sample.map(|v| v * self.fade);
            out[i] = self.tail;
        }
    }

    /// Continues from the last sample down to silence instead of cutting off.
    fn fade_away(&mut self, out: &mut [Sample]) {
        for sample in out {
            self.tail = self.tail.map(|v| if v.abs() < 1e-6 { 0.0 } else { v * 0.97 });
            *sample = self.tail;
        }
    }

    fn restart(&mut self, normal: usize) {
        self.playing = true;
        self.fade = 0.0;
        self.average = normal as f64;
        self.window = [[0.0; 2]; 4];
        self.phase = 0;
        self.slip = Slip::None;
    }

    fn choose_slip(&mut self, normal: f64) {
        if self.slip != Slip::None {
            return;
        }
        let off = self.average - normal;
        let tolerance = self.reserve as f64 * 0.6;
        if off > tolerance {
            self.slip = Slip::Faster(SLIP_LEN);
        } else if off < -tolerance {
            self.slip = Slip::Slower(SLIP_LEN);
        }
    }

    fn next(&mut self, source: &mut Consumer<Sample>) -> Option<Sample> {
        let step = match &mut self.slip {
            Slip::None => SLIP_LEN,
            Slip::Faster(left) => {
                *left -= 1;
                SLIP_LEN + 1
            }
            Slip::Slower(left) => {
                *left -= 1;
                SLIP_LEN - 1
            }
        };
        if matches!(self.slip, Slip::Faster(0) | Slip::Slower(0)) {
            self.slip = Slip::None;
        }
        let out = if self.phase == 0 { self.window[1] } else { between(&self.window, self.phase as f32 / SLIP_LEN as f32) };
        self.phase += step;
        while self.phase >= SLIP_LEN {
            self.phase -= SLIP_LEN;
            self.window.rotate_left(1);
            self.window[3] = source.pop().ok()?;
        }
        Some(out)
    }
}

/// Cubic Hermite interpolation between the two middle samples.
fn between(w: &[Sample; 4], t: f32) -> Sample {
    std::array::from_fn(|ch| {
        let [a, b, c, d] = w.map(|s| s[ch]);
        let slope_b = (c - a) / 2.0;
        let slope_c = (d - b) / 2.0;
        let k2 = 3.0 * (c - b) - 2.0 * slope_b - slope_c;
        let k3 = 2.0 * (b - c) + slope_b + slope_c;
        ((k3 * t + k2) * t + slope_b) * t + b
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use rtrb::RingBuffer;

    const P: usize = 448;

    fn tone(i: usize) -> Sample {
        [((i as f64 * 0.05).sin() * 0.5) as f32; 2]
    }

    #[test]
    fn passes_samples_through_untouched() {
        let (mut tx, mut rx) = RingBuffer::new(P * 8);
        let mut bridge = Bridge::new(P);
        let (mut sent, mut got) = (0, vec![]);
        for _ in 0..50 {
            for _ in 0..P {
                tx.push(tone(sent)).unwrap();
                sent += 1;
            }
            let mut out = [[0.0; 2]; P];
            bridge.read(&mut rx, &mut out);
            got.extend(out);
        }
        assert_eq!(bridge.starved, 0);
        let start = got.iter().position(|s| *s != [0.0; 2]).unwrap() + 600;
        let first = (0..sent).find(|&i| tone(i) == got[start] && tone(i + 1) == got[start + 1]).unwrap();
        assert!((0..5000).all(|k| got[start + k] == tone(first + k)));
    }

    /// Records `rate` times as fast as it plays; returns the largest fill and the roughest corner heard.
    fn drift(rate: f64) -> (usize, f32, u64) {
        let (mut tx, mut rx) = RingBuffer::new(P * 16);
        let mut bridge = Bridge::new(P);
        let (mut sent, mut owed, mut fullest, mut got) = (0, 0.0, 0, vec![]);
        for _ in 0..12_000 {
            owed += P as f64 * rate;
            while owed >= 1.0 {
                tx.push(tone(sent)).expect("ring overflow");
                sent += 1;
                owed -= 1.0;
            }
            fullest = fullest.max(rx.slots());
            let mut out = [[0.0; 2]; P];
            bridge.read(&mut rx, &mut out);
            got.extend(out);
        }
        let corner = got[P * 4..].windows(3).map(|w| (w[2][0] - 2.0 * w[1][0] + w[0][0]).abs()).fold(0.0, f32::max);
        (fullest, corner, bridge.starved)
    }

    #[test]
    fn follows_clock_drift_without_gaps_or_clicks() {
        for rate in [1.0002, 0.9998] {
            let (fullest, corner, starved) = drift(rate);
            // Without correction it would reach 1971.
            assert!(fullest < P * 3, "{rate}: fill {fullest}");
            assert_eq!(starved, 0, "{rate}");
            // A clean tone of this pitch has a curvature of 0.5 * 0.05^2.
            assert!(corner < 0.00125 * 1.5, "{rate}: corner {corner}");
        }
    }

    #[test]
    fn a_pause_fades_out_and_playback_resumes() {
        let (mut tx, mut rx) = RingBuffer::new(P * 8);
        let mut bridge = Bridge::new(P);
        let mut out = [[0.0; 2]; P];
        let feed = |tx: &mut rtrb::Producer<Sample>, n: usize| (0..n).for_each(|_| tx.push([0.5; 2]).unwrap());
        feed(&mut tx, P * 3);
        let mut heard = vec![];
        for _ in 0..6 {
            bridge.read(&mut rx, &mut out);
            heard.extend(out);
        }
        assert_eq!(bridge.starved, 1);
        // The sound ends exactly between two requests or inside one; neither may cut it off.
        assert!(heard[P..].windows(2).all(|w| (w[1][0] - w[0][0]).abs() < 0.02));
        assert!(out.iter().all(|s| *s == [0.0; 2]));
        feed(&mut tx, P * 3);
        bridge.read(&mut rx, &mut out);
        bridge.read(&mut rx, &mut out);
        assert_eq!(out[P - 10], [0.5; 2]);
    }

    #[test]
    fn a_long_stall_does_not_add_permanent_delay() {
        let (mut tx, mut rx) = RingBuffer::new(P * 64);
        let mut bridge = Bridge::new(P);
        (0..P * 40).for_each(|i| tx.push(tone(i)).unwrap());
        bridge.read(&mut rx, &mut [[0.0; 2]; P]);
        assert!(rx.slots() <= P * 2);
    }

    /// After a pause the sound must come neither late nor speeded up for the next ten seconds.
    #[test]
    fn delay_gathered_during_silence_is_dropped_before_the_sound_returns() {
        let (mut tx, mut rx) = RingBuffer::new(P * 16);
        let mut bridge = Bridge::new(P);
        let mut out = [[0.0; 2]; P];
        (0..P * 5).for_each(|_| tx.push([0.0; 2]).unwrap());
        for i in 0..40 {
            (0..P).for_each(|k| tx.push(if i < 10 { [0.0; 2] } else { tone(i * P + k) }).unwrap());
            bridge.read(&mut rx, &mut out);
        }
        assert!(rx.slots() <= P * 3 / 2, "{}", rx.slots());
        assert_eq!(bridge.starved, 0);
        let first = (0..41 * P).find(|&i| tone(i) == out[0] && tone(i + 1) == out[1]).unwrap();
        assert!((0..P).all(|k| out[k] == tone(first + k)));
    }

    /// Windows hands over 10 ms at a time, but asks for anything from nothing to two periods.
    #[test]
    fn uneven_requests_lose_nothing() {
        let (mut tx, mut rx) = RingBuffer::new(P * 16);
        let mut bridge = Bridge::new(P);
        let (mut sent, mut asked, mut dice, mut got) = (0, 0, 1u32, vec![]);
        for _ in 0..4000 {
            (0..P).for_each(|_| {
                tx.push(tone(sent)).unwrap();
                sent += 1;
            });
            dice = dice.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            // Never more than half a period ahead of what has been recorded.
            let size = (dice >> 16) as usize % (P * 2 + 1);
            let size = size.min((sent + P / 2).saturating_sub(asked)).max((sent - P / 2).saturating_sub(asked).min(P * 2));
            asked += size;
            let mut out = vec![[0.0; 2]; size];
            bridge.read(&mut rx, &mut out);
            got.extend(out);
        }
        assert_eq!(bridge.starved, 0);
        let corner = got[P * 4..].windows(3).map(|w| (w[2][0] - 2.0 * w[1][0] + w[0][0]).abs()).fold(0.0, f32::max);
        assert!(corner < 0.00125 * 1.5, "{corner}");
    }

    #[test]
    fn an_empty_request_is_harmless() {
        let (_tx, mut rx) = RingBuffer::new(8);
        Bridge::new(P).read(&mut rx, &mut []);
    }
}
