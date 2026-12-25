// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
import { effect } from '@preact/signals'
import { useEffect, useRef } from 'preact/hooks'
import type { Target } from './backend'
import { toHz } from './scale'
import { clamp } from './sound'
import { chosen, current, loudness, original, overDb, spectrumListeners } from './state'

// One clock for everything that moves. Pictures of the sound come 30 times a second and jump;
// here they are goals, and what is drawn glides towards them on every refresh of the screen.

export interface Frame {
  /** Heights of the hills, 0 to 1: the nearest one first, the far ones slower and softer. */
  hills: readonly Float64Array[]
  /** The same sound in tenths of a decibel, for the little pictures. */
  tenths: readonly number[]
  /** Loudness of every application and tab, 0 to 1. */
  loud: ReadonlyMap<Target, number>
  /** Seconds since the last one. */
  dt: number
  /** The computer is asked for less motion. */
  calm: boolean
}
/** Says whether it is still on its way somewhere and needs another frame. */
type Draw = (frame: Frame) => boolean | void

const COUNT = 111
const SILENCE = -1200
/** Music loses about 4.5 dB per octave; without this only the bass would be visible. */
const TILT = 4.5
const [FLOOR, CEILING] = [-84, 6]
/** How high the sound stands at one point of the graph, 0 to 1. */
export function heightOf(tenths: number, i: number) {
  // Tilt lifts the silence at the right edge too, so silence is decided before it.
  if (!(tenths > SILENCE + 50)) return 0
  const db = tenths / 10 + TILT * Math.log2(toHz(i / (COUNT - 1)) / 1000)
  return clamp((db - FLOOR) / (CEILING - FLOOR) - 0.12, 0, 0.96)
}

const bell = (width: number) => {
  const reach = Math.ceil(width * 2.5)
  const parts = Array.from({ length: reach * 2 + 1 }, (_, i) => Math.exp(-0.5 * ((i - reach) / width) ** 2))
  const sum = parts.reduce((a, b) => a + b)
  return parts.map((v) => v / sum)
}
/** Neighbours pull each other along, so a lone needle becomes a hill. */
function blur(values: Float64Array, parts: readonly number[]) {
  const reach = (parts.length - 1) / 2
  return values.map((_, i) => parts.reduce((sum, part, k) => sum + part * values[clamp(i + k - reach, 0, values.length - 1)]!, 0))
}

/** Every hill is a row of weights on springs. `up` and `down` say how quickly they follow the sound, `soft` and `even` how wide the neighbours reach before and after. */
const HILLS = [
  { up: 19, down: 5.2, soft: bell(1.2), even: bell(1.7) },
  { up: 13, down: 3.8, soft: bell(1.6), even: bell(2.6) },
  { up: 9, down: 2.9, soft: bell(2.2), even: bell(3.6) },
  { up: 6, down: 2.2, soft: bell(3), even: bell(4.8) },
].map((spring) => ({ ...spring, at: new Float64Array(COUNT), speed: new Float64Array(COUNT), goal: new Float64Array(COUNT) }))

/** Longer steps would make the springs swing. */
const STEP = 0.02
/** Moves one hill. Says whether it has not arrived yet. */
function swing({ at, speed, goal, up, down }: (typeof HILLS)[number], dt: number, calm: boolean) {
  const steps = Math.ceil(dt / STEP)
  let moving = false
  for (let i = 0; i < COUNT; i++) {
    const w = (goal[i]! > at[i]! ? up : down) * (calm ? 0.12 : 1)
    for (let n = 0; n < steps; n++) {
      // Critically damped: gets there without swinging past.
      speed[i]! += (w * w * (goal[i]! - at[i]!) - 2 * w * speed[i]!) * (dt / steps)
      at[i] = clamp(at[i]! + speed[i]! * (dt / steps), 0, 0.97)
    }
    if (Math.abs(goal[i]! - at[i]!) > 0.0005 || Math.abs(speed[i]!) > 0.002) moving = true
  }
  return moving
}

/** Moves `was` towards `goal`; `time` is how long most of the way takes, in seconds. */
export const glide = (was: number, goal: number, dt: number, time: number) => was + (goal - was) * (1 - Math.exp(-dt / time))

const NOTHING: readonly number[] = Array<number>(COUNT).fill(SILENCE)
let latest = NOTHING
let level = NOTHING
const glow = new Map<Target, number>()
let sounding = false
let heard = Number.NEGATIVE_INFINITY

