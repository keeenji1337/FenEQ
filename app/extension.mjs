// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
// Builds the sound core of the extension. It lies in the repository, so it must not tell who has built it.
//   npm run extension
import { execFileSync } from 'node:child_process'
import { copyFileSync } from 'node:fs'
import { join } from 'node:path'
import { flags, root, target, unnamed } from './unnamed.mjs'

const env = { ...process.env, CARGO_TARGET_DIR: target, CARGO_ENCODED_RUSTFLAGS: flags.join('\x1f') }
execFileSync('cargo', ['build', '-p', 'feneq-web', '--target', 'wasm32-unknown-unknown', '--profile', 'web', '--locked'], { cwd: root, stdio: 'inherit', env })
const core = join(target, 'wasm32-unknown-unknown/web/feneq_web.wasm')
unnamed(core)
copyFileSync(core, join(root, 'extension/core.wasm'))
