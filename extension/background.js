// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
// Keeps the program, the pages and the captured tabs in touch. All decisions are made in the program:
// it is told which tabs there are and says what each of them should sound like.

const HOST = 'app.feneq.desktop'
const ORIGINAL = { sound: null, bypass: false, watched: false }
const REPORT_EVERY = 100
/** A tab that has been audible this long without a sound reaching us cannot be processed on its page. */
const DEAF_AFTER = 2500
/** Some sites blink with their icon to call for attention. */
const ICON_EVERY = 5000
const ICON_AGAIN = 60_000
const ICON_SIDE = 64
/** Long enough for an installer to replace the program in peace. */
const RECONNECT_AFTER = 30_000

/** Connection to the program, through a small process the browser starts for us. */
let host = null
let online = false
let lastAttempt = 0
let lastReport = ''
/** Tabs keep their numbers until the browser is closed, even if we are restarted. So does this name. */
let session = null
/** Tab whose sound the program is drawing. */
let watched = null
/** Tab to show as soon as the program is running. */
let picked = null
let offscreen = null
/** Resolved when offscreen.js is there. Several tabs may be waiting for it. */
let offscreenReady = null
const tabs = new Map()
/** Tabs whose whole sound goes through offscreen.js, whatever page they show. */
const captured = new Set()
/** Sites whose players fell silent after they were taken over. Only the whole tab is taken there. */
const whole = new Set()
/** Icons of sites the program has got from us since it started. */
const icons = new Map()

const hostOf = (url) => {
  try {
    const { protocol, hostname } = new URL(url)
    return /^https?:$/.test(protocol) ? hostname.replace(/^www\./, '') : null
  } catch {
    return null
  }
}
const tell = (message) => online && host?.postMessage(message)

function connect({ patient = true } = {}) {
  if (!session || host || (patient && Date.now() - lastAttempt < RECONNECT_AFTER)) return
  lastAttempt = Date.now()
  host = chrome.runtime.connectNative(HOST)
  host.onMessage.addListener(obey)
  host.onDisconnect.addListener(() => {
    console.warn('FenEQ is not reachable:', chrome.runtime.lastError?.message)
    // The user has clicked our icon and is waiting for something to happen.
    if (picked !== null) sign('!', 'FenEQ не найден. Открой программу FenEQ и нажми там «Вкладки отдельно»')
    host = null
    lastAttempt = Date.now()
    goOffline()
  })
}

function sign(badge, title) {
  void chrome.action.setBadgeText({ text: badge })
  void chrome.action.setTitle({ title })
}

function goOffline() {
  online = false
  watched = null
  for (const [id, tab] of tabs) {
    tab.sound = null
    pass(id)
  }
}

function obey(message) {
  switch (message.type) {
    case 'online':
      online = true
      lastReport = ''
      icons.clear()
      sign('', 'Открыть эту вкладку в FenEQ')
      tell({ type: 'hello', session })
      report()
      if (picked !== null) tell({ type: 'pick', tab: picked })
      picked = null
      break
    case 'offline':
      goOffline()
      break
    case 'sites':
      void prepare(message.hosts)
      break
    case 'apply': {
      const tab = tabs.get(message.tab)
      // Meant for the site this tab has just left.
      if (!tab || (message.host && message.host !== tab.host)) break
      // Whether these settings are understood remains to be seen.
      for (const page of tab.pages) if (page.problem === 'refused') page.problem = null
      if (tab.problem === 'refused') tab.problem = null
      const fresh = !tab.sound && message.sound
      if (fresh) tab.quietSince = Date.now()
      tab.sound = message.sound
      tab.bypass = message.bypass
      pass(message.tab)
      if (fresh) void inject(message.tab)
      break
    }
    case 'watch': {
      const before = watched
      watched = message.tab
      for (const id of new Set([before, watched])) if (id !== null) pass(id)
      break
    }
  }
}

let preparing = Promise.resolve()
/** On sites the user has switched on, players that are not on the page are made visible to us from the
 * start: once such a player sounds, it is too late to find it. */
function prepare(hosts) {
  return (preparing = preparing.then(async () => {
    const old = await chrome.scripting.getRegisteredContentScripts()
    if (old.length) await chrome.scripting.unregisterContentScripts({ ids: old.map((script) => script.id) })
    for (const name of hosts) {
      // An address made of numbers has no "www", and one bad address spoils the whole order.
      const matches = [name, `www.${name}`].filter((host) => URL.canParse(`http://${host}`)).map((host) => `*://${host}/*`)
      try {
        await chrome.scripting.registerContentScripts([{ id: name, js: ['detached.js'], matches, allFrames: true, runAt: 'document_start', world: 'MAIN' }])
      } catch (error) {
        // The first song of such a player will need a click on our icon.
        console.warn(`${name} was not prepared:`, error)
      }
    }
  }).catch((error) => console.warn('sites were not prepared:', error)))
}

