/**
 * A goal-proposal decision lands in the proposer's live meeting at once (Mitchell, 1:1 mt_8vinx8akae, 2026-12-07): the
 * Planner proposing from inside its 1:1 hears Accept / Edit and accept / Cut there as a town line meant for it (`toAgent`),
 * not only in its inbox after the meeting. The inbox message stays.
 */
import { describe, expect, it } from "vitest";
import { seededWorld } from "./helpers.ts";

function setup() {
  const s = seededWorld();
  const goal = s.world.goalTree.create(s.admin, { parentId: "gl_trust", text: "A funder sees what every token bought" });
  const planner = s.world.reorgs.ensurePlanner();
  return { ...s, goal, planner };
}

const inboxAbout = async (s: ReturnType<typeof setup>, id: string) =>
  (await s.world.verbs.inbox(s.planner, {})).messages.filter((x) => x.body.includes(id));

describe("a goal-proposal decision in the proposer's live meeting", () => {
  it("a Planner-facilitated 1:1 in discussing gets one toAgent system line; the inbox message is still sent", async () => {
    const s = setup();
    const { world, admin, goal, planner } = s;
    const m = world.reorgs.openPlanner(admin, goal.id);
    const { proposal: p } = await world.verbs.propose_goal(planner, { action: "add-goal", parentId: goal.id, text: "Grant pages show every session", why: "funders asked" });
    const before = world.meetings.require(m.id).transcript.length;
    const v = world.goalTree.decideProposal(admin, p.id, { action: "accept", text: "Grant pages list every session", note: "my words" });
    const lines = world.meetings.require(m.id).transcript.slice(before);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ speakerId: "system", speakerKind: "system", toAgent: true });
    expect(lines[0].text).toContain(world.nameOf(world.holderOf(admin).id));
    expect(lines[0].text).toContain(p.id);
    expect(lines[0].text).toContain('"Grant pages list every session"');
    expect(lines[0].text).toContain("Edit and accept, note: my words");
    expect(lines[0].text).toContain(`Result: ${v.resultId}.`);
    expect(await inboxAbout(s, p.id)).toHaveLength(1);
  });

  it("a cut says Cut and that nothing changed", async () => {
    const s = setup();
    const { world, admin, goal, planner } = s;
    const m = world.reorgs.openPlanner(admin, goal.id);
    const { proposal: p } = await world.verbs.propose_goal(planner, { action: "add-goal", parentId: goal.id, text: "Something else", why: "maybe" });
    world.goalTree.decideProposal(admin, p.id, { action: "cut" });
    expect(world.meetings.require(m.id).transcript.at(-1)!.text).toMatch(/: Cut\. Nothing changed in the goal tree\.$/);
  });

  it("a proposer in no live meeting gets only the inbox message; an ended meeting gets nothing", async () => {
    const s = setup();
    const { world, admin, goal, planner } = s;
    const m = world.reorgs.openPlanner(admin, goal.id);
    const { proposal: p } = await world.verbs.propose_goal(planner, { action: "add-goal", parentId: goal.id, text: "Ended first", why: "test" });
    world.ops.endMeeting(admin, m.id);
    const ended = world.meetings.require(m.id);
    expect(ended.phase).not.toBe("discussing");
    world.goalTree.decideProposal(admin, p.id, { action: "accept" });
    expect(world.meetings.require(m.id).transcript).toHaveLength(ended.transcript.length);
    expect(world.meetings.where("phase = 'discussing'", []).some((x) => x.transcript.some((u) => u.text.includes(p.id) && u.speakerKind === "system"))).toBe(false);
    expect(await inboxAbout(s, p.id)).toHaveLength(1);
  });
});
