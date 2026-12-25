// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
import { CURVE_HZ, SAMPLE_RATE, toX } from './scale'
import { type Band, type BandKind, FREQ, GAIN, type Sound, clamp, depthBands, inRange, isCut, isShelf, response } from './sound'

/** What all of it together does to the sound at these frequencies, dB. */
export const lineAt = ({ bands, depth }: Sound, hz: readonly number[]) =>
  [...bands, ...depthBands(depth)].map((band) => response(band, hz, SAMPLE_RATE)).reduce((sum, part) => sum.map((v, i) => v + part[i]!), hz.map(() => 0))

/** Share of its strength a shelf has where its point stands. The last bit comes too far away to wait for. */
const SHARE = 0.9

/** How many times further than its middle a shelf has that share: its own formula, solved for the frequency. */
function reach(gainDb: number) {
  const a = 10 ** (Math.max(Math.abs(gainDb), 0.01) / 40)
  const goal = a ** (4 * SHARE)
  return ((a ** 2 * (goal - 1)) / (a ** 4 - goal)) ** 0.25
}
/** Filters measure frequencies in their own way, which matters near the upper end. */
const times = (freq: number, by: number) => (Math.atan(Math.tan((Math.PI * Math.min(freq, 23_900)) / SAMPLE_RATE) * by) * SAMPLE_RATE) / Math.PI

/** Where a shelf levels off, even if that is outside of the graph. */
function levels({ kind, freq, gainDb }: Band) {
  if (!isShelf(kind)) return freq
  return times(freq, kind === 'highShelf' ? reach(gainDb) : 1 / reach(gainDb))
}

/** Frequency the point of a band stands at. The band keeps the middle of a shelf, where it is only half as strong. The point is where the shelf levels off: everything beyond it is as high as the point itself. */
export const placeOf = (band: Band) => clamp(levels(band), FREQ.min, FREQ.max)

/** What to change in a band for its point to stand at this frequency. Without it the point stays where it is. */
export function standing(band: Band, { at, kind = band.kind, ...more }: { at?: number; gainDb?: number; kind?: BandKind }) {
  const gainDb = clamp(more.gainDb ?? band.gainDb, GAIN.min, GAIN.max)
  // A shelf may level off outside of the graph, and its point waits at the edge. Until it is moved from there, the shelf stays as it is.
  const waits = levels(band) !== placeOf(band) && at !== undefined && Math.abs(clamp(at, FREQ.min, FREQ.max) / placeOf(band) - 1) < 0.005
  const place = at === undefined || waits ? levels(band) : clamp(at, FREQ.min, FREQ.max)
  const freq = isShelf(kind) ? times(place, kind === 'highShelf' ? 1 / reach(gainDb) : reach(gainDb)) : place
  return { kind, gainDb, freq: inRange(kind, freq) }
}

/** Height a point stands at, dB: its own number, whatever the others add to the sound there. A cut has no number, and its point stands on its slope. */
export const heightOf = (band: Band) => (isCut(band.kind) ? response(band, [placeOf(band)], SAMPLE_RATE)[0]! : band.gainDb)

/** The same point with another shape: as high as it was, at the same place. */
export function reshaped(band: Band, kind: BandKind): Partial<Band> {
  const next = standing(band, { kind })
  // A narrow bell would make a cut whistle at its edge.
  return isCut(kind) === isCut(band.kind) ? next : { ...next, q: isCut(kind) ? 0.71 : 1 }
}

/** Where the line is calculated: evenly, and at every point exactly. Otherwise the top of a narrow one falls between two steps, and the point hangs beside the line. */
export function stepsFor(bands: readonly Band[]) {
  const steps = [...CURVE_HZ]
  for (const at of bands.map(placeOf)) steps[Math.round(toX(at) * (steps.length - 1))] = at
  return steps
}

/** What to change in the band for its point to follow the hand to `at` and `db`. */
export const pull = (band: Band, at: number, db: number): Partial<Band> => standing(band, isCut(band.kind) ? { at } : { at, gainDb: db })
