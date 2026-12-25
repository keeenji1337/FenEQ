// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AudioApp, Picture, Start, Tab } from '../src/backend'
import { BUILT_IN } from '../src/presets'
import saved from './settings-now.json'
import withHidden from './settings-hidden.json'

const calls = vi.hoisted(() => ({
  start: vi.fn(),
  setSource: vi.fn(),
  setPresets: vi.fn(),
  playOriginal: vi.fn(),
  show: vi.fn(),
  dismissNotice: vi.fn(),
  installUpdate: vi.fn(),
  icon: vi.fn(),
  watch: vi.fn(),
}))
vi.mock('../src/backend', () => ({ backend: calls }))

const app = (id: string, more: Partial<AudioApp> = {}): AudioApp => ({ id, title: null, playing: true, level: 0, trouble: null, ...more })
const picture = (more: Partial<Picture> = {}): Picture => ({ apps: [app('chrome.exe', { title: 'Google Chrome' })], tabs: [], browsers: [], picked: null, spectrum: [], overDb: 0, notice: null, update: null, ...more })
const tab = (id: string, site: string, more: Partial<Tab> = {}): Tab => ({ id: `tab:a:${id}`, site: `site:${site}`, browser: 'chrome.exe', title: site, playing: true, level: 0, trouble: null, icon: 0, ...more })
const linked = (...tabs: Tab[]) => picture({ apps: [app('chrome.exe', { title: 'Google Chrome' })], tabs, browsers: ['chrome.exe'] })

let state: typeof import('../src/state')
let receive: (picture: Picture) => void
const nextFrame = () => new Promise((done) => setTimeout(done, 5))

beforeEach(async () => {
  vi.resetModules()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.stubGlobal('requestAnimationFrame', (draw: () => void) => setTimeout(draw, 0))
  for (const call of Object.values(calls)) call.mockReset().mockResolvedValue(undefined)
  // Checked by the compiler as well: the same file is read by the program.
  calls.start.mockResolvedValue({ settings: structuredClone(saved), failure: null } as Start)
  calls.watch.mockImplementation(async (listener) => void (receive = listener))
  state = await import('../src/state')
  await state.begin()
})

