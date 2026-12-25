// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
// The installer, on this very computer: install, use with a real browser, update over the running program,
// remove. Refuses to start if FenEQ is installed or has been used here, and leaves nothing behind.
//   npm run release && cargo build -p feneq-engine && node test/install.mjs [another installer]
import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { unnamed } from '../unnamed.mjs'
import { openChromium, serveSites, sleep, until } from './browser.mjs'

const root = join(import.meta.dirname, '../..')
const setup = process.argv[2] ?? join(root, 'FenEQ-setup.exe')
const [place, data] = ['FenEQ', 'app.feneq.desktop'].map((name) => join(process.env.LOCALAPPDATA, name))
const exe = join(place, 'feneq.exe')
const lab = join(root, 'target/debug/feneq-lab.exe')
const player = join(root, 'target/debug/fnq-demo.exe')
const ENTRY = 'HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\app.feneq.desktop'
const PROGRAMS = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\FenEQ'

const registry = (key) => spawnSync('reg', ['query', key, '/s'], { encoding: 'utf8' }).stdout
const shortcuts = () => [join(process.env.APPDATA, 'Microsoft/Windows/Start Menu/Programs/FenEQ.lnk'), join(process.env.USERPROFILE, 'Desktop/FenEQ.lnk')].filter(existsSync)
const running = () => spawnSync('tasklist', ['/FI', 'IMAGENAME eq feneq.exe', '/FO', 'CSV', '/NH'], { encoding: 'utf8' }).stdout.split('\n').filter((line) => line.startsWith('"feneq.exe"')).length
const volume = () => JSON.parse(execFileSync(lab, ['volume', 'fnq-demo.exe']).toString())
const at = (expected) => () => volume().length > 0 && volume().every((v) => Math.abs(v / expected - 1) < 0.02)
const json = (name) => JSON.parse(readFileSync(join(data, name), 'utf8'))
function run(what, file, args) {
  const begin = Date.now()
  const { status } = spawnSync(file, args, { timeout: 60_000 })
  console.log(`     ${what}: ${((Date.now() - begin) / 1000).toFixed(1)} s`)
  assert.equal(status, 0, `${what} ended with ${status}`)
}
const remove = async (...flags) => {
  run('remove', join(place, 'uninstall.exe'), ['/S', ...flags])
  // It goes on as a copy of itself, to be able to delete its own file.
  await until('empty place', () => !existsSync(place), 20)
}
const play = () => spawn(player, ['player', '1000', '0.02', '120', '0.001'], { stdio: 'ignore' })
const start = () => spawn(exe, [], { stdio: 'ignore', detached: true }).unref()

