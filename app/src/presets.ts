// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
import { type Band, type BandKind, FREQ, GAIN, type Sound, VOLUME, WIDTH, clamp, flat } from './sound'

export interface Preset {
  name: string
  sound: Sound
}

const band = (kind: BandKind, freq: number, gainDb = 0, q = 0.71): Band => ({ kind, freq, gainDb, q })

export const FLAT = 'Обычный'

/** What all the bass presets have between the bass and the top. Found by ear. */
const middle = [band('bell', 64, 5.1), band('bell', 114, -4.5), band('bell', 179, 6.5), band('bell', 584, -4.9), band('bell', 1273, 6.9), band('bell', 1676, -3.9), band('bell', 3782, -3.3)]
const bass = (name: string, low: Band[], top: Band, limit: number): Preset => ({ name, sound: { ...flat(), bands: [...low, ...middle, top], limit } })
const bright = band('highShelf', 10_927, 18.4)
/** A little more at the very bottom, under the shelf. */
const floor = band('bell', 35.88, 2.88)

/** From the strongest to the lightest. Not louder than need be: whoever tries one for the first time may have headphones on. The first is cut flat, the others gently. */
export const BUILT_IN: readonly Preset[] = [
  bass('Жёсткий бас', [band('lowShelf', 82.73, 25.35), band('bell', 20, -1.3)], bright, 1),
  bass('Глубокий бас', [band('lowShelf', 49.65, 30), floor], bright, 0.15),
  bass('Плотный бас', [band('lowShelf', 50.54, 19.86), floor], band('highShelf', 6612, 8), 0.15),
  bass('Лёгкий бас', [band('lowShelf', 45.62, 19.86), floor], band('highShelf', 6632, 7.48), 0.15),
  { name: FLAT, sound: flat() },
]

/** Settings saved before the user had arranged anything. Their own presets step aside if a name is taken now. */
export function modern<S extends { preset: string }>(sources: Record<string, S>, mine: readonly Preset[]): { sources: Record<string, S>; presets: Preset[] } {
  const presets = addPresets([], mine)
  const own = new Map(mine.map((p, i) => [p.name, presets[i]!.name]))
  // The name of the one without changes in version 0.1.
  const today = (name: string) => own.get(name) ?? (name === 'Ровно' ? FLAT : name)
  return { sources: Object.fromEntries(Object.entries(sources).map(([id, source]) => [id, { ...source, preset: today(source.preset) }])), presets }
}

/** The sound of a preset that is no more is the application's own by now. Its name could be given to another one. */
export function adopted<S extends { preset: string; changed: boolean }>(source: S, shelf: readonly Preset[]): S {
  return source.changed || shelf.some((p) => p.name === source.preset) ? source : { ...source, changed: true }
}

/** Settings of the first versions may say "clean" here: one gain for the whole sound, so the bass pressed the voice down with it. The other words are read by the program itself. */
export const softened = <T extends { sound: Sound }>(item: T): T => (typeof item.sound.limit === 'number' ? item : { ...item, sound: { ...item.sound, limit: 0 } })

/** Files of the other equalizer have ten slots, and what is over them does not sound there. */
const FILE_BANDS = 10
const FILE_KINDS: Record<string, BandKind> = { peaking: 'bell', lowshelf: 'lowShelf', highshelf: 'highShelf', highpass: 'lowCut', lowpass: 'highCut' }

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const number = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)

function bandsOf(preset: Record<string, unknown>): Band[] | undefined {
  const { frequencies, gains, qs } = preset
  const filters = [preset.eqFilters, preset.filters].find(Array.isArray)
  let raw: Record<string, unknown>[]
  if (filters) {
    raw = filters.filter(isRecord)
    if (raw.length !== filters.length) return
  } else if (Array.isArray(frequencies) && Array.isArray(gains) && Array.isArray(qs)) {
    const last = frequencies.length - 1
    raw = frequencies.map((frequency, i) => ({ frequency, gain: gains[i], q: qs[i], type: i === 0 ? 'lowshelf' : i === last ? 'highshelf' : 'peaking' }))
  } else return
  const bands: Band[] = []
  for (const { frequency, gain, q, type } of raw.slice(0, FILE_BANDS)) {
    const [freq, gainDb, width] = [number(frequency), number(gain), number(q)]
    const kind = FILE_KINDS[String(type ?? 'peaking')]
    if (freq === undefined || gainDb === undefined || !kind) return
    bands.push({ kind, freq: clamp(freq, FREQ.min, FREQ.max), gainDb: clamp(gainDb, GAIN.min, GAIN.max), q: clamp(width ?? 1, WIDTH.min, WIDTH.max) })
  }
  return bands
}

/** Not offered in the window for now. Reads presets saved to a file by another equalizer. Names it could not understand come back separately. */
export function fromFile(text: string): { presets: Preset[]; skipped: string[] } {
  const file: unknown = JSON.parse(text)
  if (!isRecord(file)) throw new Error('not a list of presets')
  const presets: Preset[] = []
  const skipped: string[] = []
  for (const [name, preset] of Object.entries(file)) {
    const bands = isRecord(preset) ? bandsOf(preset) : undefined
    if (!isRecord(preset) || !bands) {
      skipped.push(name)
      continue
    }
    // A plain multiplier: 1 is unchanged, 10 is the most there is.
    const gain = [preset.gain, preset.volume, preset.preamp].map(number).find((v) => v !== undefined) ?? 1
    const volumeDb = gain > 0 ? clamp(20 * Math.log10(gain), VOLUME.min, VOLUME.max) : VOLUME.min
    presets.push({ name, sound: { ...flat(), bands, volumeDb, limit: 1 } })
  }
  return { presets, skipped }
}

/** How the user has arranged the presets, their own and the built-in ones together. By name. */
export interface Strip {
  order: readonly string[]
  /** Built-in ones that were deleted. */
  removed: readonly string[]
}
export const AS_MADE: Strip = { order: [], removed: [] }
export const isBuiltIn = (name: string) => BUILT_IN.some((p) => p.name === name)

/** All the presets there are, from left to right. The user's own one stands in for a built-in one of the same name. */
export function arranged(mine: readonly Preset[], { order, removed }: Strip): Preset[] {
  const own = new Set(mine.map((p) => p.name))
  const ready = BUILT_IN.filter((p) => !own.has(p.name) && !removed.includes(p.name))
  const all = new Map([...mine, ...ready].map((p) => [p.name, p]))
  const placed = [...new Set(order)].filter((name) => all.has(name))
  const others = (list: readonly Preset[]) => list.map((p) => p.name).filter((name) => !placed.includes(name))
  // New ones come after the rest of the user's own, and what a new version brings is the last.
  const [mineLeft, readyLeft] = [others(mine), others(ready)]
  placed.splice(placed.findLastIndex((name) => own.has(name)) + 1, 0, ...mineLeft)
  return [...placed, ...readyLeft].map((name) => all.get(name)!)
}

/** Adds presets to the user's list. A taken name gets a number instead of replacing somebody's work. */
export function addPresets(mine: readonly Preset[], added: readonly Preset[], removed: readonly string[] = []): Preset[] {
  const result = [...mine]
  const taken = new Set(arranged(mine, { order: [], removed }).map((p) => p.name))
  for (const preset of added) {
    let name = preset.name
    for (let n = 2; taken.has(name); n++) name = `${preset.name} ${n}`
    taken.add(name)
    result.push({ ...preset, name })
  }
  return result
}
