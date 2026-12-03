/**
 * Talk to the Mimir oracle from your terminal. Type a claim; the oracle reads the source you give it (the same
 * fetcher and prompt as real settlement), then answers with a side, a confidence, its reasoning and the
 * Proof-of-Reasoning root it would commit on chain. Nothing is sent to any chain.
 *
 *   npx tsx --env-file=.env.local scripts/oracle-chat.ts
 *
 * Needs ORACLE_GEMINI_API_KEY (or another provider lib/llm.ts reads). Deadline in the past: the oracle settles.
 * Deadline ahead: it forecasts.
 */
import { execFile } from "node:child_process";
import { createInterface } from "node:readline";
import { stdin as input, stdout as output } from "node:process";

// Your own Claude account through the local Claude Code CLI, so no API quota is spent (LLM_PROVIDER=gemini to switch;
// CLAUDE_CLI_MODEL picks sonnet/opus/haiku).
process.env.LLM_PROVIDER ??= "claude-cli";
// ponytail: chat only, so fast lite models may answer; real settlement keeps its own SETTLEMENT_MODELS allowlist.
process.env.SETTLEMENT_MODELS ??= "gemini-3.5-flash-lite,gemini-flash-lite-latest,gemini-3.1-flash-lite";

const C = { dim: "\x1b[2m", bold: "\x1b[1m", green: "\x1b[32m", red: "\x1b[31m", yellow: "\x1b[33m", cyan: "\x1b[36m", off: "\x1b[0m" };

/** A web result as the agent-reach CLI returns it. */
export interface WebHit {
  title?: string;
  url?: string;
  text?: string;
}

/** One hit per domain, first (best ranked) wins: independent sources, not one site counted five times. */
export function distinctDomains(hits: WebHit[], max = 5): Array<WebHit & { domain: string }> {
  const seen = new Set<string>();
  const out: Array<WebHit & { domain: string }> = [];
  for (const h of hits) {
    let domain: string;
    try {
      // ponytail: last two labels (statsdmz.nba.com → nba.com); a public-suffix list if co.uk-style sites matter.
      domain = new URL(h.url ?? "").hostname.split(".").slice(-2).join(".");
    } catch {
      continue;
    }
    if (!domain || seen.has(domain)) continue;
    seen.add(domain);
    out.push({ ...h, domain });
    if (out.length >= max) break;
  }
  return out;
}

/**
 * Web search through the local agent-reach CLI (no shell: the claim is one argv entry). Empty on any failure, so a
 * missing CLI just means no web evidence. ponytail: local only; the hosted oracle needs a server-side search API.
 */
