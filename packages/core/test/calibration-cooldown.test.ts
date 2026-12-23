/**
 * Grant gr_ftuhi8k21i step 3: after a step-size table change the Planner proposes no new step-size change until the
 * change has had a full calibration window (COOLDOWN_DAYS) and a step funded at the new table has completed. The
 * 2026-11-30 S raise (50,000 → 90,000, ask ak_oky1l5iitf) was judged a week later on steps it never priced and
 * proposed back down (ask ak_lc0ee2npj8).
 */
import { describe, expect, it } from "vitest";
import { createBuilding, createResident, newId, nowIso, updateBuilding } from "../src/index.ts";
import { calibrate, calibrationCooldown, calibrationIdleReason, calibrationProposal, COOLDOWN_DAYS, ensureCalibrationSchedule, PLANNER_LINES } from "../src/planner.ts";
import { legibleMeasures } from "../src/measures.ts";
import { grantPricingOf } from "@muster-town/schema";
import { creditBank, seededWorld } from "./helpers.ts";

const KR = { text: "A guest sees the banner", howToCheck: "Open the lab as a guest" };
const CARD = { title: "Price an M step at 300,000 tokens", body: "Rule: Price an M step at 300,000 tokens.", recommendation: "Adopt: M steps cost twice the table." };
const DAY = 86_400_000;

function town() {
  const s = seededWorld();
  const { world, seed, admin } = s;
  const b = createBuilding(world, { name: "Cool", headcount: 3, model: "claude-opus-5-5", cheapModel: "claude-haiku-5-5" }, seed.admin.id);
  const pix = createResident(world, { buildingId: b.id, name: "Pix" });
  updateBuilding(world, b.id, { managerAgentId: pix.id });
  creditBank(world);
  const planner = world.reorgs.ensurePlanner();
  /** fund one grant now and complete `n` of its M steps, each spending `tokens` */
  const completedSteps = (n: number, tokens: number) => {
    const g = world.grantDesk.decide(admin, world.grantDesk.propose(null, world.grantDesk.create(null, b.id, { keyResults: [KR], objective: "Many steps", steps: [{ size: "M", title: "Step", description: "d" }], stopCondition: "s" }).id).id, { action: "fund" });
    const funded = world.grants.require(g.id).steps[0]!;
    world.grants.patch(g.id, { steps: Array.from({ length: n }, (_, i) => ({ ...funded, title: `Step ${i + 1}` })) });
    const first = world.assignments.first("grantId = ? AND grantStep = 0", [g.id])!;
    for (let i = 0; i < n; i++) {
      const a = i === 0 ? first : world.assignments.upsert({ ...first, id: newId("as"), grantStep: i, chainId: null });
      world.assignments.patch(a.id, { status: "done" });
      world.sessions.upsert({
        id: newId("se"), agentId: pix.id, assignmentId: a.id, meetingId: null, purpose: "work", backend: "host", status: "done", model: "m",
        sdkSessionId: null, output: tokens, costUsd: 0, turns: 0, reportId: null, error: null, startedAt: nowIso(), endedAt: nowIso(), funding: null, lane: "grant", grantId: g.id,
      } as never);
    }
    return g.id;
  };
  /** M steps funded long before the change, crossing the M line */
  const oldSteps = () => world.grants.patch(completedSteps(PLANNER_LINES.sizeMinSample, 300_000), { fundedAt: "2026-01-01T00:00:00.000Z" });
  return { ...s, planner, completedSteps, oldSteps };
}

describe("cooldown before the next step-size proposal (gr_ftuhi8k21i step 3)", () => {
  it("no table change on record: no cooldown, and a crossed line still proposes and files", () => {
    const { world, planner, oldSteps } = town();
    oldSteps();
    expect(calibrationCooldown(world)).toBeNull();
    const r = calibrate(world, planner, {});
    expect("brief" in r && r.brief).toMatch(/Cooldown: none/);
    expect("brief" in r && r.brief).toContain("Proposed change: Raise M from 150,000 to 300,000 tokens.");
    expect("askId" in calibrate(world, planner, CARD)).toBe(true);
  });

  it("after a table change: the brief names the date, calibrationProposal returns nothing, calibrate refuses and the run is skipped", () => {
    const { world, planner, oldSteps } = town();
    oldSteps();
    const table = grantPricingOf(world.town.get()).stepSizes;
    world.setGrantPricing({ stepSizes: { ...table, S: 90_000 } });
    const at = new Date();
    const c = calibrationCooldown(world, at)!;
    expect(c).toMatchObject({ change: "S 50,000 → 90,000", stepsDone: 0 });
    const until = new Date(new Date(c.changedAt).getTime() + COOLDOWN_DAYS * DAY).toISOString();
    expect(c.until).toBe(until);
    // the M line is crossed, yet nothing is proposed while the cooldown holds
    expect(calibrationProposal(legibleMeasures(world, at), grantPricingOf(world.town.get()).stepSizes, null)).not.toBeNull();
    expect(calibrationProposal(legibleMeasures(world, at), grantPricingOf(world.town.get()).stepSizes, null, c)).toBeNull();
    const r = calibrate(world, planner, {}, at);
    expect("brief" in r && r.brief).toContain(`Cooldown: The step-size table changed on ${c.changedAt.slice(0, 10)} (S 50,000 → 90,000). No step-size proposal before ${until.slice(0, 10)}, 30 days after it, and not until a step funded at the current table completes: none has yet.`);
    expect("brief" in r && r.brief).toContain("Proposed change: none while the cooldown holds");
    expect(() => calibrate(world, planner, CARD, at)).toThrow(/No step-size proposal before/);
    expect(world.asks.count("targetKind = 'rule'")).toBe(0);
    expect(calibrationIdleReason(world, ensureCalibrationSchedule(world)!, at)).toMatch(/^cooldown: The step-size table changed/);
  });

  it("the cooldown lifts only when both hold: 30 days passed and a step funded at the current table completed", () => {
    const { world, oldSteps, completedSteps } = town();
    oldSteps();
    world.setGrantPricing({ stepSizes: { ...grantPricingOf(world.town.get()).stepSizes, S: 90_000 } });
    const later = new Date(Date.now() + (COOLDOWN_DAYS + 1) * DAY);
    // 31 days on, the old steps were never priced at the new table: it still holds
    expect(calibrationCooldown(world, later)).toMatchObject({ stepsDone: 0 });
    expect(calibrate(world, world.reorgs.planner()!, {}, later)).toMatchObject({ brief: expect.stringContaining("Its 30 days have passed, but no step funded at the current table has completed") });
    completedSteps(1, 100_000);
    // a step funded at the new table is done: within the 30 days it still holds, after them it lifts
    expect(calibrationCooldown(world, new Date(Date.now() + 10 * DAY))).toMatchObject({ stepsDone: 1 });
    expect(calibrationCooldown(world, later)).toBeNull();
  });

  it("a pricing save that moves no step size starts no cooldown", () => {
    const { world } = town();
    world.setGrantPricing({ oversell: 0.5 });
    expect(calibrationCooldown(world)).toBeNull();
  });
});
