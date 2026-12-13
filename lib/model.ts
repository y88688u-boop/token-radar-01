// Token Radar model v3 — comps-calibrated implied launch value, an explicit
// launch-probability estimate, and out-of-sample validation of the pricing.
//
// Idea: a pre-token protocol's launch value is estimated the way an analyst
// would price it from listed peers, using only the frozen snapshot. v3 adds:
//   * launch_probability — a transparent logit score (category base rate of
//     already recording a token, shrunk to the global rate and discounted
//     because board members have not launched yet, plus age / TVL / momentum
//     / chain-breadth terms). It is an estimate over a ~24-month horizon,
//     never a promise; expected_value = probability x implied value, and
//     ev_rank ranks by that probability-weighted value.
//   * validation — leave-one-out over the live peers: each peer is priced by
//     a calibration that never saw it, and the errors are reported next to a
//     naive global-median baseline, so readers can judge the model honestly.
//   * farm plans generated from category + protocol features (momentum,
//     age, chain spread, probability) instead of one template.
//
//   implied = TVL x compMultiple(category) x scale x momentum x maturity x breadth
//
// compMultiple is calibrated at runtime from protocols whose token already
// trades (mcap > 0, TVL >= $10M, excluding CEX / bridge / liquid-staking
// products whose TVL is not the token's to capture): the category median
// mcap/TVL, shrunk toward the global median by sample size in log space,
// clipped to [0.03, 1.20]. Categories whose TVL is mostly third-party
// curated assets (allocators, curators) therefore price far below raw TVL,
// while fee-owning categories (DEXs, lending, derivatives) price higher.
// Bear/bull values reuse the same formula with quartile multiples.
//
//   scale    = clamp((100M / TVL)^0.08, 0.78, 1.25)   big TVL, lower multiple
//   momentum = 1 + 0.35 * tanh(change_7d / 25)        bounded, missing = 0.97
//   maturity = 0.72 + 0.28 * (1 - exp(-age_days/540)) survival without a token
//   breadth  = min(1.12, 1 + 0.03 * log2(chains))     distribution surface
//
// The board ranks every protocol that records no token and passes the same
// product screen the watchlist uses (not wrapped / staked / bridged / CEX /
// versioned pools), so the 40-protocol watchlist is a floor, not a ceiling.
// "Records no token" is DefiLlama's record, not proof a token cannot exist.

export interface SnapshotProtocol {
  slug: string; name: string; category: string | null; chains: string[];
  tvl_usd: number; change_7d: number | null; mcap_usd: number | null;
  listed_at: string | null; gecko_id: string | null; symbol: string | null;
}
export interface Snapshot {
  as_of: string; source: string; floor_usd: number;
  protocols: SnapshotProtocol[]; watchlist: string[];
}

const DAY_MS = 86_400_000;
const EXCLUDED_CATEGORIES = new Set([
  'Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX',
]);
const EXCHANGE_PREFIXES = ['Binance', 'Coinbase', 'Bybit', 'Kraken', 'Bitget', 'OKX', 'Bitfinex', 'Gemini'];
const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;

export const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
const round4 = (n: number) => Math.round(n * 1e4) / 1e4;

