// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
//! The sound core for the browser extension. The page's audio thread writes samples and settings into
//! two buffers here and calls `process` and `apply`. No bindings generator: the interface is five numbers.

use std::cell::RefCell;

use feneq_dsp::{Processor, Program, Sound};

/// Web Audio works in blocks of 128; the spare room is for larger blocks in the future.
const FRAMES: usize = 1024;
const TEXT: usize = 64 * 1024;

struct Core {
    processor: Processor,
    program: Program,
    frames: Vec<[f32; 2]>,
    text: Vec<u8>,
}

thread_local! {
    static CORE: RefCell<Option<Core>> = const { RefCell::new(None) };
}

fn with<T>(missing: T, act: impl FnOnce(&mut Core) -> T) -> T {
    CORE.with_borrow_mut(|core| core.as_mut().map_or(missing, act))
}

/// Must be called first. The buffers stay where they are until the next call.
#[unsafe(no_mangle)]
pub extern "C" fn start(sample_rate: f64) {
    let program = Program::neutral();
    let processor = Processor::new(&program, sample_rate);
    let core = Core { processor, program, frames: vec![[0.0; 2]; FRAMES], text: vec![0; TEXT] };
    CORE.set(Some(core));
}

/// Interleaved stereo, `FRAMES` long.
#[unsafe(no_mangle)]
pub extern "C" fn frames() -> *mut [f32; 2] {
    with(std::ptr::null_mut(), |core| core.frames.as_mut_ptr())
}

#[unsafe(no_mangle)]
pub extern "C" fn text() -> *mut u8 {
    with(std::ptr::null_mut(), |core| core.text.as_mut_ptr())
}

/// Takes a sound as JSON from the text buffer. Returns 0 if it makes no sense; the old one stays.
#[unsafe(no_mangle)]
pub extern "C" fn apply(length: usize) -> u32 {
    with(0, |core| {
        let sound = core.text.get(..length).and_then(|json| serde_json::from_slice::<Sound>(json).ok());
        let Some(program) = sound.and_then(|sound| Program::try_from(&sound).ok()) else { return 0 };
        core.program = program.with_bypass(core.program.bypass());
        core.processor.set(&core.program);
        1
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn bypass(on: u32) {
    with((), |core| {
        core.program = core.program.with_bypass(on != 0);
        core.processor.set(&core.program);
    });
}

/// Processes the first `count` frames in place. Returns the loudest sample before the limiter.
#[unsafe(no_mangle)]
pub extern "C" fn process(count: usize) -> f64 {
    with(0.0, |core| {
        let count = count.min(FRAMES);
        core.processor.process(&mut core.frames[..count]).before_limit
    })
}
