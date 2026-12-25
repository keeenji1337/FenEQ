// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
// The whole way: the real program, its window, the go-between that a browser starts, the extension in a
// real Chromium, and sound. Only the last step of a browser is played by this script: finding the
// go-between takes an entry in the registry, and a test must not leave traces there.
//   cargo build -p feneq -p feneq-engine --features tauri/custom-protocol && node test/tabs.mjs <screenshot folder>
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ID, TONE, attach, near, openChromium, peak, removeEmptyFolder, serveSites, sleep, until } from './browser.mjs'

const shots = process.argv[2] ?? join(tmpdir(), 'feneq-window')
mkdirSync(shots, { recursive: true })
const exe = join(import.meta.dirname, '../../target/debug/feneq.exe')
const dir = mkdtempSync(join(tmpdir(), 'fnq-real-'))
const env = { ...process.env, FENEQ_DATA: dir }

async function startProgram() {
  const port = 9900 + Math.floor(Math.random() * 90)
  const app = spawn(exe, [], { stdio: ['ignore', 'inherit', 'inherit'], env: { ...env, WEBVIEW2_USER_DATA_FOLDER: join(dir, 'webview'), FENEQ_BROWSER_ARGS: `--remote-debugging-port=${port}` } })
  const page = await until('window', async () => (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === 'page'), 40)
  const window = await attach(page)
  return {
    ...window,
    shot: async (name) => writeFileSync(join(shots, `${name}.png`), Buffer.from((await window.send('Page.captureScreenshot', { format: 'png' })).result.data, 'base64')),
    kill: async () => {
      window.close()
      app.kill('SIGKILL')
      await sleep(300)
    },
  }
}

/** The go-between, started and spoken to the way a browser does it. */
function startHost(onMessage) {
  const host = spawn(exe, [`chrome-extension://${ID}/`, '--parent-window=0'], { env, stdio: ['pipe', 'pipe', 'inherit'] })
  let rest = Buffer.alloc(0)
  host.stdout.on('data', (chunk) => {
    rest = Buffer.concat([rest, chunk])
    while (rest.length >= 4 && rest.length >= 4 + rest.readUInt32LE()) {
      const end = 4 + rest.readUInt32LE()
      onMessage(rest.subarray(4, end).toString())
      rest = rest.subarray(end)
    }
  })
  const say = (json) => {
    const body = Buffer.from(json)
    // The extension may still be talking when the browser hangs up.
    if (host.stdin.writableEnded) return
    const length = Buffer.alloc(4)
    length.writeUInt32LE(body.length)
    host.stdin.write(Buffer.concat([length, body]))
  }
  return { say, host }
}

