/**
 * Notices (docs/legible-delegation.md §8, build step 5): a state change with nothing to do. Each writer files its notice:
 * a grant's close (one `shipped` per item its manager names, then its `closed-loop`), a key result a
 * human verified (`verified`), the Secretary's slate and weekly pattern; `listNotices` (GET /api/notices) filters them.
 */
import { describe, expect, it } from "vitest";
import { buildingRoleId } from "../src/index.ts";
import { goalProduced } from "../src/goal-produced.ts";
import { worldGoalSpend } from "../src/goal-spend.ts";
import fc from "fast-check";
import { fileNotice, gateTitle, listNotices, readableNotice } from "../src/notices.ts";
import type { Notice } from "@muster-town/schema";
import { creditBank, fundBuilding, seededWorld } from "./helpers.ts";

const LAB = "carbon-cycle";
const SHIPPED = [
  { title: "A spend banner", whatYoudSee: "Map → Bank shows today's spend.", picture: "mf_abc123" },
  { title: "A quieter board", whatYoudSee: "The board shows five cards." },
];

async function setup() {
  const s = seededWorld();
  const { world, by, admin } = s;
  creditBank(world, 10_000_000);
  const mei = by("Mei");
  world.ops.updateBuilding(admin, LAB, { managerAgentId: mei.id });
  world.permissions.grant({ kind: "agent", id: mei.id }, buildingRoleId(LAB, "manager"));
  const sec = world.secretary.ensure()!;
  const grant = () => world.grantDesk.propose(mei, world.grantDesk.create(mei, LAB, {
    keyResults: [{ text: "The banner shows today's spend", howToCheck: "Open Map → Bank" }], objective: "A spend banner", approach: "a line", steps: [{ size: "M", title: "Step 1", description: "Do it" }], stopCondition: "s", askTokens: 600_000,
  }).id);
  return { ...s, world, mei, sec, grant };
}

