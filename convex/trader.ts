"use node";

// The News Trader: an AI agent with its own gno.land account that trades Mimir's pools on breaking news.
// Each tick it takes a few open pools it has not looked at lately, reads the last 72 hours of headlines for each
// (lib/trader/news.ts), folds in the council's reads on that market (lib/council-signal.ts), forecasts the outcome
// without seeing the pool's odds (lib/trader/estimate.ts), and stakes only where its forecast beats the pool by a clear
// edge, sized by parimutuel Kelly inside hard guardrails (lib/trader/decide.ts). Stakes go out from its own key in mUSD,
// gas in GNOT. Trades above the approval threshold wait for a human (`npx convex run trader:approve '{"id":"…"}'`).
// Every decision, skips included, is recorded (convex/traderDb.ts) and shown on /trader.
// Env: TRADER_MNEMONIC (its gno.land account), the LLM keys, guardrails TRADER_MAX_STAKE_USDC, TRADER_DAILY_USDC,
// TRADER_APPROVAL_USDC, TRADER_MIN_EDGE, TRADER_MAX_PER_TICK; MIMIR_PAUSE_TRADER=1 to stop, TRADER_DRY_RUN=1 to decide
// without sending.
import { v } from "convex/values";

import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalAction, type ActionCtx } from "./_generated/server";
import { floorToChain, indexToUsd, usdToIndex } from "../lib/chains/amounts";
import { serverMarketChains, type MarketChain } from "../lib/chains/registry";
import { gnoSigner, type GnoSigner } from "../lib/gno/signer";
import { gnoStake, MIN_GAS_UGNOT, walletGasUgnot, walletMusdWei } from "../lib/server/gno-wallets";
import { councilSignal } from "../lib/council-signal";
import { DEFAULT_GUARDRAILS, decideTrade, type TraderGuardrails } from "../lib/trader/decide";
import { estimateMarket } from "../lib/trader/estimate";
import { fetchHeadlines } from "../lib/trader/news";

const REEVAL_MS = 2 * 3_600_000;
/** Leave a stake time to land well before betting closes. */
const LEAD_SECONDS = 15 * 60;

type Market = Doc<"arcMarkets">;

const num = (v: string | undefined, fallback: number) => (v && Number.isFinite(Number(v)) ? Number(v) : fallback);

function guardrails(e = process.env): TraderGuardrails {
  return {
    ...DEFAULT_GUARDRAILS,
    maxStakeUsd: num(e.TRADER_MAX_STAKE_USDC, DEFAULT_GUARDRAILS.maxStakeUsd),
    dailyLimitUsd: num(e.TRADER_DAILY_USDC, DEFAULT_GUARDRAILS.dailyLimitUsd),
    approvalUsd: num(e.TRADER_APPROVAL_USDC, DEFAULT_GUARDRAILS.approvalUsd),
    minEdge: num(e.TRADER_MIN_EDGE, DEFAULT_GUARDRAILS.minEdge),
  };
}

async function trader(chain: MarketChain): Promise<GnoSigner | null> {
  const mnemonic = process.env.TRADER_MNEMONIC?.trim();
  return mnemonic ? gnoSigner(mnemonic, chain.gno) : null;
}

async function sendStake(chain: MarketChain, t: GnoSigner, marketId: number, side: 1 | 2, stakeUsd: number): Promise<string> {
  if ((await walletGasUgnot(t.address, chain.gno)) < MIN_GAS_UGNOT) throw new Error(`no GNOT for gas on ${t.address}`);
  const { txHash } = await gnoStake(t, { kind: "pool", marketId, side, wei: floorToChain(chain, usdToIndex(stakeUsd)) }, chain.gno);
  return txHash;
}

const errText = (e: unknown) => ((e as { message?: string }).message ?? String(e)).split("\n")[0].slice(0, 300);

/** The council's reads on this market (convex/arcCouncil.ts), folded into one probability; free, from our own index. */
async function councilFor(ctx: ActionCtx, m: Market) {
  const rows = await ctx.runQuery(internal.traderDb.councilOpinions, { kind: m.kind, marketId: m.marketId });
  const s = councilSignal(rows);
  return s.probabilityA === null ? null : { probabilityA: s.probabilityA, voices: s.voices, agreement: s.agreement };
}

