/**
 * The Planner's `plan` write side (1:1 mt_8vinx8akae, Mitchell 2026-12-07: "model it with how the Secretary currently
 * sees and manages the decision queue"): withdraw and rewrite its own open goal proposals, fold duplicates. Never
 * accept, edit-and-accept or cut: those stay the human's buttons.
 */
import { describe, expect, it } from "vitest";
import { buildingRoleId, jobThread } from "../src/index.ts";
import { openNeedsOn, unrenderedNeeds } from "../src/needs.ts";
import { TOWN_HALL_ID } from "../src/world/layout.ts";
import { seededWorld } from "./helpers.ts";

const LAB = "carbon-cycle";
const CARD = {
  type: "policy" as const, title: "Add the goal on funder reads",
  body: "Change: a new goal under the funder goal.\nYou have not decided on it before.\nReversing it means one more cut.",
  branches: [{ label: "Accept" }, { label: "Cut" }], recommendation: "Accept: it names what funders read.",
};

function setup() {
  const s = seededWorld();
  const { world, admin, by } = s;
  const goal = world.goalTree.create(admin, { parentId: "gl_trust", text: "A funder sees what every token bought" });
  world.reorgs.openPlanner(admin, goal.id);
  const mei = by("Mei");
  world.ops.updateBuilding(admin, LAB, { managerAgentId: mei.id });
  world.permissions.grant({ kind: "agent", id: mei.id }, buildingRoleId(LAB, "manager"));
  const sec = world.secretary.ensure()!;
  const planner = world.reorgs.planner()!;
  const propose = async (text: string, parentId = goal.id) => (await world.verbs.propose_goal(planner, { action: "add-goal", parentId, text, why: "w" })).proposal.id;
  // the Town Hall's needs are the Secretary's to render
  const render = async (id: string) => (await world.verbs.ask(sec, { ...CARD, targetId: id })).askId;
  return { ...s, goal, planner, mei, sec, propose, render };
}

const hall = (world: ReturnType<typeof seededWorld>["world"]) => jobThread(world, TOWN_HALL_ID)!.entries;

