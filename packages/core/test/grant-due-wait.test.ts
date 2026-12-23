/** Funding moves open key results' due dates by the whole days the proposal waited (gr_3puhm1vleo step 3, kr_7p7hcl0eo9). */
import { afterEach, describe, expect, it, vi } from "vitest";
import { createBuilding, createResident, updateBuilding } from "../src/index.ts";
import { dueMovedLine, shiftDay, waitedDays } from "../src/grants.ts";
import { creditBank, seededWorld } from "./helpers.ts";

const STEPS = [{ size: "M" as const, title: "Build it", description: "Ship the PR" }];
const T0 = Date.parse("2026-12-01T10:00:00Z");

function lab(keyResults: { text: string; howToCheck: string; due?: string }[]) {
  const s = seededWorld();
  const { world, seed } = s;
  const b = createBuilding(world, { name: "Lab", headcount: 3, model: "claude-opus-5-5", cheapModel: "claude-haiku-5-5" }, seed.admin.id);
  const pix = createResident(world, { buildingId: b.id, name: "Pix" });
  updateBuilding(world, b.id, { managerAgentId: pix.id });
  creditBank(world);
  const g = world.grantDesk.propose(null, world.grantDesk.create(null, b.id, { title: "Lab board answers its purpose", keyResults, objective: "Make the lab board answer its purpose", steps: STEPS, stopCondition: "s" }).id);
  return { ...s, g };
}

afterEach(() => vi.useRealTimers());

describe("due dates move by the days a proposal waited", () => {
  it("helpers: whole days, UTC day shift, the history words", () => {
    expect(waitedDays("2026-12-01T10:00:00Z", "2026-12-04T09:59:59Z")).toBe(2);
    expect(waitedDays("2026-12-01T10:00:00Z", "2026-12-01T09:00:00Z")).toBe(0);
    expect(shiftDay("2026-12-30", 3)).toBe("2027-01-02");
    expect(shiftDay("not a date", 3)).toBeNull();
    expect(dueMovedLine(1)).toBe("due dates moved 1 day: waited 1 day for funding");
    expect(dueMovedLine(5)).toBe("due dates moved 5 days: waited 5 days for funding");
  });

  it("a proposal funded 5 days later: every open due date moves 5 days and History says so with the old dates", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(T0);
    const { world, admin, g } = lab([
      { text: "A guest sees the banner", howToCheck: "Open the lab", due: "2026-12-05" },
      { text: "The banner reads well", howToCheck: "Read it", due: "2026-12-10" },
      { text: "No date on this one", howToCheck: "Look" },
    ]);
    vi.setSystemTime(T0 + 5 * 86_400_000 + 3_600_000);
    const funded = world.grantDesk.decide(admin, g.id, { action: "fund" });
    const krs = funded.keyResults;
    expect(krs.map((k) => k.due)).toEqual(["2026-12-10", "2026-12-15", null]);
    const moved = funded.history.find((h) => h.action === "edit");
    expect(moved).toMatchObject({ byId: "system", action: "edit" });
    expect(moved!.note).toContain("due dates moved 5 days: waited 5 days for funding");
    expect(moved!.note).toContain("2026-12-05 → 2026-12-10");
    // the fund entry stays last: it is what made the grant funded
    expect(funded.history.at(-1)!.action).toBe("fund");
    expect(funded.status).toBe("funded");
  });

  it("funded the same day: nothing moves and History has no such entry", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(T0);
    const { world, admin, g } = lab([{ text: "A guest sees the banner", howToCheck: "Open the lab", due: "2026-12-05" }]);
    vi.setSystemTime(T0 + 6 * 3_600_000);
    const funded = world.grantDesk.decide(admin, g.id, { action: "fund" });
    expect(funded.history.map((h) => h.action)).toEqual(["propose", "fund"]);
    expect(funded.keyResults.map((k) => k.due)).toEqual(["2026-12-05"]);
  });
});
