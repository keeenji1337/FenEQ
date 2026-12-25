// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
// An installed program finds a new version, downloads it and puts it in its own place, with a server of our own instead of GitHub.
// It is a twin under another name, "FenEQ Check", so the FenEQ of whoever runs this stays as it is, and no sound is touched.
//   node test/update.mjs build     both versions of the twin, a few minutes
//   node test/update.mjs [folder]  the check itself; the folder gets pictures
import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, globSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { manifest } from '../latest.mjs'
import { signed } from '../signature.mjs'
import { attach, sleep, until } from './browser.mjs'

const NAME = 'FenEQ Check'
const [OLD, NEW] = ['1.0.0', '1.0.1']
const app = join(import.meta.dirname, '..')
const built = join(app, '../target/twins')
const setup = (version) => join(built, `${version}.exe`)

if (process.argv[2] === 'build') {
  rmSync(built, { recursive: true, force: true })
  mkdirSync(built, { recursive: true })
  const tauri = (args, env) => execFileSync(process.execPath, ['node_modules/@tauri-apps/cli/tauri.js', ...args], { cwd: app, stdio: ['ignore', 'ignore', 'inherit'], env: { ...process.env, ...env } })
  // A key for these two only.
  const key = join(built, 'key')
  tauri(['signer', 'generate', '--ci', '-p', '', '-w', key])
  for (const version of [OLD, NEW]) {
    const config = { version, productName: NAME, mainBinaryName: 'feneq-check', identifier: 'app.feneq.check', build: { beforeBuildCommand: '' }, bundle: { createUpdaterArtifacts: true }, plugins: { updater: { pubkey: readFileSync(`${key}.pub`, 'utf8').trim() } } }
    tauri(['build', '--debug', '--config', JSON.stringify(config), '--', '-j', process.env.CARGO_BUILD_JOBS ?? '4'], { TAURI_SIGNING_PRIVATE_KEY: readFileSync(key, 'utf8'), TAURI_SIGNING_PRIVATE_KEY_PASSWORD: '' })
    const made = join(app, `../target/debug/bundle/nsis/${NAME}_${version}_x64-setup.exe`)
    copyFileSync(made, setup(version))
    copyFileSync(`${made}.sig`, `${setup(version)}.sig`)
    console.log(`${setup(version)} is ready`)
  }
  // Has our signature and looks like a program, and Windows will not start it.
  writeFileSync(join(built, 'dud.exe'), `MZ${'x'.repeat(5000)}`)
  tauri(['signer', 'sign', '-f', key, '-p', '', '--app-version', NEW, join(built, 'dud.exe')])
  process.exit()
}

const shots = process.argv[2]
const place = join(process.env.LOCALAPPDATA, NAME)
const exe = join(place, 'feneq-check.exe')
/** Builds for tests keep their settings here, and the new version is one, too, though the installer starts it and not we. */
const data = join(process.env.LOCALAPPDATA, 'app.feneq.check')
const entry = `HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\${NAME}`
const registry = (key) => spawnSync('reg', ['query', key, '/s'], { encoding: 'utf8' }).stdout
const running = () => spawnSync('tasklist', ['/FI', 'IMAGENAME eq feneq-check.exe', '/FO', 'CSV', '/NH'], { encoding: 'utf8' }).stdout.split('\n').filter((line) => line.startsWith('"feneq')).length
/** The settings of the real FenEQ, if it is here: neither read nor written by the twin. */
const real = () => spawnSync('tasklist', ['/FI', 'IMAGENAME eq feneq.exe', '/NH'], { encoding: 'utf8' }).stdout.includes('feneq.exe') ? 'open, and writes there itself' : globSync('*.*', { cwd: join(process.env.LOCALAPPDATA, 'app.feneq.desktop') }).sort().map((file) => `${file} ${statSync(join(process.env.LOCALAPPDATA, 'app.feneq.desktop', file)).mtimeMs}`).join('\n')
/** Where the program puts an installer before it starts it. */
const downloads = () => globSync(`${NAME}-*-updater-*`, { cwd: tmpdir() }).map((folder) => join(tmpdir(), folder))
const log = () => globSync(join(data, 'logs/*.log')).map((file) => readFileSync(file, 'utf8')).join('')
// An empty folder is made by the toolkit in other checks.
assert.ok(!existsSync(place) && globSync('*', { cwd: data }).length === 0 && !registry(entry), `something of "${NAME}" is on this computer already`)

