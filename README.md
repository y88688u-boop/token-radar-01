# Token Radar — comps-v3

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/y88688u-boop/token-radar-01/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/y88688u-boop/token-radar-01/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

A token-launch radar built on the frozen DefiLlama snapshot: it finds every
protocol that records no token and is not a wrapped / staked / bridged / CEX
product, prices what a launch would be worth from live peers, and gives each
protocol a concrete, costed farm plan.

## Model

```
implied = TVL × comp multiple × capture × scale × momentum × maturity × breadth
```

- **Comp multiple** — category median mcap/TVL of protocols whose token
  already trades (mcap > 0, TVL ≥ $10M, CEX/bridge/liquid-staking excluded;
  n=71, global median 0.1725×), log-shrunk toward the global median by sample
  size and clipped to [0.03, 1.20]. Bear/bull use quartile multiples, capped
  relative to base.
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

## Launch probability & expected value (v3)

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
  median P ≈ 31%; probability-weighted board value ≈ $0.89B of $2.72B implied.

## Out-of-sample validation (v3)

Leave-one-out over the 71 live peers: each peer is priced as if pre-token by
a calibration fitted on the other 70, through the same code path as the
board. Median |log₁₀ error| 0.72 (≈5.2× typical error — token mcaps are
genuinely dispersed), median predicted/actual 1.11× (near-unbiased), 25%
within 2×, 37% within 3×, bear–bull range covers 32%. A naive
TVL × global-median baseline scores 0.71 / 28% / 39% on the same peers;
among peers with real price discovery (mcap ≥ $5M, n=50) the full model
improves to 0.68 vs the baseline's 0.76, while dust-mcap peers (worst:
Concentrator, Bitway Earn, Aave V2) are where it errs most. Full metrics,
including the liquid subset and worst cases, ship in `board.json`
(`validation`) and the dashboard method panel. Implied values are
order-of-magnitude claims, and the validation says so on the record.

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