function webSearch(query: string): Promise<WebHit[]> {
  return new Promise((resolve) => {
    execFile("agent-reach", ["web", "search", query, "--limit", "8"], { timeout: 90_000, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => {
      if (err) return resolve([]);
      try {
        const last = stdout.trim().split("\n").pop() ?? "";
        const d = JSON.parse(last) as { ok?: boolean; items?: WebHit[] };
        resolve(d.ok ? (d.items ?? []) : []);
      } catch {
        resolve([]);
      }
    });
  });
}

/** "+2h", "+30m", "+1d", "-1h", an ISO date, or empty (= one minute ago: settle now). Unix seconds. */
export function parseDeadline(raw: string, nowMs = Date.now()): number | null {
  const s = raw.trim();
  if (!s) return Math.floor(nowMs / 1000) - 60;
  const rel = /^([+-])(\d+)\s*([mhd])$/i.exec(s);
  if (rel) {
    const unit = { m: 60, h: 3600, d: 86400 }[rel[3].toLowerCase() as "m" | "h" | "d"];
    return Math.floor(nowMs / 1000) + (rel[1] === "-" ? -1 : 1) * Number(rel[2]) * unit;
  }
  const t = Date.parse(s);
  return Number.isFinite(t) ? Math.floor(t / 1000) : null;
}

async function main() {
  const [{ fetchEvidence }, { evaluateClaim }, { sealBundle, VERDICT_BUNDLE_VERSION, hashHex, sha256Bytes }, { detectAssetSymbol }, { fetchPriceReadings }] =
    await Promise.all([
      import("../agents/oracle/decide"),
      import("../agents/oracle/evaluate"),
      import("../lib/verdict-bundle"),
      import("../lib/price-consensus"),
      import("../lib/server/price-sources"),
    ]);
  const rl = createInterface({ input, output, terminal: input.isTTY });
  // An async line iterator, not rl.question: piped lines that arrive before a prompt are kept, not dropped.
  const lines = rl[Symbol.asyncIterator]();
  const ask = async (prompt: string): Promise<string | null> => {
    output.write(prompt);
    const r = await lines.next();
    return r.done ? null : r.value;
  };
  console.log(`${C.bold}Mimir oracle${C.off} ${C.dim}· type a claim, or "exit". Enter skips a field.${C.off}\n`);

  for (;;) {
    const question = (await ask(`${C.cyan}claim>${C.off} `))?.trim();
    if (question === undefined || /^(exit|quit|q)$/i.test(question)) break;
    if (!question) continue;
    const url = ((await ask(`${C.dim}  source URL (the page that decides it):${C.off} `)) ?? "").trim();
    const yes = ((await ask(`${C.dim}  your side [Yes]:${C.off} `)) ?? "").trim() || "Yes";
    const no = ((await ask(`${C.dim}  other side [No]:${C.off} `)) ?? "").trim() || "No";
    const deadline = parseDeadline((await ask(`${C.dim}  deadline (+2h, 2026-12-01T00:00Z; Enter = already passed):${C.off} `)) ?? "");
    if (deadline === null) {
      console.log(`${C.red}  could not read that deadline${C.off}\n`);
      continue;
    }
    await answer({ question, url, yes, no, deadline });
  }
  rl.close();

  async function answer(q: { question: string; url: string; yes: string; no: string; deadline: number }) {
    const mode = q.deadline * 1000 > Date.now() ? "forecast" : "settle";
    const claim = { question: q.question, creatorPosition: q.yes, counterPosition: q.no, resolutionUrl: q.url, category: "general", deadline: q.deadline };
    try {
      console.log(`${C.dim}  reading ${q.url || "(no source)"} and searching the web…${C.off}`);
      // Like settlement: a price claim reads independent feeds at the deadline (now, if it is still ahead).
      const symbol = detectAssetSymbol(q.question);
      const [page, hits, readings] = await Promise.all([
        q.url ? fetchEvidence(q.url) : Promise.resolve({ text: "", fetcher: "none" as const }),
        webSearch(q.question),
        symbol ? fetchPriceReadings(symbol, Math.min(q.deadline * 1000, Date.now())).catch(() => []) : Promise.resolve([]),
      ]);
      const web = distinctDomains(hits);
      const parts = [
        page.fetcher !== "none" ? `## Named source (${q.url})\n${page.text.slice(0, 4_000)}` : "",
        readings.length ? `## Prices at the deadline\n${readings.map((r) => `${symbol} ${r.source}: $${r.priceUsd} at ${new Date(r.at).toISOString()}`).join("\n")}` : "",
        web.length ? `## Web search (${web.length} independent domains)\n${web.map((h, i) => `[${i + 1}] ${h.title ?? ""} (${h.url})\n${(h.text ?? "").slice(0, 1_200)}`).join("\n\n")}` : "",
      ].filter(Boolean);
      const text = parts.join("\n\n").slice(0, 12_000) || "(no evidence found)";
      console.log(
        `${C.dim}  named source: ${page.fetcher} · web: ${web.length} domains${readings.length ? ` · ${readings.length} ${symbol} price feeds` : ""} · ${mode === "settle" ? "settling" : "forecasting"}…${C.off}`,
      );
      const v = await evaluateClaim({ ...claim, creatorStake: 0n, totalChallengerStake: 0n }, text, mode);
      const raw = { verdict: v.verdict, confidence: v.confidence, explanation: v.explanation };
      // Settlement policy for open-web evidence: with no named source and no price feed, at least two independent
      // domains, and never more than 75% (contested) on scraped pages alone.
      const adjustments: string[] = [];
      let final = raw;
      const webOnly = page.fetcher === "none" && readings.length === 0;
      if (mode === "settle" && webOnly && web.length < 2 && (raw.verdict === "CREATOR_WINS" || raw.verdict === "CHALLENGERS_WIN")) {
        adjustments.push(`only ${web.length} independent domain(s) and no named source: refunded`);
        final = { verdict: "UNRESOLVABLE", confidence: 0, explanation: `Fewer than two independent sources. ${raw.explanation}` };
      } else if (mode === "settle" && readings.length === 0 && final.confidence > 75) {
        adjustments.push(`scraped pages only: confidence ${final.confidence} capped at 75`);
        final = { ...final, confidence: 75 };
      }
      const side = final.verdict === "CREATOR_WINS" ? q.yes : final.verdict === "CHALLENGERS_WIN" ? q.no : final.verdict;
      const color = final.verdict === "CREATOR_WINS" ? C.green : final.verdict === "CHALLENGERS_WIN" ? C.red : C.yellow;
      const tier = final.confidence >= 80 ? "settles" : final.confidence >= 60 ? "settles, contested" : "refunds";
      const { hash } = sealBundle({
        version: VERDICT_BUNDLE_VERSION,
        program: "oracle-chat",
        claimId: 0,
        decidedAt: Date.now(),
        claim,
        // One receipt over everything the Collector read: named source, price feeds and every web hit with its URL.
        evidence: { fetcher: [page.fetcher, web.length ? "web-search" : ""].filter((f) => f && f !== "none").join("+") || "none", text, sha256: hashHex(sha256Bytes(text)), fetchedAt: Date.now() },
        model: v.model,
        rawVerdict: raw,
        adjustments,
        finalVerdict: final,
      });
      console.log(`\n  ${color}${C.bold}${side}${C.off}  ${final.confidence}%  ${C.dim}(${mode === "settle" ? tier : "forecast"})${C.off}`);
      console.log(`  ${final.explanation}`);
      for (const a of adjustments) console.log(`${C.yellow}  ↳ ${a}${C.off}`);
      for (const [i, h] of web.entries()) console.log(`${C.dim}  [${i + 1}] ${h.domain}  ${h.url}${C.off}`);
      console.log(`${C.dim}  model ${v.model ?? "?"} · PoR root 0x${hash}${C.off}\n`);
    } catch (err) {
      console.log(`${C.red}  ${err instanceof Error ? err.message : String(err)}${C.off}\n`);
    }
  }
}

if (/oracle-chat\.ts$/.test(process.argv[1] ?? "")) void main();
