import test from "node:test";
import assert from "node:assert/strict";

import { distinctDomains, parseDeadline } from "../../scripts/oracle-chat";

test("deadlines: empty means already passed, relative and ISO forms parse, junk is refused", () => {
  const now = Date.UTC(2026, 10, 29, 12);
  assert.equal(parseDeadline("", now), now / 1000 - 60);
  assert.equal(parseDeadline("+2h", now), now / 1000 + 7200);
  assert.equal(parseDeadline("-1d", now), now / 1000 - 86400);
  assert.equal(parseDeadline("2026-12-01T00:00Z", now), Date.UTC(2026, 11, 1) / 1000);
  assert.equal(parseDeadline("soon", now), null);
});

test("web hits count once per domain, best ranked first, bad URLs dropped", () => {
  const hits = [
    { url: "https://www.nba.com/game/1" },
    { url: "https://statsdmz.nba.com/game/2.pdf" },
    { url: "not a url" },
    { url: "https://apnews.com/x" },
  ];
  assert.deepEqual(distinctDomains(hits).map((h) => [h.domain, h.url]), [["nba.com", "https://www.nba.com/game/1"], ["apnews.com", "https://apnews.com/x"]]);
  assert.equal(distinctDomains(hits, 1).length, 1);
});
