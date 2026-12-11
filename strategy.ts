// Pump.fun paper-trading bot: small probes on fresh launches, runners on strength.
//
// Idea (from measuring the dev window, Nov 2-3 2026, 1222 mints):
//   - The market is a bleed: the median coin keeps ~86% of its launch price after a
//     day and brief spikes almost always revert (after a +50% runup, 89% of coins end
//     below 0.85x of the crossing price within 2500 slots). Buying momentum and
//     holding loses; the pilot momentum bot lost -9.6 SOL doing exactly that.
//   - The only durable payoff is the completion tail: 7 tradeable coins in the dev
//     window ran to the 14.7x completion cap. They all opened with explosive early
//     inflow, but so did ~300 coins that faded, so the entry must be CHEAP and the
//     size must only grow while the coin keeps proving itself.
//   - So: a tiny probe (0.02 SOL) on every filtered fresh launch, exited fast
//     (+15% take-profit / -12% stop / 25-slot cap). On a take-profit, half is sold
//     and half becomes a runner: it only gets more size while the price keeps
//     stepping up with positive flow, and it is trailed out on the first real fade.
//     Losers cost a probe; runners pay for all of them.
//
// Deterministic by construction: no clock, no environment, no randomness; every
// decision is a pure function of the batches fed in, iterated over
// insertion-ordered maps.

import type { Batch, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  /** Probe size per fresh launch (lamports). */
  probeLamports: number;
  /** Smallest probe worth sending (lamports); also the min-bar round-trip size. */
  minProbeLamports: number;
  /** Youngest/oldest age (slots since CreateEvent) at which a probe may be decided. */
  probeMinAge: number;
  probeMaxAge: number;
  /** Rug filters at probe time. */
  maxBuyers: number;
  maxDevBuyLamports: number;
  minRealSolLamports: number;
  /** Skip the launch when the creator has already sold. */
  skipDevSold: boolean;
  /** Skip the launch when its price already ran past this multiple of create. 0 = off. */
  maxRunupBps: number;
  /** Probe exits (bps vs own ledger basis). */
  probeTpBps: number;
  probeSlBps: number;
  /** Probe max hold, in slots from its buy fill. */
  probeMaxHold: number;
  /** Share of the position sold at the probe take-profit (bps); the rest becomes a runner. */
  tpPartBps: number;
  /** Runner adds: price multiples (bps over entry) at which to add, in order. */
  addAtBps: number[];
  /** Lamports per runner add. */
  addLamports: number;
  /** Most lamports ever put into one runner (probe + adds). */
  maxRunnerLamports: number;
  /** Trailing stop: arms once the runner is up this much (bps), exits on a fall of this much from peak. */
  trailArmBps: number;
  trailBps: number;
  /** Runner exits on creator sell / fade / staleness. */
  exitOnDevSell: boolean;
  fadeWindow: number;
  fadeNetLamports: number;
  staleSlots: number;
  /** Most runners held at once (the rest of the 5 position slots are for probes). */
  maxRunners: number;
  /** Slots to wait after an exit before the same mint may be probed again. */
  cooldown: number;
  /** Most probe entries per mint over the run. */
  maxEntries: number;
  /** Slippage allowed on buys (bps). 10000 = fill at whatever the curve gives. */
  buySlipBps: number;
  // --- Completion-chaser sleeve ---
  /** Buy when a coin's real SOL first reaches this (lamports) after the early window. 0 = off. */
  chaseRqLamports: number;
  /** Only chase coins whose crossing happens after this age (slots): instant completers are excluded. */
  chaseMinAge: number;
  /** Lamports per chase buy. */
  chaseLamports: number;
  /** Chase exits (bps vs own ledger basis). */
  chaseTpBps: number;
  chaseSlBps: number;
  /** Chase max hold, in slots from its buy fill. */
  chaseMaxHold: number;
  /** Most chase positions open at once. */
  maxChasers: number;
  // --- Bar-filler (broad probe) ---
  /** Distinct-mint pace target: keep filled-coin count on pace to reach this many
   *  by paceHorizonSlots after the first batch (the final window is ~100k slots). */
  paceTargetCoins: number;
  paceHorizonSlots: number;
  /** Broad probe: size and exits (tight, cheap). 0 lamports = off. */
  broadLamports: number;
  broadTpBps: number;
  broadSlBps: number;
  broadMaxHold: number;
  broadMaxBuyers: number;
}

