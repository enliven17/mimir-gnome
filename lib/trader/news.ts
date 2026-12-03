/**
 * Headlines for a market question: Google News' RSS search (no key), fetched through the SSRF-checked research
 * gateway. Only the last `maxAgeHours` count, newest first, so the trader reacts to what changed, not to background.
 */
import { gatewayFetch } from "../research/gateway";

export interface Headline {
  title: string;
  source: string;
  url: string;
  /** Unix ms. */
  publishedAt: number;
}

const decode = (s: string) =>
  s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .trim();

const tag = (item: string, name: string) => decode(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`).exec(item)?.[1] ?? "");

/** Parses an RSS 2.0 feed into headlines (pure). Items without a title or a parseable date are dropped. */
export function parseRss(xml: string): Headline[] {
  const out: Headline[] = [];
  for (const [, item] of xml.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const title = tag(item, "title");
    const publishedAt = Date.parse(tag(item, "pubDate"));
    if (!title || !Number.isFinite(publishedAt)) continue;
    const source = tag(item, "source");
    // Google appends " - Source" to every title; the source has its own field.
    out.push({ title: source && title.endsWith(` - ${source}`) ? title.slice(0, -(source.length + 3)) : title, source, url: tag(item, "link"), publishedAt });
  }
  return out.sort((a, b) => b.publishedAt - a.publishedAt);
}

/** A search query from a market question: the question without filler, bounded. */
export function newsQuery(question: string): string {
  return question
    .replace(/\b(will|by|before|after|the|a|an|on|of|in|at|be|is|are|does|do|end|close|above|below)\b/gi, " ")
    .replace(/[?"“”]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
}

/** The subject of a query: its first words without numbers, dates or prices (the fallback when the full query is too narrow). */
export function subjectQuery(query: string): string {
  return query.split(" ").filter((w) => !/[\d$%]/.test(w)).slice(0, 3).join(" ");
}

async function search(q: string): Promise<Headline[]> {
  const res = await gatewayFetch(`https://news.google.com/rss/search?q=${encodeURIComponent(q)}&hl=en-US&gl=US&ceid=US:en`, { timeoutMs: 8000 });
  return res.status === 200 ? parseRss(res.body) : [];
}

export async function fetchHeadlines(question: string, opts: { maxAgeHours?: number; limit?: number; now?: number } = {}): Promise<Headline[]> {
  const since = (opts.now ?? Date.now()) - (opts.maxAgeHours ?? 72) * 3_600_000;
  const query = newsQuery(question);
  let found = (await search(query)).filter((h) => h.publishedAt >= since);
  const subject = subjectQuery(query);
  if (found.length < 3 && subject && subject !== query) found = (await search(subject)).filter((h) => h.publishedAt >= since);
  return found.slice(0, opts.limit ?? 12);
}
