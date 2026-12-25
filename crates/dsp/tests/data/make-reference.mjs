// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
// Regenerates the Web Audio reference: node make-reference.mjs <path to chrome.exe>
// Runs ten bands with a lot of bass through a real OfflineAudioContext.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const profile = mkdtempSync(join(tmpdir(), 'fnq-'));
const port = 9400 + Math.floor(Math.random() * 400);
const chrome = spawn(process.argv[2], ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--no-first-run', '--mute-audio', 'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const page = `(async () => {
  const n = 16384, rate = 44100, ctx = new OfflineAudioContext(1, n, rate), buffer = ctx.createBuffer(1, n, rate), x = buffer.getChannelData(0);
  let seed = 1; for (let i = 0; i < n; i++) { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; x[i] = (seed / 4294967296 - 0.5) * 0.5; }
  const input = x.slice(), source = new AudioBufferSourceNode(ctx, { buffer }); let node = source;
  for (const [type, frequency, gain] of [['lowshelf', 91, 29.7], ['peaking', 20, -1.3], ['peaking', 64, 5.1], ['peaking', 114, -4.5], ['peaking', 179, 6.5], ['peaking', 584, -4.9], ['peaking', 1273, 6.9], ['peaking', 1676, -3.9], ['peaking', 3782, -3.3], ['highshelf', 15958, 18.4]]) node = node.connect(new BiquadFilterNode(ctx, { type, frequency, gain, Q: Math.fround(0.7071) }));
  node.connect(ctx.destination); source.start(); const out = (await ctx.startRendering()).getChannelData(0);
  const pack = (a) => { let s = ''; for (const b of new Uint8Array(a.buffer, a.byteOffset, a.byteLength)) s += String.fromCharCode(b); return btoa(s); };
  return [pack(input), pack(out)];
})()`;
const guard = setTimeout(() => { chrome.kill(); process.exit(2); }, 25000);
try {
  let target;
  for (let i = 0; i < 100 && !target; i++) { try { target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === 'page'); } catch { await sleep(100); } }
  const ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise((r) => (ws.onopen = r));
  const reply = new Promise((r) => (ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id === 1) r(d.result); }));
  ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: page, awaitPromise: true, returnByValue: true } }));
  const [input, output] = (await reply).result.value;
  writeFileSync(join(here, 'reference-input.f32'), Buffer.from(input, 'base64')); writeFileSync(join(here, 'reference-output.f32'), Buffer.from(output, 'base64'));
  ws.send(JSON.stringify({ id: 2, method: 'Browser.close' })); await sleep(500); ws.close(); console.log('written');
} finally { clearTimeout(guard); chrome.kill(); try { rmSync(profile, { recursive: true, force: true }); } catch {} }
