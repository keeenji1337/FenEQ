// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
// The browser extension in a real Chromium, without the program: this script plays its part.
//   npm run extension && node test/extension.mjs
import assert from 'node:assert/strict'
import { ID, TONE, near, openChromium, peak, serveSites, sleep, until } from './browser.mjs'

const closeSites = serveSites()
const sound = (volumeDb = 0) => ({ bands: [], volumeDb, depth: { weight: 0, punch: 0, density: 0, stage: 0, air: 0 }, limit: 0 })

let failed = false
/** Runs checks in a browser of its own. */
async function session(flags, checks) {
  const { open, close, frame, ...browser } = await openChromium(flags)
  try {
    const worker = await browser.worker()
    // Takes the place of the program.
    await worker.run(`globalThis.said = []; host = { postMessage: (m) => said.push(structuredClone(m)) }; obey({ type: 'online' })`)
    // Tabs a page of which has ever played through us.
    await worker.run(`globalThis.taken = new Set(); { const before = heard; heard = (id, m) => { if (m.level !== undefined && !captured.has(id)) taken.add(id); before(id, m) } }`)
    const order = (message) => worker.run(`obey(${JSON.stringify(message)})`)
    const tab = (title) => until(`tab "${title}"`, () => worker.run(`said.filter(m => m.type === 'tabs').at(-1)?.tabs.find(t => t.title === ${JSON.stringify(title)})`))
    const audible = (title) => until(`sound from "${title}"`, async () => { const t = await tab(title); return t.audible && t })
    /** What the listener hears in the watched tab. */
    const hears = async (tab, expected) => {
      let last
      await until('level', async () => {
        await worker.run('said = said.filter(m => m.type !== "sound")')
        last = peak(await until('picture', () => worker.run(`said.filter(m => m.type === 'sound' && m.tab === ${tab}).at(-1)?.data`)))
        return near(last, expected)
      }).catch(() => assert.fail(`expected level ${expected}, heard ${last}`))
    }
    /** Starts a player, then watches the tab with the given sound. */
    const play = async (path, title, volumeDb) => {
      const page = await open(path)
      await page.run('a.play()')
      const { id } = await audible(title)
      await order({ type: 'watch', tab: id })
      await order({ type: 'apply', tab: id, sound: sound(volumeDb), bypass: false })
      return { page, id }
    }
    const troubled = (title) => until(`trouble of "${title}"`, async () => (await tab(title)).trouble)
    for (const [name, check] of Object.entries(checks)) {
      try {
        await check({ open, frame, worker, order, tab, audible, hears, play, troubled })
        console.log('ok  ', name)
      } catch (error) {
        failed = true
        console.log('FAIL', name, '\n    ', error.message)
        if (process.env.DEBUG) console.log(await worker.run('JSON.stringify([...tabs].map(([id, t]) => ({ id, ...t, pages: t.pages.size })))'))
      }
    }
    if (worker.errors.length) {
      failed = true
      console.log('FAIL errors in the extension:', worker.errors)
    }
  } catch (error) {
    failed = true
    console.log('FAIL', error)
  } finally {
    await close()
  }
}

const limit = setTimeout(() => {
  // The browser is closed by the session itself: its next step fails without the sites.
  failed = true
  console.log('took too long')
  setTimeout(() => process.exit(2), 15_000).unref()
  closeSites()
}, 150_000)

