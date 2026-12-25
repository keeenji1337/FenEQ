// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
// The graph: 15 Hz to 24 kHz on a logarithmic scale, 33 dB up and down.
// The edges are repeated in src-tauri/src/spectrum.rs.

const LOW = 15
const HIGH = 24_000
const SPAN = Math.log(HIGH / LOW)
export const DB = 33
export const SAMPLE_RATE = 48_000

/** 0 at the left edge, 1 at the right one. */
export const toX = (hz: number) => Math.log(hz / LOW) / SPAN
export const toHz = (x: number) => LOW * Math.exp(x * SPAN)
/** 0 at the top, 1 at the bottom. */
export const toY = (db: number) => (DB - db) / (2 * DB)
export const toDb = (y: number) => DB - y * 2 * DB

const POINTS = 440
/** Frequencies the curve is calculated at. The last one stays below half the sample rate. */
export const CURVE_HZ = Array.from({ length: POINTS + 1 }, (_, i) => Math.min(toHz(i / POINTS), 23_900))

const HEIGHT = 600
const WIDTH = 1000
/** Curve as an SVG path in a 1000 by 600 box. */
export const curvePath = (db: readonly number[], hz: readonly number[] = CURVE_HZ) =>
  db.map((v, i) => `${i ? 'L' : 'M'}${(toX(hz[i]!) * WIDTH).toFixed(1)} ${Math.min(HEIGHT + 20, Math.max(5, toY(v) * HEIGHT)).toFixed(1)}`).join('')

/** A colour for each frequency, from red for the lowest to violet for the highest. */
const HUES: readonly [number, readonly [number, number, number]][] = [
  [20, [240, 112, 96]], [60, [243, 146, 78]], [150, [233, 190, 80]], [500, [150, 200, 112]],
  [1500, [84, 194, 168]], [4000, [84, 168, 222]], [10_000, [146, 146, 234]], [20_000, [202, 138, 216]],
]
export function hue(hz: number) {
  const next = HUES.findIndex(([f]) => f >= hz)
  const i = next === -1 ? HUES.length - 1 : Math.max(1, next)
  const [[a, from], [b, to]] = [HUES[i - 1]!, HUES[i]!]
  const share = Math.min(1, Math.max(0, Math.log(hz / a) / Math.log(b / a)))
  return `rgb(${from.map((v, k) => Math.round(v + (to[k]! - v) * share)).join(' ')})`
}

/** 1,5 and −3: Russian decimal comma and a real minus. */
export const decimal = (v: number, digits: number) => {
  const text = Math.abs(v).toFixed(digits)
  // −0,0 would look like a mistake.
  const sign = Number(text) === 0 ? '' : v > 0 ? '+' : '−'
  return sign + text.replace('.', ',')
}
export const hzText = (hz: number) => (hz >= 1000 ? `${(hz / 1000).toFixed(hz >= 10_000 ? 0 : 1).replace('.', ',')} кГц` : `${Math.round(hz)} Гц`)

/** Width of a bell in octaves and back. */
export const octaves = (q: number) => (2 / Math.LN2) * Math.asinh(1 / (2 * q))
export const fromOctaves = (width: number) => 1 / (2 * Math.sinh((Math.LN2 / 2) * width))
