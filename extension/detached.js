// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
// Runs among the page's own scripts. Many music sites play through an element that is not on the page,
// where content.js cannot find it. While such an element plays, it lies on a hidden shelf on the page.

if (!globalThis.__feneqDetached) {
  Object.defineProperty(globalThis, '__feneqDetached', { value: true })
  const shelf = document.createElement('div')
  shelf.hidden = true
  const { play } = HTMLMediaElement.prototype
  HTMLMediaElement.prototype.play = function () {
    if (!this.isConnected && document.documentElement) {
      if (!shelf.isConnected) document.documentElement.append(shelf)
      shelf.append(this)
      const leave = () => {
        if (!this.paused && this.parentNode === shelf) return
        // The page may have put it somewhere itself.
        if (this.parentNode === shelf) this.remove()
        this.removeEventListener('pause', leave)
      }
      this.addEventListener('pause', leave)
    }
    return play.apply(this, arguments)
  }
}
