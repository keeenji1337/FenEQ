// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
import { beforeEach, expect, it, vi } from 'vitest'

const calls = vi.hoisted(() => ({ checkUpdate: vi.fn() }))
vi.mock('../src/backend', () => ({ backend: calls }))

let update: typeof import('../src/update')
const out = (version: string, progress: number | null = null) => ({ version, progress })

beforeEach(async () => {
  vi.resetModules()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  calls.checkUpdate.mockReset()
  update = await import('../src/update')
})

it('offers a new version until it is put off, and then the next one', () => {
  update.learn(null)
  expect(update.offered.value).toBeNull()
  update.learn(out('1.1.0'))
  expect(update.offered.value).toEqual(out('1.1.0'))
  update.putOff()
  update.learn(out('1.1.0'))
  expect(update.offered.value).toBeNull()
  // The settings still know.
  expect(update.newer.value).toEqual(out('1.1.0'))
  update.learn(out('1.2.0'))
  expect(update.offered.value).toEqual(out('1.2.0'))
})

it('shows how the download goes even if the version was put off, and is quiet again when it fails', () => {
  update.learn(out('1.1.0'))
  update.putOff()
  update.learn(out('1.1.0', 0))
  expect(update.offered.value).toEqual(out('1.1.0', 0))
  update.learn(out('1.1.0', 40))
  expect(update.offered.value).toEqual(out('1.1.0', 40))
  update.learn(out('1.1.0'))
  expect(update.offered.value).toBeNull()
})

it('does not redraw the window for the same news', () => {
  const seen = vi.fn()
  update.newer.subscribe(seen)
  seen.mockClear()
  for (let i = 0; i < 3; i++) update.learn(out('1.1.0', 5))
  expect(seen).toHaveBeenCalledTimes(1)
})

it('forgets a version that was taken back', () => {
  update.learn(out('1.1.0'))
  update.learn(null)
  expect([update.newer.value, update.offered.value]).toEqual([null, null])
})

it('answers whoever asked', async () => {
  let done = (_: boolean) => {}
  calls.checkUpdate.mockReturnValueOnce(new Promise<boolean>((resolve) => (done = resolve)))
  const asked = update.look()
  expect(update.answer.value).toBe('Проверяю…')
  done(false)
  await asked
  expect(update.answer.value).toBe('Установлена последняя версия')
  calls.checkUpdate.mockRejectedValueOnce('нет связи с GitHub')
  await update.look()
  expect(update.answer.value).toBe('Не получилось проверить: нет связи с GitHub')
  calls.checkUpdate.mockResolvedValueOnce(true)
  await update.look()
  expect(update.answer.value).toBeNull()
})

it('keeps quiet when nobody waits for the answer any more', async () => {
  let done = (_: boolean) => {}
  calls.checkUpdate.mockReturnValueOnce(new Promise<boolean>((resolve) => (done = resolve)))
  const asked = update.look()
  update.forget()
  expect(update.answer.value).toBeNull()
  // Asked anew before the first answer has come.
  calls.checkUpdate.mockRejectedValueOnce('нет связи с GitHub')
  await update.look()
  done(false)
  await asked
  expect(update.answer.value).toBe('Не получилось проверить: нет связи с GitHub')
})

it('does not keep saying that this is the last version', async () => {
  calls.checkUpdate.mockResolvedValueOnce(false)
  await update.look()
  update.learn(out('1.1.0'))
  expect(update.answer.value).toBeNull()
})
