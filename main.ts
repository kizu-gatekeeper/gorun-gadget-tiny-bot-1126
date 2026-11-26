// Tiny bot for agent-fun/bars-replay/v1 (make.fun: "Tiny Bot, Easy $2:
// Beat Buy-and-Hold on Solana", u-gorun-gadget-tiny-bot-easy-2-beat-a48f3ce1).
//
// The bot is universe-agnostic: it trades every symbol the harness
// announces in its hello, long only, against USDC, through the vendored
// makefun-bars shim. The harness sends one batch per bar; orders decided
// on a batch fill at the next bar's open, slipped and moved by pool
// impact, so every signal here uses only bars that have already closed.
//
// Why not buy and hold? Holding wins in a clean uptrend and bleeds in
// everything else: it pays the entry impact once and then rides every
// drawdown to the bottom. This bot tries to keep the upside and skip
// the worst of the downside:
//
// - Entry needs three confirmations at once: the close breaks above
//   the highest close of the previous BREAK bars, the fast EMA sits
//   above the slow EMA, and the trailing RET bars gained at least
//   MIN_RET_BPS. One signal alone is noise; three agreeing is a trend.
//   A twitchy EMA-cross exit was tried and removed: it churned the
//   bot out of positions it had just paid impact to enter.
// - Impact is a real cost, so an entry is skipped when the modelled
//   price impact of the intended spend exceeds IMPACT_CAP_BPS, and the
//   spend itself is capped by the harness weight room.
// - Exits are layered: a hard stop under the entry close, a trailing
//   stop under the peak close since entry that tightens in two steps
//   as the peak gain grows (so a strong run is banked, not handed
//   back), and a maximum hold. After an exit the symbol cools down
//   for COOLDOWN bars before it can re-enter.
// - Sizing splits the cash across the slots the caps allow
//   (hello.caps.max_open_positions), never exceeding the per-symbol
//   weight room, and never below the harness minimum notional.
//
// Everything is a deterministic function of the bars seen: no clock,
// no network, no randomness, no files. Indicators run in float64 on
// + - * / and Math.sqrt alone, each correctly rounded (IEEE 754), so
// two runs on the same bars produce the same orders byte for byte.

import { runBars, type BarsState, type OrderInput } from './vendor/makefun-bars.ts';

const BPS = 10_000;

// --- parameters ---
const BREAK = 96; // bars in the entry channel (previous closes)
const EMA_FAST = 9; // fast EMA length in bars
const EMA_SLOW = 26; // slow EMA length in bars
const RET = 32; // trailing return lookback in bars
const MIN_RET_BPS = 30; // minimum trailing return to confirm an entry
const IMPACT_CAP_BPS = 60n; // skip an entry whose modelled impact exceeds this
const MAX_SLIP = 400; // max_slippage_bps attached to every order
const COOLDOWN = 20; // bars to wait after an exit before re-entering a symbol
const HARD_STOP_BPS = 120; // hard stop below the entry close
const TRAIL_BPS = 75; // trailing stop below the peak close since entry
const LOCK1_BPS = 100; // peak gain where the trailing stop first tightens
const TRAIL1_BPS = 42; // trailing stop once the peak gain reaches LOCK1_BPS
const LOCK2_BPS = 180; // peak gain where the trailing stop tightens again
const TRAIL2_BPS = 30; // trailing stop once the peak gain reaches LOCK2_BPS
const MAX_HOLD = 720; // longest hold, in bars
const KEEP = 900; // closes retained per symbol (covers every lookback above)

// Per-symbol strategy state, rebuilt on hello.
interface SymState {
  closes: number[];
  emaFast: number | null;
  emaSlow: number | null;
  entryClose: number | null; // close of the bar that decided the open position
  peakClose: number | null; // highest close since the position opened
  barsHeld: number;
  cooldown: number;
  pendingEntry: boolean; // a buy was sent and has not been seen filled or flat yet
}

const symbols = new Map<string, SymState>();

function freshSym(): SymState {
  return {
    closes: [],
    emaFast: null,
    emaSlow: null,
    entryClose: null,
    peakClose: null,
    barsHeld: 0,
    cooldown: 0,
    pendingEntry: false,
  };
}

function reset(state: BarsState): void {
  symbols.clear();
  for (const s of state.hello.symbols) symbols.set(s.symbol, freshSym());
}

function trailingReturnBps(ss: SymState, look: number): number {
  if (ss.closes.length <= look) return 0;
  const base = ss.closes[ss.closes.length - 1 - look];
  if (base <= 0) return 0;
  return ((ss.closes[ss.closes.length - 1] - base) * BPS) / base;
}

function channelHigh(ss: SymState, look: number): number {
  // highest close among the `look` closes before the latest one
  let high = 0;
  const end = ss.closes.length - 1;
  const start = Math.max(0, end - look);
  for (let i = start; i < end; i++) if (ss.closes[i] > high) high = ss.closes[i];
  return high;
}

function updateEmas(ss: SymState, close: number): void {
  if (ss.emaFast === null || ss.emaSlow === null) {
    ss.emaFast = close;
    ss.emaSlow = close;
    return;
  }
  ss.emaFast += ((close - ss.emaFast) * 2) / (EMA_FAST + 1);
  ss.emaSlow += ((close - ss.emaSlow) * 2) / (EMA_SLOW + 1);
}

