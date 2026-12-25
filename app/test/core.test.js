// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
// The sound core as the browser gets it (npm run extension), against the filters of Chrome itself.
import { readFileSync } from 'node:fs'
import { beforeAll, expect, it } from 'vitest'
import { BUILT_IN } from '../src/presets'

const read = (path) => readFileSync(new URL(path, import.meta.url))
const samples = (path) => new Float32Array(new Uint8Array(read(`../../crates/dsp/tests/data/${path}`)).buffer)
const band = (kind, freq, gainDb) => ({ kind, freq, gainDb, q: Math.SQRT1_2 })
const strong = {
  bands: [
    band('lowShelf', 91, 29.7), band('bell', 20, -1.3), band('bell', 64, 5.1), band('bell', 114, -4.5), band('bell', 179, 6.5),
    band('bell', 584, -4.9), band('bell', 1273, 6.9), band('bell', 1676, -3.9), band('bell', 3782, -3.3), band('highShelf', 15958, 18.4),
  ],
  volumeDb: -20,
  depth: { weight: 0, punch: 0, density: 0, stage: 0, air: 0 },
  limit: 'clean',
}

let core
beforeAll(async () => {
  core = (await WebAssembly.instantiate(new Uint8Array(read('../../extension/core.wasm')))).instance.exports
})

function apply(json) {
  const bytes = new TextEncoder().encode(json)
  new Uint8Array(core.memory.buffer, core.text(), bytes.length).set(bytes)
  return core.apply(bytes.length)
}

/** In blocks of 128, as an audio worklet does it. */
function play(input) {
  const out = new Float32Array(input.length)
  for (let at = 0; at + 128 <= input.length; at += 128) {
    const frames = () => new Float32Array(core.memory.buffer, core.frames(), 256)
    input.subarray(at, at + 128).forEach((v, i) => frames().fill(v, 2 * i, 2 * i + 2))
    core.process(128)
    for (let i = 0; i < 128; i++) out[at + i] = frames()[2 * i]
  }
  return out
}

it('sounds in the browser as it does in the program', () => {
  core.start(44100)
  expect(apply(JSON.stringify(strong))).toBe(1)
  // The first sound fades in from the original, so it is given a second of silence for that.
  play(new Float32Array(44_032))
  const input = samples('reference-input.f32')
  const out = play(input)
  const expected = samples('reference-output.f32').map((v) => v * 0.1)
  const difference = (late) => {
    let [error, power] = [0, 0]
    for (let i = 0; i < expected.length - 800; i++) {
      error += (out[i + late] - expected[i]) ** 2
      power += expected[i] ** 2
    }
    return 10 * Math.log10(error / power)
  }
  // The core is about 13 ms late.
  const best = Math.min(...Array.from({ length: 700 }, (_, late) => difference(late)))
  // The same limit as in the program's own test: this much noise is Chrome's.
  expect(best).toBeLessThan(-80)
})

it('is as new as the program', () => {
  core.start(44100)
  expect(apply(JSON.stringify({ ...strong, volumeDb: 20, limit: 0.4 }))).toBe(1)
  // Let it glide to the settings, then hear the sound from its beginning in silence, as the program did.
  play(new Float32Array(44_032))
  const at = (freq, i) => Math.sin((2 * Math.PI * freq * i) / 44_100)
  const out = play(Float32Array.from({ length: 128 * 100 }, (_, i) => 0.05 * at(60, i) + 0.05 * at(900, i) + 0.01 * at(9000, i)))
  const saved = samples('soft-output.f32')
  expect(Math.max(...saved.map(Math.abs))).toBeGreaterThan(0.9)
  expect(Math.max(...out.map((v, i) => Math.abs(v - saved[i])))).toBeLessThan(0.001)
})

it('takes every preset', () => {
  core.start(48000)
  for (const { name, sound } of BUILT_IN) expect(apply(JSON.stringify(sound)), name).toBe(1)
})

it('refuses settings it does not understand and keeps the old ones', () => {
  core.start(44100)
  expect(apply(JSON.stringify({ ...strong, bands: [], volumeDb: 6.0206 }))).toBe(1)
  for (const bad of ['', '{', '{"bands":3}', '{"volumeDb":"loud"}']) expect(apply(bad)).toBe(0)
  const out = play(new Float32Array(44_032).fill(0.1))
  expect(out.at(-1)).toBeCloseTo(0.2, 3)
})

it('knows points as strong as the program does', () => {
  core.start(48000)
  const [quiet, loud] = [-30, 30]
  const pair = { ...strong, bands: [{ kind: 'bell', freq: 1000, gainDb: loud, q: 1 }], volumeDb: quiet }
  expect(apply(JSON.stringify(pair))).toBe(1)
  const tone = Float32Array.from({ length: 96_000 }, (_, i) => 0.1 * Math.sin((2 * Math.PI * 1000 * i) / 48_000))
  const out = play(tone).subarray(64_000, 95_000)
  expect(Math.max(...out)).toBeCloseTo(0.1, 2)
})
