"use client";

/**
 * /trader body: the News Trader's books and every decision it made, newest first. Its gno.land account and balances are
 * read on the server (app/[locale]/trader/page.tsx), the decisions from the backend (convex/traderDb.ts `feed`), and
 * each stake links its transaction on gnoweb, so nothing here has to be taken on trust.
 */
import { useState } from "react";

import { api } from "@/convex/_generated/api";
import type { Doc } from "@/convex/_generated/dataModel";
import { ExternalMark } from "@/components/ExternalMark";
import { SURFACE } from "@/components/arena/surface";
import { Strip, StripCell } from "@/components/ui/Strip";
import { DecisionsSkeleton, STRIP_VALUE } from "@/components/trader/TraderSkeleton";
import { Link } from "@/i18n/navigation";
import { marketPath } from "@/lib/chains/links";
import { explorerUrl, marketChain, STAKE_TOKEN } from "@/lib/chains/registry";
import { useQuery } from "@/lib/convex-react";

type Decision = Doc<"traderDecisions">;

const chain = marketChain();

/** The trader's gno.land account and balances, read on the server; null when TRADER_ADDRESS is unset or unreadable. */
export interface TraderBooks {
  address: string;
  musd: number | null;
  gnot: number | null;
}

const pct = (x?: number) => (x === undefined ? "–" : `${Math.round(x * 100)}%`);
const ACTION: Record<string, { text: string; cls: string }> = {
  stake: { text: "Staked", cls: "text-win" },
  approved: { text: "Staked after approval", cls: "text-win" },
  propose: { text: "Waiting for approval", cls: "text-cream" },
  approving: { text: "Sending after approval", cls: "text-cream" },
  skip: { text: "Passed", cls: "text-muted" },
  rejected: { text: "Rejected", cls: "text-muted" },
  failed: { text: "Failed", cls: "text-coral" },
};

function DecisionRow({ d }: { d: Decision }) {
  const [open, setOpen] = useState(false);
  const a = ACTION[d.action] ?? { text: d.action, cls: "text-muted" };
  const sideP = d.side === 2 ? (d.probabilityA === undefined ? undefined : 1 - d.probabilityA) : d.probabilityA;
  const sidePool = d.side === 2 ? (d.impliedA === undefined ? undefined : 1 - d.impliedA) : d.impliedA;
  return (
    <li className="grid gap-2 border-b border-line py-3 last:border-0">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <Link href={marketPath(d.chain, d.kind, d.marketId)} className="min-w-0 text-[14px] text-cream hover:underline">
          {d.question}
        </Link>
        <span className={`text-[12px] ${a.cls}`}>
          {a.text}
          {d.stakeUsd ? ` · ${d.stakeUsd.toFixed(2)} ${STAKE_TOKEN} on ${d.side === 1 ? "A" : "B"}` : ""}
        </span>
      </div>
      <p className="m-0 font-mono text-[12px] text-muted">
        forecast {pct(sideP ?? d.probabilityA)} vs pool {pct(sidePool ?? d.impliedA)} · edge {d.edge === undefined ? "–" : `${(d.edge * 100).toFixed(1)} pts`} · confidence{" "}
        {d.confidence ?? "–"} · {new Date(d.at).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" })}
      </p>
      {d.rationale ? <p className="m-0 text-[13px] leading-relaxed text-muted">{d.rationale}</p> : null}
      {d.council ? (
        <p className="m-0 text-[12px] text-muted">
          Council: {d.council.voices} personas at {pct(d.council.probabilityA)} for A
        </p>
      ) : null}
      <div className="flex flex-wrap gap-3 text-[12px]">
        {d.txHash ? (
          <a href={explorerUrl(chain, "tx", d.txHash)} target="_blank" rel="noreferrer" className="text-coral hover:underline">
            stake on gnoweb <ExternalMark />
          </a>
        ) : null}
        {d.headlines.length ? (
          <button onClick={() => setOpen((o) => !o)} aria-expanded={open} className="text-coral hover:underline">
            {open ? "Hide" : "Show"} the {d.headlines.length} headlines it read
          </button>
        ) : (
          <span className="text-dim">no fresh headlines</span>
        )}
      </div>
      {open ? (
        <ul className="m-0 grid list-none gap-1 p-0 text-[12px]">
          {d.headlines.map((h) => (
            <li key={h.url || h.title} className={h.driver ? "text-cream" : "text-muted"}>
              {h.driver ? "● " : "○ "}
              <a href={h.url} target="_blank" rel="noreferrer nofollow" className="hover:underline">
                {h.title}
              </a>{" "}
              <span className="text-dim">· {h.source}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </li>
  );
}

export default function TraderClient({ books }: { books: TraderBooks | null }) {
  // undefined while loading; null when the backend is off (lib/convex-react.ts), which reads as no decisions.
  const raw = useQuery(api.traderDb.feed, { limit: 60 });
  const feed = (raw === null ? [] : raw) as Decision[] | undefined;
  const sent = feed?.filter((d) => d.action === "stake" || d.action === "approved") ?? [];
  const pending = feed?.filter((d) => d.action === "propose").length ?? 0;
  return (
    <div className="grid gap-6">
      <Strip label="The News Trader's books">
        <StripCell
          label="gno.land account"
          value={
            books ? (
              <a href={explorerUrl(chain, "address", books.address)} target="_blank" rel="noreferrer" className="font-mono hover:underline">
                {books.address.slice(0, 8)}…{books.address.slice(-4)}
              </a>
            ) : (
              "–"
            )
          }
        />
        <StripCell label={STAKE_TOKEN} value={books?.musd != null ? books.musd.toFixed(2) : "–"} live />
        <StripCell label="GNOT" value={books?.gnot != null ? books.gnot.toFixed(2) : "–"} />
        <StripCell label="Staked (recent)" value={feed ? `${sent.reduce((s, d) => s + (d.stakeUsd ?? 0), 0).toFixed(2)} ${STAKE_TOKEN}` : STRIP_VALUE} />
        <StripCell label="Waiting for approval" value={feed ? pending : STRIP_VALUE} />
      </Strip>

      <section className={`${SURFACE} grid gap-2 p-4 text-[13px] leading-relaxed text-muted`}>
        <h2 className="m-0 text-[14px] text-cream">How it decides</h2>
        <p className="m-0">
          Every 30 minutes it picks open pools it has not read lately, pulls the last 72 hours of headlines for each, weighs the council&apos;s reads as one more
          opinion and forecasts the outcome without seeing the pool&apos;s odds. It stakes only when its forecast beats the pool by at least 5 points with a
          confidence of 55 or more, sized by quarter Kelly for a parimutuel pool (a bigger stake moves the odds against itself).
        </p>
        <p className="m-0">
          Guardrails: at most 2 {STAKE_TOKEN} a trade and 10 {STAKE_TOKEN} a day; anything above 5 {STAKE_TOKEN} waits for a human. It stakes from its own gno.land
          account, and every decision, a pass included, is listed below.
        </p>
      </section>

      <section aria-label="Decisions" aria-busy={feed === undefined || undefined} className={`${SURFACE} p-4`}>
        <h2 className="m-0 mb-1 text-[14px] text-cream">Decisions</h2>
        {feed === undefined ? (
          <DecisionsSkeleton />
        ) : feed.length === 0 ? (
          <p className="m-0 text-[13px] text-muted">No decisions yet. The first tick reads the open pools.</p>
        ) : (
          <ol className="m-0 grid list-none p-0">
            {feed.map((d) => (
              <DecisionRow key={d._id} d={d} />
            ))}
          </ol>
        )}
      </section>
    </div>
  );
}
