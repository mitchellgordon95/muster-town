import { describe, expect, it } from "vitest";
import { BLOCKED_LABEL, UNBLOCK_LINE, blockedLabel, grantGroups, krAuthorLine, onTree, planGroups, planProgress, subtreeGoals, unfundableReason, grantSpendLine, krStatusLabel, krTone, settableStatuses, spentShare } from "../src/panels/keyResults";
import { MockApi } from "../src/mock/server";
import { stoplightOf } from "@muster-town/schema";
import { stoplightLabel } from "../src/format";

describe("board key-results view", () => {
  it("grant bar: spend / grant with a percentage, clamped", () => {
    expect(grantSpendLine({ spentTokens: 1_040_000, grantTokens: 2_000_000 })).toBe("1M / 2M adj. tokens (52%)");
    expect(grantSpendLine({ spentTokens: 1_040_000, grantTokens: 2_000_000, holdAtTokens: 1_500_000 })).toBe("1M / 2M adj. tokens (52%) · holds at 1.5M");
    expect(grantSpendLine({ spentTokens: 700_000, grantTokens: 1_500_000, holdAtTokens: 1_350_000 })).toBe("700k / 1.5M adj. tokens (47%) · holds at 1.35M");
    expect(grantSpendLine({ spentTokens: 10_000, grantTokens: 100_000, holdAtTokens: 66_667 })).toBe("10k / 100k adj. tokens (10%) · holds at 66,667");
    expect(grantSpendLine({ spentTokens: 10_000, grantTokens: 30_000, holdAtTokens: 20_000 })).toBe("10k / 30k adj. tokens (33%) · holds at 20k");
    expect(spentShare(3, 2)).toBe(1);
    expect(spentShare(5, 0)).toBe(0);
  });
  it("key-result tones", () => {
    expect([krTone("met"), krTone("missed"), krTone("claimed"), krTone("open")]).toEqual(["ok", "bad", "warn", ""]);
  });
  it("mock board: a goal-directed building gets its live grants, open proposal and exploration; an open one none", async () => {
    const api = new MockApi();
    const ws = await api.board("bl_workshop");
    expect(ws.goal).toMatch(/Muster Town/);
    expect(ws.grants.map((g) => [g.id, g.status])).toEqual([["gr_hud", "checkpoint"], ["gr_tour", "funded"]]);
    expect(ws.proposals.map((p) => p.id)).toEqual(["gr_cli"]);
    // no allowance: the root's town-wide cap with today's use, and the free tokens under the building's goal
    expect(ws.exploration).toMatchObject({ spentTodayTokens: 1_150_000, cap: { tokensPerDay: 3_000_000, goalId: "gl_town", spentTodayTokens: 1_150_000 } });
    expect(ws.exploration.freeTokens).toBeGreaterThan(0);
    const carbon = await api.board("bl_carbon");
    expect(carbon.grants).toEqual([]);
    expect(Array.isArray(carbon.docs)).toBe(true);
  });
  it("Goals tab: the plan's progress line, read from every grant filed in the subtree", async () => {
    const api = new MockApi();
    const grants = await api.subtreeGrants("bl_workshop");
    const root = await api.goalTree();
    // the Workshop sits on the root: its subtree is the whole tree, and every grant filed on a goal in it, any building's
    expect(grants.every((g) => g.status !== "draft")).toBe(true);
    expect(grants.map((g) => g.buildingId)).toContain("bl_carbon");
    expect(subtreeGoals(root).length).toBe(9);
    expect(planProgress(grants.filter(onTree))).toMatch(/^\d+ grants? running · \d+ of \d+ key results? met( · \d+ waits? on you)?$/);
    const kr = (status: string) => ({ status }) as never;
    const g = (id: string, status: string, keyResults: never[] = []) => ({ id, status, createdAt: "1", updatedAt: "1", fundedAt: null, keyResults }) as unknown as Parameters<typeof planProgress>[0][number];
    // met includes met, unverified; a held grant waits on you; a rejected proposal or a draft is not on the plan
    const list = [g("a", "funded", [kr("met"), kr("open")]), g("b", "checkpoint", [kr("met-unverified")]), g("c", "closed", [kr("met")]), g("r", "rejected", [kr("open")]), g("d", "draft", [kr("open")])];
    expect(planProgress(list)).toBe("1 grant running · 3 of 4 key results met · 1 waits on you");
    expect(planProgress([])).toBe("0 grants running · 0 of 0 key results met");
    expect(krStatusLabel("open")).toBe("open");
    expect(krStatusLabel("met-unverified")).toBe("met, unverified");
  });
  it("Goals tab groups: waits on you (proposals, counters, gates; oldest first), running now (newest funding first), done; drafts and rejected left out", () => {
    const g = (id: string, status: string, createdAt: string, updatedAt = createdAt) => ({ id, status, createdAt, updatedAt, fundedAt: null }) as unknown as Parameters<typeof planGroups>[0][number];
    const list = [g("a", "closed", "1", "5"), g("b", "proposed", "3"), g("c", "funded", "2"), g("d", "countered", "1"), g("e", "checkpoint", "2", "9"), g("f", "draft", "1"), g("h", "rejected", "1", "2"), g("s", "stopping", "4")];
    const { waits, running, done } = planGroups(list);
    expect([waits.map((x) => x.id), running.map((x) => x.id), done.map((x) => x.id)]).toEqual([["d", "e", "b"], ["s", "c"], ["a"]]);
    const old = grantGroups(list);
    expect(old.proposals.map((x) => x.id)).toEqual(["d", "b"]);
  });
  it("settings edit path: a human edits and judges a grant's key result; one an open grant carries can't be deleted", async () => {
    const api = new MockApi();
    const k = (await api.keyResults("bl_workshop")).keyResults[0]!;
    const edited = await api.updateKeyResult(k.id, { text: "Strangers can fund the Bank" });
    expect(edited.text).toBe("Strangers can fund the Bank");
    expect((await api.updateKeyResult(k.id, { status: "met" })).status).toBe("met");
    await expect(api.deleteKeyResult("kr_bl_workshop_0")).rejects.toThrow(/gr_hud/);
    expect(settableStatuses(false)).not.toContain("met");
    expect(settableStatuses(true)).toContain("missed");
  });
  it("stoplight: the mock board and snapshot carry it for every lab, never the Town Hall; the rule is the schema's", async () => {
    const api = new MockApi();
    const ws = await api.board("bl_workshop");
    expect(ws.stoplight).toEqual({ light: "yellow", reason: 'grant "HUD on narrow screens" is held at its checkpoint' });
    const snap = await api.town();
    expect(snap.buildings.find((b) => b.id === "bl_workshop")?.stoplight?.light).toBe("yellow");
    expect(snap.buildings.find((b) => b.id === "bl_carbon")?.stoplight?.light).toBe("grey");
    expect((await api.board("bl_carbon")).stoplight?.light).toBe("grey");
    expect(snap.buildings.find((b) => b.id === "bl_townhall")?.stoplight).toBeNull();
    expect(stoplightOf([{ status: "funded", objective: "x" }])).toEqual({ light: "green", reason: "1 funded grant running" });
    expect(stoplightOf([{ status: "checkpoint", objective: "x", title: "Lab banner" }])).toEqual({ light: "yellow", reason: 'grant "Lab banner" is held at its checkpoint' });
    expect(stoplightOf([])).toEqual({ light: "grey", reason: "no funded grant: the building explores or idles" });
    expect([stoplightLabel("green"), stoplightLabel("yellow"), stoplightLabel("grey")]).toEqual(["Running", "Held at a checkpoint", "No funded grant"]);
  });

  it("mock: a lab with no grant is not blocked (key results belong to grants)", async () => {
    const api = new MockApi();
    const b = await api.createBuilding({ name: "Empty", headcount: 2 });
    expect((await api.board(b.id)).blocked).toBeNull();
    expect((await api.board(b.id)).stoplight?.light).toBe("grey");
  });
});

