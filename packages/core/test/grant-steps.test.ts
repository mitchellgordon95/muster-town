/**
 * Grant B (gr_b5fyqibfx2): a proposal carries its steps; funding queues step 1 on the building queue (no manager kickoff
 * session, no fallback: 1:1 mt_stsjh68yz2 decision 1); a step's report queues the next one, a pivot nothing; the
 * manager's review stop / redirect cancels a queued next step; migration 096 back-fills open proposals with one step.
 */
import Database from "better-sqlite3";
import { cpSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { applyDecision, buildingQueue, checkWaits, describeWait, reviewDeck, createBuilding, createDoc, createResident, forkManager, jobThread, openManagerEntries, retireFork, updateBuilding } from "../src/index.ts";
import { migrate } from "../src/db.ts";
import { creditBank, renderNeeds, seededWorld } from "./helpers.ts";

const REPORT = "## What I did\nx\n## Findings\ny\n## What I need from you\nNothing needed.";
const KR = { text: "A visitor sees the banner", howToCheck: "Open the lab" };
const STEPS = [
  { size: "M" as const, title: "Build the banner", description: "Ship the banner PR", model: "claude-haiku-5-5" },
  { size: "M" as const, title: "Check it live", description: "Open the lab as a guest" },
  { size: "M" as const, title: "Close it", description: "Measure and close" },
];

function lab() {
  const s = seededWorld();
  const { world, seed, admin } = s;
  const b = createBuilding(world, { name: "Steppy", headcount: 3, model: "claude-opus-5-5", cheapModel: "claude-haiku-5-5" }, seed.admin.id);
  const pix = createResident(world, { buildingId: b.id, name: "Pix" });
  updateBuilding(world, b.id, { managerAgentId: pix.id });
  creditBank(world);
  const page = createDoc(world, { type: "wiki", state: "building", title: "Banner", body: "b", authorId: pix.id, authorKind: "agent", buildingId: b.id, topicOf: b.id }, "page");
  const steps = STEPS.map((st, i) => (i === 0 ? { ...st, pages: [page.id] } : st));
  const propose = (over: Partial<{ steps: typeof steps }> = {}) =>
    world.grantDesk.propose(null, world.grantDesk.create(null, b.id, { keyResults: [KR], objective: "A banner", approach: "a", steps, stopCondition: "s", askTokens: 500_000, ...over }).id);
  const fund = (over: Partial<{ steps: typeof steps }> = {}) => world.grantDesk.decide(admin, propose(over).id, { action: "fund" });
  /** a fork takes the building's first queued assignment and files its report */
  const runStep = async (verdict: "continue" | "pivot" | "stop", resumeWhen?: { after: string } | { pr: number; merge?: boolean }) => {
    const a = buildingQueue(world, b.id)[0]!;
    const { fork } = forkManager(world, b.id, a.id);
    world.assignments.patch(a.id, { status: "active" });
    const r = await world.verbs.submit_report(fork, { title: `Report on ${a.title}`, body: REPORT, verdict, left: "The rest of the plan.", ...(resumeWhen ? { resumeWhen, next: "resume" } : {}) });
    retireFork(world, fork.id);
    return { a, fork, r };
  };
  return { ...s, b: world.buildings.require(b.id), pix: world.agents.require(pix.id), page, propose, fund, runStep };
}

describe("grant B: funding queues step 1, no kickoff session", () => {
  it("fund puts step 1 on the building queue (lane grant, grantStep 0, its model and pages) and no manager assignment", () => {
    const { world, b, pix, page, fund } = lab();
    const g = fund();
    expect(world.grants.require(g.id).steps).toHaveLength(3);
    const q = buildingQueue(world, b.id);
    expect(q).toHaveLength(1);
    expect(q[0]).toMatchObject({ title: "Build the banner", queue: "building", agentId: pix.id, lane: "grant", grantId: g.id, grantStep: 0, model: "claude-haiku-5-5", pages: [page.id] });
    expect(q[0]!.description).toContain("step 1 of 3");
    expect(q[0]!.description).toContain("Ship the banner PR");
    // no kickoff: nothing on the manager's own queue, nothing titled "funded"
    expect(world.assignments.where("agentId = ? AND queue = 'agent'", [pix.id])).toHaveLength(0);
    expect(world.assignments.where("title LIKE '%funded%'", [])).toHaveLength(0);
  });

  it("propose refuses a proposal without steps; a step's model must be one the building runs and its pages topic pages of it", () => {
    const { world, b, propose } = lab();
    expect(() => world.grantDesk.create(null, b.id, { keyResults: [KR], objective: "o", stopCondition: "s", askTokens: 1 } as never)).toThrow();
    expect(() => propose({ steps: [] })).toThrow();
    expect(() => propose({ steps: [{ size: "M", title: "t", description: "d", model: "claude-sonnet-5-5" }] })).toThrow(/Step 1: .*runs forks on/);
    expect(() => propose({ steps: [{ size: "M", title: "t", description: "d", pages: ["dc_nope"] }] })).toThrow(/Step 1: .*topic page/);
    // a draft left with no steps (as before migration 096) can't be proposed
    const d = world.grantDesk.create(null, b.id, { keyResults: [KR], objective: "o", steps: [STEPS[1]!], stopCondition: "s", askTokens: 1 });
    world.grants.upsert({ ...world.grants.require(d.id), steps: [] });
    expect(() => world.grantDesk.propose(null, d.id)).toThrow(/1-5 steps/);
  });
});

describe("a step's model the building no longer allows (decision-5 audit rank 8)", () => {
  it("holds the step: nothing queued on another model, a manager-level entry on the grant's thread names the mismatch", () => {
    const { world, b, propose, admin } = lab();
    const g = propose();
    world.buildings.patch(b.id, { cheapModel: "claude-opus-5-5" });
    world.grantDesk.decide(admin, g.id, { action: "fund" });
    expect(buildingQueue(world, b.id)).toHaveLength(0);
    const held = jobThread(world, `jb_${g.id}`)!.entries.filter((e) => e.moved.kind === "step-held");
    expect(held).toHaveLength(1);
    expect(held[0]).toMatchObject({ level: "manager", authorKind: "code", moved: { grantId: g.id, step: 1, model: "claude-haiku-5-5" } });
    expect(held[0]!.note).toMatch(/^Step 1 of A banner is held: its plan names the model claude-haiku-5-5, which the building no longer allows\. Steppy runs forks on claude-opus-5-5/);
    expect(world.events.list({ types: ["grant.step-held"] })).toHaveLength(1);
  });
});

describe("grant B: a step's report queues the next step", () => {
  it("continue queues step 2 from the report; the last step's report queues nothing", async () => {
    const { world, b, fund, runStep } = lab();
    const g = fund();
    const one = await runStep("continue");
    expect(one.r.nextStepId).toBeTruthy();
    const two = world.assignments.require(one.r.nextStepId!);
    expect(two).toMatchObject({ title: "Check it live", grantStep: 1, lane: "grant", grantId: g.id, queue: "building", fromReportId: one.r.id, fromAssignmentId: one.a.id, model: null });
    expect(one.r.note).toContain("next step");
    await runStep("stop"); // a stop verdict on a step means the step is done: the plan goes on
    expect(buildingQueue(world, b.id).map((a) => a.grantStep)).toEqual([2]);
    const last = await runStep("continue");
    expect(last.r.nextStepId).toBeNull();
    expect(buildingQueue(world, b.id)).toHaveLength(0);
  });

  it("a pivot verdict queues nothing: the manager's review decides", async () => {
    const { world, b, fund, runStep } = lab();
    fund();
    const { r } = await runStep("pivot");
    expect(r.nextStepId).toBeNull();
    expect(buildingQueue(world, b.id)).toHaveLength(0);
  });

  it("the manager's stop or redirect of a step's report cancels the queued next step; approve leaves it", async () => {
    const { world, b, pix, fund, runStep } = lab();
    fund();
    const one = await runStep("continue");
    const manager = { kind: "agent" as const, id: pix.id };
    applyDecision(world, one.r.id, "approve", "", manager);
    expect(world.assignments.require(one.r.nextStepId!).status).toBe("pending");
    const two = await runStep("continue");
    applyDecision(world, two.r.id, "redirect", "Do something else instead", manager);
    expect(world.assignments.require(two.r.nextStepId!).status).toBe("cancelled");

    const s = lab();
    s.fund();
    const first = await s.runStep("continue");
    applyDecision(s.world, first.r.id, "stop", "", { kind: "agent", id: s.pix.id });
    expect(s.world.assignments.require(first.r.nextStepId!).status).toBe("cancelled");
    expect(buildingQueue(world, b.id).filter((a) => a.grantStep != null)).toHaveLength(0); // the redirect's own assignment is not a step
    expect(buildingQueue(world, b.id).some((a) => a.title === "Do something else instead")).toBe(true);
  });

  it("a parked step stays the same step: its continuation keeps grantStep and its report queues the next", async () => {
    const { world, b, fund, runStep } = lab();
    fund();
    const parked = await runStep("continue", { after: new Date(Date.now() + 3_600_000).toISOString() });
    expect(parked.r.nextStepId).toBeNull();
    const cont = world.assignments.require(parked.r.nextAssignmentId!);
    expect(cont.grantStep).toBe(0);
    world.assignments.patch(cont.id, { waitFor: null });
    expect(buildingQueue(world, b.id).map((a) => a.id)).toEqual([cont.id]);
    const resumed = await runStep("continue");
    expect(world.assignments.require(resumed.r.nextStepId!).grantStep).toBe(1);
  });

  it("merge when green (gr_rlt0ctnhqk): a step parked on {pr, merge} whose PR the town merged closes as done with no session, names the sha on its thread and queues the next step", async () => {
    const { world, b, fund, runStep } = lab();
    world.town.set({ workspace: { path: ".", tools: [], branchPrefix: "agent", base: "main", repoUrl: "https://github.com/o/r.git" } });
    const g = fund();
    const parked = await runStep("continue", { pr: 179, merge: true });
    const cont = world.assignments.require(parked.r.nextAssignmentId!);
    expect(cont.waitFor).toEqual({ pr: 179, merge: true });
    // green but not merged yet: a merge wait does not release on passed (the poller merges on the same read)
    world.host.prChecks = () => ({ state: "passed", sha: "a".repeat(40), done: 2, total: 2, checkedAt: "2026-11-19T15:00:00Z" });
    expect(checkWaits(world)).toMatchObject({ unblocked: [], merged: [] });
    expect(describeWait(world, cont.waitFor!)).toContain("and the town to merge it");
    world.host.prChecks = () => ({ state: "merged", sha: "a".repeat(40), mergeSha: "beefcafe1234567890", mergedBy: "town", done: 2, total: 2, checkedAt: "2026-11-19T15:01:00Z" });
    const { merged, unblocked } = checkWaits(world);
    expect(unblocked).toEqual([]);
    expect(merged.map((a) => a.id)).toEqual([cont.id]);
    expect(world.assignments.require(cont.id)).toMatchObject({ status: "done", waitFor: null });
    const entry = jobThread(world, g.id)!.entries.find((e) => e.moved.kind === "merged")!;
    expect(entry).toMatchObject({ note: "merged PR #179 as beefcafe", authorKind: "code", level: "none", assignmentId: cont.id });
    expect(entry.moved).toMatchObject({ pr: 179, sha: "beefcafe1234567890", by: "town" });
    // the plan moves on as the step's report would have made it: step 2 is queued, nothing else
    expect(buildingQueue(world, b.id).map((a) => [a.title, a.grantStep])).toEqual([["Check it live", 1]]);
    expect(world.sessions.where("assignmentId = ?", [cont.id])).toHaveLength(0);
  });

  it("the plan's last step closed by a merged PR puts one manager-level entry on the grant's thread: close_grant or an ask (gr_ko4k7e5i4o, kr_wdza2ktt7e)", async () => {
    const { world, b, pix, fund, runStep } = lab();
    world.town.set({ workspace: { path: ".", tools: [], branchPrefix: "agent", base: "main", repoUrl: "https://github.com/o/r.git" } });
    const g = fund();
    await runStep("continue");
    // a step closed mid-plan by a merge writes no plan-done entry
    const mid = await runStep("continue", { pr: 178, merge: true });
    world.host.prChecks = () => ({ state: "merged", sha: "a".repeat(40), mergeSha: "cafe1234567890", mergedBy: "town", done: 1, total: 1, checkedAt: "2026-11-19T15:00:00Z" });
    checkWaits(world);
    expect(world.assignments.require(mid.r.nextAssignmentId!).status).toBe("done");
    expect(jobThread(world, g.id)!.entries.filter((e) => e.moved.kind === "plan-done")).toEqual([]);
    const last = await runStep("continue", { pr: 179, merge: true });
    const { merged } = checkWaits(world);
    expect(merged.map((a) => a.id)).toEqual([last.r.nextAssignmentId]);
    expect(buildingQueue(world, b.id)).toHaveLength(0);
    const entries = jobThread(world, g.id)!.entries;
    const done = entries.filter((e) => e.moved.kind === "plan-done");
    expect(done).toHaveLength(1);
    expect(done[0]).toMatchObject({ level: "manager", authorKind: "code", assignmentId: last.r.nextAssignmentId, moved: { grantId: g.id, stepsNotRun: [] } });
    expect(done[0]!.note).toContain("close_grant");
    expect(done[0]!.body).toContain("All 3 steps of the plan are done.");
    // it comes after the merged entry and waits in the manager's in-tray
    expect(entries.indexOf(done[0]!)).toBeGreaterThan(entries.findIndex((e) => e.moved.kind === "merged" && e.assignmentId === last.r.nextAssignmentId));
    expect(openManagerEntries(world, b.id).map((e) => e.id)).toContain(done[0]!.id);
    void pix;
  });

  it("a merge wait whose PR failed wakes the work with the reason in its description", async () => {
    const { world, fund, runStep } = lab();
    world.town.set({ workspace: { path: ".", tools: [], branchPrefix: "agent", base: "main", repoUrl: "https://github.com/o/r.git" } });
    fund();
    const parked = await runStep("continue", { pr: 179, merge: true });
    world.host.prChecks = () => ({ state: "failed", sha: "a".repeat(40), done: 2, total: 2, failed: ["merge conflict with main: merge it into the branch and push"], checkedAt: "2026-11-19T15:00:00Z" });
    const { merged, unblocked } = checkWaits(world);
    expect(merged).toEqual([]);
    expect(unblocked.map((a) => a.id)).toEqual([parked.r.nextAssignmentId]);
    const cont = world.assignments.require(parked.r.nextAssignmentId!);
    expect(cont).toMatchObject({ status: "pending", waitFor: null, grantStep: 0 });
    expect(cont.description).toContain("PR #179 when this resumed: failed (merge conflict with main: merge it into the branch and push) on aaaaaaaa.");
  });
});

describe("grant B step 2: the card and the deck show the steps (kr_snardl39qh)", () => {
  it("a proposal's view has its steps with no state; its deck slide lists them numbered", () => {
    const { world, propose } = lab();
    const p = propose();
    expect(world.grantDesk.get(p.id).stepStates).toEqual([null, null, null]);
    renderNeeds(world); // only its ask puts it on a slide (mt_t65exni4et decision 3)
    const slide = reviewDeck(world).slides.find((s) => s.key === `proposal:${p.id}`)!;
    expect(slide.text).toContain("**Steps** (funding queues step 1");
    expect(slide.text).toContain("1. Build the banner\n2. Check it live\n3. Close it");
  });

  it("once funded each step carries its latest assignment: done, queued, none yet", async () => {
    const { world, fund, runStep } = lab();
    const g = fund();
    expect(world.grantDesk.get(g.id).stepStates!.map((x) => x?.status ?? null)).toEqual(["pending", null, null]);
    const { a, r } = await runStep("continue");
    const st = world.grantDesk.get(g.id).stepStates!;
    expect(st[0]).toEqual({ assignmentId: a.id, status: "done", reportId: r.id, spentTokens: 0, priceTokens: 150_000, agentId: world.assignments.require(a.id).agentId, agentName: world.nameOf(world.assignments.require(a.id).agentId), startedAt: null });
    expect(st[1]?.status).toBe("pending");
    expect(st[2]).toBeNull();
  });

  it("each step carries what it spent over all its assignments, a parked continuation included, and its table price (gr_3na7vdmd52)", async () => {
    const { world, pix, fund, runStep } = lab();
    const g = fund();
    const book = (assignmentId: string, output: number) => {
      const s = world.ops.startSession(pix.id, { purpose: "work", model: "claude-opus-5-5", assignmentId, lane: "grant" });
      world.ops.endSession(s.id, { status: "done", counts: { input: 0, output, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0 } });
    };
    const parked = await runStep("continue", { after: new Date(Date.now() + 3_600_000).toISOString() });
    world.assignments.patch(parked.r.nextAssignmentId!, { waitFor: null });
    await runStep("continue");
    book(parked.a.id, 1_000);
    book(parked.r.nextAssignmentId!, 500);
    const st = world.grantDesk.get(g.id).stepStates!;
    expect(st[0]).toMatchObject({ assignmentId: parked.r.nextAssignmentId, status: "done", spentTokens: 1_500, priceTokens: 150_000 });
    expect(st[1]).toMatchObject({ status: "pending", spentTokens: 0, priceTokens: 150_000 });
  });

  it("a step names who runs it and when its first session started, over all its assignments (gr_3puhm1vleo, kr_tf088fjzd9)", async () => {
    const { world, pix, fund, runStep } = lab();
    const g = fund();
    expect(world.grantDesk.get(g.id).stepStates![0]).toMatchObject({ status: "pending", agentId: pix.id, agentName: pix.name, startedAt: null });
    const parked = await runStep("continue", { after: new Date(Date.now() + 3_600_000).toISOString() });
    const s = world.ops.startSession(pix.id, { purpose: "work", model: "claude-opus-5-5", assignmentId: parked.a.id, lane: "grant" });
    world.ops.endSession(s.id, { status: "done", counts: { input: 0, output: 10, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0 } });
    const st = world.grantDesk.get(g.id).stepStates![0]!;
    expect(st.assignmentId).toBe(parked.r.nextAssignmentId);
    expect(st.startedAt).toBe(world.sessions.require(s.id).startedAt);
    expect(st.agentName).toBe(world.nameOf(world.assignments.require(parked.r.nextAssignmentId!).agentId));
  });

});

describe("migration 096: open proposals get one step, funded grants none", () => {
  it("back-fills draft, proposed and countered grants from their objective and approach; leaves funded and closed ones alone", () => {
    const MIGRATIONS = join(fileURLToPath(import.meta.url), "..", "..", "migrations");
    const dir = mkdtempSync(join(tmpdir(), "mig-"));
    cpSync(MIGRATIONS, dir, { recursive: true });
    // 096 and every later migration (098 reads the steps column 096 adds) are left out of the first run
    for (const f of readdirSync(dir)) if (f >= "096") rmSync(join(dir, f));
    const db = new Database(":memory:");
    migrate(db, dir);
    const cols = (db.prepare("PRAGMA table_info(grants)").all() as { name: string }[]).map((c) => c.name);
    expect(cols).not.toContain("steps");
    const ins = db.prepare(`INSERT INTO grants (id, buildingId, objective, approach, testingPlan, stopCondition, askTokens, status, findingsDocIds, checkpointsDone, history, proposedBy, createdAt, updatedAt)
      VALUES (?, 'b', ?, ?, '[]', 's', 1, ?, '[]', '[]', '[]', 'ag', '2026-11-05T00:00:00.000Z', '2026-11-05T00:00:00.000Z')`);
    ins.run("gr_draft", "Draft one", "Do it this way", "draft");
    ins.run("gr_prop", "Proposed one", "", "proposed");
    ins.run("gr_ctr", "Countered one", "Smaller", "countered");
    ins.run("gr_fund", "Funded one", "x", "funded");
    ins.run("gr_closed", "Closed one", "x", "closed");
    cpSync(join(MIGRATIONS, "096_grant_steps.sql"), join(dir, "096_grant_steps.sql"));
    migrate(db, dir);
    const steps = (id: string) => JSON.parse((db.prepare("SELECT steps FROM grants WHERE id = ?").get(id) as { steps: string }).steps);
    expect(steps("gr_draft")).toEqual([{ title: "Step 1: Draft one", description: "As in the approach: Do it this way" }]);
    expect(steps("gr_prop")).toEqual([{ title: "Step 1: Proposed one", description: "Carry out the plan: Proposed one" }]);
    expect(steps("gr_ctr")).toHaveLength(1);
    expect(steps("gr_fund")).toEqual([]);
    expect(steps("gr_closed")).toEqual([]);
    expect((db.prepare("PRAGMA table_info(assignments)").all() as { name: string }[]).map((c) => c.name)).toContain("grantStep");
  });
});
