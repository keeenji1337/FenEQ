<p align="center"><img src="docs/banner.en.png" alt="FenEQ. Its own sound for every program" width="100%"></p>

<p align="center"><a href="https://github.com/keeenji1337/FenEQ/releases/latest/download/FenEQ-setup.exe"><img src="docs/download.en.png" alt="Download for Windows" height="60"></a></p>

<p align="center">Free.<br>Open source.<br>No ads, no account.</p>

<p align="center"><a href="README.md">На русском</a></p>

FenEQ is an equalizer for Windows. Every program is set up separately: you can add bass to Spotify, make voices in Discord clearer and leave a game as it is.

<p align="center"><img src="docs/demo.webp" alt="The FenEQ window" width="100%"></p>

## Features

- **Equalizer.** Up to 32 points on the graph, which also shows what is playing right now.
- **Bass.** Depth, punch and how well the bass is heard on small speakers are set separately.
- **Stereo and treble.** The sound can be made wider and brighter.
- **Browser tabs.** YouTube and Twitch in the same browser can have different settings.
- **Presets.** Four with bass are built in. You can also save a setting you like and use it for another program.
- **Comparison.** The «Как было» button plays the original sound.

## Installation

1. Download [FenEQ-setup.exe](https://github.com/keeenji1337/FenEQ/releases/latest/download/FenEQ-setup.exe) and run it.
2. Play some music or a video. The program appears in the list on the left.
3. Choose it and press «Включить» (Turn on).

If Windows says that the publisher is unknown, press "More info", then "Run anyway". FenEQ has no paid digital signature.

FenEQ tells you about new versions and updates itself when you press the button.

## Good to know

- Windows 10 (version 2004 or later) or Windows 11 is required.
- The program is in Russian only.
- Processed sound is about 60 ms late. You will not notice it in music and videos, but it gets in the way in shooters. It is better to leave games unprocessed.
- Every built-in preset except «Обычный» (no changes) raises the bass a lot. With headphones on, turn the volume down first.
- Programs that play through ASIO or in exclusive mode are not supported.
- FenEQ goes to the internet only for updates. Your settings stay on your computer.
- If you remove FenEQ, the sound and the volume of your programs go back to normal.

## Building

You need [Rust](https://rustup.rs), [Node.js](https://nodejs.org) 22.12 or newer and [Visual Studio Build Tools](https://visualstudio.microsoft.com/visual-cpp-build-tools/) with the C++ component.

```
git clone https://github.com/keeenji1337/FenEQ
cd FenEQ/app
rustup target add wasm32-unknown-unknown
npm install
npx tauri build
```

## License

Author: **kenji1337**. License: [Apache 2.0](LICENSE).

You may use and change the code. Keep the name of the author and the link to this repository.
