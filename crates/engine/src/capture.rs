// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
//! Records the sound of one process tree.

use std::sync::atomic::{AtomicBool, Ordering};

use wasapi::{AudioCaptureClient, AudioClient, Direction, Handle, SampleType, StreamMode, WaveFormat};

use crate::Sample;
use crate::error::Result;

pub(crate) const FRAME_BYTES: usize = 8;

pub(crate) fn format(sample_rate: usize) -> WaveFormat {
    WaveFormat::new(32, 32, SampleType::Float, sample_rate, 2, None)
}

pub(crate) struct Capture {
    client: AudioClient,
    reader: AudioCaptureClient,
    event: Handle,
}

impl Capture {
    /// `sample_rate` must be the native rate of the output: Windows' own resampler costs 95 dB of quality.
    pub fn open(root_pid: u32, sample_rate: usize) -> Result<Self> {
        let mut client = AudioClient::new_application_loopback_client(root_pid, true)?;
        let mode = StreamMode::EventsShared { autoconvert: true, buffer_duration_hns: 0 };
        client.initialize_client(&format(sample_rate), Direction::Capture, mode, None)?;
        let event = client.set_get_eventhandle()?;
        let reader = client.get_audiocaptureclient()?;
        Ok(Self { client, reader, event })
    }

    /// Hands every packet to `sink` as soon as it arrives.
    pub fn run(self, stop: &AtomicBool, mut sink: impl FnMut(&mut [Sample])) -> Result<()> {
        let mut bytes = vec![];
        let mut packet: Vec<Sample> = vec![];
        self.client.start_stream()?;
        while !stop.load(Ordering::Acquire) {
            // A silent application sends nothing, so running out of time here is normal.
            let _ = self.event.wait_for_event(100);
            while let Some(frames) = self.reader.get_next_packet_size()?.filter(|n| *n > 0) {
                bytes.resize(frames as usize * FRAME_BYTES, 0);
                let (read, info) = self.reader.read_from_device(&mut bytes)?;
                packet.clear();
                packet.extend(bytes[..read as usize * FRAME_BYTES].as_chunks::<4>().0.as_chunks::<2>().0.iter().map(|pair| {
                    if info.flags.silent { [0.0; 2] } else { pair.map(f32::from_le_bytes) }
                }));
                sink(&mut packet);
            }
        }
        self.client.stop_stream()?;
        Ok(())
    }
}