/** Hands the settings of a tab to whoever plays it. */
function pass(id) {
  const tab = tabs.get(id)
  const settings = tab?.sound ? { sound: tab.sound, bypass: tab.bypass, watched: watched === id, whole: whole.has(tab.host) } : { ...ORIGINAL, watched: watched === id }
  if (captured.has(id)) offscreen?.postMessage({ tab: id, settings })
  for (const page of tab?.pages ?? []) page.postMessage(captured.has(id) ? ORIGINAL : settings)
}

async function inject(tabId) {
  const into = { target: { tabId, allFrames: true }, injectImmediately: true }
  try {
    await Promise.all([
      chrome.scripting.executeScript({ ...into, files: ['detached.js'], world: 'MAIN' }),
      chrome.scripting.executeScript({ ...into, files: ['chain.js', 'content.js'] }),
    ])
  } catch (error) {
    // The tab was closed or moved on; or it is a page extensions may not touch, which will show as trouble.
    console.debug(`tab ${tabId}:`, error)
  }
}

/** `player` is whatever has told us: the page, or the tab itself if it is captured. */
function heard(id, message, player = tabs.get(id)) {
  const { level, loudest, picture, rate, crashed, refused, silenced } = message
  const tab = tabs.get(id)
  if (!tab) return
  if (picture) {
    if (watched === id) tell({ type: 'sound', tab: id, rate, data: picture })
  } else if (silenced) {
    whole.add(tab.host)
    void chrome.storage.session.set({ whole: [...whole] })
    player.problem = 'silenced'
  } else if (crashed) player.problem = 'crashed'
  else if (refused) player.problem = 'refused'
  else if (level !== undefined) {
    tab.level = Math.max(tab.level, level)
    tab.loudest = Math.max(tab.loudest, loudest)
    if (level > 0.0003) tab.quietSince = Date.now()
  }
}

/** What is wrong with a page goes away together with the page, and not when only its address changes. */
const problemOf = (tab) => tab.problem ?? [...tab.pages].map((page) => page.problem).find(Boolean)

/** Why a tab does not sound as the user wants. The program puts it into words. */
function trouble(tab) {
  const problem = problemOf(tab)
  if (problem === 'silenced') return problem
  if (!tab.sound) return null
  if (problem) return problem
  return tab.audible && Date.now() - tab.quietSince > DEAF_AFTER ? tab.refusal : null
}

function report() {
  if (!host && [...tabs.values()].some((tab) => tab.audible)) connect()
  if (!online) return
  const list = []
  // One tab speaks for its site, or two with different icons would take turns.
  const drawn = new Set()
  for (const [id, tab] of tabs) {
    if (!tab.known) continue
    if (tab.icon && !drawn.has(tab.host)) {
      drawn.add(tab.host)
      void sendIcon(tab)
    }
    const why = trouble(tab) && captured.has(id) && !problemOf(tab) ? 'failed' : trouble(tab)
    // The user may have clicked our icon on this tab already; then the browser lets us take the whole tab.
    if (why && !problemOf(tab) && !captured.has(id) && !tab.tried) void capture(id)
    list.push({ id, title: tab.title ?? '', host: tab.host, audible: tab.audible, level: tab.level, loudest: tab.loudest, trouble: why })
    tab.level = 0
    tab.loudest = 0
  }
  const text = JSON.stringify(list)
  if (text === lastReport) return
  lastReport = text
  tell({ type: 'tabs', tabs: list })
}
setInterval(report, REPORT_EVERY)

/** The browser keeps the pictures itself, so nothing is asked from the site. For a page without one it would give out a picture of its own. */
async function sendIcon({ host: site, url, icon }) {
  const last = icons.get(site)
  if (last?.icon === icon || Date.now() - last?.at < ICON_EVERY) return
  icons.set(site, { icon, at: Date.now() })
  try {
    const address = new URL(chrome.runtime.getURL('/_favicon/'))
    address.searchParams.set('pageUrl', url)
    address.searchParams.set('size', String(ICON_SIDE))
    const bytes = new Uint8Array(await (await fetch(address)).arrayBuffer())
    tell({ type: 'icon', host: site, data: btoa(String.fromCharCode(...bytes)) })
  } catch (error) {
    // The program draws a letter instead, and a later try may go better.
    console.debug(`no icon of ${site}:`, error)
    icons.set(site, { icon: null, at: Date.now() + ICON_AGAIN - ICON_EVERY })
  }
}

/** Another page may be more willing. */
const FRESH = { problem: null, tried: false, refusal: 'click' }

/** @param {chrome.tabs.Tab} tab */
function update({ id, url, title, audible, favIconUrl }) {
  if (id === undefined) return
  const site = hostOf(url ?? '')
  if (!site) {
    tabs.delete(id)
    // A captured tab stays captured on any page.
    return pass(id)
  }
  let tab = tabs.get(id)
  if (!tab) {
    tab = { pages: new Set(), sound: null, bypass: false, known: false, level: 0, loudest: 0, quietSince: Date.now(), ...FRESH }
    tabs.set(id, tab)
  }
  // A tab stays in the list after a pause, until it goes to another site.
  if (tab.host !== site) {
    Object.assign(tab, { host: site, known: false, sound: null, ...FRESH })
    pass(id)
  }
  if (audible && !tab.audible) tab.quietSince = Date.now()
  Object.assign(tab, { url, title, audible: Boolean(audible), icon: favIconUrl })
  tab.known ||= tab.audible
}

