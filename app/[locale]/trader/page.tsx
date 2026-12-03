import { setRequestLocale } from "next-intl/server";

import TraderClient, { type TraderBooks } from "@/components/trader/TraderClient";
import { gasBalanceUgnot, musdBalanceWei } from "@/lib/chains/client";
import { indexToUsd } from "@/lib/chains/amounts";
import { pageMeta } from "@/lib/seo";

// Balances are re-read every minute.
export const revalidate = 60;

/** The trader's public address (TRADER_ADDRESS, the account of convex/trader.ts's TRADER_MNEMONIC) and its balances. */
async function traderBooks(): Promise<TraderBooks | null> {
  const address = process.env.TRADER_ADDRESS?.trim();
  if (!address) return null;
  const [musd, gnot] = await Promise.all([
    musdBalanceWei(address).then(indexToUsd).catch(() => null),
    gasBalanceUgnot(address).then((u) => Number(u) / 1e6).catch(() => null),
  ]);
  return { address, musd, gnot };
}

export const metadata = pageMeta({
  path: "/trader",
  title: "News Trader · Mimir Markets",
  description: "An AI agent with its own gno.land account that reads the news and trades Mimir's pools, with every decision on the record.",
});

/** /trader: the News Trader's books and its decisions, each with its headlines, edge and stake. */
export default async function TraderPage({ params }: { params: Promise<{ locale: string }> }) {
  setRequestLocale((await params).locale);
  const books = await traderBooks();
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-6 sm:gap-8">
      <header className="grid min-w-0 gap-2">
        <h1 className="m-0 font-display text-app-h1 text-cream">News Trader</h1>
        <p className="m-0 max-w-[60ch] text-[15px] leading-relaxed text-muted">
          An AI agent with its own gno.land account. It reads the headlines, forecasts each market on its own and trades only where the pool looks wrong.
        </p>
      </header>
      <TraderClient books={books} />
    </div>
  );
}