const bytes = readFileSync(setup(NEW))
const signature = readFileSync(`${setup(NEW)}.sig`, 'utf8').trim()
signed(bytes, signature, readFileSync(join(built, 'key.pub'), 'utf8').trim(), NEW)
const USER32 = `Add-Type 'using System; using System.Runtime.InteropServices; public static class W {
  public delegate bool Each(IntPtr w, IntPtr p);
  [StructLayout(LayoutKind.Sequential)] public struct Rect { public int L, T, R, B; }
  [DllImport("user32.dll")] static extern bool EnumWindows(Each e, IntPtr p);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr w, out uint id);
  [DllImport("user32.dll")] static extern IntPtr GetDlgItem(IntPtr w, int id);
  [DllImport("user32.dll")] static extern bool PostMessage(IntPtr w, uint m, IntPtr a, IntPtr b);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr w);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr w, out Rect r);
  static void All(uint of, Action<IntPtr> act) { EnumWindows((w, p) => { uint id; GetWindowThreadProcessId(w, out id); if (id == of) act(w); return true; }, IntPtr.Zero); }
  public static int Shown(uint of) { int n = 0; All(of, w => { Rect r; if (IsWindowVisible(w) && GetWindowRect(w, out r) && r.R - r.L > 600 && r.B - r.T > 400) n++; }); return n; }
  public static bool Press(uint of, int button, int beside) { bool done = false; All(of, w => { if (GetDlgItem(w, button) != IntPtr.Zero && GetDlgItem(w, beside) != IntPtr.Zero) done = PostMessage(w, 0x111, (IntPtr)button, IntPtr.Zero); }); return done; } }'`
const powershell = (script) => spawn('powershell', ['-NoProfile', '-Command', `${USER32}\n${script}`], { stdio: ['ignore', 'pipe', 'inherit'] })
/** Big windows of the twin the user can see. The toolkit has small ones of its own, visible to Windows only. */
const windows = async () => {
  let said = ''
  const asked = powershell('(Get-Process feneq-check | ForEach-Object { [W]::Shown($_.Id) } | Measure-Object -Sum).Sum')
  asked.stdout.on('data', (part) => (said += part))
  await new Promise((done) => asked.once('close', done))
  return Number(said)
}
/** What the server says and how it behaves. */
const serve = { version: NEW, file: bytes, signature, cut: false, stall: false, gone: false, answer: null, taken: 0 }
const PLACE = '/releases/latest/download/latest.json'
const server = createServer(async (request, response) => {
  if (request.url === PLACE) {
    if (serve.gone) return response.writeHead(404).end()
    if (serve.answer) return response.end(serve.answer)
    return response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(manifest(ours(), serve.version, serve.signature)))
  }
  if (request.url !== `/releases/download/v${serve.version}/FenEQ-setup.exe`) return response.writeHead(404).end()
  serve.taken++
  response.writeHead(200, { 'content-length': serve.file.length })
  // Slow enough to see how it goes.
  const part = Math.ceil(serve.file.length / 20)
  for (let at = 0; at < serve.file.length; at += part) {
    if (serve.cut && at > serve.file.length / 2) return response.destroy()
    // The connection stays, and nothing comes through it any more.
    if (serve.stall && at > serve.file.length / 2) return
    response.write(serve.file.subarray(at, at + part))
    await sleep(60)
  }
  response.end()
})
await new Promise((done) => server.listen(0, '127.0.0.1', done))
const ours = () => `http://127.0.0.1:${server.address().port}${PLACE}`