const listeners = new Set<Draw>()
let asked = 0
let resting: ReturnType<typeof setTimeout> | undefined
let last = Number.NEGATIVE_INFINITY
let less: MediaQueryList | undefined
const isCalm = () => (less ??= matchMedia('(prefers-reduced-motion: reduce)')).matches
/** Pictures stop coming when nobody can see the window. */
const FRESH = 500
/** A rest between two frames, ms. Screens refresh up to 500 times a second, and drawing that often would only take the processor away from a game. An ordinary screen, with 60 or 75, misses none. */
const REST = 11
/** The same while another window is in use, most likely that very game. */
const ASIDE = 28

function hear(tenths: readonly number[]) {
  const heights = Float64Array.from({ length: COUNT }, (_, i) => heightOf(tenths[i] ?? SILENCE, i))
  sounding = heights.some((v) => v > 0) || [...loudness.values()].some((v) => v > 0.002)
  // Silence after silence changes nothing, and the window can sleep.
  if (!sounding && !HILLS[0]!.goal.some((v) => v > 0) && !glow.size) return
  latest = Array.from(heights, (_, i) => tenths[i] ?? SILENCE)
  for (const hill of HILLS) hill.goal = blur(heights, hill.soft)
  heard = performance.now()
  wake()
}

/** Draws at least one more frame. */
export function wake() {
  if (asked || resting || !listeners.size) return
  const [passed, rest] = [performance.now() - last, document.hasFocus() ? REST : ASIDE]
  if (passed < rest) {
    resting = setTimeout(() => {
      resting = undefined
      asked = requestAnimationFrame(step)
    }, rest - passed)
    return
  }
  // It stood still until now, and has not missed anything.
  last = Math.max(last, performance.now() - 16)
  asked = requestAnimationFrame(step)
}

function step(now: number) {
  asked = 0
  const dt = clamp((now - last) / 1000, 0.001, 1)
  last = now
  const calm = isCalm()
  let moving = sounding && performance.now() - heard < FRESH
  for (const hill of HILLS) if (swing(hill, dt, calm)) moving = true
  level = level.map((v, i) => glide(v, latest[i]!, dt, 0.09))
  for (const id of new Set([...loudness.keys(), ...glow.keys()])) {
    const [goal, was] = [loudness.get(id) ?? 0, glow.get(id) ?? 0]
    const next = glide(was, goal, dt, goal > was ? 0.08 : 0.35)
    if (next > 0.002 || goal > 0.002) glow.set(id, next)
    else glow.delete(id)
    if (Math.abs(goal - next) > 0.002) moving = true
  }
  // One neighbour rises while the other still sinks, and a step appears between them. This smooths it away.
  const frame: Frame = { hills: HILLS.map(({ at, even }) => blur(at, even)), tenths: level, loud: glow, dt, calm }
  for (const draw of listeners) if (draw(frame)) moving = true
  if (moving) wake()
}

/** Forgets the sound there was. */
function clear() {
  for (const hill of HILLS) for (const row of [hill.at, hill.speed, hill.goal]) row.fill(0)
  latest = level = NOTHING
  sounding = false
}

let shown: Target | null = null
let forget = () => {}
/** Calls `draw` before every refresh of the screen while anything moves. */
export function onFrame(draw: Draw) {
  if (!listeners.size) {
    spectrumListeners.add(hear)
    // Everything drawn by hand depends on these.
    forget = effect(() => {
      // Hills of the previous application sink at once, but the calm ones would stay for many seconds.
      if (shown !== chosen.value && isCalm()) clear()
      shown = chosen.value
      current.value
      original.value
      overDb.value
      wake()
    })
  }
  listeners.add(draw)
  wake()
  return () => {
    listeners.delete(draw)
    if (listeners.size) return
    spectrumListeners.delete(hear)
    forget()
    cancelAnimationFrame(asked)
    clearTimeout(resting)
    asked = 0
    resting = undefined
    clear()
    glow.clear()
  }
}

/** The last frame may come when the element is already off the page, so `draw` has to look whether it is there. */
export function useFrame(draw: Draw) {
  const now = useRef(draw)
  now.current = draw
  useEffect(() => onFrame((frame) => now.current(frame)), [])
}
