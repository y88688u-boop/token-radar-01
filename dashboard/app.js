'use strict';
/* Token Radar dashboard: renders window.RADAR (written by main.ts as data.js).
   Static and offline — filtering, sorting and the detail drawer are local.
   Deep links for screenshots/sharing: ?q=&cat=&chain=&tier=&sort=&watch=1&detail=<slug> */
const R = window.RADAR;
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (n) => n >= 1e9 ? '$' + (n / 1e9).toFixed(2) + 'B'
  : n >= 1e6 ? '$' + (n / 1e6).toFixed(n >= 1e8 ? 0 : 1) + 'M'
  : n >= 1e3 ? '$' + Math.round(n / 1e3) + 'K' : '$' + Math.round(n);
const pct = (n) => n === null ? '—' : (n > 0 ? '+' : '') + n.toFixed(1) + '%';
const age = (d) => d === null ? 'unknown' : d >= 365 ? (d / 365).toFixed(1) + 'y' : d + 'd';

const params = new URLSearchParams(location.search);
const state = {
  q: params.get('q') || '', cat: params.get('cat') || '', chain: params.get('chain') || '',
  tier: params.get('tier') || '', sort: params.get('sort') || 'implied',
  watch: params.get('watch') === '1', minTvl: Number(params.get('min') || 5),
  showAll: params.get('all') === '1', detail: params.get('detail') || '',
};
const PAGE = 60;
const maxImplied = Math.max(...R.rows.map((r) => r.implied_value_usd));

/* ---------- header, KPIs, model panel ---------- */
$('topMeta').innerHTML =
  `Snapshot <b>${esc(R.as_of)}</b> · DefiLlama frozen input<br>Model <b>${esc(R.model_version)}</b> · peers n=<b>${R.calibration.peer_count}</b>`;
const S = R.stats;
const V0 = R.validation;
$('kpis').innerHTML = [
  [S.protocols, 'Protocols scanned', 'TVL ≥ $5M universe'],
  [S.records_token, 'Already record a token', `excluded · ${S.records_none} record none`],
  [S.board, 'On the launch board', `${S.watchlist} watchlist + ${S.board - S.watchlist} early`],
  [money(S.board_tvl), 'Board TVL', 'capital already parked'],
  [money(S.expected_total), 'Probability-weighted value', `of ${money(S.implied_total)} if all launched · median P ${(S.median_probability * 100).toFixed(0)}%`],
  [Math.pow(10, V0.median_abs_log10_error).toFixed(1) + '×', 'Median error, leave-one-out', `${V0.within_2x_pct}% within 2× · comps-only ${Math.pow(10, V0.comps_only.median_abs_log10_error).toFixed(1)}×`],
].map(([v, k, s]) => `<div class="kpi"><div class="v">${v}</div><div class="k">${k}</div><div class="s">${s}</div></div>`).join('');

$('formula').innerHTML =
  `<code>implied = comps^0.4 × regression^0.6</code> (geometric ensemble, both fitted on the ${R.calibration.peer_count} live peers)<br>` +
  `<b>Comps:</b> TVL × category median <b>mcap/TVL</b>, log-shrunk to the global ` +
  `median <b>${R.calibration.global_median}×</b>, × capture (curators 0.5× — TVL in third-party venues) ` +
  `× scale × momentum (bounded tanh of 7d growth) × maturity × breadth.<br>` +
  `<b>Regression:</b> ${money(R.regression.anchor_usd)} × (TVL/$100M)<b>^${R.regression.beta}</b> × shrunk category factor ` +
  `× capture/momentum/age adjustments. The slope under 1 is the peers' own verdict: ` +
  `value grows slower than TVL, so the comps model alone overprices the largest protocols. ` +
  `Bear–bull = implied × the ensemble's leave-one-out residual quartiles ` +
  `(${R.validation.residual_q25_factor}× / ${R.validation.residual_q75_factor}×).<br>` +
  `<code>P(launch) = σ(category base rate − not-yet-launched discount + age + TVL + momentum + breadth)</code><br>` +
  `Base rate = share of the category already recording a token (global ${(R.base_rates.global_rate * 100).toFixed(0)}%), ` +
  `shrunk by sample size; age peaks near 2 years. It estimates a launch within ~24 months — ` +
  `an estimate, not a promise. <b>Expected value = P × implied</b>; sort by it to rank likely launches over huge-but-unlikely ones.`;