describe('window state', () => {
  it('shows exactly what the program has saved, and sends back all of it', async () => {
    receive(picture())
    expect(state.chosen.value).toBe('chrome.exe')
    expect(state.current.value).toEqual(saved.sources['chrome.exe'])
    state.updateSound((sound) => ({ volumeDb: sound.volumeDb }))
    await nextFrame()
    expect(calls.setSource.mock.calls).toEqual([['chrome.exe', { ...saved.sources['chrome.exe'], changed: true }]])
  })

  it('stops the original left playing by a page that was reloaded', () => {
    expect(calls.playOriginal.mock.calls).toEqual([[null]])
  })

  it('sends a drag once per frame, with the latest value', async () => {
    receive(picture())
    for (const freq of [100, 200, 300]) state.moveBand(0, () => ({ freq }))
    expect(calls.setSource).not.toHaveBeenCalled()
    await nextFrame()
    expect(calls.setSource).toHaveBeenCalledTimes(1)
    expect(calls.setSource.mock.calls[0]![1].sound.bands[0].freq).toBe(300)
  })

  it('says so when a setting was refused', async () => {
    receive(picture())
    calls.setSource.mockRejectedValue('программа закрывается')
    state.updateSound(() => ({ volumeDb: 1 }))
    await nextFrame()
    await nextFrame()
    expect(state.notice.value).toBe('Настройка не применилась: программа закрывается')
  })

  it('does not bring a closed message back', () => {
    receive(picture({ notice: 'диск полон' }))
    expect(state.notice.value).toBe('диск полон')
    state.closeNotice()
    receive(picture({ notice: 'диск полон' })) // sent before the message was closed
    expect(state.notice.value).toBeNull()
    receive(picture())
    receive(picture({ notice: 'снова полон' }))
    expect(state.notice.value).toBe('снова полон')
  })

  it('does not let the message of the program cover what has gone wrong since', async () => {
    const told = picture({ notice: 'FenEQ обновлён до версии 1.1.0' })
    receive(told)
    calls.installUpdate.mockRejectedValueOnce('нет связи с GitHub')
    await state.renew()
    for (let i = 0; i < 3; i++) receive(told)
    expect(state.notice.value).toBe('Не удалось обновить: нет связи с GitHub')
    // The one underneath is still there to be read.
    state.closeNotice()
    expect([state.notice.value, calls.dismissNotice.mock.calls.length]).toEqual(['FenEQ обновлён до версии 1.1.0', 0])
    state.closeNotice()
    expect([state.notice.value, calls.dismissNotice.mock.calls.length]).toEqual([null, 1])
    receive(told)
    receive(picture())
    expect(state.notice.value).toBeNull()
  })

  it('tells which application fails, not only the chosen one', () => {
    receive(picture({ apps: [app('chrome.exe'), app('discord.exe', { trouble: 'нет звука' })] }))
    expect(state.rows.value.map((r) => [r.id, r.trouble])).toEqual([['discord.exe', 'нет звука'], ['chrome.exe', null]])
    expect(state.trouble.value).toBeNull()
    state.choose('discord.exe')
    expect(state.trouble.value).toBe('нет звука')
  })

  it('remembers how loud each application has been, and forgets the closed ones', () => {
    receive(picture({ apps: [app('chrome.exe', { level: 0.5 }), app('discord.exe')] }))
    const chrome = () => state.loudness.get('chrome.exe')!
    expect(state.loudness.get('discord.exe')).toBe(0)
    const loud = chrome()
    expect(loud).toBeGreaterThan(0.3)
    receive(picture({ apps: [app('chrome.exe', { level: 7 })] }))
    // Louder than possible still fits into the picture.
    expect(chrome()).toBeCloseTo((loud + 1) / 2)
    const high = chrome()
    receive(picture({ apps: [app('chrome.exe', { level: Number.NaN })] }))
    expect(chrome() > 0 && chrome() < high).toBe(true)
    expect([...state.loudness.keys()]).toEqual(['chrome.exe'])
  })

  it('understands names of presets from the previous version', async () => {
    const sound = saved.sources['chrome.exe'].sound
    const source = (preset: string) => ({ ...saved.sources['chrome.exe'], preset, changed: false })
    calls.start.mockResolvedValue({
      settings: { sources: { a: source('Мой из файла'), b: source('Глубокий бас'), c: source('Мой'), d: source('Ровно'), e: source('constructor') }, presets: [{ name: 'Глубокий бас', sound }, { name: 'Мой', sound }] },
      failure: null,
    } as unknown as Start)
    vi.resetModules()
    const fresh = await import('../src/state')
    await fresh.begin()
    expect(Object.values(fresh.sources.value).map((s) => [s.preset, s.changed])).toEqual([['Мой из файла', true], ['Глубокий бас 2', false], ['Мой', false], ['Обычный', false], ['constructor', true]])
    // Nobody's sound has gone together with its preset.
    expect(fresh.sources.value.a!.sound).toEqual(sound)
    expect(fresh.presets.value.map((p) => p.name)).toEqual(['Глубокий бас 2', 'Мой'])
    // And saves them, so that the next start does not mix them up with the new ones.
    expect(calls.setSource.mock.calls.map(([id, s]) => [id, s.preset])).toEqual([['a', 'Мой из файла'], ['b', 'Глубокий бас 2'], ['d', 'Обычный'], ['e', 'constructor']])
    expect(calls.setPresets.mock.calls.map(([list]) => list.map((p: { name: string }) => p.name))).toEqual([['Глубокий бас 2', 'Мой']])
    const kept = structuredClone({ sources: fresh.sources.value, presets: fresh.presets.value })
    for (const call of Object.values(calls)) call.mockClear()
    calls.start.mockResolvedValue({ settings: kept, failure: null } as unknown as Start)
    vi.resetModules()
    const again = await import('../src/state')
    await again.begin()
    expect([again.sources.value, again.presets.value, calls.setSource.mock.calls, calls.setPresets.mock.calls]).toEqual([kept.sources, kept.presets, [], []])
  })

  it('keeps the sound of a preset that no longer comes with the program', async () => {
    const source = { ...saved.sources['chrome.exe'], on: false, hidden: true, preset: 'Для ночи', changed: false }
    calls.start.mockResolvedValue({ settings: { sources: { a: source }, presets: [], strip: { order: ['Больше баса'], removed: ['Чёткие голоса'] } }, failure: null } as unknown as Start)
    vi.resetModules()
    const fresh = await import('../src/state')
    await fresh.begin()
    expect(calls.setSource.mock.calls).toEqual([['a', { ...source, changed: true }]])
    // There is nothing to bring back: what was taken off is no more either.
    expect([fresh.sources.value.a!.changed, fresh.missing.value]).toEqual([true, false])
  })

  it('leaves the user\'s own preset alone when a new version brings one of the same name', async () => {
    const own = { ...saved.sources['chrome.exe'].sound, volumeDb: 7 }
    const source = (preset: string) => ({ ...saved.sources['chrome.exe'], preset, changed: false, sound: own })
    const strip = { order: ['Плотный бас', 'Мягкий бас', 'Жёсткий бас', 'Обычный'], removed: [] }
    calls.start.mockResolvedValue({ settings: { sources: { a: source('Плотный бас'), b: source('Мягкий бас') }, presets: [{ name: 'Плотный бас', sound: own }], strip }, failure: null } as unknown as Start)
    vi.resetModules()
    const fresh = await import('../src/state')
    await fresh.begin()
    expect(fresh.shelf.value.map((p) => p.name)).toEqual(['Плотный бас', 'Жёсткий бас', 'Обычный', 'Глубокий бас', 'Лёгкий бас'])
    expect(fresh.shelf.value[0]!.sound).toEqual(own)
    // Only the one whose preset is gone has to be told.
    expect([calls.setPresets.mock.calls, calls.setSource.mock.calls]).toEqual([[], [['b', { ...source('Мягкий бас'), changed: true }]]])
  })

  it('brings what was saved with the old way of pressing over to the new one, once', async () => {
    const sound = (limit: unknown) => ({ ...saved.sources['chrome.exe'].sound, limit })
    const source = (limit: unknown) => ({ ...saved.sources['chrome.exe'], preset: 'Мой', sound: sound(limit) })
    const strip = { order: [], removed: [] }
    calls.start.mockResolvedValue({ settings: { sources: { a: source('clean'), b: source(1), c: source(0.4) }, presets: [{ name: 'Мой', sound: sound('clean') }, { name: 'Жёсткий', sound: sound(1) }], strip }, failure: null } as unknown as Start)
    vi.resetModules()
    const fresh = await import('../src/state')
    await fresh.begin()
    expect(Object.values(fresh.sources.value).map((s) => s.sound.limit)).toEqual([0, 1, 0.4])
    expect(fresh.presets.value.map((p) => p.sound.limit)).toEqual([0, 1])
    // Otherwise the slider would show one thing and another would be heard.
    expect(calls.setSource.mock.calls.map(([id, s]) => [id, s.sound.limit])).toEqual([['a', 0]])
    expect(calls.setPresets.mock.calls.map(([list, kept]) => [list.map((p: { sound: { limit: number } }) => p.sound.limit), kept])).toEqual([[[0, 1], strip]])
    // The same before anything was ever arranged, together with a name that has changed.
    calls.setSource.mockClear()
    calls.start.mockResolvedValue({ settings: { sources: { a: { ...source('clean'), preset: 'Ровно' } }, presets: [] }, failure: null } as unknown as Start)
    vi.resetModules()
    await (await import('../src/state')).begin()
    expect(calls.setSource.mock.calls.map(([id, s]) => [id, s.preset, s.sound.limit])).toEqual([['a', 'Обычный', 0]])
    const kept = structuredClone({ sources: fresh.sources.value, presets: fresh.presets.value, strip })
    for (const call of Object.values(calls)) call.mockClear()
    calls.start.mockResolvedValue({ settings: kept, failure: null } as unknown as Start)
    vi.resetModules()
    await (await import('../src/state')).begin()
    expect([calls.setSource.mock.calls, calls.setPresets.mock.calls]).toEqual([[], []])
  })

  it('asks for each icon once, and again when there was none yet or the site has a new one', async () => {
    calls.icon.mockResolvedValue(null)
    receive(linked(tab('1', 'youtube.com'), tab('2', 'soundcloud.com', { icon: 1 }), tab('3', 'soundcloud.com', { icon: 1 })))
    await nextFrame()
    expect(calls.icon.mock.calls).toEqual([['chrome.exe'], ['site:soundcloud.com']])
    // Neither had one. The list changes, and both are asked for again under the same numbers.
    calls.icon.mockClear()
    receive({ ...linked(tab('2', 'soundcloud.com', { icon: 1 })), apps: [app('chrome.exe', { title: 'Google Chrome' }), app('discord.exe')] })
    await nextFrame()
    expect(calls.icon.mock.calls).toEqual([['chrome.exe'], ['discord.exe'], ['site:soundcloud.com']])
  })

  it('stops asking for an icon that cannot be drawn', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    calls.icon.mockRejectedValue('broken')
    for (let i = 0; i < 6; i++) {
      receive(picture({ apps: [app('chrome.exe', { playing: i % 2 === 0 })] }))
      await nextFrame()
    }
    expect(calls.icon).toHaveBeenCalledTimes(3)
  })

  // Chrome used to vanish as soon as it was silent and switched off, and there was no way to get it back.
  it('keeps what has gone silent in the list, switched on or off, until it is taken off', async () => {
    const list = () => state.rows.value.map((r) => [r.id, r.title, r.open])
    receive(picture({ apps: [app('chrome.exe', { title: 'Google Chrome' }), app('cs2.exe', { title: 'Counter-Strike 2' })] }))
    state.choose('cs2.exe')
    receive(picture({ apps: [] }))
    // Nobody has touched it, but it was heard a moment ago.
    expect(list()).toEqual([['cs2.exe', 'Counter-Strike 2', false], ['chrome.exe', 'Google Chrome', false]])
    expect(state.chosen.value).toBe('cs2.exe')
    state.choose('chrome.exe')
    state.toggle(state.currentRow.value!)
    receive(picture({ apps: [] }))
    expect([list().length, state.chosen.value, state.current.value!.on, state.currentRow.value!.kind]).toEqual([2, 'chrome.exe', false, 'browser'])

    // Taken off: the next one is shown, and its sound waits for it.
    state.hide('chrome.exe')
    expect([list().map(([id]) => id), state.chosen.value]).toEqual([['cs2.exe'], 'cs2.exe'])
    await nextFrame()
    expect(calls.setSource.mock.lastCall).toEqual(['chrome.exe', { ...saved.sources['chrome.exe'], on: false, hidden: true }])
    state.hide('cs2.exe')
    expect([list(), state.chosen.value]).toEqual([[], null])
    const shown = calls.show.mock.calls.length
    receive(picture({ apps: [] }))
    expect(calls.show.mock.calls.length).toBe(shown)

    // It plays again, and falls silent again: still not wanted.
    receive(picture())
    expect(list()).toEqual([['chrome.exe', 'Google Chrome', true]])
    receive(picture({ apps: [] }))
    expect(list()).toEqual([])
    // Touched while it plays, it is wanted after all.
    receive(picture())
    state.choose('chrome.exe')
    state.switchOn()
    receive(picture({ apps: [] }))
    expect(list()).toEqual([['chrome.exe', 'Google Chrome', false]])
    expect(state.sources.value['chrome.exe']).toEqual(saved.sources['chrome.exe'])
  })

  it('adds an application that has not made a sound yet, and brings back the sound of an old one', async () => {
    receive(picture({ apps: [] }))
    state.add({ id: 'vlc.exe', title: 'VLC media player' })
    expect(state.currentRow.value).toMatchObject({ id: 'vlc.exe', title: 'VLC media player', open: false, source: { on: true } })
    await nextFrame()
    expect(calls.setSource.mock.lastCall![0]).toBe('vlc.exe')
    expect(calls.icon).toHaveBeenCalledWith('vlc.exe')
    state.hide('chrome.exe')
    state.add({ id: 'chrome.exe', title: 'Google Chrome' })
    expect(state.sources.value['chrome.exe']).toEqual(saved.sources['chrome.exe'])
    // Already there and working: only chosen.
    await nextFrame()
    const sent = calls.setSource.mock.calls.length
    state.choose('vlc.exe')
    state.add({ id: 'chrome.exe', title: 'Google Chrome' })
    await nextFrame()
    expect([state.chosen.value, calls.setSource.mock.calls.length]).toEqual(['chrome.exe', sent])
  })

  it('starts with everything that was saved, and without what was taken off', async () => {
    // The program reads and writes the same sample.
    calls.start.mockResolvedValue({ settings: structuredClone(withHidden), failure: null } as Start)
    vi.resetModules()
    const fresh = await import('../src/state')
    await fresh.begin()
    receive(picture({ apps: [] }))
    expect(fresh.rows.value.map((r) => [r.id, r.title, r.open])).toEqual([['cs2.exe', 'Counter-Strike 2', false]])
    expect(fresh.chosen.value).toBe('cs2.exe')
    expect(fresh.shelf.value.map((p) => p.name).slice(0, 2)).toEqual(withHidden.strip.order.slice(0, 2))
    expect([fresh.taken('Жёсткий бас'), fresh.missing.value]).toEqual([false, true])
  })

  it('only shows what is in the list already, as the user has left it', async () => {
    receive(picture())
    state.toggle(state.currentRow.value!)
    await nextFrame()
    const sent = calls.setSource.mock.calls.length
    state.add({ id: 'chrome.exe', title: 'Google Chrome' })
    await nextFrame()
    expect([state.current.value!.on, calls.setSource.mock.calls.length]).toEqual([false, sent])
  })

  it('keeps the instructions open while the browser is being restarted', () => {
    receive(picture({ apps: [app('chrome.exe'), app('cs2.exe')] }))
    state.update('chrome.exe', { on: false })
    state.startConnecting('chrome.exe')
    receive(picture({ apps: [app('cs2.exe')] }))
    expect(state.connecting.value).toBe('chrome.exe')
    // Taken off the list earlier, it leaves the list as soon as it is closed, and the instructions stay all the same.
    state.hide('chrome.exe')
    receive(picture({ apps: [app('chrome.exe'), app('cs2.exe')] }))
    state.startConnecting('chrome.exe')
    receive(picture({ apps: [app('cs2.exe')] }))
    expect([state.rows.value.map((r) => r.id), state.connecting.value]).toEqual([['cs2.exe'], 'chrome.exe'])
  })

  describe('the original', () => {
    const told = () => calls.playOriginal.mock.calls.slice(1).map(([target]) => target)
    beforeEach(() => receive(picture()))

    it.each([
      ['another application', () => state.choose('discord.exe')],
      ['a preset', () => state.usePreset({ name: 'x', sound: structuredClone(saved.sources['chrome.exe'].sound) as never })],
      ['a change of the sound', () => state.updateSound(() => ({ volumeDb: 1 }))],
      ['switching off', () => state.toggle(state.currentRow.value!)],
      ['closing the program', () => receive(picture({ apps: [app('cs2.exe')] }))],
    ])('gives way to %s', (_, act) => {
      state.playOriginal(true)
      act()
      expect([told(), state.original.value]).toEqual([['chrome.exe', null], false])
    })

    it('does not stay on when the window is hidden', () => {
      vi.useFakeTimers()
      try {
        state.playOriginal(true)
        // Seen: pictures keep coming.
        for (let i = 0; i < 40; i++) {
          vi.advanceTimersByTime(100)
          receive(picture())
        }
        expect(told()).toEqual(['chrome.exe'])
        vi.advanceTimersByTime(2100)
        expect(told()).toEqual(['chrome.exe', null])
      } finally {
        vi.useRealTimers()
      }
    })
  })

  it('deletes one preset and keeps the others', () => {
    receive(picture())
    state.savePreset('Второй')
    state.savePreset('Третий')
    state.deletePreset('Второй')
    expect(calls.setPresets.mock.lastCall![0].map((p: { name: string }) => p.name)).toEqual(['Мой', 'Третий'])
  })

  it('moves a point as far as its shape allows', async () => {
    receive(picture())
    state.update('chrome.exe', { sound: { ...state.current.value!.sound, bands: [{ kind: 'bell', freq: 100, gainDb: 0, q: 1 }, { kind: 'highShelf', freq: 100, gainDb: 0, q: 1 }] } })
    // The middle of a shelf is further out than its point, so it may leave the graph.
    for (const i of [0, 1]) state.moveBand(i, () => ({ freq: 1, gainDb: 99, q: 99 }))
    expect(state.current.value!.sound.bands).toEqual([{ kind: 'bell', freq: 20, gainDb: 30, q: 11 }, { kind: 'highShelf', freq: 10, gainDb: 30, q: 11 }])
    for (const i of [0, 1]) state.moveBand(i, () => ({ freq: 1e6 }))
    expect(state.current.value!.sound.bands.map((b) => b.freq)).toEqual([20_000, 22_000])
  })

  it('does not touch the others when a preset is deleted', () => {
    receive(picture({ apps: [app('chrome.exe'), app('cs2.exe')] }))
    state.savePreset('Первый')
    state.choose('cs2.exe')
    state.savePreset('Второй')
    calls.setSource.mockClear()
    state.deletePreset('Второй')
    expect(state.current.value!.changed).toBe(true)
    state.choose('chrome.exe')
    expect([state.current.value!.preset, state.current.value!.changed]).toEqual(['Первый', false])
  })

  it('keeps the sound of a deleted preset where it is in use, as an unsaved one', () => {
    receive(picture())
    state.savePreset('Второй')
    const { sound } = state.current.value!
    state.deletePreset('Второй')
    expect([state.current.value!.changed, state.current.value!.sound]).toEqual([true, sound])
    // Another preset may get this name later. It is not the one that is heard here.
    state.update('chrome.exe', { on: false })
    receive(picture({ apps: [app('chrome.exe'), app('cs2.exe')] }))
    state.choose('cs2.exe')
    state.savePreset('Второй')
    state.choose('chrome.exe')
    expect(state.current.value!.changed).toBe(true)
  })

  describe('a step back', () => {
    const now = () => { const { preset, changed, sound } = state.current.value!; return structuredClone({ preset, changed, sound }) }
    beforeEach(() => receive(picture({ apps: [app('chrome.exe', { title: 'Google Chrome' }), app('cs2.exe')] })))

    it('brings the sound and its name back, tells the program, and can be taken back itself', async () => {
      state.usePreset(BUILT_IN[0]!)
      const before = now()
      expect(before.changed).toBe(false)
      state.moveBand(0, () => ({ freq: 300 }))
      const after = now()
      expect([state.canStep('back'), state.canStep('ahead')]).toEqual([true, false])
      state.step('back')
      expect([now(), state.canStep('ahead')]).toEqual([before, true])
      await nextFrame()
      expect(calls.setSource.mock.lastCall![1]).toMatchObject(before)
      state.step('ahead')
      expect([now(), state.canStep('ahead')]).toEqual([after, false])
    })

    it('leaves the switch as it is', () => {
      state.choose('cs2.exe')
      const { sound } = now()
      state.usePreset(BUILT_IN[0]!)
      expect(state.current.value!.on).toBe(true)
      state.step('back')
      expect([state.current.value!.on, now().sound]).toEqual([true, sound])
      // Nobody hears a change while the processing is off.
      state.step('ahead')
      state.update('cs2.exe', { on: false })
      expect([state.canStep('back'), state.canStep('ahead')]).toEqual([false, false])
      const off = now()
      state.step('back')
      expect(now()).toEqual(off)
    })

    it('lets go of the point only if the numbers of the points are others now', () => {
      state.usePreset(BUILT_IN[0]!)
      state.point.value = 2
      state.moveBand(2, () => ({ gainDb: 9 }))
      state.step('back')
      expect(state.point.value).toBe(2)
      const count = state.current.value!.sound.bands.length
      state.addBand(700, 4)
      state.removeBand(count)
      state.point.value = 1
      state.step('back')
      expect([state.current.value!.sound.bands.length, state.point.value]).toEqual([count + 1, -1])
    })

    it('does not call a sound by the name of a preset that is gone or sounds otherwise by now', () => {
      state.usePreset(BUILT_IN[0]!)
      state.savePreset('Второй')
      const { sound } = now()
      state.updateSound(() => ({ volumeDb: -9 }))
      state.deletePreset('Второй')
      state.step('back')
      expect(now()).toEqual({ preset: 'Второй', changed: true, sound })
    })

    it('does not give an old sound the name of a preset that has another one now', () => {
      state.usePreset(BUILT_IN[0]!)
      state.savePreset('Второй')
      const { sound } = now()
      state.updateSound(() => ({ volumeDb: -9 }))
      state.overwritePreset('Второй')
      expect(now().changed).toBe(false)
      state.step('back')
      expect(now()).toEqual({ preset: 'Второй', changed: true, sound })
    })

    it('waits while the original plays', () => {
      state.usePreset(BUILT_IN[0]!)
      state.updateSound(() => ({ volumeDb: -9 }))
      state.playOriginal(true)
      expect(state.canStep('back')).toBe(false)
      state.playOriginal(false)
      expect(state.canStep('back')).toBe(true)
    })

    it('is nowhere to be found without an application', () => {
      state.updateSound(() => ({ volumeDb: 1 }))
      state.choose(null)
      expect([state.canStep('back'), state.canStep('ahead')]).toEqual([false, false])
      state.step('back')
    })
  })

  describe('a preset', () => {
    const names = () => state.shelf.value.map((p) => p.name)
    const ready = BUILT_IN.map((p) => p.name)
    const told = () => calls.setPresets.mock.lastCall as unknown as [{ name: string; sound: unknown }[], { order: string[]; removed: string[] }]
    beforeEach(() => receive(picture({ apps: [app('chrome.exe', { title: 'Google Chrome' }), app('cs2.exe')] })))

    it('gets another name in its place, and everything that has its sound knows it', async () => {
      state.savePreset('Второй')
      state.arrangePresets(['Второй', ...ready, 'Мой'])
      state.renamePreset('Второй', 'Кино')
      expect(names()).toEqual(['Кино', ...ready, 'Мой'])
      expect([state.current.value!.preset, state.current.value!.changed]).toEqual(['Кино', false])
      await nextFrame()
      expect(calls.setSource.mock.lastCall![1].preset).toBe('Кино')
      expect(told()[0].map((p) => p.name)).toEqual(['Мой', 'Кино'])
    })

    it('that is built in can be renamed and deleted too, and comes back when asked to', () => {
      const [first, second] = ready
      state.renamePreset(first!, 'Музыка')
      expect(names()).toEqual(['Мой', 'Музыка', ...ready.slice(1)])
      expect(state.shelf.value[1]!.sound).toEqual(BUILT_IN[0]!.sound)
      state.deletePreset(second!)
      expect(names()).toEqual(['Мой', 'Музыка', ...ready.slice(2)])
      expect([told()[1].removed, state.missing.value]).toEqual([[first, second], true])
      state.restoreBuiltIn()
      expect(names()).toEqual(['Мой', 'Музыка', ...ready.slice(2), first, second])
      expect(state.missing.value).toBe(false)
    })

    it('that stands in for a built-in one does not let it out under the old name', () => {
      const second = ready[1]!
      state.updateSound(() => ({ volumeDb: -9 }))
      state.overwritePreset(second)
      state.renamePreset(second, 'Кино')
      expect([names(), state.missing.value]).toEqual([['Мой', ready[0], 'Кино', ...ready.slice(2)], true])
      state.restoreBuiltIn()
      expect(state.shelf.value.find((p) => p.name === second)!.sound).toEqual(BUILT_IN[1]!.sound)
      expect(state.shelf.value.find((p) => p.name === 'Кино')!.sound.volumeDb).toBe(-9)
    })

    it('never takes the name of another one', () => {
      const before = names()
      state.renamePreset('Мой', ready[0]!)
      state.renamePreset('Мой', 'Мой')
      state.renamePreset('нет такого', 'Кино')
      expect([names(), calls.setPresets.mock.calls]).toEqual([before, []])
    })

    it('without any changes is always there', () => {
      state.renamePreset('Обычный', 'Кино')
      state.deletePreset('Обычный')
      state.overwritePreset('Обычный')
      expect([state.taken('Обычный'), calls.setPresets.mock.calls]).toEqual([true, []])
    })

    it('takes in the sound of the chosen application, for all that use it', async () => {
      state.savePreset('Общий')
      state.choose('cs2.exe')
      state.usePreset(state.shelf.value.find((p) => p.name === 'Общий')!)
      const before = names()
      state.updateSound(() => ({ volumeDb: -9 }))
      state.overwritePreset('Общий')
      expect(names()).toEqual(before)
      expect([state.current.value!.preset, state.current.value!.changed]).toEqual(['Общий', false])
      expect(state.sources.value['chrome.exe']).toMatchObject({ preset: 'Общий', changed: false, sound: { volumeDb: -9 } })
      // The copies are separate.
      state.updateSound(() => ({ volumeDb: 3 }))
      expect(state.shelf.value.find((p) => p.name === 'Общий')!.sound.volumeDb).toBe(-9)
      expect(state.sources.value['chrome.exe']!.sound.volumeDb).toBe(-9)
    })

    it('that is built in stays in its place when it is changed, and is as made after it was deleted', () => {
      const second = ready[1]!
      state.updateSound(() => ({ volumeDb: -9 }))
      state.overwritePreset(second)
      expect(names()).toEqual(['Мой', ...ready])
      state.deletePreset(second)
      expect(state.taken(second)).toBe(false)
      state.restoreBuiltIn()
      expect(state.shelf.value.find((p) => p.name === second)!.sound).toEqual(BUILT_IN[1]!.sound)
    })

    it('comes back after it was deleted by mistake, with everything that used it', () => {
      state.savePreset('Второй')
      const before = { names: names(), chrome: state.current.value }
      state.deletePreset('Второй')
      expect([state.undo.value!.text, state.current.value!.changed]).toEqual(['Шаблон «Второй» удалён', true])
      state.undo.value!.back()
      expect({ names: names(), chrome: state.current.value }).toEqual(before)
      expect([state.undo.value, told()[0].map((p) => p.name)]).toEqual([null, ['Мой', 'Второй']])
    })

    it('that is built in comes back to its place as well', () => {
      const before = names()
      state.deletePreset(ready[1]!)
      state.undo.value!.back()
      expect([names(), state.missing.value]).toEqual([before, false])
    })

    it('gets its old sound back, and so does everything that uses it', () => {
      state.savePreset('Общий')
      state.choose('cs2.exe')
      state.usePreset(state.shelf.value.find((p) => p.name === 'Общий')!)
      state.updateSound(() => ({ volumeDb: -9 }))
      const before = { sources: state.sources.value, shelf: state.shelf.value }
      state.overwritePreset('Общий')
      expect(state.undo.value!.text).toBe('Шаблон «Общий» изменён')
      state.undo.value!.back()
      expect({ sources: state.sources.value, shelf: state.shelf.value }).toEqual(before)
    })

    it('leaves no settings behind when it was changed by mistake into those of an untouched application', async () => {
      state.choose('cs2.exe')
      const before = { current: state.current.value, sources: state.sources.value, shelf: state.shelf.value }
      state.overwritePreset('Глубокий бас')
      expect(state.current.value!.preset).toBe('Глубокий бас')
      state.undo.value!.back()
      expect({ current: state.current.value, sources: state.sources.value, shelf: state.shelf.value }).toEqual(before)
      await nextFrame()
      expect(calls.setSource.mock.lastCall).toEqual(['cs2.exe', null])
    })

    it('gets its old sound back even if the application was switched off and on to compare', () => {
      state.savePreset('Общий')
      state.updateSound(() => ({ volumeDb: -9 }))
      const before = state.current.value!
      state.overwritePreset('Общий')
      state.toggle(state.currentRow.value!)
      state.undo.value!.back()
      expect(state.current.value).toEqual({ ...before, on: !before.on })
    })

    it('that was wrong for a while is not claimed by what took it then', () => {
      state.savePreset('Общий')
      state.updateSound(() => ({ volumeDb: -9 }))
      state.overwritePreset('Общий')
      const { back } = state.undo.value!
      state.choose('cs2.exe')
      state.usePreset(state.shelf.value.find((p) => p.name === 'Общий')!)
      back()
      expect(state.current.value).toMatchObject({ preset: 'Общий', changed: true, sound: { volumeDb: -9 } })
    })

    it('does not change what was adjusted by hand', () => {
      state.savePreset('Общий')
      state.updateSound(() => ({ volumeDb: 5 }))
      state.choose('cs2.exe')
      state.usePreset(state.shelf.value.find((p) => p.name === 'Общий')!)
      state.updateSound(() => ({ volumeDb: -9 }))
      state.overwritePreset('Общий')
      expect(state.sources.value['chrome.exe']).toMatchObject({ preset: 'Общий', changed: true, sound: { volumeDb: 5 } })
    })

    it('is still known by its new name to what was adjusted', () => {
      state.renamePreset('Мой', 'Кино')
      expect([state.current.value!.preset, state.current.value!.changed]).toEqual(['Кино', true])
    })

    it('comes back without taking away what was done since', () => {
      state.savePreset('Второй')
      state.deletePreset('Второй')
      state.updateSound(() => ({ volumeDb: -3 }))
      state.undo.value!.back()
      expect([state.taken('Второй'), state.current.value!.changed, state.current.value!.sound.volumeDb]).toEqual([true, true, -3])
    })

    it('can be brought back only for a while, and only the last one', () => {
      vi.useFakeTimers()
      try {
        state.savePreset('Второй')
        state.deletePreset('Второй')
        state.deletePreset('Мой')
        vi.advanceTimersByTime(9000)
        expect(state.undo.value!.text).toBe('Шаблон «Мой» удалён')
        vi.advanceTimersByTime(1500)
        expect(state.undo.value).toBeNull()
        state.deletePreset(ready[0]!)
        state.savePreset('Третий')
        expect(state.undo.value).toBeNull()
      } finally {
        vi.useRealTimers()
      }
    })

    it('says so when it could not be saved', async () => {
      calls.setPresets.mockRejectedValue('программа закрывается')
      state.arrangePresets([...ready, 'Мой'])
      await nextFrame()
      expect(state.notice.value).toBe('Шаблоны не сохранились: программа закрывается')
    })

    it('keeps its name and place after a restart', async () => {
      state.renamePreset('Мой', 'Кино')
      state.deletePreset(ready[0]!)
      state.savePreset(ready[0]!)
      state.arrangePresets(names().reverse())
      const kept = names()
      const [list, strip] = structuredClone(told())
      calls.start.mockResolvedValue({ settings: { sources: structuredClone(state.sources.value), presets: list, strip }, failure: null } as unknown as Start)
      const sources = structuredClone(state.sources.value)
      vi.resetModules()
      const fresh = await import('../src/state')
      await fresh.begin()
      // A name that is also that of a built-in one is not a mistake any more.
      expect([fresh.shelf.value.map((p) => p.name), fresh.sources.value]).toEqual([kept, sources])
    })
  })

  it('explains itself when the program does not answer', async () => {
    calls.start.mockRejectedValue('нет связи')
    vi.resetModules()
    const fresh = await import('../src/state')
    await fresh.begin()
    expect([fresh.ready.value, fresh.failure.value]).toEqual([true, 'нет связи'])
  })
})

