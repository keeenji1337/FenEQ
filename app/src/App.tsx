// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
import { Connect } from './Connect'
import { AddApp } from './AddApp'
import { Bars, Blocks } from './DepthControls'
import { Graph, live } from './Graph'
import { Header } from './Header'
import { Logo } from './Logo'
import { LookMenu } from './LookMenu'
import { Offer } from './Offer'
import { Settings } from './Settings'
import { Sources } from './Sources'
import { Tips } from './Tips'
import { WindowButtons } from './WindowButtons'
import { look } from './look'
import { chosen, closeNotice, connecting, current, failure, notice, ready, undo } from './state'

/** A dark frame with the icons of everything that sounds on the left and the presets at the top, and one sheet. The chosen of both are its bookmarks. */
export function App() {
  if (!ready.value) return null
  const { view } = look.value
  const plain = failure.value !== null || connecting.value !== null || chosen.value === null
  return (
    <div class={`window view-${view} ${live.value ? '' : plain || current.value?.on ? 'idle' : 'idle off'}`}>
      {/* Any empty place of the column moves the window, like its header does. */}
      <aside data-tauri-drag-region="deep">
        <div class="brand">
          <Logo />
          FenEQ
        </div>
        <Sources />
        <div class="foot">
          {failure.value === null && <AddApp />}
          <Settings />
        </div>
      </aside>
      <main>
        {/* The header has it otherwise. */}
        {plain && (
          <div class="corner" data-tauri-drag-region="deep">
            <Offer />
            <LookMenu />
          </div>
        )}
        {!plain && <Header />}
        <div class="sheet">
          {failure.value !== null ? (
            <Empty title="Обработка звука не запустилась" text={`${failure.value}. Закрой FenEQ через значок у часов и открой снова.`} />
          ) : connecting.value !== null ? (
            <Connect browser={connecting.value} />
          ) : chosen.value === null ? (
            <Empty title="Пока ничего не звучит" text="Включи музыку, видео или игру, и приложение появится слева само. Или добавь его кнопкой слева внизу." />
          ) : (
            <>
              <Graph />
              {view === 1 && <Blocks />}
              {view === 2 && <Bars />}
            </>
          )}
        </div>
      </main>
      <WindowButtons />
      {/* There is not much time to take something back. A message waits until it is closed. */}
      {notice.value !== null && undo.value === null && (
        <div class="notice" role="status">
          <span>{notice.value}</span>
          <button type="button" class="quiet" onClick={closeNotice}>
            Понятно
          </button>
        </div>
      )}
      {undo.value !== null && (
        <div class="notice" role="status">
          <span>{undo.value.text}</span>
          <button type="button" class="quiet" onClick={undo.value.back}>
            Вернуть
          </button>
        </div>
      )}
      <Tips />
    </div>
  )
}

const Empty = ({ title, text }: { title: string; text: string }) => (
  <div class="empty">
    <h1>{title}</h1>
    <p>{text}</p>
  </div>
)
