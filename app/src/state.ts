// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
import { computed, effect, signal, untracked } from '@preact/signals'
import { type AppId, type AudioApp, type KnownApp, type Picture, type Source, type Tab, type Target, backend } from './backend'
import { type Moment, type Way, alone, forget, leads, remember, travel } from './history'
import { wantIcon } from './icons'
import { AS_MADE, FLAT, type Preset, type Strip, addPresets, adopted, arranged, isBuiltIn, modern, softened } from './presets'
import { type Band, GAIN, MAX_BANDS, type Sound, WIDTH, clamp, flat, inRange, sameSound } from './sound'
import { learn } from './update'

export const ready = signal(false)
export const failure = signal<string | null>(null)
export const apps = signal<AudioApp[]>([])
export const tabs = signal<Tab[]>([])
/** Browsers that have our extension. */
export const browsers = signal<AppId[]>([])
export const sources = signal<Record<Target, Source>>({})
/** The user's own ones. */
export const presets = signal<readonly Preset[]>([])
const strip = signal<Strip>(AS_MADE)
/** Everything to choose from, in the user's order. */
export const shelf = computed(() => arranged(presets.value, strip.value))
/** Some of the built-in ones were deleted and could come back. */
export const missing = computed(() => strip.value.removed.some((name) => isBuiltIn(name) && !taken(name)))
/** A row of the list: an application, a tab, or the site of tabs that are closed. */
export const chosen = signal<Target | null>(null)
/** Instructions for connecting a browser are open. */
export const connecting = signal<AppId | null>(null)
export const point = signal(-1)
/** The "original" button is being held. */
export const original = signal(false)
export const overDb = signal(0)
/** Applications heard or added since the window opened, by title. What has gone silent must not vanish from under the hand. */
const met = signal<Record<AppId, string>>({})
/** Something went wrong or finished; shown until closed. */
export const notice = signal<string | null>(null)
/** What has just been done to a preset, and how to take it back. It goes away by itself. */
export const undo = signal<{ text: string; back: () => void } | null>(null)

/** Called with every new picture; the graph draws it without going through the page. */
export const spectrumListeners = new Set<(tenths: number[]) => void>()

const SITE = 'site:'
const TAB = 'tab:'
export const siteName = (site: Target) => site.slice(SITE.length)
export const tabOf = (id: Target | null) => tabs.value.find((t) => t.id === id)

/** Where the settings of a row are kept. A tab shares those of its site, unless it has its own. */
const keyOf = (id: Target) => (sources.value[id] ? id : (tabOf(id)?.site ?? id))
const bareName = (id: Target) => (id.startsWith(SITE) ? siteName(id) : id.replace(/\.exe$/, ''))
const blank = (id: Target): Source => ({ on: false, title: titleOf(id), preset: FLAT, changed: false, sound: flat() })

export const titleOf = (id: Target) =>
  tabOf(id)?.title || apps.value.find((a) => a.id === id)?.title || sources.value[id]?.title || met.value[id] || bareName(id)
export const sourceOf = (id: Target) => sources.value[keyOf(id)] ?? blank(id)

export interface Row {
  id: Target
  title: string
  source: Source
  /** Windows has sound of it, even if it is silent at the moment. The others wait in the list until the user takes them off. */
  open: boolean
  playing: boolean
  trouble: string | null
  /** Processed together with this browser, whatever its own settings are. */
  within: string | null
  kind: 'app' | 'browser' | 'tab'
  /** For tabs and sites. */
  site: Target | null
  /** For tabs. */
  browser: AppId | null
}

/** Browsers whose tabs could be told apart if they had our extension. All of them are made from Chromium. */
const CHROMIUM = new Set(['chrome.exe', 'msedge.exe', 'brave.exe', 'vivaldi.exe', 'opera.exe', 'browser.exe', 'chromium.exe'])

const byTitle = (a: Row, b: Row) => a.title.localeCompare(b.title, 'ru')

