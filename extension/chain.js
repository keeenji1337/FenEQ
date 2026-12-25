// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
// Shared by pages (content.js) and by captured tabs (offscreen.js).

globalThis.feneqChain ??= (() => {
  let core
  const compile = async () => WebAssembly.compile(await (await fetch(chrome.runtime.getURL('core.wasm'))).arrayBuffer())

  /** A context that was sounding stops when the sound device fails, and does not start again by itself. */
  async function revive(context) {
    while (context.state !== 'running' && context.state !== 'closed') {
      await new Promise((done) => setTimeout(done, 1000))
      // May neither succeed nor fail until there is a device again.
      context.resume().catch(() => {})
    }
  }

  /**
   * A processing node connected to the speakers. Resolves once it is ready to take sound over, fails if
   * the audio thread refuses to work. `report` gets { level, loudest } about ten times a second,
   * { picture, rate } while watched, { refused } for settings the core does not understand, and
   * { crashed } if it stops for good: whatever is connected to it is silent then.
   */
  return async (context, report) => {
    core ??= compile()
    const [module] = await Promise.all([core, context.audioWorklet.addModule(chrome.runtime.getURL('worklet.js'))])
    const node = new AudioWorkletNode(context, 'feneq', {
      // The browser mixes films with six channels down to two; otherwise their voices would be lost.
      channelCount: 2,
      channelCountMode: 'explicit',
      outputChannelCount: [2],
      processorOptions: { module },
    })
    await new Promise((/** @type {(value?: unknown) => void} */ ready, fail) => {
      node.onprocessorerror = () => {
        fail(new Error('the audio thread has stopped'))
        report({ crashed: true })
      }
      node.port.onmessage = ({ data }) => {
        if (data.ready) ready()
        else if (data.picture) report({ rate: data.rate, picture: btoa(String.fromCharCode(...new Uint8Array(data.picture.buffer))) })
        else report(data)
      }
    })
    context.addEventListener('statechange', () => context.state !== 'running' && void revive(context))
    node.connect(context.destination)
    return node
  }
})()

/** Settings travel to the audio thread as plain ASCII: it has no TextEncoder. */
globalThis.feneqSettings ??= ({ sound, bypass, watched }) => ({ sound: sound && JSON.stringify(sound), bypass, watched })
