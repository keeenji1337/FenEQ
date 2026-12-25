// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
import { useEffect } from 'preact/hooks'
import { type Way, holding } from './history'
import { canStep, step } from './state'

const ARROW: Record<Way, string> = { back: 'M7 3.5L3 7.5L7 11.5M3.5 7.5H11.5A4 4 0 0 1 11.5 15.5H8', ahead: 'M11 3.5L15 7.5L11 11.5M14.5 7.5H6.5A4 4 0 0 0 6.5 15.5H10' }
const Arrow = ({ way }: { way: Way }) => (
  <svg aria-hidden="true" width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
    <path d={ARROW[way]} />
  </svg>
)

/** The keys everybody knows. By where they are, because in the Russian layout Z is another letter. */
function wayOf({ code, ctrlKey, shiftKey, altKey }: KeyboardEvent): Way | null {
  if (!ctrlKey || altKey) return null
  if (code === 'KeyZ') return shiftKey ? 'ahead' : 'back'
  return code === 'KeyY' && !shiftKey ? 'ahead' : null
}

/** Back to how it sounded before the last change, and to the change again. */
export function Steps() {
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const way = wayOf(e)
      // In a field the same keys belong to the text. A point in the hand would be pulled out of it.
      if (!way || holding() || (e.target as Element).closest?.('input[type=text], input:not([type])')) return
      e.preventDefault()
      step(way)
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [])
  return (
    <div role="group" aria-label="Изменения" class="steps">
      <button type="button" class="quiet" disabled={!canStep('back')} data-tip="Вернуть, как было до последнего изменения. Ctrl + Z" onClick={() => step('back')}>
        <Arrow way="back" />
        Назад
      </button>
      <button type="button" class="quiet" disabled={!canStep('ahead')} aria-label="Вперёд" data-tip="Вернуть отменённое. Ctrl + Y" onClick={() => step('ahead')}>
        <Arrow way="ahead" />
      </button>
    </div>
  )
}