await session([], {
  async 'a player on a page with strict rules'({ worker, order, tab, hears, play }) {
    const { page, id } = await play('/player', 'Player', 0)
    await hears(id, TONE)
    await order({ type: 'apply', tab: id, sound: sound(6.0206), bypass: false })
    await hears(id, TONE * 2)
    await order({ type: 'apply', tab: id, sound: sound(6.0206), bypass: true })
    await hears(id, TONE)
    await order({ type: 'apply', tab: id, sound: sound(6.0206), bypass: false })
    await hears(id, TONE * 2)
    // Longer than it takes to call a tab deaf: this one is heard, by us and by the browser.
    await sleep(3000)
    const { host, trouble, audible } = await tab('Player')
    assert.deepEqual([host, trouble, audible], ['127.0.0.1', null, true])
    await order({ type: 'apply', tab: id, sound: null, bypass: false })
    await hears(id, TONE)
    // The picture of the site, as the browser keeps it: a red square.
    const icon = await until('icon', () => worker.run(`said.find(m => m.type === 'icon' && m.host === '127.0.0.1')?.data`))
    const middle = await worker.run(`(async () => {
      const picture = await createImageBitmap(await (await fetch('data:image/png;base64,${icon}')).blob())
      const paint = new OffscreenCanvas(picture.width, picture.height).getContext('2d')
      paint.drawImage(picture, 0, 0)
      return [picture.width, ...paint.getImageData(picture.width / 2, picture.height / 2, 1, 1).data]
    })()`)
    assert.deepEqual(middle, [64, 220, 30, 30, 255])
    // The next song: the page changes the source of the same player.
    await order({ type: 'apply', tab: id, sound: sound(-6.0206), bypass: false })
    await page.run(`a.src = '/a.wav?2'; a.play()`)
    await hears(id, TONE / 2)

    await page.run('window.old = true')
    await page.send('Page.reload')
    await until('reloaded page', () => page.run(`document.readyState === 'complete' && !window.old`))
    await page.run('a.play()')
    await hears(id, TONE / 2)

    assert.deepEqual(page.errors, [])
    await page.close()
    await until('list without the tab', () => worker.run(`!said.filter(m => m.type === 'tabs').at(-1).tabs.some(t => t.title === 'Player')`))
  },

  async 'a player the page does not show'({ open, worker, order, hears }) {
    const page = await open('/hidden')
    await until('script', () => page.run('typeof start === "function"'))
    const id = await worker.run(`chrome.tabs.query({ title: 'Hidden' }).then(([t]) => t.id)`)
    await order({ type: 'watch', tab: id })
    await order({ type: 'apply', tab: id, sound: sound(6.0206), bypass: false })
    await until('our script on the page', () => page.run('globalThis.__feneqDetached'))
    await page.run('start()')
    await hears(id, TONE * 2)
    // It is on the page only while it plays, and never to be seen.
    assert.deepEqual(await page.run('[a.isConnected, a.hidden, a.getClientRects().length]'), [true, false, 0])
    await page.run('a.pause()')
    await until('page as it was', () => page.run('!a.isConnected'))
    await page.close()
  },

  async 'the same, playing before it is switched on'({ open, worker, order, audible, hears }) {
    await worker.run(`prepare(['127.0.0.1'])`)
    const page = await open('/hidden')
    await until('script', () => page.run('typeof start === "function"'))
    await page.run('document.title = "Prepared"; start()')
    const { id } = await audible('Prepared')
    await order({ type: 'watch', tab: id })
    await order({ type: 'apply', tab: id, sound: sound(6.0206), bypass: false })
    await hears(id, TONE * 2)
    await worker.run('prepare([])')
    await page.close()
  },

  async 'voices of a film with six channels'({ hears, play }) {
    const { page, id } = await play('/film', 'Film', 6.0206)
    // The centre goes to both sides, 3 dB lower.
    await hears(id, TONE * 2 * Math.SQRT1_2)
    await page.close()
  },

  async 'a player inside a page of another site'({ open, frame, order, audible, hears }) {
    const page = await open('/embedded')
    const inner = await frame('8124/player')
    await inner.run('a.play()')
    const { id } = await audible('Embedded')
    await order({ type: 'watch', tab: id })
    await order({ type: 'apply', tab: id, sound: sound(6.0206), bypass: false })
    await hears(id, TONE * 2)
    inner.close()
    await page.close()
  },

  async 'a sound from another site is not silenced'({ worker, tab, play, troubled }) {
    for (const [path, title] of [['/foreign', 'Foreign'], ['/moved', 'Moved']]) {
      const { page, id } = await play(path, title, 6.0206)
      // Without a click on our icon Chrome does not let us take the tab.
      assert.equal(await troubled(title), 'click')
      // Chrome calls a tab audible for a while after it has fallen silent.
      await sleep(4000)
      assert.deepEqual([(await tab(title)).audible, await worker.run(`taken.has(${id}) || captured.has(${id})`)], [true, false], title)
      await page.close()
    }
  },

  async 'a player that is given a sound from another site later'({ worker, order, tab, hears, play, troubled }) {
    const { page, id } = await play('/player', 'Player', 6.0206)
    await hears(id, TONE * 2)
    await page.run(`a.src = 'http://localhost:8124/a.wav'; a.play()`)
    assert.equal(await troubled('Player'), 'silenced')
    // After a reload, as the user is told, its players are left alone.
    await page.run('window.old = true')
    await page.send('Page.reload')
    await until('reloaded page', () => page.run(`document.readyState === 'complete' && !window.old`))
    // The old page has been reporting until now.
    await worker.run(`taken.delete(${id})`)
    await page.run(`a.src = 'http://localhost:8124/a.wav'; a.play()`)
    await until('another reason', async () => (await tab('Player')).trouble === 'click')
    assert.deepEqual([(await tab('Player')).audible, await worker.run(`taken.has(${id})`)], [true, false])
    await order({ type: 'apply', tab: id, sound: null, bypass: false })
    await page.close()
  },

  async 'the original on every page once the program is gone'({ open, frame, worker, order, hears, play }) {
    await worker.run('whole.clear()')
    const { page, id } = await play('/player', 'Player', 6.0206)
    await hears(id, TONE * 2)
    // Only the drawing is left on, so that this can be heard at all.
    await worker.run(`obey({ type: 'offline' }); online = true; watched = ${id}; pass(${id}); undefined`)
    await hears(id, TONE)
    await page.close()
  },
})

// A test cannot click the icon of an extension; this flag stands for the click.
await session([`--allowlisted-extension-id=${ID}`], {
  async 'a whole tab, for sounds its page keeps to itself'({ worker, order, tab, hears, play }) {
    const { page, id } = await play('/foreign', 'Foreign', 6.0206)
    await hears(id, TONE * 2)
    assert.equal(await worker.run(`captured.has(${id})`), true)
    assert.equal((await tab('Foreign')).trouble, null)
    await order({ type: 'apply', tab: id, sound: sound(-6.0206), bypass: false })
    await hears(id, TONE / 2)
    await worker.run(`obey({ type: 'offline' }); online = true; watched = ${id}; pass(${id}); undefined`)
    await hears(id, TONE)
    await page.close()
    await until('released tab', () => worker.run(`!captured.has(${id})`))
  },

  async 'a whole tab is never processed twice'({ worker, order, hears, play }) {
    const { page, id } = await play('/player', 'Player', 6.0206)
    await hears(id, TONE * 2)
    await worker.run(`capture(${id})`)
    await until('captured tab', () => worker.run(`captured.has(${id})`))
    await sleep(500)
    await hears(id, TONE * 2)
    // Another site in the same tab: nobody has asked for it to be changed.
    await page.send('Page.navigate', { url: 'http://localhost:8124/player' })
    await until('other site', () => page.run(`location.port === '8124' && document.readyState === 'complete'`))
    await page.run('a.play()')
    await hears(id, TONE)
    await order({ type: 'apply', tab: id, sound: sound(6.0206), bypass: false })
    await hears(id, TONE * 2)
    await page.close()
  },
})
clearTimeout(limit)
closeSites()
process.exit(failed ? 1 : 0)