describe("notices", () => {
  it("a funded grant closed as done files its closed loop (funded on, for, closed at, what it bought): the shipped items its manager names at the close, or a line saying it named none", async () => {
    const { world, admin, mei, grant } = await setup();
    const g = grant();
    world.grantDesk.decide(admin, g.id, { action: "fund", tokens: 600_000 });
    world.grantDesk.closeDone(mei, g.id, { note: "the banner is live", shipped: SHIPPED });
    // what it bought is the close's shipped items, each a notice on the grant (its What you'd see line and picture)
    const shipped = listNotices(world, { kind: "shipped" });
    expect(shipped.map((n) => [n.title, n.body, n.picture, n.refs])).toEqual([
      ["A quieter board", "The board shows five cards.", null, [g.id]],
      ["A spend banner", "Map → Bank shows today's spend.", "mf_abc123", [g.id]],
    ]);
    expect(shipped[0]).toMatchObject({ buildingId: LAB, goalId: world.buildings.require(LAB).goalId });
    const loops = listNotices(world, { kind: "closed-loop" });
    expect(loops).toHaveLength(1);
    expect(loops[0]).toMatchObject({ title: "A spend banner", buildingId: LAB, picture: "mf_abc123", refs: [g.id] });
    expect(loops[0]!.body).toMatch(/^You funded this on \d{4}-\d\d-\d\d for 600,000 tokens\. It closed \d{4}-\d\d-\d\d at 0\. Here is what it bought:\n\n- A spend banner: Map → Bank shows today's spend\.\n- A quieter board: The board shows five cards\.$/);
    // a close that names nothing shipped says so, and points at the grant's thread
    const bare = grant();
    world.grantDesk.decide(admin, bare.id, { action: "fund", tokens: 600_000 });
    world.grantDesk.closeDone(mei, bare.id, { note: "done" });
    const loop = listNotices(world, { kind: "closed-loop" }).find((n) => n.refs.includes(bare.id))!;
    expect(loop).toMatchObject({ picture: null, refs: [bare.id] });
    expect(loop.body).toMatch(/^You funded this on \d{4}-\d\d-\d\d for 600,000 tokens\. It closed \d{4}-\d\d-\d\d at 0\. Here is what it bought:\n\nIts manager named nothing shipped at the close; its thread \(the grant page\) has each step's report\.$/);
    expect(listNotices(world, { kind: "shipped" })).toHaveLength(2);
    expect(listNotices(world, { kind: "closed-loop" })).toHaveLength(2);
    // closing marks its key results met: that is no human verification
    expect(listNotices(world, { kind: "verified" })).toHaveLength(0);
  });

  it("the unfiltered feed shows a closed grant once: its shipped notices sit in its closed-loop card as items, each with its picture; kind = shipped still lists them (gr_p875127exg step 2)", async () => {
    const { world, admin, mei, grant } = await setup();
    const g = grant();
    world.grantDesk.decide(admin, g.id, { action: "fund", tokens: 600_000 });
    // a shipped notice of a grant still open stays in the feed on its own
    const open = grant();
    const lone = fileNotice(world, { kind: "shipped", buildingId: LAB, goalId: null, title: "A step landed", body: "", picture: null, refs: [open.id] });
    world.grantDesk.closeDone(mei, g.id, { note: "the banner is live", shipped: SHIPPED });
    const feed = listNotices(world);
    expect(feed.map((n) => n.kind).sort()).toEqual(["closed-loop", "shipped"]);
    expect(feed.find((n) => n.kind === "shipped")!.id).toBe(lone.id);
    const loop = feed.find((n) => n.kind === "closed-loop")!;
    expect(loop.items!.map((it) => [it.title, it.body, it.picture])).toEqual([
      ["A spend banner", "Map → Bank shows today's spend.", "mf_abc123"],
      ["A quieter board", "The board shows five cards.", null],
    ]);
    // the goal filter folds the same way; filtering by kind lists every shipped item one by one, and adds no items
    expect(listNotices(world, { goal: loop.goalId! }).filter((n) => n.kind === "shipped").map((n) => n.id)).toEqual([lone.id]);
    expect(listNotices(world, { kind: "shipped" })).toHaveLength(3);
    expect(listNotices(world, { kind: "closed-loop" })[0]!.items).toBeUndefined();
  });

  it("a key result a human marks met files a verified notice; the Secretary's pattern note is a notice (its slate: secretary-rank.test.ts); the list filters by building, goal, kind and limit, newest first", async () => {
    const { world, admin, mei, sec, grant } = await setup();
    const g = grant();
    world.grantDesk.decide(admin, g.id, { action: "fund", tokens: 600_000 });
    const kr = world.grantDesk.keyResultsOf(g.id)[0]!;
    world.grantDesk.updateKeyResult(mei, kr.id, { status: "claimed", note: "live" });
    expect(listNotices(world, { kind: "verified" })).toHaveLength(0); // a manager's claim verifies nothing
    world.grantDesk.updateKeyResult(admin, kr.id, { status: "met", note: "checked it live" });
    const [v] = listNotices(world, { kind: "verified" });
    expect(v).toMatchObject({ title: "The banner shows today's spend", refs: [kr.id, g.id], buildingId: LAB });
    expect(v!.body).toMatch(/verified it met: checked it live\n\nHow to check: Open Map → Bank$/);
    const pattern = await world.verbs.rank(sec, { pattern: { title: "Two buildings hit the same permission", body: `Both ${g.id} and ${kr.id} stalled on it.`, rule: "Forks ask for a scoped token before starting", ruleCard: { title: "Ask for a scoped token first", body: "Two buildings stalled on the same permission.\nThe rule answers it before it is asked.\nReversing it means deleting the line.", recommendation: "Add it: it stalled two buildings." } } }) as { noticeId: string; askId: string };
    expect(world.notices.require(pattern.noticeId, "notice")).toMatchObject({ kind: "pattern", refs: [g.id, kr.id] });
    expect(world.asks.require(pattern.askId)).toMatchObject({ type: "policy", targetId: `ledger:${pattern.noticeId}` });
    expect(listNotices(world)[0]!.id).toBe(pattern.noticeId);
    expect(listNotices(world, { building: LAB }).every((n) => n.buildingId === LAB)).toBe(true);
    expect(listNotices(world, { goal: v!.goalId! }).map((n) => n.id)).toContain(v!.id);
    expect(listNotices(world, { limit: 1 })).toHaveLength(1);
    expect(() => listNotices(world, { kind: "nope" })).toThrow(/kind: one of shipped, closed-loop, verified, slate, pattern, gate/);
  });
});

describe("a goal's subtree (gr_6kangldj4t step 1)", () => {
  it("the goal filter keeps the notices of the goal and every goal below it; the root also keeps those filed on no goal", async () => {
    const { world } = await setup();
    const mid = fundBuilding(world, LAB, {});
    const leaf = world.goalTree.create(null, { parentId: mid, text: "A leaf under the lab" }).id;
    const other = world.goalTree.create(null, { parentId: "gl_town", text: "A sibling" }).id;
    const at = (goalId: string | null, title: string) => fileNotice(world, { kind: "shipped", buildingId: LAB, goalId, title, body: "", picture: null, refs: [] }).id;
    const onMid = at(mid, "mid"), onLeaf = at(leaf, "leaf"), onOther = at(other, "other"), onNone = at(null, "none");
    expect(listNotices(world, { goal: mid }).map((n) => n.id).sort()).toEqual([onMid, onLeaf].sort());
    expect(listNotices(world, { goal: leaf }).map((n) => n.id)).toEqual([onLeaf]);
    expect(listNotices(world, { goal: "gl_town" }).map((n) => n.id).sort()).toEqual([onMid, onLeaf, onOther, onNone].sort());
    expect(listNotices(world, { goal: "gl_nope" })).toEqual([]);
  });

  it("goalProduced counts the subtree's shipped items, closed grants, key results met and tokens over the window", async () => {
    const { world, admin, mei, grant } = await setup();
    const mid = fundBuilding(world, LAB, {});
    const other = world.goalTree.create(null, { parentId: "gl_town", text: "A sibling" }).id;
    const g = grant();
    expect(world.grants.require(g.id).goalId).toBe(mid);
    world.grantDesk.decide(admin, g.id, { action: "fund", tokens: 600_000 });
    world.grantDesk.closeDone(mei, g.id, { note: "the banner is live", shipped: SHIPPED });
    const p = goalProduced(world, mid, 30);
    expect(p.counts).toMatchObject({ shipped: 2, grantsClosed: 1, keyResultsMet: 1, keyResultsUnverified: 1, keyResultsMissed: 0 });
    expect(p.counts.tokens).toBe(worldGoalSpend(world, mid, 30).total);
    expect(p.shipped.map((n) => n.title)).toEqual(["A quieter board", "A spend banner"]);
    expect(p.grants).toEqual([expect.objectContaining({ id: g.id, title: "A spend banner", outcome: "done", grantTokens: 600_000, spentTokens: 0 })]);
    expect(p.keyResults.map((k) => k.status)).toEqual(["met-unverified"]);
    // the root sees it too; a sibling goal and a window that ends before it do not; the list is capped, the count is not
    expect(goalProduced(world, "gl_town", 30).counts).toMatchObject({ shipped: 2, grantsClosed: 1, keyResultsMet: 1 });
    expect(goalProduced(world, other, 30).counts).toMatchObject({ shipped: 0, grantsClosed: 0, keyResultsMet: 0, tokens: 0 });
    expect(goalProduced(world, mid, 30, new Date(Date.now() - 86_400_000)).counts).toMatchObject({ shipped: 0, grantsClosed: 0 });
    const capped = goalProduced(world, mid, 30, new Date(), 1);
    expect([capped.shipped.length, capped.counts.shipped]).toEqual([1, 2]);
    expect(() => goalProduced(world, "gl_nope")).toThrow();
  });
});

describe("readableNotice: the feed reads gates and request closes as outcomes (gr_p875127exg step 1)", () => {
  const base: Notice = { id: "nt_aaaaaaaaaa", kind: "gate", buildingId: null, goalId: null, title: "", body: "", picture: null, refs: ["gr_aaaaaaaaaa"], createdAt: "2026-12-02T20:00:00.000Z" };

  it("an old gate names its grant first, drops a projection equal to the spend, and keeps the report's title as its body", () => {
    const last = readableNotice({ ...base, title: "Step 3 of 3 landed: 180,401 of 250,000 spent, projected 180,401", body: "\"Calibration that cuts grant holds\": step 3 stopped: retainer not funded" });
    expect([last.title, last.body]).toEqual(["Calibration that cuts grant holds: step 3 of 3 done, 180,401 of 250,000 spent", "step 3 stopped: retainer not funded"]);
    const mid = readableNotice({ ...base, title: "Step 2 of 3 landed: 163,234 of 250,000 spent, projected 215,234", body: "\"Calibration that cuts grant holds\"" });
    expect([mid.title, mid.body]).toEqual(["Calibration that cuts grant holds: step 2 of 3 done, 163,234 of 250,000 spent, projected 215,234", ""]);
  });

  it("an old request close reads as its report's title with the task below", () => {
    const n = readableNotice({ ...base, kind: "shipped", title: "Done: Fix PR #604 if its checks fail", body: "Key result ask: Missed opens a required note field" });
    expect([n.title, n.body]).toEqual(["Key result ask: Missed opens a required note field", "Task: Fix PR #604 if its checks fail"]);
  });

  it("a notice already readable, or of another kind, comes back as it was; ids and refs never change; it is idempotent", () => {
    fc.assert(fc.property(fc.constantFrom(...(["gate", "shipped", "closed-loop", "verified", "slate", "pattern"] as const)), fc.string(), fc.string(), (kind, title, body) => {
      const n = { ...base, kind, title, body };
      const once = readableNotice(n);
      expect(readableNotice(once)).toEqual(once);
      expect([once.id, once.refs, once.kind]).toEqual([n.id, n.refs, n.kind]);
    }));
    const fresh = { ...base, title: gateTitle("A grant", 1, 2, 10, 100, 60), body: "a report" };
    expect(readableNotice(fresh)).toEqual(fresh);
  });
});
