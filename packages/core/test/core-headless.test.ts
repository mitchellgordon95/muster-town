/**
 * Muster Core runs with no server (docs/core.md, grant gr_3dikrfbrn7 step 1, kr_82w5z2h3ho). A World opened on one SQLite
 * file in a temp dir, seeded with nothing imported, runs a grant from proposal to cut through the same verbs the MCP
 * tools and the HTTP routes call: no fastify, no runtime, no desk, no network. Everything here comes from the core's
 * public exports (`../src/index.ts`, which is `@muster-town/core`), so a view that links the library can do the same.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ROOT_GOAL_ID } from "@muster-town/schema";
import { World, actOnAsk, buildingQueue, createBuilding, createResident, forkManager, jobThread, migrate, newId, nowIso, openAsks, openDb, retireFork, townHallIntray, updateBuilding } from "../src/index.ts";

const REPORT = "## What I did\nBuilt the banner.\n## Findings\nIt shows to guests.\n## What I need from you\nNothing needed.";
const STEPS = [
  { size: "S" as const, title: "Build the banner", description: "Ship the banner" },
  { size: "S" as const, title: "Test the banner", description: "Open the lab as a guest" },
];

const dirs: string[] = [];
afterEach(() => { while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true }); });

/** A World on a fresh file: openDb (writes the migrated schema), migrate (idempotent: no migration left), seedDefaults with nothing imported. */
function headlessWorld() {
  const dir = mkdtempSync(join(tmpdir(), "muster-core-headless-"));
  dirs.push(dir);
  const db = openDb(join(dir, "town.db"));
  migrate(db);
  const world = new World(db);
  const seed = world.seedDefaults({});
  // the Bank holds one subscription credit: the only money a grant draws on, and nothing comes from the env
  const input = world.bank.addInput(seed.admin.id, { label: "Test subscription", source: "subscription", model: "claude-sonnet-5-5", tokens: 1, recurrence: "daily", weeklyCapTokens: 1, nextCreditAt: "2099-01-01T00:00:00.000Z", token: "sk-ant-oat01-headless-test" });
  world.db.prepare("INSERT INTO bank_credits (id, inputId, output, tokens, createdAt, expiresAt) VALUES (?, ?, ?, ?, ?, ?)")
    .run("bc_headless", input.id, 10_000_000, 10_000_000, nowIso(), "2099-01-01T00:00:00.000Z");
  world.town.set({ operatingReserveTokens: 0 });
  const admin = world.ops.ensureAvatar(seed.admin.id);
  return { dir, world, seed, admin, close: () => world.close() };
}

