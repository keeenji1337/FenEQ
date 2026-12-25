// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
// The audio thread of a page. The sound core is the same Rust code as in the program.

const BLOCKS_PER_REPORT = 32
const PICTURE = 1470

registerProcessor(
  'feneq',
  class extends AudioWorkletProcessor {
    constructor({ processorOptions }) {
      super()
      this.core = new WebAssembly.Instance(processorOptions.module).exports
      this.core.start(sampleRate)
      this.blocks = 0
      this.level = 0
      this.loudest = 0
      this.watched = false
      this.picture = new Int16Array(PICTURE)
      this.drawn = 0
      this.port.onmessage = ({ data }) => this.set(data)
      this.port.postMessage({ ready: true })
    }

    /** `sound` is null while the original should be heard. */
    set({ sound, bypass, watched }) {
      this.watched = watched
      if (sound !== null) {
        const json = Uint8Array.from(sound, (c) => c.charCodeAt(0))
        new Uint8Array(this.core.memory.buffer, this.core.text(), json.length).set(json)
        if (this.core.apply(json.length) !== 1) this.port.postMessage({ refused: true })
      }
      this.core.bypass(sound === null || bypass ? 1 : 0)
    }

    process([input], [output]) {
      const [left, right] = output
      const count = left.length
      // Made anew each time: taking settings may move the memory, and an old view would be dead.
      const frames = new Float32Array(this.core.memory.buffer, this.core.frames(), count * 2)
      const a = input[0]
      const b = input[1] ?? a
      for (let i = 0; i < count; i++) {
        const l = a ? a[i] : 0
        const r = b ? b[i] : 0
        frames[2 * i] = l
        frames[2 * i + 1] = r
        this.level = Math.max(this.level, Math.abs(l), Math.abs(r))
      }
      this.loudest = Math.max(this.loudest, this.core.process(count))
      for (let i = 0; i < count; i++) {
        left[i] = frames[2 * i]
        right[i] = frames[2 * i + 1]
      }
      if (this.watched) this.draw(left, right)
      if (++this.blocks % BLOCKS_PER_REPORT === 0) {
        this.port.postMessage({ level: this.level, loudest: this.loudest })
        this.level = 0
        this.loudest = 0
      }
      return true
    }

    draw(left, right) {
      for (let i = 0; i < left.length; i++) {
        this.picture[this.drawn++] = Math.max(-1, Math.min(1, (left[i] + right[i]) / 2)) * 32767
        if (this.drawn === PICTURE) {
          this.port.postMessage({ picture: this.picture.slice(), rate: sampleRate })
          this.drawn = 0
        }
      }
    }
  },
)
