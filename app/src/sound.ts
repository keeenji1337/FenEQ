// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
// The same shapes as in the Rust core; they travel between the two as JSON.

export type BandKind = 'bell' | 'lowShelf' | 'highShelf' | 'lowCut' | 'highCut'

export interface Band {
  kind: BandKind
  freq: number
  gainDb: number
  q: number
}

export interface Depth {
  weight: number
  punch: number
  density: number
  stage: number
  air: number
}

export interface Sound {
  bands: Band[]
  volumeDb: number
  depth: Depth
  /** What is over the full scale: 0 presses it down softly, 1 cuts it flat. */
  limit: number
}

export const MAX_BANDS = 32
/** Where a point can stand. */
export const FREQ = { min: 20, max: 20_000 }
/** What the Rust core accepts. The middle of a shelf is further out than its point. */
const CORE_FREQ = { min: 10, max: 22_000 }
export const GAIN = { min: -30, max: 30 }
export const VOLUME = { min: -30, max: 20 }
/** From almost five octaves to an eighth of one. */
export const WIDTH = { min: 0.2, max: 11 }

export const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v))
export const isCut = (kind: BandKind) => kind === 'lowCut' || kind === 'highCut'
export const isShelf = (kind: BandKind) => kind === 'lowShelf' || kind === 'highShelf'
export const inRange = (kind: BandKind, freq: number) => (isShelf(kind) ? clamp(freq, CORE_FREQ.min, CORE_FREQ.max) : clamp(freq, FREQ.min, FREQ.max))

export const flat = (): Sound => ({
  bands: [],
  volumeDb: 0,
  depth: { weight: 0, punch: 0, density: 0, stage: 0, air: 0 },
  limit: 0,
})
export const sameSound = (a: Sound, b: Sound) => a === b || JSON.stringify(a) === JSON.stringify(b)

/** Biquad numerator and denominator, as in Web Audio. Shelves ignore the width. */
function biquad({ kind, freq, gainDb, q }: Band, sampleRate: number): number[] {
  const w = (2 * Math.PI * Math.min(freq, sampleRate * 0.49)) / sampleRate
  const c = Math.cos(w)
  const s = Math.sin(w)
  const a = 10 ** (gainDb / 40)
  const alpha = s / (2 * q)
  const k = 2 * Math.sqrt(a) * (s / 2) * Math.SQRT2
  const [up, down] = [a + 1, a - 1]
  switch (kind) {
    case 'bell':
      return [1 + alpha * a, -2 * c, 1 - alpha * a, 1 + alpha / a, -2 * c, 1 - alpha / a]
    case 'lowShelf':
      return [a * (up - down * c + k), 2 * a * (down - up * c), a * (up - down * c - k), up + down * c + k, -2 * (down + up * c), up + down * c - k]
    case 'highShelf':
      return [a * (up + down * c + k), -2 * a * (down + up * c), a * (up + down * c - k), up - down * c + k, 2 * (down - up * c), up - down * c - k]
    case 'lowCut':
      return [(1 + c) / 2, -(1 + c), (1 + c) / 2, 1 + alpha, -2 * c, 1 - alpha]
    case 'highCut':
      return [(1 - c) / 2, 1 - c, (1 - c) / 2, 1 + alpha, -2 * c, 1 - alpha]
  }
}

/** Gain of one band at each frequency, dB. */
export function response(band: Band, freqs: readonly number[], sampleRate: number): number[] {
  const [b0, b1, b2, a0, a1, a2] = biquad(band, sampleRate) as [number, number, number, number, number, number]
  return freqs.map((f) => {
    // Written through sin², which keeps its precision near 0 Hz.
    const p = Math.sin((Math.PI * f) / sampleRate) ** 2
    const power = (x: number, y: number, z: number) => (x + y + z) ** 2 - 4 * (x * y + 4 * x * z + y * z) * p + 16 * x * z * p * p
    return 10 * Math.log10(Math.max(power(b0, b1, b2), 1e-24) / Math.max(power(a0, a1, a2), 1e-24))
  })
}

/** The shelves behind "weight" and "air". */
export const depthBands = ({ weight, air }: Depth): Band[] => [
  { kind: 'lowShelf', freq: 45, gainDb: 9 * weight, q: 1 },
  { kind: 'highShelf', freq: 11_000, gainDb: 8 * air, q: 1 },
]
