// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
// What the tests of the extension share: two sites, and a Chromium that takes our extension.
// Chrome itself no longer loads extensions from the command line, so this has to be the browser that
// Playwright installs, or FENEQ_CHROMIUM.
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { globSync, mkdtempSync, rmSync, rmdirSync } from 'node:fs'
import http from 'node:http'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { crc32, deflateSync } from 'node:zlib'

export const ID = 'domppnodmmmfmfhoodkbgcchemfanhca'
/** Tauri makes the user's folder even when a test keeps everything elsewhere. With anything in it, it stays. */
export function removeEmptyFolder() {
  try {
    rmdirSync(join(process.env.LOCALAPPDATA, 'app.feneq.desktop'))
  } catch (error) {
    if (!['ENOENT', 'ENOTEMPTY'].includes(error.code)) console.log('the empty folder stays:', error.code)
  }
}
export const sleep = (ms) => new Promise((done) => setTimeout(done, ms))

// The rules of the page forbid everything a page can forbid. The tone is 54 dB below full scale: hardly
// audible, yet enough for Chrome to call the tab audible, which it never does with --mute-audio.
export const TONE = 0.002
const RATE = 48_000
/** Two seconds of the tone in one of the channels, silence in the others. */
function tone(channels, sounding) {
  const [frames, frame] = [RATE * 2, channels * 2]
  // The long form of the header says which speaker each channel belongs to.
  const wav = Buffer.alloc(68 + frames * frame)
  wav.write('RIFF'); wav.writeUInt32LE(60 + frames * frame, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(40, 16); wav.writeUInt16LE(0xfffe, 20); wav.writeUInt16LE(channels, 22)
  wav.writeUInt32LE(RATE, 24); wav.writeUInt32LE(RATE * frame, 28); wav.writeUInt16LE(frame, 32); wav.writeUInt16LE(16, 34); wav.writeUInt16LE(22, 36); wav.writeUInt16LE(16, 38)
  wav.writeUInt32LE({ 1: 0x4, 2: 0x3, 6: 0x3f }[channels], 40); wav.write('0100000000001000800000aa00389b71', 44, 'hex'); wav.write('data', 60); wav.writeUInt32LE(frames * frame, 64)
  for (let i = 0; i < frames; i++) wav.writeInt16LE(32767 * TONE * Math.sin((2 * Math.PI * 1000 * i) / RATE), 68 + i * frame + sounding * 2)
  return wav
}
/** A red square. */
export function redIcon(side = 64) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data])
    const [length, sum] = [Buffer.alloc(4), Buffer.alloc(4)]
    length.writeUInt32BE(data.length)
    sum.writeUInt32BE(crc32(body))
    return Buffer.concat([length, body, sum])
  }
  const head = Buffer.alloc(13)
  head.writeUInt32BE(side, 0)
  head.writeUInt32BE(side, 4)
  head.set([8, 2], 8)
  const row = Buffer.concat([Buffer.from([0]), ...Array(side).fill(Buffer.from([220, 30, 30]))])
  return Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), chunk('IHDR', head), chunk('IDAT', deflateSync(Buffer.concat(Array(side).fill(row)))), chunk('IEND', Buffer.alloc(0))])
}
const sounds = { '/a.wav': tone(1, 0), '/voice.wav': tone(6, 2) }
const pages = {
  '/player': '<title>Player</title><link rel="icon" href="/icon.png"><audio id="a" loop src="/a.wav"></audio>',
  '/hidden': '<title>Hidden</title><script src="/hidden.js"></script>',
  '/foreign': `<title>Foreign</title><audio id="a" loop src="http://localhost:8124/a.wav"></audio>`,
  '/moved': `<title>Moved</title><audio id="a" loop src="/moved.wav"></audio>`,
  '/film': `<title>Film</title><audio id="a" loop src="/voice.wav"></audio>`,
  '/embedded': `<title>Embedded</title><iframe allow="autoplay" src="http://localhost:8124/player"></iframe>`,
}
const serve = (port) =>
  http.createServer((request, response) => {
    const wav = sounds[request.url.split('?')[0]]
    if (wav) return response.setHeader('content-type', 'audio/wav').end(wav)
    if (request.url === '/icon.png') return response.setHeader('content-type', 'image/png').end(redIcon())
    if (request.url === '/moved.wav') return response.writeHead(302, { location: 'http://localhost:8124/a.wav' }).end()
    if (request.url === '/hidden.js') return response.setHeader('content-type', 'text/javascript').end("const a = new Audio('/a.wav'); a.loop = true; globalThis.start = () => a.play()")
    response.setHeader('content-type', 'text/html')
    response.setHeader('content-security-policy', "default-src 'none'; img-src 'self'; script-src 'self'; media-src *; frame-src *; require-trusted-types-for 'script'")
    response.end(pages[request.url] ?? '')
  }).listen(port)
/** Two sites: the second one only lends its sound to a page of the first. */
export function serveSites() {
  const servers = [serve(8123), serve(8124)]
  return () => servers.forEach((server) => server.close())
}