describe('tabs of a browser', () => {
  const shown = () => state.rows.value.map((r) => [r.id, state.working(r)])
  /** The sample has the whole browser switched on. */
  const separate = () => {
    receive(linked(tab('1', 'youtube.com'), tab('2', 'youtube.com'), tab('3', 'soundcloud.com')))
    state.update('chrome.exe', { on: false })
  }

  it('stand under their browser', () => {
    receive({ ...linked(tab('1', 'youtube.com')), apps: [app('cs2.exe', { title: 'Counter-Strike 2' }), app('chrome.exe', { title: 'Google Chrome' }), app('zoom.exe')] })
    expect(state.rows.value.map((r) => [r.kind, r.id])).toEqual([['app', 'cs2.exe'], ['browser', 'chrome.exe'], ['tab', 'tab:a:1'], ['app', 'zoom.exe']])
  })

  it('share the sound of their site, and it is saved for the site', async () => {
    separate()
    state.choose('tab:a:1')
    state.switchOn()
    state.updateSound(() => ({ volumeDb: 3 }))
    await nextFrame()
    expect(shown()).toEqual([['chrome.exe', false], ['tab:a:3', false], ['tab:a:1', true], ['tab:a:2', true]])
    expect(calls.setSource.mock.lastCall).toEqual(['site:youtube.com', expect.objectContaining({ on: true, title: 'youtube.com', sound: expect.objectContaining({ volumeDb: 3 }) })])
    state.playOriginal(true)
    expect(calls.playOriginal.mock.lastCall).toEqual(['site:youtube.com'])
  })

  it('keep their sound when the browser is added to the list, open, silent or closed', async () => {
    separate()
    state.choose('tab:a:1')
    state.switchOn()
    state.add({ id: 'chrome.exe', title: 'Google Chrome' })
    expect([state.chosen.value, shown()]).toEqual(['chrome.exe', [['chrome.exe', false], ['tab:a:3', false], ['tab:a:1', true], ['tab:a:2', true]]])
    for (const browsers of [['chrome.exe'], []]) {
      receive(picture({ apps: [], browsers }))
      state.hide('chrome.exe')
      expect(state.rows.value.map((r) => r.id)).toEqual(['site:youtube.com'])
      state.add({ id: 'chrome.exe', title: 'Google Chrome' })
      expect(state.currentRow.value).toMatchObject({ id: 'chrome.exe', source: { on: false } })
      expect(state.sources.value['site:youtube.com']!.on).toBe(true)
    }
    receive(linked(tab('4', 'youtube.com')))
    expect(shown()).toEqual([['chrome.exe', false], ['tab:a:4', true]])
  })

  it('are offered to be told apart only where nobody has done it yet', () => {
    const offered = () => state.separable(state.rows.value.find((r) => r.id === 'chrome.exe')!)
    receive(picture({ apps: [app('chrome.exe'), app('cs2.exe')] }))
    expect([offered(), state.separable(state.rows.value.find((r) => r.id === 'cs2.exe')!)]).toEqual([true, false])
    // Silent, but the extension has never been there.
    receive(picture({ apps: [] }))
    expect(offered()).toBe(true)
    separate()
    expect(offered()).toBe(false)
    state.choose('tab:a:1')
    state.switchOn()
    // Closed, a browser has no extension to be seen, and it is there.
    receive(picture({ apps: [] }))
    expect(offered()).toBe(false)
    // It is open, and somebody has removed the extension.
    receive(picture())
    expect(offered()).toBe(true)
  })

  it('leave their site on the screen when they are closed, switched on or off, as long as it is in the list', () => {
    separate()
    state.choose('tab:a:3')
    state.switchOn()
    state.toggle(state.currentRow.value!)
    receive(linked(tab('1', 'youtube.com')))
    expect([state.chosen.value, state.currentRow.value!.open]).toEqual(['site:soundcloud.com', false])
    // Nobody has touched this one, so nothing is left of it.
    state.choose('tab:a:1')
    receive(linked())
    expect(state.rows.value.some((r) => r.id === 'site:youtube.com')).toBe(false)
    expect(state.chosen.value).not.toBeNull()
  })

  it('can be told apart from their site and joined with it again, keeping the sound', async () => {
    separate()
    state.choose('tab:a:1')
    state.switchOn()
    state.updateSound(() => ({ volumeDb: 3 }))
    state.setOwnSound(state.tabOf('tab:a:1')!, true)
    expect(shown().filter(([, on]) => on)).toEqual([['tab:a:1', true]])
    state.updateSound(() => ({ volumeDb: 5 }))
    expect(state.sourceOf('tab:a:2').sound.volumeDb).toBe(3)
    state.setOwnSound(state.tabOf('tab:a:1')!, false)
    await nextFrame()
    expect(state.sourceOf('tab:a:2').sound.volumeDb).toBe(5)
    expect(calls.setSource.mock.calls).toContainEqual(['tab:a:1', null])
  })

  it('have no step back to settings they had before they were joined with their site', () => {
    separate()
    state.choose('tab:a:1')
    state.switchOn()
    const own = (on: boolean) => state.setOwnSound(state.tabOf('tab:a:1')!, on)
    own(true)
    state.updateSound(() => ({ volumeDb: 5 }))
    expect(state.canStep('back')).toBe(true)
    own(false)
    own(true)
    expect([state.current.value!.sound.volumeDb, state.canStep('back')]).toEqual([5, false])
  })

  it('leave no original behind when it is decided what they belong to', () => {
    separate()
    state.choose('tab:a:1')
    state.switchOn()
    for (const act of [() => state.setOwnSound(state.tabOf('tab:a:1')!, true), () => state.setOwnSound(state.tabOf('tab:a:1')!, false), () => state.toggle(state.rows.value.find((r) => r.id === 'chrome.exe')!)]) {
      state.playOriginal(true)
      expect(state.original.value).toBe(true)
      act()
      expect([state.original.value, calls.playOriginal.mock.lastCall]).toEqual([false, [null]])
    }
  })

  it('leave no original behind when another site is opened in them', () => {
    separate()
    for (const id of ['tab:a:1', 'tab:a:3']) (state.choose(id), state.switchOn())
    state.choose('tab:a:1')
    state.playOriginal(true)
    // The same page goes on: nothing has changed for the listener.
    receive(linked(tab('1', 'youtube.com', { title: 'Next song' }), tab('2', 'youtube.com'), tab('3', 'soundcloud.com')))
    expect(state.original.value).toBe(true)
    receive(linked(tab('1', 'soundcloud.com'), tab('2', 'youtube.com'), tab('3', 'soundcloud.com')))
    expect([state.chosen.value, state.original.value, calls.playOriginal.mock.lastCall]).toEqual(['tab:a:1', false, [null]])
  })

  it('and the whole browser are never processed at the same time', () => {
    receive(linked(tab('1', 'youtube.com')))
    expect(shown()).toEqual([['chrome.exe', true], ['tab:a:1', false]])
    state.choose('tab:a:1')
    expect([state.current.value!.on, state.within.value]).toEqual([false, 'Google Chrome'])
    state.toggle(state.rows.value[1]!)
    expect(shown()).toEqual([['chrome.exe', false], ['tab:a:1', true]])
    state.toggle(state.rows.value[0]!)
    expect(shown()).toEqual([['chrome.exe', true], ['tab:a:1', false]])
  })

  it('leave their site in the list when closed, and take it back when opened', () => {
    separate()
    state.choose('tab:a:3')
    state.switchOn()
    receive(linked(tab('1', 'youtube.com')))
    expect(state.chosen.value).toBe('site:soundcloud.com')
    expect(state.rows.value.find((r) => r.id === 'site:soundcloud.com')).toMatchObject({ title: 'soundcloud.com', open: false })
    receive(linked(tab('9', 'soundcloud.com')))
    expect(state.chosen.value).toBe('tab:a:9')
    expect(state.rows.value.some((r) => r.id === 'site:soundcloud.com')).toBe(false)
  })

  it('leave nothing behind when only the tab was switched on', () => {
    separate()
    state.choose('tab:a:3')
    state.switchOn()
    state.setOwnSound(state.tabOf('tab:a:3')!, true)
    receive(linked(tab('1', 'youtube.com')))
    expect(state.rows.value.map((r) => r.id)).toEqual(['chrome.exe', 'tab:a:1'])
    expect(state.chosen.value).not.toBe('tab:a:3')
  })

  it('open on a click in the browser, and close the instructions when it is connected', () => {
    receive(picture())
    state.startConnecting('chrome.exe')
    receive(linked(tab('1', 'youtube.com')))
    expect(state.connecting.value).toBeNull()
    receive({ ...linked(tab('1', 'youtube.com')), picked: 'tab:a:1' })
    expect(state.chosen.value).toBe('tab:a:1')
  })
})
