/** Grants in flight per desk (gr_bre43gflz9 step 3): free-tokens.ts `bindingGrantsInFlight`, `grantsInFlightAt`, the explore block and the proposal note. */
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { createBuilding, createResident, goalFunding, queueLane, updateBuilding } from "../src/index.ts";
import { bindingGrantsInFlight, grantsInFlightAt } from "../src/free-tokens.ts";
import { exploreBlock } from "../src/explore.ts";
import { creditBank, seededWorld } from "./helpers.ts";

/** A 5-desk lab under a leaf goal, its manager Pix seated. */
function lab() {
  const s = seededWorld();
  const { world, seed, admin } = s;
  const leaf = world.goalTree.create(admin, { parentId: "gl_town", text: "Leaf" });
  const b = createBuilding(world, { name: "Forky", headcount: 5, dailyTokensPerAgent: 1000, model: "claude-opus-5-5", cheapModel: "claude-haiku-5-5", goalId: leaf.id }, seed.admin.id);
  const pix = createResident(world, { buildingId: b.id, name: "Pix", sprite: 5 });
  updateBuilding(world, b.id, { managerAgentId: pix.id });
  creditBank(world);
  world.budget.donate(seed.admin.id, { tokens: 1_000_000, buildingId: b.id });
  const manager = world.agents.require(pix.id);
  const draft = () => world.grantDesk.create(manager, b.id, { keyResults: [{ text: "A visitor sees it", howToCheck: "Open the lab" }], objective: "o", steps: [{ size: "S", title: "Step 1", description: "d" }], stopCondition: "s", askTokens: 1_000 });
  return { ...s, leaf, manager, draft, b: () => world.buildings.require(b.id) };
}

describe("grants in flight per desk (gr_bre43gflz9 step 3)", () => {
  it("defaults to no limit: the funding says so and the explore block never names it", () => {
    const { world, leaf, b, manager, draft } = lab();
    world.grantDesk.propose(manager, draft().id);
    expect(goalFunding(world, leaf.id).grantsInFlight).toEqual({ perDesk: null, open: 1, limit: null });
    expect(grantsInFlightAt(world, leaf.id)).toBeNull();
    expect(exploreBlock(world, b()) ?? "").not.toMatch(/grants in flight/);
  });

  it("set, a goal at desks × the factor holds new explorers with a reason naming it; a manager may still propose, with a note", () => {
    const { world, admin, leaf, b, manager, draft } = lab();
    world.setGrantPricing({ grantsInFlightPerDesk: 0.2 }, admin.id); // 5 desks × 0.2 = 1 grant in flight under the leaf
    expect(goalFunding(world, leaf.id).grantsInFlight?.limit).toMatchObject({ goalId: leaf.id, desks: 5, limit: 1, open: 0 });
    const first = world.grantDesk.propose(manager, draft().id);
    expect(first.history.at(-1)!.note).not.toMatch(/grants-in-flight limit/);
    const reason = `grants in flight full under goal "Leaf" (${leaf.id}): 1 open, limit 1 (5 desks × the town's grants in flight per desk)`;
    expect(exploreBlock(world, b())).toBe(reason);
    expect(queueLane(world, b().id).exploreBlock).toBe(reason);
    const second = world.grantDesk.propose(manager, draft().id);
    expect(second.status).toBe("proposed");
    expect(second.history.at(-1)!.note).toMatch(new RegExp(`goal ${leaf.id} is at its grants-in-flight limit: 1 open of 1`));
    // a rejected grant is no longer in flight; back to no limit clears it
    world.grantDesk.decide(admin, first.id, { action: "reject", note: "no" });
    world.grantDesk.decide(admin, second.id, { action: "reject", note: "no" });
    expect(exploreBlock(world, b()) ?? "").not.toMatch(/grants in flight/);
    world.grantDesk.propose(manager, draft().id);
    world.setGrantPricing({ grantsInFlightPerDesk: null }, admin.id);
    expect(exploreBlock(world, b()) ?? "").not.toMatch(/grants in flight/);
    expect(goalFunding(world, leaf.id).grantsInFlight?.perDesk).toBeNull();
  });
});

describe("bindingGrantsInFlight (pure)", () => {
  const goal = fc.record({ goalId: fc.string({ minLength: 1, maxLength: 4 }), text: fc.string(), desks: fc.nat(50), open: fc.nat(60) });
  it("null with no factor or no path; else the least room on the path, limit = floor(desks × factor)", () => {
    fc.assert(fc.property(fc.array(goal, { maxLength: 6 }), fc.option(fc.double({ min: 0.1, max: 5, noNaN: true }), { nil: null }), (path, perDesk) => {
      const r = bindingGrantsInFlight(path, perDesk);
      if (perDesk === null || !path.length) return r === null;
      const room = (g: { desks: number; open: number }) => Math.floor(g.desks * perDesk) - g.open;
      const min = Math.min(...path.map(room));
      return r !== null && r.limit - r.open === min && r.limit === Math.floor(r.desks * perDesk) && path.some((g) => g.goalId === r.goalId && room(g) === min);
    }));
  });
  it("the nearest goal wins a tie", () => {
    expect(bindingGrantsInFlight([{ goalId: "a", text: "", desks: 2, open: 2 }, { goalId: "b", text: "", desks: 1, open: 1 }], 1)?.goalId).toBe("a");
  });
});
