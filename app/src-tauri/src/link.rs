// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
//! The way messages travel: extension <-> small process started by the browser <-> this program.
//! Both halves use the browser's own format, a length and then JSON.

use std::io;
use std::path::Path;

use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};

/// Follows from the `key` in the extension's manifest.
pub const EXTENSION: &str = "chrome-extension://domppnodmmmfmfhoodkbgcchemfanhca/";

/// The browser refuses anything longer from us, and nothing we receive comes near it.
const LONGEST: usize = 1 << 20;

/// Each data folder has a pipe of its own, so that tests do not meet the installed program.
pub fn pipe(dir: &Path) -> String {
    // FNV-1a: the name has to be the same in two processes, which the standard hasher does not promise.
    let hash = dir.to_string_lossy().to_lowercase().bytes().fold(0xcbf2_9ce4_8422_2325_u64, |h, b| (h ^ u64::from(b)).wrapping_mul(0x100_0000_01b3));
    format!(r"\\.\pipe\FenEQ-{hash:016x}")
}

/// Fails with `UnexpectedEof` when the other side is gone.
pub async fn read(from: &mut (impl AsyncRead + Unpin)) -> io::Result<Vec<u8>> {
    let length = from.read_u32_le().await? as usize;
    if length > LONGEST {
        return Err(io::Error::new(io::ErrorKind::InvalidData, format!("a message of {length} bytes")));
    }
    let mut message = vec![0; length];
    from.read_exact(&mut message).await?;
    Ok(message)
}

pub async fn write(to: &mut (impl AsyncWrite + Unpin), message: &[u8]) -> io::Result<()> {
    if message.len() > LONGEST {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, format!("a message of {} bytes", message.len())));
    }
    to.write_u32_le(message.len() as u32).await?;
    to.write_all(message).await?;
    to.flush().await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn wait<T>(work: impl Future<Output = T>) -> T {
        tauri::async_runtime::block_on(work)
    }

    #[test]
    fn messages_come_out_whole_and_in_order() {
        wait(async {
            // Much narrower than a message, so that everything arrives in pieces.
            let (mut a, mut b) = tokio::io::duplex(7);
            let long = vec![b'x'; 5000];
            let sent = long.clone();
            let writer = tokio::spawn(async move {
                for message in [b"{}".as_slice(), b"", &sent] {
                    write(&mut a, message).await.unwrap();
                }
            });
            assert_eq!(read(&mut b).await.unwrap(), b"{}");
            assert_eq!(read(&mut b).await.unwrap(), b"");
            assert_eq!(read(&mut b).await.unwrap(), long);
            assert_eq!(read(&mut b).await.unwrap_err().kind(), io::ErrorKind::UnexpectedEof);
            writer.await.unwrap();
        });
    }

    #[test]
    fn a_senseless_length_is_an_error_and_not_a_lost_gigabyte() {
        wait(async {
            assert_eq!(read(&mut [0xff; 64].as_slice()).await.unwrap_err().kind(), io::ErrorKind::InvalidData);
            assert_eq!(write(&mut Vec::new(), &vec![0; LONGEST + 1]).await.unwrap_err().kind(), io::ErrorKind::InvalidInput);
        });
    }

    #[test]
    fn folders_do_not_share_a_pipe() {
        assert_eq!(pipe(Path::new(r"C:\Users\A")), pipe(Path::new(r"c:\users\a")));
        assert_ne!(pipe(Path::new(r"C:\Users\A")), pipe(Path::new(r"C:\Users\B")));
    }
}
