// Token Radar — entry program (Node 22+, standard library only).
//
// Reads the frozen DefiLlama snapshot (/input/snapshot.json in the grader,
// or --input <file|dir> locally), builds the comps-calibrated board with
// lib/model.ts, and writes to /output (or MAKEFUN_OUTPUT_DIR / --output):
//   board.json    ranked rows: implied value, launch probability, expected
//                 value, range, confidence, farm plan, plus the model's
//                 leave-one-out validation over live peers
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
  method: 'implied = geometric ensemble of two peer-fitted models: comps (TVL x category median mcap/TVL, log-shrunk to global, x capture x scale x momentum x maturity x breadth) at weight 0.4 and log-log regression (anchor x (TVL/$100M)^beta x shrunk category factor x capture/momentum/age adjustments) at weight 0.6; bear/bull = implied x quartiles of the ensemble leave-one-out residuals; launch_probability = sigmoid(category token-record base rate shrunk to global, discounted for not having launched yet, + age/TVL/momentum/breadth logit terms) — an estimate over ~24 months, not a promise; expected_value = probability x implied, ev_rank ranks by it',
  calibration: radar.calibration,
  regression: radar.regression,
  base_rates: radar.base_rates,
  validation: radar.validation,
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
  `(range $${top.value_low_usd.toLocaleString('en-US')}-$${top.value_high_usd.toLocaleString('en-US')}, confidence ${top.confidence}, ` +
  `launch probability ${(top.launch_probability * 100).toFixed(0)}%, expected $${top.expected_value_usd.toLocaleString('en-US')})\n` +
  `token radar: leave-one-out validation over ${radar.validation.peers} live peers: median |log10 error| ` +
  `${radar.validation.median_abs_log10_error}, within 3x ${radar.validation.within_3x_pct}%, ` +
  `bear-bull coverage ${radar.validation.bear_bull_coverage_pct}%\n` +
  `token radar: wrote board.json, data.js, dashboard/ (${dash.length} files), screenshots/ (${shots.length}) and dossier.json to ${out}\n`,
);