export const rows = computed<Row[]>(() => {
  const linked = new Set([...browsers.value, ...tabs.value.map((t) => t.browser)])
  const row = (id: Target, more: Partial<Row>): Row => ({ id, title: titleOf(id), source: sourceOf(id), open: true, playing: false, trouble: null, within: null, kind: linked.has(id) || CHROMIUM.has(id) ? 'browser' : 'app', site: id.startsWith(SITE) ? id : null, browser: null, ...more })
  const list = apps.value.map(({ id, playing, trouble }) => row(id, { playing, trouble }))
  // A browser may have tabs before Windows shows it as an application.
  const known = new Set(list.map((r) => r.id))
  for (const id of new Set(tabs.value.map((t) => t.browser))) if (!known.has(id)) list.push(row(id, {}))
  for (const id of new Set([...Object.keys(sources.value), ...Object.keys(met.value)])) {
    // A closed tab never comes back under the same number.
    const visible = list.some((r) => r.id === id) || id.startsWith(TAB) || tabs.value.some((t) => t.site === id)
    if (!visible && !sources.value[id]?.hidden) list.push(row(id, { open: false }))
  }
  return list.sort(byTitle).flatMap((r) => {
    if (r.kind !== 'browser') return [r]
    const within = r.source.on ? r.title : null
    const inside = tabs.value.filter((t) => t.browser === r.id).map(({ id, playing, trouble, site, browser }) => row(id, { playing, trouble, within, kind: 'tab', site, browser }))
    return [r, ...inside.sort(byTitle)]
  })
})

/** Its sound is changed right now: switched on, and not left to the whole browser. */
export const working = (row: Row) => row.source.on && row.within === null

export const currentRow = computed(() => rows.value.find((r) => r.id === chosen.value) ?? null)
export const current = computed<Source | null>(() => {
  if (chosen.value === null) return null
  const source = sourceOf(chosen.value)
  return currentRow.value?.within ? { ...source, on: false } : source
})
export const trouble = computed(() => currentRow.value?.trouble ?? null)
export const within = computed(() => currentRow.value?.within ?? null)
export const selected = computed<Band | null>(() => (current.value?.on ? (current.value.sound.bands[point.value] ?? null) : null))

/** Changes when what is on the screen starts to belong to somebody else, even if the row stays the same: a tab may open another site. */
export const owner = computed(() => (chosen.value === null ? null : keyOf(chosen.value)))

export const complain = (what: string) => (error: unknown) => {
  console.error(what, error)
  notice.value = `${what}: ${error instanceof Error ? error.message : String(error)}`
}

const unsent = new Set<Target>()
/** A drag changes the sound faster than the screen refreshes; one message per frame is enough. */
function send(id: Target) {
  if (unsent.size === 0) requestAnimationFrame(flush)
  unsent.add(id)
}
function flush() {
  for (const id of unsent) backend.setSource(id, sources.value[id] ?? null).catch(complain('Настройка не применилась'))
  unsent.clear()
}

function put(key: Target, source: Source | null) {
  // Nobody can judge a change without hearing it, and the original may belong to other settings after it.
  playOriginal(false)
  const { [key]: _, ...others } = sources.value
  sources.value = source ? { ...others, [key]: source } : others
  if (!source) forget(key)
  send(key)
}

export function update(id: Target, change: Partial<Source>) {
  const key = keyOf(id)
  // The name of a song would be a strange title for a site.
  const { hidden: _, ...source } = sourceOf(id)
  put(key, { ...source, title: key.startsWith(SITE) ? siteName(key) : titleOf(id), ...change })
}

/** Takes something silent off the list. Its sound is kept for the next time. */
export function hide(id: Target) {
  update(id, { on: false, hidden: true })
  if (chosen.value === id) chooseFirst()
}

/** Somebody has set up single sites, so the tabs of a browser are told apart, even if it is closed now. */
const sitesApart = () => Object.keys(sources.value).some((id) => id.startsWith(SITE) || id.startsWith(TAB))

