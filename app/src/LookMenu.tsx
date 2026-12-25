// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
import { VIEWS, type View, look, setView } from './look'
import { usePopup } from './popup'

/** What stands where, in a few strokes. */
const PLANS: Record<View, string> = {
  1: 'M14 4H50V22H14ZM14 26H24V34H14ZM27 26H37V34H27ZM40 26H50V34H40ZM2 4H10V9H2ZM2 12H10V17H2Z',
  2: 'M14 4H50V27H14ZM14 30H24V34H14ZM27 30H37V34H27ZM40 30H50V34H40ZM2 4H10V9H2ZM2 12H10V17H2Z',
  3: 'M14 4H50V21H14ZM14 28H21V34H14ZM22 24H29V34H22ZM30 30H41V34H30ZM42 26H50V34H42ZM2 4H10V9H2ZM2 12H10V17H2Z',
}

export function LookMenu() {
  const { open, root, toggle, close } = usePopup()
  return (
    <div class="popup" ref={root}>
      <button type="button" class="line look" aria-label="Вид окна" data-tip={open ? undefined : 'Вид окна'} aria-expanded={open} onClick={toggle}>
        <svg aria-hidden="true" width="22" height="18" viewBox="0 0 22 18">
          <path d="M3 1.5H19A2 2 0 0 1 21 3.5V14.5A2 2 0 0 1 19 16.5H3A2 2 0 0 1 1 14.5V3.5A2 2 0 0 1 3 1.5ZM7.5 1.5V16.5M7.5 11.5H21" />
        </svg>
      </button>
      {open && (
        <div class="menu looks" data-tauri-drag-region="false">
          <div role="group" aria-label="Вид окна">
            {VIEWS.map(([view, name]) => (
              <button key={view} type="button" class="quiet" aria-pressed={look.value.view === view} onClick={() => (setView(view), close())}>
                <svg aria-hidden="true" width="52" height="38" viewBox="0 0 52 38">
                  <path d={PLANS[view]} />
                </svg>
                {name}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
