// Muster Core embedded with plain node: no repo, no TypeScript loader, no server (docs/core.md; grant gr_euarwngb34).
//   npm install @muster-town/core @muster-town/schema && node index.mjs
// It opens a World on one SQLite file in a temp dir, seeds an empty town, and runs one grant's money path through the
// same verbs the MCP tools and the HTTP routes call: propose, fund as a human, a step report, the gate, the cut.
// CI packs both packages, installs the tarballs in an empty dir outside the repo and runs this file (scripts/pack-lib.mjs --run-example).
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ROOT_GOAL_ID } from "@muster-town/schema";
import { World, actOnAsk, buildingQueue, createBuilding, createResident, forkManager, jobThread, newId, nowIso, openAsks, openDb, retireFork, updateBuilding } from "@muster-town/core";

const dir = mkdtempSync(join(tmpdir(), "muster-embed-"));
const world = new World(openDb(join(dir, "town.db")));
const say = (stage, grantId) => {
  const g = world.grants.require(grantId);
  console.log(`${stage.padEnd(10)} grant ${g.id} status=${g.status}${g.outcome ? ` outcome=${g.outcome}` : ""} ceiling=${g.grantTokens} open asks=${openAsks(world).length}`);
};
const fail = (msg) => { console.error(`embed: ${msg}`); process.exitCode = 1; throw new Error(msg); };

try {
  // an empty town: an admin human, the Town Hall and its Planner; nothing imported
  const seed = world.seedDefaults({});
  const admin = world.ops.ensureAvatar(seed.admin.id);
  // the Bank holds tokens to fund from. A live town's credits arrive from a subscription or an API key on its schedule;
  // here one credit is written directly so the example needs no credential and no network
  const input = world.bank.addInput(seed.admin.id, { label: "Embed example", source: "subscription", model: "claude-sonnet-5-5", tokens: 1, recurrence: "daily", weeklyCapTokens: 1, nextCreditAt: "2099-01-01T00:00:00.000Z", token: "sk-ant-oat01-embed-example" });
  world.db.prepare("INSERT INTO bank_credits (id, inputId, output, tokens, createdAt, expiresAt) VALUES (?, ?, ?, ?, ?, ?)").run(newId("bc"), input.id, 10_000_000, 10_000_000, nowIso(), "2099-01-01T00:00:00.000Z");
  world.town.set({ operatingReserveTokens: 0 });

  // a goal, and a building attached to it with its manager
  const goal = world.goalTree.create(admin, { parentId: ROOT_GOAL_ID, text: "A guest sees what the lab is for" });
  const lab = createBuilding(world, { name: "Banner Lab", headcount: 2, goalId: goal.id, model: "claude-opus-5-5", cheapModel: "claude-haiku-5-5" }, seed.admin.id);
  const pix = createResident(world, { buildingId: lab.id, name: "Pix" });
  updateBuilding(world, lab.id, { managerAgentId: pix.id });
  const manager = world.agents.require(pix.id);

  // 1. the manager proposes a grant with two steps, and renders its money ask
  const { grantId } = await world.verbs.propose_grant(manager, {
    title: "A banner for guests", goalId: goal.id, objective: "A guest sees the banner", stopCondition: "Stop when the banner shows",
    keyResults: [{ text: "A guest sees the banner", howToCheck: "Open the lab as a guest" }],
    steps: [{ size: "S", title: "Build the banner", description: "Ship the banner" }, { size: "S", title: "Test the banner", description: "Open the lab as a guest" }],
  });
  const money = await world.verbs.ask(manager, {
    type: "money", targetId: grantId, title: "Fund the banner grant",
    body: "This is a new proposal. Nothing is spent yet. It has 2 steps, and none is done.\nIf you fund it: the lab builds the banner.\nIf you reject it: nothing is built.",
    branches: [{ label: "Fund", action: "fund" }, { label: "Counter", action: "counter" }, { label: "Reject", action: "reject" }],
    recommendation: "Fund it: two small steps.",
  });
  say("proposed", grantId);

  // 2. a human presses Fund: the grant is funded in their name and step 1 waits on the building queue
  actOnAsk(world, admin, money.askId, { decision: "Fund", note: "go" });
  say("funded", grantId);
  const [step1] = buildingQueue(world, lab.id);
  if (!step1) fail("funding queued no step");
  console.log(`queued     step 1 "${step1.title}"`);

  // 3. a fork runs step 1 and files its report. The runtime would book the session's tokens; here one session spends the ceiling
  const { fork } = forkManager(world, lab.id, step1.id);
  world.assignments.patch(step1.id, { status: "active" });
  world.sessions.upsert({
    id: newId("se"), agentId: fork.id, assignmentId: step1.id, meetingId: null, purpose: "work", backend: "host", status: "done", model: "m",
    sdkSessionId: null, output: world.grants.require(grantId).grantTokens, costUsd: 0, turns: 0, reportId: null, error: null, startedAt: nowIso(), endedAt: nowIso(), funding: null, lane: "grant", grantId,
  });
  const report = await world.verbs.submit_report(fork, { title: "Banner built", body: "## What I did\nBuilt the banner.\n## Findings\nIt shows to guests.\n## What I need from you\nNothing needed.", verdict: "continue", left: "Step 2: test the banner." });
  retireFork(world, fork.id);
  console.log(`reported   ${report.id}; the grant's thread has ${jobThread(world, grantId).entries.length} entries`);

  // 4. at its ceiling the grant holds at its gate, and the manager asks a human to adjust or cut it
  world.grantDesk.checkpoints(lab.id);
  say("gate", grantId);
  const gate = await world.verbs.ask(manager, {
    type: "money", targetId: grantId, title: "The banner grant is held at its ceiling: adjust or cut it",
    body: "You funded this at its ask. It has spent its whole ceiling. One step is done and one is left.\nIf you adjust it: the lab tests the banner.\nIf you cut it: the banner ships untested.",
    branches: [{ label: "Adjust", action: "adjust" }, { label: "Cut", action: "cut" }],
    recommendation: "Cut it: the banner is built.",
  });

  // 5. the human presses Cut: the grant closes as cut in their name
  actOnAsk(world, admin, gate.askId, { decision: "Cut", note: "built is enough" });
  say("cut", grantId);
  const cut = world.grants.require(grantId);
  if (cut.status !== "closed" || cut.outcome !== "cut") fail(`expected a cut grant, got ${cut.status}/${cut.outcome}`);
  if (openAsks(world).length) fail("the decision queue is not empty");
  console.log(`done       the grant was cut by ${cut.history.at(-1).byId}: "${cut.history.at(-1).note}"`);
} finally {
  world.close();
  rmSync(dir, { recursive: true, force: true });
}
