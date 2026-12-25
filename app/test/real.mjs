// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
// The real program with a real (inaudible) player: switch processing on with a click, kill the
// program, start it again. Uses its own settings folder.
// With another name the test copy starts next to the one the user has open.
//   TAURI_CONFIG='{"identifier":"app.feneq.check"}' cargo build -p feneq-engine -p feneq --features tauri/custom-protocol && node app/test/real.mjs <screenshot folder>
import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { removeEmptyFolder } from './browser.mjs'

const shots = process.argv[2] ?? join(tmpdir(), 'feneq-window')
mkdirSync(shots, { recursive: true })
const bin = join(import.meta.dirname, '../../target/debug')
const lab = join(bin, 'feneq-lab.exe')
const dir = mkdtempSync(join(tmpdir(), 'fnq-real-'))
const player = join(bin, 'fnq-demo.exe')
copyFileSync(lab, player)
const port = 9900 + Math.floor(Math.random() * 90)
const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
const volume = () => JSON.parse(execFileSync(lab, ['volume', 'fnq-demo.exe']).toString())
async function until(what, ready, seconds = 15) {
  const end = Date.now() + seconds * 1000
  let last
  while (Date.now() < end) {
    try {
      if ((last = await ready())) return last
    } catch (error) {
      last = error
    }
    await sleep(100)
  }
  throw new Error(`no ${what}: ${last}`)
}
let window, silent
/** Runs a script that has our window of this class or title in `$h`. The user's own FenEQ may be open, so it goes by the process. */
function native(name, script) {
  const text = `Add-Type -AssemblyName System.Windows.Forms; Add-Type -Name U -Namespace W -MemberDefinition 'public struct P { public int X, Y, R, B; }
[DllImport("user32.dll",CharSet=CharSet.Unicode)] public static extern IntPtr FindWindowExW(IntPtr p,IntPtr a,string c,string t); [DllImport("user32.dll")] public static extern IntPtr SendMessageW(IntPtr h,uint m,IntPtr w,IntPtr l);
[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h); [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow(); [DllImport("user32.dll")] public static extern bool PostMessageW(IntPtr h,uint m,IntPtr w,IntPtr l); [DllImport("user32.dll")] public static extern void keybd_event(byte k,byte s,uint f,IntPtr e);
[DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h); [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h); [DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr h); [DllImport("user32.dll")] public static extern bool SetProcessDPIAware(); [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h,IntPtr a,int x,int y,int w,int t,uint f);
[DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h,out P r); [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr h,out P r); [DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr h,ref P r); [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h,out uint p);'
[void][W.U]::SetProcessDPIAware(); $none = [NullString]::Value; $h = [IntPtr]::Zero
# Our hidden window for the shutdown has the same title.
foreach ($by in @(@('${name}', $none), @('Tauri Window', '${name}'), @('#32770', '${name}'))) { if ($h -ne 0) { break }
  while (($h = [W.U]::FindWindowExW(0, $h, $by[0], $by[1])) -ne 0) { $p = 0; [void][W.U]::GetWindowThreadProcessId($h, [ref]$p); if ($p -eq ${window.app.pid}) { break } } }
if ($h -eq 0) { throw 'no such window' }
${script}`
  return execFileSync('powershell', ['-NoProfile', '-Command', text], { stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim()
}
/** Sends a window message the way Windows does. */
function ask(name, message, w, l = 0) {
  const [answer, visible] = native(name, `"$([W.U]::SendMessageW($h, ${message}, ${w}, ${l})) $([W.U]::IsWindowVisible($h))"`).split(' ')
  return { answer: Number(answer), visible: visible === 'True' }
}
/** How the window really stands on the screen. */
const stands = () => JSON.parse(native('FenEQ', `$w = New-Object W.U+P; $c = New-Object W.U+P; $o = New-Object W.U+P; [void][W.U]::GetWindowRect($h, [ref]$w); [void][W.U]::GetClientRect($h, [ref]$c); [void][W.U]::ClientToScreen($h, [ref]$o)
$a = [Windows.Forms.Screen]::FromHandle($h).WorkingArea
@{ large = [W.U]::IsZoomed($h); small = [W.U]::IsIconic($h); title = $o.Y - $w.Y; place = @($w.X, $w.Y, $w.R, $w.B); inside = ($o.X -ge $a.Left -and $o.Y -ge $a.Top -and $o.X + $c.R -le $a.Right -and $o.Y + $c.B -le $a.Bottom) } | ConvertTo-Json -Compress`))
/** No title bar and no outline of Windows, and our own buttons do what theirs did. */
async function frameless() {
  const press = (name) => window.run(`document.querySelector('[aria-label="${name}"]').click()`)
  const usual = stands()
  assert.ok(usual.title < 10 && !usual.large, `the page begins ${usual.title} px below the top of the window`)
  await press('Развернуть')
  await until('large window', () => stands().large)
  assert.ok(stands().inside, `a large window has to fit the screen: ${JSON.stringify(stands())}`)
  await until('the other button', () => window.run(`!!document.querySelector('[aria-label="Уменьшить"]')`))
  await press('Уменьшить')
  await until('the window as it was', () => !stands().large)
  assert.deepEqual(stands().place, usual.place)
  await press('Свернуть')
  await until('small window', () => stands().small)
  ask('FenEQ', 0x112, 0xf120) // back from the taskbar
  await until('the window from the taskbar', () => !stands().small)
  await press('Закрыть')
  await until('window hidden by its own cross', () => !ask('FenEQ', 0, 0).visible)
  assert.doesNotMatch(readdirSync(join(dir, 'logs')).map((name) => readFileSync(join(dir, 'logs', name), 'utf8')).join(), /keeps the outline/)
  console.log('ok   the window has no frame of Windows, and buttons of its own')
}

/** The icon by the clock. Windows tells about the mouse over it in this way, so the user's own mouse stays where it is. */
const overIcon = (what) => ask('tray_icon_app', 6002, 0, what)
const [MOVED, LEFT_UP, RIGHT_UP] = [0x200, 0x202, 0x205]
/** A press on the icon brings the taskbar to the front before the program is told. Says whether the menu is there a moment later, and whether it is in front. */
const pressIcon = () => JSON.parse(native('tray_icon_app', `$bar = [W.U]::FindWindowExW(0, 0, 'Shell_TrayWnd', $none); [W.U]::keybd_event(0x87, 0, 0, 0); [W.U]::keybd_event(0x87, 0, 2, 0); [void][W.U]::SetForegroundWindow($bar)
$was = [W.U]::GetForegroundWindow() -eq $bar; [void][W.U]::PostMessageW($h, 6002, 0, ${RIGHT_UP}); Start-Sleep -Milliseconds 900
$m = [W.U]::FindWindowExW(0, 0, 'Tauri Window', 'Меню FenEQ'); @{ bar = $was; there = [W.U]::IsWindowVisible($m); front = [W.U]::GetForegroundWindow() -eq $m } | ConvertTo-Json -Compress`))
const menuPage = () => until('the page of the menu', async () => {
  const pages = await (await fetch(`http://127.0.0.1:${port}/json`)).json()
  for (const tab of pages.filter((t) => t.type === 'page')) {
    const it = await connect(tab)
    if (await Promise.race([it.run(`!!document.querySelector('.tray')`), sleep(500)])) return it
    it.leave()
  }
})
async function menuByTheClock() {
  const NAME = 'Меню FenEQ'
  const visible = () => ask(NAME, 0, 0).visible
  overIcon(MOVED)
  await until('the menu made in advance', () => !visible())
  let page = await menuPage()
  const begin = Date.now()
  overIcon(RIGHT_UP)
  await until('the menu', visible, 5)
  console.log(`     the menu by the clock is there after ${Date.now() - begin} ms, most of them are the check itself`)
  await sleep(700)
  assert.ok(visible(), 'it went away by itself')
  const [place, drawn] = JSON.parse(native(NAME, `$c = New-Object W.U+P; $o = New-Object W.U+P; [void][W.U]::GetClientRect($h, [ref]$c); [void][W.U]::ClientToScreen($h, [ref]$o); $a = [Windows.Forms.Screen]::FromHandle($h).WorkingArea
ConvertTo-Json -Compress @(@(($o.X - $a.Left), ($o.Y - $a.Top), ($a.Right - $o.X - $c.R), ($a.Bottom - $o.Y - $c.B)), @($c.R, $c.B))`))
  assert.ok(Math.min(...place) >= 8, `it is ${place} px from the edges of the screen`)
  console.log(`     ${place} px from the edges of the screen`)
  const wanted = await page.run(`(()=>{const r=document.querySelector('.tray').getBoundingClientRect();return [r.width*devicePixelRatio,r.height*devicePixelRatio]})()`)
  assert.ok(wanted.every((v, i) => Math.abs(v - drawn[i]) < 2), `the page takes ${wanted}, the window is ${drawn}`)
  assert.deepEqual(await page.run(`[...document.querySelectorAll('.tray button')].map(b => b.innerText.replace(/\\s+/g, ' ').trim())`), ['Открыть FenEQ', 'Запускать вместе с Windows', 'Выйти Звук программ станет обычным'])
  // Only read: the switch would change the user's own Windows.
  const { version, author, autostart } = await page.run(`window.__TAURI_INTERNALS__.invoke('about')`)
  assert.deepEqual([version, author, typeof autostart], [JSON.parse(readFileSync(join(import.meta.dirname, '../package.json'), 'utf8')).version, 'kenji1337', 'boolean'])
  await page.shot('real-menu')
  await page.key('Escape')
  await until('the menu closed by Escape', () => !visible(), 5)
  // The taskbar in front, as after a real press, again and again.
  const presses = []
  for (let i = 0; i < 6; i++) {
    presses.push({ ...pressIcon(), heard: await page.run('document.hasFocus()') })
    await page.key('Escape')
    await until('the menu closed again', () => !visible(), 5)
  }
  assert.ok(presses.some((v) => v.bar), 'the taskbar never came to the front, so this proves nothing')
  assert.ok(presses.every((v) => v.there && v.front && v.heard), JSON.stringify(presses))
  // Somebody else comes to the front.
  overIcon(RIGHT_UP)
  await until('the menu again', visible, 5)
  await sleep(300)
  await reopen()
  await until('the menu closed by a press elsewhere', () => !visible(), 5)
  overIcon(RIGHT_UP)
  await until('the menu once more', visible, 5)
  await window.run(`document.querySelector('[aria-label="Закрыть"]').click()`)
  await until('the big window hidden', () => !ask('FenEQ', 0, 0).visible)
  overIcon(RIGHT_UP)
  await until('the menu without the big window', visible, 5)
  await page.run(`document.querySelectorAll('.tray button')[0].click()`)
  await until('the big window', () => ask('FenEQ', 0, 0).visible, 5)
  await until('the menu gone after a choice', () => !visible(), 5)
  console.log('ok   the menu by the clock opens, stays on the screen and goes away')
  // Its page dies without a word. An empty box over everything is no menu.
  await window.run(`document.querySelector('[aria-label="Закрыть"]').click()`)
  await until('the big window hidden again', () => !ask('FenEQ', 0, 0).visible)
  page.crash()
  await sleep(500)
  overIcon(RIGHT_UP)
  await sleep(500)
  assert.equal(visible(), false, 'an empty box instead of the menu')
  await until('the question instead of the menu', () => ask(QUESTION, 0, 0).visible, 10)
  ask(QUESTION, 0x111, 7) // no
  await until('the big window instead of the menu', () => ask('FenEQ', 0, 0).visible, 5)
  // Nothing made it in advance this time.
  overIcon(RIGHT_UP)
  // A busy computer may need longer than the program waits, and then it asks again.
  await until('a new menu after the dead one', () => {
    if (visible()) return true
    try { ask(QUESTION, 0x111, 7) } catch { return false }
    overIcon(RIGHT_UP)
  }, 40)
  page = await menuPage()
  await page.key('Escape')
  console.log('ok   a dead menu is replaced')
  return page
}
/** A taskbar that hides itself goes away as soon as something else is in front. So the menu leaves it there, and has to find out by itself when to close. */
async function menuBesideTheBar() {
  const NAME = 'Меню FenEQ'
  const visible = () => ask(NAME, 0, 0).visible
  const [ESCAPE, MIDDLE] = [0x1b, 0x04]
  /** Who is in front, and whether the taskbar is on the screen. */
  const look = () => JSON.parse(native(NAME, `$bar = [W.U]::FindWindowExW(0, 0, 'Shell_TrayWnd', $none); $f = [W.U]::GetForegroundWindow(); $r = New-Object W.U+P; [void][W.U]::GetWindowRect($bar, [ref]$r)
@{ front = $(if ($f -eq $bar) { 'bar' } elseif ($f -eq $h) { 'menu' } elseif ($f -eq 0) { 'nobody' } else { $id = 0; [void][W.U]::GetWindowThreadProcessId($f, [ref]$id); "$f $((Get-Process -Id $id).ProcessName)" }); up = ([Windows.Forms.Screen]::PrimaryScreen.Bounds.Bottom - $r.Y) -gt 20 } | ConvertTo-Json -Compress`))
  // Windows has to believe that a key was pressed here. Nothing gets it but the taskbar. No finger is faster than this,
  // and of a shorter press any other program could be told instead of ours.
  const pressing = (key) => `[W.U]::keybd_event(${key}, 0, 0, 0); Start-Sleep -Milliseconds 60; [W.U]::keybd_event(${key}, 0, 2, 0)`
  const strike = (key) => native(NAME, pressing(key))
  /** Puts the menu under the pointer, or well away from it: the user's own mouse stays where it is. */
  const aim = (away) => native(NAME, `$at = [Windows.Forms.Cursor]::Position; $to = $(if ($at.X -gt 900) { $at.X - 700 } else { $at.X + 300 }); [void][W.U]::SetWindowPos($h, 0, $(if (${away ? 1 : 0}) { $to } else { $at.X - 40 }), $at.Y - 40, 0, 0, 0x15)`)
  overIcon(MOVED)
  const page = await menuPage()
  await reopen()
  const before = look().front
  const open = async (what) => {
    overIcon(MOVED)
    assert.ok(pressIcon().there, 'no menu')
    await sleep(1500)
    assert.deepEqual([what, visible(), look()], [what, true, { front: 'bar', up: true }])
  }
  // By Escape, both ways, whoever was in front before is there again.
  for (const close of [() => page.key('Escape'), () => strike(ESCAPE)]) {
    await open('by Escape')
    await close()
    await until('the menu closed by Escape', () => !visible(), 5)
    await until('the window that was in front', () => look().front === before, 5)
  }
  // An icon among the hidden ones: by the time the pointer is over it, the taskbar has long been in front.
  native(NAME, `$bar = [W.U]::FindWindowExW(0, 0, 'Shell_TrayWnd', $none); [W.U]::keybd_event(0x87, 0, 0, 0); [W.U]::keybd_event(0x87, 0, 2, 0); [void][W.U]::SetForegroundWindow($bar)`)
  assert.equal(look().front, 'bar')
  await open('from among the hidden icons')
  await page.key('Escape')
  await until('the window that was under the taskbar', () => look().front === before, 5)
  // The press that calls the menu is seen by it a moment later, and is not one beside it.
  strike(MIDDLE)
  await open('right after a press')
  // Nor is a press in the menu itself, or nothing in it could be chosen.
  aim(false)
  strike(MIDDLE)
  await sleep(500)
  assert.equal(visible(), true, 'a press in the menu has closed it')
  await page.run(`document.querySelectorAll('.tray button')[0].click()`)
  await until('the menu gone after a choice', () => !visible(), 5)
  await until('the big window in front', () => look().front === before, 5)
  // Called again while it is open, it stays open, and still knows when to go.
  await open('called twice')
  overIcon(RIGHT_UP)
  await sleep(1000)
  assert.equal(visible(), true)
  strike(ESCAPE)
  await until('the menu that was called twice to close', () => !visible(), 5)
  // Closed the way Windows closes windows.
  await open('closed by Windows')
  ask(NAME, 0x10, 0)
  await until('the menu closed by Windows', () => !visible(), 5)
  // By a press anywhere else, though the taskbar is still in front.
  await open('a press elsewhere')
  aim(true)
  strike(MIDDLE)
  await until('the menu closed by a press elsewhere', () => !visible(), 5)
  // By somebody else in front.
  await open('another window')
  await reopen()
  await until('the menu closed by another window', () => !visible(), 5)
  const really = /REG_BINARY\s+.{16}(..)/.exec(spawnSync('reg', ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StuckRects3', '/v', 'Settings'], { encoding: 'utf8' }).stdout)?.[1]
  console.log(parseInt(really, 16) & 1 ? 'ok   a taskbar that hides itself stays while the menu is open' : 'ok   the menu knows when to close without being in front (the taskbar of this computer does not hide itself, so whether it stays is not checked)')
}
/** Asked by Windows, because a page may be the very thing that does not work. */
const QUESTION = 'Меню FenEQ не открылось'

/** A program that has never made a sound, and has no name inside its file. Then one that is not running at all. */
/** Brings the hidden window back the way a user does: by starting the program once more. */
async function reopen() {
  const second = spawn(join(bin, 'feneq.exe'), [], { stdio: 'ignore', env: { ...process.env, FENEQ_DATA: dir } })
  await until('window again', () => ask('FenEQ', 0, 0).visible)
  await until('the second copy to leave', () => second.exitCode !== null)
}

async function offers() {
  const other = join(dir, 'fnq-window.exe')
  execFileSync('powershell', ['-NoProfile', '-Command', `Add-Type -ReferencedAssemblies System.Windows.Forms -OutputType WindowsApplication -OutputAssembly '${other}' -TypeDefinition 'using System.Windows.Forms; public class W { public static void Main() { Application.Run(new Form { Text = "Окно для проверки", WindowState = FormWindowState.Minimized }); } }'`])
  const listed = () => window.run(`window.__TAURI_INTERNALS__.invoke('programs').then(all => all.filter(p => p.id === 'fnq-window.exe').map(p => p.title))`)
  assert.deepEqual(await listed(), [])
  silent = spawn(other, [], { stdio: 'ignore' })
  await until('the program among those that are open', async () => (await listed()).join() === 'Окно для проверки')
  assert.match(await window.run(`window.__TAURI_INTERNALS__.invoke('icon', { target: 'fnq-window.exe' })`), /^data:image/)
  assert.equal(await window.run(`window.__TAURI_INTERNALS__.invoke('programs').then(all => all.some(p => p.id === 'feneq.exe' || p.id === 'explorer.exe'))`), false)
  silent.kill()
  await until('the program to be gone', async () => (await listed()).length === 0)
  // Asked for a file, the user changes their mind.
  await window.run(`window.answer = 'none yet'; window.__TAURI_INTERNALS__.invoke('pick_program').then(a => { window.answer = a }, e => { window.answer = 'refused: ' + e }); 0`)
  await until('the window that asks', () => native('Какую программу добавить', '1') === '1')
  assert.equal(await window.run(`window.answer`), 'none yet')
  ask('Какую программу добавить', 0x111, 2)
  await until('the answer', async () => (await window.run(`window.answer`)) !== 'none yet')
  assert.equal(await window.run(`window.answer`), null)
  console.log('ok   shows what is open, and asks for the rest')
}

const near = (expected) => () => volume().length > 0 && volume().every((v) => Math.abs(v / expected - 1) < 0.02)

/** `bar`: what the taskbar is taken for, "stays" or "hides". Whatever it is, both have to work. */
async function start(bar = 'stays') {
  const app = spawn(join(bin, 'feneq.exe'), [], {
    stdio: ['ignore', 'inherit', 'inherit'],
    env: { ...process.env, FENEQ_DATA: dir, FENEQ_TASKBAR: bar, WEBVIEW2_USER_DATA_FOLDER: join(dir, 'webview'), FENEQ_BROWSER_ARGS: `--remote-debugging-port=${port}` },
  })
  const tab = await until('window', async () => (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === 'page'), 40)
  const page = await connect(tab)
  return {
    app, ...page,
    kill: async () => {
      page.leave()
      app.kill('SIGKILL')
      await sleep(300)
    },
  }
}

/** Looks inside a window. */
async function connect(tab) {
  const socket = new WebSocket(tab.webSocketDebuggerUrl)
  await new Promise((done) => (socket.onopen = done))
  let id = 0
  const waiting = new Map()
  socket.onmessage = ({ data }) => {
    const m = JSON.parse(data)
    waiting.get(m.id)?.(m.result)
  }
  const send = (method, params) => new Promise((done) => (waiting.set(++id, done), socket.send(JSON.stringify({ id, method, params }))))
  const run = async (expression) => (await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result.value
  return {
    run,
    key: (key) => send('Input.dispatchKeyEvent', { type: 'keyDown', key, code: key }),
    shot: async (name) => writeFileSync(join(shots, `${name}.png`), Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64')),
    crash: () => void send('Page.crash'),
    leave: () => socket.close(),
  }
}

// Whoever kills the program gives every volume back, even those that belong to the user's own copy. So with
// the word "window" there is no sound here, and it starts only while that copy holds nothing.
if (process.argv[3] === 'window') {
  const held = join(process.env.LOCALAPPDATA, 'app.feneq.desktop/volumes.json')
  if (existsSync(held) && readFileSync(held, 'utf8').trim() !== '{}') throw new Error('FenEQ is processing something right now')
  try {
    // With one more word, "menu", only the icon by the clock. With "bar" only its menu beside a taskbar that hides itself.
    // With "question" only what comes when there is no menu.
    if (!['bar', 'question'].includes(process.argv[4])) {
      window = await start()
      await until('page', () => window.run(`!!document.querySelector('.window-buttons')`))
      await sleep(1000)
      if (process.argv[4] !== 'menu') {
        await frameless()
        await offers()
      }
      const menu = await menuByTheClock()
      await menu.run(`document.querySelectorAll('.tray button')[2].click()`)
      await until('the program to quit', () => window.app.exitCode !== null)
      assert.equal(window.app.exitCode, 0)
      console.log('ok   the menu ends the program')
      // The same without any menu.
      window.leave()
    }
    window = await start('hides')
    await until('page', () => window.run(`!!document.querySelector('.window-buttons')`))
    if (process.argv[4] === 'question') overIcon(MOVED)
    else await menuBesideTheBar()
    const dead = await menuPage()
    dead.crash()
    await sleep(500)
    overIcon(RIGHT_UP)
    await until('the question', () => ask(QUESTION, 0, 0).visible, 10)
    ask(QUESTION, 0x111, 6) // yes
    await until('the program to quit', () => window.app.exitCode !== null)
    assert.equal(window.app.exitCode, 0)
    console.log('ok   and so does the question that stands in for it')
  } catch (error) {
    console.log('FAIL', error.message)
    process.exitCode = 1
  }
  silent?.kill()
  // Together with its guard, which would give volumes back.
  spawnSync('taskkill', ['/PID', String(window.app.pid), '/T', '/F'])
  await sleep(1500)
  try { rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }) } catch (error) { console.log(`left behind: ${dir} (${error.code})`) }
  rmSync(player, { force: true })
  process.exit()
}

const row = `[...document.querySelectorAll('.pick')].find(b => b.ariaLabel.startsWith('fnq-demo'))`
let sound = spawn(player, ['player', '1000', '0.02', '120', '0.001'], { stdio: 'ignore' })
try {
  await until('player', () => volume().length)
  window = await start()
  await until('player in the list', () => window.run(`!!${row}`), 30)
  await window.run(`${row}.click()`)
  await sleep(1200)
  await window.shot('real-off')
  assert.ok(near(0.001)(), 'looking at an application must not change its volume')
  await window.run(`document.querySelector('.untouched button').click()`)
  await until('processing', near(0.0001))
  await sleep(1500)
  assert.equal(await window.run(`document.querySelector('.trouble')?.textContent ?? null`), null)
  await window.shot('real-on')
  await until('saved settings', () => JSON.parse(readFileSync(join(dir, 'settings.json'))).sources['fnq-demo.exe'].on)
  console.log('ok   switched on by a click')

  // Presets of one's own making, in one's own order.
  const shelf = () => window.run(`[...document.querySelectorAll('.scroll .preset')].map(b => b.textContent)`)
  const chip = (name) => `[...document.querySelectorAll('.scroll .preset')].find(b => b.textContent === ${JSON.stringify(name)})`
  const press = (name) => window.run(`[...document.querySelectorAll('.at-pointer button')].find(b => b.textContent === ${JSON.stringify(name)}).click()`)
  const fromMenu = async (name, what) => {
    await window.run(`${chip(name)}.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 500, clientY: 100 }))`)
    await sleep(100)
    await press(what)
    await sleep(100)
  }
  assert.deepEqual(await shelf(), ['Жёсткий бас', 'Глубокий бас', 'Плотный бас', 'Лёгкий бас', 'Обычный'], 'nothing else comes with the program')
  await fromMenu('Глубокий бас', 'Удалить')
  await fromMenu('Жёсткий бас', 'Переименовать')
  await window.run(`(()=>{const i=document.querySelector('.at-pointer input');i.value='Кино';i.dispatchEvent(new Event('input',{bubbles:true}))})()`)
  await sleep(100)
  await press('Готово')
  const arranged = await shelf()
  assert.deepEqual(arranged, ['Кино', 'Плотный бас', 'Лёгкий бас', 'Обычный'])
  await until('saved presets', () => JSON.parse(readFileSync(join(dir, 'settings.json'))).strip?.removed.length === 2)

  await window.kill()
  await until('volume after a crash', near(0.001))
  console.log('ok   volume is back after a crash')

  window = await start()
  await until('processing after a restart', near(0.0001))
  console.log('ok   processing resumes after a restart')
  await until('presets', () => window.run(`!!document.querySelector('.scroll .preset')`), 30)
  assert.deepEqual(await shelf(), arranged)
  console.log('ok   presets are as they were left')
  // Sound starts before the window does.
  await until('switch', () => window.run(`!!document.querySelector('.source.on') && !!document.querySelector('.top .power')`), 30)
  await window.run(`document.querySelector('.top .power').click()`)
  await until('volume after switching off', near(0.001))
  console.log('ok   switched off by a click')

  await window.run(`document.querySelector('.top .power').click()`)
  await until('processing again', near(0.0001))
  // Windows asks every window before it shuts down, and the volume has to be back before the answer.
  // A change made a moment earlier has to be on the disk as well.
  await window.run(`[...document.querySelectorAll('.strip button')].find(b => b.textContent === 'Кино').click()`)
  await sleep(100)
  const asked = ask('FenEQ shutdown', 0x11, 0)
  assert.ok(asked.answer === 1 && near(0.001)(), `volume ${volume()} after the shutdown question, answer ${asked.answer}`)
  assert.equal(JSON.parse(readFileSync(join(dir, 'settings.json'))).sources['fnq-demo.exe'].preset, 'Кино')
  ask('FenEQ shutdown', 0x16, 0)
  await until('processing after a cancelled shutdown', near(0.0001))
  console.log('ok   volume is back before Windows shuts down, processing resumes if it does not')

  ask('FenEQ', 0x10, 0) // the cross in the corner
  await until('hidden window', () => !ask('FenEQ', 0, 0).visible)
  await sleep(500)
  assert.ok(window.app.exitCode === null && near(0.0001)(), 'closing the window must not stop the sound')
  // The menu by the clock is made as soon as the pointer comes over the icon. The big window has nothing to do with it.
  overIcon(MOVED)
  ;(await menuPage()).leave()
  await sleep(700)
  assert.ok(!ask('FenEQ', 0, 0).visible, 'the big window comes up when the pointer passes the icon by the clock')
  overIcon(LEFT_UP)
  await until('the window by a press on the icon', () => ask('FenEQ', 0, 0).visible)
  // What was drawn before does not count, so it is painted over, and the window has to draw it anew.
  await sleep(3000)
  await window.run(`document.querySelector('.source.on .halo').style.opacity = 0`)
  await until('moving picture', () => window.run(`+document.querySelector('.source.on .halo').style.opacity > 0`))
  console.log('ok   processing goes on without the window, and the window comes back alive')

  // Left by its own button right after a change: that is kept, and the application is not.
  await window.run(`[...document.querySelectorAll('.strip button')].find(b => b.textContent === 'Обычный').click()`)
  await sleep(100)
  await window.run(`window.__TAURI_INTERNALS__.invoke('quit'); 0`)
  await until('the program to quit', () => window.app.exitCode !== null)
  assert.deepEqual([window.app.exitCode, near(0.001)(), readFileSync(join(dir, 'volumes.json'), 'utf8').trim()], [0, true, '{}'])
  assert.equal(JSON.parse(readFileSync(join(dir, 'settings.json'))).sources['fnq-demo.exe'].preset, 'Обычный')
  window.leave()
  window = await start()
  await until('processing after leaving', near(0.0001))
  await until('the window after leaving', () => window.run(`!!document.querySelector('.source.on')`), 30)
  console.log('ok   leaving gives the volume back and keeps the last change')

  await frameless()
  assert.ok(near(0.0001)(), 'and the sound goes on')
  await offers()

  // What the installer does. A browser keeps its go-between running, and an application was closed while
  // it was processed: Windows remembers it turned down.
  const env = { ...process.env, FENEQ_DATA: dir }
  const between = spawn(join(bin, 'feneq.exe'), ['chrome-extension://domppnodmmmfmfhoodkbgcchemfanhca/'], { stdio: ['pipe', 'ignore', 'inherit'], env })
  await sleep(500)
  sound.kill()
  await until('closed player', () => volume().length === 0)
  // A hidden window is not told the news, so as not to waste the processor. Opened again, it knows them all.
  await reopen()
  await until('the silent application to wait in the list', () => window.run(`!!document.querySelector('.source.closed') && ${row}.parentElement.matches('.closed')`))
  assert.equal(between.exitCode ?? window.app.exitCode, null)
  const begin = Date.now()
  execFileSync(join(bin, 'feneq.exe'), ['--stop'], { env, timeout: 40_000 })
  console.log(`     stopped in ${((Date.now() - begin) / 1000).toFixed(1)} s`)
  await until('both to end', () => between.exitCode !== null && window.app.exitCode !== null, 1)
  assert.equal(window.app.exitCode, 0, 'the program has to quit by itself')
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'volumes.json'))), {})
  assert.match(readFileSync(join(dir, 'stop.log'), 'utf8'), /the program has quit[^]*all volumes are back: true/)
  sound = spawn(player, ['player', '1000', '0.02', '20'], { stdio: 'ignore' })
  await until('reopened player', () => volume().length)
  assert.ok(near(0.001)(), `reopened at ${volume()}`)
  // Nothing to do is no failure.
  execFileSync(join(bin, 'feneq.exe'), ['--stop'], { env, timeout: 40_000 })
  console.log('ok   the installer gets the program out of the way, and nothing stays turned down')
} catch (error) {
  console.log('FAIL', error.message)
  // Nobody answers if the program has gone.
  await Promise.race([window?.shot('real-failed').catch(() => {}), sleep(3000)])
  process.exitCode = 1
} finally {
  await window?.kill()
  await until('volume at the end', near(0.001)).catch((error) => console.log(error.message))
  sound.kill()
  silent?.kill()
  await sleep(1500)
  try { rmSync(dir, { recursive: true, force: true }) } catch (error) { console.log(`left behind: ${dir} (${error.code})`) }
  removeEmptyFolder()
}
