// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
import { signal } from '@preact/signals'
import type { Target } from './backend'
import { type Sound, sameSound } from './sound'

/** All that a step back brings back. */
export interface Moment {
  preset: string
  changed: boolean
  sound: Sound
}
export type Way = 'back' | 'ahead'

/** Changes that follow one another faster than this are one, unless the button was pressed between them: a turn of the wheel, an arrow held down. */
const PAUSE = 600
const LONGEST = 100

type Trail = Record<Way, readonly Moment[]>
const NOWHERE: Trail = { back: [], ahead: [] }
/** By what the settings belong to. Kept until the program is closed. */
const trails = signal<Record<Target, Trail>>({})

let press = 0
let held = false
let last = { key: '', press: -1, at: Number.NEGATIVE_INFINITY }

/** The button of the mouse went down or up. From one to the other everything is one change, however long it takes. */
export function hand(down: boolean) {
  if (!down && !held) return
  press++
  held = down
}
export const holding = () => held

/** What `change` does is a step of its own, however soon it comes after something else, and something else after it. */
export function alone(change: () => void) {
  press++
  change()
  press++
}

/** The settings are gone. New ones under the same name begin anew. */
export function forget(key: Target) {
  const { [key]: _, ...others } = trails.value
  trails.value = others
}

/** Called before every change of the sound. */
export function remember(key: Target, was: Moment, now = performance.now()) {
  const same = last.key === key && last.press === press && (held || now - last.at < PAUSE)
  last = { key, press, at: now }
  if (same) return
  const { back } = trails.value[key] ?? NOWHERE
  trails.value = { ...trails.value, [key]: { back: [...back, was].slice(-LONGEST), ahead: [] } }
}

/** A point taken and put back where it was leaves a step to nowhere. */
const target = (key: Target, now: Moment, way: Way) => (trails.value[key] ?? NOWHERE)[way].findLastIndex(({ sound }) => !sameSound(sound, now.sound))
export const leads = (key: Target, now: Moment, way: Way) => target(key, now, way) !== -1

/** One step from what there is `now`. */
export function travel(key: Target, now: Moment, way: Way): Moment | null {
  const at = target(key, now, way)
  if (at === -1) return null
  const trail = trails.value[key]!
  const other: Way = way === 'back' ? 'ahead' : 'back'
  press++
  trails.value = { ...trails.value, [key]: { ...trail, [way]: trail[way].slice(0, at), [other]: [...trail[other], now] } }
  return trail[way][at]!
}