/** Everything known about tabs is lost when the browser restarts us. Events may come before this is done. */
const ready = (async () => {
  /** @type {{ session?: string, whole?: string[] }} */
  const kept = await chrome.storage.session.get(['session', 'whole'])
  for (const site of kept.whole ?? []) whole.add(site)
  const name = kept.session ?? crypto.randomUUID()
  await chrome.storage.session.set({ session: name })
  for (const tab of await chrome.tabs.query({})) update(tab)
  session = name
})()
void ready.then(() => connect())

chrome.tabs.onUpdated.addListener(async (id, change, tab) => {
  await ready
  update(tab)
  if (change.audible) connect()
  if (change.status === 'loading' && tabs.has(id)) Object.assign(tabs.get(id), FRESH)
  // Frames appear at any time; injecting again does nothing where we already are.
  if (tabs.get(id)?.sound && (change.status || change.audible)) void inject(id)
  if (change.url || change.audible !== undefined || change.title) report()
})
chrome.tabs.onRemoved.addListener(async (id) => {
  await ready
  tabs.delete(id)
  report()
})
chrome.tabs.onReplaced.addListener(async (now, before) => {
  await ready
  tabs.delete(before)
  update(await chrome.tabs.get(now))
  report()
})

chrome.runtime.onConnect.addListener((port) => {
  if (port.name === 'offscreen') return meetOffscreen(port)
  const id = port.sender?.tab?.id
  let open = true
  port.onMessage.addListener((message) => heard(id, message, port))
  port.onDisconnect.addListener(() => {
    open = false
    tabs.get(id)?.pages.delete(port)
  })
  // The page may be what has woken us up.
  void ready.then(() => {
    if (!open || !tabs.has(id)) return
    tabs.get(id).pages.add(port)
    pass(id)
  })
})

function meetOffscreen(port) {
  offscreen = port
  port.onMessage.addListener(async (message) => {
    const { have, tab: id, failed, ended } = message
    await ready
    if (have) {
      have.forEach((id) => captured.add(id))
      have.forEach(pass)
      offscreenReady?.resolve()
    } else if (failed || ended) {
      captured.delete(id)
      if (failed) refuse(id, failed)
      pass(id)
    } else heard(id, message)
  })
  port.onDisconnect.addListener(() => {
    if (offscreen !== port) return
    offscreen = null
    // It is gone together with everything it has captured; those tabs sound by themselves again.
    const lost = [...captured]
    captured.clear()
    lost.forEach(pass)
  })
}

function refuse(id, error) {
  const text = String(error)
  const reason = /not been invoked|activeTab/i.test(text) ? 'click' : /active stream/i.test(text) ? 'busy' : 'failed'
  if (reason !== 'click') console.warn(`tab ${id} was not captured:`, text)
  if (tabs.has(id)) tabs.get(id).refusal = reason
}

let offscreenOpening = null
async function openOffscreen() {
  offscreenReady = Promise.withResolvers()
  if (!(await chrome.offscreen.hasDocument()))
    await chrome.offscreen.createDocument({ url: 'offscreen.html', reasons: ['USER_MEDIA'], justification: 'Processes the sound of tabs' })
  await offscreenReady.promise
}

/** Takes the sound of the whole tab. The browser allows it only after a click on our icon there. */
async function capture(id) {
  const tab = tabs.get(id)
  if (!tab || captured.has(id)) return
  tab.tried = true
  try {
    const stream = await chrome.tabCapture.getMediaStreamId({ targetTabId: id })
    if (!offscreen) await (offscreenOpening ??= openOffscreen().finally(() => (offscreenOpening = null)))
    captured.add(id)
    tab.quietSince = Date.now()
    offscreen.postMessage({ tab: id, stream, settings: { sound: tab.sound, bypass: tab.bypass, watched: watched === id } })
    pass(id)
  } catch (error) {
    refuse(id, error)
  }
}

chrome.action.onClicked.addListener(async (clicked) => {
  await ready
  update(clicked)
  const tab = tabs.get(clicked.id)
  if (!tab) return sign('!', 'FenEQ работает только на обычных сайтах. Звук остального можно менять у всего браузера сразу')
  Object.assign(tab, { known: true, tried: false })
  picked = clicked.id
  connect({ patient: false })
  report()
  if (online) {
    tell({ type: 'pick', tab: picked })
    picked = null
  } else {
    // The small process answers even if the program itself is not running.
    host?.postMessage({ type: 'launch' })
  }
})

// Something has to wake us up if the program appears while music plays without a pause.
void chrome.alarms.create('connect', { periodInMinutes: 1 })
chrome.alarms.onAlarm.addListener(async () => {
  await ready
  report()
})
chrome.runtime.onStartup.addListener(() => {})
chrome.runtime.onInstalled.addListener(() => {})
