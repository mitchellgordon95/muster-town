/**
 * The quiet-grant backstop (gr_ko4k7e5i4o step 2, kr_xdkjv70e7o): a live grant with no work queued, running or parked, no
 * open ask or need, and no thread entry for 72 h gets one manager-level quiet entry per quiet spell; Town health counts it.
 */
import { describe, expect, it } from "vitest";
import { appendEntry, createBuilding, createSchedule, createResident, healthLine, jobThread, openManagerEntries, quietGrants, quietTick, setAssignmentStatus, townHealth, updateBuilding } from "../src/index.ts";
import { creditBank, seededWorld } from "./helpers.ts";

const HOUR = 3_600_000;
const STEPS = [
  { size: "M" as const, title: "Build the banner", description: "Ship the banner PR" },
  { size: "M" as const, title: "Check it live", description: "Open the lab as a guest" },
];

function lab() {
  const { world, seed, admin } = seededWorld();
  const b = createBuilding(world, { name: "Quietly", headcount: 3, model: "claude-opus-5-5" }, seed.admin.id);
  const pix = createResident(world, { buildingId: b.id, name: "Pix" });
  updateBuilding(world, b.id, { managerAgentId: pix.id });
  creditBank(world);
  const KR = { text: "A visitor sees the banner", howToCheck: "Open the lab", due: "2026-01-01" };
  const d = world.grantDesk.create(null, b.id, { keyResults: [KR], objective: "A banner", approach: "a", steps: STEPS, stopCondition: "s", askTokens: 500_000 });
  world.grantDesk.propose(null, d.id);
  const g = world.grantDesk.decide(admin, d.id, { action: "fund" });
  const at = (h: number) => new Date(Date.parse(world.grants.require(g.id).fundedAt!) + h * HOUR);
  return { world, b, g: world.grants.require(g.id), at };
}

