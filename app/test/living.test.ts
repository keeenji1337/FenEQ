// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Frame } from '../src/living'

const COUNT = 111
const silence = Array<number>(COUNT).fill(-1200)
/** Wide enough for its middle not to be smoothed away. */
const wide = Array.from({ length: COUNT }, (_, i) => (i > 25 && i < 55 ? -300 : -700))
const loud = Array.from({ length: COUNT }, (_, i) => (i === 40 ? -100 : -700))

/** The screen of this test: it refreshes when told to. */
let screen: ((now: number) => void)[] = []
let now = 0
let inUse = true
const refresh = (ms = 1000 / 60) => {
  now += ms
  vi.advanceTimersByTime(ms)
  const due = screen
  screen = []
  for (const draw of due) draw(now)
}
/** Waiting for the screen, or resting before the next frame. */
const awake = () => screen.length > 0 || vi.getTimerCount() > 0

async function fresh(calm = false) {
  vi.useRealTimers()
  vi.resetModules()
  screen = []
  now = 1000
  vi.stubGlobal('requestAnimationFrame', (draw: (now: number) => void) => screen.push(draw))
  vi.stubGlobal('cancelAnimationFrame', () => (screen = []))
  vi.stubGlobal('document', { hasFocus: () => inUse })
  vi.stubGlobal('matchMedia', () => ({ matches: calm }))
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  const [living, state] = await Promise.all([import('../src/living'), import('../src/state')])
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const frames: Frame[] = []
  const stop = living.onFrame((frame) => void frames.push({ ...frame, loud: new Map(frame.loud) }))
  const hear = (tenths: number[]) => state.spectrumListeners.forEach((draw) => draw(tenths))
  return { ...living, state, frames, stop, hear }
}
/** Pictures 30 times a second, the screen 60 times. */
function play(hear: (tenths: number[]) => void, tenths: number[], seconds: number) {
  for (let i = 0; i < seconds * 30; i++) {
    hear(tenths)
    refresh()
    refresh()
  }
}

