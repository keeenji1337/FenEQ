// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
import type { ComponentChildren } from 'preact'

interface ToggleProps {
  on: boolean
  name: string
  act: () => void
  tip?: string | undefined
  disabled?: boolean
  /** With words about it, it is a whole line. */
  children?: ComponentChildren
}

export const Toggle = ({ on, name, act, tip, disabled = false, children }: ToggleProps) => (
  <button type="button" role="switch" class={`switch ${children ? 'quiet' : ''}`} aria-checked={on} aria-label={name} data-tip={tip} disabled={disabled} onClick={act}>
    {children && <span class="words">{children}</span>}
    <span class="track">
      <span class="knob" />
    </span>
  </button>
)