describe("Muster Core with no server", () => {
  it("a World on one SQLite file runs a grant from proposal to fund, a step report, the gate and the cut, the queue right at each stage", async () => {
    const { world, seed, admin, close } = headlessWorld();
    try {
      expect(world.host.commit).toBeUndefined(); // no runtime filled in the host hooks
      // a goal, and a building attached to it with a manager
      const goal = world.goalTree.create(admin, { parentId: ROOT_GOAL_ID, text: "A guest sees what the lab is for" });
      const b = createBuilding(world, { name: "Banner Lab", headcount: 2, goalId: goal.id, model: "claude-opus-5-5", cheapModel: "claude-haiku-5-5" }, seed.admin.id);
      const pix = createResident(world, { buildingId: b.id, name: "Pix" });
      updateBuilding(world, b.id, { managerAgentId: pix.id });
      const manager = world.agents.require(pix.id);
      expect(openAsks(world)).toEqual([]);

      // 1. the manager proposes a grant with its steps: a need on its thread, a row awaiting a human, no card yet
      const { grantId } = await world.verbs.propose_grant(manager, {
        title: "A banner for guests", goalId: goal.id, objective: "A guest sees the banner", stopCondition: "Stop when the banner shows",
        keyResults: [{ text: "A guest sees the banner", howToCheck: "Open the lab as a guest" }], steps: STEPS,
      } as never);
      expect(world.grants.require(grantId)).toMatchObject({ status: "proposed", goalId: goal.id, steps: [{ size: "S" }, { size: "S" }] });
      expect(townHallIntray(world).grants.map((g) => g.id)).toContain(grantId);
      expect(openAsks(world)).toEqual([]);

      // 2. the manager renders the money ask: the decision queue holds one card on the grant
      const money = await world.verbs.ask(manager, {
        type: "money", targetId: grantId, title: "Fund the banner grant",
        body: "This is a new proposal. Nothing is spent yet. It has 2 steps, and none is done.\nIf you fund it: the lab builds the banner.\nIf you reject it: nothing is built.",
        branches: [{ label: "Fund", action: "fund" }, { label: "Counter", action: "counter" }, { label: "Reject", action: "reject" }],
        recommendation: "Fund it: two small steps.",
      });
      expect(openAsks(world).map((a) => a.id)).toEqual([money.askId]);
      expect(townHallIntray(world).asks.map((a) => a.id)).toEqual([money.askId]);

      // 3. a human presses Fund (the route POST /api/asks/:id/decide calls this same actOnAsk): the grant is funded as that human, the ask leaves the queue, step 1 is on the building queue
      expect(actOnAsk(world, admin, money.askId, { decision: "Fund", note: "go" }).act.kind).toBe("grant");
      const funded = world.grants.require(grantId);
      expect(funded.status).toBe("funded");
      expect(funded.history.at(-1)).toMatchObject({ action: "fund", byKind: "user", byId: seed.admin.id });
      expect(openAsks(world)).toEqual([]);
      expect(townHallIntray(world).grants.map((g) => g.id)).not.toContain(grantId);
      const [step1] = buildingQueue(world, b.id);
      expect(step1).toMatchObject({ grantId, title: STEPS[0]!.title });

      // 4. a fork runs step 1, books a session that spends the whole ceiling, and files its report: an entry on the job's thread
      const { fork } = forkManager(world, b.id, step1!.id);
      world.assignments.patch(step1!.id, { status: "active" });
      world.sessions.upsert({
        id: newId("se"), agentId: fork.id, assignmentId: step1!.id, meetingId: null, purpose: "work", backend: "host", status: "done", model: "m",
        sdkSessionId: null, output: funded.grantTokens, costUsd: 0, turns: 0, reportId: null, error: null, startedAt: nowIso(), endedAt: nowIso(), funding: null, lane: "grant", grantId,
      } as never);
      const report = await world.verbs.submit_report(fork, { title: "Banner built", body: REPORT, verdict: "continue", left: "Step 2: test the banner." });
      retireFork(world, fork.id);
      expect(jobThread(world, grantId)!.entries.some((e) => e.docId === report.id)).toBe(true);

      // 5. at its ceiling the grant holds at the gate: a row awaiting a human again
      world.grantDesk.checkpoints(b.id);
      expect(world.grants.require(grantId).status).toBe("checkpoint");
      expect(townHallIntray(world).grants.map((g) => g.id)).toContain(grantId);
      const gate = await world.verbs.ask(manager, {
        type: "money", targetId: grantId, title: "The banner grant is held at its ceiling: adjust or cut it",
        body: "You funded this at its ask. It has spent its whole ceiling. One step is done and one is left.\nIf you adjust it: the lab tests the banner.\nIf you cut it: the banner ships untested.",
        branches: [{ label: "Adjust", action: "adjust" }, { label: "Cut", action: "cut" }],
        recommendation: "Cut it: the banner is built.",
      });
      expect(openAsks(world).map((a) => a.id)).toEqual([gate.askId]);

      // 6. the human presses Cut: the grant closes as cut in that human's name, and the queue is empty
      actOnAsk(world, admin, gate.askId, { decision: "Cut", note: "built is enough" });
      const cut = world.grants.require(grantId);
      expect(cut).toMatchObject({ status: "closed", outcome: "cut" });
      expect(cut.history.at(-1)).toMatchObject({ action: "cut", byKind: "user", byId: seed.admin.id, note: expect.stringContaining("built is enough") });
      expect(openAsks(world)).toEqual([]);
      expect(townHallIntray(world).grants.map((g) => g.id)).not.toContain(grantId);
      expect(world.asks.require(gate.askId).status).not.toBe("open");
    } finally {
      close();
    }
  }, 30_000);
});