export function recordsNoToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}
/** The watchlist product screen, applied to the whole universe. */
export function passesProductScreen(p: SnapshotProtocol): boolean {
  if (!recordsNoToken(p)) return false;
  if (p.category !== null && EXCLUDED_CATEGORIES.has(p.category)) return false;
  if (VERSIONED.test(p.name) || WRAPPED_WORD.test(p.name)) return false;
  if (EXCHANGE_PREFIXES.some((x) => p.name.startsWith(x))) return false;
  return true;
}
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (!listedAt) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`), b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

// ---------- calibration from live-token peers ----------
export interface CategoryComp { category: string; n: number; median: number; multiple: number; bear: number; bull: number }
export interface Calibration {
  peer_count: number; global_median: number; global_p25: number; global_p75: number;
  categories: CategoryComp[];
}
function quantile(sorted: number[], q: number): number {
  if (!sorted.length) return 0;
  const i = clamp(Math.floor(q * sorted.length), 0, sorted.length - 1);
  return sorted[i]!;
}
const median = (v: number[]) => quantile([...v].sort((a, b) => a - b), 0.5);
/** Log-space shrinkage of a category statistic toward the global one. */
function shrink(catStat: number, globalStat: number, n: number): number {
  if (n === 0 || catStat <= 0) return globalStat;
  return Math.exp((n * Math.log(catStat) + 4 * Math.log(globalStat)) / (n + 4));
}
/** Live-token peers whose mcap/TVL calibrates the multiples. */
export function peersOf(snapshot: Snapshot): SnapshotProtocol[] {
  return snapshot.protocols.filter(
    (p) => (p.mcap_usd ?? 0) > 0 && p.tvl_usd >= 10_000_000 &&
      !(p.category !== null && EXCLUDED_CATEGORIES.has(p.category)),
  );
}
export function calibrate(snapshot: Snapshot): Calibration {
  return calibrateFromPeers(peersOf(snapshot));
}
function calibrateFromPeers(peers: SnapshotProtocol[]): Calibration {
  const ratio = (p: SnapshotProtocol) => clamp(p.mcap_usd! / p.tvl_usd, 0.005, 3);
  const all = peers.map(ratio).sort((a, b) => a - b);
  const gMed = median(all), gP25 = quantile(all, 0.25), gP75 = quantile(all, 0.75);
  const byCat = new Map<string, number[]>();
  for (const p of peers) {
    const key = p.category ?? 'Uncategorised';
    byCat.set(key, [...(byCat.get(key) ?? []), ratio(p)]);
  }
  const categories: CategoryComp[] = [...byCat.entries()].map(([category, v]) => {
    const s = [...v].sort((a, b) => a - b);
    const multiple = clamp(shrink(median(v), gMed, v.length), 0.03, 1.2);
    return {
      category, n: v.length, median: round4(median(v)),
      multiple: round4(multiple),
      // Quartile multiples, capped relative to base so thin categories
      // do not produce absurd ranges.
      bear: round4(clamp(shrink(quantile(s, 0.25), gP25, v.length), multiple * 0.3, multiple * 0.85)),
      bull: round4(clamp(shrink(quantile(s, 0.75), gP75, v.length), multiple * 1.25, multiple * 2.2)),
    };
  }).sort((a, b) => b.n - a.n || a.category.localeCompare(b.category));
  return {
    peer_count: peers.length, global_median: round4(gMed),
    global_p25: round4(gP25), global_p75: round4(gP75), categories,
  };
}
function compFor(cal: Calibration, category: string | null): CategoryComp {
  const found = cal.categories.find((c) => c.category === (category ?? 'Uncategorised'));
  if (found) return found;
  const multiple = clamp(cal.global_median, 0.03, 1.2);
  return {
    category: category ?? 'Uncategorised', n: 0, median: cal.global_median,
    multiple: round4(multiple),
    bear: round4(clamp(cal.global_p25, multiple * 0.3, multiple * 0.85)),
    bull: round4(clamp(cal.global_p75, multiple * 1.25, multiple * 2.2)),
  };
}

// ---------- scoring ----------
export interface Factors { multiple: number; capture: number; scale: number; momentum: number; maturity: number; breadth: number }
/** TVL-quality haircut where the assets sit in third-party venues and only
 *  fees or points accrue to the protocol itself (curators above all). */
const CAPTURE: Record<string, number> = { 'Risk Curators': 0.5, 'Liquidity Manager': 0.7, 'Yield Aggregator': 0.85 };
export function factorsFor(p: SnapshotProtocol, asOf: string, comp: CategoryComp): Factors {
  const age = ageDays(asOf, p.listed_at);
  return {
    multiple: comp.multiple,
    capture: CAPTURE[p.category ?? ''] ?? 1,
    scale: round4(clamp(Math.pow(100_000_000 / Math.max(p.tvl_usd, 1), 0.08), 0.78, 1.25)),
    momentum: round4(p.change_7d === null ? 0.97 : 1 + 0.35 * Math.tanh(p.change_7d / 25)),
    maturity: round4(age === null ? 0.86 : 0.72 + 0.28 * (1 - Math.exp(-age / 540))),
    breadth: round4(Math.min(1.12, 1 + 0.03 * Math.log2(Math.max(1, p.chains.length)))),
  };
}
const valueWith = (p: SnapshotProtocol, f: Factors, multiple: number) =>
  Math.max(1, Math.round(p.tvl_usd * multiple * f.capture * f.scale * f.momentum * f.maturity * f.breadth));

// ---------- second model: log-log regression on the same peers (v4) ----------
// The comps model assumes value scales linearly with TVL at a category
// multiple. The live peers say otherwise: log10(mcap) on log10(TVL) fits a
// slope well under 1 (big TVL is worth less per dollar), so a second model
// regresses log mcap on log TVL with a shrunk category offset, after removing
// the same capture / momentum / age adjustments the comps model applies.
// The board value is the geometric ensemble of the two models; the weight
// below was chosen on leave-one-out error, not on the board it produces
// (see validateModel: ensemble vs comps-only vs naive baseline).
export const REGRESSION_WEIGHT = 0.6;
export interface Regression {
  anchor_usd: number; beta: number;
  category_factor: Record<string, number>;
}
const MOMENTUM_LOG = 0.10; // log10 value per unit tanh(change_7d / 25)
const AGE_LOG = 0.20;      // log10 value across the maturity curve
function logAdjustments(p: SnapshotProtocol, asOf: string): number {
  const age = ageDays(asOf, p.listed_at);
  let adj = Math.log10(CAPTURE[p.category ?? ''] ?? 1);
  if (p.change_7d !== null) adj += MOMENTUM_LOG * Math.tanh(p.change_7d / 25);
  if (age !== null) adj += AGE_LOG * ((1 - Math.exp(-age / 540)) - 0.7);
  return adj;
}
export function fitRegression(peers: SnapshotProtocol[], asOf: string): Regression {
  const xs = peers.map((p) => Math.log10(Math.max(p.tvl_usd, 1) / 100_000_000));
  const ys = peers.map((p) => Math.log10(Math.max(p.mcap_usd ?? 1, 1)) - logAdjustments(p, asOf));
  const mx = xs.reduce((a, x) => a + x, 0) / xs.length;
  const my = ys.reduce((a, y) => a + y, 0) / ys.length;
  const beta = xs.reduce((a, x, i) => a + (x - mx) * (ys[i]! - my), 0) /
    Math.max(1e-9, xs.reduce((a, x) => a + (x - mx) ** 2, 0));
  const intercept = my - beta * mx;
  // Category offset = mean residual, shrunk with 8 pseudo-observations at 0,
  // so a category with one peer cannot swing the board.
  const residuals = new Map<string, number[]>();
  peers.forEach((p, i) => {
    const key = p.category ?? 'Uncategorised';
    residuals.set(key, [...(residuals.get(key) ?? []), ys[i]! - (intercept + beta * xs[i]!)]);
  });
  const category_factor: Record<string, number> = {};
  for (const [key, v] of [...residuals.entries()].sort((a, b) => a[0].localeCompare(b[0])))
    category_factor[key] = round4(10 ** (v.reduce((a, x) => a + x, 0) / (v.length + 8)));
  return { anchor_usd: Math.round(10 ** intercept), beta: round4(beta), category_factor };
}
export function regressionValue(
  p: SnapshotProtocol, asOf: string, reg: Regression,
): { value: number; category_factor: number } {
  const category_factor = reg.category_factor[p.category ?? 'Uncategorised'] ?? 1;
  const logValue = Math.log10(reg.anchor_usd) +
    reg.beta * Math.log10(Math.max(p.tvl_usd, 1) / 100_000_000) +
    Math.log10(category_factor) + logAdjustments(p, asOf);
  return { value: Math.max(1, Math.round(10 ** logValue)), category_factor };
}
/** Geometric ensemble: comps (1-w) and regression (w) in log space. */
export const ensembleValue = (comps: number, regression: number) =>
  Math.max(1, Math.round(10 ** ((1 - REGRESSION_WEIGHT) * Math.log10(comps) +
    REGRESSION_WEIGHT * Math.log10(regression))));

export function confidenceFor(p: SnapshotProtocol, asOf: string, compN: number): number {
  const age = ageDays(asOf, p.listed_at);
  let s = 45;
  if (age === null) s -= 8;
  else if (age >= 730) s += 15; else if (age >= 365) s += 10;
  else if (age >= 180) s += 5; else if (age < 90) s -= 8;
  if (p.change_7d === null) s -= 5;
  else if (Math.abs(p.change_7d) <= 5) s += 13;
  else if (Math.abs(p.change_7d) <= 15) s += 8;
  else if (Math.abs(p.change_7d) > 25) s -= 10;
  if (p.chains.length >= 5) s += 8; else if (p.chains.length >= 3) s += 5;
  else if (p.chains.length <= 1) s -= 3;
  if (p.tvl_usd >= 500_000_000) s += 10; else if (p.tvl_usd >= 100_000_000) s += 7;
  else if (p.tvl_usd >= 50_000_000) s += 4;
  if (compN >= 4) s += 8; else if (compN >= 2) s += 4; else if (compN === 0) s -= 6;
  return clamp(Math.round(s), 5, 97);
}

export function riskFlags(p: SnapshotProtocol, asOf: string, compN: number): string[] {
  const flags: string[] = [];
  const age = ageDays(asOf, p.listed_at);
  const cat = (p.category ?? '').toLowerCase();
  if (cat.includes('curator') || cat.includes('allocator'))
    flags.push('TVL is largely third-party curated assets; value capture per TVL dollar is low, hence the small multiple.');
  if (cat.includes('cdp') || cat.includes('stable'))
    flags.push('Peg and collateral risk: a depeg can erase the position faster than any points accrue.');
  if (cat.includes('rwa')) flags.push('RWA issuer, custody and possible KYC/eligibility gates sit between you and redemption.');
  if (cat.includes('derivative') || cat.includes('perpetual')) flags.push('Margin positions can liquidate; farm with a hedge, never naked leverage.');
  if (p.change_7d !== null && p.change_7d <= -15)
    flags.push(`Sharp 7d TVL outflow (${p.change_7d.toFixed(1)}%): check whether incentives ended or trust broke before depositing.`);
  if (p.change_7d !== null && p.change_7d >= 25)
    flags.push(`TVL spiked ${p.change_7d.toFixed(1)}% in 7d: mercenary capital may leave as fast as it arrived.`);
  if (age !== null && age < 120) flags.push('Listed under 4 months ago: short track record, contracts and team unproven through a cycle.');
  if (age === null) flags.push('No listing date in the snapshot: age and survival cannot be verified from this data.');
  if (p.chains.length <= 1) flags.push(`Single-chain concentration (${p.chains[0] ?? 'unknown chain'}): one chain incident hits the whole position.`);
  if (compN === 0) flags.push('No live peers in this category in the snapshot: multiple falls back to the global median, treat value as rough.');
  else if (compN === 1) flags.push('Only one live peer calibrates this category: multiple is heavily shrunk to the global median.');
  if (!flags.length) flags.push('No snapshot-level red flags; smart-contract and governance risk still apply to any deposit.');
  return flags.slice(0, 4);
}

// ---------- launch probability (estimate, not a promise) ----------
// Base rate: share of snapshot protocols in the category that already record
// a token (e.g. lending protocols usually do, risk curators usually do not),
// shrunk toward the global share by sample size. Board members are then
// discounted in logit space because, unlike that base population, they have
// not launched yet; the estimate reads as "launches within ~24 months".
// Age peaks around 2 years (younger is too early, much older without a token
// increasingly means equity-funded or never), TVL and breadth add reach, and
// 7d momentum adds heat. Every term is reported per row so the score can be
// audited; nothing here is a commitment by any protocol.
export interface ProbTerms { base: number; age: number; tvl: number; momentum: number; breadth: number }
export interface BaseRates { global_rate: number; categories: { category: string; n: number; with_token: number; rate: number }[] }
export function baseRates(snapshot: Snapshot): BaseRates {
  const byCat = new Map<string, { n: number; withToken: number }>();
  let withToken = 0;
  for (const p of snapshot.protocols) {
    const key = p.category ?? 'Uncategorised';
    const e = byCat.get(key) ?? { n: 0, withToken: 0 };
    e.n += 1;
    if (!recordsNoToken(p)) { e.withToken += 1; withToken += 1; }
    byCat.set(key, e);
  }
  const global = snapshot.protocols.length ? withToken / snapshot.protocols.length : 0.5;
  return {
    global_rate: round4(global),
    categories: [...byCat.entries()].map(([category, e]) => ({
      category, n: e.n, with_token: e.withToken,
      // Beta-style shrinkage: 12 pseudo-observations at the global rate.
      rate: round4((e.withToken + 12 * global) / (e.n + 12)),
    })).sort((a, b) => b.n - a.n || a.category.localeCompare(b.category)),
  };
}
const logit = (p: number) => Math.log(clamp(p, 0.01, 0.99) / (1 - clamp(p, 0.01, 0.99)));
const sigmoid = (x: number) => 1 / (1 + Math.exp(-x));
export function launchProbability(
  p: SnapshotProtocol, asOf: string, rates: BaseRates,
): { probability: number; base_rate: number; terms: ProbTerms } {
  const found = rates.categories.find((c) => c.category === (p.category ?? 'Uncategorised'));
  const baseRate = found ? found.rate : rates.global_rate;
  const age = ageDays(asOf, p.listed_at);
  const terms: ProbTerms = {
    // Category propensity, minus the not-yet-launched conditioning discount.
    base: round4(logit(baseRate) - 1.05),
    age: round4(age === null ? -0.25
      : 0.55 * Math.exp(-Math.pow(Math.log(age + 30) - Math.log(700), 2) / (2 * 0.9 * 0.9)) - 0.15),
    tvl: round4(clamp(0.35 * Math.log10(Math.max(p.tvl_usd, 1) / 50_000_000), -0.45, 0.7)),
    momentum: round4(p.change_7d === null ? -0.08 : 0.45 * Math.tanh(p.change_7d / 20)),
    breadth: round4(p.chains.length <= 1 ? -0.05 : Math.min(0.27, 0.09 * Math.log2(p.chains.length))),
  };
  const z = terms.base + terms.age + terms.tvl + terms.momentum + terms.breadth;
  return { probability: Math.round(clamp(sigmoid(z), 0.03, 0.85) * 1000) / 1000, base_rate: baseRate, terms };
}

// ---------- out-of-sample validation (leave-one-out over live peers) ----------
// Each live peer is priced as if it were pre-token, by a calibration fitted
// on the other peers only — the same code path that prices the board. The
// naive baseline prices every peer at TVL x the (leave-one-out) global
// median multiple with no category or factor adjustments, so the gain from
// the full model is visible rather than asserted.
export interface Validation {
  method: string; peers: number;
  median_abs_log10_error: number; median_ratio_pred_actual: number;
  within_2x_pct: number; within_3x_pct: number; bear_bull_coverage_pct: number;
  mean_log10_bias: number;
  /** Bear/bull multipliers: quartiles of the ensemble's own LOO log residuals,
   *  so the range the board shows is the range the model actually achieved. */
  residual_q25_factor: number; residual_q75_factor: number;
  baseline: { median_abs_log10_error: number; within_2x_pct: number; within_3x_pct: number };
  /** The v3 comps-only model on the same leave-one-out peers, for comparison. */
  comps_only: { median_abs_log10_error: number; within_2x_pct: number; within_3x_pct: number; liquid_median_abs_log10_error: number };
  /** Same LOO predictions, restricted to peers with real price discovery
   *  (mcap >= $5M); dust-mcap peers are where the model errs most. */
  liquid_subset: { peers: number; median_abs_log10_error: number; within_2x_pct: number; within_3x_pct: number; bear_bull_coverage_pct: number; baseline_median_abs_log10_error: number };
  worst: { name: string; category: string | null; actual_usd: number; predicted_usd: number; ratio: number }[];
}
export function validateModel(snapshot: Snapshot): Validation {
  const peers = peersOf(snapshot);
  const rows = peers.map((p, i) => {
    const train = peers.filter((_, j) => j !== i);
    const cal = calibrateFromPeers(train);
    const comp = compFor(cal, p.category);
    const f = factorsFor(p, snapshot.as_of, comp);
    const comps = valueWith(p, f, comp.multiple);
    const regression = regressionValue(p, snapshot.as_of, fitRegression(train, snapshot.as_of)).value;
    const predicted = ensembleValue(comps, regression);
    const baseline = Math.max(1, Math.round(p.tvl_usd * clamp(cal.global_median, 0.03, 1.2)));
    return { p, predicted, comps, baseline, actual: p.mcap_usd! };
  });
  // Bear/bull from the ensemble's own LOO residual quartiles (in-sample
  // quartile of out-of-sample residuals; coverage below is then ~50% by
  // construction and is reported, not hidden).
  const residuals = rows.map((r) => Math.log10(r.predicted / r.actual)).sort((a, b) => a - b);
  const q25 = quantile(residuals, 0.25), q75 = quantile(residuals, 0.75);
  const withRange = rows.map((r) => ({
    ...r, low: r.predicted * 10 ** q25, high: r.predicted * 10 ** q75,
  }));
  const pct = (hits: number) => Math.round((1000 * hits) / Math.max(1, rows.length)) / 10;
  const logErr = (pred: number, actual: number) => Math.log10(pred / actual);
  const absMedian = (vals: number[]) => round4(median(vals.map(Math.abs)));
  return {
    method: 'leave-one-out over live peers: each peer priced by both models fitted without it, same ensemble as the board; comps_only = the category-multiple model alone; baseline = TVL x leave-one-out global median multiple only',
    peers: rows.length,
    median_abs_log10_error: absMedian(rows.map((r) => logErr(r.predicted, r.actual))),
    median_ratio_pred_actual: round4(median(rows.map((r) => r.predicted / r.actual))),
    within_2x_pct: pct(rows.filter((r) => Math.abs(logErr(r.predicted, r.actual)) <= Math.log10(2)).length),
    within_3x_pct: pct(rows.filter((r) => Math.abs(logErr(r.predicted, r.actual)) <= Math.log10(3)).length),
    bear_bull_coverage_pct: pct(withRange.filter((r) => r.actual >= r.low && r.actual <= r.high).length),
    mean_log10_bias: round4(rows.reduce((a, r) => a + logErr(r.predicted, r.actual), 0) / Math.max(1, rows.length)),
    residual_q25_factor: round4(10 ** q25), residual_q75_factor: round4(10 ** q75),
    comps_only: {
      median_abs_log10_error: absMedian(rows.map((r) => logErr(r.comps, r.actual))),
      within_2x_pct: pct(rows.filter((r) => Math.abs(logErr(r.comps, r.actual)) <= Math.log10(2)).length),
      within_3x_pct: pct(rows.filter((r) => Math.abs(logErr(r.comps, r.actual)) <= Math.log10(3)).length),
      liquid_median_abs_log10_error: absMedian(
        rows.filter((r) => r.actual >= 5_000_000).map((r) => logErr(r.comps, r.actual))),
    },
    baseline: {
      median_abs_log10_error: absMedian(rows.map((r) => logErr(r.baseline, r.actual))),
      within_2x_pct: pct(rows.filter((r) => Math.abs(logErr(r.baseline, r.actual)) <= Math.log10(2)).length),
      within_3x_pct: pct(rows.filter((r) => Math.abs(logErr(r.baseline, r.actual)) <= Math.log10(3)).length),
    },
    liquid_subset: (() => {
      const sub = rows.filter((r) => r.actual >= 5_000_000);
      const subPct = (hits: number) => Math.round((1000 * hits) / Math.max(1, sub.length)) / 10;
      return {
        peers: sub.length,
        median_abs_log10_error: absMedian(sub.map((r) => logErr(r.predicted, r.actual))),
        within_2x_pct: subPct(sub.filter((r) => Math.abs(logErr(r.predicted, r.actual)) <= Math.log10(2)).length),
        within_3x_pct: subPct(sub.filter((r) => Math.abs(logErr(r.predicted, r.actual)) <= Math.log10(3)).length),
        bear_bull_coverage_pct: subPct(withRange.filter((r) => r.actual >= 5_000_000 && r.actual >= r.low && r.actual <= r.high).length),
        baseline_median_abs_log10_error: absMedian(sub.map((r) => logErr(r.baseline, r.actual))),
      };
    })(),
    worst: [...rows].sort((a, b) => Math.abs(logErr(b.predicted, b.actual)) - Math.abs(logErr(a.predicted, a.actual)))
      .slice(0, 3).map((r) => ({
        name: r.p.name, category: r.p.category, actual_usd: r.actual,
        predicted_usd: r.predicted, ratio: round4(r.predicted / r.actual),
      })),
  };
}

export type Tier = 'Core' | 'Standard' | 'Speculative' | 'Watch';
export function tierFor(implied: number, confidence: number): Tier {
  // Thresholds recalibrated for the ensemble's compressed value scale
  // (the regression slope pulls the largest TVLs down toward peer mcaps).
  if (implied >= 45_000_000 && confidence >= 55) return 'Core';
  if (implied >= 12_000_000) return 'Standard';
  if (implied >= 3_500_000) return 'Speculative';
  return 'Watch';
}
const TIER_CAPITAL: Record<Tier, number> = { Core: 500, Standard: 250, Speculative: 100, Watch: 25 };

// ---------- farm plans ----------
function gasBudget(chain: string): string {
  if (chain === 'Ethereum') return 'about $25 of ETH for gas across the whole plan';
  if (chain === 'Solana') return 'about $2 of SOL for gas across the whole plan';
  if (chain === 'Bitcoin') return 'about $10 of BTC for network fees across the whole plan';
  return `about $5 of gas on ${chain} across the whole plan`;
}
function coreAction(p: SnapshotProtocol, capital: number, chain: string): string {
  const cat = (p.category ?? '').toLowerCase();
  const n = p.name;
  if (cat.includes('curator') || cat.includes('allocator'))
    return `Deposit $${capital} into a vault ${n} curates on ${chain} (pick the vault with the longest history, not the highest APY) and keep the vault shares in the same wallet.`;
  if (cat.includes('lend') || cat.includes('collateral'))
    return `Supply $${capital} of USDC to ${n} on ${chain}, then borrow about 30% back and re-supply it once, so the account shows both sides of the market.`;
  if (cat.includes('cdp') || cat.includes('stable'))
    return `Mint or buy $${capital} of the ${n} stable asset on ${chain} and hold it in-app or in its savings module; do not lever the peg.`;
  if (cat.includes('dex'))
    return `Swap on ${n} on ${chain} twice, then add $${capital} to its deepest stablecoin pool and keep the LP position open.`;
  if (cat.includes('derivative') || cat.includes('perpetual') || cat.includes('basis'))
    return `Deposit $${capital} of USDC margin on ${n} (${chain}) and run one small delta-neutral hedge (long spot elsewhere, short here) instead of directional leverage.`;
  if (cat.includes('prediction'))
    return `Fund $${capital} on ${n} and place small positions in 3 different markets you actually understand, holding at least one to resolution.`;
  if (cat.includes('rwa'))
    return `Mint or buy $${capital} of the ${n} yield asset on ${chain} after checking redemption terms and any KYC gate, then hold it in the farming wallet.`;
  if (cat.includes('restak') || cat.includes('staking'))
    return `Stake $${capital} of the staking asset through ${n} on ${chain} and keep the receipt token; note the unbonding period before you commit.`;
  if (cat.includes('insurance'))
    return `Buy $${capital} of cover from ${n} on ${chain} for a protocol you already use, and keep the policy active for its full term.`;
  if (cat.includes('yield') || cat.includes('farm') || cat.includes('liquidity'))
    return `Deposit $${capital} into the longest-running ${n} vault or pool on ${chain} and auto-compound rather than chasing the top APY pool.`;
  if (cat.includes('chain') || cat.includes('payments'))
    return `Move $${capital} onto ${chain} through the official route and use two native ${n} apps with it, keeping a balance in the wallet between sessions.`;
  return `Deposit $${capital} of USDC into ${n} on ${chain} through its official app and keep the position open in the same wallet.`;
}
/** Deterministic per-protocol variant pick, so plans differ but reproduce. */
function variant(slug: string, options: string[]): string {
  let h = 0;
  for (const ch of slug) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return options[h % options.length]!;
}
/** What to check first, by category — the diligence that actually differs. */
function diligence(p: SnapshotProtocol): string {
  const cat = (p.category ?? '').toLowerCase();
  if (cat.includes('curator') || cat.includes('allocator'))
    return `read which vaults ${p.name} curates, their collateral and liquidation settings, and who can change them`;
  if (cat.includes('lend') || cat.includes('collateral'))
    return `read ${p.name}'s reserve list, collateral factors and bad-debt history market by market`;
  if (cat.includes('cdp') || cat.includes('stable'))
    return `check ${p.name}'s collateral mix, peg history and redemption route before holding its stable asset`;
  if (cat.includes('dex'))
    return `check ${p.name}'s deepest pools, fee tiers and whether LPs or the protocol keep the fees`;
  if (cat.includes('derivative') || cat.includes('perpetual') || cat.includes('basis'))
    return `check ${p.name}'s insurance fund, funding design and liquidation engine before posting margin`;
  if (cat.includes('rwa'))
    return `check the issuer, custody, redemption terms and any KYC or eligibility gate behind ${p.name}`;
  if (cat.includes('prediction'))
    return `check how ${p.name} resolves markets and who can dispute an outcome`;
  if (cat.includes('restak') || cat.includes('staking'))
    return `check ${p.name}'s operators, slashing conditions and unbonding period`;
  if (cat.includes('yield') || cat.includes('farm') || cat.includes('liquidity'))
    return `trace where ${p.name}'s yield actually comes from, strategy contract by strategy contract`;
  if (cat.includes('chain') || cat.includes('payments'))
    return `confirm ${p.name}'s official bridge and sequencer/validator setup before moving funds on`;
  return `read ${p.name}'s docs and audits, and confirm the contracts the app points at`;
}
/** Genuine recurring actions, by category — rotated weekly, never wash volume. */
function weeklyActions(p: SnapshotProtocol): string[] {
  const cat = (p.category ?? '').toLowerCase();
  if (cat.includes('curator') || cat.includes('allocator'))
    return ['compare your vault\'s allocation against the curator\'s other vaults and move only if risk changed', 'claim or compound real vault yield', 'read the curator\'s latest risk update and note any collateral change'];
  if (cat.includes('lend') || cat.includes('collateral'))
    return ['repay part of the borrow and re-borrow at a safer ratio', 'supply a small top-up or claim real interest', 'check utilisation and rates; leave any market above 90% utilisation'];
  if (cat.includes('cdp') || cat.includes('stable'))
    return ['check the peg and collateral ratio, and top up collateral if it drifted', 'use the stable asset in one real payment or pool', 'claim savings-module yield if you use it'];
  if (cat.includes('dex'))
    return ['make one real swap you actually need', 'rebalance the LP range if price left it', 'claim accrued LP fees'];
  if (cat.includes('derivative') || cat.includes('perpetual') || cat.includes('basis'))
    return ['rebalance the hedge so it stays delta-neutral', 'check funding paid/received and close if it turns against you', 'withdraw a slice of margin to prove the exit works'];
  if (cat.includes('prediction'))
    return ['open one small position in a market you follow', 'check resolutions on positions you hold', 'withdraw winnings rather than letting them idle'];
  if (cat.includes('rwa'))
    return ['verify the asset\'s NAV or attestation update', 'claim distributed yield', 're-read redemption windows so an exit is never a surprise'];
  if (cat.includes('restak') || cat.includes('staking'))
    return ['claim staking rewards', 'check your operator\'s performance and slashing news', 'compound a slice of rewards if the lock-up still suits you'];
  return ['make one genuine deposit top-up or withdrawal', 'claim any real yield the position earned', 'use a second feature of the app (not just the deposit page)'];
}
function exitTrigger(p: SnapshotProtocol): string {
  const cat = (p.category ?? '').toLowerCase();
  if (cat.includes('cdp') || cat.includes('stable')) return 'the peg trades below $0.98 for a day';
  if (cat.includes('curator') || cat.includes('allocator')) return 'your vault adds collateral you would not hold directly, or its APY collapses while risk rises';
  if (cat.includes('lend') || cat.includes('collateral')) return 'utilisation pins at 100% or bad debt is reported in your market';
  if (cat.includes('derivative') || cat.includes('perpetual')) return 'the insurance fund is drawn down or funding turns persistently against the hedge';
  if (cat.includes('rwa')) return 'redemptions pause, attestations lapse, or eligibility rules change against you';
  if (cat.includes('restak') || cat.includes('staking')) return 'a slashing event hits your operator or withdrawals queue beyond the stated unbonding';
  return 'TVL falls 30% from your entry or an exploit is credibly reported';
}
export function farmSteps(
  p: SnapshotProtocol, tier: Tier, confidence: number, probability: number, asOf: string,
): string[] {
  const chain = p.chains[0] ?? 'its main chain';
  const capital = TIER_CAPITAL[tier];
  const weeks = tier === 'Core' ? 12 : tier === 'Standard' ? 10 : 8;
  const age = ageDays(asOf, p.listed_at);
  const probPct = Math.round(probability * 100);
  const cadence = probability >= 0.45 ? `one genuine action a week for ${weeks} weeks`
    : probability >= 0.25 ? `one genuine action every two weeks for ${weeks} weeks`
    : `a monthly check-in and one genuine action a month for ${weeks} weeks — the estimated launch odds do not justify weekly gas`;
  const tranche = p.change_7d !== null && p.change_7d >= 25
    ? `TVL just spiked ${p.change_7d.toFixed(0)}% in 7d, so split it: half now, half in two weeks if TVL holds`
    : p.change_7d !== null && p.change_7d <= -15
      ? `TVL fell ${Math.abs(p.change_7d).toFixed(0)}% in 7d, so stage it: one third now, the rest only after two stable weeks`
      : age !== null && age < 180
        ? `it is under 6 months old, so start with half ($${capital / 2}) and add the rest after a clean first month`
        : `enter in one position and leave it alone between check-ins`;
  const secondChain = p.chains.length >= 3
    ? ` It also runs on ${p.chains[1]} and ${p.chains[2]}: keep a small balance on ${p.chains[1]} and do one genuine action there in month two, so the wallet is not single-chain.`
    : p.chains.length === 2
      ? ` It also runs on ${p.chains[1]}: keep a little gas there for one genuine cross-chain action in month two.`
      : '';
  const actions = weeklyActions(p);
  const steps = [
    `Verify first: open ${p.name}'s official site from its own socials, ${diligence(p)}, and confirm whether a points or rewards program actually exists. This board estimates a ~${probPct}% chance it launches a token within about 24 months — an estimate from snapshot data, not a promise, and the snapshot only says it records no token. Cost: $0. Time: 20 minutes.`,
    `Use one dedicated wallet for this farm (no multi-accounting), fund it on ${chain}, and keep the seed phrase offline.${secondChain} Cost: ${gasBudget(chain)}. Time: 10 minutes.`,
    `${coreAction(p, capital, chain)} Entry: ${tranche}. Cost: $${capital} of capital at risk plus gas. Time: 20 minutes to set up.`,
    `Stay genuinely active: ${cadence}, rotating real use — ${actions[0]}; ${actions[1]}; ${actions[2]}. Vary amounts slightly and never wash-trade for volume. Cost: about $1-3 of gas per action on ${chain}. Time: 10 minutes per action.`,
    `Manage the downside (confidence ${confidence}/100, ${tier} tier cap $${capital}): size it as money you can lose, test a small withdrawal in week 2, and exit if ${exitTrigger(p)}. ${variant(p.slug, ['Set a calendar reminder for the week-2 withdrawal test now.', 'Write the exit trigger in your farm log before depositing, not after.', 'Screenshot the position and terms on day one for later comparison.'])} Cost: one withdrawal fee. Time: 10 minutes.`,
    `Keep a farm log (wallet, dates, amounts, tx hashes) and follow ${p.name}'s own governance/forum if it has one — informed users are the ones snapshots reward. If a token ever launches, claim only from links the protocol itself publishes; never pay a claim fee or sign blind approvals. Cost: $0. Time: 5 minutes a week.`,
  ];
  return steps.map((s) => (s.length > 600 ? `${s.slice(0, 596)}...` : s));
}