describe("blocked state", () => {
  it("only a lab with blockedAt reads blocked; the Town Hall never does", () => {
    const at = "2026-10-25T18:00:00.000Z";
    expect(blockedLabel({ kind: "lab", blockedAt: at })).toBe(BLOCKED_LABEL);
    expect(blockedLabel({ kind: "lab", blockedAt: null })).toBeNull();
    expect(blockedLabel({ kind: "town-hall", blockedAt: at })).toBeNull();
    expect(UNBLOCK_LINE).toMatch(/human/);
    expect(UNBLOCK_LINE).toMatch(/grant with its own key results/);
  });
  it("names who wrote a key result (a human or the manager) and who edited it; nothing for older ones", () => {
    expect(krAuthorLine({ createdByName: "Pix", editedByName: null })).toBe("Written by Pix");
    expect(krAuthorLine({ createdByName: "Pix", editedByName: "Pix" })).toBe("Written by Pix");
    expect(krAuthorLine({ createdByName: "Pix", editedByName: "Mitchell" })).toBe("Written by Pix, edited by Mitchell");
    expect(krAuthorLine({ createdByName: null, editedByName: "Mitchell" })).toBe("Edited by Mitchell");
    expect(krAuthorLine({})).toBeNull();
  });
  it("a proposal naming no key result can't be funded; one naming one can", () => {
    expect(unfundableReason({ status: "proposed", keyResults: [] })).toMatch(/counter/);
    expect(unfundableReason({ status: "countered", keyResults: [] })).toBeNull();
  });
  it("mock Town Hall in-tray: a building with no grants and no key results is not blocked", async () => {
    const api = new MockApi();
    expect((await api.intray("bl_townhall")).blocked).toEqual([]);
    for (const id of ["gr_ocean", "gr_land"]) await api.decideGrant(id, { action: "reject", note: "" });
    for (const k of (await api.board("bl_carbon")).keyResults) await api.deleteKeyResult(k.id);
    expect((await api.intray("bl_townhall")).blocked).toEqual([]);
    expect((await api.intray("bl_carbon")).blocked).toEqual([]);
  });
});

