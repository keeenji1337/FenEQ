// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
// New versions of the program: what is known about them and what the user has said to it.
import { computed, signal } from '@preact/signals'
import { type Newer, backend } from './backend'

export const newer = signal<Newer | null>(null)
/** The version the user wants to hear about later. That is, after the next start, or when there is another one. */
const later = signal<string | null>(null)
export const LOOKING = 'Проверяю…'
/** What the last look has come to, for whoever has asked for it. */
export const answer = signal<string | null>(null)

/** Worth a message: not put off, or on its way. */
export const offered = computed(() => (newer.value && (newer.value.progress !== null || newer.value.version !== later.value) ? newer.value : null))

/** Comes with every picture, 30 times a second. */
export function learn(next: Newer | null) {
  const now = newer.value
  if (now?.version === next?.version && now?.progress === next?.progress) return
  newer.value = next
  if (next) answer.value = null
}

export const putOff = () => (later.value = newer.value?.version ?? null)

/** The one whose answer somebody is waiting for. */
let last = 0

/** An answer from last time says nothing about today, and one that is still on its way will not either. */
export function forget() {
  last++
  answer.value = null
}

export async function look() {
  const mine = ++last
  const say = (text: string | null) => mine === last && (answer.value = text)
  answer.value = LOOKING
  try {
    say((await backend.checkUpdate()) ? null : 'Установлена последняя версия')
  } catch (error) {
    console.error(error)
    say(`Не получилось проверить: ${String(error)}`)
  }
}
