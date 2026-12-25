// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
import { useEffect, useRef } from 'preact/hooks'
import { Autostart, ask, trouble } from './Autostart'
import { Logo } from './Logo'
import { backend } from './backend'

const act = (what: () => Promise<void>) => () =>
  void what().catch((error) => {
    console.error('the menu by the clock:', error)
    trouble.value = `Не получилось: ${String(error)}`
  })

/** How long the menu may wait for Windows to say whether it starts the program, ms. */
const SOON = 200

/** The menu of the icon by the clock, a small window of its own. The program shows it, puts it in its place and hides it. */
export function TrayMenu() {
  const root = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const box = root.current!
    const buttons = () => [...box.querySelectorAll('button:enabled')] as HTMLElement[]
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') return void act(backend.closeTray)()
      const by = { ArrowDown: 1, ArrowUp: -1 }[e.key]
      if (!by) return
      e.preventDefault()
      const all = buttons()
      const at = all.indexOf(document.activeElement as HTMLElement)
      document.documentElement.toggleAttribute('data-tab', true)
      all[at === -1 ? (by > 0 ? 0 : all.length - 1) : (at + by + all.length) % all.length]!.focus()
    }
    const tell = () => void backend.sizeTray(box.offsetWidth, box.offsetHeight).catch((error) => console.error('the menu by the clock:', error))
    // Windows may have changed the autostart since. The menu may open without being in front, so there is no "focus" to go by.
    const asked = () => {
      // Nothing is left of the last time, when it may have been closed with a button chosen by the arrows.
      ;(document.activeElement as HTMLElement | null)?.blur()
      document.documentElement.toggleAttribute('data-tab', false)
      // Its answer may change the height, and the menu should open with the right one. But it opens in any case.
      void Promise.race([ask(), new Promise((done) => setTimeout(done, SOON))]).then(tell)
    }
    // An error about the autostart makes it taller.
    const size = new ResizeObserver(tell)
    void ask().then(() => document.fonts.ready).then(() => {
      size.observe(box)
      // Before every show the program makes sure that the page is alive.
      window.addEventListener('asked', asked)
    })
    window.addEventListener('keydown', key)
    return () => {
      size.disconnect()
      window.removeEventListener('asked', asked)
      window.removeEventListener('keydown', key)
    }
  }, [])
  return (
    <div ref={root} role="group" aria-label="FenEQ" class="tray">
      <button type="button" class="quiet" onClick={act(backend.openWindow)}>
        <Logo />
        <b>Открыть FenEQ</b>
      </button>
      <Autostart />
      <button type="button" class="quiet" onClick={act(backend.quit)}>
        <span class="words">
          Выйти
          <small>Звук программ станет обычным</small>
        </span>
      </button>
    </div>
  )
}
