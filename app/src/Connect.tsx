// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
import { useState } from 'preact/hooks'
import type { AppId } from './backend'
import { connectBrowser, showExtension, titleOf } from './state'

/** Where each browser keeps its list of extensions. The rest understand Chrome's address. */
const PAGES: Record<AppId, string> = { 'msedge.exe': 'edge://extensions', 'browser.exe': 'browser://extensions' }

/** Windows shows a browser as one application. Telling its tabs apart takes an extension of ours. */
export function Connect({ browser }: { browser: AppId }) {
  const [allowed, setAllowed] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const name = titleOf(browser)
  const page = PAGES[browser] ?? 'chrome://extensions'

  const allow = async () => {
    try {
      await connectBrowser()
      setAllowed(true)
      setError(null)
    } catch (reason) {
      console.error(reason)
      setError(String(reason))
    }
  }
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(page)
      setCopied(true)
    } catch (reason) {
      console.error(reason)
      setError(`Не удалось скопировать, набери адрес вручную: ${page}`)
    }
  }

  return (
    <div class="connect">
      <h1>Отдельный звук для вкладок и сайтов</h1>
      <p>
        Windows видит {name} как одно приложение. Чтобы менять звук только на YouTube или только в одной вкладке, нужно один раз добавить в браузер расширение FenEQ.
        Весь звук остаётся на этом компьютере.
      </p>
      <ol>
        <li>
          <div>
            <b>Разреши браузеру связь с программой</b>
            <span>Одна запись в реестре твоей учётной записи Windows. При удалении FenEQ она исчезнет.</span>
          </div>
          <button type="button" class={allowed ? 'line' : 'primary'} disabled={allowed} onClick={() => void allow()}>
            {allowed ? 'Разрешено' : 'Разрешить'}
          </button>
        </li>
        <li>
          <div>
            <b>Открой страницу расширений</b>
            <span>
              Вставь адрес <code>{page}</code> в {name} и включи там «Режим разработчика».
            </span>
          </div>
          <button type="button" class="line" onClick={() => void copy()}>
            {copied ? 'Скопировано' : 'Скопировать адрес'}
          </button>
        </li>
        <li>
          <div>
            <b>Перетащи туда папку extension</b>
            <span>Она откроется в Проводнике уже выделенной. Не удаляй её: браузер берёт расширение оттуда.</span>
          </div>
          <button type="button" class="line" onClick={() => void showExtension()}>
            Показать папку
          </button>
        </li>
      </ol>
      <p role="status">{error ?? 'Когда всё получится, вкладки сами появятся слева.'}</p>
    </div>
  )
}
