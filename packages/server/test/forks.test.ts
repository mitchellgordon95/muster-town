/** Every fork, live (gr_3dikrfbrn7 step 3): GET /api/forks and /api/forks/:id, fork_status's read for a signed-in human. */
import { forkManager, type ForkStatus } from "@muster-town/core";
import { afterEach, describe, expect, it } from "vitest";
import { json, seededApp } from "./helpers.ts";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()!(); });

async function setup() {
  const s = await seededApp();
  cleanups.push(s.close);
  const { world, seed } = s;
  const mgr = seed.manager!;
  const bid = mgr.homeBuildingId!;
  world.buildings.upsert({ ...world.buildings.require(bid), headcount: world.layout.deskCount(bid) + 2 });
  const { assignmentId } = await world.verbs.assign(mgr, { title: "Watch the forks", description: "Do it.", gap: "test gap" });
  const { fork } = forkManager(world, bid, assignmentId);
  const session = world.ops.startSession(fork.id, { purpose: "work", model: "claude-opus-5-5", assignmentId, backend: "docker" });
  for (const [i, cmd] of ["npm test", "git status", "git push"].entries()) {
    world.events.append({ type: "agent.tool", agentId: fork.id, buildingId: bid, text: "Bash", payload: { sessionId: session.id, tool: "Bash", input: { command: cmd }, toolUseId: `tu_${i}` } });
  }
  world.toolResults.record(session.id, "tu_2", "pushed\nmore");
  const stranger = world.ops.createUser("Stranger");
  return { ...s, bid, fork, session, assignmentId, stranger: { authorization: `Bearer ${stranger.token}` } };
}

describe("GET /api/forks", () => {
  it("lists every live fork the human may read, with building, assignment, lane, tokens and the last 3 calls; ?limit= sets the calls", async () => {
    const { app, auth, fork, assignmentId, bid, world } = await setup();
    const r = await json<{ forks: ForkStatus[]; hidden: number }>(app, "GET", "/api/forks", { headers: auth });
    expect(r.status).toBe(200);
    expect(r.body.hidden).toBe(0);
    expect(r.body.forks).toHaveLength(1);
    const f = r.body.forks[0]!;
    expect(f.fork).toMatchObject({ id: fork.id, status: "working" });
    expect(f.building).toEqual({ id: bid, name: world.buildings.require(bid).name });
    expect(f.assignment).toMatchObject({ id: assignmentId, title: "Watch the forks", lane: "exploration" });
    expect(f.session).toMatchObject({ status: "running", minutes: 0, adjustedTokensSoFar: 0 });
    expect(f.calls.map((c) => c.input)).toEqual(["command: npm test", "command: git status", "command: git push"]);
    expect(f.calls.at(-1)!.result).toBe("pushed");
    const one = await json<{ forks: ForkStatus[] }>(app, "GET", "/api/forks?limit=1", { headers: auth });
    expect(one.body.forks[0]!.calls.map((c) => c.input)).toEqual(["command: git push"]);
  });

  it("a human with no right on the fork's building sees none of it, only the count hidden; signed out or an agent token is refused", async () => {
    const { app, stranger, world, seed } = await setup();
    const r = await json<{ forks: ForkStatus[]; hidden: number }>(app, "GET", "/api/forks", { headers: stranger });
    expect(r).toEqual({ status: 200, body: { forks: [], hidden: 1 } });
    expect((await json(app, "GET", "/api/forks")).status).toBe(401);
    const agent = { authorization: `Bearer ${world.tokens.create("agent", seed.manager!.id)}` };
    expect((await json(app, "GET", "/api/forks", { headers: agent })).status).toBe(403);
  });

  it("a retired fork leaves the list", async () => {
    const { app, auth, world, fork, session } = await setup();
    world.ops.endSession(session.id, { status: "done" });
    world.agents.patch(fork.id, { status: "retired" });
    expect((await json<{ forks: ForkStatus[] }>(app, "GET", "/api/forks", { headers: auth })).body.forks).toEqual([]);
  });
});

describe("GET /api/forks/:id", () => {
  it("returns one fork's full fork_status by fork id or assignment id; the same rule refuses a stranger", async () => {
    const { app, auth, stranger, fork, assignmentId, world } = await setup();
    const byFork = await json<ForkStatus>(app, "GET", `/api/forks/${fork.id}`, { headers: auth });
    expect(byFork.status).toBe(200);
    expect(byFork.body).toEqual(await world.verbs.fork_status(fork.forkOf!, { forkId: fork.id }));
    const byAsg = await json<ForkStatus>(app, "GET", `/api/forks/${assignmentId}?limit=2`, { headers: auth });
    expect(byAsg.body.fork.id).toBe(fork.id);
    expect(byAsg.body.calls).toHaveLength(2);
    const no = await json<{ code: string }>(app, "GET", `/api/forks/${fork.id}`, { headers: stranger });
    expect(no.status).toBe(403);
    expect((await json(app, "GET", "/api/forks/ag_nobody", { headers: auth })).status).toBe(404);
  });
});