/** Waits until `ready` gives something true. Errors on the way there do not count. */
export async function until(what, ready, seconds = 8) {
  const end = Date.now() + seconds * 1000
  let last
  while (Date.now() < end) {
    try {
      if ((last = await ready())) return last
    } catch (error) {
      last = error
    }
    await sleep(60)
  }
  throw new Error(`no ${what}: ${last instanceof Error ? last.message : JSON.stringify(last)}`)
}
/** Talks to a page or a worker of a browser. */
export async function attach(target, onCall) {
  const socket = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((done) => (socket.onopen = done))
  let number = 0
  const waiting = new Map()
  const errors = []
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data)
    if (message.method === 'Runtime.bindingCalled') onCall?.(message.params.payload)
    if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text)
    waiting.get(message.id)?.(message)
  }
  // Whoever is gone will never answer.
  let gone = false
  socket.onclose = () => {
    gone = true
    for (const done of waiting.values()) done({ result: { exceptionDetails: { text: 'the page is gone' } } })
  }
  const send = (method, params = {}) => {
    if (gone) return Promise.resolve({ result: { exceptionDetails: { text: 'the page is gone' } } })
    return new Promise((done) => (waiting.set(++number, done), socket.send(JSON.stringify({ id: number, method, params }))))
  }
  await send('Runtime.enable')
  const run = async (expression) => {
    const { result } = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true })
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text)
    return result.result.value
  }
  return { send, run, errors, close: () => socket.close() }
}

export async function openChromium(flags = [], extension = join(import.meta.dirname, '../../extension')) {
  const chromium = process.env.FENEQ_CHROMIUM ?? globSync(join(homedir(), 'AppData/Local/ms-playwright/chromium-*/chrome-win64/chrome.exe')).sort().at(-1)
  assert.ok(chromium, 'no Chromium found, set FENEQ_CHROMIUM')
  const profile = mkdtempSync(join(tmpdir(), 'fnq-'))
  const port = 9300 + Math.floor(Math.random() * 300)
  const browser = spawn(chromium, [
    '--headless=new', '--no-first-run', `--user-data-dir=${profile}`, `--remote-debugging-port=${port}`,
    `--load-extension=${extension}`, `--disable-extensions-except=${extension}`, ...flags, 'about:blank',
  ], { stdio: 'ignore' })
  const list = async () => (await fetch(`http://127.0.0.1:${port}/json`)).json()
  const close = () => closeBrowser(browser, port, profile)
  try {
    await until('browser', list, 15)
    const found = await until('extension', async () => (await list()).find((t) => t.type === 'service_worker' && t.url.includes(ID)))
    return {
      close,
      port,
      /** The background part as it is, with the real program on the other side. */
      untouched: () => attach(found),
      /** The background part of the extension, once its first search for the program has failed. */
      async worker(onCall) {
        const worker = await attach(found, onCall)
        await until('worker', () => worker.run('session && lastAttempt && !host'))
        return worker
      },
      /** A page inside a page. */
      frame: async (part) => attach(await until(`frame ${part}`, async () => (await list()).find((t) => t.type === 'iframe' && t.url.includes(part)))),
      async open(path) {
        const target = await (await fetch(`http://127.0.0.1:${port}/json/new?http://127.0.0.1:8123${path}`, { method: 'PUT' })).json()
        const page = await attach(target)
        await until(`page ${path}`, async () => {
          const [at, state] = await page.run('[location.pathname, document.readyState]')
          if (at !== path || state !== 'complete') throw new Error(`${at} is ${state}`)
          return true
        })
        const close = async () => {
          page.close()
          await fetch(`http://127.0.0.1:${port}/json/close/${target.id}`)
          await until('closed page', async () => !(await list()).some((t) => t.id === target.id))
        }
        return { ...page, close }
      },
    }
  } catch (error) {
    await close()
    throw error
  }
}

/** Loudest sample of a picture the extension sends for drawing. */
export const peak = (data) => {
  const bytes = Buffer.from(data, 'base64')
  return Math.max(...Array.from({ length: bytes.length / 2 }, (_, i) => Math.abs(bytes.readInt16LE(i * 2)))) / 32767
}
export const near = (value, expected) => Math.abs(value / expected - 1) < 0.04

/** Asked to close, a browser takes all its processes along; killed, it leaves some of them running. */
export async function closeBrowser(browser, port, profile) {
  const closed = new Promise((done) => browser.once('exit', done))
  try {
    const { webSocketDebuggerUrl } = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json()
    const socket = new WebSocket(webSocketDebuggerUrl)
    await new Promise((done, fail) => Object.assign(socket, { onopen: done, onerror: fail }))
    socket.send('{"id":1,"method":"Browser.close"}')
    await Promise.race([closed, sleep(5000)])
  } catch {
    // It did not even start.
  }
  if (browser.exitCode === null) spawnSync('taskkill', ['/T', '/F', '/PID', String(browser.pid)])
  for (let i = 0; i < 40; i++) {
    try {
      return rmSync(profile, { recursive: true, force: true })
    } catch {
      await sleep(250)
    }
  }
  console.log(`left behind: ${profile}`)
}
