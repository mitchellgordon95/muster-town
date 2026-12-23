/**
 * Grant gr_ftuhi8k21i step 1: each plan step carries the price it was funded at, and calibration measures spend against
 * it, never today's table. A table change after funding leaves a step's ratio alone, so the 2026-11-30 S raise
 * (50,000 → 90,000, ask ak_oky1l5iitf) no longer reads its own steps at 0.67× a week later and proposes 60,000 back
 * (ask ak_lc0ee2npj8).
 */
import { grantPricingOf, type StepSizeTable } from "@muster-town/schema";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { createBuilding, createResident, newId, nowIso, updateBuilding } from "../src/index.ts";
import { stepCalibration } from "../src/grant-estimate.ts";
import { legibleMeasures } from "../src/measures.ts";
import { calibrationProposal } from "../src/planner.ts";
import { backfillStepPrices, priceSteps, stepPrice, tableAt, type TableChange } from "../src/step-prices.ts";
import { creditBank, seededWorld } from "./helpers.ts";

const KR = { text: "A guest sees the banner", howToCheck: "Open the lab as a guest" };
const T50: StepSizeTable = { S: 50_000, M: 150_000, L: 400_000 };

function town() {
  const s = seededWorld();
  const { world, seed, admin } = s;
  const b = createBuilding(world, { name: "Priced", headcount: 3, model: "claude-opus-5-5", cheapModel: "claude-haiku-5-5" }, seed.admin.id);
  const pix = createResident(world, { buildingId: b.id, name: "Pix" });
  updateBuilding(world, b.id, { managerAgentId: pix.id });
  creditBank(world);
  /** fund one grant at today's table, then complete `n` S steps of it, each spending `tokens` */
  const completedS = (n: number, tokens: number) => {
    const g = world.grantDesk.decide(admin, world.grantDesk.propose(null, world.grantDesk.create(null, b.id, { keyResults: [KR], objective: "Many steps", steps: [{ size: "S", title: "Step", description: "d" }], stopCondition: "s" }).id).id, { action: "fund" });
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
    return world.grants.require(g.id);
  };
  return { ...s, b, completedS };
}

describe("funded step prices (gr_ftuhi8k21i step 1)", () => {
  it("funding stamps each step with its size's table value; a proposal carries none", () => {
    const { world, b, admin } = town();
    const p = world.grantDesk.propose(null, world.grantDesk.create(null, b.id, { keyResults: [KR], objective: "o", steps: [{ size: "S", title: "a", description: "d" }, { size: "L", title: "b", description: "d" }], stopCondition: "s" }).id);
    expect(world.grants.require(p.id).steps.map((s) => s.price)).toEqual([undefined, undefined]);
    world.grantDesk.decide(admin, p.id, { action: "fund" });
    expect(world.grants.require(p.id).steps.map((s) => s.price)).toEqual([50_000, 400_000]);
  });

  it("a table change after funding leaves the step's ratio unchanged", () => {
    const { world, completedS } = town();
    completedS(4, 60_000);
    const before = stepCalibration(world).sizes.S;
    expect(before).toMatchObject({ ratio: 1.2, sample: 4, price: 50_000 });
    world.setGrantPricing({ stepSizes: { ...T50, S: 90_000 } });
    expect(stepCalibration(world).sizes.S).toEqual(before);
  });

  it("the 2026-11-30 S raise replayed does not produce a lower proposal", () => {
    const { world, completedS } = town();
    // 30 S steps funded at 50,000 spend 60,000 each (1.2×, inside the band); a human then adopts S 90,000
    const g = completedS(30, 60_000);
    world.setGrantPricing({ stepSizes: { ...T50, S: 90_000 } });
    const table = grantPricingOf(world.town.get()).stepSizes;
    const m = legibleMeasures(world);
    expect(m.spentOverSize.S).toMatchObject({ ratio: 1.2, price: 50_000 });
    const p = calibrationProposal(m, table);
    expect(p?.change).not.toBe("lower");
    // under the old rule (today's table, no funded price) the same steps read 0.67× and proposed S back down to 60,000
    world.grants.patch(g.id, { steps: g.steps.map(({ price: _, ...s }) => s) });
    const old = legibleMeasures(world);
    expect(old.spentOverSize.S.ratio).toBe(0.67);
    expect(calibrationProposal({ ...old, spentOverSize: { ...old.spentOverSize, S: { ...old.spentOverSize.S, price: null } } }, table)).toMatchObject({ change: "lower", size: "S", from: 90_000, to: 60_000 });
  });

  it("a value out of band is priced from the funded price: S funded at 50,000 spending 2× proposes 100,000 even after S was set to 90,000", () => {
    const base = legibleMeasures(town().world);
    const m = { ...base, spentOverSize: { ...base.spentOverSize, S: { ratio: 2, sample: 30, mean: 2, p75: 2, price: 50_000 } } };
    expect(calibrationProposal(m, { ...T50, S: 90_000 })).toMatchObject({ change: "raise", size: "S", from: 90_000, to: 100_000 });
  });

  it("the boot backfill prices funded grants from the table in force at their fund time; proposals stay unpriced", () => {
    const { world, completedS, b } = town();
    const g = completedS(2, 60_000);
    const proposal = world.grantDesk.propose(null, world.grantDesk.create(null, b.id, { keyResults: [KR], objective: "o", steps: [{ size: "S", title: "a", description: "d" }], stopCondition: "s" }).id);
    world.grants.patch(g.id, { steps: g.steps.map(({ price: _, ...s }) => s), fundedAt: "2026-01-01T00:00:00.000Z" });
    // the table moved to S 90,000 after the grant was funded: the backfill still prices it at 50,000
    world.setGrantPricing({ stepSizes: { ...T50, S: 90_000 } });
    expect(backfillStepPrices(world)).toBe(1);
    expect(world.grants.require(g.id).steps.map((s) => s.price)).toEqual([50_000, 50_000]);
    expect(world.grants.require(proposal.id).steps[0]!.price).toBeUndefined();
    expect(backfillStepPrices(world)).toBe(0);
  });
});