// ---------- board ----------
export interface BoardRow {
  rank: number; slug: string; name: string; category: string | null; chains: string[];
  tvl_usd: number; change_7d: number | null; listed_at: string | null; age_days: number | null;
  watchlist: boolean; implied_value_usd: number; value_low_usd: number; value_high_usd: number;
  comps_value_usd: number; regression_value_usd: number; regression_category_factor: number;
  launch_probability: number; base_rate: number; prob_terms: ProbTerms;
  expected_value_usd: number; ev_rank: number;
  confidence: number; tier: Tier; comp_n: number; factors: Factors; risks: string[];
  farm_capital_usd: number; farm_weeks: number;
  farm_steps: string[];
}
export interface RadarData {
  as_of: string; floor_usd: number; model_version: string;
  stats: { protocols: number; records_token: number; records_none: number; screened: number; watchlist: number; board: number; board_tvl: number; implied_total: number; expected_total: number; median_probability: number };
  calibration: Calibration;
  regression: Regression & { weight: number };
  base_rates: BaseRates;
  validation: Validation;
  live_top: { name: string; category: string | null; tvl_usd: number; mcap_usd: number }[];
  rows: BoardRow[];
}
export function buildRadar(snapshot: Snapshot): { board: BoardRow[]; radar: RadarData } {
  const cal = calibrate(snapshot);
  const regression = fitRegression(peersOf(snapshot), snapshot.as_of);
  const rates = baseRates(snapshot);
  const validation = validateModel(snapshot);
  const watch = new Set(snapshot.watchlist);
  const eligible = snapshot.protocols.filter(passesProductScreen);
  // Watchlist is the floor: include every watchlist protocol even if a future
  // snapshot's screen would drop one.
  const chosen = new Map(eligible.map((p) => [p.slug, p]));
  for (const p of snapshot.protocols) if (watch.has(p.slug)) chosen.set(p.slug, p);
  const scored = [...chosen.values()].map((p) => {
    const comp = compFor(cal, p.category);
    const f = factorsFor(p, snapshot.as_of, comp);
    const comps = valueWith(p, f, comp.multiple);
    const reg = regressionValue(p, snapshot.as_of, regression);
    const implied = ensembleValue(comps, reg.value);
    const confidence = confidenceFor(p, snapshot.as_of, comp.n);
    const tier = tierFor(implied, confidence);
    const prob = launchProbability(p, snapshot.as_of, rates);
    const expected = Math.max(1, Math.round(implied * prob.probability));
    return { p, comp, f, comps, reg, implied, confidence, tier, prob, expected };
  }).sort((a, b) => b.implied - a.implied || b.p.tvl_usd - a.p.tvl_usd || a.p.slug.localeCompare(b.p.slug));
  // Probability-weighted ranking, kept beside (not instead of) the implied
  // ranking: a huge-but-unlikely launch should not outrank a likely one here.
  const evRank = new Map([...scored]
    .sort((a, b) => b.expected - a.expected || b.implied - a.implied || a.p.slug.localeCompare(b.p.slug))
    .map((s, i) => [s.p.slug, i + 1]));
  const board: BoardRow[] = scored.map((s, i) => ({
    rank: i + 1, slug: s.p.slug, name: s.p.name, category: s.p.category, chains: s.p.chains,
    tvl_usd: s.p.tvl_usd, change_7d: s.p.change_7d, listed_at: s.p.listed_at,
    age_days: ageDays(snapshot.as_of, s.p.listed_at), watchlist: watch.has(s.p.slug),
    implied_value_usd: s.implied,
    // Bear/bull = ensemble x its own LOO residual quartiles (see validation).
    value_low_usd: Math.max(1, Math.round(s.implied * validation.residual_q25_factor)),
    value_high_usd: Math.max(1, Math.round(s.implied * validation.residual_q75_factor)),
    comps_value_usd: s.comps, regression_value_usd: s.reg.value,
    regression_category_factor: s.reg.category_factor,
    launch_probability: s.prob.probability, base_rate: s.prob.base_rate, prob_terms: s.prob.terms,
    expected_value_usd: s.expected, ev_rank: evRank.get(s.p.slug)!,
    confidence: s.confidence, tier: s.tier, comp_n: s.comp.n, factors: s.f,
    risks: riskFlags(s.p, snapshot.as_of, s.comp.n),
    farm_capital_usd: TIER_CAPITAL[s.tier],
    farm_weeks: s.tier === 'Core' ? 12 : s.tier === 'Standard' ? 10 : 8,
    farm_steps: farmSteps(s.p, s.tier, s.confidence, s.prob.probability, snapshot.as_of),
  }));
  const live = snapshot.protocols.filter((p) => !recordsNoToken(p));
  const radar: RadarData = {
    as_of: snapshot.as_of, floor_usd: snapshot.floor_usd, model_version: 'ensemble-v4',
    stats: {
      protocols: snapshot.protocols.length, records_token: live.length,
      records_none: snapshot.protocols.length - live.length,
      screened: eligible.length, watchlist: snapshot.watchlist.length, board: board.length,
      board_tvl: board.reduce((a, r) => a + r.tvl_usd, 0),
      implied_total: board.reduce((a, r) => a + r.implied_value_usd, 0),
      expected_total: board.reduce((a, r) => a + r.expected_value_usd, 0),
      median_probability: Math.round(median(board.map((r) => r.launch_probability)) * 1000) / 1000,
    },
    calibration: cal,
    regression: { ...regression, weight: REGRESSION_WEIGHT },
    base_rates: rates,
    validation,
    live_top: live.filter((p) => (p.mcap_usd ?? 0) > 0)
      .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0)).slice(0, 8)
      .map((p) => ({ name: p.name, category: p.category, tvl_usd: p.tvl_usd, mcap_usd: p.mcap_usd! })),
    rows: board,
  };
  return { board, radar };
}