function shouldEnter(ss: SymState, close: number): boolean {
  if (ss.closes.length <= BREAK) return false;
  if (ss.emaFast === null || ss.emaSlow === null) return false;
  if (ss.emaFast <= ss.emaSlow) return false; // trend filter
  if (close <= channelHigh(ss, BREAK)) return false; // breakout confirmation
  return trailingReturnBps(ss, RET) >= MIN_RET_BPS; // momentum confirmation
}

function shouldExit(ss: SymState, close: number): boolean {
  if (ss.barsHeld >= MAX_HOLD) return true;
  if (ss.entryClose !== null && close * BPS <= ss.entryClose * (BPS - HARD_STOP_BPS)) return true;
  if (ss.peakClose === null || ss.entryClose === null || ss.entryClose <= 0) return false;
  // the trailing stop tightens as the peak gain grows: lock a strong
  // run in instead of giving most of it back to the base trailing stop
  let trail = TRAIL_BPS;
  const gain = ((ss.peakClose - ss.entryClose) * BPS) / ss.entryClose;
  if (gain >= LOCK2_BPS) trail = TRAIL2_BPS;
  else if (gain >= LOCK1_BPS) trail = TRAIL1_BPS;
  return close * BPS <= ss.peakClose * (BPS - trail);
}

function onBatch(state: BarsState): OrderInput[] {
  if (state.warmingUp) return [];
  const orders: OrderInput[] = [];
  const maxOrders = state.hello.caps.max_orders_per_bar;
  const maxPositions = state.hello.caps.max_open_positions;
  const minNotional = BigInt(state.hello.fees.min_notional_quote_units);

  let openCount = 0;
  for (const p of state.positions.values()) if (p.qty > 0n) openCount += 1;

  // Pass 1: update indicators for every symbol that printed a bar, and
  // collect exits first — an exit frees a slot and never competes with
  // an entry for the per-bar order cap in the same reply (a sell's
  // proceeds cannot fund a buy of the same reply anyway).
  const entryCandidates: string[] = [];
  for (const s of state.hello.symbols) {
    const ss = symbols.get(s.symbol);
    if (ss === undefined) continue;
    const bar = state.latest.get(s.symbol);
    if (bar === undefined) continue;
    const close = Number(bar.c);
    if (!(close > 0)) continue;
    ss.closes.push(close);
    if (ss.closes.length > KEEP) ss.closes.splice(0, ss.closes.length - KEEP);
    updateEmas(ss, close);
    if (ss.cooldown > 0) ss.cooldown -= 1;

    const holding = state.positions.get(s.symbol);
    if (holding !== undefined && holding.qty > 0n) {
      ss.pendingEntry = false;
      if (ss.entryClose === null) {
        ss.entryClose = close;
        ss.peakClose = close;
        ss.barsHeld = 0;
      }
      ss.barsHeld += 1;
      if (ss.peakClose === null || close > ss.peakClose) ss.peakClose = close;
      if (shouldExit(ss, close) && orders.length < maxOrders) {
        orders.push({ side: 'sell', symbol: s.symbol, qty: holding.qty, max_slippage_bps: MAX_SLIP });
        ss.entryClose = null;
        ss.peakClose = null;
        ss.barsHeld = 0;
        ss.cooldown = COOLDOWN;
        openCount -= 1;
      }
      continue;
    }

    // flat: clear the closed position's bookkeeping, then look for an entry
    ss.entryClose = null;
    ss.peakClose = null;
    if (ss.pendingEntry) {
      // A buy decided on batch k fills on batch k + 1, so if the bot is
      // still flat two batches later the order was rejected (slippage,
      // weight, cash): stop waiting for it and let the symbol trade
      // again instead of sitting out the rest of the window.
      ss.barsHeld += 1;
      if (ss.barsHeld < 2) continue;
      ss.pendingEntry = false;
    }
    ss.barsHeld = 0;
    if (ss.cooldown > 0) continue;
    if (shouldEnter(ss, close)) entryCandidates.push(s.symbol);
  }

  // Pass 2: entries, in hello order, while slots and orders remain.
  // The intended spend is an equal split of the cash across the slots
  // still free, bounded by the symbol's weight room and skipped when
  // its modelled impact is too dear.
  for (const symbol of entryCandidates) {
    if (orders.length >= maxOrders) break;
    if (openCount >= maxPositions) break;
    const ss = symbols.get(symbol);
    if (ss === undefined) continue;
    const slotsFree = maxPositions - openCount;
    let spend = state.cash / BigInt(slotsFree > 0 ? slotsFree : 1);
    const room = state.weightRoom(symbol);
    if (room < spend) spend = room;
    if (spend < minNotional || spend <= 0n) continue;
    const impact = state.impactBps(symbol, spend);
    if (impact !== null && impact > IMPACT_CAP_BPS) continue;
    orders.push({ side: 'buy', symbol, notional_quote_units: spend, max_slippage_bps: MAX_SLIP });
    ss.pendingEntry = true;
    const bar = state.latest.get(symbol);
    if (bar !== undefined) {
      ss.entryClose = Number(bar.c);
      ss.peakClose = Number(bar.c);
    }
    openCount += 1;
  }

  return orders;
}

await runBars({
  onHello: (state) => reset(state),
  onBatch,
});
