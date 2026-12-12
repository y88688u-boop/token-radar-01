# Token Radar — comps-v2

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
costed, timed steps. No airdrop is promised; "records no token" is
DefiLlama's record, not proof.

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
