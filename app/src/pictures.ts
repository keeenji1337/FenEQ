// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
import { toHz } from './scale'
import type { Depth } from './sound'

/** Small pictures of what the depth controls do, as SVG paths in a box of 200 by 90. */
export interface Moment {
  /** Where the control stands, 0 to 1. */
  amount: number
  /** Seconds of sound so far. */
  time: number
  /** How loud its part of the sound is right now, 0 to 1. */
  beat: number
}
/** A filled body and the line over it. */
type Picture = [body: string, edge: string]

const W = 200
const H = 90
const range = <T>(n: number, f: (i: number) => T) => Array.from({ length: n }, (_, i) => f(i))
const line = (steps: number, y: (x: number) => number) =>
  range(steps + 1, (i) => {
    const x = (i / steps) * W
    return `${i ? 'L' : 'M'}${x.toFixed(1)} ${y(x).toFixed(1)}`
  }).join('')

/** Scattered, but the same way every time. */
const scatter = (n: number) => {
  const x = Math.sin(n * 127.1 + 3.7) * 43_758.5453
  return x - Math.floor(x)
}
const SPARKS = range(44, (i) => ({ side: scatter(i) * 2 - 1, far: 0.2 + Math.sqrt(scatter(i + 60)) * 0.76, i }))

export const PICTURES: Record<keyof Depth, (moment: Moment) => Picture> = {
  // A slow swell.
  weight({ amount, time, beat }) {
    const swell = line(50, (x) => 46 - (4 + 34 * amount) * (0.7 + 0.3 * beat) * Math.sin((x / W) * Math.PI * 3 - time * 2.4))
    return [`${swell}L${W} ${H}L0 ${H}Z`, swell]
  },
  // One hit of a drum: the harder, the higher and shorter.
  punch({ amount, beat }) {
    const size = (x: number) => (x < 24 ? 0 : (15 + 27 * amount) * (0.72 + 0.28 * beat) * Math.min(1, (x - 24) / 5) * Math.exp(-(x - 24) / (74 - 50 * amount)))
    const under = range(81, (i) => W - i * 2.5).map((x) => `L${x} ${(45 + size(x)).toFixed(1)}`)
    return [`${line(80, (x) => 45 - size(x))}${under.join('')}Z`, line(160, (x) => 45 - size(x) * Math.cos((x - 28) / 7))]
  },
  // A tone and the overtones added to it.
  density({ amount, time, beat }) {
    const bars = range(10, (i) => ({ x: 8 + i * 19, high: i ? (5 + 66 * amount * Math.exp(-i * 0.16)) * (0.88 + 0.12 * Math.sin(time * 3 + i * 1.7)) : 70 + 6 * beat }))
    return [bars.map(({ x, high }) => `M${x} ${H}V${(H - high).toFixed(1)}h13V${H}Z`).join(''), bars.map(({ x, high }) => `M${x} ${(H - high).toFixed(1)}h13`).join('')]
  },
  // How far apart the sounds stand in front of the listener.
  stage({ amount, time }) {
    const half = ((9 + 73 * amount) * Math.PI) / 180
    const at = (angle: number, far: number) => `${(100 + Math.sin(angle) * far * 96).toFixed(1)} ${(88 - Math.cos(angle) * far * 80).toFixed(1)}`
    return [
      `M100 88${range(25, (i) => `L${at(-half + (i / 24) * 2 * half, 1)}`).join('')}Z`,
      SPARKS.map(({ side, far, i }) => `M${at(side * half * 0.94, far * (0.9 + 0.1 * Math.sin(time * 2 + i * 2.1)))}h.01`).join(''),
    ]
  },
  // Thin and quick, up to the right.
  air({ amount, time }) {
    const tips = range(34, (i) => ({ x: 4 + i * 5.8, high: (4 + (10 + 70 * amount) * (0.25 + (0.75 * i) / 33)) * (0.62 + 0.38 * Math.abs(Math.sin(i * 12.9 + time * 5))) }))
    return [tips.map(({ x, high }) => `M${x.toFixed(1)} ${H}v-${high.toFixed(1)}h2.4V${H}Z`).join(''), tips.map(({ x, high }) => `M${(x + 1.2).toFixed(1)} ${(H - high).toFixed(1)}h.01`).join('')]
  },
}

/** What is left of a wave that is too loud, from softly pressed to cut flat, and what it would have been. */
export function crest(overDb: number, hardness: number, time: number): Picture {
  const loud = 0.75 + Math.min(overDb, 20) * 0.05
  const wave = (x: number) => loud * Math.sin((x / W) * Math.PI * 5 - time * 1.6)
  const pressed = (v: number) => (loud > 0.8 ? (v / loud) * 0.8 : v)
  const cut = (v: number) => Math.min(0.8, Math.max(-0.8, v))
  const kept = (v: number) => pressed(v) + (cut(v) - pressed(v)) * hardness
  return [`${line(120, (x) => 47 - 25 * kept(wave(x)))}L${W} 47L0 47Z`, overDb >= 0.5 ? line(120, (x) => 47 - 25 * wave(x)) : '']
}

/** Loudest part of the picture between two frequencies: 0 for silence, 1 for as loud as it gets. */
export function energy(tenths: readonly number[], from: number, to: number) {
  const last = tenths.length - 1
  let loudest = -1200
  tenths.forEach((v, i) => {
    const hz = toHz(i / last)
    if (hz >= from && hz <= to && v > loudest) loudest = v
  })
  return Math.min(1, Math.max(0, (loudest / 10 + 70) / 60))
}