describe("quiet grants (gr_ko4k7e5i4o step 2)", () => {
  it("a funded grant with step 1 still queued is not quiet, however long it waits", () => {
    const { world, at } = lab();
    expect(quietGrants(world, at(100))).toEqual([]);
  });

  it("with nothing in flight it turns quiet after 72 h: one manager entry per spell, then a new spell after the thread moves", () => {
    const { world, b, g } = lab();
    for (const a of world.assignments.where("grantId = ?", [g.id])) setAssignmentStatus(world, a.id, "cancelled");
    const lastEntry = jobThread(world, g.id)!.entries.at(-1)!.createdAt;
    const since = (h: number) => new Date(Date.parse(lastEntry) + h * HOUR);
    expect(quietGrants(world, since(71))).toEqual([]);
    const [q] = quietGrants(world, since(73));
    expect(q).toMatchObject({ grantId: g.id, buildingId: b.id, stepsNotRun: [1, 2], told: false });
    expect(q!.overdueKeyResults).toHaveLength(1);
    expect(q!.tokensHeld).toBe(g.grantTokens);

    const told = quietTick(world, since(73));
    expect(told.map((x) => x.grantId)).toEqual([g.id]);
    const entries = jobThread(world, g.id)!.entries.filter((e) => e.moved.kind === "quiet");
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ level: "manager", authorKind: "code", moved: { grantId: g.id, stepsNotRun: [1, 2] } });
    expect(entries[0]!.note).toContain("quiet for 3 days");
    expect(entries[0]!.body).toContain("close_grant");
    expect(entries[0]!.body).toContain("Key results past due and not met");
    expect(openManagerEntries(world, b.id).map((e) => e.id)).toContain(entries[0]!.id);

    // the quiet entry is no sign of life: still quiet, but told; the next tick writes nothing
    expect(quietGrants(world, since(80))[0]).toMatchObject({ told: true });
    expect(quietTick(world, since(80))).toEqual([]);

    // the thread moves (a manager's note): the clock restarts, and a new quiet spell gets its own entry
    appendEntry(world, { jobId: `jb_${g.id}`, authorKind: "manager", authorId: "x", level: "none", note: "looked at it", createdAt: since(90).toISOString() });
    expect(quietGrants(world, since(100))).toEqual([]);
    expect(quietTick(world, since(163)).map((x) => x.grantId)).toEqual([g.id]);
    expect(jobThread(world, g.id)!.entries.filter((e) => e.moved.kind === "quiet")).toHaveLength(2);
  });

  it("a manager's request_human naming the grant (jobId) puts its need on the grant's thread: the grant is not quiet while it waits", async () => {
    const { world, b, g } = lab();
    for (const a of world.assignments.where("grantId = ?", [g.id])) setAssignmentStatus(world, a.id, "cancelled");
    const pix = world.agents.require(b.managerAgentId ?? world.buildings.require(b.id).managerAgentId!, "agent");
    const req = await world.verbs.request_human(pix, { worth: "Only a human holds the npm account; the registry key result waits on it.", title: "Give the repo an npm token", body: "Add NPM_TOKEN.", kind: "other", jobId: g.id });
    const need = jobThread(world, g.id)!.entries.find((e) => e.id === `en_${req.id}`);
    expect(need).toMatchObject({ jobId: `jb_${g.id}`, level: "human", authorKind: "manager" });
    expect(jobThread(world, b.id)!.entries.find((e) => e.id === `en_${req.id}`)).toBeUndefined();
    const later = new Date(Date.parse(need!.createdAt) + 200 * HOUR);
    expect(quietGrants(world, later)).toEqual([]);
    // a bad or foreign job id is refused, naming the forms
    await expect(world.verbs.request_human(pix, { worth: "Only a human holds the npm account; the registry key result waits on it.", title: "x", body: "y", kind: "other", jobId: "gr_nope" })).rejects.toThrow(/names no job: give a job id/);
  });

  it("a one-shot schedule in its lane still to fire is work in flight: not quiet until it has run", () => {
    const { world, b, g } = lab();
    for (const a of world.assignments.where("grantId = ?", [g.id])) setAssignmentStatus(world, a.id, "cancelled");
    const lastEntry = jobThread(world, g.id)!.entries.at(-1)!.createdAt;
    const at = new Date(Date.parse(lastEntry) + HOUR);
    const later = new Date(Date.parse(lastEntry) + 200 * HOUR);
    const admin = world.users.where("1 = 1", [])[0]!;
    const s = createSchedule(world, b.id, { kind: "user", id: admin.id } as never, { title: "7-day read", description: "Read it", runsAt: new Date(at.getTime() + 300 * HOUR).toISOString(), lane: "grant", grantId: g.id }, null, at);
    expect(s.grantId).toBe(g.id);
    expect(quietGrants(world, later)).toEqual([]);
    world.schedules.upsert({ ...world.schedules.require(s.id), status: "ended", nextRunAt: null });
    expect(quietGrants(world, later).map((q) => q.grantId)).toEqual([g.id]);
  });

  it("an unanswered need or a live ask on its thread means it waits on a person: not quiet", () => {
    const { world, g } = lab();
    for (const a of world.assignments.where("grantId = ?", [g.id])) setAssignmentStatus(world, a.id, "cancelled");
    const lastEntry = jobThread(world, g.id)!.entries.at(-1)!.createdAt;
    const later = new Date(Date.parse(lastEntry) + 200 * HOUR);
    appendEntry(world, { jobId: `jb_${g.id}`, authorKind: "manager", authorId: "x", level: "human", note: "a human must decide", createdAt: lastEntry });
    expect(quietGrants(world, later)).toEqual([]);
  });

  it("Town health counts quiet grants and the tokens they hold; the slate's Health line names them", () => {
    const { world, g } = lab();
    for (const a of world.assignments.where("grantId = ?", [g.id])) setAssignmentStatus(world, a.id, "cancelled");
    const lastEntry = jobThread(world, g.id)!.entries.at(-1)!.createdAt;
    const later = new Date(Date.parse(lastEntry) + 100 * HOUR);
    const h = townHealth(world, later);
    expect(h.quiet).toMatchObject({ count: 1, tokensHeld: g.grantTokens, grants: [{ grantId: g.id }] });
    expect(h.definitions.quiet).toContain("72 hours");
    expect(healthLine(h)).toContain("quiet grants 1");
    expect(townHealth(world, new Date(Date.parse(lastEntry) + HOUR)).quiet).toMatchObject({ count: 0, tokensHeld: 0 });
  });
});
