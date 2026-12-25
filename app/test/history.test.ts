// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
import { beforeEach, describe, expect, it } from 'vitest'
import { type Moment, alone, hand, leads, remember, travel } from '../src/history'
import { flat } from '../src/sound'

const at = (volumeDb: number, preset = 'Обычный'): Moment => ({ preset, changed: volumeDb !== 0, sound: { ...flat(), volumeDb } })

let key = ''
let count = 0
beforeEach(() => {
  key = `app${count++}.exe`
  hand(false)
})
/** Changes the volume one by one, each at its own time, and gives what there is in the end. */
function change(from: number, steps: [to: number, ms: number][]) {
  let now = from
  for (const [to, ms] of steps) {
    remember(key, at(now), ms)
    now = to
  }
  return at(now)
}
const back = (now: Moment) => travel(key, now, 'back')?.sound.volumeDb
const ahead = (now: Moment) => travel(key, now, 'ahead')?.sound.volumeDb

describe('steps back', () => {
  it('has nowhere to go at first', () => {
    expect([leads(key, at(0), 'back'), leads(key, at(0), 'ahead'), travel(key, at(0), 'back')]).toEqual([false, false, null])
  })

  it('takes a whole drag back at once, however long it was', () => {
    hand(true)
    const now = change(0, [[1, 0], [2, 5000], [3, 20_000]])
    hand(false)
    expect(back(now)).toBe(0)
    expect(leads(key, at(0), 'back')).toBe(false)
  })

  it('keeps two drags apart, even one right after the other', () => {
    hand(true)
    change(0, [[1, 0], [2, 10]])
    hand(false)
    hand(true)
    const now = change(2, [[3, 20], [4, 30]])
    hand(false)
    expect(back(now)).toBe(2)
    expect(back(at(2))).toBe(0)
  })

  it('takes a turn of the wheel for one change, and a later one for another', () => {
    const now = change(0, [[1, 0], [2, 100], [3, 500], [4, 2000]])
    expect(back(now)).toBe(3)
    expect(back(at(3))).toBe(0)
  })

  it('goes ahead again, until something else is changed', () => {
    const now = change(0, [[1, 0], [2, 5000]])
    expect(back(now)).toBe(1)
    expect(back(at(1))).toBe(0)
    expect(ahead(at(0))).toBe(1)
    expect(leads(key, at(1), 'ahead')).toBe(true)
    // Right after a step, and still it does not melt into the change that was taken back.
    remember(key, at(1), 5001)
    expect(leads(key, at(9), 'ahead')).toBe(false)
    expect(back(at(9))).toBe(1)
    expect(back(at(1))).toBe(0)
  })

  it('passes over what has changed nothing', () => {
    const now = change(0, [[5, 0], [5, 5000], [5, 10_000]])
    expect(back(now)).toBe(0)
    hand(true)
    remember(key, at(0), 20_000)
    hand(false)
    expect(leads(key, at(0), 'back')).toBe(false)
  })

  it('takes what was told apart for two changes', () => {
    remember(key, at(0), 0)
    alone(() => remember(key, at(1), 10))
    remember(key, at(2), 20)
    expect([back(at(3)), back(at(2)), back(at(1))]).toEqual([2, 1, 0])
  })

  it('keeps every application to itself', () => {
    const now = change(0, [[1, 0]])
    remember('other.exe', at(7), 10)
    expect(back(now)).toBe(0)
    expect(travel('other.exe', at(8), 'back')?.sound.volumeDb).toBe(7)
  })

  it('gives the name of the preset back too', () => {
    remember(key, at(3, 'Для ночи'), 0)
    expect(travel(key, at(9, 'Больше баса'), 'back')).toEqual(at(3, 'Для ночи'))
  })

  it('does not grow without an end', () => {
    const now = change(0, Array.from({ length: 300 }, (_, i) => [i + 1, i * 1000]))
    let steps = 0
    for (let v = back(now); v !== undefined; v = back(at(v))) steps++
    expect(steps).toBe(100)
  })
})
