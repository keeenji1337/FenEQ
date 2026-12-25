// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
//! Pictures of programs, the same ones Windows shows in the Start menu, as addresses a page can draw.

use std::os::windows::ffi::OsStrExt;
use std::path::{Path, PathBuf};
use std::thread::sleep;
use std::time::{Duration, Instant};

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use windows::Win32::Foundation::SIZE;
use windows::Win32::Graphics::Gdi::{BI_RGB, BITMAP, BITMAPINFO, BITMAPINFOHEADER, DIB_RGB_COLORS, DeleteObject, GetDC, GetDIBits, GetObjectW, HBITMAP, ReleaseDC};
use windows::Win32::System::Com::{COINIT_APARTMENTTHREADED, CoInitializeEx, CoUninitialize};
use windows::Win32::UI::Shell::{IShellItemImageFactory, SHCreateItemFromParsingName, SIIGBF_ICONONLY};
use windows::core::{HRESULT, PCWSTR};

/// Twice as large as it is drawn, for screens with small pixels.
const SIDE: i32 = 96;
/// Pictures of sites come from the browser at 64 pixels; a hundred kilobytes is far beyond any of them.
const LARGEST: usize = 100_000;
/// Windows reads a program it has not drawn before on the side, and says "not yet" until it is done.
const NOT_YET: HRESULT = HRESULT(0x8000_000A_u32 as i32);
const PATIENCE: Duration = Duration::from_secs(3);
const PNG: &[u8] = b"\x89PNG\r\n\x1a\n";

fn address(png: &str) -> String {
    format!("data:image/png;base64,{png}")
}

/// A picture sent by the extension, if it is one.
pub fn of_site(data: &str) -> Option<String> {
    let picture = data.len() <= LARGEST && STANDARD.decode(data).is_ok_and(|bytes| bytes.starts_with(PNG));
    picture.then(|| address(data))
}

/// The shell wants a thread of its own kind, which the threads of the window's toolkit are not.
pub fn of_program(path: PathBuf) -> Result<String, String> {
    let draw = move || {
        unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) }.ok().map_err(|e| e.to_string())?;
        let picture = pixels(&path).map_err(|e| e.to_string());
        unsafe { CoUninitialize() };
        let (width, height, rgba) = picture?;
        Ok(address(&STANDARD.encode(encode(width, height, &rgba)?)))
    };
    let thread = std::thread::Builder::new().name("feneq-icon".into()).spawn(draw).map_err(|e| e.to_string())?;
    thread.join().map_err(|_| "drawing crashed".to_owned())?
}

fn encode(width: u32, height: u32, rgba: &[u8]) -> Result<Vec<u8>, String> {
    let mut out = vec![];
    let mut encoder = png::Encoder::new(&mut out, width, height);
    encoder.set_color(png::ColorType::Rgba);
    let mut writer = encoder.write_header().map_err(|e| e.to_string())?;
    writer.write_image_data(rgba).map_err(|e| e.to_string())?;
    writer.finish().map_err(|e| e.to_string())?;
    Ok(out)
}

struct Bitmap(HBITMAP);

impl Drop for Bitmap {
    fn drop(&mut self) {
        let _ = unsafe { DeleteObject(self.0.into()) };
    }
}

fn pixels(path: &Path) -> windows::core::Result<(u32, u32, Vec<u8>)> {
    let path: Vec<u16> = path.as_os_str().encode_wide().chain([0]).collect();
    unsafe {
        let item: IShellItemImageFactory = SHCreateItemFromParsingName(PCWSTR(path.as_ptr()), None)?;
        let start = Instant::now();
        let bitmap = loop {
            match item.GetImage(SIZE { cx: SIDE, cy: SIDE }, SIIGBF_ICONONLY) {
                Err(e) if e.code() == NOT_YET && start.elapsed() < PATIENCE => sleep(Duration::from_millis(40)),
                other => break Bitmap(other?),
            }
        };
        let mut about = BITMAP::default();
        GetObjectW(bitmap.0.into(), size_of::<BITMAP>() as i32, Some((&raw mut about).cast()));
        let (width, height) = (about.bmWidth, about.bmHeight.abs());
        let mut bytes = vec![0u8; (width * height * 4) as usize];
        // A negative height asks for the top row first.
        let header = BITMAPINFOHEADER { biSize: size_of::<BITMAPINFOHEADER>() as u32, biWidth: width, biHeight: -height, biPlanes: 1, biBitCount: 32, biCompression: BI_RGB.0, ..Default::default() };
        let mut info = BITMAPINFO { bmiHeader: header, ..Default::default() };
        let screen = GetDC(None);
        let rows = GetDIBits(screen, bitmap.0, 0, height as u32, Some(bytes.as_mut_ptr().cast()), &mut info, DIB_RGB_COLORS);
        ReleaseDC(None, screen);
        if rows == 0 || bytes.is_empty() {
            return Err(windows::core::Error::from_thread());
        }
        straighten(&mut bytes);
        Ok((width as u32, height as u32, bytes))
    }
}

