// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
import { signal } from '@preact/signals'
import { Toggle } from './Toggle'
import { type About, backend } from './backend'

/** What the program says about itself. Asked again every time it is shown: Windows has a switch for the autostart too. */
export const about = signal<About | null>(null)
export const trouble = signal<string | null>(null)

export async function ask() {
  try {
    about.value = await backend.about()
    trouble.value = about.value.autostart === null ? 'Windows не ответила, включён ли запуск' : null
  } catch (error) {
    console.error(error)
    trouble.value = `Не удалось узнать, включён ли запуск: ${String(error)}`
  }
}

async function set(on: boolean) {
  try {
    await backend.setAutostart(on)
    await ask()
    // Switched on by an administrator, it does not obey anybody else, and Windows does not call that an error.
    if (about.value?.autostart === !on) trouble.value = 'Не получилось: Windows оставила как было'
  } catch (error) {
    console.error(error)
    await ask()
    trouble.value = `Не получилось: ${String(error)}`
  }
}

/** The switch that starts the program with Windows. It shows what is true, not what was asked for. */
export function Autostart() {
  const on = about.value?.autostart ?? null
  return (
    <Toggle on={on === true} disabled={on === null} name="Запускать вместе с Windows" act={() => void set(on !== true)}>
      Запускать вместе с Windows
      {trouble.value !== null && <small class="over">{trouble.value}</small>}
    </Toggle>
  )
}
