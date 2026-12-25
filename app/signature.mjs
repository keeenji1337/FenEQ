// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
// An installed FenEQ takes a new version only with our signature. Better to find out here that it will not.
import { createHash, createPublicKey, verify } from 'node:crypto'

/** Both the key and the signature are a small text file in base64: comments, and in between base64 once more. */
const lines = (text) => Buffer.from(text, 'base64').toString().split('\n')
const bytes = (line) => Buffer.from(line ?? '', 'base64')
/** What comes before the 32 bytes of an Ed25519 key in the usual format. */
const HEAD = Buffer.from('302a300506032b6570032100', 'hex')

/** Throws unless `signature` was made for this file and this version with the key an installed program knows. */
export function signed(file, signature, key, version) {
  const [, about, comment, whole] = lines(signature)
  const [known, made] = [bytes(lines(key)[1]), bytes(about)]
  if (known.length !== 42 || made.length !== 74) throw new Error('this is not a key and a signature')
  if (!known.subarray(2, 10).equals(made.subarray(2, 10))) throw new Error('signed with another key: no installed FenEQ would take it')
  const open = createPublicKey({ key: Buffer.concat([HEAD, known.subarray(10)]), format: 'der', type: 'spki' })
  const what = made.subarray(0, 2).toString() === 'ED' ? createHash('blake2b512').update(file).digest() : file
  if (!verify(null, what, open, made.subarray(10))) throw new Error('the signature is of another file')
  const said = (comment ?? '').replace(/^trusted comment: /, '')
  if (!verify(null, Buffer.concat([made.subarray(10), Buffer.from(said)]), open, bytes(whole))) throw new Error('the comment of the signature was changed')
  if (!said.split('\t').includes(`version:${version}`)) throw new Error(`the signature is not for version ${version}: ${said}`)
}