export const DEFAULT_PARAMS: Params = {
  probeLamports: 20_000_000,
  minProbeLamports: 10_000_000,
  probeMinAge: 0,
  probeMaxAge: 3,
  maxBuyers: 4,
  maxDevBuyLamports: 2_500_000_000,
  minRealSolLamports: 1_000_000_000,
  skipDevSold: true,
  maxRunupBps: 13000,
  probeTpBps: 5000,
  probeSlBps: 1200,
  probeMaxHold: 100,
  tpPartBps: 10000,
  addAtBps: [5000, 10000],
  addLamports: 50_000_000,
  maxRunnerLamports: 200_000_000,
  trailArmBps: 2000,
  trailBps: 3000,
  exitOnDevSell: true,
  fadeWindow: 25,
  fadeNetLamports: -1_000_000_000,
  staleSlots: 1000,
  maxRunners: 3,
  cooldown: 150,
  maxEntries: 2,
  buySlipBps: 10000,
  chaseRqLamports: 50_000_000_000,
  chaseMinAge: 10,
  chaseLamports: 1_000_000_000,
  chaseTpBps: 6000,
  chaseSlBps: 2000,
  chaseMaxHold: 2500,
  maxChasers: 3,
  paceTargetCoins: 35,
  paceHorizonSlots: 100000,
  broadLamports: 10_000_000,
  broadTpBps: 800,
  broadSlBps: 800,
  broadMaxHold: 10,
  broadMaxBuyers: 10,
};

const LAMPORTS = 1_000_000_000;
/** Curve fees on a sell: protocol 95 bps + creator 30 bps. */
const SELL_FEE_BPS = 125n;
const BPS = 10_000n;

interface Tick {
  slot: number;
  isBuy: boolean;
  sol: bigint;
  user: Pubkey;
}

interface Coin {
  mint: Pubkey;
  createSlot: number;
  creator: Pubkey;
  vq0: bigint;
  vt0: bigint;
  devBuy: bigint;
  devSold: boolean;
  buyers: Set<Pubkey>;
  bought: bigint;
  sold: bigint;
  trades: number;
  lastTradeSlot: number;
  recent: Tick[];
  entries: number;
  lastExit: number;
  done: boolean;
  complete: boolean;
  /** True once the probe window for this mint has passed (age > probeMaxAge). */
  probeDone: boolean;
  /** True once a chase buy was sent for this mint. */
  chased: boolean;
}

interface Held {
  mint: Pubkey;
  /** Slot the first buy of this position filled. */
  openedSlot: number;
  /** Lamports spent on buys (quote + tx fees) minus lamports received from sells. */
  spent: bigint;
  received: bigint;
  /** Total lamports ever spent on buys for this position (probe + adds). */
  invested: bigint;
  /** Best mark-to-market value seen (lamports, net of sell fees and one tx fee). */
  peakValue: bigint;
  /** Entry decision price (vq/vt) of the probe buy, as a ratio pair. */
  entryVq: bigint;
  entryVt: bigint;
  /** Runner phase: false while it is still a probe, true after the first take-profit. */
  runner: boolean;
  /** Which addAtBps step is next (index into params.addAtBps). */
  addStep: number;
  /** A sell is already in flight for this mint. */
  selling: boolean;
  /** Filled at least once (guards against exiting a position that never landed). */
  filled: boolean;
  /** True when this position is a completion-chaser (different exit rules). */
  chaser: boolean;
  /** True when this position is a bar-filler broad probe (tight exits). */
  broad: boolean;
}

