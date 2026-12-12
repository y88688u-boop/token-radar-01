#!/usr/bin/env node
// Regenerate screenshots/ from a built out/ dashboard via headless Chromium.
// Uses the DevTools protocol over --remote-debugging-pipe (no dependencies),
// which also works with sandboxed Chromium builds that have no network.
// Usage: node scripts/screenshot.mjs [out-dir]
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const outDir = resolve(root, process.argv[2] || 'out');
const chrome = process.env.CHROME || '/opt/hatch/bin/hatch-chromium-sandbox';
const profile = join(root, '.chrome-profile');
mkdirSync(profile, { recursive: true });
mkdirSync(join(root, 'screenshots'), { recursive: true });

const child = spawn(chrome, [
  '--headless', '--disable-gpu', '--no-sandbox', '--disable-dev-shm-usage',
  '--hide-scrollbars', `--user-data-dir=${profile}`,
  '--remote-debugging-pipe', 'about:blank',
], {
  env: { ...process.env, PATH: `/opt/meta-chromium:${process.env.PATH}` },
  stdio: ['ignore', 'pipe', 'pipe', 'pipe', 'pipe'],
});
child.stderr.on('data', () => {});

let nextId = 1;
const pending = new Map();
let buffer = '';
child.stdio[4].setEncoding('utf8');
child.stdio[4].on('data', (chunk) => {
  buffer += chunk;
  let at;
  while ((at = buffer.indexOf('\0')) >= 0) {
    const raw = buffer.slice(0, at);
    buffer = buffer.slice(at + 1);
    if (!raw.trim()) continue;
    const msg = JSON.parse(raw);
    if (msg.id && pending.has(msg.id)) {
      const { resolve: ok, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(JSON.stringify(msg.error)));
      else ok(msg.result);
    }
  }
});
function send(method, params = {}, sessionId) {
  const id = nextId++;
  const msg = { id, method, params, ...(sessionId ? { sessionId } : {}) };
  child.stdio[3].write(JSON.stringify(msg) + '\0');
  return new Promise((resolvePromise, reject) => {
    pending.set(id, { resolve: resolvePromise, reject });
    setTimeout(() => reject(new Error(`CDP timeout: ${method}`)), 30000);
  });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const shots = [
  ['1-board.png', ''],
  ['2-detail.png', '?detail=steakhouse-financial'],
  ['3-filtered.png', '?cat=RWA'],
];

try {
  const { targetInfos } = await send('Target.getTargets');
  const page = targetInfos.find((t) => t.type === 'page');
  if (!page) throw new Error('no page target');
  const { sessionId } = await send('Target.attachToTarget', { targetId: page.targetId, flatten: true });
  await send('Page.enable', {}, sessionId);
  await send('Emulation.setDeviceMetricsOverride',
    { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false }, sessionId);
  for (const [name, query] of shots) {
    const url = `file://${join(outDir, 'dashboard', 'index.html')}${query}`;
    await send('Page.navigate', { url }, sessionId);
    await sleep(1800);
    const { data } = await send('Page.captureScreenshot', { format: 'png' }, sessionId);
    const file = join(root, 'screenshots', name);
    writeFileSync(file, Buffer.from(data, 'base64'));
    console.log(`screenshots/${name} ${Math.round(Buffer.from(data, 'base64').length / 1024)} KiB`);
  }
} finally {
  child.kill('SIGKILL');
}
if (!existsSync(join(root, 'screenshots', '1-board.png'))) process.exit(1);
