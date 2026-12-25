// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
import { icons, letterColor } from './icons'
import type { Row } from './state'

/** Whose picture it is. */
type Owner = Pick<Row, 'id' | 'site'>

const keyOf = (row: Owner) => row.site ?? row.id

/** The program's own icon, or that of the site on a tile: sites draw theirs small. */
export function Icon({ row, name, size }: { row: Owner; name: string; size: number }) {
  const icon = icons.value[keyOf(row)]
  const side = { width: `${size}px`, height: `${size}px` }
  if (!icon)
    return (
      <span aria-hidden="true" class="icon letter" style={{ ...side, background: letterColor(name), fontSize: `${size * 0.46}px` }}>
        {[...name][0]?.toUpperCase()}
      </span>
    )
  return (
    <span aria-hidden="true" class={`icon ${row.site ? 'tile' : ''}`} style={side}>
      <img src={icon.url} alt="" draggable={false} />
    </span>
  )
}

export const tintOf = (row: Owner, name: string) => icons.value[keyOf(row)]?.tint ?? letterColor(name)
