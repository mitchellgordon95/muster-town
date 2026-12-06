// gr_m0gfmbtvte step 2 (kr_ns4m8j87co): "Spoken for" on the Balance tab: one folded line, one row per claim, folded check
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ClaimRow, FinanceClaims } from "../src/api";
import { SpokenFor, spokenForLine } from "../src/panels/SpokenFor";
import { MockApi } from "../src/mock/server";
import { claimedTokens } from "../src/format";

const row = (id: string, over: Partial<ClaimRow> = {}): ClaimRow => ({
  kind: "funded", id, title: `Grant ${id}`, buildingId: "bl_b", building: "Bank Transparency", goalId: "gl_x", goal: null, status: "funded",
  at: "2026-12-01T10:00:00.000Z", ageDays: 5, ceiling: 300_000, spent: 100_000, left: 200_000, stepsDone: 1, stepsPlanned: 2, pastCeiling: false, shortTokens: 0, ...over,
});
const claims = (rows: ClaimRow[], ok = true): FinanceClaims => {
  const tot = (k?: ClaimRow["kind"]) => { const xs = rows.filter((r) => !k || r.kind === k); return { count: xs.length, tokens: xs.reduce((s, r) => s + r.left, 0) }; };
  const totals = { funded: tot("funded"), retainer: tot("retainer"), reserved: tot("reserved"), ask: tot("ask"), all: tot() };
  const kinds = Object.fromEntries((["funded", "retainer", "reserved", "ask"] as const).map((k) => [k, { rowsSum: totals[k].tokens, free: totals[k].tokens + (ok ? 0 : 7), diff: ok ? 0 : -7 }])) as FinanceClaims["claimsCheck"]["kinds"];
  return { rows, totals, free: null, claimsCheck: { ok, kinds, retainerJobs: { rows: totals.retainer.count, free: totals.retainer.count }, identity: "Σ rows = free term" }, at: "2026-12-06T00:00:00.000Z" };
};

describe("Spoken for", () => {
  it("folds to one line: the total and each kind's count", () => {
    const c = claims([row("gr_a"), row("gr_b", { left: 50_000 }), row("sc_r", { kind: "retainer", ceiling: 90_000, spent: null, left: 30_000, stepsPlanned: null }), row("gr_q", { kind: "ask", status: "proposed", spent: null, left: 240_000 })]);
    expect(spokenForLine(c)).toBe("Spoken for: 520,000 · 2 grants · 1 retainer · 1 ask");
    const html = renderToStaticMarkup(<SpokenFor c={c} />);
    expect(html).toContain('<details class="spoken-for" id="bank-spoken-for">');
    expect(html).toContain("<summary");
  });
  it("opens to one row per claim: grant link, building, spend bar, left, days, past-ceiling marker", () => {
    const c = claims([
      row("gr_a"),
      row("gr_over", { status: "checkpoint", spent: 330_000, left: 0, pastCeiling: true }),
      row("gr_cp", { status: "checkpoint", spent: 300_000, left: 0 }),
      row("sc_r", { kind: "retainer", title: "Daily digest", ceiling: 90_000, spent: null, left: 30_000, stepsPlanned: null }),
    ]);
    const html = renderToStaticMarkup(<SpokenFor c={c} initialOpen />);
    expect(html.match(/spoken-row/g)).toHaveLength(4);
    expect(html).toContain('href="#/grant/gr_a"');
    expect(html).not.toContain('href="#/grant/sc_r"');
    expect(html).toContain("funded grant · Bank Transparency · step 2 of 2");
    expect(html).toContain("100,000 of 300,000");
    expect(html).toContain('style="width:33.33333333333333%"');
    expect(html).toContain("past ceiling by 30,000");
    expect(html).toContain('class="spoken-bar over"');
    expect(html).toContain("at its checkpoint");
    expect(html).toContain("<b>230,000</b>");
    expect(html).toContain("✓ 1 check passes</summary>");
    expect(renderToStaticMarkup(<SpokenFor c={claims([row("gr_a")], false)} />)).toContain("✗ 1 of 1 check fails</summary>");
  });
  it("the mock's rows sum to its free terms, so the line equals the Claimed row", async () => {
    const api = new MockApi();
    const c = await api.financeClaims();
    expect(c.claimsCheck.ok).toBe(true);
    const bank = await api.bank();
    expect(c.totals.all.tokens).toBe(claimedTokens(bank.free!));
    expect(c.rows.length).toBeGreaterThan(0);
  });
});
