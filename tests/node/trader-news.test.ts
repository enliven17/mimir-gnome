import assert from "node:assert/strict";
import test from "node:test";

import { parseEstimate } from "../../lib/trader/estimate";
import { newsQuery, parseRss, subjectQuery } from "../../lib/trader/news";

const feed = `<rss><channel>
<item><title>Fed holds rates steady - Reuters</title><link>https://n/1</link><pubDate>Tue, 01 Dec 2026 10:00:00 GMT</pubDate><source url="https://reuters.com">Reuters</source></item>
<item><title><![CDATA[Bitcoin &amp; ether rally]]></title><link>https://n/2</link><pubDate>Tue, 01 Dec 2026 12:00:00 GMT</pubDate></item>
<item><title>No date</title></item>
</channel></rss>`;

test("RSS items become headlines, newest first, source suffix dropped", () => {
  const h = parseRss(feed);
  assert.equal(h.length, 2);
  assert.equal(h[0].title, "Bitcoin & ether rally");
  assert.equal(h[1].title, "Fed holds rates steady");
  assert.equal(h[1].source, "Reuters");
});

test("the search query keeps the subject, not the filler", () => {
  assert.equal(newsQuery("Will BTC close above $100k by Dec 31?"), "BTC $100k Dec 31");
  assert.equal(subjectQuery("Real Madrid win Champions League 2026 final"), "Real Madrid win");
  assert.equal(subjectQuery("BTC $100k Dec 31"), "BTC Dec");
});

test("estimates are bounded and drivers must point at real headlines", () => {
  const e = parseEstimate('ok {"probabilityA": 0.7, "confidence": 140, "rationale": "r", "drivers": [0, 5, -1]}', 2);
  assert.deepEqual(e, { probabilityA: 0.7, confidence: 100, rationale: "r", drivers: [0] });
  assert.equal(parseEstimate('{"probabilityA": 1.4, "confidence": 50}', 0), null);
  assert.equal(parseEstimate("no json", 0), null);
});

test("a bought council signal enters the prompt as one more opinion, the pool's odds never do", async () => {
  const { estimatePrompt } = await import("../../lib/trader/estimate");
  const m = { question: "Q?", labelA: "Yes", labelB: "No", resolutionUrl: "https://x", deadline: 1_800_000_000 };
  assert.match(estimatePrompt(m, [], 0, { probabilityA: 0.62, voices: 5, agreement: 0.8 }), /5 personas, 80% agreeing\) puts side A at 62%/);
  assert.doesNotMatch(estimatePrompt(m, [], 0), /council/);
});