assert.ok(existsSync(setup), 'build the installer first')
assert.ok(!existsSync(place) && !existsSync(data) && !running() && !registry(ENTRY), 'FenEQ is installed or has been used here, so this test keeps away')
copyFileSync(lab, player)
const closeSites = serveSites()
let sound
let browser
try {
  run('install', setup, ['/S'])
  for (const name of ['background.js', 'content.js', 'core.wasm', 'manifest.json']) assert.ok(readFileSync(join(place, 'extension', name)).equals(readFileSync(join(root, 'extension', name))), name)
  for (const [name, source] of [['LICENSE.txt', 'LICENSE'], ['NOTICE.txt', 'NOTICE'], ['THIRD-PARTY.txt', 'THIRD-PARTY.txt']]) assert.ok(readFileSync(join(place, name)).equals(readFileSync(join(root, source))), name)
  readdirSync(place, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).forEach((f) => unnamed(join(f.parentPath, f.name)))
  assert.match(registry(PROGRAMS), /DisplayName\s+REG_SZ\s+FenEQ/)
  assert.match(registry(PROGRAMS), /Publisher\s+REG_SZ\s+kenji1337/)
  if (!process.argv[2]) assert.equal(/DisplayVersion\s+REG_SZ\s+(\S+)/.exec(registry(PROGRAMS))?.[1], JSON.parse(readFileSync(join(root, 'app/package.json'), 'utf8')).version)
  assert.ok(shortcuts().length > 0)
  assert.equal(running(), 0)
  assert.equal(registry(ENTRY), '', 'browsers are not touched without a word from the user')
  console.log('ok   installed:', shortcuts().length, 'shortcuts, nothing started or connected by itself')

  // As if the user had set all this up before: an application, a site, and the permission for browsers.
  const louder = { bands: [], volumeDb: 6.0206, depth: { weight: 0, punch: 0, density: 0, stage: 0, air: 0 }, limit: 0 }
  const source = { on: true, title: 'x', preset: 'x', changed: false, sound: louder }
  const settings = { sources: { 'fnq-demo.exe': source, 'site:127.0.0.1': source }, presets: [] }
  mkdirSync(data)
  writeFileSync(join(data, 'settings.json'), JSON.stringify(settings))
  writeFileSync(join(data, 'browser.json'), '{}')
  sound = play()
  await until('player', at(0.001))
  start()
  await until('processing', at(0.0001))
  assert.equal(json('browser.json').path.toLowerCase(), exe.toLowerCase())
  assert.ok(registry(ENTRY).includes(join(data, 'browser.json')))
  console.log('ok   the installed program processes an application')

  browser = await openChromium([], join(place, 'extension'))
  const worker = await browser.untouched()
  const page = await browser.open('/player')
  await page.run('a.play()')
  /** How much louder the page has become, as the extension reports it. */
  await worker.run(`globalThis.gain = 0; { const before = heard; heard = (id, m, p) => { if (m.level) gain = m.loudest / m.level; before(id, m, p) } }`)
  await until('connection made by the browser itself', () => worker.run('online'))
  await until('louder tab', async () => Math.abs((await worker.run('gain')) - 2) < 0.05)
  console.log('ok   a real browser finds the program by itself, and the site gets its sound')

  sound.kill() // closed while it is turned down
  await until('closed player', () => volume().length === 0)
  run('update', setup, ['/S'])
  const updated = Date.now()
  assert.equal(running(), 0)
  assert.deepEqual(json('volumes.json'), {})
  assert.match(readFileSync(join(data, 'stop.log'), 'utf8'), /the program has quit[^]*all volumes are back: true/)
  assert.deepEqual(json('settings.json').sources['site:127.0.0.1'].sound.volumeDb, 6.0206)
  assert.equal(await worker.run('online || [...tabs.values()].some((tab) => tab.sound)'), false)
  sound = spawn(player, ['player', '1000', '0.02', '120'], { stdio: 'ignore' })
  await until('reopened player', () => volume().length)
  assert.ok(at(0.001)(), `reopened at ${volume()}`)
  console.log('ok   updated over the running program, everything sounds as usual meanwhile')

  start()
  await until('processing after the update', at(0.0001))
  await until('connection after the update', () => worker.run('online'), 45)
  await until('louder tab again', async () => Math.abs((await worker.run('gain')) - 2) < 0.05)
  console.log(`ok   the new version goes on with the application and, after ${((Date.now() - updated) / 1000).toFixed(0)} s, with the tab that has never stopped`)

  await remove()
  assert.ok(at(0.001)(), `volume ${volume()} after removing`)
  await until('last traces to go', () => !registry(PROGRAMS) && shortcuts().length === 0, 10)
  assert.deepEqual([running(), registry(ENTRY)], [0, ''])
  assert.equal(await worker.run('online'), false)
  assert.ok(existsSync(join(data, 'settings.json')))
  console.log('ok   removed together with the entry for browsers, volumes are back, settings are kept')

  run('install again', setup, ['/S'])
  await remove('/DELETEAPPDATA')
  await until('settings to go', () => !existsSync(data), 10)
  console.log('ok   removed together with the settings when asked to')
  assert.deepEqual([worker.errors, page.errors], [[], []])
} catch (error) {
  console.log('FAIL', error.message)
  process.exitCode = 1
} finally {
  await browser?.close()
  closeSites()
  if (existsSync(join(place, 'uninstall.exe'))) await remove().catch((error) => console.log(error.message))
  sound?.kill()
  await sleep(500)
  // All of it was made by this test: it does not start otherwise.
  // The last processes of the window need a moment to let go of their files.
  const clean = () => ([data, player].forEach((path) => rmSync(path, { recursive: true, force: true })), true)
  await until('clean end', clean, 15).catch((error) => console.log(error.message))
}
