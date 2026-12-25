// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
import { useEffect } from 'preact/hooks'
import { Autostart, about, ask } from './Autostart'
import { Logo } from './Logo'
import { backend } from './backend'
import { usePopup } from './popup'
import { complain, renew } from './state'
import { LOOKING, answer, forget, look, newer } from './update'

/** What the window can do and does not show. */
const HINTS: readonly [string, string][] = [
  ['Двойной клик по графику', 'новая точка'],
  ['Колесо мыши над точкой', 'ширина горки'],
  ['Правый клик по значку слева', 'обработка'],
  ['Правый клик по шаблону', 'имя, удаление'],
  ['Ctrl + Z', 'назад'],
]

/** About the program itself, not about a sound. */
export function Settings() {
  const { open, root, toggle, close } = usePopup()
  useEffect(() => {
    if (open) void ask()
    else forget()
  }, [open])
  const name = newer.value ? 'Настройки, вышла новая версия' : 'Настройки'
  return (
    <div class="popup" ref={root}>
      <button type="button" class="quiet" aria-label={name} data-name={open ? undefined : name} aria-expanded={open} onClick={toggle}>
        <span class="icon">
          <svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round">
            <path d="M10.2 3.5h3.6l.5 2.5 1.7 1 2.4-.9 1.8 3.1-1.9 1.7v2l1.9 1.7-1.8 3.1-2.4-.9-1.7 1-.5 2.6h-3.6l-.5-2.6-1.7-1-2.4.9-1.8-3.1 1.9-1.7v-2L3.8 9.2l1.8-3.1L8 7l1.7-1z" />
            <circle cx="12" cy="12" r="2.9" />
          </svg>
          {newer.value && <i class="dot" />}
        </span>
      </button>
      {open && (
        <div role="group" aria-label="Настройки" class="menu settings" data-tauri-drag-region="false">
          <div class="program">
            <Logo />
            <b>FenEQ</b>
            <p>Свой звук для каждой программы</p>
            {about.value && (
              <>
                <p class="version">Версия {about.value.version}</p>
                <p>Автор {about.value.author}</p>
              </>
            )}
          </div>
          <Autostart />
          <dl>
            {HINTS.map(([how, what]) => (
              <div key={how}>
                <dt>{how}</dt>
                <dd>{what}</dd>
              </div>
            ))}
          </dl>
          {newer.value ? (
            <button type="button" class="quiet fresh" disabled={newer.value.progress !== null} onClick={() => (close(), void renew())}>
              Обновить до версии {newer.value.version}
            </button>
          ) : (
            <button type="button" class="quiet" disabled={answer.value === LOOKING} onClick={() => void look()}>
              <span class="words">
                Проверить обновления
                {answer.value !== null && <small role="status">{answer.value}</small>}
              </span>
            </button>
          )}
          <button type="button" class="quiet" onClick={() => (close(), void backend.showProject().catch(complain('Не удалось открыть браузер')))}>
            Страница FenEQ на GitHub
          </button>
          <button type="button" class="quiet" onClick={() => (close(), void backend.showData().catch(complain('Не удалось открыть папку')))}>
            Папка с настройками
          </button>
          <button type="button" class="quiet" onClick={() => void backend.quit().catch(complain('Не удалось выйти'))}>
            Выйти, вернуть обычный звук
          </button>
        </div>
      )}
    </div>
  )
}