const V = R.validation;
$('validation').innerHTML =
  `<h3>Out-of-sample check (leave-one-out, n=${V.peers} live peers)</h3>` +
  `Each live peer priced by a calibration that never saw it: median error ` +
  `<b>${Math.pow(10, V.median_abs_log10_error).toFixed(1)}×</b> (|log₁₀| ${V.median_abs_log10_error}), ` +
  `median predicted/actual <b>${V.median_ratio_pred_actual}×</b>, within 2× <b>${V.within_2x_pct}%</b>, ` +
  `within 3× <b>${V.within_3x_pct}%</b>, bear–bull range covers <b>${V.bear_bull_coverage_pct}%</b>. ` +
  `Comps model alone: median error ${Math.pow(10, V.comps_only.median_abs_log10_error).toFixed(1)}×, ` +
  `within 2× ${V.comps_only.within_2x_pct}%. Naive TVL×global-median baseline: ` +
  `${Math.pow(10, V.baseline.median_abs_log10_error).toFixed(1)}×, within 3× ${V.baseline.within_3x_pct}%. ` +
  `Among peers with real price discovery (mcap ≥ $5M, n=${V.liquid_subset.peers}) ` +
  `the ensemble improves to ${Math.pow(10, V.liquid_subset.median_abs_log10_error).toFixed(1)}× median error vs ` +
  `${Math.pow(10, V.liquid_subset.baseline_median_abs_log10_error).toFixed(1)}× baseline and ` +
  `${Math.pow(10, V.comps_only.liquid_median_abs_log10_error).toFixed(1)}× comps-only; dust-mcap peers ` +
  `(worst: ${V.worst.map((w) => esc(w.name)).join(', ')}) are where it errs most. Treat implied values as order-of-magnitude.`;
$('calibration').innerHTML =
  `<table class="cal"><thead><tr><th>Peer category</th><th>n</th><th>Median</th><th>Used</th></tr></thead><tbody>` +
  R.calibration.categories.slice(0, 8).map((c) =>
    `<tr><td>${esc(c.category)}</td><td>${c.n}</td><td>${c.median}×</td><td>${c.multiple}×</td></tr>`).join('') +
  `</tbody></table>`;

$('liveStrip').innerHTML = `<b>Already trading — kept off the board:</b> ` +
  R.live_top.map((p) => `${esc(p.name)} (${money(p.mcap_usd)} mcap)`).join(' · ') +
  `. Their mcap/TVL ratios are what calibrate the multiples above.`;

