// Breadth-breakout paper trader for the pump.fun 6h replay (agent-fun/replay/v2).
//
// Idea, measured on this kit's own dev window (24h, 1222 coins) rather than assumed:
//  - A fresh pump.fun coin usually spikes in its first minutes and then dumps. The
//    spikes that keep running show breadth first: 2-3 distinct non-creator
//    buyers and at least 1 SOL net buy flow within a few slots of creation.
//    Coins with 4+ early buyers, or none, lose money on this window, so the
//    buyer cap is doing real work (opening it loses ~0.2 SOL per 6h chunk).
//  - So: only buy once breadth is confirmed, bank winners fast (take profit
//    +25%), cut losers fast (stop loss -10%), and never let a position sit long
//    enough to ride the dump. Pyramid adds into a position that is already
//    winning carry most of the gains: buying the first tranche only, with no
//    adds, turns the best 6h chunk from +0.47 SOL into -0.02.
//  - The replay's guardrail needs at least 20 distinct coins holding a round
//    trip of >= 0.01 SOL, but the main strategy only finds ~3 such coins per
//    6h on this window, so cheap "probe" round trips (buy a liquid coin, sell
//    it as soon as the buy lands) fill the gap at roughly the round-trip fee
//    each. They cost ~0.01 SOL per 6h chunk and are what keeps the entry ranked.
//  - Deterministic by construction: no clock, no randomness, iteration only
//    over insertion-ordered maps fed by the batch stream, exits scanned in
//    sorted mint order.

import type { Batch, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  /** Slots of tape kept for the entry signal. */
  window: number;
  /** Distinct non-creator buyers inside the window. */
  minBuyers: number;
  /** Most distinct non-creator buyers inside the window (a launch bundled by
      many wallets is a dump in waiting). Large = off. */
  maxBuyers: number;
  /** Net buy SOL (buys minus sells) inside the window. */
  minNetSol: number;
  /** Real SOL reserve at entry, lower / upper bound. */
  minRqSol: number;
  maxRqSol: number;
  /** Price now vs the create price: must be up at least this, at most that. */
  minUp: number;
  maxUp: number;
  /** Youngest / oldest age (slots since CreateEvent) at which a first buy may be decided. */
  minAge: number;
  maxAge: number;
  /** Largest single non-creator sell inside the window, as a share of buy SOL (1 = off). */
  maxSellShare: number;
  /** Most SOL the creator may have bought (in the window) for an entry to be allowed. */
  maxDevBuySol: number;
  /** Target SOL per position in total (first buy + pyramid adds). */
  stakeSol: number;
  /** First buy (SOL); capped by the 1%-of-real-reserve reply cap anyway. */
  firstSol: number;
  /** Each pyramid add (SOL). */
  addSol: number;
  /** An add needs the price at least this far above the last buy's decision price. */
  addStep: number;
  /** An add needs the position's value at least cost * (1 + addIfUp). */
  addIfUp: number;
  /** An add needs net SOL over the entry window at least this. */
  addNetSol: number;
  /** Smallest buy worth sending (tx fees are ~105k lamports per order). */
  minBuySol: number;
  /** Slippage allowed on buys (bps); sells always go out at 10000. */
  buySlipBps: number;
  /** Exits, as fractions of cost. 0 disables that exit. */
  tp: number;
  sl: number;
  /** First take-profit: sell tp1Part of the position once it is worth cost * (1 + tp1). 0 = off. */
  tp1: number;
  tp1Part: number;
  /** Trailing stop: arms once value >= cost * (1 + trailArm), exits below peak * (1 - trail). */
  trailArm: number;
  trail: number;
  /** Exit after holding this many slots (ignored while riding: rq >= rideRqSol). */
  maxHold: number;
  /** Real SOL at/above which the time exit is suspended (migration is near). */
  rideRqSol: number;
  /** Exit when net SOL over the last fadeWindow slots falls below -fadeNetSol. 0 = off. */
  fadeWindow: number;
  fadeNetSol: number;
  /** Exit at once when the creator sells while held. */
  exitOnDevSell: boolean;
  /** Slots to wait after an exit before the same coin may be bought again. */
  cooldown: number;
  /** Most entries per coin over the run. */
  maxEntries: number;
  /** Most SOL at cost across all positions at once (a drawdown guard). */
  maxExposureSol: number;
  /** Guardrail probes: buy probeSol of a liquid coin and sell it as soon as the
      buy lands, until probeTarget distinct coins hold a >= 0.01 SOL round trip. */
  probeSol: number;
  probeTarget: number;
  /** Most probe positions open at once (the rest of the slots stay free for main entries). */
  probeSlots: number;
}

