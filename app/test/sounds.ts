// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
// Sounds for the tests and for the preview: what a user may have saved. None of them comes with the program.
import type { Preset } from '../src/presets'
import { type Band, type BandKind, type Sound, flat } from '../src/sound'

const band = (kind: BandKind, freq: number, gainDb = 0, q = 0.71): Band => ({ kind, freq, gainDb, q })
const sound = (bands: Band[], [weight, punch, density, stage, air] = [0, 0, 0, 0, 0] as [number, number, number, number, number]): Sound => ({ ...flat(), bands, depth: { weight, punch, density, stage, air } })

/** With ten points, some of them close to one another, and all of it loud. */
export const deep: Preset = {
  name: 'Очень сильный бас',
  sound: {
    ...sound([
      band('lowShelf', 91, 29.7), band('bell', 20, -1.3), band('bell', 64, 5.1), band('bell', 114, -4.5), band('bell', 179, 6.5),
      band('bell', 584, -4.9), band('bell', 1273, 6.9), band('bell', 1676, -3.9), band('bell', 3782, -3.3), band('highShelf', 15_958, 18.4),
    ]),
    volumeDb: 20,
    limit: 1,
  },
}
/** With every block under the graph in use. */
export const bassy: Preset = { name: 'Больше баса', sound: sound([band('lowShelf', 70, 7), band('bell', 240, -4, 1), band('highShelf', 9000, 3)], [0.55, 0.45, 0.35, 0.3, 0.2]) }
export const clear: Preset = { name: 'Чёткие голоса', sound: sound([band('lowCut', 80), band('bell', 280, -3.5, 1.1), band('bell', 2900, 5, 0.9), band('highShelf', 9500, 2.5)], [0, 0, 0.15, 0, 0.3]) }
export const night: Preset = { name: 'Для ночи', sound: sound([band('lowShelf', 110, 5), band('bell', 2500, -2), band('highShelf', 7000, 3)], [0.2, 0, 0.6, 0.15, 0.1]) }
