/**
 * Grant gr_ftuhi8k21i step 2 (kr_o49ps7ob06): the manager grants block and the explorer brief size a step by the shape of
 * the work and show no token value for S, M or L. The table stays in the Planner's calibration brief, the admin pricing
 * tab and the computed ask; a planner that saw the numbers sized to them, so a table change moved what it measured.
 */
import { grantPricingOf, type Assignment } from "@muster-town/schema";
import { describe, expect, it } from "vitest";
import { createBuilding, createResident, newId, nowIso, updateBuilding } from "../src/index.ts";
import { explorerBrief, managerGrantsBlock, SIZE_SHAPE_RULE } from "../src/prompts.ts";
import { seededWorld } from "./helpers.ts";

/** every way a prompt could print a table value: 73,123 · 73123 · 73k · 73.1k */
const forms = (n: number) => [n.toLocaleString("en-US"), String(n), `${Math.round(n / 1000)}k`, `${(n / 1000).toFixed(1)}k`];

describe("planner prompts show no step-size token values", () => {
  const { world, seed } = seededWorld();
  const table = { S: 73_123, M: 181_457, L: 432_919 };
  world.setGrantPricing({ stepSizes: table });
  const b = createBuilding(world, { name: "Sized", headcount: 2, model: "claude-opus-5-5", cheapModel: "claude-haiku-5-5" }, seed.admin.id);
  const pix = createResident(world, { buildingId: b.id, name: "Pix" });
  updateBuilding(world, b.id, { managerAgentId: pix.id });
  const building = world.buildings.require(b.id);
  const assignment = { id: newId("as"), buildingId: b.id, agentId: pix.id, title: "Explore", description: "d", status: "active", lane: "exploration", reservationId: null, createdAt: nowIso() } as unknown as Assignment;
  const prompts = { "manager grants block": managerGrantsBlock(world, building), "explorer brief": explorerBrief(world, building, assignment) };

  it("the table is set to odd values, so a leak would show", () => {
    expect(grantPricingOf(world.town.get()).stepSizes).toEqual(table);
  });

  for (const [name, text] of Object.entries(prompts)) {
    it(`the ${name} carries the shape rule and no S, M or L token value`, () => {
      expect(text).toContain("S, M or L");
      expect(text).toContain(SIZE_SHAPE_RULE);
      for (const n of Object.values(table)) for (const f of forms(n)) expect(text).not.toContain(f);
      expect(text).not.toMatch(/\b[SML] \d[\d,.]*k?\b/);
    });
  }

  it("the shape rule itself names no number", () => {
    expect(SIZE_SHAPE_RULE).not.toMatch(/\d/);
    expect(SIZE_SHAPE_RULE).toMatch(/S: .*M: .*L: /);
  });
});
