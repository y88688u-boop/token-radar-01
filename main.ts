// Token Radar — entry program (Node 22+, standard library only).
//
// Reads the frozen DefiLlama snapshot (/input/snapshot.json in the grader,
// or --input <file|dir> locally), builds the comps-calibrated board with
// lib/model.ts, and writes to /output (or MAKEFUN_OUTPUT_DIR / --output):
//   board.json    ranked rows: implied value, range, confidence, farm plan
//   data.js       the same radar data for the static dashboard (no fetch)
//   dashboard/    index.html + app.css + app.js, renders with no network
//   screenshots/  board, detail and filtered views of the dashboard
//   dossier.json  buildDossier from vendor/makefun-board.ts, written last
//
// Local run:  mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input ../token-radar-01-kit/input/snapshot.json

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { boardIssue, buildRadar, dataScript, parseSnapshot } from './lib/model.ts';
import { buildDossier } from './vendor/makefun-board.ts';

const here = fileURLToPath(new URL('.', import.meta.url));

function arg(name: string, fallback: string): string {
  const at = process.argv.indexOf(`--${name}`);
  if (at >= 0 && at + 1 < process.argv.length) return process.argv[at + 1]!;
  const eq = process.argv.find((a) => a.startsWith(`--${name}=`));
  return eq === undefined ? fallback : eq.slice(name.length + 3);
}

const inputArg = arg('input', '/input');
const inputFile = inputArg.endsWith('.json') ? inputArg : join(inputArg, 'snapshot.json');
if (!existsSync(inputFile)) {
  process.stderr.write(`token radar: no snapshot at ${inputFile} (pass --input <snapshot.json|directory>)\n`);
  process.exit(2);
}
const out = arg('output', process.env.MAKEFUN_OUTPUT_DIR ?? '/output');

const snapshot = parseSnapshot(readFileSync(inputFile, 'utf8'));
const { board, radar } = buildRadar(snapshot);
const issue = boardIssue(board, snapshot);
if (issue !== null) {
  process.stderr.write(`token radar: board failed self-check: ${issue}\n`);
  process.exit(1);
}

mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'board.json'), `${JSON.stringify({
  model_version: radar.model_version,
  as_of: radar.as_of,
  method: 'implied = TVL x category comp multiple (live-peer median mcap/TVL, log-shrunk to global) x scale x momentum x maturity x breadth',
  calibration: radar.calibration,
  rows: board,
}, null, 1)}\n`);
writeFileSync(join(out, 'data.js'), dataScript(radar));

function copyFiles(from: string, to: string): string[] {
  if (!existsSync(from)) return [];
  mkdirSync(to, { recursive: true });
  const copied: string[] = [];
  for (const name of readdirSync(from).sort()) {
    if (name.startsWith('.')) continue;
    const path = join(from, name);
    if (!statSync(path).isFile()) continue;
    copyFileSync(path, join(to, name));
    copied.push(name);
  }
  return copied;
}

const dash = copyFiles(join(here, 'dashboard'), join(out, 'dashboard'));
let shots = copyFiles(join(here, 'screenshots'), join(out, 'screenshots'));
if (shots.length < 3 && existsSync(join(here, 'dossier.json'))) {
  // The shipped dossier carries the same three screenshots as base64; restore
  // them when the repository copy has no binary images of its own.
  const shipped = JSON.parse(readFileSync(join(here, 'dossier.json'), 'utf8')) as {
    images?: { name: string; base64: string }[];
  };
  mkdirSync(join(out, 'screenshots'), { recursive: true });
  for (const image of shipped.images ?? []) {
    if (!/^[A-Za-z0-9_][A-Za-z0-9._-]*\.(png|jpg|jpeg)$/.test(image.name)) continue;
    writeFileSync(join(out, 'screenshots', image.name), Buffer.from(image.base64, 'base64'));
    if (!shots.includes(image.name)) shots.push(image.name);
  }
  shots = shots.sort();
}
if (shots.length < 3) {
  process.stderr.write(`token radar: screenshots/ holds ${shots.length} images, needs 3 (board, detail, filtered)\n`);
  process.exit(1);
}

// Dossier last: the scorer rebuilds it from /output and compares bytes.
writeFileSync(join(out, 'dossier.json'), buildDossier(out, {
  text_max_bytes: 65_536,
  screenshots: { max: 4, max_bytes: 524_288 },
  dashboard: { max_files: 400, max_bytes: 4_194_304 },
}));

const top = board[0]!;
process.stdout.write(
  `token radar: ${snapshot.protocols.length} protocols, ${snapshot.watchlist.length} watchlist, ` +
  `${board.length} board rows, peers=${radar.calibration.peer_count}, global median mcap/TVL=${radar.calibration.global_median}\n` +
  `token radar: #1 ${top.name} implied $${top.implied_value_usd.toLocaleString('en-US')} ` +
  `(range $${top.value_low_usd.toLocaleString('en-US')}-$${top.value_high_usd.toLocaleString('en-US')}, confidence ${top.confidence})\n` +
  `token radar: wrote board.json, data.js, dashboard/ (${dash.length} files), screenshots/ (${shots.length}) and dossier.json to ${out}\n`,
);
