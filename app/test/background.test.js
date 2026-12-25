// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
// The coordinator of the extension with a made-up browser around it: moments that are hard to catch in a real one.
import { readFileSync } from 'node:fs'
import { createContext, runInContext } from 'node:vm'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const code = readFileSync(new URL('../../extension/background.js', import.meta.url), 'utf8')
const event = () => {
  const all = []
  return { addListener: (f) => all.push(f), fire: (...args) => all.forEach((f) => f(...args)) }
}
const portOf = (name, id) => ({ name, sender: { tab: { id } }, sent: [], postMessage(m) { this.sent.push(structuredClone(m)) }, onMessage: event(), onDisconnect: event() })
const settle = (ms = 0) => vi.advanceTimersByTimeAsync(ms)
const sound = { volumeDb: 6 }
const original = expect.objectContaining({ sound: null, bypass: false })
const player = (id, url = 'https://www.player.com/song', more = {}) => ({ id, url, title: 'Song', audible: true, ...more })

let chrome
let hosts
let fetched
async function load(query = async () => []) {
  hosts = []
  fetched = vi.fn(async () => ({ arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer }))
  chrome = {
    runtime: {
      connectNative: vi.fn(() => (hosts.push(portOf('host')), hosts.at(-1))),
      lastError: { message: 'not found' },
      getURL: (path) => `chrome-extension://ours${path}`,
      onConnect: event(), onStartup: event(), onInstalled: event(),
    },
    tabs: { query, get: vi.fn(), onUpdated: event(), onRemoved: event(), onReplaced: event() },
    action: { onClicked: event(), setBadgeText: vi.fn(), setTitle: vi.fn() },
    alarms: { create: vi.fn(), onAlarm: event() },
    scripting: { executeScript: vi.fn(async () => {}), getRegisteredContentScripts: vi.fn(async () => []), registerContentScripts: vi.fn(async () => {}), unregisterContentScripts: vi.fn(async () => {}) },
    storage: { session: { get: async () => ({ session: 'kept' }), set: async () => {} } },
    tabCapture: { getMediaStreamId: vi.fn(async () => 'stream') },
    offscreen: { hasDocument: async () => true },
  }
  runInContext(code, createContext({ chrome, console: { warn() {}, debug() {} }, URL, crypto, Date, Promise, setInterval, setTimeout, btoa, fetch: (...args) => fetched(...args) }))
  await settle()
}
const program = (message) => hosts.at(-1).onMessage.fire(message)
const told = (type) => hosts.at(-1).sent.filter((m) => m.type === type)
const listed = () => told('tabs').at(-1)?.tabs ?? []
const page = async (id) => {
  const port = portOf('page', id)
  chrome.runtime.onConnect.fire(port)
  await settle()
  return port
}
const change = async (tab, what = {}) => {
  chrome.tabs.onUpdated.fire(tab.id, what, tab)
  await settle()
}
const apply = async (tab, sound, bypass = false) => {
  program({ type: 'apply', tab, sound, bypass })
  await settle()
}
/** A tab that plays, a program that runs, and offscreen.js that has taken the whole tab. */
async function capture(id) {
  const offscreen = portOf('offscreen')
  chrome.runtime.onConnect.fire(offscreen)
  offscreen.onMessage.fire({ have: [] })
  await settle(3000)
  expect(offscreen.sent.at(-1)).toMatchObject({ tab: id, settings: { sound } })
  return offscreen
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

it('returns every page to the original when the program goes away', async () => {
  await load(async () => [player(1)])
  program({ type: 'online' })
  const port = await page(1)
  await apply(1, sound)
  expect(port.sent.at(-1)).toMatchObject({ sound, bypass: false })
  program({ type: 'offline' })
  expect(port.sent.at(-1)).toEqual(original)
  await apply(1, sound)
  hosts.at(-1).onDisconnect.fire()
  expect(port.sent.at(-1)).toEqual(original)
})

it('finds pages again after the browser has restarted it, even if they come first', async () => {
  let known
  await load(() => new Promise((done) => (known = done)))
  const port = await page(1)
  expect(port.sent).toEqual([])
  known([player(1)])
  await settle()
  program({ type: 'online' })
  await apply(1, sound)
  expect(port.sent.at(-1)).toMatchObject({ sound })
  // Under the same name, or the program would forget the settings of single tabs.
  expect(told('hello')).toEqual([{ type: 'hello', session: 'kept' }])
})

it('finds captured tabs again, too', async () => {
  await load(async () => [player(1)])
  const offscreen = portOf('offscreen')
  chrome.runtime.onConnect.fire(offscreen)
  offscreen.onMessage.fire({ have: [1] })
  await settle()
  const port = await page(1)
  program({ type: 'online' })
  await apply(1, sound)
  expect(offscreen.sent.at(-1)).toMatchObject({ tab: 1, settings: { sound } })
  // Never in both places at once.
  expect(port.sent.at(-1)).toEqual(original)
})

it('takes the whole tab when its page stays silent, and not twice', async () => {
  await load(async () => [player(1)])
  program({ type: 'online' })
  const port = await page(1)
  await apply(1, sound)
  const offscreen = await capture(1)
  expect(port.sent.at(-1)).toEqual(original)
  await settle(5000)
  expect(offscreen.sent.filter((m) => m.stream)).toHaveLength(1)
  offscreen.onMessage.fire({ tab: 1, ended: true })
  await settle()
  expect(port.sent.at(-1)).toMatchObject({ sound })
})

it('does not carry the sound of a captured tab over to another site', async () => {
  await load(async () => [player(1)])
  program({ type: 'online' })
  await apply(1, sound)
  const offscreen = await capture(1)
  await change(player(1, 'https://other.com/'), { url: 'https://other.com/' })
  expect(offscreen.sent.at(-1)).toEqual({ tab: 1, settings: original })

  await apply(1, sound)
  await change({ id: 1, url: 'chrome://newtab', title: '', audible: false }, { url: 'chrome://newtab' })
  expect(offscreen.sent.at(-1)).toEqual({ tab: 1, settings: original })
  // Still captured: the page must not be processed as well.
  await change(player(1), { url: 'https://www.player.com/song' })
  const port = await page(1)
  await apply(1, sound)
  expect(offscreen.sent.at(-1)).toMatchObject({ tab: 1, settings: { sound } })
  expect(port.sent.at(-1)).toEqual(original)
})

it('gives captured tabs up when offscreen.js is gone', async () => {
  await load(async () => [player(1)])
  program({ type: 'online' })
  const port = await page(1)
  await apply(1, sound)
  const offscreen = await capture(1)
  offscreen.onDisconnect.fire()
  expect(port.sent.at(-1)).toMatchObject({ sound })
})

it('tells of trouble only when there is some, and why', async () => {
  await load(async () => [player(1)])
  program({ type: 'online' })
  chrome.tabCapture.getMediaStreamId.mockRejectedValue(new Error('Extension has not been invoked for the current page (see activeTab permission).'))
  const port = await page(1)
  await settle(4000)
  expect(listed()[0].trouble).toBeNull() // nobody has asked for it to be processed
  await apply(1, sound)
  for (let i = 0; i < 100; i++) {
    port.onMessage.fire({ level: 0.1, loudest: 0.2 })
    await settle(100)
    expect(listed()[0].trouble).toBeNull()
  }
  await settle(3000)
  expect(listed()[0].trouble).toBe('click')
  chrome.tabCapture.getMediaStreamId.mockRejectedValue(new Error('Cannot capture a tab with an active stream.'))
  chrome.action.onClicked.fire(player(1))
  await settle(3000)
  expect(listed()[0].trouble).toBe('busy')

  port.onMessage.fire({ level: 0.1, loudest: 0.1 })
  for (const [message, why] of [[{ refused: true }, 'refused'], [{ crashed: true }, 'crashed']]) {
    port.onMessage.fire(message)
    await settle(200)
    expect(listed()[0].trouble).toBe(why)
  }
  // The address changes, or a frame inside the page loads: the page is still the same broken one.
  await change(player(1), { status: 'loading' })
  await settle(200)
  expect(listed()[0].trouble).toBe('crashed')
  // The next page is a new beginning.
  port.onDisconnect.fire()
  const next = await page(1)
  next.onMessage.fire({ level: 0.1, loudest: 0.1 })
  await settle(200)
  expect(listed()[0].trouble).toBeNull()
  // New settings may be understood again.
  next.onMessage.fire({ refused: true })
  await settle(200)
  expect(listed()[0].trouble).toBe('refused')
  await apply(1, { volumeDb: 1 })
  next.onMessage.fire({ level: 0.1, loudest: 0.1 })
  await settle(200)
  expect(listed()[0].trouble).toBeNull()
})

it('does not send the user to click where a click cannot help', async () => {
  await load(async () => [player(1)])
  program({ type: 'online' })
  await apply(1, sound)
  await capture(1)
  await settle(4000)
  expect(listed()[0].trouble).toBe('failed')
})

it('ignores a sound meant for the site a tab has left', async () => {
  await load(async () => [player(1)])
  program({ type: 'online' })
  const port = await page(1)
  await change(player(1, 'https://other.com/'), { url: 'https://other.com/' })
  program({ type: 'apply', tab: 1, host: 'player.com', sound, bypass: false })
  expect(port.sent.at(-1)).toEqual(original)
  program({ type: 'apply', tab: 1, host: 'other.com', sound, bypass: false })
  expect(port.sent.at(-1)).toMatchObject({ sound })
})

it('opens one offscreen page for two tabs at once', async () => {
  await load(async () => [player(1), player(2)])
  let there = false
  chrome.offscreen.hasDocument = async () => there
  chrome.offscreen.createDocument = vi.fn(async () => {
    if (there) throw new Error('Only a single offscreen document may be created.')
    there = true
  })
  program({ type: 'online' })
  await apply(1, sound)
  await apply(2, sound)
  await settle(3000)
  const offscreen = portOf('offscreen')
  chrome.runtime.onConnect.fire(offscreen)
  offscreen.onMessage.fire({ have: [] })
  await settle()
  expect(chrome.offscreen.createDocument).toHaveBeenCalledTimes(1)
  expect(offscreen.sent.filter((m) => m.stream).map((m) => m.tab)).toEqual([1, 2])
})

it('explains itself on pages it cannot change', async () => {
  await load()
  chrome.action.onClicked.fire({ id: 5, url: 'chrome://settings', title: '', audible: false })
  await settle()
  expect(chrome.action.setBadgeText).toHaveBeenLastCalledWith({ text: '!' })
})

it('leaves the players of a site alone once one of them fell silent', async () => {
  await load(async () => [player(1)])
  program({ type: 'online' })
  await apply(1, sound)
  const port = await page(1)
  port.onMessage.fire({ silenced: true })
  await settle(200)
  await change(player(1, undefined, { audible: false }), { audible: false })
  // Silent, so the browser does not call it audible, and still the user has to know.
  expect(listed()[0]).toMatchObject({ audible: false, trouble: 'silenced' })
  // Switching it off does not bring the sound back.
  await apply(1, null)
  await settle(200)
  expect(listed()[0].trouble).toBe('silenced')
  port.onDisconnect.fire()
  await change(player(1), { status: 'loading' })
  await apply(1, { volumeDb: 3 })
  expect((await page(1)).sent.at(-1)).toMatchObject({ whole: true })
})

it('lists tabs from their first sound until they leave the site', async () => {
  await load(async () => [player(1), player(2, 'https://silent.com', { audible: false })])
  program({ type: 'online' })
  expect(listed().map((t) => [t.id, t.host])).toEqual([[1, 'player.com']])
  await change(player(1, undefined, { audible: false }), { audible: false })
  expect(listed().map((t) => [t.id, t.audible])).toEqual([[1, false]])
  await change(player(1, 'https://silent.com', { audible: false, title: undefined }), { url: 'https://silent.com' })
  expect(listed()).toEqual([])
  chrome.tabs.get.mockResolvedValue(player(7))
  chrome.tabs.onReplaced.fire(7, 1)
  await settle()
  expect(listed().map((t) => t.id)).toEqual([7])
})

it('starts the program on a click and then shows the tab, once', async () => {
  await load(async () => [player(1)])
  chrome.action.onClicked.fire(player(1))
  await settle()
  expect(hosts.at(-1).sent).toEqual([{ type: 'launch' }])
  program({ type: 'online' })
  expect(hosts.at(-1).sent.map((m) => m.type)).toEqual(['launch', 'hello', 'tabs', 'pick'])
  program({ type: 'offline' })
  program({ type: 'online' })
  expect(told('pick')).toHaveLength(1)
})

it('keeps looking for the program while something plays, but not in a hurry', async () => {
  await load(async () => [player(1)])
  program({ type: 'online' })
  await settle(60_000)
  expect(hosts).toHaveLength(1)
  hosts[0].onDisconnect.fire()
  await settle(25_000)
  expect(hosts).toHaveLength(1)
  await settle(10_000)
  expect(hosts).toHaveLength(2)
  expect(chrome.action.setBadgeText).not.toHaveBeenCalledWith({ text: '!' })
  // A click does not wait, and does not go unanswered.
  hosts[1].onDisconnect.fire()
  chrome.action.onClicked.fire(player(1))
  await settle()
  expect(hosts).toHaveLength(3)
  hosts[2].onDisconnect.fire()
  expect(chrome.action.setBadgeText).toHaveBeenLastCalledWith({ text: '!' })
})

it('injects its scripts once, not with every move of a slider', async () => {
  await load(async () => [player(1)])
  program({ type: 'online' })
  for (let volumeDb = 0; volumeDb < 50; volumeDb++) await apply(1, { volumeDb })
  expect(chrome.scripting.executeScript).toHaveBeenCalledTimes(2)
})

it('prepares the sites that are switched on, whatever happens to one of them', async () => {
  await load()
  const { registerContentScripts, getRegisteredContentScripts, unregisterContentScripts } = chrome.scripting
  registerContentScripts.mockImplementation(async ([{ id }]) => {
    if (id === 'odd') throw new Error('Invalid value for matches')
  })
  program({ type: 'online' })
  program({ type: 'sites', hosts: ['192.168.1.5', 'odd', 'player.com'] })
  await settle()
  expect(registerContentScripts.mock.calls.map(([[script]]) => script.matches)).toEqual([
    ['*://192.168.1.5/*'],
    ['*://odd/*', '*://www.odd/*'],
    ['*://player.com/*', '*://www.player.com/*'],
  ])
  expect(registerContentScripts.mock.lastCall[0][0]).toMatchObject({ js: ['detached.js'], world: 'MAIN', runAt: 'document_start' })
  getRegisteredContentScripts.mockResolvedValue([{ id: 'player.com' }])
  program({ type: 'sites', hosts: [] })
  await settle()
  expect(unregisterContentScripts).toHaveBeenLastCalledWith({ ids: ['player.com'] })
})

it('sends the icon of a site once, from the store of the browser, and again only when it changes', async () => {
  const [first, second] = ['https://cdn.com/1.png', 'https://cdn.com/2.png']
  await load(async () => [player(1, undefined, { favIconUrl: first }), player(2, 'https://player.com/other', { favIconUrl: first }), player(3, 'https://bare.com/')])
  program({ type: 'online' })
  await settle(6000)
  expect(told('icon')).toEqual([{ type: 'icon', host: 'player.com', data: 'AQID' }])
  expect(String(fetched.mock.calls[0][0])).toBe('chrome-extension://ours/_favicon/?pageUrl=https%3A%2F%2Fwww.player.com%2Fsong&size=64')
  // It blinks: every picture on its way would be too many.
  for (let i = 0; i < 40; i++) {
    for (const id of [1, 2]) await change(player(id, undefined, { favIconUrl: i % 2 ? first : second }), { favIconUrl: 'x' })
    await settle(100)
  }
  // What is on the page in the end is what the program has.
  fetched.mockImplementation(async () => ({ arrayBuffer: async () => new Uint8Array([9]).buffer }))
  await settle(6000)
  expect(told('icon').length).toBeLessThanOrEqual(3)
  expect(told('icon').at(-1).data).toBe('CQ==')
  const after = told('icon').length
  await settle(20_000)
  expect(told('icon')).toHaveLength(after)
  // A program that has just started knows no icons.
  const before = told('icon').length
  program({ type: 'online' })
  await settle(200)
  expect(told('icon').length).toBeGreaterThan(before)
})

it('lets one tab speak for a site whose tabs have different icons', async () => {
  await load(async () => [player(1, undefined, { favIconUrl: 'https://cdn.com/1.png' }), player(2, undefined, { favIconUrl: 'https://cdn.com/2.png' })])
  program({ type: 'online' })
  await settle(30_000)
  expect(told('icon')).toHaveLength(1)
})

it('does without an icon when the browser gives none', async () => {
  await load(async () => [player(1, undefined, { favIconUrl: 'https://cdn.com/1.png' })])
  fetched.mockRejectedValue(new Error('Failed to fetch'))
  program({ type: 'online' })
  await settle(1000)
  expect(told('icon')).toEqual([])
  expect(listed()).toHaveLength(1)
  // Not every second, but not never either.
  await settle(50_000)
  expect(fetched).toHaveBeenCalledTimes(1)
  fetched.mockResolvedValue({ arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer })
  await settle(15_000)
  expect(told('icon')).toHaveLength(1)
})