/** The tabs of this browser could have sounds of their own, and nobody has seen to it yet. */
export const separable = ({ id, kind, open }: Row) => kind === 'browser' && !browsers.value.includes(id) && (open || !sitesApart())

/** Puts an application on the list and switches it on, whether it sounds or not. One that is there already is only shown. */
export function add({ id, title }: KnownApp) {
  const listed = rows.value.some((r) => r.id === id)
  met.value = { ...met.value, [id]: title }
  void wantIcon(id, 1)
  choose(id)
  // The whole browser would take their own sound away from its tabs and sites.
  const parted = browsers.value.includes(id) || (CHROMIUM.has(id) && sitesApart())
  if (!listed) update(id, parted ? {} : { on: true })
}

/** Whole browser or its separate tabs: switching one on switches the other off, their sound cannot be told apart. */
export function toggle({ id, source, within }: Row) {
  const tab = tabOf(id)
  if (tab && within !== null) {
    update(tab.browser, { on: false })
    update(id, { on: true })
  } else update(id, { on: !source.on })
}

export function switchOn() {
  const row = currentRow.value
  if (row && !working(row)) toggle(row)
}

export const ownSound = (tab: Tab) => sources.value[tab.id] !== undefined

/** Chooses whether the settings belong to one tab or to its whole site. The sound itself stays. */
export function setOwnSound(tab: Tab, own: boolean) {
  if (own === ownSound(tab)) return
  const source = sourceOf(tab.id)
  if (own) {
    put(tab.id, { ...source, title: tab.title })
    // Nobody has switched the site itself off, so it does not stay in the list without its tabs.
    if (sources.value[tab.site]) put(tab.site, { ...sources.value[tab.site]!, on: false, hidden: true })
  } else {
    put(tab.site, { ...source, title: siteName(tab.site) })
    put(tab.id, null)
  }
}

const momentOf = ({ preset, changed, sound }: Source): Moment => ({ preset, changed, sound })

export function updateSound(change: (sound: Sound) => Partial<Sound>) {
  const id = chosen.value
  if (id === null) return
  const source = sourceOf(id)
  remember(keyOf(id), momentOf(source))
  update(id, { changed: true, sound: { ...source.sound, ...change(source.sound) } })
}

/** There is something to go back to, or to come back from. Not while the sound is off or replaced by the original: nobody would hear what has changed. */
export const canStep = (way: Way) => chosen.value !== null && !!current.value?.on && !original.value && leads(keyOf(chosen.value), momentOf(sourceOf(chosen.value)), way)

/** Takes the last change of the sound back, or makes it again. */
export function step(way: Way) {
  const id = chosen.value
  if (id === null || !canStep(way)) return
  const now = sourceOf(id)
  const { preset, changed, sound } = travel(keyOf(id), momentOf(now), way)!
  // The preset may have been renamed, deleted or given another sound since.
  const itself = shelf.value.some((p) => p.name === preset && sameSound(p.sound, sound))
  update(id, { preset, changed: changed || !itself, sound })
  // The numbers of the points are others now.
  if (sound.bands.length !== now.sound.bands.length) point.value = -1
}

export const moveBand = (index: number, change: (band: Band) => Partial<Band>) =>
  updateSound(({ bands }) => ({
    bands: bands.map((band, i) => {
      if (i !== index) return band
      const next = { ...band, ...change(band) }
      return {
        ...next,
        freq: inRange(next.kind, next.freq),
        gainDb: clamp(next.gainDb, GAIN.min, GAIN.max),
        q: clamp(next.q, WIDTH.min, WIDTH.max),
      }
    }),
  }))

export function addBand(freq: number, gainDb: number) {
  const bands = current.value?.sound.bands
  if (!bands || bands.length >= MAX_BANDS) return
  alone(() => updateSound(() => ({ bands: [...bands, { kind: 'bell', freq, gainDb, q: 1 }] })))
  point.value = bands.length
}