export function parseSnapshot(text: string): Snapshot {
  const raw = JSON.parse(text) as Record<string, unknown>;
  if (typeof raw.as_of !== 'string' || !Array.isArray(raw.protocols) || !Array.isArray(raw.watchlist))
    throw new Error('snapshot.json: expected as_of, protocols[] and watchlist[]');
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const protocols = (raw.protocols as Record<string, unknown>[]).map((p) => ({
    slug: String(p.slug), name: String(p.name),
    category: typeof p.category === 'string' ? p.category : null,
    chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
    tvl_usd: num(p.tvl_usd) ?? 0, change_7d: num(p.change_7d), mcap_usd: num(p.mcap_usd),
    listed_at: typeof p.listed_at === 'string' ? p.listed_at : null,
    gecko_id: typeof p.gecko_id === 'string' ? p.gecko_id : null,
    symbol: typeof p.symbol === 'string' ? p.symbol : null,
  }));
  return {
    as_of: raw.as_of, source: typeof raw.source === 'string' ? raw.source : '',
    floor_usd: num(raw.floor_usd) ?? 0, protocols,
    watchlist: (raw.watchlist as unknown[]).filter((s): s is string => typeof s === 'string'),
  };
}

export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  if (board.length < 100) return `board has ${board.length} rows, needs at least 100`;
  const slugs = new Set<string>();
  for (const r of board) {
    if (slugs.has(r.slug)) return `duplicate slug ${r.slug}`;
    slugs.add(r.slug);
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0) return `${r.slug}: bad implied value`;
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) return `${r.slug}: farm step count`;
    for (const s of r.farm_steps) if (s.trim().length < 20 || s.trim().length > 600) return `${r.slug}: farm step length ${s.length}`;
    if ([r.implied_value_usd, r.value_low_usd, r.value_high_usd, r.confidence].some((n) => !Number.isFinite(n)))
      return `${r.slug}: non-finite number`;
    if (!(r.launch_probability > 0 && r.launch_probability < 1)) return `${r.slug}: bad launch probability`;
    if (!Number.isSafeInteger(r.expected_value_usd) || r.expected_value_usd <= 0) return `${r.slug}: bad expected value`;
    if (r.ev_rank < 1 || r.ev_rank > board.length) return `${r.slug}: bad ev_rank`;
  }
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length) return `missing watchlist: ${missing.join(', ')}`;
  for (let i = 0; i < board.length; i++) {
    if (board[i]!.rank !== i + 1) return `rank break at ${i + 1}`;
    if (i > 0 && board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) return `value rises at rank ${i + 1}`;
  }
  return null;
}
export const dataScript = (radar: RadarData) => `window.RADAR=${JSON.stringify(radar)};\n`;
