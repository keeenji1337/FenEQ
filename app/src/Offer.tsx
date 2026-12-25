// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
import { renew } from './state'
import { offered, putOff } from './update'

/** Has the new version, and it is up to the user. It may stay for days, so it stands where it covers nothing. */
export function Offer() {
  if (!offered.value) return null
  const { version, progress } = offered.value
  if (progress !== null)
    return (
      <p class="offer" role="status">
        {progress < 100 ? `Скачиваю FenEQ ${version}, ${progress} %` : `Ставлю FenEQ ${version}, окно откроется снова`}
      </p>
    )
  return (
    <div class="offer" role="status">
      Вышел FenEQ {version}
      <button type="button" class="quiet" onClick={() => void renew()}>
        Обновить
      </button>
      <button type="button" class="quiet later" onClick={putOff}>
        Позже
      </button>
    </div>
  )
}
