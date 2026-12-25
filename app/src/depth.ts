// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
import { signal } from '@preact/signals'
import type { Depth } from './sound'

export interface Control {
  key: keyof Depth
  name: string
  hint: string
  /** Part of the graph it works on, Hz. */
  from: number
  to: number
}

export const DEPTH: readonly Control[] = [
  { key: 'weight', name: 'Низкий бас', hint: 'Гул ниже 60 Гц', from: 20, to: 60 },
  { key: 'punch', name: 'Удар', hint: 'Бочка бьёт резче', from: 55, to: 150 },
  { key: 'density', name: 'Плотность', hint: 'Бас слышно даже на маленьких колонках', from: 60, to: 700 },
  { key: 'stage', name: 'Ширина', hint: 'Шире стерео, бас остаётся посередине', from: 180, to: 20_000 },
  { key: 'air', name: 'Верха', hint: 'Тарелки, шипящие', from: 9000, to: 20_000 },
]

/** Where one control ends and the next one begins when they stand right under the graph. */
export const EDGES = [15, 60, 150, 700, 7000, 24_000] as const

/** Control under the pointer; the graph highlights what it affects. */
export const hovered = signal<keyof Depth | null>(null)
