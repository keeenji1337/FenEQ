// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
// Builds what goes to people, the extension included, and puts FenEQ-setup.exe into the root of the project,
// and beside it latest.json, where an installed FenEQ reads that there is a new version. Both go to the release.
//   npm run release
//   npm run release check      after both are there: takes them from GitHub like an installed FenEQ would
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, globSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { after, manifest } from './latest.mjs'
import { signed } from './signature.mjs'
import { flags, root, target, unnamed } from './unnamed.mjs'

const app = import.meta.dirname
const run = (args, env) => execFileSync(process.execPath, args, { cwd: app, stdio: 'inherit', env: { ...process.env, ...env } })
const { version, bundle, plugins } = JSON.parse(readFileSync(join(app, 'src-tauri/tauri.conf.json'), 'utf8'))
const setup = join(root, 'FenEQ-setup.exe'), latest = join(root, 'latest.json'), bundles = join(target, 'release/bundle')
const [endpoint] = plugins.updater.endpoints
const ask = async (url) => {
  const answer = await fetch(url)
  if (answer.ok || answer.status === 404) return answer
  throw new Error(`${url} answers ${answer.status}`)
}
if (process.argv[2] === 'check') {
  const answer = await ask(endpoint)
  if (!answer.ok) throw new Error(`${endpoint} is not there, or the repository is closed`)
  const out = await answer.json()
  if (out.version !== version) throw new Error(`version ${out.version} is out, and this one is ${version}`)
  const { url, signature } = out.platforms['windows-x86_64']
  const installer = await ask(url)
  if (!installer.ok) throw new Error(`${url} is not there`)
  signed(Buffer.from(await installer.arrayBuffer()), signature, plugins.updater.pubkey, version)
  console.log(`Version ${version} is out, and installed copies will take it.`)
  process.exit()
}
// Whoever has it can put a new version on every computer with FenEQ, so it is never a part of the project.
const key = join(homedir(), '.tauri/feneq.key')
if (!existsSync(key)) throw new Error(`${key} is needed to sign the installer`)
// Everybody who has this version already would not be told about it.
const answer = await ask(endpoint)
if (answer.ok) {
  const { version: out } = await answer.json()
  if (!after(version, out)) throw new Error(`version ${out} is out already, and this one is ${version}`)
} else console.warn('Nothing is out yet, or the repository is closed: installed copies will not find this version.')
// Whatever goes wrong, an installer of an earlier version must not be taken for this one.
for (const old of [setup, latest, bundles]) rmSync(old, { recursive: true, force: true })

run(['node_modules/vitest/vitest.mjs', 'run', 'test/credits.test.js', 'test/unnamed.test.js'])
run(['licenses.mjs'])
run(['node_modules/@tauri-apps/cli/tauri.js', 'build', '--config', '{"bundle":{"createUpdaterArtifacts":true}}'], { TAURI_SIGNING_PRIVATE_KEY: readFileSync(key, 'utf8'), TAURI_SIGNING_PRIVATE_KEY_PASSWORD: '', CARGO_TARGET_DIR: target, CARGO_ENCODED_RUSTFLAGS: ['-Clink-arg=/PDBALTPATH:%_PDB%', ...flags].join('\x1f') })

const packed = Object.keys(bundle.resources).flatMap((pattern) => globSync(join(app, 'src-tauri', pattern).replaceAll('\\', '/')))
const page = globSync('dist/**/*', { cwd: app }).map((file) => join(app, file)).filter((file) => statSync(file).isFile())
if (!packed.length || !page.length) throw new Error('nothing to look through')
for (const file of [join(target, 'release/feneq.exe'), ...packed, ...page]) unnamed(file)
// The core of the extension is new, and it is the one that is packed.
run(['node_modules/vitest/vitest.mjs', 'run'])
const made = join(bundles, `nsis/FenEQ_${version}_x64-setup.exe`)
const signature = readFileSync(`${made}.sig`, 'utf8').trim()
signed(readFileSync(made), signature, plugins.updater.pubkey, version)
copyFileSync(made, setup)
writeFileSync(latest, JSON.stringify(manifest(endpoint, version, signature), null, 2))
console.log(`Both files go to the release with the tag v${version}, exactly so:\n${setup}\n${latest}`)
