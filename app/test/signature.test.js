// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { expect, it } from 'vitest'
import { signed } from '../signature.mjs'

const base64 = (...parts) => Buffer.concat(parts.map((part) => Buffer.from(part))).toString('base64')
/** A key and its signatures the way Tauri writes them. */
function signer(id = '12345678') {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const key = base64(`untrusted comment: public key\n${base64('Ed', id, publicKey.export({ format: 'der', type: 'spki' }).subarray(12))}\n`)
  const by = (file, comment) => {
    const made = sign(null, createHash('blake2b512').update(file).digest(), privateKey)
    return { made, comment, whole: sign(null, Buffer.concat([made, Buffer.from(comment)]), privateKey) }
  }
  const write = ({ made, comment, whole }) => base64(`untrusted comment: signature\n${base64('ED', id, made)}\ntrusted comment: ${comment}\n${base64(whole)}\n`)
  return { key, by, write }
}
const file = Buffer.from('installer')
const about = 'timestamp:1\tfile:FenEQ-setup.exe\tversion:1.2.3'

it('takes what an installed program would take', () => {
  const { key, by, write } = signer()
  expect(() => signed(file, write(by(file, about)), key, '1.2.3')).not.toThrow()
})

it('refuses whatever an installed program would refuse', () => {
  const { key, by, write } = signer()
  const good = by(file, about)
  expect(() => signed(Buffer.from('another'), write(good), key, '1.2.3')).toThrow('of another file')
  expect(() => signed(file, write(good), key, '1.2.4')).toThrow('not for version 1.2.4')
  expect(() => signed(file, write(good), key, '1.2')).toThrow('not for version 1.2')
  expect(() => signed(file, write(by(file, 'timestamp:1')), key, '1.2.3')).toThrow('not for version')
  expect(() => signed(file, write({ ...good, comment: about.replace('1.2.3', '9.9.9') }), key, '9.9.9')).toThrow('comment of the signature was changed')
  expect(() => signed(file, write(good), signer('87654321').key, '1.2.3')).toThrow('another key')
  // The same number of the key, and still not the same key.
  expect(() => signed(file, write(good), signer().key, '1.2.3')).toThrow('of another file')
  for (const broken of ['', 'x', base64('one line')]) expect(() => signed(file, broken, key, '1.2.3')).toThrow('not a key and a signature')
})
