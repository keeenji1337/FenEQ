// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
//! What the browser starts for our extension: a go-between without a window. It lives as long as the
//! extension holds the connection, and waits for the program if that is not running.

use std::io::{self, Write};
use std::path::Path;
use std::process::Command;
use std::time::Duration;

use serde::Deserialize;
use tokio::net::windows::named_pipe::{ClientOptions, NamedPipeClient};
use tokio::sync::mpsc::{Receiver, channel};

use crate::link;

const TRY_AGAIN: Duration = Duration::from_millis(500);

#[derive(Deserialize)]
struct Message {
    r#type: String,
}

pub fn run(dir: &Path) -> io::Result<()> {
    let pipe = link::pipe(dir);
    let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build()?;
    let (sender, mut browser) = channel(64);
    // Reading a console stream cannot be interrupted, so it has a thread of its own.
    std::thread::spawn(move || {
        let reading = tokio::runtime::Builder::new_current_thread().build()?;
        reading.block_on(async {
            let mut input = Blocking(io::stdin().lock());
            // Ends when the browser closes its side.
            while let Ok(message) = link::read(&mut input).await {
                if sender.send(message).await.is_err() {
                    break;
                }
            }
        });
        io::Result::Ok(())
    });
    runtime.block_on(async {
        while let Some(program) = wait_for_program(&pipe, &mut browser).await {
            say(br#"{"type":"online"}"#)?;
            let gone = relay(program, &mut browser).await?;
            if gone == Gone::Browser {
                break;
            }
            say(br#"{"type":"offline"}"#)?;
        }
        Ok(())
    })
}

/// `None` when the browser is not interested any more.
async fn wait_for_program(pipe: &str, browser: &mut Receiver<Vec<u8>>) -> Option<NamedPipeClient> {
    loop {
        // Missing and busy look different but mean the same: not yet.
        if let Ok(program) = ClientOptions::new().open(pipe) {
            return Some(program);
        }
        tokio::select! {
            () = tokio::time::sleep(TRY_AGAIN) => {}
            message = browser.recv() => {
                let wants = serde_json::from_slice::<Message>(&message?).is_ok_and(|m| m.r#type == "launch");
                if wants && let Err(error) = launch() {
                    eprintln!("FenEQ was not started: {error}");
                }
            }
        }
    }
}

#[derive(PartialEq)]
enum Gone {
    Browser,
    Program,
}

async fn relay(program: NamedPipeClient, browser: &mut Receiver<Vec<u8>>) -> io::Result<Gone> {
    let (mut from_program, mut to_program) = tokio::io::split(program);
    let up = async {
        while let Some(message) = browser.recv().await {
            if link::write(&mut to_program, &message).await.is_err() {
                return Gone::Program;
            }
        }
        Gone::Browser
    };
    let down = async {
        while let Ok(message) = link::read(&mut from_program).await {
            say(&message)?;
        }
        Ok(Gone::Program)
    };
    tokio::select! {
        gone = up => Ok(gone),
        gone = down => gone,
    }
}

fn say(message: &[u8]) -> io::Result<()> {
    let mut out = io::stdout().lock();
    out.write_all(&(message.len() as u32).to_le_bytes())?;
    out.write_all(message)?;
    out.flush()
}

/// Through the shell: a direct child would hold the browser's streams and could be closed together with us.
fn launch() -> io::Result<()> {
    Command::new("explorer.exe").arg(std::env::current_exe()?).spawn().map(drop)
}

/// Lets a blocking stream be read by the same code as a pipe.
struct Blocking<R>(R);

impl<R: io::Read + Unpin> tokio::io::AsyncRead for Blocking<R> {
    fn poll_read(mut self: std::pin::Pin<&mut Self>, _: &mut std::task::Context<'_>, buffer: &mut tokio::io::ReadBuf<'_>) -> std::task::Poll<io::Result<()>> {
        let read = self.0.read(buffer.initialize_unfilled())?;
        buffer.advance(read);
        std::task::Poll::Ready(Ok(()))
    }
}
