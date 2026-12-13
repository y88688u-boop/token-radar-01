# Token Radar — ensemble-v4

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/y88688u-boop/token-radar-01/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/y88688u-boop/token-radar-01/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

A token-launch radar built on the frozen DefiLlama snapshot: it finds every
protocol that records no token and is not a wrapped / staked / bridged / CEX
product, prices what a launch would be worth from live peers, and gives each
protocol a concrete, costed farm plan.

## Model

```
implied = comps^0.4 × regression^0.6        (geometric ensemble)
comps      = TVL × comp multiple × capture × scale × momentum × maturity × breadth
regression = $16.0M × (TVL/$100M)^0.34 × category factor × capture/momentum/age
```

Two models fitted on the same 71 live peers. The comps model assumes value
scales linearly with TVL; the peers disagree — log mcap on log TVL fits a
slope of 0.34, so the largest TVLs are worth far less per dollar than a
category multiple implies. The regression (shrunk category offsets, 8
pseudo-observations) captures that; the ensemble weight was chosen on
leave-one-out error (below), and each row reports both model values
(`comps_value_usd`, `regression_value_usd`) so disagreement is visible.
Bear/bull = implied × the ensemble's own leave-one-out residual quartiles
(0.20× / 4.59×), a range that actually covered 52% of peers out of sample.

- **Comp multiple** — category median mcap/TVL of protocols whose token
  already trades (mcap > 0, TVL ≥ $10M, CEX/bridge/liquid-staking excluded;
  n=71, global median 0.1725×), log-shrunk toward the global median by sample
  size and clipped to [0.03, 1.20].
- **Capture** — TVL-quality haircut where assets sit in third-party venues
  (Risk Curators 0.5×, Liquidity Manager 0.7×, Yield Aggregator 0.85×).
- **Scale** — larger TVL earns a lower multiple: `clamp((100M/TVL)^0.08, .78, 1.25)`.
- **Momentum** — bounded 7d growth: `1 + 0.35·tanh(change_7d/25)`.
- **Maturity** — surviving without a token: `0.72 + 0.28·(1 − exp(−age/540))`.
- **Breadth** — chain distribution surface, capped at 1.12×.

Each row also carries a 0–100 confidence score (age, growth stability, chain
spread, TVL size, peer sample), snapshot-derived risk flags, and a farm tier
(Core $500 / Standard $250 / Speculative $100 / Watch $25 test) with six
costed, timed steps generated from the protocol's category and features
(momentum-staged entry, category-specific diligence, weekly actions and exit
triggers, cadence scaled to launch odds). No airdrop is promised; "records
no token" is DefiLlama's record, not proof.

## Launch probability & expected value

```
P(launch) = σ(logit(category base rate) − 1.05 + age + TVL + momentum + breadth)
expected  = P(launch) × implied value        ev_rank ranks by expected value
```

- **Base rate** — share of snapshot protocols in the category that already
  record a token (lending ≈ 75% shrunk, risk curators ≈ 23%, global 55%),
  shrunk toward the global share with 12 pseudo-observations, then discounted
  in logit space because board members have not launched yet.
- **Age** peaks near 2 years (too young is too early; much older without a
  token increasingly means never), **TVL** and **chain breadth** add reach,
  **7d momentum** adds heat. Every logit term is reported per row
  (`prob_terms`) so the score can be audited. P is clamped to 3–85% and reads
  as "launches within ~24 months" — an estimate, never a promise. Board
  median P ≈ 31%; probability-weighted board value ≈ $0.65B of $1.93B implied.

## Out-of-sample validation (v4)

Leave-one-out over the 71 live peers: each peer is priced as if pre-token by
both models fitted on the other 70, through the same code path as the board.
Ensemble median |log₁₀ error| **0.66** (≈4.6× typical error — token mcaps
are genuinely dispersed), median predicted/actual 1.08×, **31% within 2×,
42% within 3×**, bear–bull range covers **52%**. The comps model alone
(v3) scores 0.72 / 25% / 37% on the same peers and a naive
TVL × global-median baseline 0.71 / 28% / 39%; among peers with real price
discovery (mcap ≥ $5M, n=50) the ensemble improves to 0.49 vs 0.68
comps-only and 0.76 baseline, while dust-mcap peers (worst: Concentrator,
Aave V2, Bitway Earn) are where it errs most. Full metrics, including the
liquid subset and worst cases, ship in `board.json` (`validation`) and the
dashboard method panel. Implied values are order-of-magnitude claims, and
the validation says so on the record.

## Run

```sh
mkdir -p out
MAKEFUN_OUTPUT_DIR=out node main.ts --input ../token-radar-01-kit/input/snapshot.json
# open out/dashboard/index.html in a browser (static, no network)
node scripts/screenshot.mjs out   # regenerate screenshots/ via headless Chromium
```

Outputs: `out/board.json` (198 rows, whole 40-protocol watchlist covered),
`out/data.js`, `out/dashboard/`, `out/screenshots/`, `out/dossier.json`
(via `vendor/makefun-board.ts`). Node 22+ standard library only; two runs
write identical bytes.
