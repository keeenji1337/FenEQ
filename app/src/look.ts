// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
import { signal } from '@preact/signals'
import { notice } from './state'

/** How the window looks. Kept by the page itself, so that it is known before anything is drawn. */
export type View = 1 | 2 | 3
export const VIEWS: readonly [View, string][] = [[1, 'Живые блоки'], [2, 'Цветные точки'], [3, 'Всё под графиком']]

export interface Look {
  view: View
}

const KEY = 'look'
export const FIRST: Look = { view: 1 }

/** Anything could be written there: by another version, which had colours to choose from, or by nobody at all. */
export function readLook(text: string | null): Look {
  let saved: { view?: unknown } | null = null
  try {
    saved = JSON.parse(text ?? 'null')
  } catch (error) {
    console.warn('the look of the window was not understood:', error)
  }
  return { view: VIEWS.find(([id]) => id === saved?.view)?.[0] ?? FIRST.view }
}

const stored = () => {
  try {
    return localStorage.getItem(KEY)
  } catch {
    return null
  }
}

export const look = signal<Look>(readLook(stored()))

function set(next: Look) {
  look.value = next
  try {
    localStorage.setItem(KEY, JSON.stringify(next))
  } catch (error) {
    console.warn('the look of the window was not saved:', error)
    notice.value = 'Вид окна не сохранился: после перезапуска программы он будет прежним'
  }
}
export const setView = (view: View) => set({ view })