const before = real()
const profile = mkdtempSync(join(tmpdir(), 'feneq-update-'))
const port = 9953
try {
  assert.equal(spawnSync(setup(OLD), ['/S'], { timeout: 60_000 }).status, 0)
  assert.ok(existsSync(exe))

  // The new program cannot take the place of the old one: Windows does not let anybody write there.
  // (A file that is only in use is no obstacle: the installer closes whoever uses it.)
  const everybody = '*S-1-1-0'
  assert.equal(spawnSync('icacls', [exe, '/deny', `${everybody}:(WD,AD)`]).status, 0)
  const broken = spawn(setup(NEW), ['/P', '/UPDATE', '/R', '/ARGS', '--hidden', `--updated=${OLD}`], { stdio: 'ignore' })
  const over = new Promise((done) => broken.once('exit', done))
  // The installer asks what to do, and the answer is to break off. Then it waits for its own window to be closed.
  const click = powershell(`
    for ($i = 0; $i -lt 150; $i++) { if ([W]::Press(${broken.pid}, 3, 5)) { 'clicked'; break }; Start-Sleep -Milliseconds 100 }
    for ($i = 0; $i -lt 50 -and (Get-Process -Id ${broken.pid} -ErrorAction SilentlyContinue); $i++) { Start-Sleep -Milliseconds 200; [void][W]::Press(${broken.pid}, 2, 1) }`)
  let clicked = ''
  click.stdout.on('data', (part) => (clicked += part))
  await until('question of the installer', () => clicked.includes('clicked'), 20)
  await until('installer to end', () => Promise.race([over.then(() => true), sleep(100)]), 15).catch((error) => {
    broken.kill()
    throw error
  })
  assert.equal(spawnSync('icacls', [exe, '/remove:d', everybody]).status, 0)
  await until('the old version again', () => log().includes(`Обновление не установилось, осталась версия ${OLD}`), 20)
  await until('its window', async () => (await windows()) === 1, 20)
  assert.equal(spawnSync(exe, ['--stop'], { timeout: 20_000 }).status, 0)
  console.log('ok   after an installation that broke off the old version is back and says so')

  let page
  /** Starts the twin with a way to look inside. */
  const open = async (updates, args = []) => {
    spawn(exe, args, { stdio: 'ignore', detached: true, env: { ...process.env, WEBVIEW2_USER_DATA_FOLDER: profile, FENEQ_BROWSER_ARGS: `--remote-debugging-port=${port}`, FENEQ_UPDATES: updates } }).unref()
    page = await attach(await until('window', async () => (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((one) => one.type === 'page'), 30))
    await until('page', () => page.run(`document.querySelector('.foot') !== null`))
  }
  const text = (where) => page.run(`document.querySelector('${where}')?.innerText.replace(/\\s+/g, ' ') ?? null`)
  const press = (name) => page.run(`[...document.querySelectorAll('button')].find((b) => b.textContent.trim().startsWith('${name}') || b.ariaLabel?.startsWith('${name}')).click()`)
  const shot = async (name) => shots && writeFileSync(join(shots, `${name}.png`), Buffer.from((await page.send('Page.captureScreenshot')).result.data, 'base64'))
  const ask = () => page.run(`window.__TAURI_INTERNALS__.invoke('check_update').then(String, String)`)

  // The real address, over the TLS of Windows. While the repository is closed, GitHub says that there is nothing.
  const { plugins } = JSON.parse(readFileSync(join(app, 'src-tauri/tauri.conf.json'), 'utf8'))
  await open(plugins.updater.endpoints[0], ['--hidden'])
  assert.equal(await windows(), 0)
  const said = await ask()
  assert.match(said, /^(true|false|GitHub не отдаёт новую версию, попробуй позже)$/)
  assert.equal(spawnSync(exe, ['--stop'], { timeout: 20_000 }).status, 0)
  console.log(`ok   GitHub itself answers: ${said}`)

  // Started by Windows, so it has no window. After an update it has to have one, and to say how that went.
  await open(ours(), ['--hidden', `--updated=${OLD}`])
  assert.match(await until('word about the update', () => text('.notice')), /^Обновление не установилось, осталась версия 1\.0\.0/)
  assert.equal(await windows(), 1)
  await press('Понятно')
  assert.equal(await until('offer', () => text('.offer'), 15), `Вышел FenEQ ${NEW} Обновить Позже`)
  // The twin has its own settings, and there is nothing in them.
  assert.equal(await page.run(`window.__TAURI_INTERNALS__.invoke('start').then(({ settings }) => Object.keys(settings.sources).length + settings.presets.length)`), 0)
  assert.ok(existsSync(join(data, 'logs')))
  await shot('real-offer')
  console.log('ok   the window tells about the new version by itself')

  // What the settings say when they are asked to look.
  const look = async () => {
    await press('Настройки')
    await press('Проверить обновления')
    await until('answer', async () => !/Проверяю/.test(await text('.settings')))
    const said = await text('.settings')
    await press('Настройки')
    return said
  }
  serve.version = '0.9.0'
  assert.equal(await ask(), 'false')
  await until('no offer', async () => (await text('.offer')) === null)
  assert.match(await look(), /Установлена последняя версия/)
  serve.gone = true
  assert.match(await look(), /Не получилось проверить: GitHub не отдаёт новую версию/)
  serve.gone = false
  for (const answer of ['<html>', '{}', `{"version": "${NEW}", "platforms": {}}`]) {
    serve.answer = answer
    assert.match(await look(), /Не получилось проверить: GitHub ответил непонятно/, answer)
  }
  serve.answer = null
  console.log('ok   an older version is not offered, and a page that is not there is told in words')

  /** Tries to update, and tells what came of it and what was seen on the way. */
  const attempt = async (patience = 8) => {
    const seen = new Set()
    await until('button', async () => /Обновить/.test(await text('.offer')))
    await press('Обновить')
    await until('answer', async () => (seen.add(await text('.offer')), text('.notice')), patience)
    const said = await text('.notice')
    await press('Понятно')
    assert.match(registry(entry), new RegExp(`DisplayVersion\\s+REG_SZ\\s+${OLD.replaceAll('.', '\\.')}`))
    return { said, seen: [...seen] }
  }
  // A genuine installer, called newer than it is.
  serve.version = '9.9.9'
  assert.equal(await ask(), 'true')
  await until('offer of 9.9.9', async () => /9\.9\.9/.test(await text('.offer')))
  assert.match((await attempt()).said, /Не удалось обновить: скачанный файл не прошёл проверку, он не установлен/)
  serve.version = NEW
  await ask()
  await until('offer again', async () => (await text('.offer'))?.includes(NEW))
  serve.file = Buffer.from(bytes)
  serve.file[1_000_000] ^= 1
  assert.match((await attempt()).said, /Не удалось обновить: скачанный файл не прошёл проверку, он не установлен/)
  serve.file = bytes
  serve.cut = true
  const cut = await attempt()
  assert.match(cut.said, /Не удалось обновить: нет связи с GitHub/)
  assert.ok(cut.seen.filter((line) => /Скачиваю FenEQ 1\.0\.1, \d+ %/.test(line)).length > 3, cut.seen.join(' | '))
  serve.cut = false
  Object.assign(serve, { file: readFileSync(join(built, 'dud.exe')), signature: readFileSync(join(built, 'dud.exe.sig'), 'utf8').trim() })
  await ask()
  assert.match((await attempt()).said, /Не удалось обновить: Windows не дала запустить установщик/)
  Object.assign(serve, { file: bytes, signature })
  await ask()
  serve.stall = true
  assert.match((await attempt(35)).said, /Не удалось обновить: GitHub отвечает слишком медленно/)
  serve.stall = false
  // A look that did not work out takes nothing away.
  serve.gone = true
  assert.match(await ask(), /GitHub не отдаёт/)
  serve.gone = false
  await sleep(200)
  assert.equal(await until('offer after all this', () => text('.offer')), `Вышел FenEQ ${NEW} Обновить Позже`)
  console.log('ok   a wrong, a changed, a cut and a stuck file and one that does not start are not installed, and the program goes on')

  // Pressed twice, it is downloaded once.
  serve.taken = 0
  await page.run(`for (let i = 0; i < 2; i++) void window.__TAURI_INTERNALS__.invoke('install_update')`)
  await until('the old version to leave', () => running() === 0, 20)
  await until('new version', () => registry(entry).includes(NEW), 30)
  assert.equal(serve.taken, 1)
  await until('its window', async () => (await windows()) === 1, 30)
  assert.match(log(), new RegExp(`version ${NEW.replaceAll('.', '\\.')} is here, its installer takes over`))
  await until('good news', () => log().includes(`FenEQ обновлён до версии ${NEW}`))
  await until('its installer to be removed', () => downloads().length === 0, 15)
  console.log(`ok   ${OLD} became ${NEW} and opened its window by itself`)
} catch (error) {
  console.log('FAIL', error.message)
  console.log(log().split('\n').slice(-12).join('\n'))
  process.exitCode = 1
} finally {
  server.closeAllConnections()
  server.close()
  // Every step is tried, whatever has become of the ones before.
  const step = async (what, act) => {
    try {
      await act()
    } catch (error) {
      console.log(`FAIL ${what}: ${error.message}`)
      process.exitCode = 1
    }
  }
  const remove = (path) => rmSync(path, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 })
  if (existsSync(exe)) spawnSync('icacls', [exe, '/remove:d', '*S-1-1-0'])
  await step('stop', () => existsSync(exe) && assert.equal(spawnSync(exe, ['--stop'], { timeout: 20_000 }).status, 0))
  await step('remove', () => existsSync(place) && assert.equal(spawnSync(join(place, 'uninstall.exe'), ['/S'], { timeout: 60_000 }).status, 0))
  await step('nothing is left', () => until('empty place', () => !existsSync(place) && !registry(entry) && running() === 0, 20))
  await sleep(500)
  for (const left of [profile, data, ...downloads()]) await step(`remove ${left}`, () => remove(left))
  // The installer remembers its folder for the next time.
  spawnSync('reg', ['delete', `HKCU\\Software\\kenji1337\\${NAME}`, '/f'])
  await step('the folder of the real FenEQ is as it was', () => assert.equal(real(), before))
}
process.exit()
