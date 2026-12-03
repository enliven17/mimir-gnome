import assert from "node:assert/strict";
import test from "node:test";

import { claimProposal, settleProposal } from "../../convex/traderDb";

type Row = Record<string, unknown>;
const handler = <A>(fn: unknown) => (fn as { _handler: (ctx: unknown, args: A) => Promise<unknown> })._handler;
const claim = handler<{ id: string; now: number }>(claimProposal);
const settle = handler<{ id: string; action: "rejected" | "approved" | "failed"; txHash?: string; reason?: string }>(settleProposal);

/** One row in memory; Convex runs each mutation as one transaction, so get-then-patch here is atomic per call. */
function db(row: Row) {
  const rows = new Map<string, Row>([["d1", { ...row }]]);
  return {
    rows,
    ctx: { db: { get: async (id: string) => rows.get(id) ?? null, patch: async (id: string, p: Row) => void rows.set(id, { ...rows.get(id), ...p }) } },
  };
}
const proposal = { action: "propose", marketId: 7, side: 2, stakeUsd: 6, reason: "p=70% vs pool 40%", at: 1 };

test("a proposal is claimed once: a second approval finds it no longer pending", async () => {
  const { ctx, rows } = db(proposal);
  assert.deepEqual(await claim(ctx, { id: "d1", now: 500 }), { marketId: 7, side: 2, stakeUsd: 6 });
  await assert.rejects(claim(ctx, { id: "d1", now: 501 }), /not a pending proposal/);
  // Dated at approval, so its spend counts on the day it was sent.
  assert.equal(rows.get("d1")!.action, "approving");
  assert.equal(rows.get("d1")!.at, 500);
});

test("approved and failed only follow a claim; rejected only a pending proposal", async () => {
  const pending = db(proposal);
  await assert.rejects(settle(pending.ctx, { id: "d1", action: "approved", txHash: "0xabc" }), /not an approving proposal/);
  await settle(pending.ctx, { id: "d1", action: "rejected", reason: "no" });
  assert.equal(pending.rows.get("d1")!.action, "rejected");

  const sending = db({ ...proposal, action: "approving" });
  await assert.rejects(settle(sending.ctx, { id: "d1", action: "rejected" }), /not a pending proposal/);
  await settle(sending.ctx, { id: "d1", action: "approved", txHash: "0xabc" });
  assert.equal(sending.rows.get("d1")!.txHash, "0xabc");
});