export function removeBand(index: number) {
  alone(() => updateSound(({ bands }) => ({ bands: bands.filter((_, i) => i !== index) })))
  point.value = -1
}

export function choose(id: Target | null) {
  playOriginal(false)
  chosen.value = id
  connecting.value = null
  point.value = -1
  backend.show(id).catch(complain('Не удалось показать звук'))
}

export function usePreset({ name, sound }: Preset) {
  if (chosen.value === null) return
  const [key, was] = [keyOf(chosen.value), momentOf(sourceOf(chosen.value))]
  alone(() => remember(key, was))
  switchOn()
  update(chosen.value, { on: true, preset: name, changed: false, sound: structuredClone(sound) })
  point.value = -1
}

function setPresets(next: readonly Preset[], change: Partial<Strip> = {}) {
  undo.value = null
  presets.value = next
  strip.value = { ...strip.value, ...change }
  backend.setPresets(next, strip.value).catch(complain('Шаблоны не сохранились'))
}

const REGRET = 10_000
/** Does something to a preset that cannot be repeated by hand, and leaves a way back. */
function regrettable(name: string, text: string, act: () => void) {
  const before = { presets: presets.value, strip: strip.value, sources: sources.value }
  act()
  const after = sources.value
  const wrong = shelf.value.find((p) => p.name === name)?.sound
  const back = () => {
    setPresets(before.presets, before.strip)
    for (const [id, source] of Object.entries(sources.value)) {
      const [was, became] = [before.sources[id], after[id]]
      if (became && became !== was && source.sound === became.sound && source.preset === became.preset && source.changed === became.changed) {
        // It may have been switched on or off since, and stays so. One that had no settings of its own goes back to having none.
        const { preset, changed, sound } = was ?? blank(id)
        put(id, was || source !== became ? { ...source, preset, changed, sound } : null)
      } else if (wrong && source.preset === name && !source.changed && sameSound(source.sound, wrong)) {
        // Got the preset while it was wrong. The sound stays, but it is not that of the preset any more.
        put(id, { ...source, changed: true })
      }
    }
  }
  const offer = { text, back }
  undo.value = offer
  setTimeout(() => undo.value === offer && (undo.value = null), REGRET)
}

export const taken = (name: string) => shelf.value.some((p) => p.name === name)
const names = () => shelf.value.map((p) => p.name)
/** Under its old name a built-in one would come back at once. */
const without = (name: string) => (isBuiltIn(name) ? [...new Set([...strip.value.removed, name])] : strip.value.removed)
/** Everything that has the sound of this preset, unless it was adjusted since. */
const users = (name: string) => Object.entries(sources.value).filter(([, source]) => source.preset === name && !source.changed)

export function savePreset(name: string) {
  const id = chosen.value
  if (id === null) return
  const added = { name, sound: structuredClone(sourceOf(id).sound) }
  const next = addPresets(presets.value, [added], strip.value.removed)
  setPresets(next)
  update(id, { preset: next[next.length - 1]!.name, changed: false })
}

/** "Обычный" is where everything begins, so it stays as it is. */
export const isFixed = (name: string) => name === FLAT

export function deletePreset(name: string) {
  if (isFixed(name) || !taken(name)) return
  regrettable(name, `Шаблон «${name}» удалён`, () => {
    const inUse = users(name)
    setPresets(presets.value.filter((p) => p.name !== name), { removed: without(name) })
    // Where it is in use its sound stays, and from now on there is only that one copy of it.
    for (const [id, source] of inUse) put(id, { ...source, changed: true })
  })
}

