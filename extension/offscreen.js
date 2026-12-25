// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
// Plays tabs whose players cannot be processed on the page itself: protected ones, games, radio.

const original = { sound: null, bypass: false, watched: false }
/** By the number of the tab. */
const nodes = new Map()
/** What each tab should sound like, also while its capture is still being opened. */
const wanted = new Map()
let port

const settle = (tab) => nodes.get(tab)?.port.postMessage(globalThis.feneqSettings(wanted.get(tab) ?? original))
const say = (message) => port?.postMessage(message)

function connect() {
  port = chrome.runtime.connect({ name: 'offscreen' })
  port.postMessage({ have: [...nodes.keys()] })
  port.onMessage.addListener(obey)
  port.onDisconnect.addListener(() => {
    port = undefined
    // Nobody is there to say what to do, so the original plays.
    wanted.clear()
    for (const tab of nodes.keys()) settle(tab)
    setTimeout(connect, 1000)
  })
}

async function obey({ tab, stream, settings }) {
  wanted.set(tab, settings)
  if (stream) {
    try {
      await capture(tab, stream)
    } catch (error) {
      wanted.delete(tab)
      return say({ tab, failed: String(error) })
    }
  }
  settle(tab)
}

async function capture(tab, id) {
  const context = new AudioContext()
  try {
    let release = () => {}
    // Everything is opened before the tab is taken over: from then on it can be heard only through us.
    const node = await globalThis.feneqChain(context, (report) => {
      say({ tab, ...report })
      if (report.crashed) release()
    })
    if (context.state !== 'running') throw new Error(`the sound output is ${context.state}`)
    // @ts-ignore: "mandatory" is how Chrome names a captured tab.
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: id } } })
    const [track] = stream.getAudioTracks()
    release = () => {
      // The tab gets its own sound back.
      track.stop()
      nodes.delete(tab)
      wanted.delete(tab)
      void context.close()
      say({ tab, ended: true })
    }
    track.onended = release
    context.createMediaStreamSource(stream).connect(node)
    nodes.set(tab, node)
  } catch (error) {
    void context.close()
    throw error
  }
}

connect()
