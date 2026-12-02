// gr_9rd03fus6j step 2 (kr_tvhto38irw): "What the tokens bought" atop the Spending tab: summary line, one row per closed grant, folded check
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { BoughtRow, FinanceBought } from "../src/api";
import { WhatTheTokensBought, boughtSummary } from "../src/panels/BankSpending";
import { MockApi } from "../src/mock/server";

const row = (id: string, over: Partial<BoughtRow> = {}): BoughtRow => ({
  id, title: `Grant ${id}`, buildingId: "bl_b", building: "Bank Transparency", outcome: "done", outcomeGroup: "done", closedAt: "2026-12-01T10:00:00.000Z",
  tokens: 1_000, grantTokens: 2_000, shipped: [{ title: `${id} shipped`, at: "2026-12-01T10:00:00.000Z" }], keyResultsMet: [], boughtBy: "shipped",
  krCounts: { met: 1, missed: 0, claimed: 0, open: 0 }, ...over,
});
const bought = (rows: BoughtRow[], ok = true): FinanceBought => {
  const tokens = rows.reduce((s, r) => s + r.tokens, 0);
  const done = rows.filter((r) => r.outcomeGroup === "done"), cut = rows.filter((r) => r.outcomeGroup === "cut");
  const sum = (xs: BoughtRow[]) => ({ count: xs.length, tokens: xs.reduce((s, r) => s + r.tokens, 0) });
  return {
    days: 30, from: "2026-11-02T00:00:00.000Z", to: "2026-12-02T00:00:00.000Z", rows,
    totals: { grants: rows.length, tokens, done: sum(done), cut: sum(cut), shippedItems: rows.reduce((s, r) => s + r.shipped.length, 0), byBoughtBy: { shipped: sum(rows.filter((r) => r.boughtBy === "shipped")), "key-results": sum(rows.filter((r) => r.boughtBy === "key-results")), nothing: sum(rows.filter((r) => r.boughtBy === "nothing")) } },
    requests: { done: 3 },
    boughtCheck: { ok, diff: ok ? 0 : 50, rowsSum: tokens, spendSum: ok ? tokens : tokens - 50, outcomeDiff: 0, identity: "Σ bought rows = Σ spend grant rows" },
    at: "2026-12-02T00:00:00.000Z",
  };
};

describe("What the tokens bought", () => {
  it("says the totals in one line", () => {
    const b = bought([row("gr_a"), row("gr_b", { outcome: "cut", outcomeGroup: "cut", tokens: 500, shipped: [], boughtBy: "nothing" })]);
    expect(boughtSummary(b)).toBe("2 grants closed in the last 30 days used 1,500 adj. tokens: 1 done (1,000), 1 cut or stopped (500). They shipped 1 thing; 3 human requests also marked done.");
  });
  it("lists each grant with its link, cost and what it shipped, met key results labelled, and folds the check", () => {
    const b = bought([
      row("gr_a"),
      row("gr_k", { shipped: [], boughtBy: "key-results", keyResultsMet: [{ text: "The tab shows it", unverified: true }] }),
      row("gr_c", { outcome: "cut", outcomeGroup: "cut", shipped: [], boughtBy: "nothing" }),
    ]);
    const html = renderToStaticMarkup(<WhatTheTokensBought b={b} />);
    expect(html).toContain("What the tokens bought");
    expect(html).toContain('href="#/grant/gr_a"');
    expect(html).toContain("gr_a shipped");
    expect(html).toContain("No shipped list; key results met:");
    expect(html).toContain("The tab shows it");
    expect(html).toContain("(met, unverified)");
    expect(html).toContain("Nothing recorded as shipped");
    expect(html).toContain("Bank Transparency · closed 2026-12-01 · cut");
    expect(html).toContain("✓ 1 check passes</summary>");
    expect(html).toContain("<b>3,000</b>");
    expect(renderToStaticMarkup(<WhatTheTokensBought b={bought([row("gr_a")], false)} />)).toContain("✗ 1 of 1 check fails</summary>");
  });
  it("shows the latest 8 until opened", () => {
    const rows = Array.from({ length: 11 }, (_, i) => row(`gr_${i}`));
    expect(renderToStaticMarkup(<WhatTheTokensBought b={bought(rows)} />).match(/bought-row/g)).toHaveLength(8);
    const all = renderToStaticMarkup(<WhatTheTokensBought b={bought(rows)} initialOpen />);
    expect(all.match(/bought-row/g)).toHaveLength(11);
    expect(all).toContain("Show the latest 8");
  });
  it("the mock's rows sum to its spend tree's grant rows", async () => {
    const api = new MockApi();
    const b = await api.financeBought();
    expect(b.boughtCheck.ok).toBe(true);
    expect(b.rows.length).toBeGreaterThan(0);
    expect(b.totals.tokens).toBe(b.rows.reduce((s, r) => s + r.tokens, 0));
  });
});