beforeEach(() => {
  inUse = true
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('the picture of the sound', () => {
  it('rises without a jump and stops where the sound is', async () => {
    const { hear, frames, heightOf } = await fresh()
    play(hear, wide, 2)
    const peak = frames.map((f) => f.hills[0]![40]!)
    const steps = peak.slice(1).map((v, i) => v - peak[i]!)
    expect(peak.at(-1)).toBeCloseTo(heightOf(-300, 40), 2)
    expect(Math.max(...steps)).toBeLessThan(peak.at(-1)! * 0.2)
    // Critically damped: never higher than where it ends.
    expect(Math.max(...peak)).toBeLessThan(peak.at(-1)! * 1.01)
  })

  it('has no needles: neighbours stand close', async () => {
    const { hear, frames, heightOf } = await fresh()
    play(hear, loud, 2)
    const raw = Math.abs(heightOf(-100, 40) - heightOf(-700, 41))
    const hill = frames.at(-1)!.hills[0]!
    expect(Math.max(...hill.slice(1).map((v, i) => Math.abs(v - hill[i]!)))).toBeLessThan(raw * 0.3)
  })

  it('stays on the graph for any numbers at all', async () => {
    const { hear, frames } = await fresh()
    for (const tenths of [[], [Number.NaN], Array(COUNT).fill(9999), Array(COUNT).fill(-99_999), Array(500).fill(0)]) play(hear, tenths, 0.3)
    for (const { hills, tenths } of frames) {
      for (const hill of hills) expect(hill.every((v) => v >= 0 && v <= 0.97 + 1e-9)).toBe(true)
      expect(tenths).toHaveLength(COUNT)
    }
  })

  it('does not swing after a long pause between two frames', async () => {
    const { hear, frames, heightOf } = await fresh()
    hear(wide)
    refresh(60_000)
    expect(frames.at(-1)!.hills[0]![40]!).toBeCloseTo(heightOf(-300, 40), 2)
  })

  it('is slower for those who asked for less motion', async () => {
    const usual = await fresh()
    play(usual.hear, loud, 0.2)
    const slow = await fresh(true)
    play(slow.hear, loud, 0.2)
    expect(slow.frames.at(-1)!.hills[0]![40]!).toBeLessThan(usual.frames.at(-1)!.hills[0]![40]! * 0.3)
  })
})

describe('the clock', () => {
  it('sleeps in silence and wakes with the sound', async () => {
    const { hear } = await fresh()
    play(hear, silence, 0.2)
    expect(awake()).toBe(false)
    hear(loud)
    expect(awake()).toBe(true)
    play(hear, loud, 0.5)
    expect(awake()).toBe(true)
    play(hear, silence, 6)
    expect(awake()).toBe(false)
  })

  it('sleeps when pictures stop coming, as they do behind a closed window', async () => {
    const { hear } = await fresh()
    play(hear, loud, 0.5)
    for (let i = 0; i < 60 * 6; i++) refresh()
    expect(awake()).toBe(false)
  })

  it('goes on while somebody is still on the way', async () => {
    const { onFrame } = await fresh()
    let left = 5
    onFrame(() => left-- > 0)
    for (let i = 0; i < 20; i++) refresh()
    expect(left).toBe(-1)
  })

  it.each([[60, 59, 61], [75, 74, 76], [144, 70, 74], [240, 70, 82], [500, 68, 84]])('on a screen with %i refreshes a second draws from %i to %i times', async (hz, least, most) => {
    const { hear, frames } = await fresh()
    for (let i = 0; i < hz; i++) {
      if (i % Math.round(hz / 30) === 0) hear(loud)
      refresh(1000 / hz)
    }
    expect(frames.length).toBeGreaterThanOrEqual(least)
    expect(frames.length).toBeLessThanOrEqual(most)
  })

  it('draws half as often while another window is in use, and just as far', async () => {
    const { hear, frames, heightOf } = await fresh()
    inUse = false
    play(hear, wide, 2)
    expect(frames.length).toBeGreaterThan(55)
    expect(frames.length).toBeLessThan(65)
    expect(frames.at(-1)!.hills[0]![40]!).toBeCloseTo(heightOf(-300, 40), 2)
    inUse = true
    play(hear, wide, 1)
    expect(frames.length).toBeGreaterThan(110)
  })

  it('draws once more when the settings change', async () => {
    const { frames, state } = await fresh()
    for (let i = 0; i < 5; i++) refresh()
    const before = frames.length
    expect(awake()).toBe(false)
    state.overDb.value = 5
    expect(awake()).toBe(true)
    refresh()
    expect(frames.length).toBe(before + 1)
  })

  it('stops with the last listener', async () => {
    const { hear, stop, state } = await fresh()
    hear(loud)
    stop()
    expect([awake(), state.spectrumListeners.size]).toEqual([false, 0])
    state.overDb.value = 7
    expect(awake()).toBe(false)
  })

  it('stops in the middle of a rest as well, and starts with nothing of the old picture', async () => {
    const { hear, stop, onFrame, frames } = await fresh()
    play(hear, loud, 1)
    expect([screen.length, vi.getTimerCount()]).toEqual([0, 1])
    stop()
    expect(awake()).toBe(false)
    const before = frames.length
    for (let i = 0; i < 5; i++) refresh()
    expect(frames.length).toBe(before)
    const seen: Frame[] = []
    onFrame((frame) => void seen.push(frame))
    refresh()
    expect([seen.length, Math.max(...seen[0]!.hills[0]!), seen[0]!.loud.size]).toEqual([1, 0, 0])
  })

  it('does not leave the hills of one application under the name of another', async () => {
    for (const calm of [true, false]) {
      const { hear, frames, state } = await fresh(calm)
      state.chosen.value = 'a.exe'
      play(hear, loud, 3)
      expect(Math.max(...frames.at(-1)!.hills[3]!)).toBeGreaterThan(0.1)
      state.chosen.value = 'b.exe'
      play(hear, silence, 2)
      expect(Math.max(...frames.at(-1)!.hills[0]!), `calm: ${calm}`).toBeLessThan(0.02)
    }
  })

  it('follows loudness and lets go of the closed ones', async () => {
    const { hear, frames, state } = await fresh()
    state.loudness.set('a.exe', 0.8)
    play(hear, silence, 1)
    expect(frames.at(-1)!.loud.get('a.exe')).toBeCloseTo(0.8, 1)
    state.loudness.clear()
    play(hear, silence, 4)
    expect(frames.at(-1)!.loud.size).toBe(0)
    expect(awake()).toBe(false)
  })
})
