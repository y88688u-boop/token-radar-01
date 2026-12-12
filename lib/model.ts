// Token Radar model v2 — comps-calibrated implied launch value.
//
// Idea: a pre-token protocol's launch value is estimated the way an analyst
// would price it from listed peers, using only the frozen snapshot.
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
export function calibrate(snapshot: Snapshot): Calibration {
  const peers = snapshot.protocols.filter(
    (p) => (p.mcap_usd ?? 0) > 0 && p.tvl_usd >= 10_000_000 &&
      !(p.category !== null && EXCLUDED_CATEGORIES.has(p.category)),
  );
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

export type Tier = 'Core' | 'Standard' | 'Speculative' | 'Watch';
export function tierFor(implied: number, confidence: number): Tier {
  if (implied >= 75_000_000 && confidence >= 55) return 'Core';
  if (implied >= 20_000_000) return 'Standard';
  if (implied >= 5_000_000) return 'Speculative';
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
export function farmSteps(p: SnapshotProtocol, tier: Tier, confidence: number): string[] {
  const chain = p.chains[0] ?? 'its main chain';
  const capital = TIER_CAPITAL[tier];
  const weeks = tier === 'Core' ? 12 : tier === 'Standard' ? 10 : 8;
  const steps = [
    `Verify first: open ${p.name}'s official site from its own socials, confirm whether a points or rewards program actually exists, and remember the snapshot only says it records no token — no airdrop is promised. Cost: $0. Time: 15 minutes.`,
    `Use one dedicated wallet for this farm (no multi-accounting), fund it on ${chain}, and keep the seed phrase offline. Cost: ${gasBudget(chain)}. Time: 10 minutes.`,
    `${coreAction(p, capital, chain)} Cost: $${capital} of capital at risk plus gas. Time: 20 minutes to set up.`,
    `Stay active for ${weeks} weeks: one genuine action a week (deposit top-up, swap, borrow/repay, vote or claim of real yield), varying the amount slightly. Cost: about $1-3 of gas a week. Time: 10 minutes a week.`,
    `Manage the downside (confidence ${confidence}/100): cap this at money you can lose, test a small withdrawal in week 2, and exit if TVL falls 30% from entry, a peg breaks, or an exploit is credibly reported. Cost: one withdrawal fee. Time: 10 minutes.`,
    `Keep a farm log (wallet, dates, amounts, tx hashes) and, if a token ever launches, claim only from links the protocol itself publishes — never pay a claim fee or sign blind approvals. Cost: $0. Time: 5 minutes a week.`,
  ];
  return steps.map((s) => (s.length > 600 ? `${s.slice(0, 596)}...` : s));
}

// ---------- board ----------
export interface BoardRow {
  rank: number; slug: string; name: string; category: string | null; chains: string[];
  tvl_usd: number; change_7d: number | null; listed_at: string | null; age_days: number | null;
  watchlist: boolean; implied_value_usd: number; value_low_usd: number; value_high_usd: number;
  confidence: number; tier: Tier; comp_n: number; factors: Factors; risks: string[];
  farm_steps: string[];
}
export interface RadarData {
  as_of: string; floor_usd: number; model_version: string;
  stats: { protocols: number; records_token: number; records_none: number; screened: number; watchlist: number; board: number; board_tvl: number; implied_total: number };
  calibration: Calibration;
  live_top: { name: string; category: string | null; tvl_usd: number; mcap_usd: number }[];
  rows: BoardRow[];
}
export function buildRadar(snapshot: Snapshot): { board: BoardRow[]; radar: RadarData } {
  const cal = calibrate(snapshot);
  const watch = new Set(snapshot.watchlist);
  const eligible = snapshot.protocols.filter(passesProductScreen);
  // Watchlist is the floor: include every watchlist protocol even if a future
  // snapshot's screen would drop one.
  const chosen = new Map(eligible.map((p) => [p.slug, p]));
  for (const p of snapshot.protocols) if (watch.has(p.slug)) chosen.set(p.slug, p);
  const scored = [...chosen.values()].map((p) => {
    const comp = compFor(cal, p.category);
    const f = factorsFor(p, snapshot.as_of, comp);
    const implied = valueWith(p, f, comp.multiple);
    const confidence = confidenceFor(p, snapshot.as_of, comp.n);
    const tier = tierFor(implied, confidence);
    return { p, comp, f, implied, confidence, tier };
  }).sort((a, b) => b.implied - a.implied || b.p.tvl_usd - a.p.tvl_usd || a.p.slug.localeCompare(b.p.slug));
  const board: BoardRow[] = scored.map((s, i) => ({
    rank: i + 1, slug: s.p.slug, name: s.p.name, category: s.p.category, chains: s.p.chains,
    tvl_usd: s.p.tvl_usd, change_7d: s.p.change_7d, listed_at: s.p.listed_at,
    age_days: ageDays(snapshot.as_of, s.p.listed_at), watchlist: watch.has(s.p.slug),
    implied_value_usd: s.implied,
    value_low_usd: valueWith(s.p, s.f, s.comp.bear),
    value_high_usd: valueWith(s.p, s.f, s.comp.bull),
    confidence: s.confidence, tier: s.tier, comp_n: s.comp.n, factors: s.f,
    risks: riskFlags(s.p, snapshot.as_of, s.comp.n),
    farm_steps: farmSteps(s.p, s.tier, s.confidence),
  }));
  const live = snapshot.protocols.filter((p) => !recordsNoToken(p));
  const radar: RadarData = {
    as_of: snapshot.as_of, floor_usd: snapshot.floor_usd, model_version: 'comps-v2',
    stats: {
      protocols: snapshot.protocols.length, records_token: live.length,
      records_none: snapshot.protocols.length - live.length,
      screened: eligible.length, watchlist: snapshot.watchlist.length, board: board.length,
      board_tvl: board.reduce((a, r) => a + r.tvl_usd, 0),
      implied_total: board.reduce((a, r) => a + r.implied_value_usd, 0),
    },
    calibration: cal,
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
