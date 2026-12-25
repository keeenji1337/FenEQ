// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest'
import expected from '../../crates/dsp/tests/data/response.json'
import { AS_MADE, BUILT_IN, addPresets, arranged, fromFile, modern } from '../src/presets'
import { heightOf, placeOf } from '../src/line'
import { CURVE_HZ, curvePath, decimal, fromOctaves, hzText, octaves, toDb, toHz, toX, toY } from '../src/scale'
import { type Sound, depthBands, flat, response } from '../src/sound'

describe('curve', () => {
  it('is the one the sound core really applies', () => {
    for (const { sound, db } of expected.cases as { sound: Sound; db: number[] }[]) {
      const bands = [...sound.bands, ...depthBands(sound.depth)].map((b) => response(b, expected.freqs, expected.sampleRate))
      expected.freqs.forEach((f, i) => {
        const drawn = bands.reduce((sum, r) => sum + r[i]!, 0)
        expect(Math.abs(drawn - db[i]!), `${JSON.stringify(sound.bands[0])} at ${f} Hz`).toBeLessThan(0.002)
      })
    }
  })

  it('never puts broken numbers into the picture', () => {
    const extreme = { kind: 'lowCut', freq: 20_000, gainDb: 0, q: 11 } as const
    expect(curvePath(response(extreme, CURVE_HZ, 48_000))).not.toMatch(/NaN|Infinity/)
  })
})

describe('scale', () => {
  it('goes there and back', () => {
    for (const hz of [15, 440, 24_000]) expect(toHz(toX(hz))).toBeCloseTo(hz, 6)
    expect(toDb(toY(-12))).toBeCloseTo(-12)
    for (const q of [0.2, 0.71, 11]) expect(fromOctaves(octaves(q))).toBeCloseTo(q)
  })

  it('writes numbers the Russian way', () => {
    expect([decimal(3.04, 1), decimal(-12, 0), decimal(0, 1), decimal(-0.04, 1)]).toEqual(['+3,0', '−12', '0,0', '0,0'])
    expect([hzText(91.4), hzText(1273), hzText(15_958)]).toEqual(['91 Гц', '1,3 кГц', '16 кГц'])
  })
})

describe('presets from a file', () => {
  const eleven = Array.from({ length: 11 }, (_, i) => i)
  const file = {
    Eleven: { frequencies: eleven.map((i) => 50 * (i + 1)), gains: eleven.map((i) => i - 5), qs: eleven.map(() => 0.7071) },
    Loud: { gain: 10, eqFilters: [{ type: 'lowshelf', frequency: 91, gain: 45, q: 1 }, { type: 'peaking', frequency: 5, gain: 1 }] },
    Broken: { gains: [1, 2] },
    Strange: { filters: [{ type: 'notch', frequency: 100, gain: 1, q: 1 }] },
    Text: 'hello',
  }

  it('sound as they did where they were saved', () => {
    const { presets, skipped } = fromFile(JSON.stringify(file))
    expect(skipped).toEqual(['Broken', 'Strange', 'Text'])
    const [long, loud] = presets
    // The eleventh point does not fit into the ten slots of the file and was not heard.
    expect(long!.sound.bands).toHaveLength(10)
    expect(long!.sound.bands.map((b) => b.kind)).toEqual(['lowShelf', ...Array(9).fill('bell')])
    expect(long!.sound.volumeDb).toBe(0)
    expect(loud!.sound).toMatchObject({ volumeDb: 20, limit: 1, bands: [{ gainDb: 30, freq: 91 }, { freq: 20, q: 1 }] })
  })

  it('refuse a file of another kind', () => {
    expect(() => fromFile('not json')).toThrow()
    expect(() => fromFile('[1]')).toThrow()
    expect(fromFile('{}')).toEqual({ presets: [], skipped: [] })
  })

  it('never replace a preset with the same name', () => {
    const mine = [{ name: 'A', sound: flat() }]
    const added = [{ name: 'A', sound: { ...flat(), volumeDb: 5 } }, { name: 'Глубокий бас', sound: flat() }]
    expect(addPresets(addPresets(mine, added), added).map((p) => p.name)).toEqual(['A', 'A 2', 'Глубокий бас 2', 'A 3', 'Глубокий бас 3'])
    // The name of a deleted one is free.
    expect(addPresets(mine, added, ['Глубокий бас']).map((p) => p.name)).toEqual(['A', 'A 2', 'Глубокий бас'])
  })
})

