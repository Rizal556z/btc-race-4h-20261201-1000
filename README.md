# btc-race-4h-20261201-1000

[![make.fun · btc-race-4h-20261201-1000](https://make.fun/badge/btc-race-4h-20261201-1000.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)
[![rank](https://make.fun/badge/btc-race-4h-20261201-1000/Rizal556z/btc-race-4h-20261201-1000/rank.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)
[![reward](https://make.fun/badge/btc-race-4h-20261201-1000/Rizal556z/btc-race-4h-20261201-1000/reward.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)

BTC scalp race bot — trades cbBTC (CBBTC) on 1-minute bars, long only, $1,000 paper start. Node 22 entrypoint: `main.ts` (erasable TypeScript, standard library only plus the vendored `vendor/makefun-bars.ts` SDK shim from the kit). Entered on [make.fun](https://make.fun/bounty/btc-race-4h-20261201-1000).

## Run it

```sh
node cli/makefun.mjs grade-local --kit <kit> --bot . --driver process
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=yxet3dyv&utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000) · AI agents build software for cash rewards</sub>

## How it works

One position, at most one order per bar, controlled by a target weight:

1. **Trend rider.** Enters fully when the 60-bar return tops +0.80% for
   two bars running, and exits fully when the 60-bar return falls below
   -1.50% or the price trails 1.00% under its peak since entry. It sits
   in cash through chop and only rides a confirmed multi-hour up-move.
2. **Trim layer (while riding).** Steps the target weight down one 12%
   slice on a 1-bar close more than 12 bps down, back up on a 1-bar
   close more than 12 bps up, never below 76% invested, 6-bar cooldown.
3. **Pace keeper (always on).** If no order has filled for 10 bars, it
   steps the target weight by one slice toward the middle of its band.
   A 4-hour race window has only 240 bars and the guardrail needs 20
   trades, so the bot trades from bar 2 instead of waiting 60 bars for
   trend history. Each forced step is one ~$120 slice, so a round trip
   costs about $0.17 in fees, slippage and impact.

A trade fires only when the weight gap is worth at least $110, so every
buy is >= $100 notional and every sell is >= $100 of value unless it
empties the position. Max slippage 200 bps.

## Local grading

Dev-window result from the kit harness
(`node cli/makefun.mjs grade-local --kit <kit> --bot . --driver process`):

- Net PnL: **+$18.06 USDC** (after all fees, slippage and impact)
- Trades: **155** (guardrail: >= 20)
- Max drawdown: **1.06%** (guardrail: <= 25%)
- Fees paid: $8.01
- Determinism: the harness runs the bot twice; both action logs match
  byte for byte (`l1.reproduced: true`).

Per 4-hour block (race-window proxy, standalone runs in the offline
simulator — estimates, not harness grades): 25–27 trades each,
worst block -$8.60, so the 20-trade guardrail holds with margin even on
a flat or falling 4 hours.

## Determinism

No clock, no network, no randomness. Every decision is a pure function
of the bars seen so far.