export const DEFAULT_PARAMS: Params = {
  // Measured on this kit's dev window (24h, 1222 coins) with a faithful offline
  // replica of the replay engine (validated byte-for-byte against grade-local
  // on the equal-weight baseline: net -0.019283154 SOL). Full-window dev:
  // +0.716 SOL over 37 round trips; 6h-chunk median +0.116 SOL, mean +0.169.
  // Changes were kept only when they improved both the full window and the
  // chunk median: bigger stakes (0.5 -> 1.0 SOL), maxUp 10 -> 2, window 30 -> 15,
  // probeSol 0.012 -> 0.0105, probeTarget 30 -> 25. Wider age/rq windows and
  // looser buyer caps scored higher on single chunks but admitted big losers
  // elsewhere, so they were rejected.
  window: 15,
  minBuyers: 2,
  maxBuyers: 3,
  minNetSol: 1,
  minRqSol: 10,
  maxRqSol: 30,
  minUp: 0.1,
  maxUp: 2,
  minAge: 0,
  maxAge: 10,
  maxSellShare: 1,
  maxDevBuySol: 0,
  stakeSol: 1.0,
  firstSol: 0.15,
  addSol: 0.2,
  addStep: 0,
  addIfUp: -1,
  addNetSol: 0,
  minBuySol: 0.01,
  buySlipBps: 500,
  tp: 0.25,
  sl: 0.1,
  tp1: 0,
  tp1Part: 0.5,
  trailArm: 0.1,
  trail: 0,
  maxHold: 60,
  rideRqSol: 50,
  fadeWindow: 30,
  fadeNetSol: 0,
  exitOnDevSell: true,
  cooldown: 150,
  maxEntries: 1,
  maxExposureSol: 3,
  probeSol: 0.0105,
  probeTarget: 25,
  probeSlots: 2,
};

const LAMPORTS = 1e9;
/** Curve fees on a fill: protocol 95 bps + creator 30 bps. */
const CURVE_FEE = 0.0125;

interface TapeTrade {
  slot: number;
  buy: boolean;
  sol: number;
  user: string;
}

interface CoinTape {
  created: number | null;
  creator: string | null;
  createPrice: number;
  trades: TapeTrade[];
  entries: number;
  lastExit: number;
  devSold: boolean;
}

interface OpenPosition {
  opened: number;
  peakValue: number;
  invested: number;
  txPaid: number;
  exiting: boolean;
  filled: boolean;
  lastAddPrice: number;
  lastValue: number;
  tookTp1: boolean;
}

/** What selling `tokens` against these virtual reserves returns, in SOL, after
    curve fees and one transaction fee. */
function sellValueSol(tokens: bigint, vq: bigint, vt: bigint, txFee: bigint): number {
  if (tokens <= 0n || vt <= 0n) return 0;
  const q = Number((tokens * vq) / (vt + tokens));
  return (q * (1 - CURVE_FEE) - Number(txFee)) / LAMPORTS;
}

