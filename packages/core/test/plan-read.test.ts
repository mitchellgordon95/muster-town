import { describe, expect, it } from "vitest";
import { seededWorld } from "./helpers.ts";

// The Planner's `plan` read (1:1 mt_8vinx8akae): the live tree, every proposal with its state and decision, the open reorgs.
function setup() {
  const s = seededWorld();
  const { world, admin } = s;
  const goal = world.goalTree.create(admin, { parentId: "gl_trust", text: "A funder sees what every token bought" });
  const m = world.reorgs.openPlanner(admin, goal.id);
  return { ...s, goal, m, planner: world.reorgs.planner()! };
}

describe("plan: the Planner's live read of the goal tree", () => {
  it("is refused for anyone but the Planner", async () => {
    const { world, by } = setup();
    await expect(world.verbs.plan(by("Mei"), {})).rejects.toThrow(/Only the Town Hall's Planner/);
  });

  it("lists accepted (with decider and note), edited-and-accepted, cut and open proposals; goalId drops the rest of the tree", async () => {
    const { world, admin, goal, planner } = setup();
    const propose = async (parentId: string, text: string) => (await world.verbs.propose_goal(planner, { action: "add-goal", parentId, text, why: "w" })).proposal.id;
    const plain = await propose(goal.id, "Grant pages list their sessions");
    const edited = await propose(goal.id, "Ledger rows link to reports");
    const cut = await propose(goal.id, "A weekly funder email");
    const open = await propose(goal.id, "Still waiting");
    const elsewhere = await propose("gl_join", "Out of scope");
    world.goalTree.decideProposal(admin, plain, { action: "accept", note: "yes, this one" });
    world.goalTree.decideProposal(admin, edited, { action: "accept", text: "Every ledger row links to its report", note: "my words" });
    world.goalTree.decideProposal(admin, cut, { action: "cut", note: "not now" });
    const who = world.nameOf(world.goalProposals.require(plain).decidedBy!);

    const { inputs } = (await world.verbs.plan(planner, {})) as { inputs: string };
    const line = (id: string) => inputs.split("\n").find((l) => l.startsWith(`- ${id} `)) ?? "";
    expect(line(plain)).toContain(`[accepted] add-goal under ${goal.id}`);
    expect(line(plain)).toContain(`accepted by ${who} at `);
    expect(line(plain)).toContain(`note: "yes, this one"`);
    expect(line(edited)).toContain("[edited and accepted]");
    expect(line(edited)).toContain(`accepted words: "Every ledger row links to its report"`);
    expect(line(cut)).toContain(`[cut]`);
    expect(line(cut)).toContain(`note: "not now"`);
    expect(line(open)).toContain("[open]");
    expect(line(elsewhere)).toContain("[open]");
    expect(inputs).toMatch(/Open goal proposals as of \d{4}-\d\d-\d\dT/);
    expect(inputs).toContain("(3: 2 accepted, 1 cut, 0 superseded, 0 withdrawn, 0 folded; showing 3)");
    // newest decision first
    expect(inputs.indexOf(`- ${cut} `)).toBeLessThan(inputs.indexOf(`- ${plain} `));

    const scoped = ((await world.verbs.plan(planner, { goalId: goal.id, limit: 1 })) as { inputs: string }).inputs;
    expect(scoped).toContain(`- ${goal.id} `);
    expect(scoped).not.toContain("- gl_join ");
    expect(scoped).not.toContain(elsewhere);
    expect(scoped).toContain(open);
    expect(scoped).toContain("showing 1)");
    await expect(world.verbs.plan(planner, { goalId: "gl_nope" })).rejects.toThrow(/not a goal/);
  });

  it("the 1:1 brief is stamped \"as of\" and names `plan`", async () => {
    const { world, m } = setup();
    const brief = world.reorgs.plannerBrief(world.meetings.require(m.id))!;
    expect(brief).toMatch(/Open goal proposals as of \d{4}-\d\d-\d\dT[\d:.]+Z \(call `plan` for the live list\)/);
    expect(brief).toContain("call `plan` (no arguments");
  });
});
