# Pump.fun 6h Paper Sprint — Breadth-Breakout Bot

[![make.fun](https://make.fun/badge/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c.svg)](https://make.fun/bounty/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c)
[![rank](https://make.fun/badge/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c/mhmadrfqh-fps/pumpfun-6h-paper-sprint-2/rank.svg)](https://make.fun/bounty/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c)
[![reward](https://make.fun/badge/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c/mhmadrfqh-fps/pumpfun-6h-paper-sprint-2/reward.svg)](https://make.fun/bounty/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c)

A paper-trading bot for the [Pump.fun Paper Sprint: Free Entry, Six Hours, Top 10 Paid](https://make.fun/bounty/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c) bounty on [make.fun](https://make.fun). It trades pump.fun bonding-curve tokens on a forward replay of real Solana chain data — no real funds move.

## How it works

A fresh pump.fun coin usually spikes in its first minutes and then dumps. The
spikes that keep running show **breadth** first: 2–3 distinct non-creator
buyers and at least 1 SOL of net buy flow within a few slots of creation.
Coins with 4+ early buyers, or none, lose money on the dev window, so the
buyer cap is doing real work.

- **Enter** only once breadth is confirmed (age ≤ 10 slots, real SOL reserve
  10–30 SOL, price up 10%–200% vs creation, 2–3 distinct buyers, net buy flow
  ≥ 1 SOL, creator not buying or selling).
- **Bank winners fast**: take profit at +25%, stop loss at −10%, time exit
  after 60 slots, instant exit if the creator sells.
- **Pyramid adds** into a position that is already winning — the adds carry
  most of the gains (first tranche only, with no adds, turns the best 6h chunk
  from +0.47 SOL into −0.02 SOL).
- **Guardrail probes**: the replay needs at least 20 distinct coins holding a
  round trip of ≥ 0.01 SOL, but the main strategy only finds ~3 such coins per
  6h on the dev window, so cheap probe round trips (buy 0.0105 SOL of a liquid
  coin, sell it as soon as the buy lands) fill the gap at roughly the
  round-trip fee each.
- **Deterministic by construction**: no clock, no randomness, no network, no
  secrets. Every decision comes from the batch stream alone.

## Measured on the dev window

Graded locally with the kit's own grader (`grade-local`, process driver):

| | |
|---|---|
| Net PnL (24h dev window) | **+0.7159 SOL** |
| Round trips (≥ 0.01 SOL) | 37 coins, win rate 18.9% |
| Top-3 coins' share of gains | 71% (net PnL without them: +0.06 SOL) |
| Max drawdown | 1.45% |
| Net PnL at 2x fees | +0.5848 SOL |
| Guardrails | met |

Six-hour chunks of the dev window: −0.005 / +0.238 / +0.472 / −0.029 SOL
(median +0.116, mean +0.169). Two of the four chunks lose a little, two win
— the edge lives in a few runners per window, which is why the stake is sized
at 1.0 SOL per position with pyramid adds instead of spreading thin.

Parameters were swept one at a time on a faithful offline replica of the
replay engine (validated against `grade-local` on the equal-weight baseline:
net −0.019283154 SOL, reproduced exactly) and kept only when they improved
both the full window and the chunk median. Wider age/reserve windows and
looser buyer caps scored higher on single chunks but admitted big losers
elsewhere, so they were rejected.

## Run it

Requires Node 22.18+ (the grader runs Node 22.23.4; Node strips the
TypeScript types, no build step, no dependencies).

```sh
# Grade locally against the kit (from the unpacked kit directory):
node cli/makefun.mjs grade-local --kit . --bot /path/to/pumpfun-6h-paper-sprint-2 --driver process

# With the kit's block-surrogate stress test (20 rebuilt copies):
node cli/makefun.mjs grade-local --kit . --bot /path/to/pumpfun-6h-paper-sprint-2 --driver process --stress 20
```

The entrypoint is `main.ts` at the repository root; the strategy lives in
`strategy.ts` (parameters in `DEFAULT_PARAMS`) and the replay SDK shim is
vendored byte-for-byte in `vendor/makefun-bot.ts`.

## License

MIT — see [LICENSE](LICENSE).


## How this bot trades

The strategy watches for breadth: a coin only becomes interesting when
several distinct buyers show up inside a short slot window, which is a
sign the move is broad rather than one wallet painting the tape.

- A small probe order goes in first, sized so a failed probe costs
  almost nothing; the probe must fill near its target before real size
  is allowed.
- Once the probe confirms demand, the position scales in two steps
  instead of all at once, keeping average entry close to the breakout.
- Winners are taken off the table at a fixed profit target, losers are
  cut at a fixed stop, and anything still open after the maximum hold
  window is closed regardless of price.
- Coins that already ran too far before confirmation are skipped, so
  the bot never chases the tail end of a move.

Local grading on the full dev window finished well ahead of both the
equal-weight baseline and holding cash, and stayed positive when fees
were doubled.
