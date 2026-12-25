// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
//! Playing thread: processes the recorded sound and sends it to the output device.

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};

use feneq_dsp::{Processor, Program};
use rtrb::Consumer;
use wasapi::{AudioClient, AudioRenderClient, DeviceEnumerator, Direction, Handle, StreamMode};

use crate::Sample;
use crate::bridge::Bridge;
use crate::capture::{FRAME_BYTES, format};
use crate::error::{EngineError, Result};
use crate::tap::Tap;
use crate::thread::Priority;

/// Numbers shared with the control side without locks.
#[derive(Default)]
pub(crate) struct Live {
    /// Volume the user gave the application in the Windows mixer (f32 bits).
    pub user_volume: AtomicU32,
    /// Loudest sample before the limiter since the last reading (f32 bits).
    pub loudest: AtomicU32,
    pub starved: AtomicU64,
    /// Something other than silence was recorded since the last check.
    pub recorded: AtomicBool,
    /// What the listener hears, before the volume of the Windows mixer.
    pub tap: Tap,
}

impl Live {
    pub fn set_user_volume(&self, volume: f32) {
        self.user_volume.store(volume.to_bits(), Ordering::Relaxed);
    }
    fn heard(&self, level: f32) {
        // Bits of non-negative floats sort like the floats themselves.
        self.loudest.fetch_max(level.max(0.0).to_bits(), Ordering::Relaxed);
    }
}

pub(crate) struct Render {
    client: AudioClient,
    writer: AudioRenderClient,
    event: Handle,
    pub sample_rate: usize,
    /// Frames Windows takes at a time.
    pub period: usize,
}

impl Render {
    pub fn open(device: &str) -> Result<Self> {
        let device = DeviceEnumerator::new()?.get_device(device)?;
        let mut client = device.get_iaudioclient()?;
        let sample_rate = client.get_mixformat()?.get_samplespersec() as usize;
        let (period_hns, _) = client.get_device_period()?;
        let mode = StreamMode::EventsShared { autoconvert: true, buffer_duration_hns: period_hns * 4 };
        client.initialize_client(&format(sample_rate), Direction::Render, mode, None)?;
        let event = client.set_get_eventhandle()?;
        let writer = client.get_audiorenderclient()?;
        let period = (period_hns as usize * sample_rate).div_ceil(10_000_000);
        Ok(Self { client, writer, event, sample_rate, period })
    }

    pub fn run(self, mut processor: Processor, mut source: Consumer<Sample>, mut programs: Consumer<Program>, live: &Arc<Live>, stop: &AtomicBool) -> Result<()> {
        let _priority = Priority::raise();
        live.tap.set_rate(self.sample_rate);
        let mut bridge = Bridge::new(self.period);
        let mut frames: Vec<Sample> = Vec::with_capacity(self.period * 4);
        let mut bytes: Vec<u8> = Vec::with_capacity(self.period * 4 * FRAME_BYTES);
        let mut volume = 0.0f32;
        let mut missed = 0;
        self.client.start_stream()?;
        loop {
            let stopping = stop.load(Ordering::Acquire);
            while let Ok(program) = programs.pop() {
                processor.set(&program);
            }
            // Two periods in the device survive one late wake-up; more would only add delay.
            let queued = self.client.get_current_padding()? as usize;
            let room = self.client.get_available_space_in_frames()? as usize;
            frames.clear();
            frames.resize((self.period * 2).saturating_sub(queued).min(room), [0.0; 2]);
            bridge.read(&mut source, &mut frames);
            live.starved.store(bridge.starved, Ordering::Relaxed);
            live.heard(processor.process(&mut frames).before_limit as f32);
            live.tap.write(&frames);

            let target = if stopping { 0.0 } else { f32::from_bits(live.user_volume.load(Ordering::Relaxed)).clamp(0.0, 1.0) };
            let step = (target - volume) / frames.len().max(1) as f32;
            bytes.clear();
            for sample in &frames {
                volume += step;
                bytes.extend(sample.map(|v| (v * volume).to_le_bytes()).as_flattened());
            }
            if !frames.is_empty() {
                volume = target;
            }
            self.writer.write_to_device(&bytes, None)?;
            if stopping && volume == 0.0 {
                // Let the fade-out reach the speakers.
                std::thread::sleep(std::time::Duration::from_millis(25));
                self.client.stop_stream()?;
                return Ok(());
            }
            missed = if self.event.wait_for_event(100).is_ok() { 0 } else { missed + 1 };
            if missed >= 10 {
                return Err(EngineError::DeviceStalled);
            }
        }
    }
}
