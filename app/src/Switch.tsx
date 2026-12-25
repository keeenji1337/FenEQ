// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
import type { ComponentChildren } from 'preact'
import { Icon } from './Icon'
import { Toggle } from './Toggle'
import { type Row, toggle, working } from './state'

interface SwitchProps {
  row: Row
  name: string
}

/** The sign of the switch, the same wherever the processing is switched on. */
export const Power = () => (
  <svg aria-hidden="true" class="sign" width="14" height="14" viewBox="0 0 14 14">
    <path d="M7 1.6V7M4 3.6a4.6 4.6 0 1 0 6 0" />
  </svg>
)

const nameOf = (name: string) => `Обработка: ${name}`

/** Whether the sound of an application is changed: a whole line with words. */
export const Switch = ({ row, name, children }: SwitchProps & { children: ComponentChildren }) => (
  <Toggle on={working(row)} name={nameOf(name)} act={() => toggle(row)}>
    {children}
  </Toggle>
)

/** The same by the icon itself: it has its colours while the sound is changed, and is grey while it is not. */
export function IconSwitch({ row, name }: SwitchProps) {
  const on = working(row)
  return (
    <button type="button" role="switch" class="power" aria-checked={on} aria-label={nameOf(name)} data-tip={on ? 'Выключить обработку' : 'Включить обработку'} onClick={() => toggle(row)}>
      <Icon row={row} name={name} size={42} />
      <Power />
    </button>
  )
}
