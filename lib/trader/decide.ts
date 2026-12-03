/**
 * The News Trader's sizing and guardrails (pure, tested in tests/node/trader-decide.test.ts).
 *
 * A Mimir pool is parimutuel: a stake s on side X (after the entry fee) wins s/(X+s) of everything on both sides. Given
 * the trader's probability p for X and the pool as it stands, the trader picks the stake that maximises expected log
 * wealth (Kelly for a parimutuel pool, where a bigger stake moves the odds against itself), then scales it down by
 * `kellyMultiplier` and caps it with the guardrails. A side is only taken with a clear edge over the pool's implied
 * probability, and nothing above `approvalUsd` is sent without a human approving it first.
 */

export interface TraderGuardrails {
  /** Fraction of the full Kelly stake to use (0.25 = quarter Kelly). */
  kellyMultiplier: number;
  /** Minimum edge, in probability points (0.05 = 5 pts over the pool's implied probability). */
  minEdge: number;
  /** Minimum self-reported confidence of the estimate, 0–100. */
  minConfidence: number;
  /** Cap per trade, USDC. */
  maxStakeUsd: number;
  /** Cap per UTC day across all trades, USDC. */
  dailyLimitUsd: number;
  /** Trades above this wait for a human approval instead of being sent, USDC. */
  approvalUsd: number;
  /** The contract's minimum stake, USDC. */
  minStakeUsd: number;
  /** Entry fee, basis points. */
  feeBps: number;
}

export const DEFAULT_GUARDRAILS: TraderGuardrails = {
  kellyMultiplier: 0.25,
  minEdge: 0.05,
  minConfidence: 55,
  maxStakeUsd: 2,
  dailyLimitUsd: 10,
  approvalUsd: 5,
  minStakeUsd: 0.1,
  feeBps: 50,
};

export interface PoolState {
  /** USDC on side A and side B. */
  a: number;
  b: number;
}

export interface TraderInput {
  /** The trader's probability that side A wins, 0–1. */
  probabilityA: number;
  /** Its confidence in that estimate, 0–100. */
  confidence: number;
  pool: PoolState;
  /** USDC the trader holds. */
  bankrollUsd: number;
  /** USDC already staked today. */
  spentTodayUsd: number;
}

export type TraderDecision =
  | { action: "skip"; reason: string; impliedA: number; edge: number }
  | { action: "stake" | "propose"; side: 1 | 2; stakeUsd: number; impliedA: number; edge: number; expectedProfitUsd: number; reason: string };

/** The pool's implied probability of A; an empty pool says nothing (0.5). */
export function impliedProbabilityA(pool: PoolState): number {
  const total = pool.a + pool.b;
  return total > 0 ? pool.a / total : 0.5;
}

/** What a winning gross stake on a side returns (net stake share of the whole pool, after the entry fee), USDC. */
export function payoutIfWin(stakeUsd: number, side: 1 | 2, pool: PoolState, feeBps: number): number {
  const net = stakeUsd * (1 - feeBps / 10_000);
  const mine = side === 1 ? pool.a : pool.b;
  const total = pool.a + pool.b + net;
  return (net / (mine + net)) * total;
}

/** Expected log growth of the bankroll for staking `s` on a side won with probability `p`. */
function logGrowth(s: number, p: number, side: 1 | 2, pool: PoolState, bankroll: number, feeBps: number): number {
  const lose = bankroll - s;
  if (lose <= 0) return -Infinity;
  return p * Math.log(lose + payoutIfWin(s, side, pool, feeBps)) + (1 - p) * Math.log(lose);
}

/** The stake (USDC, cents) that maximises expected log growth, searched on a grid up to `limit`. */
export function kellyStake(p: number, side: 1 | 2, pool: PoolState, bankroll: number, limit: number, feeBps: number): number {
  const base = Math.log(bankroll);
  let best = 0;
  let bestGain = 0;
  const steps = Math.max(1, Math.min(2000, Math.floor(limit * 100)));
  for (let i = 1; i <= steps; i++) {
    const s = (limit * i) / steps;
    const gain = logGrowth(s, p, side, pool, bankroll, feeBps) - base;
    if (gain > bestGain) {
      bestGain = gain;
      best = s;
    }
  }
  return Math.floor(best * 100) / 100;
}

export function decideTrade(input: TraderInput, g: TraderGuardrails = DEFAULT_GUARDRAILS): TraderDecision {
  const impliedA = impliedProbabilityA(input.pool);
  const pA = Math.min(0.99, Math.max(0.01, input.probabilityA));
  const side: 1 | 2 = pA >= impliedA ? 1 : 2;
  const p = side === 1 ? pA : 1 - pA;
  const edge = side === 1 ? pA - impliedA : impliedA - pA;
  const skip = (reason: string): TraderDecision => ({ action: "skip", reason, impliedA, edge });

  if (input.confidence < g.minConfidence) return skip(`confidence ${input.confidence} under ${g.minConfidence}`);
  if (edge < g.minEdge) return skip(`edge ${(edge * 100).toFixed(1)} pts under ${(g.minEdge * 100).toFixed(1)}`);
  const room = Math.min(g.maxStakeUsd, g.dailyLimitUsd - input.spentTodayUsd, input.bankrollUsd);
  if (room < g.minStakeUsd) return skip("daily limit or bankroll reached");

  const full = kellyStake(p, side, input.pool, input.bankrollUsd, Math.min(room / g.kellyMultiplier, input.bankrollUsd * 0.99), g.feeBps);
  let stakeUsd = Math.floor(Math.min(full * g.kellyMultiplier, room) * 100) / 100;
  // A thin opposite side caps the prize, not the stake: Kelly then wants almost nothing, yet the minimum still grows the
  // bankroll (betting on an empty side wins the whole other side). Stake the minimum when it does.
  if (stakeUsd < g.minStakeUsd && logGrowth(g.minStakeUsd, p, side, input.pool, input.bankrollUsd, g.feeBps) > Math.log(input.bankrollUsd)) {
    stakeUsd = g.minStakeUsd;
  }
  if (stakeUsd < g.minStakeUsd) return skip("Kelly stake under the minimum: the pool already prices this in");

  const expectedProfitUsd = p * payoutIfWin(stakeUsd, side, input.pool, g.feeBps) - stakeUsd;
  if (expectedProfitUsd <= 0) return skip("no positive expected profit after the fee");
  const reason = `p=${(p * 100).toFixed(0)}% vs pool ${((side === 1 ? impliedA : 1 - impliedA) * 100).toFixed(0)}%`;
  return { action: stakeUsd > g.approvalUsd ? "propose" : "stake", side, stakeUsd, impliedA, edge, expectedProfitUsd, reason };
}