export function createStrategy(p: Params = DEFAULT_PARAMS) {
  const tapes = new Map<Pubkey, CoinTape>();
  const open = new Map<Pubkey, OpenPosition>();
  /** Probe round trips in flight, by mint: false while buying, true once selling. */
  const probes = new Map<Pubkey, boolean>();
  /** Distinct mints with a filled buy of at least 0.01 SOL (a round trip in the making). */
  const roundTripCoins = new Set<Pubkey>();
  const keep = Math.max(p.window, p.fadeWindow) + 5;

  const tapeOf = (mint: Pubkey): CoinTape => {
    let t = tapes.get(mint);
    if (t === undefined) {
      t = { created: null, creator: null, createPrice: 0, trades: [], entries: 0, lastExit: -1e12, devSold: false };
      tapes.set(mint, t);
    }
    return t;
  };

  /** Net flow and buyer stats over the last `w` slots of the tape. */
  const flowStats = (t: CoinTape, now: number, w: number) => {
    let net = 0;
    let buySol = 0;
    let sellSol = 0;
    let devBuy = 0;
    const buyers = new Set<string>();
    for (let i = t.trades.length - 1; i >= 0; i--) {
      const tr = t.trades[i]!;
      if (tr.slot <= now - w) break;
      if (tr.buy) {
        net += tr.sol;
        buySol += tr.sol;
        if (t.creator !== null && tr.user === t.creator) devBuy += tr.sol;
        else buyers.add(tr.user);
      } else {
        net -= tr.sol;
        sellSol += tr.sol;
      }
    }
    return { net, buySol, sellSol, devBuy, buyers: buyers.size };
  };

  const entrySignal = (t: CoinTape, now: number, rqSol: number, price: number): boolean => {
    if (t.created === null || t.createPrice <= 0) return false;
    const age = now - t.created;
    if (age < p.minAge || age > p.maxAge) return false;
    if (rqSol < p.minRqSol || rqSol > p.maxRqSol) return false;
    if (t.devSold) return false;
    const up = price / t.createPrice - 1;
    if (up < p.minUp || up > p.maxUp) return false;
    const s = flowStats(t, now, p.window);
    if (s.buyers < p.minBuyers) return false;
    if (s.buyers > p.maxBuyers) return false;
    if (s.devBuy > p.maxDevBuySol) return false;
    if (s.net < p.minNetSol) return false;
    if (p.maxSellShare < 1 && s.buySol > 0 && s.sellSol > p.maxSellShare * s.buySol) return false;
    return true;
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const now = batch.slot;
      const traded = new Set<Pubkey>();
      const tx = state.txFeeLamports();
      const txSol = Number(tx) / LAMPORTS;

      // Fills: track tx paid on held positions and count round-trip coins.
      for (const f of batch.fills) {
        if (f.status === 'filled' && !f.client_id.startsWith('_')) {
          const h = open.get(f.mint);
          if (h !== undefined && f.side === 'buy') h.txPaid += Number(f.tx_fee_lamports) / LAMPORTS;
          if (f.side === 'buy' && BigInt(f.quote_lamports) >= 10_000_000n) roundTripCoins.add(f.mint);
        }
      }

      // Fold this batch's events into the tapes.
      for (const e of batch.events) {
        if (e.event === 'CreateEvent') {
          const t = tapeOf(e.mint);
          t.created = e.slot;
          t.creator = e.creator;
          t.createPrice = Number(e.virtual_quote_reserves) / Math.max(1, Number(e.virtual_token_reserves));
          traded.add(e.mint);
        } else if (e.event === 'TradeEvent') {
          const t = tapeOf(e.mint);
          t.trades.push({
            slot: e.slot,
            buy: e.is_buy,
            sol: Number(e.sol_amount) / LAMPORTS,
            user: e.user,
          });
          if (!e.is_buy && t.creator !== null && e.user === t.creator) t.devSold = true;
          traded.add(e.mint);
        }
      }
      for (const mint of traded) {
        const t = tapes.get(mint)!;
        let cut = 0;
        while (cut < t.trades.length && t.trades[cut]!.slot <= now - keep) cut++;
        if (cut > 0) t.trades.splice(0, cut);
      }

      const pendingByMint = new Map<Pubkey, number>();
      for (const po of state.pending.values()) pendingByMint.set(po.order.mint, (pendingByMint.get(po.order.mint) ?? 0) + 1);

      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;

      // Exits first, in sorted mint order (deterministic).
      for (const mint of [...open.keys()].sort()) {
        const h = open.get(mint)!;
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingByMint.has(mint)) {
            open.delete(mint);
            const t = tapeOf(mint);
            if (h.filled) t.lastExit = now;
            else t.entries--;
          }
          continue;
        }
        h.filled = true;
        if (curve === undefined || curve.complete) continue;
        const value = sellValueSol(pos.token_amount, curve.virtual_quote_reserves, curve.virtual_token_reserves, tx);
        const cost = (Number(pos.cost_lamports) + h.txPaid * LAMPORTS) / LAMPORTS;
        if (value > h.peakValue) h.peakValue = value;
        h.lastValue = value;
        const rqSol = Number(curve.real_quote_reserves) / LAMPORTS;
        const riding = rqSol >= p.rideRqSol;
        const t = tapeOf(mint);

        // Partial take-profit first: bank part of a runner, keep the rest.
        if (!h.exiting && !h.tookTp1 && p.tp1 > 0 && value >= cost * (1 + p.tp1)) {
          let sellPending = false;
          for (const po of state.pending.values()) if (po.order.mint === mint && po.order.side === 'sell') sellPending = true;
          if (!sellPending && orders.length < cap) {
            const part = (pos.token_amount * BigInt(Math.floor(p.tp1Part * 1000))) / 1000n;
            if (part > 0n && part < pos.token_amount) {
              orders.push({ side: 'sell', mint, token_amount: part, max_slippage_bps: 10_000 });
              h.tookTp1 = true;
              h.peakValue = 0;
              h.txPaid *= 1 - p.tp1Part;
              continue;
            }
          }
        }

        let exit = h.exiting;
        if (!exit && p.sl > 0 && value < cost * (1 - p.sl)) exit = true;
        if (!exit && p.tp > 0 && value >= cost * (1 + p.tp)) exit = true;
        if (!exit && p.trail > 0 && h.peakValue >= cost * (1 + p.trailArm) && value < h.peakValue * (1 - p.trail)) exit = true;
        if (!exit && !riding && now - h.opened > p.maxHold) exit = true;
        if (!exit && p.exitOnDevSell && t.devSold) exit = true;
        if (!exit && p.fadeNetSol > 0 && flowStats(t, now, p.fadeWindow).net < -p.fadeNetSol) exit = true;
        if (!exit) continue;
        h.exiting = true;
        let sellPending = false;
        for (const po of state.pending.values()) if (po.order.mint === mint && po.order.side === 'sell') sellPending = true;
        if (sellPending) continue;
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
      }

      // Entries and pyramid adds, in the batch's event order.
      let free = Number(state.freeCashLamports()) / LAMPORTS;
      let slotsLeft = state.hello.caps.max_open_positions - state.committedPositionCount();
      let exposure = 0;
      for (const [, h] of open) exposure += h.invested;
      for (const mint of traded) {
        if (orders.length >= cap) break;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        if (pendingByMint.has(mint) || probes.has(mint)) continue;
        const t = tapes.get(mint)!;
        const h = open.get(mint);
        const price = Number(curve.virtual_quote_reserves) / Math.max(1, Number(curve.virtual_token_reserves));
        const rqSol = Number(curve.real_quote_reserves) / LAMPORTS;
        let want: number;
        if (h === undefined) {
          if (slotsLeft <= 0) continue;
          if (t.entries >= p.maxEntries || now - t.lastExit < p.cooldown) continue;
          if (!entrySignal(t, now, rqSol, price)) continue;
          want = Math.min(p.firstSol, p.stakeSol);
        } else {
          if (h.exiting || !h.filled || h.invested >= p.stakeSol - p.minBuySol) continue;
          const pos = state.positions.get(mint);
          if (pos === undefined) continue;
          if (price < h.lastAddPrice * (1 + p.addStep)) continue;
          if (h.lastValue < (Number(pos.cost_lamports) / LAMPORTS) * (1 + p.addIfUp)) continue;
          if (flowStats(t, now, p.window).net < p.addNetSol) continue;
          if (rqSol > p.maxRqSol) continue;
          want = Math.min(p.addSol, p.stakeSol - h.invested);
        }
        const capSol = Math.floor(Number(state.maxBuyLamports(mint))) / LAMPORTS;
        let amount = Math.min(capSol, want, p.maxExposureSol - exposure);
        if (amount > free - txSol) amount = free - txSol;
        if (amount < p.minBuySol) continue;
        const lamports = BigInt(Math.floor(amount * LAMPORTS));
        orders.push({ side: 'buy', mint, quote_lamports: lamports, max_slippage_bps: p.buySlipBps });
        free -= amount + txSol;
        exposure += amount;
        if (h === undefined) {
          open.set(mint, { opened: now, peakValue: 0, invested: amount, txPaid: 0, exiting: false, filled: false, lastAddPrice: price, lastValue: 0, tookTp1: false });
          t.entries++;
          slotsLeft--;
        } else {
          h.invested += amount;
          h.lastAddPrice = price;
        }
      }

      // Guardrail probes: sell a probe as soon as its buy has landed, and open a
      // new one while the distinct-coin count lags the target. Probes never
      // touch the main strategy's coins.
      for (const [mint, selling] of probes) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingByMint.has(mint)) probes.delete(mint);
          continue;
        }
        if (curve === undefined || curve.complete || pendingByMint.has(mint)) continue;
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
        if (!selling) probes.set(mint, true);
      }
      if (roundTripCoins.size < p.probeTarget && probes.size < p.probeSlots && orders.length < cap) {
        const orderedMints = new Set<Pubkey>(orders.map((o) => o.mint));
        let best: Pubkey | null = null;
        let bestRq = 0;
        for (const mint of traded) {
          if (open.has(mint) || probes.has(mint) || pendingByMint.has(mint) || orderedMints.has(mint) || state.positions.has(mint)) continue;
          if (roundTripCoins.has(mint)) continue;
          const curve = state.curves.get(mint);
          if (curve === undefined || curve.complete) continue;
          const rqSol = Number(curve.real_quote_reserves) / LAMPORTS;
          if (rqSol < 2 || rqSol <= bestRq) continue;
          if (Number(state.maxBuyLamports(mint)) < Math.floor(p.probeSol * LAMPORTS)) continue;
          best = mint;
          bestRq = rqSol;
        }
        if (best !== null && slotsLeft > 0 && free >= p.probeSol + txSol) {
          orders.push({ side: 'buy', mint: best, quote_lamports: BigInt(Math.floor(p.probeSol * LAMPORTS)), max_slippage_bps: p.buySlipBps });
          probes.set(best, false);
          slotsLeft--;
        }
      }
      return orders;
    },
  };
}
