/**
 * BTC scalp race bot — btc-race-4h-20261201-1000.
 *
 * Trades cbBTC (CBBTC) on 1-minute bars, long only, $1,000 paper start.
 * Node 22, erasable TypeScript only, plus the vendored bars SDK shim.
 *
 * Design (one position, at most one order per bar, target-weight control):
 *
 * 1. Trend rider. Enters fully when the 60-bar return tops +0.80% for two
 *    bars running (a confirmed multi-hour up-move, not a one-bar spike) and
 *    exits fully when the 60-bar return falls below -1.50% or the price
 *    trails 1.00% under its peak since entry. The dev window is mostly
 *    chop with one real rally, so the rider sits in cash through the noise
 *    and only rides a confirmed trend.
 *
 * 2. Trim layer (only while riding). Steps the target weight down by one
 *    12% slice on a 1-bar close more than 12 bps under the last one, and
 *    back up on a 1-bar close more than 12 bps over it, never below 76%
 *    invested, with a 6-bar cooldown between steps. It banks a little of
 *    each pullback and re-adds on strength, and it keeps the bot trading
 *    while a trend runs instead of sitting on a single entry.
 *
 * 3. Pace keeper (always on). If no order has filled for 10 bars, it steps
 *    the target weight by one slice toward the middle of its band (down
 *    when above half, up otherwise). A 4-hour race window has only 240
 *    bars and the guardrail needs 20 trades, so the bot must trade from
 *    bar 2 — it cannot wait 60 bars for trend history first. Each forced
 *    step is one $120 slice, so a full round trip costs about $0.17 in
 *    fees, slippage and impact: cheap insurance for the guardrail.
 *
 * Rebalancing: a trade fires only when the weight gap is worth at least
 * $110, so every buy is >= $100 notional and every sell is >= $100 of
 * value unless it empties the position. One order per reply, max
 * slippage 200 bps.
 *
 * Deterministic: no clock, no network, no randomness; every decision is
 * a pure function of the bars seen so far. The two graded executions
 * therefore produce byte-identical action logs.
 */

import { runBars } from "./vendor/makefun-bars.ts";
import type { BarsState, Batch, OrderInput } from "./vendor/makefun-bars.ts";

const SYMBOL = "CBBTC";

// --- trend rider ---
const ENTER_LOOKBACK = 60; // bars for the entry return
const ENTER_BPS = 80; // +0.80% over 60 bars
const ENTER_CONFIRM = 2; // consecutive bars above the entry line
const EXIT_LOOKBACK = 60; // bars for the exit return
const EXIT_BPS = 150; // -1.50% over 60 bars
const TRAIL_BPS = 100; // -1.00% under the peak since entry

// --- weight steps ---
const SLICE = 0.12; // one slice, as a share of equity (~$120)
const FLAT_CAP = 0.36; // at most three slices while the rider is out
const RIDE_FLOOR = 0.76; // never below 76% invested while riding
const TRIM_THR_BPS = 12; // 1-bar move that triggers a trim step
const TRIM_COOLDOWN = 6; // bars between trim steps

// --- pace keeper ---
const PACE_GAP = 10; // bars without a fill before a forced step

const MIN_TRADE_UNITS = 110_000_000n; // $110: every order stays >= $100
const MIN_NOTIONAL_UNITS = 100_000_000n; // $100, the replay's minimum
const MAX_SLIPPAGE_BPS = 200;

class Bot {
  closes: number[] = []; // close prices (raw units), oldest first
  bar = 0; // batches answered (warm-up included)
  riding = false;
  confirm = 0; // consecutive bars above the entry line
  weight = 0; // target weight: 0..FLAT_CAP flat, RIDE_FLOOR..1 riding
  lastStep = -1e9; // bar of the last weight step
  lastTrade = -1e9; // bar of the last filled order
  peakSinceEntry = 0; // highest close since the rider entered

