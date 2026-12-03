// The News Trader's records (convex/trader.ts): decisions, what it spent today and what is waiting for approval.
import { v } from "convex/values";

import { internalMutation, internalQuery, query } from "./_generated/server";
import schema from "./schema";

const DAY_MS = 86_400_000;
/** Money that left, or is leaving right now (an approval being sent): counts against the daily cap. */
const SPENT = ["stake", "approved", "approving"] as const;
/** Markets the trader holds or is about to: never proposed or stacked a second time. */
const HELD = [...SPENT, "propose"] as const;

/** Markets the trader decided on recently (any action), so a tick spends its LLM calls on new ones. */
export const recentlyDecided = internalQuery({
  args: { since: v.number() },
  handler: async (ctx, { since }) => {
    const rows = await ctx.db.query("traderDecisions").withIndex("by_at", (q) => q.gte("at", since)).take(2000);
    return rows.map((r) => `${r.kind}:${r.marketId}`);
  },
});

/** Markets the trader already holds, or has a proposal waiting on: never stacked a second time. */
export const heldMarkets = internalQuery({
  args: {},
  handler: async (ctx) => {
    const out: string[] = [];
    for (const action of HELD) {
      for (const r of await ctx.db.query("traderDecisions").withIndex("by_action", (q) => q.eq("action", action)).take(2000)) out.push(`${r.kind}:${r.marketId}`);
    }
    return out;
  },
});

/** USDC sent since UTC midnight (the daily guardrail). An approved proposal counts on the day it was approved. */
export const spentToday = internalQuery({
  args: { now: v.number() },
  handler: async (ctx, { now }) => {
    const midnight = Math.floor(now / DAY_MS) * DAY_MS;
    let total = 0;
    for (const action of SPENT) {
      const rows = await ctx.db.query("traderDecisions").withIndex("by_action", (q) => q.eq("action", action).gte("at", midnight)).take(500);
      for (const r of rows) total += r.stakeUsd ?? 0;
    }
    return total;
  },
});

export const record = internalMutation({
  args: schema.tables.traderDecisions.validator,
  handler: async (ctx, row) => ctx.db.insert("traderDecisions", row),
});

/**
 * Takes a pending proposal for sending: propose → approving in one transaction, so two approvals of the same proposal
 * cannot both send a stake (the second finds it no longer pending). Dated now: its spend counts today.
 */
export const claimProposal = internalMutation({
  args: { id: v.id("traderDecisions"), now: v.number() },
  handler: async (ctx, { id, now }) => {
    const row = await ctx.db.get(id);
    if (!row || row.action !== "propose" || !row.side || !row.stakeUsd) throw new Error("not a pending proposal");
    await ctx.db.patch(id, { action: "approving", at: now });
    return { marketId: row.marketId, side: row.side, stakeUsd: row.stakeUsd };
  },
});

/** A proposal's outcome: rejected (from pending), approved with its tx or failed (from approving). */
export const settleProposal = internalMutation({
  args: { id: v.id("traderDecisions"), action: v.union(v.literal("rejected"), v.literal("approved"), v.literal("failed")), txHash: v.optional(v.string()), reason: v.optional(v.string()) },
  handler: async (ctx, { id, action, txHash, reason }) => {
    const row = await ctx.db.get(id);
    const from = action === "rejected" ? "propose" : "approving";
    if (!row || row.action !== from) throw new Error(`not ${from === "propose" ? "a pending" : "an approving"} proposal`);
    await ctx.db.patch(id, { action, ...(txHash ? { txHash } : {}), ...(reason ? { reason: `${row.reason} · ${reason}` } : {}) });
  },
});

/** The public feed for the trader page: newest decisions first. */
export const feed = query({
  args: { limit: v.optional(v.number()) },
  handler: async (ctx, { limit }) => ctx.db.query("traderDecisions").withIndex("by_at").order("desc").take(Math.min(limit ?? 50, 200)),
});

/** Every persona's latest read on a market (lean + confidence), for the council signal (lib/council-signal.ts). */
export const councilOpinions = internalQuery({
  args: { kind: v.union(v.literal("vs"), v.literal("pool")), marketId: v.number() },
  handler: async (ctx, { kind, marketId }) => {
    const rows = await ctx.db.query("arcCouncilDecisions").withIndex("by_market", (q) => q.eq("chain", "gno").eq("kind", kind).eq("marketId", marketId)).take(200);
    const latest = new Map<string, (typeof rows)[number]>();
    for (const r of rows) if (r.lean !== undefined && r.confidence !== undefined && (latest.get(r.slug)?.at ?? -1) < r.at) latest.set(r.slug, r);
    return [...latest.values()].map((r) => ({ slug: r.slug, lean: r.lean!, confidence: r.confidence!, text: r.rationale, at: r.at }));
  },
});
