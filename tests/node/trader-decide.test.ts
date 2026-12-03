import assert from "node:assert/strict";
import test from "node:test";

import { DEFAULT_GUARDRAILS, decideTrade, impliedProbabilityA, kellyStake, payoutIfWin } from "../../lib/trader/decide";

const base = { confidence: 80, bankrollUsd: 20, spentTodayUsd: 0 };

test("implied probability is side A's share of the pool; empty pool is 50/50", () => {
  assert.equal(impliedProbabilityA({ a: 3, b: 1 }), 0.75);
  assert.equal(impliedProbabilityA({ a: 0, b: 0 }), 0.5);
});

test("a winning stake takes its share of the whole pool, after the fee", () => {
  // 1 USDC on B into 3/1: net 0.995 owns 0.995/1.995 of 4.995.
  assert.ok(Math.abs(payoutIfWin(1, 2, { a: 3, b: 1 }, 50) - (0.995 / 1.995) * 4.995) < 1e-9);
});

test("no edge, no trade", () => {
  const d = decideTrade({ ...base, probabilityA: 0.52, pool: { a: 5, b: 5 } });
  assert.equal(d.action, "skip");
});

test("a clear edge stakes the underpriced side within the per-trade cap", () => {
  const d = decideTrade({ ...base, probabilityA: 0.2, pool: { a: 8, b: 2 } });
  if (d.action !== "stake") return assert.fail(`expected a stake, got ${d.action}`);
  assert.ok(d.side === 2 && d.stakeUsd > 0 && d.stakeUsd <= DEFAULT_GUARDRAILS.maxStakeUsd);
  assert.ok(d.expectedProfitUsd > 0);
});

test("low confidence skips even with an edge", () => {
  assert.equal(decideTrade({ ...base, confidence: 40, probabilityA: 0.9, pool: { a: 1, b: 9 } }).action, "skip");
});

test("the daily limit stops trading", () => {
  assert.equal(decideTrade({ ...base, spentTodayUsd: 9.95, probabilityA: 0.9, pool: { a: 1, b: 9 } }).action, "skip");
});

test("a trade above the approval threshold becomes a proposal", () => {
  const g = { ...DEFAULT_GUARDRAILS, maxStakeUsd: 50, dailyLimitUsd: 100, approvalUsd: 1, kellyMultiplier: 1 };
  const d = decideTrade({ ...base, bankrollUsd: 100, probabilityA: 0.9, pool: { a: 5, b: 50 } }, g);
  assert.equal(d.action, "propose");
});

test("a bigger stake moves the parimutuel odds: Kelly stops before the edge is gone", () => {
  const s = kellyStake(0.6, 1, { a: 1, b: 1 }, 100, 99, 50);
  assert.ok(s > 0 && s < 5, `stake ${s}`);
});

test("an empty opposite side is worth the minimum stake even when Kelly wants less", () => {
  // All 5 on A; the trader gives A 8%. Any stake on B wins the whole 5, so more stake only adds risk.
  const d = decideTrade({ confidence: 85, bankrollUsd: 2000, spentTodayUsd: 0, probabilityA: 0.08, pool: { a: 4.975, b: 0 } });
  if (d.action !== "stake") return assert.fail(`expected a stake, got ${d.action}: ${"reason" in d ? d.reason : ""}`);
  assert.equal(d.side, 2);
  assert.equal(d.stakeUsd, DEFAULT_GUARDRAILS.minStakeUsd);
  assert.ok(d.expectedProfitUsd > 4);
});