  onBatch(state: BarsState, batch: Batch): OrderInput[] {
    // A fill decided on the previous bar lands in this batch.
    for (const f of batch.fills) {
      if (f.status === "filled") {
        this.lastTrade = this.bar;
        break;
      }
    }
    let bar: { c: string } | undefined;
    for (const b of batch.bars) {
      if (b.symbol === SYMBOL) {
        bar = b;
        break;
      }
    }
    if (bar === undefined) return [];
    const close = Number(bar.c);
    this.closes.push(close);
    this.bar += 1;
    // Warm-up bars build history but never trade.
    if (state.warmingUp) return [];

    const n = this.closes.length;
    if (n < 2) return [];

    const r1 = (close / this.closes[n - 2] - 1) * 10000;
    const r60 =
      n >= EXIT_LOOKBACK + 1
        ? (close / this.closes[n - EXIT_LOOKBACK - 1] - 1) * 10000
        : 0;
    const rEnter =
      n >= ENTER_LOOKBACK + 1
        ? (close / this.closes[n - ENTER_LOOKBACK - 1] - 1) * 10000
        : 0;

    // --- trend rider on/off (needs 60 bars of history) ---
    if (n >= EXIT_LOOKBACK + 1) {
      if (this.riding) {
        this.peakSinceEntry = Math.max(this.peakSinceEntry, close);
        const trail = (close / this.peakSinceEntry - 1) * 10000;
        if (r60 < -EXIT_BPS || trail < -TRAIL_BPS) {
          this.riding = false;
          this.confirm = 0;
          this.weight = 0;
        }
      } else {
        this.confirm = rEnter > ENTER_BPS ? this.confirm + 1 : 0;
        if (this.confirm >= ENTER_CONFIRM) {
          this.riding = true;
          this.weight = 1;
          this.confirm = 0;
          this.peakSinceEntry = close;
        }
      }
    }

    // --- weight steps ---
    const lo = this.riding ? RIDE_FLOOR : 0;
    const hi = this.riding ? 1 : FLAT_CAP;
    if (this.bar - this.lastStep >= TRIM_COOLDOWN) {
      if (r1 > TRIM_THR_BPS) {
        if (this.weight < hi - 1e-9) {
          this.weight = Math.min(hi, this.weight + SLICE);
          this.lastStep = this.bar;
        }
      } else if (r1 < -TRIM_THR_BPS) {
        if (this.weight > lo + 1e-9) {
          this.weight = Math.max(lo, this.weight - SLICE);
          this.lastStep = this.bar;
        }
      }
    }
    // Pace keeper: never go longer than PACE_GAP bars without a fill.
    // Deliberately not gated on the trend: its job is cadence for the
    // 20-trade guardrail, and each step is only one small slice.
    if (this.bar - this.lastTrade >= PACE_GAP) {
      if (this.weight > lo + 1e-9 && (this.weight > 0.5 || !this.riding)) {
        this.weight = Math.max(lo, this.weight - SLICE);
        this.lastStep = this.bar;
      } else if (this.weight < hi - 1e-9) {
        this.weight = Math.min(hi, this.weight + SLICE);
        this.lastStep = this.bar;
      }
    }

    // --- rebalance toward the target (at most one order) ---
    const held = state.positions.get(SYMBOL);
    const heldQty = held === undefined ? 0n : held.qty;
    const equity = Number(state.equity); // micro-USDC
    if (equity <= 0) return [];
    const curValue = Number(state.value(SYMBOL, heldQty));
    const curW = curValue / equity;
    const diff = this.weight - curW;
    if (Math.abs(diff) * equity < Number(MIN_TRADE_UNITS)) return [];
    if (diff > 0) {
      let notional = BigInt(Math.floor(diff * equity));
      if (notional > state.cash) notional = state.cash;
      if (notional < MIN_NOTIONAL_UNITS) return [];
      return [
        {
          side: "buy",
          symbol: SYMBOL,
          notional_quote_units: notional,
          max_slippage_bps: MAX_SLIPPAGE_BPS,
        },
      ];
    }
    // qty = value * 10^7 / price (value = qty * price / 10^7 at these scales).
    const valueUnits = BigInt(Math.floor(-diff * equity));
    let qty = (valueUnits * 10_000_000n) / BigInt(bar.c);
    if (qty <= 0n) return [];
    if (qty >= heldQty) {
      qty = heldQty;
    } else if (state.value(SYMBOL, qty) < MIN_NOTIONAL_UNITS) {
      return [];
    }
    return [
      {
        side: "sell",
        symbol: SYMBOL,
        qty,
        max_slippage_bps: MAX_SLIPPAGE_BPS,
      },
    ];
  }
}

const bot = new Bot();
await runBars({ onBatch: (state, batch) => bot.onBatch(state, batch) });