/** The name must be free. */
export function renamePreset(name: string, to: string) {
  const preset = shelf.value.find((p) => p.name === name)
  if (!preset || isFixed(name) || taken(to)) return
  const order = names().map((n) => (n === name ? to : n))
  const own = presets.value.some((p) => p.name === name)
  const next = own ? presets.value.map((p) => (p.name === name ? { ...p, name: to } : p)) : [...presets.value, { name: to, sound: structuredClone(preset.sound) }]
  setPresets(next, { order, removed: without(name) })
  for (const [id, source] of Object.entries(sources.value)) if (source.preset === name) put(id, { ...source, preset: to })
}

/** Puts the sound of the chosen application into a preset that is there already. */
export function overwritePreset(name: string) {
  const id = chosen.value
  if (id === null || isFixed(name) || !taken(name)) return
  regrettable(name, `Шаблон «${name}» изменён`, () => {
    const sound = structuredClone(sourceOf(id).sound)
    const inUse = users(name)
    const order = names()
    const own = presets.value.some((p) => p.name === name)
    setPresets(own ? presets.value.map((p) => (p.name === name ? { name, sound } : p)) : [...presets.value, { name, sound }], { order })
    // Whatever is called by this name sounds like it.
    for (const [key, source] of inUse) put(key, { ...source, sound: structuredClone(sound) })
    update(id, { preset: name, changed: false })
  })
}

export const arrangePresets = (order: readonly string[]) => setPresets(presets.value, { order })
export const restoreBuiltIn = () => setPresets(presets.value, { order: names(), removed: [] })

/** Pictures stop coming when nobody can see the window. */
const UNSEEN = 1500
let seen = 0
let watching = 0

/** The unprocessed sound, to compare. Only while the window is there to say so. */
export function playOriginal(on: boolean) {
  if (original.value === on || (on && !current.value?.on)) return
  original.value = on
  clearInterval(watching)
  seen = Date.now()
  if (on) watching = setInterval(() => Date.now() - seen > UNSEEN && playOriginal(false), 500) as unknown as number
  backend.playOriginal(on && chosen.value !== null ? keyOf(chosen.value) : null).catch(complain('Не удалось переключить на оригинал'))
}

/** The message of the program, which comes with every picture until it is closed. Only a new one is shown, or it would take the place of whatever has gone wrong here since. */
let held: string | null = null

export function closeNotice() {
  // It was covered by another one, and nobody has read it to the end.
  if (held !== null && notice.value !== held) return void (notice.value = held)
  notice.value = null
  backend.dismissNotice().catch(complain('Сообщение не закрылось'))
}

/** In everything but the level, which has a place of its own. */
const same = <T extends AudioApp | Tab>(a: T[], b: T[]) => a.length === b.length && a.every((x, i) => (Object.keys(x) as (keyof T)[]).every((key) => key === 'level' || x[key] === b[i]![key]))

/** How loud each application and tab is, 0 to 1. Kept apart from them, so that the list is not redrawn 30 times a second. */
export const loudness = new Map<Target, number>()

function hear(sounding: { id: Target; level: number }[]) {
  const here = new Set(sounding.map((s) => s.id))
  for (const id of loudness.keys()) if (!here.has(id)) loudness.delete(id)
  for (const { id, level } of sounding) {
    // Quiet sounds are lifted a little, or only shouting would be seen. Up faster than down, like a needle.
    const [last, next] = [loudness.get(id) ?? 0, level > 0 ? Math.min(level, 1) ** 0.6 : 0]
    loudness.set(id, last + (next - last) * (next > last ? 0.5 : 0.15))
  }
}

function receive(picture: Picture) {
  seen = Date.now()
  hear([...picture.apps, ...picture.tabs])
  if (!same(apps.value, picture.apps)) {
    apps.value = picture.apps
    met.value = { ...met.value, ...Object.fromEntries(picture.apps.map(({ id }) => [id, titleOf(id)])) }
    for (const { id } of picture.apps) void wantIcon(id, 1)
  }
  if (!same(tabs.value, picture.tabs)) {
    follow(picture.tabs)
    for (const { site, icon } of picture.tabs) if (icon) void wantIcon(site, icon)
  }
  if (browsers.value.join() !== picture.browsers.join()) meet(picture.browsers)
  overDb.value = Math.max(picture.overDb, overDb.value - 0.6)
  learn(picture.update)
  if (picture.notice !== held) {
    held = picture.notice
    if (held !== null) notice.value = held
  }
  if (picture.picked !== null) choose(picture.picked)
  // A tab that was closed is no longer in the list.
  if (connecting.value === null && !currentRow.value) chooseFirst()
  for (const draw of spectrumListeners) draw(picture.spectrum)
}

