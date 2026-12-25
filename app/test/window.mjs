// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
// Clicks through the window in a headless Chrome of its own and checks what reaches the program.
//   npm run dev   (in another terminal)
//   node test/window.mjs <folder for screenshots> [points,look]   (TABS=1 to go one by one)
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeBrowser } from './browser.mjs'

const shots = process.argv[2] ?? join(tmpdir(), 'feneq-window')
const PAGE = 'http://localhost:5183/preview.html'
const CHROME = process.env.CHROME ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe'
mkdirSync(shots, { recursive: true })
const profile = mkdtempSync(join(tmpdir(), 'fnq-'))
const port = 9333 + Math.floor(Math.random() * 500)
const chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--no-first-run', '--mute-audio', '--disable-renderer-backgrounding', '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows', 'about:blank'], { stdio: 'ignore' })
const sleep = (ms) => new Promise((done) => setTimeout(done, ms))

let control
/** One command to the browser itself. */
async function browser(method, params = {}) {
  control ??= (async () => {
    const { webSocketDebuggerUrl } = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json()
    const socket = new WebSocket(webSocketDebuggerUrl)
    await new Promise((done) => (socket.onopen = done))
    const waiting = new Map()
    socket.onmessage = ({ data }) => {
      const { id, result, error } = JSON.parse(data)
      waiting.get(id)?.(error ? Promise.reject(new Error(error.message)) : result)
    }
    return { socket, waiting, id: 0 }
  })()
  const link = await control
  return new Promise((done) => (link.waiting.set(++link.id, done), link.socket.send(JSON.stringify({ id: link.id, method, params }))))
}

async function open(query, width = 1360, height = 860) {
  const context = await browser('Target.createBrowserContext')
  const { targetId } = await browser('Target.createTarget', { url: 'about:blank', browserContextId: context.browserContextId, width, height })
  const socket = new WebSocket(`ws://127.0.0.1:${port}/devtools/page/${targetId}`)
  await new Promise((done) => (socket.onopen = done))
  const waiting = new Map()
  const errors = []
  let id = 0
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data)
    if (message.id) waiting.get(message.id)?.(message.result ?? message)
    else if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.exception?.description)
    else if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') errors.push(message.params.args.map((a) => a.value ?? a.description).join(' '))
  }
  const send = (method, params = {}) => new Promise((done) => (waiting.set(++id, done), socket.send(JSON.stringify({ id, method, params }))))
  const run = async (expression) => {
    const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (exceptionDetails) throw new Error(`${expression}: ${exceptionDetails.exception?.description}`)
    return result.value
  }
  const mouse = (type, x, y, more = {}) => send('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' ? 'none' : 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, ...more })
  const center = (element) => run(`(()=>{const r=(${element}).getBoundingClientRect();return [r.left+r.width/2,r.top+r.height/2]})()`)
  const page = {
    errors, run, mouse, center, send,
    close: () => (socket.close(), browser('Target.disposeBrowserContext', context)),
    size: (w, h) => send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false }),
    shot: async (name) => {
      writeFileSync(join(shots, `${name}.png`), Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64'))
    },
    click: async (element) => {
      const [x, y] = await center(element)
      await mouse('mousePressed', x, y)
      await mouse('mouseReleased', x, y)
      await sleep(80)
    },
    /** The right button. */
    right: async (element) => {
      const [x, y] = await center(element)
      await mouse('mouseMoved', x, y, { buttons: 0 })
      await mouse('mousePressed', x, y, { button: 'right', buttons: 2 })
      await mouse('mouseReleased', x, y, { button: 'right' })
      await sleep(80)
    },
    key: async (key, code = key) => {
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, ...(key === 'Enter' && { text: '\r', windowsVirtualKeyCode: 13 }), ...(key === 'Tab' && { windowsVirtualKeyCode: 9 }) })
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code })
      await sleep(60)
    },
    type: (text) => send('Input.insertText', { text }),
    /** What the program was told last by this command. */
    // Changes leave once a frame, and a busy computer draws slowly.
    last: (command) => run(`new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))).then(() => calls.filter(c => c[0] === ${JSON.stringify(command)}).at(-1)?.[1])`),
    count: () => run('calls.length'),
    /** Text cut off where nobody meant it to be. The one left out is made to be scrolled. */
    cut: () => run(`[...document.querySelectorAll('body *')].filter(e => e.scrollWidth > e.clientWidth + 1 && e.clientWidth && getComputedStyle(e).overflowX !== 'visible' && !e.matches('.scroll') && getComputedStyle(e).textOverflow !== 'ellipsis').map(e => e.className + ': ' + e.textContent.slice(0, 40))`),
  }
  await send('Runtime.enable')
  await send('Page.enable')
  await page.size(width, height)
  const shown = async () => {
    // Between two pages there is nobody to answer.
    for (let i = 0; i < 100 && !(await run(`!!document.querySelector('.window, .tray')`).catch(() => false)); i++) await sleep(50)
    await run('document.fonts.ready.then(() => 1)')
    await sleep(500)
  }
  page.reload = async () => {
    // The old page must not be taken for the new one.
    await run(`document.querySelector('.window').remove()`)
    await send('Page.reload')
    await shown()
  }
  await send('Page.navigate', { url: PAGE + query })
  await shown()
  return page
}

const button = (text) => `[...document.querySelectorAll('button')].find(b => (b.ariaLabel ?? b.textContent).trim().startsWith(${JSON.stringify(text)}))`
const row = (name) => `[...document.querySelectorAll('.pick')].find(b => b.ariaLabel.startsWith(${JSON.stringify(name + ', ')}))`
const chip = (name) => `[...document.querySelectorAll('.scroll .preset')].find(b => b.textContent === ${JSON.stringify(name)})`
const labelled = (text) => `document.querySelector('[aria-label=${JSON.stringify(text)}]')`
/** Brings the pointer to an icon of the column, and with it the card beside it. */
const point = async (p, name) => {
  await p.run(`${row(name)}.scrollIntoView({ block: 'nearest' })`)
  await p.mouse('mouseMoved', ...(await p.center(row(name))), { buttons: 0 })
  await sleep(60)
}
/** What the card says and offers, or null. */
const card = (p) => p.run(`(()=>{const e=document.querySelector('.card');return e && e.innerText.split('\\n').filter(Boolean)})()`)
/** Types into a field the way a person would. */
const fill = async (p, field, text) => {
  await p.run(`${field}.focus(), ${field}.select()`)
  await p.type(text)
  await p.key('Enter')
}
/** Chooses what the point does, the way a person would. */
const reshape = async (p, name) => {
  await p.click(`document.querySelector('.kind')`)
  await p.click(`[...document.querySelectorAll('.kinds button')].find(b => b.textContent === ${JSON.stringify(name)})`)
}
const doubleClick = async (p, x, y) => {
  const [left, top] = await p.run(`(()=>{const r=document.querySelector('.plot').getBoundingClientRect();return [r.left+r.width*${x},r.top+r.height*${y}]})()`)
  for (const clickCount of [1, 2]) {
    await p.mouse('mousePressed', left, top, { clickCount })
    await p.mouse('mouseReleased', left, top, { clickCount })
  }
  await sleep(80)
}
const bands = async (p) => (await p.last('set_source')).source.sound.bands
/** How far from a point the outline of its own hill passes, px. */
const gap = (p, band) => p.run(`(()=>{const r=document.querySelector('[data-band="${band}"]').getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2,l=document.querySelectorAll('.hill')[${band}].querySelector('.slope'),m=l.getScreenCTM(),n=l.getTotalLength();let best=1e9;for(let k=0;k<=3000;k++){const q=l.getPointAtLength(n*k/3000);best=Math.min(best,Math.hypot(q.x*m.a+m.e-x,q.y*m.d+m.f-y))}return best})()`)
/** Every point has to end up as high as the number it is called by; a cut has none. The way there takes a moment. */
const asSaid = async (p, where) => {
  let all
  for (let i = 0; i < 15; i++) {
    all = await p.run(`(()=>{const g=document.querySelector('.plot').getBoundingClientRect();return [...document.querySelectorAll('.point')].map(e=>{const said=e.ariaLabel.match(/, ([+−]?)([\\d,]+) дБ$/);if(!said)return /^[^а-я]+к?Гц$/.test(e.ariaLabel)?0:1e3;const r=e.getBoundingClientRect(),db=(said[1]==='−'?-1:1)*said[2].replace(',','.');return Math.abs(r.top+r.height/2-g.top-g.height*(33-db)/66)})})()`)
    if (all.length && Math.max(...all) < 1) return
    await sleep(100)
  }
  assert.fail(`${where}: the points are ${all.map((v) => v.toFixed(1))} px off their numbers`)
}
/** The light line has to show what is really done to the sound, by the same formulas and with everything under the graph. */
const summed = async (p, where) => {
  const { sound } = (await p.last('set_source')).source
  let off
  for (let i = 0; i < 15; i++) {
    off = await p.run(`import('/src/line.ts').then(({ lineAt }) => {
      const l = document.querySelector('.line-of-sound path'), m = l.getScreenCTM(), g = document.querySelector('.plot').getBoundingClientRect()
      const hz = [30, 90, 400, 2500, 9000]
      return lineAt(${JSON.stringify(sound)}, hz).map((db, k) => {
        const x = g.left + (g.width * Math.log(hz[k] / 15)) / Math.log(1600), y = g.top + (g.height * (33 - Math.max(-33, Math.min(33, db)))) / 66
        let [a, b] = [0, l.getTotalLength()]
        for (let n = 0; n < 40; n++) { const c = (a + b) / 2; if (l.getPointAtLength(c).x * m.a + m.e < x) a = c; else b = c }
        return Math.abs(l.getPointAtLength(a).y * m.d + m.f - y)
      })
    })`)
    if (Math.max(...off) < 2) return
    await sleep(100)
  }
  assert.fail(`${where}: the light line is ${off.map((v) => v.toFixed(1))} px off the sound`)
}
/** Where all the points stand, but for one. */
const others = async (p, but) => (await p.run(`[...document.querySelectorAll('.point')].map(e=>[e.style.left,e.style.top].join())`)).filter((_, i) => i !== but)
/** What decides in the real window whether a press moves it: the script of Tauri itself, of the version we build with. */
function dragging() {
  const version = readFileSync(join(import.meta.dirname, '../../Cargo.lock'), 'utf8').match(/name = "tauri"\r?\nversion = "([^"]+)"/)[1]
  const crates = join(process.env.CARGO_HOME ?? join(homedir(), '.cargo'), 'registry/src')
  const [script] = readdirSync(crates).flatMap((index) => {
    try {
      return [readFileSync(join(crates, index, `tauri-${version}/src/window/scripts/drag.js`), 'utf8')]
    } catch {
      return []
    }
  })
  return script.replace('__TEMPLATE_os_name__', '"windows"')
}

const fine = async (p) => assert.deepEqual([await p.cut(), p.errors], [[], []])