describe("a grant's row in plain words (gr_2ph41ceshe step 2)", async () => {
  const { grantNowLine, grantKrLine, grantKrLate, grantStatusLine } = await import("../src/panels/keyResults");
  type G = Parameters<typeof grantNowLine>[0];
  const steps = [{ title: "Build it" }, { title: "Polish it" }, { title: "Check it live" }] as G["steps"];
  const st = (status: string) => ({ assignmentId: "as_x", status, reportId: null }) as NonNullable<NonNullable<G["stepStates"]>[number]>;
  const g = (over: Partial<G>): G => ({ status: "funded", steps, stepStates: [], spentTokens: 40_000, grantTokens: 390_000, askTokens: 390_000, closedAt: null, shipped: [], keyResults: [], ...over }) as G;
  const banned = /\b(funded|checkpoint|claimed|met-unverified|unverified)\b/i;

  it("names the running step, or the next one", () => {
    expect(grantNowLine(g({ stepStates: [st("done"), st("active"), null] }))).toBe("Step 2 of 3 running: Polish it");
    expect(grantNowLine(g({ stepStates: [st("done"), null, null] }))).toBe("Next: step 2 of 3: Polish it");
    expect(grantNowLine(g({ stepStates: [st("done"), st("pending"), null] }))).toBe("Next: step 2 of 3, queued: Polish it");
    expect(grantNowLine(g({ stepStates: [st("done"), st("done"), st("done")] }))).toBe("All 3 steps done: the manager closes it next");
    expect(grantNowLine(g({ steps: [] }))).toMatch(/^No steps planned · spent/);
  });

  it("says waits on you, and what a closed grant shipped", () => {
    expect(grantNowLine(g({ status: "proposed" }))).toMatch(/^A new plan asking/);
    expect(grantNowLine(g({ status: "checkpoint" }))).toMatch(/^Used its budget, 40k of 390k tokens: continue or cut it$/);
    const shipped = [1, 2, 3, 4].map(() => ({ title: "t", body: "b", picture: null, at: "2026-12-01T00:00:00Z" }));
    expect(grantNowLine(g({ status: "closed", closedAt: "x", shipped }), () => "2 days ago")).toBe("Closed 2 days ago · shipped 4 things");
    expect(grantNowLine(g({ status: "closed" }))).toBe("Closed · nothing shipped on record");
  });

  it("counts key results met and names the next due date, late or not", () => {
    const krs = [{ status: "met-unverified", due: "2026-12-01" }, { status: "claimed", due: "2026-12-20" }, { status: "open", due: "2026-12-14" }] as G["keyResults"];
    expect(grantKrLine(g({ keyResults: krs }), "2026-12-10")).toBe("1 of 3 key results met · next due Dec 14");
    expect(grantKrLine(g({ keyResults: krs }), "2026-12-17")).toBe("1 of 3 key results met · next was due Dec 14, 3 days late");
    expect(grantKrLate(g({ keyResults: krs }), "2026-12-17")).toBe(true);
    expect(grantKrLate(g({ keyResults: krs }), "2026-12-10")).toBe(false);
    expect(grantKrLine(g({ status: "closed", keyResults: krs }), "2026-12-17")).toBe("1 of 3 key results met");
    expect(grantKrLine(g({}))).toBeNull();
  });

  it("keeps every system word off the row and in the status line", () => {
    const krs = [{ status: "met-unverified", due: null }, { status: "claimed", due: "2026-12-20" }] as G["keyResults"];
    for (const status of ["funded", "checkpoint", "proposed", "countered", "stopping", "closed"] as const) {
      const x = g({ status, keyResults: krs, stepStates: [st("done"), st("active"), null] });
      expect(grantNowLine(x)).not.toMatch(banned);
      expect(grantKrLine(x, "2026-12-10") ?? "").not.toMatch(banned);
    }
    expect(grantStatusLine(g({ keyResults: krs, stepStates: [st("done"), st("active"), null] }))).toBe("Status: funded · steps done, active, not queued · key results met-unverified, claimed · spent 40k of 390k tokens");
  });
});