/// Windows keeps blue first and colours already multiplied by opacity; a PNG has it the other way.
fn straighten(pixels: &mut [u8]) {
    // Icons from the last century know nothing about opacity.
    let opaque = pixels.as_chunks::<4>().0.iter().all(|p| p[3] == 0);
    for pixel in pixels.as_chunks_mut::<4>().0 {
        let [b, g, r, a] = *pixel;
        let a = if opaque { 255 } else { a };
        let full = |v: u8| if a == 0 { 0 } else { (u32::from(v) * 255 / u32::from(a)).min(255) as u8 };
        *pixel = [full(r), full(g), full(b), a];
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn draws_the_icon_of_a_program() {
        let explorer = PathBuf::from(std::env::var_os("WINDIR").unwrap()).join("explorer.exe");
        let address = of_program(explorer).unwrap();
        let png = STANDARD.decode(address.strip_prefix("data:image/png;base64,").unwrap()).unwrap();
        let mut reader = png::Decoder::new(std::io::Cursor::new(png)).read_info().unwrap();
        let mut rgba = vec![0; reader.output_buffer_size().unwrap()];
        let info = reader.next_frame(&mut rgba).unwrap();
        assert_eq!((info.width, info.height), (SIDE as u32, SIDE as u32));
        let pixels = rgba.as_chunks::<4>().0;
        let solid = pixels.iter().filter(|p| p[3] > 200).count();
        assert!(solid > pixels.len() / 5 && solid < pixels.len(), "{solid} solid pixels of {}", pixels.len());
        // A yellow folder: with blue and red mixed up it would be a blue one.
        let sum = |i: usize| pixels.iter().filter(|p| p[3] > 200).map(|p| u64::from(p[i])).sum::<u64>();
        assert!(sum(0) > sum(2), "red {} blue {}", sum(0), sum(2));
    }

    /// A program nobody has drawn yet: a copy under a new name every time.
    #[test]
    fn waits_for_an_icon_windows_has_not_seen_before() {
        let copy = std::env::temp_dir().join(format!("fnq-icon-{}.exe", std::process::id()));
        std::fs::copy(PathBuf::from(std::env::var_os("WINDIR").unwrap()).join("notepad.exe"), &copy).unwrap();
        let icon = of_program(copy.clone());
        std::fs::remove_file(copy).unwrap();
        assert!(icon.is_ok(), "{icon:?}");
    }

    #[test]
    fn a_missing_program_is_an_error_and_not_a_crash() {
        assert!(of_program("Z:\\missing.exe".into()).is_err());
    }

    #[test]
    fn colours_come_back_from_under_opacity() {
        let mut half = [0, 64, 128, 128, 9, 9, 9, 0];
        straighten(&mut half);
        assert_eq!(half, [255, 127, 0, 128, 0, 0, 0, 0]);
        let mut old = [1, 2, 3, 0];
        straighten(&mut old);
        assert_eq!(old, [3, 2, 1, 255]);
    }

    #[test]
    fn only_a_picture_is_taken_for_a_picture() {
        let png = STANDARD.encode([PNG, b"rest"].concat());
        assert_eq!(of_site(&png), Some(format!("data:image/png;base64,{png}")));
        assert_eq!(of_site(&STANDARD.encode("<svg onload=alert(1)>")), None);
        assert_eq!(of_site("\"><script>"), None);
        assert_eq!(of_site(""), None);
        assert_eq!(of_site(&STANDARD.encode([PNG, &[0; LARGEST]].concat())), None);
    }
}
