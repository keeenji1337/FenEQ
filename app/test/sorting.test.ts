// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest'
import { landing, moved } from '../src/sorting'

describe('dragging along a row', () => {
  // Three narrow ones around a wide one, 4 px apart.
  const places = [{ left: 0, width: 50 }, { left: 54, width: 200 }, { left: 258, width: 50 }, { left: 312, width: 50 }]

  it('leaves everything in its place until a neighbour is half covered', () => {
    for (const from of [0, 1, 2, 3]) expect(landing(places, from, 0)).toBe(from)
    expect(landing(places, 0, 103)).toBe(0)
    expect(landing(places, 0, 105)).toBe(1)
    expect(landing(places, 3, -28)).toBe(3)
    expect(landing(places, 3, -30)).toBe(2)
  })
  it('goes to both ends, past any number of others', () => {
    expect(landing(places, 0, 312)).toBe(3)
    expect(landing(places, 3, -312)).toBe(0)
    expect(landing(places, 1, 108)).toBe(3)
    expect(landing(places, 1, -54)).toBe(0)
  })
  it('puts it where it was dropped', () => {
    expect(moved(['a', 'b', 'c', 'd'], 0, 2)).toEqual(['b', 'c', 'a', 'd'])
    expect(moved(['a', 'b', 'c', 'd'], 3, 0)).toEqual(['d', 'a', 'b', 'c'])
    expect(moved(['a'], 0, 0)).toEqual(['a'])
  })
})
