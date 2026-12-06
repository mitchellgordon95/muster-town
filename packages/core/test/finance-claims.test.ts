import { describe, expect, it } from "vitest";
import { buildingRoleId, claimsTotals, freeTokens, newId, nowIso, townClaims } from "../src/index.ts";
import { askAt, seededWorld } from "./helpers.ts";

const LAB = "carbon-cycle";

/** One 10,000 general credit; the lab's manager proposes grants and books sessions on them. */
function setup() {
  const s = seededWorld();
  const { world, admin } = s;
  world.bank.addInput(admin.ownerUserId!, { label: "General", source: "api-key", model: "m", tokens: 10_000, apiKey: "sk-general" } as never);
  const manager = world.agents.first("homeBuildingId = ? AND kind != 'human'", [LAB])!;
  world.permissions.grant(manager, buildingRoleId(LAB, "manager"));
  const propose = (askTokens: number) => askAt(world, world.grantDesk.propose(manager, world.grantDesk.create(manager, LAB, { keyResults: [{ text: "k", howToCheck: "h" }], objective: "o", steps: [{ size: "M", title: "Step 1", description: "Do the work" }, { size: "S", title: "Step 2", description: "More" }], stopCondition: "s", askTokens }).id), askTokens);
  const spend = (grantId: string, tokens: number) => world.sessions.upsert({
    id: newId("se"), agentId: manager.id, assignmentId: null, meetingId: null, purpose: "work", backend: "host", status: "done", model: "m",
    sdkSessionId: null, output: tokens, costUsd: 0, startedAt: nowIso(), endedAt: nowIso(), lane: "grant", grantId,
  } as never);
  return { ...s, propose, spend };
}

describe("GET /api/finance/claims (gr_m0gfmbtvte)", () => {
  it("lists every claim with its building, ceiling, spent and left, and each kind sums to the free term", () => {
    const { world, admin, propose, spend } = setup();
    const funded = world.grantDesk.decide(admin, propose(4_000).id, { action: "fund" });
    spend(funded.id, 1_000);
    const past = world.grantDesk.decide(admin, propose(500).id, { action: "fund" });
    spend(past.id, 800);
    const asked = propose(2_000);
    const rv = newId("rv");
    world.bankReservations.upsert({ id: rv, goalId: "gl_town", buildingId: LAB, assignmentId: null, tokens: 500, openedAt: nowIso(), closedAt: null, spentTokens: null });

    const c = townClaims(world);
    const free = freeTokens(world, "gl_town");
    expect(c.claimsCheck.ok).toBe(true);
    expect(c.totals.funded.tokens).toBe(free.fundedRemainingTokens);
    expect(c.totals.ask.tokens).toBe(2_000);
    expect(c.totals.reserved.tokens).toBe(500);
    expect(c.rows.map((r) => r.kind)).toEqual(["funded", "funded", "reserved", "ask"]);
    const f = c.rows.find((r) => r.id === funded.id)!;
    expect(f).toMatchObject({ buildingId: LAB, building: expect.any(String), ceiling: 4_000, left: 3_000, stepsDone: 0, stepsPlanned: 2, pastCeiling: false, shortTokens: 0, ageDays: 0 });
    expect(f.spent).toBeGreaterThan(0);
    // a grant spent past its ceiling claims nothing but is still listed, marked
    expect(c.rows.find((r) => r.id === past.id)).toMatchObject({ left: 0, ceiling: 500, pastCeiling: true });
    expect(c.rows.find((r) => r.id === asked.id)).toMatchObject({ kind: "ask", status: "proposed", ceiling: 2_000, spent: null, left: 2_000 });
    expect(c.rows.find((r) => r.id === rv)).toMatchObject({ kind: "reserved", status: "open", ceiling: 500, left: 500, building: expect.any(String) });
  });

  it("the check fails when a kind's rows do not sum to the free term", () => {
    const free = { goalId: "gl_town", generalTokens: 0, reserveTokens: 0, earmarkTokens: 0, fundedRemainingTokens: 100, openAsksTokens: 0, reservedTokens: 0, retainerTokens: 0, retainerJobs: 0, freeTokens: 0 };
    expect(claimsTotals([{ kind: "funded", left: 100 }], free).claimsCheck.ok).toBe(true);
    const bad = claimsTotals([{ kind: "funded", left: 90 }], free).claimsCheck;
    expect(bad.ok).toBe(false);
    expect(bad.kinds.funded).toEqual({ rowsSum: 90, free: 100, diff: -10 });
    expect(claimsTotals([], null).claimsCheck.ok).toBe(false);
  });
});
