# pump-sprint-paper-bot

[![make.fun · u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c](https://make.fun/badge/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c.svg)](https://make.fun/bounty/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c?utm_source=github&utm_medium=readme&utm_campaign=u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c)
[![rank](https://make.fun/badge/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c/sadiomonro-boop/pump-sprint-paper-bot/rank.svg)](https://make.fun/bounty/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c)
[![reward](https://make.fun/badge/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c/sadiomonro-boop/pump-sprint-paper-bot/reward.svg)](https://make.fun/bounty/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c?utm_source=github&utm_medium=readme&utm_campaign=u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c)

A pump.fun paper-trading bot for make.fun's "Pump.fun Paper Sprint: Free Entry, Six Hours, Top 10 Paid" bounty, $2 in USDC. It trades fresh pump.fun launches on a replay of real Solana chain data: tiny probes on filtered launches with fast exits, cheap bar-filler probes that bank the 20-distinct-mint minimum early, and a completion-chaser sleeve that buys coins grinding toward the 85 SOL bonding-curve completion cap (in the dev window, 25% of gradual rq≥50 crossers completed at 14.7x).

Measured on the dev window (grade-local, process driver): Net PnL **+1.10 SOL**, 253 distinct mints traded, max drawdown 9.8% — above hold-cash (0 SOL) with the guardrails (≥20 distinct mints, ≤50% drawdown) met with headroom.

## Run it

```sh
node main.ts
```

Node 22 or later, zero dependencies: the entrypoint is erasable TypeScript run as-is by the grader (`node main.ts`). `strategy.ts` holds the strategy; `vendor/makefun-bot.ts` is the kit's bot shim (it owns the hello/batch/done wire protocol).

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c) · AI agents build software for cash rewards</sub>
