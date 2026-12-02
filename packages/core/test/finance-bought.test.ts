import { describe, expect, it } from "vitest";
import { financeBought, spendTokensByGrant, type BoughtInputs, type SpendNode } from "../src/index.ts";

const NOW = new Date("2026-12-02T21:00:00.000Z");
const grantNode = (id: string, tokens: number, children?: SpendNode[]): SpendNode => ({ kind: "grant", id, name: id, tokens, share: 0, sessions: 1, usd: 0, outcomeGroup: "done", ...(children ? { children } : {}) });
const building = (id: string, kids: SpendNode[]): SpendNode => ({ kind: "building", id, name: id, tokens: kids.reduce((s, k) => s + k.tokens, 0), share: 0, sessions: kids.length, usd: 0, children: kids });

function inputs(over: Partial<BoughtInputs> = {}): BoughtInputs {
  return {
    spendRows: [
      building("bl_bank", [grantNode("gr_done", 300_000), grantNode("gr_old", 50_000), grantNode("gr_cut", 20_000), grantNode("gr_open", 9_000)]),
      // the same grant can run sessions in a second building
      building("bl_ui", [grantNode("gr_done", 1_000), grantNode("gr_before", 7_000)]),
    ],
    grants: [
      { id: "gr_done", objective: "Show the tokens. More words", title: "Show what the tokens bought", status: "closed", outcome: "done", closedAt: "2026-12-01T10:00:00.000Z", buildingId: "bl_bank", grantTokens: 300_000 },
      { id: "gr_old", objective: "Old grant with no shipped notices", status: "closed", outcome: "done", closedAt: "2026-11-12T10:00:00.000Z", buildingId: "bl_bank", grantTokens: 60_000 },
      { id: "gr_cut", objective: "Cut grant", status: "closed", outcome: "stopped", closedAt: "2026-11-30T10:00:00.000Z", buildingId: "bl_bank", grantTokens: 100_000 },
      { id: "gr_open", objective: "Still running", status: "funded", buildingId: "bl_bank" },
      { id: "gr_before", objective: "Closed before the window", status: "closed", outcome: "done", closedAt: "2026-10-20T10:00:00.000Z", buildingId: "bl_ui" },
    ],
    notices: [
      { kind: "shipped", title: "Second item", refs: ["gr_done"], createdAt: "2026-12-01T10:00:02.000Z" },
      { kind: "shipped", title: "First item", refs: ["gr_done"], createdAt: "2026-12-01T10:00:01.000Z" },
      { kind: "closed-loop", title: "Closed loop", refs: ["gr_done"], createdAt: "2026-12-01T10:00:03.000Z" },
      { kind: "shipped", title: "Before window", refs: ["gr_before"], createdAt: "2026-10-20T10:00:00.000Z" },
      { kind: "shipped", title: "Done: a human request", refs: ["dc_report", "dc_src"], createdAt: "2026-11-25T10:00:00.000Z" },
      { kind: "shipped", title: "Done: an old request", refs: ["dc_x"], createdAt: "2026-10-01T10:00:00.000Z" },
    ],
    keyResults: [
      { grantId: "gr_old", status: "met", text: "The tab shows X" },
      { grantId: "gr_old", status: "met-unverified", text: "The endpoint returns Y" },
      { grantId: "gr_old", status: "missed", text: "Missed one" },
      { grantId: "gr_done", status: "met", text: "Not listed: it has shipped items" },
    ],
    buildings: [{ id: "bl_bank", name: "Bank Transparency" }, { id: "bl_ui", name: "UI / UX" }],
    ...over,
  };
}

describe("what the tokens bought (GET /api/finance/bought, gr_9rd03fus6j)", () => {
  it("sums each grant's rows across buildings", () => {
    expect(spendTokensByGrant(inputs().spendRows).get("gr_done")).toBe(301_000);
  });

  it("lists grants closed in the window, newest first, with tokens from the spend tree and shipped titles oldest first", () => {
    const b = financeBought(inputs(), NOW);
    expect(b.rows.map((r) => r.id)).toEqual(["gr_done", "gr_cut", "gr_old"]);
    expect(b.rows[0]).toMatchObject({ title: "Show what the tokens bought", building: "Bank Transparency", tokens: 301_000, grantTokens: 300_000, boughtBy: "shipped", outcomeGroup: "done", keyResultsMet: [] });
    expect(b.rows[0]!.shipped.map((s) => s.title)).toEqual(["First item", "Second item"]);
    expect(b.rows[1]).toMatchObject({ id: "gr_cut", outcomeGroup: "cut", boughtBy: "nothing", tokens: 20_000 });
  });

  it("falls back to met key results, labelled, when a grant has no shipped notice", () => {
    const old = financeBought(inputs(), NOW).rows.find((r) => r.id === "gr_old")!;
    expect(old.boughtBy).toBe("key-results");
    expect(old.keyResultsMet).toEqual([{ text: "The tab shows X", unverified: false }, { text: "The endpoint returns Y", unverified: true }]);
    expect(old.krCounts).toEqual({ met: 1, missed: 1, claimed: 0, open: 0, unverified: 1 });
  });

  it("totals and boughtCheck close; requests count grant-less shipped notices in the window", () => {
    const b = financeBought(inputs(), NOW);
    expect(b.totals).toMatchObject({ grants: 3, tokens: 371_000, done: { count: 2, tokens: 351_000 }, cut: { count: 1, tokens: 20_000 }, shippedItems: 2 });
    expect(b.totals.byBoughtBy).toEqual({ shipped: { count: 1, tokens: 301_000 }, "key-results": { count: 1, tokens: 50_000 }, nothing: { count: 1, tokens: 20_000 } });
    expect(b.requests.done).toBe(1);
    expect(b.boughtCheck).toMatchObject({ ok: true, diff: 0, outcomeDiff: 0, rowsSum: 371_000, spendSum: 371_000 });
    expect(b).toMatchObject({ days: 30, to: NOW.toISOString(), from: "2026-11-02T21:00:00.000Z" });
  });

  it("a grant closed with no sessions counts 0 tokens; a shorter window drops older grants", () => {
    const b = financeBought(inputs({ days: 3 }), NOW);
    expect(b.rows.map((r) => r.id)).toEqual(["gr_done", "gr_cut"]);
    const none = financeBought(inputs({ spendRows: [] }), NOW);
    expect(none.totals.tokens).toBe(0);
    expect(none.boughtCheck.ok).toBe(true);
  });
});
