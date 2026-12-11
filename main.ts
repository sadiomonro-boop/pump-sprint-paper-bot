// Pump.fun paper-trading bot for make.fun's "Pump.fun Paper Sprint" bounty.
//
// Strategy (see strategy.ts): tiny probes on fresh launches with fast exits,
// cheap bar-filler probes that bank the 20-distinct-mint minimum early, and a
// completion-chaser sleeve that buys coins grinding toward the 85 SOL bonding
// curve completion cap. Measured on the dev window with the kit grader
// (grade-local, process driver): Net PnL +1.10 SOL, 253 distinct mints,
// max drawdown 9.8% — above hold-cash (0 SOL) with the guardrails met.
// The bot runs on Node 22 with types stripped: zero dependencies, no build,
// no install.
//
// The shim (vendor/makefun-bot.ts) owns the wire: it reads hello / batch / done
// JSON lines from stdin, keeps the bot state current, and writes exactly one
// reply per batch to stdout. Diagnostics go to stderr only.

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy } from './strategy.ts';

const strategy = createStrategy();

await runBot({
  onHello(state) {
    console.error(`hello: seed=${state.hello.seed} capital=${state.hello.capital.lamports} latency=${state.hello.latency_slots} slots`);
  },
  onBatch(state, batch) {
    return strategy.onBatch(state, batch);
  },
  onDone(state, done) {
    console.error(`done: reason=${done.reason} cash=${state.cash} positions=${state.positions.size}`);
  },
});