/** Takes the new list of tabs. If the chosen one is closed, its site stays on the screen while it is in the list. */
function follow(next: Tab[]) {
  const gone = tabOf(chosen.value)
  tabs.value = next
  // The site was chosen while it had no tabs, and now one is open.
  const back = next.find((t) => t.site === chosen.value)
  if (back) return choose(back.id)
  if (!gone || tabOf(gone.id)) return
  const other = next.find((t) => t.site === gone.site && !ownSound(t))
  choose(other?.id ?? (rows.value.some((r) => r.id === gone.site) ? gone.site : null))
}

/** Takes the new list of browsers. The instructions have done their job once the browser appears. */
function meet(next: AppId[]) {
  const waited = connecting.value
  browsers.value = next
  if (waited !== null && next.length) choose(next.includes(waited) ? waited : next[0]!)
}

export const startConnecting = (browser: AppId) => {
  choose(browser)
  connecting.value = browser
}
export const connectBrowser = () => backend.connectBrowser()
/** The new version takes the place of this one, so an answer means trouble. */
export const renew = () => backend.installUpdate().catch(complain('Не удалось обновить'))
export const showExtension = () => backend.showExtension().catch(complain('Не удалось открыть папку'))

/** Whatever is being processed, or at least audible, is what the user came for. */
function chooseFirst() {
  const first = rows.value.find((r) => working(r) && r.playing) ?? rows.value.find(working) ?? rows.value.find((r) => r.playing) ?? rows.value[0]
  const id = first?.id ?? null
  if (id !== chosen.value) choose(id)
}

export async function begin() {
  try {
    const start = await backend.start()
    // Once the user has arranged them, every name is already today's, and may well be that of a built-in one.
    const named = start.settings.strip ? start.settings : modern(start.settings.sources, start.settings.presets)
    presets.value = named.presets.map(softened)
    strip.value = start.settings.strip ?? AS_MADE
    const settings = { sources: Object.fromEntries(Object.entries(named.sources).map(([id, source]) => [id, adopted(softened(source), shelf.value)])), presets: presets.value }
    sources.value = settings.sources
    // Saved at once and together: half of the new names would point at other presets next time.
    const renewed = (now: { sound: Sound }, before: { sound: Sound }) => now.sound.limit !== before.sound.limit
    if (settings.presets.some((p, i) => p.name !== start.settings.presets[i]!.name || renewed(p, start.settings.presets[i]!))) backend.setPresets(settings.presets, strip.value).catch(complain('Шаблоны не сохранились'))
    for (const [id, source] of Object.entries(settings.sources)) {
      const before = start.settings.sources[id]!
      if (source.preset !== before.preset || source.changed !== before.changed || renewed(source, before)) backend.setSource(id, source).catch(complain('Настройка не применилась'))
    }
    failure.value = start.failure
    ready.value = true
    // A page reloaded with the button held would leave the original playing.
    await backend.playOriginal(null)
    await backend.watch(receive)
  } catch (error) {
    failure.value = String(error)
    ready.value = true
  }
}

/** What the original would be compared with: these settings, while they are on and heard. */
const comparable = computed(() => (current.value?.on && currentRow.value?.open ? keyOf(chosen.value!) : null))
effect(() => {
  // A tab may open another site, and a program may be closed. What comes next starts processed.
  comparable.value
  untracked(() => playOriginal(false))
})