describe('the order of presets', () => {
  const mine = ['A', 'B'].map((name) => ({ name, sound: flat() }))
  const ready = BUILT_IN.map((p) => p.name)
  const names = (order: string[], removed: string[] = [], own = mine) => arranged(own, { order, removed }).map((p) => p.name)

  it('begins with the user\'s own ones', () => {
    expect(arranged(mine, AS_MADE).map((p) => p.name)).toEqual(['A', 'B', ...ready])
    expect(arranged([], AS_MADE)).toEqual(BUILT_IN)
  })
  it('is the one the user has made', () => {
    const order = [ready[2]!, 'B', ready[0]!, 'A', ready[1]!, ...ready.slice(3)]
    expect(names(order)).toEqual(order)
  })
  it('has a place for what came later, and none for what is gone', () => {
    const [first, ...rest] = ready
    // B was saved after the user had arranged the rest. The last built-in one came with a new version.
    expect(names([first!, 'A', 'gone', 'A', ...rest.slice(0, -1)])).toEqual([first, 'A', 'B', ...rest])
    expect(names([], [first!, 'gone'])).toEqual(['A', 'B', ...rest])
  })
  it('shows the user\'s own one instead of a built-in one of the same name', () => {
    const own = [{ name: ready[0]!, sound: { ...flat(), volumeDb: 7 } }]
    const all = arranged(own, AS_MADE)
    expect(all.map((p) => p.name)).toEqual(ready)
    expect(all[0]!.sound.volumeDb).toBe(7)
    expect(arranged(own, { order: [], removed: [ready[0]!] }).map((p) => p.name)).toEqual(ready)
  })
})

describe('presets that come with the program', () => {
  it('keep their names when old settings are read', () => {
    for (const { name } of BUILT_IN) expect(modern({ a: { preset: name } }, []).sources.a!.preset).toBe(name)
    // The user's own one may be called as ours was once.
    expect(modern({ a: { preset: 'Ровно' } }, [{ name: 'Ровно', sound: flat() }]).sources.a!.preset).toBe('Ровно')
    expect(new Set(BUILT_IN.map((p) => p.name)).size).toBe(BUILT_IN.length)
  })

  it('are the four the user has made, without their extra loudness, and the one without changes', () => {
    expect(BUILT_IN.map((p) => [p.name, p.sound.volumeDb, p.sound.limit])).toEqual([['Жёсткий бас', 0, 1], ['Глубокий бас', 0, 0.15], ['Плотный бас', 0, 0.15], ['Лёгкий бас', 0, 0.15], ['Обычный', 0, 0]])
    const points = BUILT_IN.map((p) => p.sound.bands.map((b) => [b.kind, b.freq, b.gainDb, b.q]))
    const rest = [['bell', 64, 5.1, 0.71], ['bell', 114, -4.5, 0.71], ['bell', 179, 6.5, 0.71], ['bell', 584, -4.9, 0.71], ['bell', 1273, 6.9, 0.71], ['bell', 1676, -3.9, 0.71], ['bell', 3782, -3.3, 0.71]]
    expect(points).toEqual([
      [['lowShelf', 82.73, 25.35, 0.71], ['bell', 20, -1.3, 0.71], ...rest, ['highShelf', 10_927, 18.4, 0.71]],
      [['lowShelf', 49.65, 30, 0.71], ['bell', 35.88, 2.88, 0.71], ...rest, ['highShelf', 10_927, 18.4, 0.71]],
      [['lowShelf', 50.54, 19.86, 0.71], ['bell', 35.88, 2.88, 0.71], ...rest, ['highShelf', 6612, 8, 0.71]],
      [['lowShelf', 45.62, 19.86, 0.71], ['bell', 35.88, 2.88, 0.71], ...rest, ['highShelf', 6632, 7.48, 0.71]],
      [],
    ])
    for (const { sound } of BUILT_IN) expect(sound.depth).toEqual(flat().depth)
  })

  it('fit into the graph, with every point in a place of its own', () => {
    for (const { name, sound } of BUILT_IN) {
      const places = sound.bands.map((band) => [toX(placeOf(band)), toY(heightOf(band))] as const)
      for (const [i, [x, y]] of places.entries()) {
        // The strongest there is, 30 dB, stands 24 px from the edge.
        expect(y, `${name}, point ${i}`).toBeGreaterThan(0.045)
        expect(y, `${name}, point ${i}`).toBeLessThan(0.955)
        // A graph is about 980 by 530 px, and a point is 16 px wide.
        for (const [x2, y2] of places.slice(i + 1)) expect(Math.hypot((x - x2) * 980, (y - y2) * 530), `${name}, points over one another`).toBeGreaterThan(18)
      }
    }
  })

  it('reach those who have arranged others before', () => {
    const { order, removed } = { order: ['Больше баса', 'Обычный', 'Как раньше'], removed: ['Для ночи', 'Чёткие голоса'] }
    expect(arranged([], { order, removed }).map((p) => p.name)).toEqual(['Обычный', 'Жёсткий бас', 'Глубокий бас', 'Плотный бас', 'Лёгкий бас'])
  })
})
