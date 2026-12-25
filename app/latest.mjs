// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
// The small file where an installed FenEQ reads that there is a new version.

/** `endpoint` is where the file itself will be: beside the installer in the last release. */
export function manifest(endpoint, version, signature) {
  const url = endpoint.replace(/latest\/download\/latest\.json$/, `download/v${version}/FenEQ-setup.exe`)
  if (url === endpoint) throw new Error(`no place for the installer follows from ${endpoint}`)
  return { version, pub_date: new Date().toISOString(), platforms: { 'windows-x86_64': { signature, url } } }
}

/** Does `version` come after `other`? */
export const after = (version, other) => version.localeCompare(other, 'en', { numeric: true }) > 0