const limit = setTimeout(() => (console.log('took too long'), process.exit(2)), 110_000)
const closeSites = serveSites()
const browser = await openChromium()
let window
let link
try {
  // From the extension to the go-between and back.
  let level = 0
  const worker = await browser.worker((payload) => {
    const message = JSON.parse(payload)
    if (message.type === 'sound') level = peak(message.data)
    link.say(payload)
  })
  await worker.send('Runtime.addBinding', { name: 'toHost' })
  await worker.run('host = { postMessage: (m) => toHost(JSON.stringify(m)) }; undefined')
  link = startHost((json) => void worker.run(`obey(${json})`))
  const hears = (expected) => until(`level ${expected}, last ${level}`, () => near(level, expected), 12).catch(() => assert.fail(`expected level ${expected}, heard ${level}`))

  const page = await browser.open('/player')
  await page.run('a.play()')
  await until('audible tab', () => worker.run(`[...tabs.values()].some(t => t.audible)`))
  assert.equal(await worker.run('online'), false)

  window = await startProgram()
  const text = () => window.run('document.body.innerText')
  const click = async (what) => {
    await until(what, () => window.run(`!!document.querySelector(${JSON.stringify(what)})`))
    await window.run(`document.querySelector(${JSON.stringify(what)}).click()`)
  }
  await click('.source.tab .pick')
  assert.equal(await window.run(`document.querySelector('h1').textContent`), '127.0.0.1')
  await until('switch between tab and site', async () => (await text()).includes('Весь сайт'))
  assert.equal(await worker.run(`[...tabs.values()].some(t => t.pages.size > 0)`), false, 'a tab is not to be touched before it is switched on')
  console.log('ok   the tab is in the list, and nothing is done to it yet')

  // Two pictures of two kinds: Windows knows the browser, the browser knows the site.
  const drawn = (where) => until(`icon in ${where}`, () => window.run(`(() => { const i = document.querySelector(${JSON.stringify(`${where} .icon img`)}); return i?.complete && i.naturalWidth })()`))
  assert.deepEqual([await drawn('.source.tab'), await drawn('.source.browser')], [64, 96])
  console.log('ok   the browser and the site have their own icons')
  await click('.untouched button')
  await window.run(`[...document.querySelectorAll('.strip button')].find(b => b.textContent === 'Обычный').click()`)
  // Volume slider: one step of the keyboard at a time would take long, so the value is set at once.
  await window.run(`(() => { const v = document.querySelector('#volume'); v.value = 6; v.dispatchEvent(new Event('input', { bubbles: true })) })()`)
  await hears(TONE * 10 ** (6 / 20))
  await sleep(700)
  await window.shot('real-tab')
  await sleep(2500) // longer than it takes to call a tab deaf
  assert.equal(await window.run(`document.querySelector('.trouble')?.textContent ?? null`), null)
  await until('saved site', () => JSON.parse(readFileSync(join(dir, 'settings.json'))).sources['site:127.0.0.1']?.sound.volumeDb === 6)
  console.log('ok   the slider in the window changes the sound of the tab')

  await window.run(`[...document.querySelectorAll('header .line')][0].dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))`)
  await hears(TONE)
  await window.run(`window.dispatchEvent(new PointerEvent('pointerup'))`)
  await hears(TONE * 10 ** (6 / 20))
  console.log('ok   the original is heard while the button is held')

  await window.kill()
  await until('ordinary sound', () => worker.run(`!online && [...tabs.values()].every(t => t.sound === null)`), 3)
  console.log('ok   the tab sounds as usual after a crash of the program')

  level = 0 // the last picture is from before the crash
  window = await startProgram()
  await click('.source.tab .pick')
  await hears(TONE * 10 ** (6 / 20))
  console.log('ok   the site is remembered after a restart')

  // Our icon in the browser brings its tab up, whatever the window shows.
  const other = await browser.open('/hidden')
  await worker.run(`chrome.tabs.query({ title: 'Hidden' }).then(([t]) => chrome.action.onClicked.dispatch(t))`)
  await until('picked tab', () => window.run(`document.querySelector('h1').textContent === 'Hidden'`))
  console.log('ok   a click on the icon in the browser opens its tab')
  await other.close()

  const ended = new Promise((done) => link.host.once('exit', done))
  link.host.stdin.end()
  await Promise.race([ended, sleep(3000).then(() => assert.fail('the go-between outlives the browser'))])
  await until('list without tabs', async () => (await window.run(`document.querySelectorAll('.source.tab').length`)) === 0)
  console.log('ok   nothing is left running when the browser closes')
  assert.deepEqual([worker.errors, page.errors, window.errors], [[], [], []])
} catch (error) {
  await window?.shot('real-failed').catch(() => {})
  console.log('FAIL', error.message)
  process.exitCode = 1
} finally {
  clearTimeout(limit)
  await window?.kill()
  link?.host.kill()
  await browser.close()
  closeSites()
  await sleep(1500)
  try { rmSync(dir, { recursive: true, force: true }) } catch (error) { console.log(`left behind: ${dir} (${error.code})`) }
  removeEmptyFolder()
}
