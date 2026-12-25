// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest'
import { heightOf, lineAt, placeOf, pull, reshaped, standing, stepsFor } from '../src/line'
import { toY } from '../src/scale'
import { type Band, type BandKind, type Sound, flat, response } from '../src/sound'
import { deep } from './sounds'

const band = (kind: BandKind, freq: number, gainDb: number, q = 1): Band => ({ kind, freq, gainDb, q })
const sound = (...bands: Band[]): Sound => ({ ...flat(), bands })

describe('the line of the graph', () => {
  it('is flat without any settings', () => {
    for (const db of lineAt(flat(), [15, 1000, 24_000])) expect(db).toBeCloseTo(0)
  })
  it('is the sum of the points and of the bass and treble controls', () => {
    const both = sound(band('bell', 1000, 6), band('bell', 1000, -2))
    expect(lineAt(both, [1000])[0]).toBeCloseTo(4)
    expect(lineAt({ ...flat(), depth: { ...flat().depth, weight: 1 } }, [15])[0]).toBeGreaterThan(8)
  })
})

describe('a point of the graph', () => {
  const strong = deep.sound
  const pulled = (b: Band, at: number, db: number): Band => ({ ...b, ...pull(b, at, db) })

  // −1.3 dB used to stand above the mark of +24, and +30 was a third of the graph above its top.
  it('stands as high as its own number says, whatever the others add', () => {
    const low = band('bell', 20, -1.3, 0.71)
    const loud = sound(band('lowShelf', 82.7, 25.35, 0.71), low, band('bell', 64, 5.1, 0.71))
    expect(lineAt(loud, [20])[0]).toBeGreaterThan(24)
    expect(heightOf(low)).toBe(-1.3)
    expect(heightOf(pulled(low, 20, 30))).toBe(30)
  })
  it('is always under the hand', () => {
    for (const [i, b] of strong.bands.entries())
      for (const [at, db] of [[40, 30], [40, 3], [900, -8], [12_000, 11], [12_000, -30]] as const) {
        const next = pulled(b, at, db)
        expect(heightOf(next), `${b.kind} ${i} at ${at}`).toBe(db)
        expect(placeOf(next) / at, `${b.kind} ${i} at ${at}`).toBeCloseTo(1, 3)
      }
  })
  it('can be seen at both ends of what it can do, and stays there when the hand goes further', () => {
    for (const kind of ['bell', 'lowShelf', 'highShelf'] as const)
      for (const end of [-30, 30]) {
        const there = pulled(band(kind, 1000, 5), 1000, end * 1.1)
        expect(heightOf(there)).toBe(end)
        expect(toY(heightOf(there))).toBeGreaterThan(0.03)
        expect(toY(heightOf(there))).toBeLessThan(0.97)
        // Sideways out there it keeps its strength.
        expect(heightOf(pulled(there, 1500, end * 3))).toBe(end)
      }
  })
  it('is one of the steps the line is drawn by, even the narrowest', () => {
    const many = Array.from({ length: 32 }, (_, i) => band('bell', 20 * 1000 ** (i / 31), 12, 11))
    const steps = stepsFor(many)
    for (const { freq } of many) expect(steps).toContain(freq)
    expect(steps).toHaveLength(stepsFor([]).length)
    expect(steps.every((hz, i) => !i || hz > steps[i - 1]!), 'always from left to right').toBe(true)
  })
  it('of a cut stands on its own slope, and only goes sideways', () => {
    for (const kind of ['lowCut', 'highCut'] as const) {
      const cut = band(kind, 100, 0, 0.71)
      expect(pull(cut, 200, 12)).toEqual({ kind, freq: 200, gainDb: 0 })
      // What it was before it became a cut is kept for the way back, and says nothing about the cut.
      expect(heightOf({ ...cut, gainDb: 14 })).toBeCloseTo(-3, 1)
    }
  })
})