describe("the pure core: tableAt, stepPrice, priceSteps", () => {
  const table = fc.record({ S: fc.integer({ min: 1, max: 1e6 }), M: fc.integer({ min: 1, max: 1e6 }), L: fc.integer({ min: 1, max: 1e6 }) });
  const iso = fc.integer({ min: Date.UTC(2026, 0, 1), max: Date.UTC(2027, 0, 1) }).map((n) => new Date(n).toISOString());
  const change = fc.record({ at: iso, to: table, from: table });
  /** change events on record: each at its own instant (two at one ms have no order, so a tie would make the order matter) */
  const changes = fc.uniqueArray(change, { minLength: 1, maxLength: 8, selector: (c) => c.at });

  it("with no change on record, the table is today's; at or after the last change, that change's table", () => {
    fc.assert(fc.property(iso, table, (at, today) => { expect(tableAt([], at, today)).toEqual(today); }));
    fc.assert(fc.property(changes, table, (cs, today) => {
      const last = [...cs].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0)).at(-1)!;
      expect(tableAt(cs, "2027-06-01T00:00:00.000Z", today)).toEqual(last.to);
    }));
  });

  it("before the first change, the table that change replaced; the order the changes are given in does not matter", () => {
    fc.assert(fc.property(changes, table, iso, (cs, today, at) => {
      expect(tableAt(cs, "2025-01-01T00:00:00.000Z", today)).toEqual([...cs].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0))[0]!.from);
      expect(tableAt([...cs].reverse(), at, today)).toEqual(tableAt(cs, at, today));
    }));
  });

  it("a stored price wins over any table; priceSteps never overwrites one", () => {
    fc.assert(fc.property(table, table, (a, b) => {
      const steps = priceSteps([{ title: "t", description: "d", size: "M" }, { title: "u", description: "d" }], a);
      expect(steps[0]!.price).toBe(a.M);
      expect(steps[1]!.price).toBeUndefined();
      expect(priceSteps(steps, b)[0]!.price).toBe(a.M);
      expect(stepPrice(steps[0]!, b)).toBe(a.M);
      expect(stepPrice({ size: "L" }, b)).toBe(b.L);
      expect(stepPrice({}, b)).toBeNull();
    }));
  });

  it("change events are read in order of time", () => {
    const cs: TableChange[] = [{ at: "2026-11-30T00:00:00.000Z", to: { ...T50, S: 90_000 }, from: T50 }, { at: "2026-12-07T00:00:00.000Z", to: { ...T50, S: 60_000 }, from: { ...T50, S: 90_000 } }];
    expect(tableAt(cs, "2026-12-01T00:00:00.000Z", T50).S).toBe(90_000);
    expect(tableAt(cs, "2026-12-08T00:00:00.000Z", T50).S).toBe(60_000);
    expect(tableAt(cs, "2026-11-01T00:00:00.000Z", { ...T50, S: 1 }).S).toBe(50_000);
  });
});
