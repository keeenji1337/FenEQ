// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
import { useRef, useState } from 'preact/hooks'
import { Icon } from './Icon'
import { type KnownApp, backend } from './backend'
import { wantIcon } from './icons'
import { usePopup } from './popup'
import { shortApp, shortBrowser } from './sites'
import { add, notice, rows } from './state'

const Plus = () => (
  <svg aria-hidden="true" width="18" height="18" viewBox="0 0 18 18" stroke="currentColor" stroke-width="2" stroke-linecap="round">
    <path d="M9 2v14M2 9h14" />
  </svg>
)

/** An application comes to the list by itself once it sounds. Here is how to get it there earlier, or back. */
export function AddApp() {
  const [found, setFound] = useState<KnownApp[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  /** The window of Windows is open. A second one next to it would ask the same. */
  const [picking, setPicking] = useState(false)
  /** The menu may be closed and opened again before the first answer comes. */
  const asked = useRef(0)
  const { open, root, toggle, close } = usePopup()

  const show = async () => {
    toggle()
    if (open) return
    const number = ++asked.current
    setFound(null)
    setError(null)
    try {
      const programs = await backend.programs()
      if (number !== asked.current) return
      for (const { id } of programs) void wantIcon(id, 1)
      setFound(programs)
    } catch (reason) {
      console.error(reason)
      if (number === asked.current) setError(`Не удалось узнать, что открыто: ${String(reason)}`)
    }
  }
  const take = (app: KnownApp) => {
    close()
    add(app)
  }
  const pick = async () => {
    close()
    setPicking(true)
    try {
      const app = await backend.pickProgram()
      if (app) add(app)
    } catch (reason) {
      console.error(reason)
      notice.value = `Программа не добавлена: ${String(reason)}`
    } finally {
      setPicking(false)
    }
  }

  return (
    <div class="popup" ref={root}>
      <button type="button" class="quiet" aria-label="Добавить приложение" data-name={open ? undefined : 'Добавить приложение'} aria-expanded={open} onClick={() => void show()}>
        <span class="icon">
          <Plus />
        </span>
      </button>
      {open && (
        <div role="group" aria-label="Какое приложение добавить" class="menu apps" data-tauri-drag-region="false">
          <p>{error ?? (found === null ? 'Смотрю, что открыто' : found.length ? 'Сейчас открыто' : 'Открытых программ не видно')}</p>
          <div class="found">
            {found?.map((app) => (
              <button key={app.id} type="button" class="quiet" data-full={app.title} onClick={() => take(app)}>
                <Icon row={{ id: app.id, site: null }} name={app.title} size={28} />
                <span class="clip">{shortApp(shortBrowser(app.title))}</span>
                {rows.value.some((r) => r.id === app.id) && <span class="there">в списке</span>}
              </button>
            ))}
          </div>
          <button type="button" class="quiet file" disabled={picking} onClick={() => void pick()}>
            <svg aria-hidden="true" width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round">
              <path d="M2.5 15.5v-11h5l2 2.5h8v8.5z" />
            </svg>
            Выбрать файл программы
          </button>
        </div>
      )}
    </div>
  )
}