describe("plan: the Planner manages its own goal proposals", () => {
  it("withdraw: status withdrawn with the note, the ask retired, the need answered; the read shows it", async () => {
    const { world, planner, propose, render } = setup();
    const id = await propose("Grant pages list their sessions");
    const askId = await render(id);
    const r = await world.verbs.plan(planner, { withdraw: [{ proposalId: id, note: "Mitchell said not now" }] });
    expect(r).toMatchObject({ done: [`withdrew ${id}`], refused: [] });
    const p = world.goalProposals.require(id);
    expect(p).toMatchObject({ status: "withdrawn", note: "Mitchell said not now", decidedBy: planner.id });
    expect(world.asks.require(askId)).toMatchObject({ status: "retired" });
    expect(world.asks.require(askId).retiredBy).toMatch(/Withdrawn by .*Mitchell said not now/);
    expect(openNeedsOn(world, "goalProposal", id)).toEqual([]);
    expect(hall(world).find((e) => e.answers === `en_${id}_need`)!.note).toMatch(/Withdrawn by/);
    const { inputs } = (await world.verbs.plan(planner, {})) as { inputs: string };
    expect(inputs).toMatch(new RegExp(`- ${id} \\[withdrawn\\].*withdrawn by .*note: "Mitchell said not now"`));
    expect(world.goalTree.listProposals({ status: "open" }).map((x) => x.id)).not.toContain(id);
    // a second withdraw is refused: nothing done throws
    await expect(world.verbs.plan(planner, { withdraw: [{ proposalId: id, note: "again" }] })).rejects.toThrow(/already withdrawn/);
  });

  it("a manager's proposal is refused, naming its building", async () => {
    const { world, admin, planner, mei, goal } = setup();
    world.goalTree.attach(admin, LAB, goal.id);
    const { proposal: p } = await world.verbs.propose_goal(mei, { action: "edit", targetId: goal.id, text: "Shorter", why: "mine" });
    await expect(world.verbs.plan(planner, { withdraw: [{ proposalId: p.id, note: "dup" }] })).rejects.toThrow(new RegExp(`for .* \\(${LAB}\\); only its manager withdraws it`));
    await expect(world.verbs.plan(planner, { rewrite: [{ proposalId: p.id, why: "better" }] })).rejects.toThrow(/only its manager rewrites it/);
    expect(world.goalProposals.require(p.id).status).toBe("open");
  });

  it("rewrite: new words, the card leaves the queue, a new need carries the new words and the old ones stay on the thread", async () => {
    const { world, planner, propose, render } = setup();
    const id = await propose("Grant pages list sessions");
    const askId = await render(id);
    await world.verbs.plan(planner, { rewrite: [{ proposalId: id, text: "Every grant page lists its sessions and their cost", why: "Mitchell wants cost beside each session" }] });
    const p = world.goalProposals.require(id);
    expect(p).toMatchObject({ status: "open", why: "Mitchell wants cost beside each session", fields: { text: "Every grant page lists its sessions and their cost" } });
    expect(world.asks.require(askId).status).toBe("retired");
    const needs = openNeedsOn(world, "goalProposal", id);
    expect(needs.map((n) => n.entry.id)).toEqual([`en_${id}_need_r1`]);
    expect(needs[0].entry.body).toContain("Every grant page lists its sessions and their cost");
    const rewritten = hall(world).find((e) => e.id === `en_${id}_r1`)!;
    expect(rewritten.note).toMatch(/rewritten by/);
    expect(rewritten.body).toContain("Was:\nWords: Grant pages list sessions\nWhy: w");
    // the first entry still holds the first words
    expect(hall(world).find((e) => e.id === `en_${id}`)!.body).toContain("Grant pages list sessions");
    // unrendered again: the Secretary renders the new card, whole, from the new need
    expect(unrenderedNeeds(world, TOWN_HALL_ID).map((n) => n.targetId)).toContain(id);
    const again = await render(id);
    expect(world.asks.require(again).sourceEntryId).toBe(`en_${id}_need_r1`);
  });

  it("fold: the duplicate leaves the queue, both threads read it, and the human's decision on the survivor lands on both", async () => {
    const { world, admin, planner, propose, render } = setup();
    const keep = await propose("Funders see each session's cost");
    const dup = await propose("Each session's cost is visible to funders");
    const keepAsk = await render(keep);
    const dupAsk = await render(dup);
    await world.verbs.plan(planner, { fold: [{ proposalId: dup, into: keep, note: "same goal in other words" }] });
    expect(world.goalProposals.require(dup)).toMatchObject({ status: "folded", foldedInto: keep, note: "same goal in other words" });
    expect(world.asks.require(dupAsk).status).toBe("retired");
    expect(world.asks.require(keepAsk).status).toBe("open");
    expect(openNeedsOn(world, "goalProposal", dup)).toEqual([]);
    expect(hall(world).some((e) => e.moved.kind === "goal-proposal-folded" && e.moved.proposalId === dup)).toBe(true);
    world.goalTree.decideProposal(admin, keep, { action: "accept", note: "yes" });
    const landed = hall(world).filter((e) => e.moved.kind === "goal-proposal-survivor" && e.moved.proposalId === dup);
    expect(landed).toHaveLength(1);
    expect(landed[0]).toMatchObject({ authorKind: "human" });
    expect(landed[0].note).toMatch(new RegExp(`decided goal proposal ${keep}, which this one was folded into: Accept\\. yes`));
    const { inputs } = (await world.verbs.plan(planner, {})) as { inputs: string };
    expect(inputs).toMatch(new RegExp(`- ${dup} \\[folded\\].*folded into ${keep}`));
    // a fold across goals is refused
    const a = await propose("One thing");
    const b = await propose("Another thing", "gl_join");
    await expect(world.verbs.plan(planner, { fold: [{ proposalId: a, into: b, note: "x" }] })).rejects.toThrow(/not about the same goal/);
  });

  it("never accepts, edits-and-accepts or cuts: such keys are refused and nothing changes", async () => {
    const { world, planner, propose } = setup();
    const id = await propose("Grant pages list sessions");
    for (const bad of [{ accept: [{ proposalId: id }] }, { cut: [{ proposalId: id, note: "x" }] }, { decide: { proposalId: id, action: "accept" } }, { withdraw: [{ proposalId: id, note: "x", action: "cut" }] }]) {
      await expect(world.verbs.plan(planner, bad as never)).rejects.toThrow(/nrecognized key/);
    }
    expect(world.goalProposals.require(id).status).toBe("open");
  });
});