const checks = {
  async points() {
    const p = await open('?view=1')
    await p.shot('main')
    assert.equal(await p.run(`document.querySelector('.point.active')`), null, 'no point is chosen until somebody does it')
    const graph = await p.run(`document.querySelector('.graph').clientHeight`)
    const [x, y] = await p.center(`document.querySelector('[data-band="6"]')`)
    await p.mouse('mousePressed', x, y)
    for (let i = 1; i <= 6; i++) await p.mouse('mouseMoved', x + i * 8, y - i * 14, { buttons: 1 })
    assert.equal(await p.run(`!!document.querySelector('.tip')`), true)
    // The point is under the hand, and its hill goes through it.
    await sleep(60)
    const [px, py] = await p.center(`document.querySelector('[data-band="6"]')`)
    assert.ok(Math.hypot(px - x - 48, py - y + 84) < 2 && (await gap(p, 6)) < 2, `the point is at ${px - x}, ${py - y}, its hill passes ${await gap(p, 6)} px from it`)
    await p.mouse('mouseReleased', x + 48, y - 84)
    await sleep(80)
    assert.equal(await p.run(`document.querySelector('.tip')`), null)
    const { target, source } = await p.last('set_source')
    assert.equal(target, 'chrome.exe')
    assert.ok(source.changed && source.sound.bands[6].gainDb > 12 && source.sound.bands[6].freq > 1400, JSON.stringify(source.sound.bands[6]))
    await p.shot('dragged')
    assert.equal(await p.run(`document.querySelector('.graph').clientHeight`), graph, 'choosing a point must not move the graph')

    // The number is rounded for reading. Looking at it must not change the point.
    const [exact, sent] = [(await bands(p))[6].freq, await p.count()]
    assert.notEqual(exact, Math.round(exact))
    await p.run(`(()=>{const f=${labelled('Частота, Гц')};f.focus();f.blur()})()`)
    assert.deepEqual([(await bands(p))[6].freq, await p.count()], [exact, sent])
    await fill(p, labelled('Частота, Гц'), '2500')
    await fill(p, labelled('Сила, дБ'), '-7,5')
    assert.deepEqual([(await bands(p))[6].freq, (await bands(p))[6].gainDb], [2500, -7.5])
    // Typed and left by a press on another point: the number is for the point it was typed for.
    const other = (await bands(p))[2].freq
    await p.run(`${labelled('Частота, Гц')}.focus(), ${labelled('Частота, Гц')}.select()`)
    await p.type('2600')
    await p.click(`document.querySelector('[data-band="2"]')`)
    assert.deepEqual([(await bands(p))[6].freq, (await bands(p))[2].freq], [2600, other])
    await p.click(`document.querySelector('[data-band="6"]')`)
    // Looking at a shape shows on the graph what it would do, and changes nothing.
    const part = () => p.run(`document.querySelector('.part').getAttribute('d')`)
    const [hill, before] = [await part(), await p.count()]
    await p.click(`document.querySelector('.kind')`)
    const [kx, ky] = await p.center(`document.querySelectorAll('.kinds button')[2]`)
    await p.mouse('mouseMoved', kx, ky)
    await sleep(60)
    assert.equal(await p.run(`document.querySelector('.kinds p').textContent`), 'Точка двигает сразу всё, что правее')
    assert.notEqual(await part(), hill)
    await p.shot('shapes')
    await p.key('Escape')
    assert.deepEqual([await p.run(`document.querySelector('.kinds')`), await part(), await p.count(), await p.run(`document.querySelectorAll('.point.active').length`)], [null, hill, before, 1])
    // Chosen, it leaves the point where it was.
    const stood = await p.center(`document.querySelector('[data-band="6"]')`)
    await p.click(`document.querySelector('.kind')`)
    await p.mouse('mouseMoved', kx, ky)
    await sleep(60)
    const promised = await part()
    await p.click(`document.querySelectorAll('.kinds button')[2]`)
    assert.equal((await bands(p))[6].kind, 'highShelf')
    assert.equal(await part(), promised, 'what was shown is what came out')
    await sleep(500)
    const stands = await p.center(`document.querySelector('[data-band="6"]')`)
    assert.ok(Math.hypot(stands[0] - stood[0], stands[1] - stood[1]) < 1.5, `${stood} became ${stands}`)
    const field = () => p.run(`[${labelled('Частота, Гц')}.value, ${labelled('Сила, дБ')}.value]`)
    // Fields and arrows speak about the point, not about the filter behind it.
    await fill(p, labelled('Частота, Гц'), '3000')
    await fill(p, labelled('Сила, дБ'), '-12')
    assert.deepEqual(await field(), ['3000', '−12'])
    await p.run(`document.querySelector('[data-band="6"]').focus()`)
    await p.key('ArrowUp')
    assert.deepEqual(await field(), ['3000', '−11,5'])
    await p.key('ArrowRight')
    assert.deepEqual(await field(), ['3090', '−11,5'])
    // By the keyboard as well: a shape in focus is shown, Enter takes it. The point at the very edge stays there.
    await p.click(`document.querySelector('[data-band="1"]')`)
    const edge = await field()
    await p.click(`document.querySelector('.kind')`)
    await p.run(`document.querySelectorAll('.kinds button')[2].focus()`)
    await sleep(60)
    const shown = await part()
    await p.key('Enter')
    await sleep(60)
    assert.deepEqual([(await bands(p))[1].kind, await part(), await p.run(`document.querySelector('.kinds')`)], ['highShelf', shown, null])
    assert.ok(Math.abs((await field())[0] - edge[0]) < 4, `${edge} became ${await field()}`)
    // The keyboard is not left with nothing: Escape still lets go of the point.
    await p.key('Escape')
    assert.equal(await p.run(`document.querySelector('.point.active')`), null)
    await p.click(`document.querySelector('[data-band="1"]')`)
    // A press outside closes the shapes, and the next point shows its own.
    await p.click(`document.querySelector('.kind')`)
    await p.click(`document.querySelector('[data-band="3"]')`)
    assert.deepEqual(await p.run(`[document.querySelector('.kinds'), document.querySelector('.kind').textContent]`), [null, 'Горка'])
    await p.click(`document.querySelector('[data-band="1"]')`)
    await reshape(p, 'Горка')

    await doubleClick(p, 0.62, 0.75)
    assert.equal((await bands(p)).length, 11)
    // It appears where it was asked for, on top of its own hill.
    await sleep(500)
    const wanted = await p.run(`(()=>{const r=document.querySelector('.plot').getBoundingClientRect();return [r.left+r.width*0.62,r.top+r.height*0.75]})()`)
    const [ax, ay] = await p.center(`document.querySelector('.point.active')`)
    assert.ok(Math.hypot(ax - wanted[0], ay - wanted[1]) < 2 && (await gap(p, 10)) < 2, `${ax}, ${ay} instead of ${wanted}`)
    // The wheel makes it narrower, down to the narrowest there is.
    for (let i = 0; i < 40; i++) await p.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: ax, y: ay, deltaX: 0, deltaY: -100 })
    assert.equal((await bands(p))[10].q, 11)
    await sleep(500)
    assert.ok((await gap(p, 10)) < 2, `the narrowest point is ${await gap(p, 10)} px off its hill`)
    // The same by the slider: to the left is narrower.
    const [sx, sy, sw] = await p.run(`(()=>{const r=document.querySelector('.width input').getBoundingClientRect();return [r.left,r.top+r.height/2,r.width]})()`)
    const press = async (share) => {
      await p.mouse('mousePressed', sx + sw * share, sy)
      await p.mouse('mouseReleased', sx + sw * share, sy)
      await sleep(80)
      return (await bands(p))[10].q
    }
    const [narrow, wide] = [await press(0.45), await press(0.7)]
    assert.ok(narrow < 11 && narrow > 2 && wide < 1, `${narrow}, ${wide}`)
    await p.click(button('Удалить'))
    assert.equal((await bands(p)).length, 10)

    // Taken by its edge, a point goes as far as the hand does, and no further.
    const [ex, ey] = await p.center(`document.querySelector('[data-band="4"]')`)
    await p.mouse('mousePressed', ex + 6, ey + 5)
    await p.mouse('mouseMoved', ex + 46, ey - 45, { buttons: 1 })
    await sleep(80)
    const [mx, my] = await p.center(`document.querySelector('[data-band="4"]')`)
    assert.ok(Math.hypot(mx - ex - 40, my - ey + 50) < 2, `moved by ${mx - ex}, ${my - ey}`)
    // Deleted while it is held: the next one takes its number, and must not follow the hand.
    await p.key('Delete')
    assert.equal((await bands(p)).length, 9)
    const deleted = await p.count()
    await p.mouse('mouseMoved', ex + 90, ey - 10, { buttons: 1 })
    await sleep(80)
    assert.deepEqual([await p.count(), await p.run(`document.querySelector('.dragging, .tip')`)], [deleted, null])
    await p.mouse('mouseReleased', ex + 90, ey - 10)
    await doubleClick(p, 0.5, 0.4)

    await p.click(`document.querySelector('[data-band="2"]')`)
    assert.equal(await p.run(`document.querySelectorAll('.point.active').length`), 1)
    await p.key('Escape')
    assert.equal(await p.run(`document.querySelectorAll('.point.active').length`), 0)
    await fine(p)
    await p.close()
  },

  /** The panel of the chosen point used to lie over the graph and to jump from its top to its bottom while a point was dragged. */
  async panel() {
    for (const [view, width, height] of [[1, 1360, 860], [2, 1180, 700], [3, 1180, 700]]) {
      const p = await open(`?view=${view}`, width, height)
      const place = (what) => p.run(`(()=>{const r=document.querySelector('${what}').getBoundingClientRect();return [r.left,r.top,r.right,r.bottom].map(Math.round)})()`)
      const graph = await place('.plot')
      const add = await place('.add')
      assert.ok(add[2] > graph[2] && width - add[2] < 24, `the button for a new point is ${width - add[2]} px from the edge`)
      const [x, y] = await p.center(`document.querySelector('[data-band="6"]')`)
      await p.mouse('mousePressed', x, y)
      await sleep(60)
      const stands = await place('.bar')
      assert.ok(stands[3] <= graph[1], `the panel ends at ${stands[3]}, the graph begins at ${graph[1]}`)
      // Along the top, where it used to be in the way, and back along the bottom.
      for (const [sx, sy] of [[0.05, 0.05], [0.4, 0.06], [0.75, 0.05], [0.97, 0.12], [0.9, 0.9], [0.3, 0.93]]) {
        await p.mouse('mouseMoved', graph[0] + (graph[2] - graph[0]) * sx, graph[1] + (graph[3] - graph[1]) * sy, { buttons: 1 })
        await sleep(50)
        assert.deepEqual([await place('.bar'), await place('.add'), await place('.plot')], [stands, add, graph], `view ${view}, the point at ${sx}, ${sy}`)
      }
      await p.mouse('mouseReleased', graph[0] + 300, graph[1] + 200)
      await p.key('Escape')
      assert.deepEqual([await p.run(`document.querySelector('.bar')`), await place('.add'), await place('.plot')], [null, add, graph], 'nothing moves when the point is let go')
      await fine(p)
      await p.close()
    }
  },

  /** One step back for one thing done, and ahead again. */
  async steps() {
    const p = await open('?view=1')
    const [back, ahead] = [button('Назад'), button('Вперёд')]
    const can = () => p.run(`[!${back}.disabled, !${ahead}.disabled]`)
    const sound = async () => { const { source } = await p.last('set_source'); return JSON.stringify([source.preset, source.changed, source.sound]) }
    const pressed = () => p.run(`document.querySelector('.strip [aria-pressed=true]').textContent`)
    const drag = async (index, dx, dy) => {
      const [x, y] = await p.center(`document.querySelector('[data-band="${index}"]')`)
      await p.mouse('mousePressed', x, y)
      for (let i = 1; i <= 5; i++) {
        await p.mouse('mouseMoved', x + (dx * i) / 5, y + (dy * i) / 5, { buttons: 1 })
        await sleep(20)
      }
      await p.mouse('mouseReleased', x + dx, y + dy)
      await sleep(350)
      return p.center(`document.querySelector('[data-band="${index}"]')`)
    }
    assert.deepEqual(await can(), [false, false], 'nothing has been changed yet')
    const start = await p.center(`document.querySelector('[data-band="6"]')`)
    // Something else had the focus, and the hand stops to listen on the way. It is still one step.
    await p.click(`document.querySelector('[data-band="2"]')`)
    await p.mouse('mousePressed', ...start)
    await p.mouse('mouseMoved', start[0] + 30, start[1] - 40, { buttons: 1 })
    await sleep(750)
    await p.mouse('mouseMoved', start[0] + 60, start[1] - 80, { buttons: 1 })
    await p.mouse('mouseReleased', start[0] + 60, start[1] - 80)
    await sleep(350)
    await p.click(back)
    await sleep(350)
    const slow = await p.center(`document.querySelector('[data-band="6"]')`)
    assert.ok(Math.hypot(slow[0] - start[0], slow[1] - start[1]) < 2, `back to a stop on the way: ${slow} instead of ${start}`)
    assert.deepEqual(await can(), [false, true])
    const once = await drag(6, 40, -60)
    const first = await sound()
    const twice = await drag(6, 60, 90)
    const second = await sound()
    assert.ok(Math.hypot(twice[0] - once[0], twice[1] - once[1]) > 80)
    // To where the point was let go, not a pixel at a time.
    await p.click(back)
    await sleep(350)
    const returned = await p.center(`document.querySelector('[data-band="6"]')`)
    assert.ok(Math.hypot(returned[0] - once[0], returned[1] - once[1]) < 2, `${returned} instead of ${once}`)
    assert.deepEqual([await sound(), await can(), await p.run(`document.querySelectorAll('.point.active').length`)], [first, [true, true], 1])
    await p.shot('steps')
    await p.click(back)
    await sleep(350)
    const home = await p.center(`document.querySelector('[data-band="6"]')`)
    assert.ok(Math.hypot(home[0] - start[0], home[1] - start[1]) < 2)
    assert.deepEqual([await pressed(), await can()], ['Очень сильный бас', [false, true]], 'the preset is the chosen one again')
    // By the keys everybody knows, in the Russian layout too.
    const keys = async (key, code, modifiers = 2) => {
      await p.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, modifiers })
      await p.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, modifiers })
      await sleep(80)
    }
    await keys('н', 'KeyY')
    await keys('Я', 'KeyZ', 10)
    assert.deepEqual([await sound(), await can()], [second, [true, false]])
    await keys('я', 'KeyZ')
    assert.equal(await sound(), first)
    // In a field they belong to the text.
    await p.run(`${labelled('Частота, Гц')}.focus()`)
    const count = await p.count()
    await keys('z', 'KeyZ')
    assert.equal(await p.count(), count)
    // Nor do they pull a point out of the hand.
    await p.key('Escape')
    const [hx, hy] = await p.center(`document.querySelector('[data-band="6"]')`)
    await p.mouse('mousePressed', hx, hy)
    await p.mouse('mouseMoved', hx + 20, hy + 20, { buttons: 1 })
    await sleep(80)
    const inHand = await p.count()
    await keys('z', 'KeyZ')
    assert.equal(await p.count(), inHand)
    await p.mouse('mouseReleased', hx + 20, hy + 20)
    await sleep(80)
    await keys('z', 'KeyZ')
    assert.equal(await sound(), first)
    // Windows moves the window by its header and does not say when the button comes up. The next move of the mouse shows it.
    const [bx, by] = await p.center(`document.querySelector('.brand')`)
    await p.mouse('mousePressed', bx, by)
    await p.mouse('mouseMoved', bx + 5, by + 5, { buttons: 0, button: 'none' })
    await p.run(`document.querySelector('#air').focus()`)
    for (let i = 0; i < 2; i++) {
      await p.key('ArrowRight')
      await sleep(700)
    }
    await keys('z', 'KeyZ')
    assert.notEqual(await sound(), first, 'two changes a while apart have become one')
    await keys('z', 'KeyZ')
    assert.equal(await sound(), first)
    await p.mouse('mouseReleased', bx, by)
    // A new change closes the way ahead. A preset, a slider, a new point and a deleted one are steps like any other.
    await p.run(`${button('Больше баса')}.click()`)
    await sleep(80)
    assert.deepEqual(await can(), [true, false])
    const preset = await sound()
    await p.click(`document.querySelector('#air')`)
    await p.click(labelled('Добавить точку'))
    const added = (await bands(p)).length
    await p.click(button('Удалить'))
    assert.equal((await bands(p)).length, added - 1)
    await p.click(back)
    assert.deepEqual([(await bands(p)).length, await p.run(`document.querySelector('.point.active')`)], [added, null])
    await p.click(back)
    await p.click(back)
    assert.deepEqual([await sound(), await pressed()], [preset, 'Больше баса'])
    await p.click(back)
    assert.equal(await sound(), first)
    // Each application has steps of its own, and there are none while its sound is not changed.
    await p.click(row('foobar2000'))
    assert.deepEqual(await can(), [false, false])
    await p.click(row('Chrome'))
    assert.deepEqual(await can(), [true, true])
    await p.click(labelled('Обработка: Chrome'))
    assert.deepEqual(await can(), [false, false])
    await fine(p)
    await p.close()
  },

  /** A new version tells about itself, and the user decides. */
  async update() {
    const p = await open('?view=1', 1180, 700)
    const message = () => p.run(`document.querySelector('.offer')?.innerText.replace(/\\s+/g, ' ') ?? null`)
    const card = () => p.run(`document.querySelector('.settings')?.innerText ?? null`)
    const dot = () => p.run(`document.querySelector('.foot .dot') !== null`)
    const news = async (update) => (await p.run(`news.update = ${JSON.stringify(update)}`), await sleep(120))
    // Asked by hand: nothing new, no network, something new.
    assert.deepEqual([await message(), await dot()], [null, false])
    await p.click(button('Настройки'))
    await p.click(button('Проверить обновления'))
    await sleep(60)
    assert.match(await card(), /Установлена последняя версия/)
    await p.shot('update-none')
    await p.run(`news.look = 'нет связи с GitHub'`)
    await p.click(button('Проверить обновления'))
    await sleep(60)
    assert.match(await card(), /Не получилось проверить: нет связи с GitHub/)
    // The answer is under the name of the button, not at the end of it, and inside its plate.
    const [name, said, plate] = await p.run(`(()=>{const b=${button('Проверить обновления')},t=document.createTreeWalker(b,NodeFilter.SHOW_TEXT).nextNode(),r=document.createRange();r.selectNodeContents(t);return [r,b.querySelector('small'),b].map((e)=>e.getBoundingClientRect()).map(({left,top,bottom})=>({left,top,bottom}))})()`)
    assert.ok(said.top >= name.bottom - 1 && Math.abs(said.left - name.left) < 1, `the answer is at ${said.left}, ${said.top}, the name ends at ${name.left}, ${name.bottom}`)
    assert.ok(name.top - plate.top >= 5 && plate.bottom - said.bottom >= 5, `spare over the name ${name.top - plate.top}, under the answer ${plate.bottom - said.bottom}`)
    await p.shot('update-no-answer')
    p.errors.length = 0
    await p.key('Escape')
    await p.click(button('Настройки'))
    assert.doesNotMatch(await card(), /Не получилось/)
    await news({ version: '1.1.0', progress: null })
    assert.match(await card(), /Обновить до версии 1\.1\.0/)
    await p.shot('update-settings')
    await p.key('Escape')
    // By itself, over the window.
    assert.deepEqual([await message(), await dot()], ['Вышел FenEQ 1.1.0 Обновить Позже', true])
    await p.shot('update-offer')
    await p.click(button('Позже'))
    await sleep(120)
    assert.deepEqual([await message(), await dot(), await p.last('install_update')], [null, true, undefined])
    // Put off is not lost.
    await p.click(button('Настройки'))
    await p.click(button('Обновить до версии 1.1.0'))
    assert.deepEqual([await card(), (await p.last('install_update')) !== undefined], [null, true])
    await news({ version: '1.1.0', progress: 42 })
    assert.equal(await message(), 'Скачиваю FenEQ 1.1.0, 42 %')
    await p.shot('update-progress')
    await p.click(button('Настройки'))
    assert.equal(await p.run(`${button('Обновить до версии')}.disabled`), true)
    await p.key('Escape')
    await news({ version: '1.1.0', progress: 100 })
    assert.equal(await message(), 'Ставлю FenEQ 1.1.0, окно откроется снова')
    // It did not work out: said in words, and the offer is back after that.
    await news({ version: '1.2.0', progress: null })
    await p.run(`desk.refuses = 'install_update'`)
    await p.click(button('Обновить'))
    await news({ version: '1.2.0', progress: 42 })
    assert.equal(await message(), 'Скачиваю FenEQ 1.2.0, 42 %')
    await news({ version: '1.2.0', progress: null })
    assert.match(await p.run(`document.querySelector('.notice').textContent`), /Не удалось обновить: нет прав/)
    await p.shot('update-failed')
    await p.click(button('Понятно'))
    assert.equal(await message(), 'Вышел FenEQ 1.2.0 Обновить Позже')
    p.errors.length = 0
    // Beside the longest name in the narrowest window, and with nothing on the screen but itself.
    await fine(p)
    await p.close()
    for (const [at, name] of [['?state=tabs&view=1', 'tabs'], ['?state=empty', 'empty']]) {
      const q = await open(at, 1180, 700)
      await q.run(`tabs.forEach((t) => (t.title = 'Очень длинное название вкладки, которое никуда не помещается '.repeat(4))); news.update = { version: '10.10.10', progress: null }`)
      await sleep(150)
      const spare = await q.run(`(()=>{const o=document.querySelector('.offer').getBoundingClientRect();const near=[...document.querySelectorAll('.top > :not(.offer), .corner > :not(.offer), .window-buttons')].map((e)=>e.getBoundingClientRect());return Math.min(...near.map((r)=>Math.max(o.left-r.right,r.left-o.right)))})()`)
      assert.ok(spare >= 8, `${name}: ${spare} px between the message and its neighbours`)
      await q.shot(`update-${name}`)
      await fine(q)
      await q.close()
    }
  },

  /** About the program: what it is, how it starts, and what can be done without a button for it. */
  async settings() {
    const p = await open('?view=1', 1180, 700)
    const text = () => p.run(`document.querySelector('.settings')?.innerText ?? null`)
    const toggle = labelled('Запускать вместе с Windows')
    const [plus, gear] = [await p.center(button('Добавить приложение')), await p.center(button('Настройки'))]
    assert.ok(Math.abs(plus[0] - gear[0]) < 1 && gear[1] - plus[1] > 40 && gear[1] - plus[1] < 60, `${plus} ${gear}`)
    await p.click(button('Настройки'))
    const spare = await p.run(`(()=>{const m=document.querySelector('.settings').getBoundingClientRect();return Math.min(m.left,m.top,innerWidth-m.right,innerHeight-m.bottom)})()`)
    assert.ok(spare >= 0, `the settings are ${spare} px outside`)
    assert.match(await text(), /FenEQ[^]*Версия 1\.0\.0[^]*Автор kenji1337[^]*Запускать вместе с Windows/)
    await p.shot('settings')
    // Only the user switches it, and it shows what came of it.
    assert.equal(await p.last('set_autostart'), undefined)
    assert.equal(await p.run(`${toggle}.ariaChecked`), 'false')
    await p.click(toggle)
    assert.deepEqual([await p.last('set_autostart'), await p.run(`${toggle}.ariaChecked`)], [{ on: true }, 'true'])
    await p.run(`desk.refuses = 'autostart'`)
    await p.click(toggle)
    assert.deepEqual([await p.run(`${toggle}.ariaChecked`), /Не получилось: нет прав/.test(await text())], ['true', true])
    p.errors.length = 0
    await p.run(`desk.refuses = 'in silence'`)
    await p.click(toggle)
    assert.deepEqual([await p.run(`${toggle}.ariaChecked`), /Не получилось: Windows оставила как было/.test(await text())], ['true', true])
    await p.run(`desk.refuses = ''; desk.autostart = null`)
    await p.key('Escape')
    assert.equal(await text(), null)
    await p.click(button('Настройки'))
    assert.deepEqual([await p.run(`${toggle}.disabled`), /Windows не ответила/.test(await text())], [true, true])
    await p.click(button('Страница FenEQ на GitHub'))
    assert.deepEqual([await p.last('show_project') !== undefined, await text()], [true, null])
    await p.run(`desk.refuses = 'show_project'`)
    await p.click(button('Настройки'))
    await p.click(button('Страница FenEQ на GitHub'))
    assert.match(await p.run(`document.querySelector('.notice').textContent`), /Не удалось открыть браузер: нет прав/)
    await p.click(button('Понятно'))
    p.errors.length = 0
    await p.run(`desk.refuses = ''`)
    await p.click(button('Настройки'))
    await p.click(button('Папка с настройками'))
    assert.deepEqual([await p.last('show_data') !== undefined, await text()], [true, null])
    await p.click(button('Настройки'))
    await p.click(button('Выйти'))
    assert.ok((await p.last('quit')) !== undefined)
    await fine(p)
    await p.close()
    // Whatever has happened to the sound, the program can be left.
    const q = await open('?state=failure', 1180, 700)
    await q.click(button('Настройки'))
    assert.equal(await q.run(`!!${button('Выйти')}`), true)
    await q.close()
  },

  /** The menu of the icon by the clock. The window itself is checked with the real program. */
  async tray() {
    const p = await open('?window=tray', 312, 170)
    const [width, height] = await p.run(`(()=>{const r=document.querySelector('.tray').getBoundingClientRect();return [r.width,r.height]})()`)
    assert.deepEqual(await p.last('size_tray'), { width, height })
    await p.size(width, height)
    await p.shot('tray')
    assert.deepEqual(await p.run(`[...document.querySelectorAll('.tray button')].map(b => b.ariaLabel ?? b.innerText.split('\\n')[0].trim())`), ['Открыть FenEQ', 'Запускать вместе с Windows', 'Выйти'])
    assert.equal(await p.last('set_autostart'), undefined)
    await p.click(labelled('Запускать вместе с Windows'))
    assert.deepEqual([await p.last('set_autostart'), await p.run(`${labelled('Запускать вместе с Windows')}.ariaChecked`)], [{ on: true }, 'true'])
    // Changed in the big window meanwhile: it is read anew whenever the menu comes up.
    await p.run(`desk.autostart = false; window.dispatchEvent(new Event('asked'))`)
    await sleep(80)
    assert.equal(await p.run(`${labelled('Запускать вместе с Windows')}.ariaChecked`), 'false')
    await p.run(`desk.refuses = 'autostart'`)
    await p.click(labelled('Запускать вместе с Windows'))
    assert.match(await p.run(`document.querySelector('.tray').innerText`), /Не получилось: нет прав/)
    // What does not fit makes it taller, and the program is told.
    await p.run(`document.querySelector('.tray small').append(' и ещё много слов о том, почему Windows не даёт этого сделать')`)
    await sleep(80)
    const taller = await p.last('size_tray')
    assert.ok(taller.height > height + 10 && taller.height === (await p.run(`document.querySelector('.tray').offsetHeight`)), JSON.stringify(taller))
    await p.size(width, taller.height)
    // It was closed with a button chosen by the arrows, and is open again.
    await p.key('ArrowDown')
    assert.equal(await p.run(`document.activeElement.matches('button') && getComputedStyle(document.activeElement).outlineStyle`), 'solid')
    await p.run(`window.dispatchEvent(new Event('asked'))`)
    assert.deepEqual(await p.run(`[document.activeElement.tagName, document.documentElement.hasAttribute('data-tab')]`), ['BODY', false])
    // The program asks before every show, and shows nothing without an answer. What went wrong the last time is forgotten.
    await sleep(120)
    assert.deepEqual(await p.last('size_tray'), { width, height })
    const told = () => p.run(`calls.filter(([name]) => name === 'size_tray').length`)
    const before = await told()
    await p.run(`window.dispatchEvent(new Event('asked'))`)
    await sleep(120)
    assert.equal(await told(), before + 1)
    // Windows may be slow to answer. The menu is not.
    await p.run(`desk.slow = true; window.dispatchEvent(new Event('asked'))`)
    await sleep(300)
    assert.equal(await told(), before + 2)
    await p.run(`desk.slow = false`)
    // What does not work is said in the menu itself.
    await p.run(`desk.refuses = 'open_main'`)
    await p.click(button('Открыть FenEQ'))
    assert.match(await p.run(`document.querySelector('.tray').innerText`), /Не получилось: нет прав/)
    await p.run(`desk.refuses = ''; ${labelled('Запускать вместе с Windows')}.focus()`)
    p.errors.length = 0
    p.errors.length = 0
    for (const [key, name] of [['ArrowDown', 'Выйти'], ['ArrowDown', 'Открыть'], ['ArrowUp', 'Выйти']]) {
      await p.key(key)
      assert.match(await p.run(`document.activeElement.innerText`), new RegExp(name))
    }
    await p.key('Escape')
    assert.ok((await p.last('close_tray')) !== undefined)
    await p.click(button('Открыть FenEQ'))
    await p.click(button('Выйти'))
    // It has the page of the big window, but must not speak for it: the picture there would stop.
    const loud = await open('')
    assert.deepEqual([await p.last('play_original'), (await loud.last('play_original')) !== undefined], [undefined, true])
    await loud.close()
    assert.deepEqual([(await p.last('open_main')) !== undefined, (await p.last('quit')) !== undefined], [true, true])
    await fine(p)
    await p.close()
  },

  async original() {
    const p = await open('?view=1')
    const [x, y] = await p.center(button('Как было'))
    const mark = () => p.run(`${button('Как было')}.getAttribute('aria-pressed')`)
    const both = async (playing) => assert.deepEqual([await p.last('play_original'), await mark()], [{ target: playing ? 'chrome.exe' : null }, String(playing)])
    // Held.
    await p.mouse('mousePressed', x, y)
    await sleep(450)
    await both(true)
    await p.shot('original')
    await p.mouse('mouseReleased', x, y)
    await sleep(80)
    await both(false)
    // Released far away from the button.
    await p.mouse('mousePressed', x, y)
    await p.mouse('mouseMoved', x, y + 300, { buttons: 1 })
    await p.mouse('mouseReleased', x, y + 300)
    await sleep(80)
    await both(false)
    // Clicked, and clicked again.
    await p.click(button('Как было'))
    await both(true)
    await sleep(500)
    await both(true)
    await p.click(button('Как было'))
    await both(false)
    // Clicked and forgotten: the window is no longer the one in use.
    await p.click(button('Как было'))
    await both(true)
    await p.run(`window.dispatchEvent(new Event('blur'))`)
    await both(false)
    // Held by a key that is released somewhere else.
    await p.run(`${button('Как было')}.focus()`)
    await p.send('Input.dispatchKeyEvent', { type: 'keyDown', key: ' ', code: 'Space' })
    await both(true)
    await p.run(`${labelled('Вид окна')}.focus()`)
    await both(false)
    await p.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ' ', code: 'Space' })
    // By the keyboard, and never left on after a move to another application.
    await p.run(`${button('Как было')}.focus()`)
    await p.key('Enter')
    await both(true)
    await p.click(button('Counter-Strike'))
    assert.deepEqual(await p.last('play_original'), { target: null })
    await fine(p)
    await p.close()
  },

  async sources() {
    const p = await open('?view=1')
    await p.click(button('Counter-Strike'))
    assert.deepEqual(await p.last('show'), { target: 'cs2.exe' })
    await p.shot('off')
    await p.click(button('Включить'))
    const { target, source } = await p.last('set_source')
    assert.deepEqual([target, source.on, source.title, source.sound.bands.length], ['cs2.exe', true, 'Counter-Strike 2', 0])
    await p.shot('flat')
    assert.match(await p.run(`document.querySelector('.plot').innerText`), /Двойной клик по графику ставит точку/)
    // What is switched on is over the line, sounding or not. What sounds goes first.
    const groups = `[...document.querySelectorAll('.group')].map(g => [g.ariaLabel, ...[...g.querySelectorAll('.pick')].map(e => e.ariaLabel.split(', ')[0].split(' ')[0])])`
    const [over, under] = [['С обработкой', 'Counter-Strike', 'Chrome', 'foobar2000'], ['Без обработки', 'Приложение', 'Discord']]
    assert.deepEqual(await p.run(groups), [over, under])
    await point(p, 'foobar2000')
    await p.click(`document.querySelector('.card .switch')`)
    assert.equal((await p.last('set_source')).source.on, false)
    assert.deepEqual(await p.run(groups), [over, under], 'switched off, it must not go from under the hand')
    // Nor does another one take its place under the right button.
    await p.right(row('foobar2000'))
    await p.right(row('foobar2000'))
    assert.deepEqual([(await p.last('set_source')).target, await p.run(groups)], ['foobar2000.exe', [over, under]])
    // Once the pointer is away, it slides to where it belongs.
    await p.mouse('mouseMoved', 700, 400, { buttons: 0 })
    await sleep(500)
    assert.deepEqual(await p.run(groups), [over.slice(0, 3), [...under, 'foobar2000']])
    const height = `Math.round(${row('Counter-Strike 2')}.getBoundingClientRect().top)`
    // Nothing is held while the pointer is elsewhere: the switch of the header moves it at once.
    const way = await p.run(`(async()=>{const seen=[${height}];document.querySelector('.power').click();const end=performance.now()+600;while(performance.now()<end){await new Promise(requestAnimationFrame);seen.push(${height})}return [...new Set(seen)]})()`)
    const [from, there] = [way[0], way.at(-1)]
    assert.deepEqual(await p.run(groups), [['С обработкой', 'Chrome'], ['Без обработки', 'Приложение', 'Counter-Strike', 'Discord', 'foobar2000']])
    assert.ok(there > from && way.length > 4 && way.every((v, i) => !i || v > way[i - 1]), `it jumps instead of sliding: ${way}`)
    // By the keyboard it is the same press again and again, wherever the icon goes.
    const menuKey = () => p.run(`document.activeElement.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))`)
    const focused = `document.activeElement.ariaLabel?.split(', ')[0]`
    await p.run(`${row('Discord')}.focus()`)
    for (const part of [0, 1]) {
      await menuKey()
      await sleep(300)
      assert.deepEqual([(await p.run(groups))[part].includes('Discord'), await p.run(focused)], [true, 'Discord'])
    }
    // The switch of the header moves the icon too, but keeps the focus for itself.
    for (let i = 0; i < 2; i++) {
      await p.run(`document.querySelector('.power').focus(); document.activeElement.click()`)
      await sleep(300)
      assert.equal(await p.run(`document.activeElement.className`), 'power')
    }
    // The window may be hidden from under the pointer, which nobody tells it.
    await point(p, 'Discord')
    await p.right(row('Discord'))
    await sleep(200)
    assert.ok((await p.run(groups))[1].includes('Discord'))
    await p.run(`window.dispatchEvent(new Event('blur'))`)
    await sleep(400)
    assert.ok((await p.run(groups))[0].includes('Discord'), 'the order is held for a pointer that has gone')
    await p.mouse('mouseMoved', 700, 400, { buttons: 0 })
    await p.run(`${row('Discord')}.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))`)
    await sleep(300)
    // Real pictures where there are any, letters where there are none.
    assert.deepEqual(await p.run(`[...document.querySelectorAll('.source .icon')].map(e => e.querySelector('img')?.naturalWidth > 0 || e.textContent).sort()`), ['F', true, true, true, 'П'])
    // A closed program cannot be asked for its icon, so the last one is kept.
    const closed = `[...document.querySelectorAll('.source.closed .icon')].map(e => e.querySelector('img')?.src ?? e.textContent)`
    // The icon of what plays breathes, and only that one.
    const breath = (name) => p.run(`(async()=>{const h=${row(name)}.querySelector('.halo');const seen=new Set();for(let i=0;i<20;i++){seen.add(h.style.opacity);await new Promise(r=>setTimeout(r,40))}return [seen.size > 3, [...seen].some(v => +v > 0)]})()`)
    assert.deepEqual([await breath('Counter-Strike 2'), await breath('Discord')], [[true, true], [false, false]])
    await p.run(`(()=>{const all=JSON.parse(localStorage.getItem('icons'));all['foobar2000.exe']=all['cs2.exe'];localStorage.setItem('icons',JSON.stringify(all))})()`)
    await p.reload()
    assert.match((await p.run(closed)).join(), /^data:image/)
    // Silent, it can be taken off the list, and everything else moves up.
    await p.click(row('foobar2000'))
    assert.equal(await p.run(`document.querySelector('.where').textContent`), 'Сейчас не звучит. Обработка включится сама')
    await p.shot('silent-app')
    await p.mouse('mouseMoved', 700, 400, { buttons: 0 })
    await point(p, 'foobar2000')
    await p.click(button('Убрать из списка'))
    assert.equal(await card(p), null)
    const { source: gone } = await p.last('set_source')
    assert.deepEqual([gone.on, gone.hidden, gone.sound.bands.length > 0], [false, true, true])
    assert.deepEqual([await p.run(groups), await p.run(`document.querySelector('h1').textContent !== 'foobar2000'`)], [[['С обработкой', 'Chrome'], ['Без обработки', 'Приложение', 'Counter-Strike', 'Discord']], true])
    // What sounds is there anyway, so there is nothing to take off.
    await point(p, 'Discord')
    assert.deepEqual(await card(p), ['Discord', 'Обработка', 'Без изменений'])
    await fine(p)
    await p.close()
  },

  /** Switched off, everything that changes the sound is grey and does not answer. The one thing in colour is in the very middle. */
  async off() {
    const GREY = ['.plot', '.volume', '.depth, .columns', '.limit']
    for (const view of [1, 2, 3]) {
      const p = await open(`?view=${view}`, view === 1 ? 1180 : 1376, view === 1 ? 700 : 869)
      const looks = () => p.run(`${JSON.stringify(GREY)}.map(q => document.querySelector(q)).filter(e => e && !e.parentElement.closest('.depth')).map(e => {const s=getComputedStyle(e);return s.opacity+' '+s.filter+' '+e.inert})`)
      const bright = await looks()
      assert.deepEqual([...new Set(bright)], ['1 none false'])
      // Comparing with the original is not switching off.
      await p.click(button('Как было'))
      await sleep(320)
      assert.deepEqual(await looks(), bright)
      await p.click(button('Как было'))
      await p.click(`document.querySelector('.power')`)
      await sleep(600)
      assert.deepEqual([...new Set(await looks())], ['0.4 grayscale(1) blur(3px) true'])
      // The line of 0 dB goes right between the words and the button, and touches neither.
      const { aside, over, under } = await p.run(`(()=>{const [w,b,g,v,z]=['.untouched p','.untouched button','.plot','.volume','.db.zero'].map(q=>document.querySelector(q).getBoundingClientRect()),mid=(a,b)=>(a+b)/2;return {aside:[w,b].map(r=>mid(r.left,r.right)-mid(g.left,v.right)),over:z.top-w.bottom,under:b.top-z.top}})()`)
      assert.ok(aside.every((v) => Math.abs(v) <= 1), `view ${view}: ${aside} px aside`)
      assert.ok(over >= 14 && Math.abs(over - under) <= 1.5, `view ${view}: the line is ${over} px under the words and ${under} px over the button`)
      await p.shot(`switched-off-${view}`)
      // A press on what is grey does nothing.
      const sent = () => p.run(`calls.filter(([name]) => name === 'set_source').length`)
      const before = await sent()
      for (const at of [`document.querySelector('#volume')`, `document.querySelector('#weight')`]) await p.click(at)
      assert.equal(await sent(), before)
      await fine(p)
      await p.click(button('Включить'))
      await sleep(600)
      assert.deepEqual([await looks(), await p.run(`document.querySelector('.untouched')`), (await p.last('set_source')).source.on], [bright, null, true])
      await p.close()
    }
  },

  /** An outline is for those who go by Tab. After a press of the mouse and Escape nothing may light up. */
  async rings() {
    const p = await open('?view=1')
    const lit = () => p.run(`[...document.querySelectorAll('*')].filter(e => {const s=getComputedStyle(e);return s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0}).map(e => (e.ariaLabel ?? e.id) || e.className || e.tagName)`)
    const POINT = `document.querySelector('[data-band="0"]')`
    const presses = {
      'more': `document.querySelector('.more')`, 'look': `document.querySelector('.look')`, 'add': labelled('Добавить приложение'), 'settings': `document.querySelector('.foot > .popup:last-child button')`,
      'preset': button('Больше баса'), 'point': POINT, 'shapes': `document.querySelector('.kind')`, 'slider': `document.querySelector('#air')`, 'volume': `document.querySelector('#volume')`,
      'icon': row('Discord'), 'invitation': button('Включить'), 'power': `document.querySelector('.power')`,
    }
    for (const [name, at] of Object.entries(presses)) {
      // Its shapes are there only while a point is chosen.
      if (name === 'shapes') await p.click(POINT)
      assert.equal(await p.run(`!!(${at})`), true, name)
      // The keyboard has been used before, and then the mouse is taken.
      await p.key('Tab')
      await p.click(at)
      await sleep(60)
      assert.deepEqual(await lit(), [], `${name}, pressed`)
      for (const key of ['Escape', 'Escape', 'Shift']) await p.key(key)
      assert.deepEqual(await lit(), [], `${name}, after Escape`)
    }
    // By the right button too, and with a field that has had the focus.
    // There are more presets than fit, and what was pressed last is what is in sight.
    await p.run(`${button('Больше баса')}.scrollIntoView({ inline: 'nearest' })`)
    await p.right(button('Больше баса'))
    await p.click(button('Переименовать'))
    await p.key('Escape')
    assert.deepEqual(await lit(), [], 'renaming')
    // Whoever goes by Tab sees where they are, until Escape.
    await p.key('Tab')
    assert.equal((await lit()).length, 1)
    await p.key('Escape')
    assert.deepEqual(await lit(), [], 'Tab and Escape')
    await fine(p)
    await p.close()
  },

  /** Chrome went silent, was switched off, and could not be found again. */
  async add() {
    const p = await open('?view=1&short')
    const list = () => p.run(`[...document.querySelectorAll('.pick')].map(e => e.ariaLabel.split(', ')[0])`)
    await p.click(labelled('Обработка: Chrome'))
    await p.run(`apps.splice(0, 1)`)
    await sleep(120)
    assert.deepEqual(await list(), ['foobar2000', 'Counter-Strike 2', 'Discord', 'Chrome'])
    assert.equal(await p.run(`document.querySelector('h1').textContent`), 'Chrome')
    await point(p, 'Chrome')
    await p.click(button('Убрать из списка'))
    assert.deepEqual(await list(), ['foobar2000', 'Counter-Strike 2', 'Discord'])

    await p.click(button('Добавить приложение'))
    const offered = `[...document.querySelectorAll('.found button')].map(e => e.innerText.replace(/\\s+/g, ' ').trim())`
    assert.deepEqual((await p.run(offered)).slice(0, 3).map((t) => t.replace(/^[A-Z] /, '')), ['Chrome', 'Steam', 'Telegram'])
    // A line between each two, and none before the first.
    assert.deepEqual(await p.run(`[...document.querySelectorAll('.found button')].map(e => getComputedStyle(e, '::before').height)`), ['auto', '1px', '1px', '1px'])
    const spare = await p.run(`(()=>{const m=document.querySelector('.apps').getBoundingClientRect();return Math.min(m.left,m.top,innerWidth-m.right,innerHeight-m.bottom)})()`)
    assert.ok(spare >= 0, `the menu is ${spare} px outside`)
    await p.shot('add')
    await p.click(`document.querySelectorAll('.found button')[0]`)
    assert.deepEqual([await p.run(`document.querySelector('.apps')`), await p.run(`document.querySelector('h1').textContent`)], [null, 'Chrome'])
    const { target, source } = await p.last('set_source')
    assert.deepEqual([target, source.on, source.preset, 'hidden' in source], ['chrome.exe', true, 'Очень сильный бас', false], 'it comes back with the sound it had')
    // One that has never sounded, by the keyboard.
    await p.run(`${button('Добавить приложение')}.focus()`)
    await p.key('Enter')
    await sleep(80)
    await p.run(`document.querySelectorAll('.found button')[1].focus()`)
    await p.key('Enter')
    assert.deepEqual([(await p.last('set_source')).target, await p.last('show'), (await list()).includes('Steam')], ['steam.exe', { target: 'steam.exe' }, true])
    await p.click(button('Добавить приложение'))
    assert.deepEqual(await p.run(`[...document.querySelectorAll('.there')].length`), 2)
    await p.key('Escape')
    assert.equal(await p.run(`document.querySelector('.apps')`), null)
    // By its file; then the user changes their mind; then the file is no program.
    const choose = async (answer) => {
      await p.run(`desk.chosen = ${JSON.stringify(answer)}`)
      await p.click(button('Добавить приложение'))
      await p.click(button('Выбрать файл программы'))
    }
    await choose({ id: 'aimp.exe', title: 'AIMP' })
    assert.deepEqual([(await p.last('set_source')).target, await p.run(`document.querySelector('h1').textContent`)], ['aimp.exe', 'AIMP'])
    const sent = await p.count()
    await choose(null)
    assert.deepEqual([await p.count(), await p.run(`document.querySelector('.notice')`)], [sent, null])
    await fine(p)
    // Asked while the menu was closed and opened again: only the last answer counts.
    const said = () => p.run(`[document.querySelector('.apps p').textContent, document.querySelectorAll('.found button').length]`)
    await p.run(`desk.open = 'нет ответа'`)
    await p.click(button('Добавить приложение'))
    assert.deepEqual(await said(), ['Не удалось узнать, что открыто: нет ответа', 0])
    await p.click(button('Добавить приложение'))
    await p.run(`desk.open = []`)
    await p.click(button('Добавить приложение'))
    assert.deepEqual(await said(), ['Открытых программ не видно', 0])
    await p.key('Escape')
    await p.run(`desk.open = [{ id: 'vlc.exe', title: 'VLC' }]`)
    await p.click(button('Добавить приложение'))
    assert.deepEqual(await said(), ['Сейчас открыто', 1])
    await p.key('Escape')
    await p.run(`calls.length = 0`)
    await choose('«readme» не похоже на программу')
    assert.match(await p.run(`document.querySelector('.notice').textContent`), /Программа не добавлена: «readme» не похоже на программу/)
    assert.equal(await p.count(), 0)
    await p.close()
  },

  /** The window has no title bar, so everything it did has to be here. */
  async frame() {
    const p = await open('?view=1', 1180, 700)
    const asked = async (command) => (await p.last(`plugin:window|${command}`)) !== undefined
    assert.deepEqual([await asked('minimize'), await asked('close')], [false, false])
    await p.click(labelled('Свернуть'))
    assert.equal(await asked('minimize'), true)
    await p.run(`${labelled('Развернуть')}.click()`)
    await p.size(1500, 900)
    await sleep(200)
    assert.equal(await p.run(`${labelled('Уменьшить')} !== null && ${labelled('Развернуть')} === null`), true)
    await p.shot('large')
    // In the very corner of a large window there is the cross, whatever is open.
    for (const [x, y] of [[1499, 0], [1499, 73], [1452, 0]]) assert.equal(await p.run(`document.elementFromPoint(${x},${y}).closest('button')?.ariaLabel`), 'Закрыть', `${x}, ${y}`)
    await p.mouse('mousePressed', 1499, 0)
    await p.mouse('mouseReleased', 1499, 0)
    await sleep(60)
    assert.equal(await asked('close'), true)
    // The window is moved by any empty place at the top or on the left, and never by what can be pressed.
    await p.size(1180, 700)
    await p.run(dragging())
    const moves = async (x, y) => {
      const count = () => p.run(`calls.filter(([c]) => c === 'plugin:window|start_dragging').length`)
      const before = await count()
      await p.mouse('mousePressed', x, y)
      await p.mouse('mouseReleased', x, y)
      return (await count()) > before
    }
    const all = async (elements) => {
      const answers = []
      for (const element of elements) {
        // The row of presets may have moved on to the chosen one.
        await p.run(`(${element}).scrollIntoView({ block: 'nearest', inline: 'nearest' })`)
        answers.push(await moves(...(await p.center(element))))
      }
      return answers
    }
    assert.deepEqual([...(await all([`document.querySelector('.brand')`, `document.querySelector('h1')`])), await moves(600, 4), await moves(44, 95)], [true, true, true, true])
    assert.deepEqual(await all([`document.querySelector('.pick .icon')`, `document.querySelector('.power .icon')`, `document.querySelector('.plot')`, button('Больше баса'), button('Добавить приложение')]), [false, false, false, false, false])
    // More programs than fit: the bar at the side scrolls the list and leaves the window where it is.
    await p.key('Escape')
    await p.run(`desk.open = Array.from({ length: 30 }, (_, i) => ({ id: 'p' + i + '.exe', title: 'Программа ' + i }))`)
    await p.click(button('Добавить приложение'))
    const [bar, middle, top, bottom, outside] = await p.run(`(()=>{const f=document.querySelector('.found'),r=f.getBoundingClientRect(),m=document.querySelector('.apps').getBoundingClientRect();return [r.right-4,(r.top+r.bottom)/2,f.scrollHeight>f.clientHeight,f.offsetWidth>f.clientWidth,Math.min(m.left,m.top,innerWidth-m.right,innerHeight-m.bottom)]})()`)
    assert.deepEqual([top, bottom, outside >= 0], [true, true, true], `it scrolls, it has a bar, it is ${outside} px inside`)
    assert.equal(await moves(bar, middle), false, 'the scroll bar moves the window')
    await p.shot('add-many')
    assert.deepEqual(await all([`document.querySelector('.apps p')`]), [false])
    await p.key('Escape')
    await p.click(labelled('Вид окна'))
    const [edge, half, itself] = await p.run(`(()=>{const m=document.querySelector('.looks'),r=m.getBoundingClientRect(),x=r.left+3,y=(r.top+r.bottom)/2;return [x,y,document.elementFromPoint(x,y)===m]})()`)
    assert.deepEqual([itself, await moves(edge, half)], [true, false], 'a press beside the buttons of a menu moves the window')
    await p.key('Escape')
    await fine(p)
    // There is no other cross, so a silent refusal would look like a dead window.
    await p.run(`desk.refuses = 'close'`)
    await p.click(labelled('Закрыть'))
    assert.match(await p.run(`document.querySelector('.notice').textContent`), /Кнопка «Закрыть» не сработала: нет прав/)
    await p.close()
    for (const state of ['empty', 'failure']) {
      const q = await open(`?state=${state}`, 1180, 700)
      const [look, buttons] = await q.run(`[document.querySelector('.look'),document.querySelector('.window-buttons')].map(e=>{const r=e.getBoundingClientRect();return [r.left,r.right,r.top+r.height/2]})`)
      assert.ok(look[1] < buttons[0] && Math.abs(look[2] - buttons[2]) < 1.5, `${state}: ${look} ${buttons}`)
      assert.equal(await q.run(`${button('Добавить приложение')} !== undefined`), state === 'empty')
      await q.close()
    }
  },

  /** The chosen preset at the top and the chosen application on the left are of one piece with the sheet. */
  async sheet() {
    const places = `(()=>{const [s,r,c]=['.sheet','.source.active','.strip [aria-pressed=true]'].map(q=>document.querySelector(q)),[a,b,d]=[s,r,c].map(e=>e.getBoundingClientRect()),paint=e=>getComputedStyle(e).backgroundColor;return {top:a.top,left:a.left-b.right,gap:a.top-d.bottom,under:b.top-a.top,same:paint(s)===paint(r)&&paint(s)===paint(c),name:c.textContent}})()`
    const tops = new Set()
    for (const [query, width, height] of [['?view=1', 1360, 860], ['?view=2', 1180, 700], ['?view=3', 1180, 700], ['?state=trouble', 1180, 700], ['?state=tabs', 1180, 700]]) {
      const p = await open(query, width, height)
      const joined = async (what) => {
        await sleep(60)
        const { top, left, gap, under, same, name } = await p.run(places)
        assert.ok(Math.abs(left) < 0.6 && Math.abs(gap) < 0.6 && under >= 30 && same, `${query}, ${what}: ${JSON.stringify({ left, gap, under, same, name })}`)
        tops.add(top)
        return name
      }
      // The first row is the nearest to the round corner of the sheet.
      for (let i = 0, n = await p.run(`document.querySelectorAll('.pick').length`); i < n; i++) {
        await p.run(`document.querySelectorAll('.pick')[${i}].scrollIntoView({ block: 'center' })`)
        await p.click(`document.querySelectorAll('.pick')[${i}]`)
        assert.equal(await p.run(`document.querySelectorAll('.pick')[${i}].ariaCurrent`), 'true')
        await joined(`row ${i}`)
      }
      if (await p.run(`!!document.querySelector('.point')`)) {
        await p.run(`document.querySelector('.point').focus()`)
        await p.key('ArrowUp')
        assert.equal(await joined('a changed sound'), 'Свой')
      }
      await p.shot(`sheet-${query.slice(1).replace('=', '-')}`)
      await fine(p)
      await p.close()
    }
    assert.equal(tops.size, 1, `the sheet begins at ${[...tops]}`)
  },

  /** Under the pointer, a row next to the chosen one used to show a pale square from behind its round corner. */
  async hover() {
    const p = await open('?view=1&short')
    await p.click(row('Discord'))
    const [left, top, right, bottom] = await p.run(`(()=>{const r=document.querySelector('.source.active').getBoundingClientRect();return [r.left,r.top,r.right,r.bottom]})()`)
    // Colours right above and right below the round corners of the chosen row, where they meet the sheet.
    const corners = async () => {
      const { data } = await p.send('Page.captureScreenshot', { format: 'png', clip: { x: right - 20, y: top - 20, width: 20, height: bottom - top + 40, scale: 1 } })
      return p.run(`(async()=>{const i=new Image();i.src='data:image/png;base64,${data}';await i.decode();const c=new OffscreenCanvas(i.width,i.height),x=c.getContext('2d');x.drawImage(i,0,0);return [[19,3],[14,8],[17,14],[19,i.height-4],[14,i.height-9],[17,i.height-15]].map(([a,b])=>[...x.getImageData(a,b,1,1).data].slice(0,3).join())})()`)
    }
    await p.mouse('mouseMoved', 900, 400)
    await sleep(80)
    const calm = await corners()
    for (const name of ['Counter-Strike 2', 'Chrome']) {
      const [x, y] = await p.center(row(name))
      await p.mouse('mouseMoved', x, y)
      await sleep(80)
      await p.shot(`hover-${name.slice(0, 6)}`)
      assert.deepEqual(await corners(), calm, `${name} shows from under the chosen row`)
      assert.notEqual(await p.run(`getComputedStyle(${row(name)}.parentElement, '::before').content`), 'none', 'and still it is lit')
    }
    assert.ok(left > 0)
    await fine(p)
    await p.close()
  },

  /** A white frame stayed around whatever was clicked, as soon as any key was pressed: even the one that takes a screenshot. */
  async frames() {
    const p = await open('?view=1&short')
    const framed = () => p.run(`[...document.querySelectorAll('body *:not(.grip)')].filter(e => getComputedStyle(e).outlineStyle !== 'none' && getComputedStyle(e).outlineWidth !== '0px').map(e => e.className)`)
    for (const what of [row('Discord'), row('Chrome'), button('Больше баса'), `document.querySelector('[data-band="1"]')`, `document.querySelector('#weight')`, `document.querySelector('#volume')`]) {
      await p.click(what)
      for (const key of ['Shift', 'Meta', 'PrintScreen', 'ArrowUp']) {
        await p.key(key)
        assert.deepEqual(await framed(), [], `${what} after ${key}`)
      }
    }
    // Whoever goes by the keyboard sees where they are, until the mouse is used again.
    for (let i = 0; i < 3; i++) {
      await p.key('Tab')
      assert.equal((await framed()).length, 1)
    }
    await p.click(row('Discord'))
    await p.key('Shift')
    assert.deepEqual(await framed(), [])
    await fine(p)
    await p.close()
  },

  /** Only the point in the hand moves, every one is as high as its number, and what the chosen one does is seen as a shade under it. */
  async shade() {
    for (const view of [1, 2, 3]) {
      const p = await open(`?view=${view}`)
      const shade = () => p.run(`document.querySelector('.part')?.getAttribute('d') ?? null`)
      assert.equal(await shade(), null, 'nothing is chosen yet')
      await p.mouse('mouseMoved', ...(await p.center(`document.querySelector('[data-band="6"]')`)))
      await sleep(80)
      const under = await shade()
      assert.ok(under, 'the shade of the point under the pointer')
      for (const [i, dx, dy] of [[5, 30, -110], [9, -60, 90], [0, 20, 70], [2, 0, 60]]) {
        const [x, y] = await p.center(`document.querySelector('[data-band="${i}"]')`)
        const stood = await others(p, i)
        await p.mouse('mousePressed', x, y)
        const shapes = new Set()
        for (let k = 1; k <= 6; k++) {
          await p.mouse('mouseMoved', x + (dx * k) / 6, y + (dy * k) / 6, { buttons: 1 })
          await sleep(30)
          shapes.add(await shade())
        }
        assert.ok(shapes.size > 4 && !shapes.has(null), 'the shade follows the hand')
        const [px, py] = await p.center(`document.querySelector('[data-band="${i}"]')`)
        assert.ok(Math.hypot(px - x - dx, py - y - dy) < 2, `view ${view}, point ${i} is not under the hand`)
        await p.mouse('mouseReleased', x + dx, y + dy)
        await sleep(320)
        await asSaid(p, `view ${view}, point ${i}`)
        await summed(p, `view ${view}, point ${i}`)
        assert.deepEqual(await others(p, i), stood, `view ${view}: the others moved along with ${i}`)
      }
      // The hills do not lie on one another at the zero: each has melted away before it, in the colour of its own.
      const melted = await p.run(`[...document.querySelectorAll('.hill')].map(h=>{const paint=(e,by)=>h.querySelector(getComputedStyle(e)[by].match(/#[\\w-]+/)?.[0]??'none'),all=[paint(h.querySelector('.slope'),'stroke'),paint(h.querySelector('.rest, .part'),'fill')];return all.every(g=>g&&Math.abs(+g.getAttribute('y1')+ +g.getAttribute('y2')-600)<0.01&&+g.getAttribute('y1')<+g.getAttribute('y2'))&&[2,3].every(k=>all[0].querySelectorAll('stop')[k].getAttribute('stop-opacity')==='0')})`)
      assert.deepEqual(melted, Array(10).fill(true))
      // Away from the graph, the chosen point keeps its shade.
      await p.mouse('mouseMoved', 5, 5)
      await sleep(80)
      assert.ok(await shade())
      await p.shot(`shade-${view}`)
      await fine(p)
      await p.close()
    }
  },

  async presets() {
    const p = await open('?view=1')
    await p.click(button('Больше баса'))
    let { source } = await p.last('set_source')
    assert.deepEqual([source.preset, source.changed, source.sound.depth.weight], ['Больше баса', false, 0.55])
    // Every block has a picture, and it follows its slider.
    const drawn = (id) => p.run(`(()=>{const d=document.querySelector('#${id}').parentElement.querySelector('.body').getAttribute('d');return d})()`)
    assert.deepEqual(await p.run(`[...document.querySelectorAll('.blocks .body')].map(e => (e.getAttribute('d') ?? '')[0])`), Array(6).fill('M'))
    const tall = (path) => Math.max(...path.match(/v-[\d.]+/g).map((v) => +v.slice(2)))
    const before = tall(await drawn('air'))
    const slider = `document.querySelector('#air')`
    const [x, y] = await p.center(slider)
    await p.mouse('mouseMoved', x, y)
    await p.click(slider)
    await p.shot('depth')
    source = (await p.last('set_source')).source
    assert.ok(source.changed && Math.abs(source.sound.depth.air - 0.5) < 0.03)
    await sleep(100)
    assert.ok(tall(await drawn('air')) > before + 8, 'the picture must follow the slider')
    assert.deepEqual(await p.run(`[...document.querySelectorAll('.strip [aria-pressed=true]')].map(e => e.textContent)`), ['Свой'])
    await p.click(`document.querySelector('.more')`)
    assert.deepEqual(await p.run(`[...document.querySelectorAll('.strip .menu button')].map(b => b.textContent)`), ['Сохранить в «Больше баса»', 'Сохранить как…'])
    await p.shot('more')
    await p.click(button('Сохранить как'))
    await p.type('Чёткие голоса')
    await p.key('Enter')
    await sleep(80)
    const names = async () => (await p.last('set_presets')).presets.map((v) => v.name)
    const own = ['Для наушников', 'Очень сильный бас', 'Больше баса', 'Чёткие голоса', 'Для ночи']
    assert.deepEqual(await names(), [...own, 'Чёткие голоса 2'], 'a taken name must not replace a preset')
    assert.equal((await p.last('set_source')).source.preset, 'Чёткие голоса 2')

    // Any sound can be deleted, but for the one without changes.
    await p.click(`document.querySelector('.more')`)
    await p.click(button('Удалить «Чёткие голоса 2»'))
    assert.deepEqual(await names(), own)
    // The sound is still here, but there is no preset to save it into.
    await p.click(`document.querySelector('.more')`)
    assert.deepEqual(await p.run(`[...document.querySelectorAll('.strip .menu button')].map(b => b.textContent)`), ['Сохранить как…'])
    await p.key('Escape')
    await p.run(`${chip('Обычный')}.click()`)
    await p.click(`document.querySelector('.more')`)
    assert.equal(await p.run(`${button('Удалить')} === undefined`), true)
    await p.key('Escape')
    // What is not deleted yet cannot come back.
    assert.equal(await p.run(`${button('Вернуть готовые')} === undefined`), true)
    // One's own is gone for good, one that comes with the program can be brought back.
    await p.run(`${chip('Глубокий бас')}.click()`)
    await p.click(`document.querySelector('.more')`)
    await p.click(button('Удалить «Глубокий бас»'))
    assert.deepEqual((await p.last('set_presets')).strip.removed, ['Глубокий бас'])
    await p.click(`document.querySelector('.more')`)
    await p.click(button('Вернуть готовые'))
    assert.equal(await p.run(`!!${chip('Глубокий бас')}`), true)
    await fine(p)
    await p.close()
  },

  /** The right button: another name, another sound, away with it, and back. */
  async chips() {
    const p = await open('?view=1&short')
    const names = () => p.run(`[...document.querySelectorAll('.scroll .preset')].map(b => b.textContent)`)
    const menu = () => p.run(`(()=>{const m=document.querySelector('.at-pointer');if(!m)return null;const r=m.getBoundingClientRect();return {text:[...m.children].map(e=>e.textContent),inside:r.left>=0&&r.top>=0&&r.right<=innerWidth&&r.bottom<=innerHeight}})()`)
    const before = await names()
    await p.right(chip('Больше баса'))
    assert.deepEqual(await menu(), { text: ['Переименовать', 'Заменить текущим звуком', 'Удалить'], inside: true })
    assert.equal(await p.last('set_source'), undefined, 'the right button does not choose')
    await p.shot('chip-menu')
    await p.click(button('Переименовать'))
    await p.type('Для ночи')
    await sleep(60)
    assert.deepEqual(await p.run(`[document.querySelector('.at-pointer [role=alert]').textContent, document.querySelector('.at-pointer .primary').disabled]`), ['Такой шаблон уже есть', true])
    await p.key('Enter')
    assert.deepEqual(await names(), before)
    await fill(p, `document.querySelector('.at-pointer input')`, ' Кино ')
    const renamed = before.map((n) => (n === 'Больше баса' ? 'Кино' : n))
    assert.deepEqual([await names(), await menu()], [renamed, null])
    // A press anywhere else, Escape, or another chip: there is never more than one menu.
    await p.right(chip('Кино'))
    await p.right(chip('Чёткие голоса'))
    assert.equal(await p.run(`document.querySelectorAll('.at-pointer').length`), 1)
    await p.key('Escape')
    assert.equal(await menu(), null)
    // The sound as it is now goes into the preset it came from.
    const slider = `document.querySelector('#air')`
    await p.click(slider)
    await p.right(`document.querySelector('.strip > .preset')`)
    assert.deepEqual((await menu()).text, ['Сохранить в «Очень сильный бас»', 'Сохранить как…'])
    assert.equal(await p.run(`[...document.querySelectorAll('.at-pointer *')].filter(e => e.scrollWidth > e.clientWidth && e.clientWidth).length`), 0, 'the menu cuts the name of our own preset')
    await p.shot('own-menu')
    await p.click(button('Сохранить в'))
    assert.deepEqual(await names(), renamed)
    const { presets } = await p.last('set_presets')
    assert.ok(presets.find((v) => v.name === 'Очень сильный бас').sound.depth.air > 0.4)
    assert.deepEqual((await p.last('set_source')).source.changed, false)
    assert.match(await p.run(`document.querySelector('.notice').textContent`), /изменён.*Вернуть/)
    // Deleted by mistake.
    await p.right(chip('Кино'))
    await p.click(button('Удалить'))
    assert.deepEqual(await names(), renamed.filter((n) => n !== 'Кино'))
    await p.shot('deleted')
    await p.click(button('Вернуть'))
    assert.deepEqual([await names(), await p.run(`document.querySelector('.notice')`)], [renamed, null])
    // The one without changes is only explained. At the edge the menu does not leave the window.
    await p.run(`${chip('Обычный')}.scrollIntoView()`)
    await p.right(chip('Обычный'))
    assert.match((await menu()).text.join(), /без изменений/)
    assert.equal((await menu()).inside, true)
    await p.shot('fixed-menu')
    // Its place belongs to one application only.
    await p.run(`${row('Discord')}.click()`)
    await sleep(80)
    assert.equal(await menu(), null)
    await p.click(`document.querySelector('.more')`)
    await p.run(`${row('Chrome')}.click()`)
    await sleep(80)
    assert.equal(await p.run(`document.querySelector('.strip .menu')`), null)
    // While a message waits to be closed, there is still a way back.
    await p.run(`desk.chosen = 'это не программа'`)
    await p.click(button('Добавить приложение'))
    await p.click(button('Выбрать файл программы'))
    await p.right(chip('Чёткие голоса'))
    await p.click(button('Удалить'))
    assert.match(await p.run(`document.querySelector('.notice').textContent`), /удалён.*Вернуть/)
    await p.click(button('Вернуть'))
    assert.match(await p.run(`document.querySelector('.notice').textContent`), /это не программа.*Понятно/)
    await p.click(button('Понятно'))
    p.errors.length = 0
    // The menu of the browser stays away, but not from a field: it can paste.
    const prevented = (...all) => p.run(`${JSON.stringify(all)}.map(s => { const e = new MouseEvent('contextmenu', { bubbles: true, cancelable: true }); document.querySelector(s).dispatchEvent(e); return e.defaultPrevented })`)
    assert.deepEqual(await prevented('.graph', '.brand', '.pick'), [true, true, true])
    await p.click(`document.querySelector('.more')`)
    await p.click(button('Сохранить как'))
    assert.deepEqual(await prevented('.menu input', '.menu'), [false, true])
    await p.key('Escape')
    await p.right(chip('Кино'))
    await p.click(button('Переименовать'))
    assert.deepEqual(await prevented('.at-pointer input', '.at-pointer'), [false, true])
    await p.key('Escape')
    await fine(p)
    await p.close()
  },

  /** Dragged along its row, a preset takes another place. */
  async sorting() {
    const p = await open('?view=1&many')
    const names = () => p.run(`[...document.querySelectorAll('.scroll .preset')].map(b => b.textContent)`)
    const drag = async (name, dx, steps = 8) => {
      await p.run(`${chip(name)}.scrollIntoView({ inline: 'center' })`)
      await sleep(60)
      const [x, y] = await p.center(chip(name))
      await p.mouse('mousePressed', x, y)
      for (let k = 1; k <= steps; k++) {
        await p.mouse('mouseMoved', x + (dx * k) / steps, y + 1, { buttons: 1 })
        await sleep(20)
      }
      return [x + dx, y + 1]
    }
    const before = await names()
    // A hand that shakes a little still clicks.
    const [cx, cy] = await drag('Мой звук 3', 3, 2)
    await p.mouse('mouseReleased', cx, cy)
    await sleep(80)
    assert.deepEqual([await names(), (await p.last('set_source')).source.preset], [before, 'Мой звук 3'])
    const said = await p.count()

    const [x, y] = await drag('Мой звук 5', -260)
    await sleep(200)
    // It is under the hand, and the others have moved aside: nothing lies over anything else but it.
    const held = await p.run(`(()=>{const r=document.querySelector('.held').getBoundingClientRect();return r.left+r.width/2})()`)
    assert.ok(Math.abs(held - x) < 2, `${held - x} px from the hand`)
    const others = await p.run(`[...document.querySelectorAll('.scroll .preset:not(.held)')].map(e=>e.getBoundingClientRect()).map(r=>[r.left,r.right]).sort((a,b)=>a[0]-b[0])`)
    for (const [i, [left]] of others.entries()) assert.ok(!i || left >= others[i - 1][1] - 0.5, 'they lie over one another')
    await p.shot('sorting')
    const seen = await p.run(`Object.fromEntries([...document.querySelectorAll('.scroll .preset:not(.held)')].map(e=>[e.textContent,Math.round(e.getBoundingClientRect().left)]))`)
    await p.mouse('mouseReleased', x, y)
    await sleep(300)
    const now = await names()
    assert.deepEqual(now.filter((n) => n !== 'Мой звук 5'), before.filter((n) => n !== 'Мой звук 5'))
    assert.ok(now.indexOf('Мой звук 5') < now.indexOf('Мой звук 4'))
    assert.deepEqual((await p.last('set_presets')).strip.order, now)
    // Dropped is not clicked, and the others stand where they stood in the end.
    assert.equal(await p.count(), said + 1)
    const stand = await p.run(`Object.fromEntries([...document.querySelectorAll('.scroll .preset')].map(e=>[e.textContent,Math.round(e.getBoundingClientRect().left)]))`)
    for (const name of Object.keys(seen)) assert.ok(Math.abs(stand[name] - seen[name]) <= 1, `${name} jumps by ${stand[name] - seen[name]} px`)

    // After that a click is a click again.
    const clicks = async () => {
      await p.run(`${chip('Мой звук 2')}.scrollIntoView({ inline: 'center' })`)
      await sleep(60)
      await p.click(chip('Мой звук 2'))
      assert.equal((await p.last('set_source')).source.preset, 'Мой звук 2')
      await p.run(`${chip('Мой звук 3')}.scrollIntoView({ inline: 'center' })`)
      await sleep(60)
      await p.click(chip('Мой звук 3'))
      assert.equal((await p.last('set_source')).source.preset, 'Мой звук 3')
    }
    await clicks()

    // Held at the end of the row, it goes on to what is not seen yet, and never makes the row longer.
    const length = () => p.run(`document.querySelector('.scroll').scrollWidth`)
    const long = await length()
    await p.run(`document.querySelector('.scroll').scrollLeft = 0`)
    await sleep(60)
    const [sx, sy] = await p.center(chip('Для наушников'))
    const right = await p.run(`document.querySelector('.scroll').getBoundingClientRect().right`)
    await p.mouse('mousePressed', sx, sy)
    await p.mouse('mouseMoved', sx + 60, sy, { buttons: 1 })
    await p.mouse('mouseMoved', right + 30, sy, { buttons: 1 })
    for (let i = 0; i < 60 && (await p.run(`(()=>{const s=document.querySelector('.scroll');return s.scrollLeft+s.clientWidth<s.scrollWidth-1})()`)); i++) await sleep(100)
    await sleep(100)
    assert.ok(Math.abs((await length()) - long) <= 1, 'the row has grown')
    await p.mouse('mouseReleased', right + 30, sy)
    await sleep(250)
    assert.equal((await names()).at(-1), 'Для наушников')

    // Lost on its way: nobody sees the button go up. The next click counts.
    await drag('Мой звук 8', 120)
    await p.run(`window.dispatchEvent(new Event('blur'))`)
    await sleep(60)
    assert.equal(await p.run(`document.querySelector('.held')`), null)
    await p.run(`(()=>{const e=${chip('Мой звук 6')};e.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,button:0}));e.click()})()`)
    assert.equal((await p.last('set_source')).source.preset, 'Мой звук 6')
    await p.mouse('mouseReleased', 5, 5)
    await clicks()

    // Changed one's mind.
    const last = await names()
    const [ex, ey] = await drag('Мой звук 8', 200)
    await p.key('Escape')
    await p.mouse('mouseReleased', ex, ey)
    await sleep(100)
    assert.deepEqual([await names(), await p.run(`document.querySelector('.held, .sorting')`), (await p.last('set_source')).source.preset], [last, null, 'Мой звук 3'])
    await clicks()
    await fine(p)
    await p.close()
  },

  /** Hints in the look of the window, and names that end before the switch. */
  async tips() {
    const p = await open('?view=1')
    assert.equal(await p.run(`document.querySelectorAll('[title]').length`), 0, 'white boxes of Windows')
    const tip = () => p.run(`(()=>{const e=document.querySelector('.hover-tip');if(!e)return null;const r=e.getBoundingClientRect();return [e.textContent, r.left>=0&&r.top>=0&&r.right<=innerWidth&&r.bottom<=innerHeight]})()`)
    const over = async (element) => {
      const [x, y] = await p.center(element)
      await p.mouse('mouseMoved', x, y, { buttons: 0 })
      await sleep(620)
      return tip()
    }
    for (const [element, text] of [
      [button('Как было'), 'Звук без обработки, чтобы сравнить'],
      [`document.querySelector('.window-buttons button:last-child')`, 'Спрятать к часам, звук останется'],
      [`document.querySelector('#limit')`, 'Левее чище, правее сильнее и с хрипом'],
    ]) assert.deepEqual(await over(element), [text, true])
    await p.shot('tip')
    // A name that fits says nothing new, and a press ends the talk.
    assert.equal(await over(button('Больше баса')), null)
    assert.notEqual(await over(button('Как было')), null)
    await p.mouse('mousePressed', ...(await p.center(button('Как было'))))
    await sleep(60)
    assert.equal(await tip(), null)
    await p.mouse('mouseReleased', ...(await p.center(button('Как было'))))

    await p.click(button('Добавить приложение'))
    await p.click(`[...document.querySelectorAll('.found button')].find(b => b.textContent.includes('Telegram'))`)
    await sleep(100)
    assert.equal(await p.run(`document.querySelector('h1').textContent`), 'Telegram')
    // The longest name in the smallest window leaves the switch, which is the icon before it, and the buttons where they can be pressed.
    await p.size(1180, 700)
    await p.click(`[...document.querySelectorAll('.pick')].find(b => b.ariaLabel.startsWith('Приложение'))`)
    const edges = await p.run(`['.power', '.heading', '.look'].map(q => document.querySelector('.top ' + q).getBoundingClientRect()).flatMap(r => [r.left, r.right])`)
    assert.ok(edges[1] + 7 <= edges[2] && edges[3] <= edges[4], `the name runs into its neighbours: ${edges}`)
    // And is told in full.
    assert.deepEqual(await over(`document.querySelector('h1')`), ['Приложение с очень длинным названием, которое не помещается даже в самом широком окне', true])
    await p.shot('names')
    await fine(p)
    await p.close()
  },

  /** The column is icons only: what they are is on the card beside them, what is done to their sound is a dot, and neither the card nor the right button chooses. */
  async icons() {
    const p = await open('?state=tabs&view=1', 1180, 700)
    const place = () => p.run(`(()=>{const e=document.querySelector('.card > div');if(!e)return null;const r=e.getBoundingClientRect();return {left:r.left,right:r.right,middle:(r.top+r.bottom)/2,inside:r.top>=0&&r.bottom<=innerHeight&&r.right<=innerWidth}})()`)
    const names = await p.run(`[...document.querySelectorAll('.pick')].map(e => e.ariaLabel.slice(0, e.ariaLabel.lastIndexOf(', ')))`)
    assert.ok(names.length > 6)
    for (const [i, name] of names.entries()) {
      await point(p, name)
      const { left, right, middle, inside } = await place()
      assert.ok(left >= 88 && right > left && inside, `${name}: ${left} ${right} ${inside}`)
      assert.equal((await card(p))[0], name)
      if (i === 3) assert.ok(Math.abs(middle - (await p.center(row(name)))[1]) < 1, 'beside its icon')
      await fine(p)
    }
    await point(p, 'YouTube')
    assert.deepEqual(await card(p), ['YouTube', 'Kavinsky - Nightcall (Official Audio) - YouTube', 'Обработка', 'Больше баса'])
    await point(p, 'foobar2000')
    assert.deepEqual(await card(p), ['foobar2000', 'Сейчас не звучит', 'Обработка', 'Свой звук', 'Убрать из списка'])
    await p.shot('card')
    // All of it used to look the same: a name, a state, a switch and a button are told apart at a glance.
    const looks = await p.run(`['.card b', '.card p', '.card .words', '.card small', '.card .away'].map(q => {const s=getComputedStyle(document.querySelector(q));return [s.fontSize,s.fontWeight,s.color].join(' ')})`)
    assert.equal(new Set(looks).size, 5, looks.join('; '))
    // The switch lies on a plate of its own, and that is what parts the name from the rest. The user did not like lines there.
    const plate = await p.run(`['.card .switch', '.card .away'].map(q => getComputedStyle(document.querySelector(q)).backgroundColor)`)
    assert.ok(plate[0] !== plate[1] && plate[1] === 'rgba(0, 0, 0, 0)', plate.join())

    const dot = (name) => p.run(`(()=>{const s=getComputedStyle(${row(name)}.querySelector('.state'));return s.display === 'none' ? null : s.backgroundColor})()`)
    const [gold, red] = await p.run(`['--accent','--over'].map(v => {const e=document.createElement('i');e.style.color='var('+v+')';document.body.append(e);const c=getComputedStyle(e).color;e.remove();return c})`)
    assert.deepEqual([await dot('YouTube'), await dot('Spotify'), await dot('Discord'), await dot('foobar2000')], [gold, red, null, gold])

    // Grey is what nothing is done to, whether it sounds or not. The little one of the browser goes with it.
    const grey = (name) => p.run(`[...${row(name)}.querySelectorAll('.face > :is(.icon, .badge, .halo)')].map(e => getComputedStyle(e).filter === 'grayscale(1)')`)
    assert.deepEqual([await grey('YouTube'), await grey('Spotify'), await grey('SoundCloud'), await grey('Discord'), await grey('foobar2000')], [[false, false, false], [false, false, false], [true, true, true], [true, true], [false, false]])

    // The way to the card goes over the gap, and it waits there as long as the pointer does.
    const title = () => p.run(`document.querySelector('h1').textContent`)
    await point(p, 'Discord')
    const [, y] = await p.center(row('Discord'))
    for (const x of [80, 91, 110, 150]) await p.mouse('mouseMoved', x, y, { buttons: 0 })
    await sleep(300)
    assert.equal((await card(p))?.[0], 'Discord')
    const sent = async () => { const { target, source } = await p.last('set_source'); return [target, source.on] }
    await p.click(`document.querySelector('.card .switch')`)
    assert.deepEqual([await sent(), await dot('Discord'), await p.run(`document.querySelector('.card .switch').ariaChecked`), await title()], [['discord.exe', true], gold, 'true', 'YouTube'])
    await sleep(180)
    assert.deepEqual(await grey('Discord'), [false, false])
    // The right button does the same at once, and the card shows it.
    await p.right(row('Discord'))
    assert.deepEqual([await sent(), await dot('Discord'), await p.run(`document.querySelector('.card .switch').ariaChecked`), await title()], [['discord.exe', false], null, 'false', 'YouTube'])
    // Away from both it goes, and so it does on a choice and on Escape.
    await p.mouse('mouseMoved', 700, 400, { buttons: 0 })
    await sleep(250)
    assert.equal(await card(p), null)
    await point(p, 'Discord')
    await p.key('Escape')
    assert.equal(await card(p), null)
    await p.mouse('mouseMoved', 700, 400, { buttons: 0 })
    await point(p, 'Discord')
    await p.click(row('Discord'))
    assert.deepEqual([await card(p), await title()], [null, 'Discord'])
    // One switch for the chosen one, and it is its icon: grey while nothing is done to the sound.
    const power = () => p.run(`[...document.querySelectorAll('main [role=switch]')].map(b => [b.className, b.ariaLabel, b.ariaChecked, getComputedStyle(b.querySelector('.icon')).filter])`)
    await p.mouse('mouseMoved', 700, 400, { buttons: 0 })
    for (const [checked, filter] of [['false', 'grayscale(1)'], ['true', 'none'], ['false', 'grayscale(1)']]) {
      await sleep(180)
      assert.deepEqual(await power(), [['power', 'Обработка: Discord', checked, filter]])
      assert.deepEqual(await grey('Discord'), Array(2).fill(checked === 'false'))
      await p.click(`document.querySelector('.power')`)
      assert.deepEqual(await sent(), ['discord.exe', checked === 'false'])
    }
    await p.click(`document.querySelector('.power')`)
    assert.equal(await p.run(`document.querySelectorAll('.switch').length`), 0)
    // By the keyboard. What sounds cannot be taken off, it would only come back.
    for (const [name, left] of [['Discord', true], ['foobar2000', false]]) {
      await p.run(`${row(name)}.focus()`)
      await p.key('Delete')
      assert.equal(await p.run(`${row(name)} !== undefined`), left, name)
    }
    // Its row may go from under the pointer: the program is closed, and nobody has set it up.
    await point(p, 'Counter-Strike 2')
    await p.run(`apps.splice(apps.findIndex((a) => a.id === 'cs2.exe'), 1)`)
    await sleep(200)
    assert.notEqual((await card(p))?.[0], 'Counter-Strike 2')
    await fine(p)
    await p.close()
  },

  /** The line of the whole sound is bright where the sound is changed, and melts where it stays as it was. */
  async melts() {
    const p = await open('?view=1')
    // How much lighter the line makes the graph at a height, by the picture itself: the brightest spot of a column against the one beside the line.
    const clear = async (freq) => {
      const [x, y] = await p.run(`(()=>{const l=document.querySelector('.line-of-sound path'),g=document.querySelector('.plot').getBoundingClientRect(),x=g.width*Math.log(${freq}/15)/Math.log(1600);let [a,b]=[0,l.getTotalLength()];for(let i=0;i<40;i++){const m=(a+b)/2;if(l.getPointAtLength(m).x<x)a=m;else b=m}const at=l.getPointAtLength(a);return [g.left+at.x,g.top+at.y]})()`)
      const { data } = await p.send('Page.captureScreenshot', { format: 'png', clip: { x: Math.round(x), y: Math.round(y) - 9, width: 1, height: 19, scale: 1 } })
      const light = await p.run(`(async()=>{const i=new Image();i.src='data:image/png;base64,${data}';await i.decode();const c=new OffscreenCanvas(1,19),x=c.getContext('2d');x.drawImage(i,0,0);return Array.from({length:19},(_,k)=>x.getImageData(0,k,1,1).data[2])})()`)
      return Math.max(...light.slice(7, 12)) - Math.min(...light)
    }
    // Only the line is left on the graph.
    await p.run(`document.head.append(Object.assign(document.createElement('style'), { textContent: '.plot > :not(.line-of-sound) { visibility: hidden !important }' }))`)
    await p.click(button('Больше баса'))
    await sleep(900)
    const [bass, middle] = [await clear(30), await clear(2000)]
    assert.ok(bass > 120 && middle < 45, `+12 dB: ${bass}, about 0 dB: ${middle}`)
    await fine(p)
    await p.close()
  },

  /** The second view: points in the colours of their frequencies, everything else in one colour. */
  async colors() {
    const p = await open('?view=2')
    await p.shot('colors')
    const colors = await p.run(`[...document.querySelectorAll('.point span')].map(e => getComputedStyle(e).backgroundColor)`)
    assert.ok(new Set(colors).size > 5, colors.join())
    // The line of all of them together has none of these colours.
    const text = await p.run(`getComputedStyle(document.body).color`)
    assert.deepEqual(await p.run(`[...new Set([...document.querySelectorAll('.line-of-sound stop')].map(e => getComputedStyle(e).stopColor))]`), [text])
    assert.ok(!colors.includes(text))
    // Numbers of a point are one click away, as in the other views.
    await p.click(`document.querySelector('#punch')`)
    await summed(p, 'after a block under the graph')
    await p.click(`document.querySelector('[data-band="1"]')`)
    await fill(p, labelled('Сила, дБ'), '4,5')
    assert.equal((await bands(p))[1].gainDb, 4.5)
    await p.click(labelled('Добавить точку'))
    assert.equal((await bands(p)).length, 11)
    await p.click(`document.querySelector('#weight')`)
    assert.ok(Math.abs((await p.last('set_source')).source.sound.depth.weight - 0.5) < 0.03)
    await fine(p)
    await p.close()
  },

  /** What a control does is said on the graph, right over the part it works on. */
  async hints() {
    for (const view of [1, 2, 3]) {
      const p = await open(`?view=${view}`)
      assert.equal(await p.run(`document.querySelector('.about')`), null)
      for (const [id, text] of [['weight', 'Гул ниже 60 Гц'], ['air', 'Тарелки, шипящие']]) {
        const [x, y] = await p.center(`document.querySelector('#${id}')`)
        await p.mouse('mouseMoved', x, y)
        await sleep(80)
        const [said, inside] = await p.run(`(()=>{const e=document.querySelector('.about'),a=e.getBoundingClientRect(),b=document.querySelector('main').getBoundingClientRect();return [e.textContent, a.left > b.left && a.right < b.right]})()`)
        assert.deepEqual([said, inside, await p.run(`!!document.querySelector('.zone')`)], [text, true, true])
      }
      await p.shot(`hint-${view}`)
      await p.mouse('mouseMoved', 5, 5)
      await sleep(80)
      assert.equal(await p.run(`document.querySelector('.about, .zone')`), null)
      await fine(p)
      await p.close()
    }
  },

  /** The third view: everything under its own part of the graph. */
  async columns() {
    const p = await open('?view=3')
    await p.shot('columns')
    const [x, y] = await p.center(`document.querySelector('#punch')`)
    await p.mouse('mousePressed', x, y)
    await sleep(80)
    const middle = (await p.last('set_source')).source.sound.depth.punch
    await p.mouse('mouseMoved', x, y - 30, { buttons: 1, button: 'left' })
    await p.mouse('mouseReleased', x, y - 30)
    await sleep(80)
    assert.ok(Math.abs(middle - 0.5) < 0.04 && (await p.last('set_source')).source.sound.depth.punch > middle + 0.15, 'up is more')
    await fine(p)
    await p.close()
  },

  /** Overload is heard, so its two buttons have to work in every view. */
  async overload() {
    for (const view of [1, 2, 3]) {
      const p = await open(`?view=${view}`)
      const limit = async () => [(await p.last('set_source')).source.sound.limit, await p.run(`document.querySelector('#limit').ariaValueText`)]
      const box = () => p.run(`(()=>{const r=document.querySelector('#limit').getBoundingClientRect();return [r.left,r.top,r.width,r.height]})()`)
      // Pulled by hand: to the right, and where the blocks are pulled up, up.
      const pull = async (share) => {
        const [x, y, w, h] = await box()
        const at = (s) => (view === 3 ? [x + w / 2, y + h * (1 - s)] : [x + w * s, y + h / 2])
        await p.mouse('mousePressed', ...at(0.5))
        for (const part of [0.5, 1]) {
          await p.mouse('mouseMoved', ...at(0.5 + (share - 0.5) * part), { button: 'left' })
          await sleep(40)
        }
        await p.mouse('mouseReleased', ...at(share))
        await sleep(100)
      }
      await pull(0.02)
      assert.deepEqual(await limit(), [0, 'Мягко'])
      await p.shot(`soft-${view}`)
      await pull(0.98)
      assert.deepEqual(await limit(), [1, 'Жёстко'])
      await pull(0.4)
      const [middle, said] = await limit()
      assert.ok(middle > 0.25 && middle < 0.55, `pulled to ${middle}`)
      assert.equal(said, `${Math.round(middle * 100)} из 100`)
      await p.shot(`between-${view}`)
      const inside = await p.run(`(()=>{const o=document.querySelector('.hardness').getBoundingClientRect();const [a,b]=[...document.querySelectorAll('.hardness .ends > span')].map(e=>e.getBoundingClientRect());return a.left>=o.left&&b.right<=o.right&&a.top>=o.top&&a.bottom<=o.bottom&&b.bottom<=o.bottom&&(a.right<b.left||b.bottom<=a.top)})()`)
      assert.ok(inside, 'the words do not fit')
      // The volume is a thing of its own: the line ends with the graph and does not follow it.
      const line = () => p.run(`document.querySelector('.line-of-sound path').getAttribute('d')`)
      await sleep(400)
      const still = await line()
      for (const [value, volumeDb] of [[-1e3, -30], [1e3, 20]]) {
        await p.run(`(()=>{const v=document.querySelector('#volume');v.value=${value};v.dispatchEvent(new Event('input',{bubbles:true}))})()`)
        await sleep(200)
        assert.deepEqual([(await p.last('set_source')).source.sound.volumeDb, await line()], [volumeDb, still])
      }
      const over = await p.run(`(()=>{const l=document.querySelector('.line-of-sound path').getBoundingClientRect(),g=document.querySelector('.plot').getBoundingClientRect();return Math.max(l.right-g.right,g.left-l.left)})()`)
      assert.ok(over < 2, `the line goes ${over} px over the edge of the graph`)
      await fine(p)
      await p.close()
    }
  },

  /** The deepest point has a loud neighbour, and still gets all of its 30 dB without the hand leaving the graph. */
  async top() {
    const p = await open('?view=1')
    const [x, y] = await p.center(`document.querySelector('[data-band="1"]')`)
    const [top, height] = await p.run(`(()=>{const r=document.querySelector('.plot').getBoundingClientRect();return [r.top,r.height]})()`)
    const stood = await others(p, 1)
    await p.mouse('mousePressed', x, y)
    for (const [db, said] of [[-30, '−30,0'], [0, '0,0'], [12, '+12,0'], [30, '+30,0'], [32.5, '+30,0']]) {
      const hand = top + (height * (33 - db)) / 66
      await p.mouse('mouseMoved', x, hand, { buttons: 1 })
      await sleep(60)
      const number = (await p.run(`document.querySelector('.plot > .tip').textContent`)).split(', ')[1]
      assert.ok(Math.abs(Number.parseFloat(number.replace('−', '-').replace(',', '.')) - Number.parseFloat(said.replace('−', '-').replace(',', '.'))) < 0.11, `the hand is at ${db} dB, and the point says ${number}`)
    }
    await asSaid(p, 'at the top')
    assert.deepEqual(await others(p, 1), stood)
    assert.equal((await bands(p))[1].gainDb, 30)
    // What the light line is, is written, but not over the words about a control.
    const written = () => p.run(`document.querySelector('.sum')?.textContent ?? null`)
    assert.equal(await written(), 'Всё вместе')
    await p.shot('top')
    await p.mouse('mouseReleased', x, top + height / 22)
    await p.mouse('mouseMoved', ...(await p.center(`document.querySelector('#weight')`)))
    await sleep(80)
    assert.equal(await written(), null)
    await fine(p)
    await p.close()
  },

  /** The last point moves everything to the right of it, and has to go wherever the hand does, like any other. */
  async last() {
    for (const view of [1, 2, 3]) {
      const p = await open(`?view=${view}`)
      const at = () => p.center(`document.querySelector('[data-band="9"]')`)
      const place = (freq, db) => p.run(`(()=>{const r=document.querySelector('.plot').getBoundingClientRect();return [r.left+r.width*Math.log(${freq}/15)/Math.log(1600),r.top+r.height*(33-(${db}))/66]})()`)
      for (const [freq, db] of [[19_000, 25], [18_000, -25], [4000, 20], [500, -20], [19_500, 5]]) {
        const [[x, y], [hx, hy]] = [await at(), await place(freq, db)]
        await p.mouse('mousePressed', x, y)
        for (let i = 1; i <= 4; i++) await p.mouse('mouseMoved', x + ((hx - x) * i) / 4, y + ((hy - y) * i) / 4, { buttons: 1 })
        await sleep(80)
        const [px, py] = await at()
        assert.ok(Math.hypot(px - hx, py - hy) < 2, `view ${view}, ${freq} Hz, ${db} dB: ${px - hx}, ${py - hy} px from the hand`)
        await p.mouse('mouseReleased', hx, hy)
        await sleep(350)
        const [sx, sy] = await at()
        assert.ok(Math.hypot(sx - hx, sy - hy) < 2, 'it stays where it was left')
        await asSaid(p, `view ${view}, ${freq} Hz, ${db} dB`)
      }
      await p.shot(`last-${view}`)
      await fine(p)
      await p.close()
    }
  },

  /** In silence nothing moves, and the window must not take the processor for it. */
  async silence() {
    for (const view of [1, 2, 3]) {
      const p = await open(`?silent&state=tabs&view=${view}`)
      await sleep(1500)
      await p.run(`(()=>{const ask=requestAnimationFrame;window.asked=0;window.requestAnimationFrame=(draw)=>(asked++,ask(draw))})()`)
      await sleep(1000)
      assert.equal(await p.run('asked'), 0, `view ${view} is drawn in silence`)
      await p.click(`document.querySelector('#air')`)
      assert.ok((await p.run('asked')) > 0)
      await fine(p)
      await p.close()
    }
  },

  /** More sounds than fit in the row. */
  async many() {
    const p = await open('?view=1&many')
    const edges = () => p.run(`['more-left','more-right'].map(c => document.querySelector('.strip .scroll').classList.contains(c))`)
    const seen = () => p.run(`(()=>{const e=document.querySelector('.strip [aria-pressed=true]').getBoundingClientRect(),s=document.querySelector('.strip .scroll').getBoundingClientRect();return e.left>=s.left-1&&e.right<=s.right+1})()`)
    // One's own come first, and the chosen one is after all of them.
    assert.deepEqual([(await edges())[0], await seen()], [true, true])
    await p.run(`${button('Для наушников')}.click()`)
    await sleep(150)
    assert.deepEqual([await edges(), await seen()], [[false, true], true])
    const [x, y] = await p.center(`document.querySelector('.strip .scroll')`)
    await p.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY: 300 })
    await sleep(150)
    assert.deepEqual([await edges(), await seen()], [[true, true], false])
    await p.run(`${button('Мой звук 12')}.click()`)
    await sleep(150)
    assert.equal(await seen(), true)
    // And not in the part that fades.
    const spare = await p.run(`(()=>{const e=document.querySelector('.strip [aria-pressed=true]').getBoundingClientRect(),s=document.querySelector('.strip .scroll').getBoundingClientRect();return Math.min(e.left-s.left,s.right-e.right)})()`)
    assert.ok(spare > 46, `${spare} px from the edge`)
    assert.equal((await p.last('set_source')).source.preset, 'Мой звук 12')
    await p.shot('many')
    await fine(p)
    await p.close()
    // As many as there are at first. A narrower window has less room for them, and the chosen one is a piece of the sheet: it must not go under the edge.
    const q = await open('?view=1')
    await q.run(`${button('Обычный')}.click()`)
    await sleep(150)
    await q.size(1180, 700)
    await sleep(200)
    const [end, edge] = await q.run(`['.strip [aria-pressed=true]','.strip .scroll'].map(e => document.querySelector(e).getBoundingClientRect().right)`)
    assert.ok(end <= edge + 1, `a narrower window cuts the chosen one off: ${end} ${edge}`)
    await q.close()
  },

  /** Another application may come up while a point is being dragged. Its own points must stay where they are. */
  async interrupted() {
    const p = await open('?state=tabs&view=1')
    const [x, y] = await p.center(`document.querySelector('[data-band="1"]')`)
    await p.mouse('mousePressed', x, y)
    await p.mouse('mouseMoved', x + 10, y - 20, { buttons: 1 })
    await sleep(80)
    await p.run(`${row('Spotify')}.click()`)
    await sleep(80)
    const sent = await p.count()
    await p.mouse('mouseMoved', x + 60, y - 60, { buttons: 1 })
    await sleep(80)
    assert.deepEqual([await p.count(), await p.run(`document.querySelector('.dragging, .tip')`)], [sent, null])
    await p.mouse('mouseReleased', x + 60, y - 60)
    // The same with a slider: what was held for one application must not be given to another.
    await p.run(`${row('YouTube')}.click()`)
    await sleep(80)
    const [vx, vy] = await p.center(`document.querySelector('#volume')`)
    await p.mouse('mousePressed', vx, vy)
    await p.mouse('mouseMoved', vx, vy - 20, { buttons: 1 })
    await p.run(`${row('Spotify')}.click()`)
    await sleep(80)
    const held = await p.count()
    await p.mouse('mouseMoved', vx, vy - 90, { buttons: 1 })
    await p.mouse('mouseReleased', vx, vy - 90)
    await sleep(80)
    assert.equal(await p.count(), held)
    // The tab itself may open another site. The row stays the same, but the sound belongs to that site now.
    await p.run(`${row('YouTube')}.click()`)
    await p.run(`tabs[2].site = 'site:else.where'`)
    let site = 'site:youtube.com'
    for (const [what, dx, dy] of [['[data-band="1"]', 10, -20], ['#volume', 0, -20], ['#weight', 30, 0]]) {
      const [cx, cy] = await p.center(`document.querySelector('${what}')`)
      await p.mouse('mousePressed', cx, cy)
      await p.mouse('mouseMoved', cx + dx, cy + dy, { buttons: 1, button: 'left' })
      await sleep(80)
      assert.equal((await p.last('set_source')).target, site, what)
      site = site === 'site:youtube.com' ? 'site:open.spotify.com' : 'site:youtube.com'
      await p.run(`tabs[0].site = '${site}'`)
      await sleep(150)
      const quiet = await p.count()
      await p.mouse('mouseMoved', cx + 4 * dx, cy + 4 * dy, { buttons: 1, button: 'left' })
      await p.mouse('mouseReleased', cx + 4 * dx, cy + 4 * dy)
      await sleep(80)
      assert.equal(await p.count(), quiet, `${what} of one site has changed another`)
    }
    await fine(p)
    await p.close()
  },

  async look() {
    const p = await open('')
    const now = () => p.run(`[document.querySelector('.window').className, getComputedStyle(document.body).backgroundColor, getComputedStyle(document.querySelector('.sheet')).backgroundColor]`)
    const first = await now()
    assert.deepEqual(first, ['window view-1 ', 'rgb(13, 13, 15)', 'rgb(42, 42, 45)'])
    await p.click(labelled('Вид окна'))
    assert.deepEqual(await p.run(`[...document.querySelectorAll('.looks button')].map(b => b.textContent)`), ['Живые блоки', 'Цветные точки', 'Всё под графиком'])
    await p.shot('looks')
    /** The graph is painted by hand, and has to get its colour from the page as well. */
    const painted = () => p.run(`(async () => {
      await new Promise((done) => setTimeout(done, 200))
      const want = getComputedStyle(document.documentElement).getPropertyValue('--s1').trim().slice(1).match(/../g).map((v) => parseInt(v, 16))
      const c = document.querySelector('.plot canvas'), d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data
      for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 128 && want.every((v, k) => Math.abs(d[i + k] - v) < 3)) return true
      return false
    })()`)
    assert.equal(await painted(), true)
    await p.key('Escape')
    assert.equal(await p.run(`document.querySelector('.menu')`), null)
    for (const [name, view] of [['Всё под графиком', 'window view-3 '], ['Живые блоки', 'window view-1 '], ['Цветные точки', 'window view-2 ']]) {
      await p.click(labelled('Вид окна'))
      await p.click(button(name))
      assert.deepEqual([await now(), await painted()], [[view, ...first.slice(1)], true])
      await asSaid(p, view)
      assert.deepEqual(await p.cut(), [])
      await p.click(labelled('Вид окна'))
      assert.deepEqual(await p.run(`[...document.querySelectorAll('.looks [aria-pressed=true]')].map(b => b.textContent)`), [name])
      await p.key('Escape')
    }
    const chosen = await now()
    await p.reload()
    assert.deepEqual(await now(), chosen, 'the look is remembered')
    // Left by a version that had a blue one: the view stays, the colour is the only one there is.
    await p.run(`localStorage.setItem('look', '{"view":3,"themes":{"1":"graphite","2":"graphite","3":"blue"}}')`)
    await p.reload()
    assert.deepEqual([await now(), await painted()], [['window view-3 ', ...first.slice(1)], true])
    await fine(p)
    await p.close()
  },

  async sizes() {
    for (const view of [1, 2, 3]) {
      const p = await open(`?state=tabs&view=${view}`, 1180, 700)
      const fits = async (name) => {
        await p.shot(`${name}-${view}`)
        await fine(p)
        await asSaid(p, `${name} ${view}`)
        assert.deepEqual(await p.run(`(()=>{const over=(q)=>{const e=document.querySelector(q);return e.scrollHeight-e.clientHeight};return [over('main'), over('.sheet'), document.documentElement.scrollWidth - innerWidth]})()`), [0, 0, 0], `${name} ${view} does not fit`)
      }
      await p.click(`document.querySelector('[data-band="1"]')`)
      for (const kind of ['Горка', 'Срез слева', 'Всё слева', 'Срез справа', 'Всё справа']) {
        await p.click(`document.querySelector('.kind')`)
        const [spare, cut] = await p.run(`(()=>{const m=document.querySelector('.kinds').getBoundingClientRect(),g=document.querySelector('main').getBoundingClientRect();return [Math.min(m.left-g.left,g.right-m.right,m.top-g.top,g.bottom-m.bottom),[...document.querySelectorAll('.kinds button')].filter(b=>b.scrollWidth>b.clientWidth).length]})()`)
        assert.ok(spare >= 0 && !cut, `the shapes do not fit: ${spare}, ${cut}`)
        await p.click(`[...document.querySelectorAll('.kinds button')].find(b => b.textContent === '${kind}')`)
        const [left, height, right] = await p.run(`(()=>{const b=document.querySelector('.bar').getBoundingClientRect(),g=document.querySelector('.plot').getBoundingClientRect();return [b.left-document.querySelector('.steps').getBoundingClientRect().right,b.height,document.querySelector('.add').getBoundingClientRect().left-b.right]})()`)
        assert.ok(left >= 0 && right >= 0 && height <= 46, `the point row must fit into one line: ${kind}, ${left}, ${right}, ${height}`)
      }
      if (view === 3) {
        // More of them than fit: the chosen one is in sight, and the edge says there is more.
        await p.size(1180, 560)
        await sleep(200)
        const edges = () => p.run(`['more-up','more-down'].map(c => document.querySelector('.sources').classList.contains(c))`)
        assert.deepEqual(await edges(), [false, true])
        await p.run(`${row('Discord')}.click()`)
        await sleep(100)
        const [bottom, edge] = await p.run(`[document.querySelector('.source.active').getBoundingClientRect().bottom,innerHeight]`)
        assert.ok(bottom <= edge && (await edges())[0], `${bottom} ${edge}`)
        // Switched on it goes over the line, and the list goes after it. And back.
        for (const way of ['up', 'down']) {
          await p.run(`document.querySelector('.power').click()`)
          await sleep(500)
          const [above, below] = await p.run(`(()=>{const [i,l]=['.source.active','.sources'].map(q=>document.querySelector(q).getBoundingClientRect());return [i.top-l.top,l.bottom-i.bottom]})()`)
          assert.ok(above >= -1 && below >= -1, `gone ${way}, the chosen one is out of sight: ${above} and ${below} px to the edges`)
        }
        await p.size(1180, 700)
        await p.run(`${row('YouTube')}.click()`)
        await sleep(200)
      }
      await fits('smallest')
      await p.size(1920, 1040)
      await sleep(300)
      await fits('large')
      await p.close()
    }
  },

  async tabs() {
    const p = await open('?state=tabs&view=1')
    const text = () => p.run('document.body.innerText')
    await p.shot('tabs')
    const listed = await p.run(`[...document.querySelectorAll('.group')].map(g => [g.ariaLabel, ...[...g.querySelectorAll('.pick')].map(e => e.ariaLabel)].join('; ')).join('\\n')`)
    assert.match(listed, /^С обработкой; YouTube, Больше баса; Spotify, Не работает; foobar2000, Свой звук\nБез обработки; SoundCloud, Без изменений; Весь Chrome, /)
    assert.deepEqual(await p.run(`['h1','.where'].map(q => document.querySelector(q).textContent)`), ['YouTube', 'Вкладка в Chrome, Kavinsky - Nightcall (Official Audio)'])
    assert.equal(await p.run(`document.querySelector('.scope [aria-pressed=true]').textContent`), 'Весь сайт')
    // What comes while the pointer is on the column goes to its own part at once: it has no other place to keep.
    await point(p, 'SoundCloud')
    await p.run(`tabs.push({ ...tabs.find(t => t.site === 'site:youtube.com'), id: 'tab:a:77' })`)
    await sleep(400)
    assert.equal(await p.run(`document.querySelector('[data-id="tab:a:77"]').parentElement.ariaLabel`), 'С обработкой')
    await p.run(`tabs.pop()`)
    await sleep(400)
    await p.mouse('mouseMoved', 700, 600, { buttons: 0 })
    await sleep(300)
    await p.run(`document.querySelector('.scope button').click()`)
    await sleep(100)
    assert.equal(await p.run(`document.querySelector('.scope [aria-pressed=true]').textContent`), 'Эта вкладка')
    const sent = await p.run(`calls.filter(([name]) => name === 'set_source').map(([, { target, source }]) => [target, source.on])`)
    assert.deepEqual(sent, [['tab:a:1', true], ['site:youtube.com', false]])
    // The whole browser takes the tabs over.
    await p.click(row('Весь Chrome'))
    await p.click(labelled('Обработка: Chrome'))
    // It is on its way over the line, and the others make room for it.
    await sleep(500)
    await p.click(row('YouTube'))
    await p.shot('within')
    assert.match(await text(), /Сейчас меняется звук всего Chrome/)
    await p.mouse('mouseMoved', 700, 600, { buttons: 0 })
    await p.run(`document.querySelector('.untouched button').click()`)
    await sleep(250)
    assert.deepEqual(await p.run(`[...document.querySelectorAll('.source.on .pick')].map(e => e.ariaLabel.split(', ')[0])`), ['YouTube', 'Spotify', 'foobar2000'])
    await p.run(`${button('Spotify')}.click()`)
    await sleep(100)
    assert.match(await p.run(`document.querySelector('.trouble').textContent`), /нажми значок FenEQ/)
    await p.shot('click')
    await fine(p)
    await p.close()
  },

  async connect() {
    const p = await open('', 1180, 700)
    await p.run(`document.querySelector('.apart').click()`)
    await sleep(100)
    await p.shot('connect')
    await p.run(`document.querySelector('.connect .primary').click()`)
    await sleep(100)
    assert.ok(await p.last('connect_browser') !== undefined)
    assert.match(await p.run(`document.querySelector('.connect ol').innerText`), /Разрешено/)
    await fine(p)
    await p.close()
  },

  async rare() {
    for (const state of ['empty', 'failure', 'trouble']) {
      const p = await open(`?state=${state}`)
      await p.shot(state)
      const text = { empty: 'Пока ничего не звучит', failure: 'FenEQ уже запущен', trouble: 'Пока без обработки: это приложение не отдаёт звук' }[state]
      assert.ok((await p.run('document.body.innerText')).includes(text), `${state} is not explained`)
      assert.equal(await p.run(`document.querySelectorAll('.look').length`), 1)
      await fine(p)
      await p.close()
    }
  },
}

const TABS = Number(process.env.TABS ?? 4)
const limit = setTimeout(() => (console.log('took too long'), chrome.kill(), process.exit(2)), 440_000 / TABS)
let failed = false
try {
  for (let i = 0; i < 100; i++) {
    if (await fetch(`http://127.0.0.1:${port}/json/version`).then((r) => r.ok, () => false)) break
    await sleep(100)
  }
  // Each has a tab with a storage of its own, so they do not see one another. A few at a time, or the computer would choke.
  const left = Object.entries(checks).filter(([name]) => !process.argv[3] || process.argv[3].split(',').includes(name))
  const worker = async () => {
    for (let next; (next = left.shift()); ) {
      const [name, check] = next
      try {
        await check()
        console.log('ok  ', name)
      } catch (error) {
        failed = true
        console.log('FAIL', name, error.message)
      }
    }
  }
  await Promise.all(Array.from({ length: TABS }, worker))
} finally {
  clearTimeout(limit)
  await closeBrowser(chrome, port, profile)
}
process.exit(failed ? 1 : 0)