export interface Strategy {
  onBatch(state: BotState, batch: Batch): OrderInput[];
}

/** What selling `tokens` against (vq, vt) would pay after curve fees (before tx fee). */
function sellValue(tokens: bigint, vq: bigint, vt: bigint): bigint {
  if (tokens <= 0n || vt <= 0n) return 0n;
  const q = (tokens * vq) / (vt + tokens);
  return q - (q * SELL_FEE_BPS + BPS - 1n) / BPS;
}

export function createStrategy(p: Params = DEFAULT_PARAMS): Strategy {
  const coins = new Map<Pubkey, Coin>();
  const held = new Map<Pubkey, Held>();
  /** Mints with a probe buy sent but not yet filled, by mint: decision price pair. */
  const pendingProbe = new Map<Pubkey, { vq: bigint; vt: bigint; amount: bigint }>();
  /** Mints with a runner add sent but not yet filled. */
  const pendingAdd = new Map<Pubkey, bigint>();
  /** Mints with a chase buy sent but not yet filled. */
  const pendingChase = new Set<Pubkey>();
  /** Mints with a broad probe buy sent but not yet filled. */
  const pendingBroad = new Set<Pubkey>();
  /** Distinct mints with a filled buy (probe, broad or chase): the min-bar count. */
  const countedCoins = new Set<Pubkey>();
  /** Slot of the first batch seen (pace anchor). */
  let firstSlot = -1;

  const coinOf = (mint: Pubkey): Coin => {
    let c = coins.get(mint);
    if (c === undefined) {
      c = {
        mint,
        createSlot: -1,
        creator: '',
        vq0: 0n,
        vt0: 1n,
        devBuy: 0n,
        devSold: false,
        buyers: new Set(),
        bought: 0n,
        sold: 0n,
        trades: 0,
        lastTradeSlot: -1,
        recent: [],
        entries: 0,
        lastExit: -1e12,
        done: false,
        complete: false,
        probeDone: false,
        chased: false,
      };
      coins.set(mint, c);
    }
    return c;
  };

  /** Net flow (buys minus sells, lamports) over the last `w` slots, pruning old ticks. */
  const flow = (c: Coin, now: number, w: number): bigint => {
    const from = now - w;
    let drop = 0;
    while (drop < c.recent.length && c.recent[drop]!.slot <= from) drop++;
    if (drop > 0) c.recent.splice(0, drop);
    let net = 0n;
    for (const t of c.recent) net += t.isBuy ? t.sol : -t.sol;
    return net;
  };

  const priceOf = (c: Coin, state: BotState): { vq: bigint; vt: bigint } | null => {
    const curve = state.curves.get(c.mint);
    if (curve === undefined || curve.complete) return null;
    return { vq: curve.virtual_quote_reserves, vt: curve.virtual_token_reserves };
  };

  return {
    onBatch(state, batch) {
      const now = batch.slot;
      if (firstSlot < 0) firstSlot = now;
      const tx = state.txFeeLamports();
      const cap = state.hello.caps.max_orders_per_batch;

      // --- Read this batch's events into the per-coin tapes. ---
      for (const e of batch.events) {
        if (e.event === 'CreateEvent') {
          const c = coinOf(e.mint);
          c.createSlot = e.slot;
          c.creator = e.creator;
          c.vq0 = BigInt(e.virtual_quote_reserves);
          c.vt0 = BigInt(e.virtual_token_reserves);
          c.lastTradeSlot = e.slot;
        } else if (e.event === 'TradeEvent') {
          const c = coinOf(e.mint);
          const sol = BigInt(e.sol_amount);
          const isDev = e.user === c.creator;
          c.trades += 1;
          c.lastTradeSlot = e.slot;
          c.recent.push({ slot: e.slot, isBuy: e.is_buy, sol, user: e.user });
          if (e.is_buy) {
            c.bought += sol;
            if (isDev && e.slot === c.createSlot) c.devBuy += sol;
            else if (!isDev) c.buyers.add(e.user);
          } else if (isDev) {
            c.devSold = true;
          } else {
            c.sold += sol;
          }
        } else {
          const c = coinOf(e.mint);
          c.complete = true;
          c.done = true;
        }
      }

      // --- Fold fills into the ledger. ---
      for (const f of batch.fills) {
        if (f.client_id.startsWith('_')) {
          // Harness close (complete / flatten / writeoff): position is gone.
          const h = held.get(f.mint);
          if (h !== undefined) {
            if (f.status === 'filled') h.received += BigInt(f.quote_lamports);
            held.delete(f.mint);
            const c = coins.get(f.mint);
            if (c !== undefined) c.lastExit = now;
          }
          pendingProbe.delete(f.mint);
          pendingAdd.delete(f.mint);
          pendingChase.delete(f.mint);
          pendingBroad.delete(f.mint);
          continue;
        }
        const h = held.get(f.mint);
        if (f.side === 'buy' && f.status === 'filled') {
          const quote = BigInt(f.quote_lamports);
          const fee = BigInt(f.tx_fee_lamports);
          if (h === undefined) {
            const probe = pendingProbe.get(f.mint);
            pendingProbe.delete(f.mint);
            pendingAdd.delete(f.mint);
            held.set(f.mint, {
              mint: f.mint,
              openedSlot: f.slot,
              spent: quote + fee,
              received: 0n,
              invested: quote,
              peakValue: 0n,
              entryVq: probe?.vq ?? 0n,
              entryVt: probe?.vt ?? 1n,
              runner: false,
              addStep: 0,
              selling: false,
              filled: true,
              chaser: pendingChase.has(f.mint),
              broad: pendingBroad.has(f.mint),
            });
            pendingChase.delete(f.mint);
            pendingBroad.delete(f.mint);
            countedCoins.add(f.mint);
          } else {
            h.spent += quote + fee;
            h.invested += quote;
            h.filled = true;
            if (pendingAdd.has(f.mint)) pendingAdd.delete(f.mint);
          }
        } else if (f.side === 'buy' && f.status !== 'filled') {
          // A chase buy that never filled must not burn the chase: clear
          // the chased marker and hand the entry back, so the mint can be
          // chased again later (S1). Without this a failed chase loses one
          // chase slot permanently for the rest of the window.
          const wasChase = pendingChase.has(f.mint);
          pendingProbe.delete(f.mint);
          pendingAdd.delete(f.mint);
          pendingChase.delete(f.mint);
          pendingBroad.delete(f.mint);
          if (wasChase) {
            const c = coins.get(f.mint);
            if (c !== undefined) {
              c.chased = false;
              if (c.entries > 0) c.entries--;
            }
          }
        } else if (f.side === 'sell' && f.status === 'filled') {
          if (h !== undefined) {
            h.received += BigInt(f.quote_lamports);
            h.selling = false;
          }
        } else if (f.side === 'sell' && f.status !== 'filled') {
          if (h !== undefined) h.selling = false;
        }
      }
      // Drop held records whose position vanished without a fill we saw (defensive).
      for (const [mint, h] of held) {
        if (!state.positions.has(mint) && !h.selling) {
          let buyPending = false;
          for (const po of state.pending.values()) {
            if (po.order.mint === mint && po.order.side === 'buy') buyPending = true;
          }
          if (!buyPending && !pendingProbe.has(mint)) {
            held.delete(mint);
            const c = coins.get(mint);
            if (c !== undefined && h.filled) c.lastExit = now;
          }
        }
      }

      const orders: OrderInput[] = [];
      const marks = new Map<Pubkey, { vq: bigint; vt: bigint }>();
      for (const m of batch.marks) {
        marks.set(m.mint, { vq: BigInt(m.virtual_quote_reserves), vt: BigInt(m.virtual_token_reserves) });
      }
      const valueNow = (mint: Pubkey): { value: bigint; vq: bigint; vt: bigint } | null => {
        const pos = state.positions.get(mint);
        if (pos === undefined) return null;
        let mk = marks.get(mint);
        if (mk === undefined) {
          const curve = state.curves.get(mint);
          if (curve === undefined) return null;
          mk = { vq: curve.virtual_quote_reserves, vt: curve.virtual_token_reserves };
        }
        return { value: sellValue(pos.token_amount, mk.vq, mk.vt) - tx, vq: mk.vq, vt: mk.vt };
      };
      const pendingSell = (mint: Pubkey): boolean => {
        for (const po of state.pending.values()) {
          if (po.order.mint === mint && po.order.side === 'sell') return true;
        }
        return false;
      };
      const pendingBuy = (mint: Pubkey): boolean => {
        for (const po of state.pending.values()) {
          if (po.order.mint === mint && po.order.side === 'buy') return true;
        }
        return false;
      };

      // --- Exits first. ---
      for (const [mint, h] of held) {
        if (orders.length >= cap) break;
        const pos = state.positions.get(mint);
        if (pos === undefined || h.selling || pendingSell(mint)) continue;
        const v = valueNow(mint);
        if (v === null) continue;
        const c = coins.get(mint);
        if (c === undefined) continue;
        const basis = h.spent - h.received;
        if (basis <= 0n) continue;
        if (v.value > h.peakValue) h.peakValue = v.value;
        const up = v.value * BPS >= basis * (BPS + BigInt(p.probeTpBps));
        const down = v.value * BPS <= basis * (BPS - BigInt(p.probeSlBps));
        let exitAll = false;
        let exitPart = false;
        if (h.chaser) {
          // Chaser: flat TP / SL / time cap, plus staleness. No trailing: a coin
          // grinding toward the 85 SOL completion cap must be allowed to run.
          if (v.value * BPS >= basis * (BPS + BigInt(p.chaseTpBps))) exitAll = true;
          else if (v.value * BPS <= basis * (BPS - BigInt(p.chaseSlBps))) exitAll = true;
          else if (now - h.openedSlot >= p.chaseMaxHold) exitAll = true;
          else if (now - c.lastTradeSlot >= p.staleSlots) exitAll = true;
        } else if (h.broad) {
          // Bar-filler: the tightest exits; it is here for the distinct-mint
          // count, not for profit, so never let it bleed.
          if (v.value * BPS >= basis * (BPS + BigInt(p.broadTpBps))) exitAll = true;
          else if (v.value * BPS <= basis * (BPS - BigInt(p.broadSlBps))) exitAll = true;
          else if (now - h.openedSlot >= p.broadMaxHold) exitAll = true;
        } else if (!h.runner) {
          if (down) exitAll = true;
          else if (up) exitPart = true;
          else if (now - h.openedSlot >= p.probeMaxHold) exitAll = true;
        } else {
          // Runner: trail from peak once armed, fade, dev sell, staleness.
          if (h.peakValue * BPS >= basis * (BPS + BigInt(p.trailArmBps)) && v.value * BPS <= h.peakValue * (BPS - BigInt(p.trailBps))) exitAll = true;
          if (p.exitOnDevSell && c.devSold) exitAll = true;
          if (flow(c, now, p.fadeWindow) < BigInt(p.fadeNetLamports)) exitAll = true;
          if (now - c.lastTradeSlot >= p.staleSlots) exitAll = true;
        }
        if (!exitAll && !exitPart) continue;
        const tokens = pos.token_amount;
        if (exitPart) {
          const part = (tokens * BigInt(p.tpPartBps)) / BPS;
          if (part > 0n && part < tokens) {
            orders.push({ side: 'sell', mint, token_amount: part, max_slippage_bps: 10000 });
            h.selling = true;
            h.runner = true;
            h.peakValue = 0n;
            continue;
          }
          exitAll = true;
        }
        if (exitAll) {
          orders.push({ side: 'sell', mint, token_amount: tokens, max_slippage_bps: 10000 });
          h.selling = true;
          if (c !== undefined) c.lastExit = now;
          if (!h.runner) {
            // Probe exited whole: never re-probe it soon (cooldown applies via lastExit).
          }
        }
      }

      // --- Runner adds: only into strength, only while flow is still positive. ---
      let runners = 0;
      for (const h of held.values()) if (h.runner) runners++;
      let free = state.freeCashLamports();
      for (const [mint, h] of held) {
        if (orders.length >= cap) break;
        if (!h.runner || h.selling || pendingBuy(mint) || pendingAdd.has(mint)) continue;
        if (h.addStep >= p.addAtBps.length) continue;
        if (h.invested >= BigInt(p.maxRunnerLamports)) continue;
        const pos = state.positions.get(mint);
        if (pos === undefined) continue;
        const v = valueNow(mint);
        if (v === null) continue;
        const c = coins.get(mint);
        if (c === undefined || c.complete) continue;
        // Price must be at least addAtBps[addStep] above the probe entry price.
        const step = BigInt(p.addAtBps[h.addStep]!);
        if (h.entryVq === 0n) continue;
        if (v.vq * h.entryVt * BPS < h.entryVq * v.vt * (BPS + step)) continue;
        // And the recent flow must still be positive.
        if (flow(c, now, p.fadeWindow) < 0n) continue;
        const rq = state.curves.get(mint)?.real_quote_reserves ?? 0n;
        if (rq < BigInt(p.minRealSolLamports)) continue;
        const maxBuy = state.maxBuyLamports(mint);
        let amount = BigInt(p.addLamports);
        if (amount > maxBuy) amount = maxBuy;
        if (amount > BigInt(p.maxRunnerLamports) - h.invested) amount = BigInt(p.maxRunnerLamports) - h.invested;
        if (amount < BigInt(p.minProbeLamports)) continue;
        if (free < amount + tx * 2n) continue;
        orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: p.buySlipBps });
        pendingAdd.set(mint, amount);
        free -= amount + tx;
        h.addStep++;
      }

      // --- Probe entries on fresh launches. ---
      const open = state.committedPositionCount();
      let slotsLeft = state.hello.caps.max_open_positions - open;
      for (const c of coins.values()) {
        if (orders.length >= cap || slotsLeft <= 0) break;
        if (c.done || c.complete || c.probeDone || c.createSlot < 0) continue;
        const age = now - c.createSlot;
        if (age < p.probeMinAge || age > p.probeMaxAge) {
          if (age > p.probeMaxAge) c.probeDone = true;
          continue;
        }
        if (held.has(c.mint) || pendingProbe.has(c.mint) || pendingBuy(c.mint)) continue;
        if (c.entries >= p.maxEntries || now - c.lastExit < p.cooldown) continue;
        if (p.skipDevSold && c.devSold) {
          c.done = true;
          continue;
        }
        if (c.buyers.size > p.maxBuyers) continue;
        if (c.devBuy > BigInt(p.maxDevBuyLamports)) continue;
        const curve = state.curves.get(c.mint);
        if (curve === undefined || curve.complete) continue;
        if (curve.real_quote_reserves < BigInt(p.minRealSolLamports)) continue;
        if (p.maxRunupBps > 0 && c.vq0 > 0n) {
          // runup = (vq/vt) / (vq0/vt0) in bps.
          const run = (curve.virtual_quote_reserves * c.vt0 * BPS) / (curve.virtual_token_reserves * c.vq0);
          if (run > BigInt(p.maxRunupBps)) continue;
        }
        const maxBuy = state.maxBuyLamports(c.mint);
        let amount = BigInt(p.probeLamports);
        if (amount > maxBuy) amount = maxBuy;
        if (amount < BigInt(p.minProbeLamports)) continue;
        if (free < amount + tx * 2n) continue;
        orders.push({ side: 'buy', mint: c.mint, quote_lamports: amount, max_slippage_bps: p.buySlipBps });
        pendingProbe.set(c.mint, { vq: curve.virtual_quote_reserves, vt: curve.virtual_token_reserves, amount });
        free -= amount + tx;
        c.entries++;
        slotsLeft--;
      }

      // --- Bar-filler entries: while the distinct-mint count lags the pace to
      // the target (35 coins by ~100k slots, the final window's length), probe
      // every other fresh launch cheaply so the 20-mint bar is banked early.
      if (p.broadLamports > 0 && countedCoins.size < p.paceTargetCoins) {
        const elapsed = Math.max(0, now - firstSlot);
        const pace = Math.min(1, elapsed / p.paceHorizonSlots);
        const due = Math.ceil(p.paceTargetCoins * pace);
        if (countedCoins.size < due) {
          for (const c of coins.values()) {
            if (orders.length >= cap || slotsLeft <= 0) break;
            if (c.done || c.complete || c.probeDone || c.createSlot < 0) continue;
            const age = now - c.createSlot;
            if (age < p.probeMinAge || age > p.probeMaxAge) continue;
            if (held.has(c.mint) || pendingProbe.has(c.mint) || pendingBroad.has(c.mint) || pendingBuy(c.mint)) continue;
            if (c.entries > 0) continue;
            if (p.skipDevSold && c.devSold) continue;
            if (c.buyers.size > p.broadMaxBuyers) continue;
            if (c.devBuy > BigInt(p.maxDevBuyLamports)) continue;
            const curve = state.curves.get(c.mint);
            if (curve === undefined || curve.complete) continue;
            if (curve.real_quote_reserves < BigInt(p.minRealSolLamports)) continue;
            const maxBuy = state.maxBuyLamports(c.mint);
            let amount = BigInt(p.broadLamports);
            if (amount > maxBuy) amount = maxBuy;
            if (amount < BigInt(p.minProbeLamports)) continue;
            if (free < amount + tx * 2n) continue;
            orders.push({ side: 'buy', mint: c.mint, quote_lamports: amount, max_slippage_bps: p.buySlipBps });
            pendingBroad.add(c.mint);
            free -= amount + tx;
            c.entries++;
            slotsLeft--;
          }
        }
      }

      // --- Completion-chaser entries: a coin whose real SOL first reaches the
      // chase threshold after the early window is grinding toward the 85 SOL
      // completion cap (in dev, 25% of gradual rq>=50 crossers completed).
      if (p.chaseRqLamports > 0) {
        // Count chases already in flight as well as held chaser positions:
        // a chase buy sent but not yet filled (2-slot latency) is invisible
        // to a held-only tally, so a fourth chase could slip past the cap
        // of 3 (S2). A mint leaves the pending set the moment its buy fills
        // and becomes a held chaser, so the two counts never overlap.
        let chasers = pendingChase.size;
        for (const h of held.values()) if (h.chaser) chasers++;
        for (const c of coins.values()) {
          if (orders.length >= cap || slotsLeft <= 0 || chasers >= p.maxChasers) break;
          if (c.done || c.complete || c.chased || c.createSlot < 0) continue;
          const age = now - c.createSlot;
          if (age < p.chaseMinAge) continue;
          if (held.has(c.mint) || pendingChase.has(c.mint) || pendingBuy(c.mint)) continue;
          const curve = state.curves.get(c.mint);
          if (curve === undefined || curve.complete) continue;
          if (curve.real_quote_reserves < BigInt(p.chaseRqLamports)) continue;
          const maxBuy = state.maxBuyLamports(c.mint);
          let amount = BigInt(p.chaseLamports);
          if (amount > maxBuy) amount = maxBuy;
          if (amount < BigInt(p.minProbeLamports)) continue;
          if (free < amount + tx * 2n) continue;
          orders.push({ side: 'buy', mint: c.mint, quote_lamports: amount, max_slippage_bps: p.buySlipBps });
          pendingChase.add(c.mint);
          free -= amount + tx;
          c.chased = true;
          chasers++;
          slotsLeft--;
        }
      }

      return orders;
    },
  };
}
