// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
import { useEffect, useState } from 'preact/hooks'
import { frame } from './backend'
import { complain } from './state'

/** The window has no title bar of its own. These stand in the line of the header, and reach the very corner. */
export function WindowButtons() {
  const [large, setLarge] = useState(false)
  useEffect(() => {
    // Windows may do it without us: by a double click, by a key, by dragging to the edge.
    const look = () => void frame.isMaximized().then(setLarge, (error) => console.error('is the window large?', error))
    look()
    window.addEventListener('resize', look)
    return () => window.removeEventListener('resize', look)
  }, [])
  const button = (name: string, path: string, act: () => Promise<void>, tip = name) => (
    <button type="button" aria-label={name} data-tip={tip} onClick={() => void act().catch(complain(`Кнопка «${name}» не сработала`))}>
      <svg aria-hidden="true" width="36" height="36" viewBox="0 0 36 36">
        <path d={path} />
      </svg>
    </button>
  )
  return (
    <div role="group" aria-label="Окно" class="window-buttons">
      {button('Свернуть', 'M12.5 18.5h11', frame.minimize)}
      {large
        ? button('Уменьшить', 'M12.5 16.5a1 1 0 0 1 1-1h7a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1h-7a1 1 0 0 1-1-1ZM15.5 12.5h7a2 2 0 0 1 2 2v7', frame.toggleMaximize)
        : button('Развернуть', 'M13 14.5A1.5 1.5 0 0 1 14.5 13h7a1.5 1.5 0 0 1 1.5 1.5v7a1.5 1.5 0 0 1-1.5 1.5h-7a1.5 1.5 0 0 1-1.5-1.5Z', frame.toggleMaximize)}
      {button('Закрыть', 'M13 13l10 10M23 13L13 23', frame.close, 'Спрятать к часам, звук останется')}
    </div>
  )
}