/* ---------- filter controls ---------- */
function fillSelect(id, values, allLabel) {
  $(id).innerHTML = `<option value="">${allLabel}</option>` +
    values.map(([v, n]) => `<option value="${esc(v)}">${esc(v)} (${n})</option>`).join('');
}
const countBy = (fn) => {
  const m = new Map();
  for (const r of R.rows) for (const v of fn(r)) m.set(v, (m.get(v) || 0) + 1);
  return [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
};
fillSelect('cat', countBy((r) => [r.category || 'Uncategorised']), 'All categories');
fillSelect('chain', countBy((r) => r.chains), 'All chains');
$('tierChips').innerHTML = ['', 'Core', 'Standard', 'Speculative', 'Watch']
  .map((t) => `<button type="button" class="chip" data-tier="${t}">${t || 'All tiers'}</button>`).join('');

function syncControls() {
  $('q').value = state.q; $('cat').value = state.cat; $('chain').value = state.chain;
  $('sort').value = state.sort; $('watchOnly').checked = state.watch;
  $('minTvl').value = state.minTvl; $('minTvlLabel').textContent = '$' + state.minTvl + 'M';
  document.querySelectorAll('#tierChips .chip').forEach((c) =>
    c.classList.toggle('on', c.dataset.tier === state.tier));
}

/* ---------- board ---------- */
const SORTERS = {
  implied: (a, b) => a.rank - b.rank,
  expected: (a, b) => a.ev_rank - b.ev_rank,
  ev_per_dollar: (a, b) => b.expected_value_usd / b.farm_capital_usd - a.expected_value_usd / a.farm_capital_usd || a.rank - b.rank,
  probability: (a, b) => b.launch_probability - a.launch_probability || a.rank - b.rank,
  tvl: (a, b) => b.tvl_usd - a.tvl_usd,
  growth: (a, b) => (b.change_7d ?? -999) - (a.change_7d ?? -999),
  confidence: (a, b) => b.confidence - a.confidence || a.rank - b.rank,
  age: (a, b) => (b.age_days ?? -1) - (a.age_days ?? -1),
  value_tvl: (a, b) => b.implied_value_usd / b.tvl_usd - a.implied_value_usd / a.tvl_usd,
};
function filtered() {
  const q = state.q.trim().toLowerCase();
  return R.rows.filter((r) =>
    (!q || `${r.name} ${r.slug} ${r.category || ''}`.toLowerCase().includes(q)) &&
    (!state.cat || (r.category || 'Uncategorised') === state.cat) &&
    (!state.chain || r.chains.includes(state.chain)) &&
    (!state.tier || r.tier === state.tier) &&
    (!state.watch || r.watchlist) &&
    r.tvl_usd >= state.minTvl * 1e6,
  ).sort(SORTERS[state.sort] || SORTERS.implied);
}
const confClass = (c) => c >= 70 ? 'hi' : c >= 50 ? 'mid' : 'lo';

function render() {
  syncControls();
  const rows = filtered();
  const shown = state.showAll ? rows : rows.slice(0, PAGE);
  const active = [state.q && `“${state.q}”`, state.cat, state.chain, state.tier,
    state.watch && 'watchlist', state.minTvl > 5 && `TVL ≥ $${state.minTvl}M`].filter(Boolean);
  $('boardTitle').textContent = active.length ? `Launch board — ${active.join(' · ')}` : 'Launch board';
  $('boardSub').textContent =
    `${rows.length} of ${R.rows.length} pre-token protocols · sorted by ${{implied:'implied launch value',expected:'expected value (P × implied)',ev_per_dollar:'expected value per farm dollar',probability:'launch probability (estimate)',tvl:'TVL',growth:'7d growth',confidence:'confidence',age:'age without a token',value_tvl:'implied value / TVL'}[state.sort]} · click a row for the farm plan`;
  $('rows').innerHTML = shown.map((r) => `
    <tr data-slug="${esc(r.slug)}" class="${r.rank <= 3 ? 'top3' : ''}${state.detail === r.slug ? ' sel' : ''}">
      <td class="num rank">${r.rank}</td>
      <td><span class="pname">${esc(r.name)}</span> ${r.watchlist ? '<span class="badge watch" title="On the $50M watchlist">W</span>' : ''}
          <div class="pcat">${esc(r.category || 'Uncategorised')}</div></td>
      <td class="num"><span class="val">${money(r.implied_value_usd)}</span>
          <div class="vbar"><i style="width:${Math.max(2, 100 * Math.log10(r.implied_value_usd) / Math.log10(maxImplied))}%"></i></div></td>
      <td class="num"><span class="val">${money(r.expected_value_usd)}</span><div class="pcat">EV rank #${r.ev_rank}</div></td>
      <td class="num"><span class="conf ${r.launch_probability >= 0.45 ? 'hi' : r.launch_probability >= 0.25 ? 'mid' : 'lo'}">${Math.round(r.launch_probability * 100)}%</span></td>
      <td class="num range">${money(r.value_low_usd)}–${money(r.value_high_usd)}</td>
      <td class="num">${money(r.tvl_usd)}</td>
      <td class="num ${r.change_7d === null ? 'mut' : r.change_7d >= 0 ? 'pos' : 'neg'}">${pct(r.change_7d)}</td>
      <td class="num mut">${age(r.age_days)}</td>
      <td class="chains">${esc(r.chains.slice(0, 3).join(', '))}${r.chains.length > 3 ? ` +${r.chains.length - 3}` : ''}</td>
      <td class="num"><span class="conf ${confClass(r.confidence)}">${r.confidence}</span></td>
      <td><span class="tier ${r.tier}">${r.tier}</span></td>
    </tr>`).join('');
  $('empty').hidden = rows.length > 0;
  const btn = $('showAll');
  btn.hidden = rows.length <= PAGE;
  btn.textContent = state.showAll ? `Show top ${PAGE} only` : `Show all ${rows.length} protocols`;
  document.querySelectorAll('#rows tr').forEach((tr) =>
    tr.addEventListener('click', () => openDetail(tr.dataset.slug)));
}

/* ---------- detail drawer ---------- */
function factorBar(label, value, max) {
  return `<div><span>${label}</span><span class="bar"><i style="width:${Math.min(100, 100 * value / max)}%"></i></span><b>${value.toFixed(2)}×</b></div>`;
}
function openDetail(slug) {
  const r = R.rows.find((x) => x.slug === slug);
  if (!r) return;
  state.detail = slug;
  const f = r.factors;
  const pos = 100 * (Math.log(r.implied_value_usd) - Math.log(r.value_low_usd)) /
    Math.max(0.01, Math.log(r.value_high_usd) - Math.log(r.value_low_usd));
  $('drawer').innerHTML = `
    <button class="ghost close" id="closeDrawer" type="button">Close ✕</button>
    <div class="sub">#${r.rank} · ${esc(r.category || 'Uncategorised')} · <span class="tier ${r.tier}">${r.tier} farm</span>
      ${r.watchlist ? '· <span class="badge watch">WATCHLIST</span>' : '· early radar (below $50M floor)'}</div>
    <h2>${esc(r.name)}</h2>
    <div class="sub">Records no token in the frozen snapshot · ${esc(r.chains.join(', ') || 'chain unknown')}</div>
    <div class="bigval">${money(r.implied_value_usd)} <small>implied launch value · ${(r.implied_value_usd / r.tvl_usd).toFixed(2)}× TVL</small></div>
    <div class="sub">Estimated P(launch in ~24m) <b>${Math.round(r.launch_probability * 100)}%</b> — an estimate, not a promise ·
      expected value <b>${money(r.expected_value_usd)}</b> (EV rank #${r.ev_rank} of ${R.rows.length}) ·
      category base rate ${(r.base_rate * 100).toFixed(0)}% already record a token</div>
    <div class="sub">Two models, one ensemble: comps <b>${money(r.comps_value_usd)}</b> (weight 0.4) · ` +
      `regression <b>${money(r.regression_value_usd)}</b> (weight 0.6, category factor ${r.regression_category_factor.toFixed(2)}×)` +
      `${Math.max(r.comps_value_usd, r.regression_value_usd) / Math.min(r.comps_value_usd, r.regression_value_usd) >= 3
        ? ' — the models disagree by 3×+, so treat the ensemble as rough' : ''}</div>
    <div class="rangebar"><i style="left:${Math.min(98, Math.max(1, pos))}%"></i></div>
    <div class="rangelabels"><span>Bear ${money(r.value_low_usd)}</span><span>leave-one-out residual quartiles</span><span>Bull ${money(r.value_high_usd)}</span></div>
    <div class="facts">
      <div class="fact"><div class="k">TVL</div><div class="v">${money(r.tvl_usd)}</div></div>
      <div class="fact"><div class="k">7d change</div><div class="v">${pct(r.change_7d)}</div></div>
      <div class="fact"><div class="k">Age, no token</div><div class="v">${age(r.age_days)}</div></div>
      <div class="fact"><div class="k">Confidence</div><div class="v">${r.confidence}/100</div></div>
      <div class="fact"><div class="k">Peer sample</div><div class="v">n=${r.comp_n}</div></div>
      <div class="fact"><div class="k">Listed</div><div class="v">${esc(r.listed_at || 'unknown')}</div></div>
    </div>
    <h3>Farm plan — ${r.tier} tier · $${r.farm_capital_usd} capital cap · ${r.farm_weeks} weeks</h3>
    <ol class="steps">${r.farm_steps.map((x) => `<li>${esc(x)}</li>`).join('')}</ol>
    <p class="note">No points program or airdrop is guaranteed by this board. Verify on the
      protocol's own channels, use one honest wallet, and size the position as money you can lose.</p>
    <h3>Why this value (comps model factors)</h3>
    <div class="factors">
      ${factorBar('Comp multiple', f.multiple, 0.7)}
      ${factorBar('TVL capture', f.capture, 1)}
      ${factorBar('Scale', f.scale, 1.25)}
      ${factorBar('Momentum 7d', f.momentum, 1.35)}
      ${factorBar('Maturity', f.maturity, 1)}
      ${factorBar('Chain breadth', f.breadth, 1.12)}
    </div>
    <h3>Why this launch probability (logit terms)</h3>
    <div class="factors">
      ${[['Category base − discount', r.prob_terms.base], ['Age profile', r.prob_terms.age],
         ['TVL scale', r.prob_terms.tvl], ['Momentum 7d', r.prob_terms.momentum],
         ['Chain breadth', r.prob_terms.breadth]]
        .map(([label, v]) => `<div><span>${label}</span><span class="bar"><i style="width:${Math.min(100, Math.abs(v) * 45)}%"></i></span><b>${v >= 0 ? '+' : ''}${v.toFixed(2)}</b></div>`).join('')}
    </div>
    <p class="note">P = σ(sum of terms), clamped to 3–85%. The category term starts from how often
      ${esc(r.category || 'uncategorised')} protocols already record a token, then discounts for
      ${esc(r.name)} not having launched yet.</p>
    <h3>Risks before you farm</h3>
    <ul class="risks">${r.risks.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>`;
  $('drawer').hidden = false;
  $('scrim').hidden = false;
  $('closeDrawer').addEventListener('click', closeDetail);
  render();
}
function closeDetail() {
  state.detail = '';
  $('drawer').hidden = true;
  $('scrim').hidden = true;
  render();
}
$('scrim').addEventListener('click', closeDetail);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeDetail(); });

/* ---------- events ---------- */
$('q').addEventListener('input', (e) => { state.q = e.target.value; state.showAll = false; render(); });
$('cat').addEventListener('change', (e) => { state.cat = e.target.value; render(); });
$('chain').addEventListener('change', (e) => { state.chain = e.target.value; render(); });
$('sort').addEventListener('change', (e) => { state.sort = e.target.value; render(); });
$('watchOnly').addEventListener('change', (e) => { state.watch = e.target.checked; render(); });
$('minTvl').addEventListener('input', (e) => { state.minTvl = Number(e.target.value); render(); });
$('tierChips').addEventListener('click', (e) => {
  const chip = e.target.closest('[data-tier]');
  if (chip) { state.tier = chip.dataset.tier; render(); }
});
$('showAll').addEventListener('click', () => { state.showAll = !state.showAll; render(); });
$('reset').addEventListener('click', () => {
  Object.assign(state, { q: '', cat: '', chain: '', tier: '', sort: 'implied', watch: false, minTvl: 5, showAll: false });
  render();
});

render();
if (state.detail) openDetail(state.detail);