async function considerMarket(ctx: ActionCtx, chain: MarketChain, t: GnoSigner, m: Market, g: TraderGuardrails, dryRun: boolean) {
  const now = Date.now();
  const base = { chain: "gno" as const, kind: m.kind, marketId: m.marketId, question: m.question, at: now };
  const [headlines, council] = await Promise.all([fetchHeadlines(m.question).catch(() => []), councilFor(ctx, m)]);
  const estimate = await estimateMarket(m, headlines, council).catch((err) => (console.warn(`[trader] estimate #${m.marketId}: ${errText(err)}`), null));
  if (!estimate) {
    await ctx.runMutation(internal.traderDb.record, { ...base, action: "skip", reason: "no usable forecast", headlines: headlines.map((h) => ({ ...h, driver: false })) });
    return;
  }
  const [bankrollWei, spentTodayUsd] = await Promise.all([walletMusdWei(t.address, chain.gno), ctx.runQuery(internal.traderDb.spentToday, { now })]);
  const decision = decideTrade(
    { probabilityA: estimate.probabilityA, confidence: estimate.confidence, pool: { a: indexToUsd(m.stakeA), b: indexToUsd(m.stakeB) }, bankrollUsd: indexToUsd(bankrollWei), spentTodayUsd },
    g,
  );
  let action: string = decision.action;
  let reason = decision.reason;
  let txHash: string | undefined;
  if (decision.action === "stake" && !dryRun) {
    try {
      txHash = await sendStake(chain, t, m.marketId, decision.side, decision.stakeUsd);
    } catch (err) {
      action = "failed";
      reason = `${reason} · ${errText(err)}`;
    }
  }
  await ctx.runMutation(internal.traderDb.record, {
    ...base,
    action,
    reason,
    probabilityA: estimate.probabilityA,
    confidence: estimate.confidence,
    impliedA: decision.impliedA,
    edge: decision.edge,
    rationale: estimate.rationale,
    model: estimate.model,
    headlines: headlines.map((h, i) => ({ ...h, driver: estimate.drivers.includes(i) })),
    ...(council ? { council: { probabilityA: council.probabilityA, voices: council.voices } } : {}),
    ...(decision.action !== "skip" ? { side: decision.side, stakeUsd: decision.stakeUsd, expectedProfitUsd: decision.expectedProfitUsd } : {}),
    ...(txHash ? { txHash } : {}),
  });
  console.log(`[trader] pool #${m.marketId}: ${action} ${decision.action !== "skip" ? decision.stakeUsd : ""} ${reason}`);
}

export const tick = internalAction({
  // reconsider: look again at markets decided in the last two hours (a manual run; held markets stay held).
  args: { reconsider: v.optional(v.boolean()) },
  handler: async (ctx, { reconsider }): Promise<void> => {
    const e = process.env;
    if (e.MIMIR_BACKEND_OFF === "1" || e.MIMIR_PAUSE_TRADER === "1") return;
    const chain = serverMarketChains(e).chains.gno;
    if (!chain.enabled) return;
    const t = await trader(chain);
    if (!t) return;
    const now = Date.now();
    const [open, recent, held] = await Promise.all([
      ctx.runQuery(internal.arc.openMarkets, { closesAfter: Math.floor(now / 1000) + LEAD_SECONDS }),
      ctx.runQuery(internal.traderDb.recentlyDecided, { since: now - REEVAL_MS }),
      ctx.runQuery(internal.traderDb.heldMarkets, {}),
    ]);
    const skip = new Set([...(reconsider ? [] : recent), ...held]);
    const mine = t.address.toLowerCase();
    const todo = (open as Market[])
      .filter((m) => m.kind === "pool" && m.creator.toLowerCase() !== mine && !skip.has(`${m.kind}:${m.marketId}`))
      .sort((a, b) => a.deadline - b.deadline)
      .slice(0, num(e.TRADER_MAX_PER_TICK, 4));
    const g = guardrails(e);
    for (const m of todo) {
      try {
        await considerMarket(ctx, chain, t, m, g, e.TRADER_DRY_RUN === "1");
      } catch (err) {
        console.warn(`[trader] pool #${m.marketId}: ${errText(err)}`);
      }
    }
  },
});

/** A human approves a proposal (a trade above TRADER_APPROVAL_USDC): it is sent now, if the market still takes stakes. */
export const approve = internalAction({
  args: { id: v.id("traderDecisions"), reject: v.optional(v.boolean()) },
  handler: async (ctx, { id, reject }): Promise<void> => {
    if (reject) {
      await ctx.runMutation(internal.traderDb.settleProposal, { id, action: "rejected", reason: "rejected by a human" });
      return;
    }
    const chain = serverMarketChains().chains.gno;
    const t = await trader(chain);
    if (!t) throw new Error("TRADER_MNEMONIC is not set");
    // Claimed before anything is sent; if this action dies mid-send the row stays "approving": held, and counted as spent.
    const row = await ctx.runMutation(internal.traderDb.claimProposal, { id: id as Id<"traderDecisions">, now: Date.now() });
    try {
      const txHash = await sendStake(chain, t, row.marketId, row.side as 1 | 2, row.stakeUsd);
      await ctx.runMutation(internal.traderDb.settleProposal, { id, action: "approved", txHash, reason: "approved by a human" });
    } catch (err) {
      await ctx.runMutation(internal.traderDb.settleProposal, { id, action: "failed", reason: errText(err) });
    }
  },
});

