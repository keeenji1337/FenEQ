// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
// Runs in every frame of a tab the user has chosen. Puts the sound core between the players of the
// page and the speakers.

globalThis.feneqTab ??= (() => {
  const original = { sound: null, bypass: false, watched: false }
  /** Players that already go through us. There is no way back, so "off" means "play the original". */
  const taken = new WeakSet()
  /** Their connections, for the case that our part breaks down. */
  const sources = new Set()
  let settings = original
  let context
  /** One chain for the whole frame: pages make a new player for every song. */
  let chain
  let broken = false
  let port
  /** What `open` has found out, and for which sound: asking the same again would not be free. */
  const answers = new WeakMap()

  /**
   * Whether the browser lets anybody hear this player. A sound from another site, even one the page's
   * own address redirects to, turns into silence for good when it is taken over. Asking for a stream
   * fails for exactly the same reason, but harmlessly. Protected players are not given out at all.
   */
  function open(player) {
    const source = player.currentSrc
    // A sound written into the address itself is a trick to be allowed to play; the real one comes later.
    if (player.mediaKeys || player.srcObject || source.startsWith('data:')) return false
    // Put together by the page, so it is the page's own.
    if (source.startsWith('blob:')) return true
    if (answers.get(player)?.source !== source) answers.set(player, { source, open: streams(player) })
    return answers.get(player).open
  }

  function streams(player) {
    try {
      for (const track of player.captureStream().getTracks()) track.stop()
      return true
    } catch {
      return false
    }
  }

  const wanted = (player) => settings.sound !== null && !settings.whole && !broken && !taken.has(player) && !player.paused && player.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA

  async function take(player) {
    if (!wanted(player) || !open(player)) return
    try {
      context ??= new AudioContext()
      // Without a click on the page the browser keeps us silent, and the player would fall silent with us.
      if (context.state !== 'running') await Promise.race([context.resume(), new Promise((done) => setTimeout(done, 300))])
      if (context.state !== 'running') return
      chain ??= globalThis.feneqChain(context, report)
      const node = await chain
      // Much may have happened in the meantime, even a second call for the same player.
      if (!wanted(player) || !open(player)) return
      taken.add(player)
      node.port.postMessage(globalThis.feneqSettings(settings))
      const source = context.createMediaElementSource(player)
      source.connect(node)
      sources.add(new WeakRef(source))
    } catch (error) {
      // The page itself uses this player, or the audio thread does not work. The original goes on playing.
      taken.add(player)
      console.warn('FenEQ cannot process this player:', error)
    }
  }

  function report(message) {
    if (message.crashed) {
      // Players of this page can sound only through the context, so they are connected past our part.
      broken = true
      for (const source of sources) source.deref()?.connect(context.destination)
    }
    port?.postMessage(message)
  }

  async function use(next) {
    settings = next
    const node = await chain?.catch(() => null)
    node?.port.postMessage(globalThis.feneqSettings(settings))
  }

  const takeAll = () => document.querySelectorAll('audio, video').forEach(take)

  function connect() {
    // The extension was updated or removed: this copy can only let the original through.
    if (!chrome.runtime?.id) return
    const mine = chrome.runtime.connect({ name: 'page' })
    port = mine
    mine.onMessage.addListener((next) => {
      void use(next)
      takeAll()
    })
    mine.onDisconnect.addListener(() => {
      if (port !== mine) return
      port = undefined
      void use(original)
      setTimeout(connect, 1000)
    })
  }

  for (const event of ['play', 'playing', 'loadeddata']) document.addEventListener(event, takeAll, true)
  // The first click on the page is what allows us to sound.
  for (const event of ['pointerup', 'keyup']) document.addEventListener(event, takeAll, true)
  document.addEventListener(
    'playing',
    ({ target }) => {
      // The page gave a player of ours a sound from another site, and now it is silent.
      if (taken.has(target) && !broken && !open(target)) report({ silenced: true })
    },
    true,
  )
  // A page kept for the "back" button is cut off without notice.
  addEventListener('pagehide', () => void use(original))
  addEventListener('pageshow', ({ persisted }) => {
    if (!persisted) return
    const old = port
    port = undefined
    old?.disconnect()
    connect()
  })
  connect()
  return true
})()