describe('a point that moves everything on one side', () => {
  const shelves = ['lowShelf', 'highShelf'] as const
  const top = (b: Band) => response(b, [placeOf(b)], 48_000)[0]!

  it('stands where the line levels off', () => {
    for (const kind of shelves)
      for (const freq of [60, 400, 3000, 8500])
        for (const gainDb of [-30, -7, 0.4, 12, 30]) expect(top(band(kind, freq, gainDb)) / gainDb, `${kind} ${freq} ${gainDb}`).toBeCloseTo(0.9, 2)
  })
  it('stays on the graph, whatever was loaded', () => {
    for (const kind of shelves)
      for (const freq of [20, 45, 20_000])
        for (const gainDb of [-30, 0, 30]) {
          const place = placeOf(band(kind, freq, gainDb))
          expect(place >= 20 && place <= 20_000, `${kind} ${freq} ${gainDb}: ${place}`).toBe(true)
        }
  })
  // It used to stand halfway up, and could never get above 15 dB.
  it('goes to both ends of the graph', () => {
    for (const kind of shelves)
      for (const at of [20, 40, 300, 16_000, 20_000])
        for (const gainDb of [-12, 3, 18]) {
          const place = placeOf({ ...band(kind, 1000, 5), ...standing(band(kind, 1000, 5), { at, gainDb }) })
          expect(place / at, `${kind} ${at} ${gainDb}: ${place}`).toBeCloseTo(1, 1)
        }
  })
  it('does not jump when a sound has it off the graph and only its strength is changed', () => {
    for (const b of [band('lowShelf', 20, 10), band('lowShelf', 30, 12), band('highShelf', 20_000, 10)]) {
      const edge = placeOf(b)
      expect(edge === 20 || edge === 20_000).toBe(true)
      expect(Math.abs(standing(b, { gainDb: b.gainDb + 0.5 }).freq / b.freq - 1)).toBeLessThan(0.02)
      // Pushed further out, or up by a hand that shakes a little, it is still the same shelf.
      for (const at of [edge, edge * 1.003, edge / 1.003, edge === 20 ? 5 : 90_000]) expect(Math.abs(standing(b, { at }).freq / b.freq - 1), `${b.freq} at ${at}`).toBeLessThan(1e-6)
      const inside = { ...b, ...standing(b, { at: edge === 20 ? 60 : 9000 }) }
      expect(placeOf(inside)).toBeCloseTo(edge === 20 ? 60 : 9000, 1)
    }
  })
  it('goes wherever it is taken, the last one of a loud sound as well', () => {
    const { bands } = deep.sound
    const last = bands.length - 1
    for (const [at, db] of [[19_600, 26], [19_600, -24], [6000, 22], [300, -20], [20_000, 0]] as const) {
      const next: Band = { ...bands[last]!, ...pull(bands[last]!, at, db) }
      expect(placeOf(next) / at, `${at}`).toBeCloseTo(1, 3)
      expect(heightOf(next), `${at}, ${db}`).toBe(db)
    }
  })
  it('does not move sideways when only its strength changes', () => {
    for (const kind of shelves) {
      const b = band(kind, 900, 4)
      expect(placeOf({ ...b, ...standing(b, { gainDb: 25 }) })).toBeCloseTo(placeOf(b), 3)
    }
  })
})

describe('another shape', () => {
  const kinds = ['bell', 'lowShelf', 'highShelf'] as const
  it('leaves the point where it is', () => {
    for (const from of kinds)
      for (const to of kinds) {
        const b = band(from, 700, 14, 2)
        const next = { ...b, ...reshaped(b, to) }
        expect(placeOf(next), `${from} to ${to}`).toBeCloseTo(placeOf(b), 3)
        expect(heightOf(next), `${from} to ${to}`).toBe(heightOf(b))
      }
  })
  it('can be tried and taken back', () => {
    const b = band('bell', 700, 14, 2)
    for (const to of ['lowShelf', 'highShelf'] as const) {
      const there = { ...b, ...reshaped(b, to) }
      const back = { ...there, ...reshaped(there, 'bell') }
      expect([back.kind, back.q]).toEqual(['bell', 2])
      expect(back.freq).toBeCloseTo(700, 3)
      expect(back.gainDb).toBeCloseTo(14, 3)
    }
    const cut = { ...b, ...reshaped(b, 'lowCut') }
    expect({ ...cut, ...reshaped(cut, 'bell') }).toMatchObject({ kind: 'bell', freq: 700, gainDb: 14 })
  })
  it('of a cut never makes anything louder, however narrow the bell was', () => {
    for (const kind of ['lowCut', 'highCut'] as const) {
      const b = band('bell', 700, 20, 11)
      const next = { ...b, ...reshaped(b, kind) }
      expect(Math.max(...response(next, stepsFor([next]), 48_000))).toBeLessThan(0.1)
    }
  })
})
