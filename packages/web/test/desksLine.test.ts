import { describe, expect, it } from "vitest";
import type { GoalTreeNode } from "@muster-town/schema";
import { desksBuyLine } from "../src/panels/FreeTokens";

const funding = (desksTotal: GoalTreeNode["funding"]["desksTotal"], cap: number, on = true) => ({ exploreCap: { tokensPerDay: cap, goalId: desksTotal?.goalId ?? "gl_town" }, explore: { on, onFrom: null, chunkTokens: 100_000, chunkFrom: null }, exploreSpentTodayTokens: 0, desksTotal, free: {} as never });
const b = (id: string, headcount: number) => ({ id, name: id, headcount, inUse: 0 });
const leaf = { id: "gl_a1", parentId: "gl_a", text: "A1", status: "active", ownerId: null, owner: { goalId: "gl_town", userId: null, name: "M" }, buildings: [b("l1", 3)], keyResults: [], exploreCapTokensPerDay: null, explore: null, exploreChunkTokens: null, children: [], funding: funding({ total: 8, goalId: "gl_a", desks: 5 }, 181_816) } as unknown as GoalTreeNode;
const a = { ...leaf, id: "gl_a", parentId: "gl_town", text: "Steer the town", buildings: [b("l2", 2)], children: [leaf], funding: funding({ total: 8, goalId: "gl_a", desks: 5 }, 181_816) } as GoalTreeNode;
const root = { ...leaf, id: "gl_town", parentId: null, text: "Town", buildings: [b("th", 1)], children: [a], funding: funding(null, 136_362) } as GoalTreeNode;

describe("what a goal's desks buy (gr_bre43gflz9 step 2)", () => {
  it("names the desks in force, the goal that sets them, the exploration they buy and the forks at once", () => {
    expect(desksBuyLine(a, root).long).toMatch(/^8 desks: up to 182k exploration a day, 100k per explorer, grants in flight no limit, 8 forks at once/);
    expect(desksBuyLine(leaf, root).short).toBe("8 desks (set on goal Steer the town)");
  });
  it("counts the desks of the buildings under a goal when no total is set, and says when exploration is off", () => {
    expect(desksBuyLine(root, root).desks).toBe(6);
    expect(desksBuyLine({ ...root, funding: funding(null, 136_362, false) }, root).long).toMatch(/^6 desks: exploration off for the town, grants in flight no limit, 6 forks at once$/);
  });
});

describe("grants in flight in the desks line (gr_bre43gflz9 step 3)", () => {
  const withLimit = (node: GoalTreeNode, open: number, limit: { goalId: string; text: string; desks: number; limit: number; open: number } | null) =>
    ({ ...node, funding: { ...node.funding, grantsInFlight: { perDesk: limit ? 1 : null, open, limit } } }) as GoalTreeNode;
  it("says no limit with the open count when the town default is unset", () => {
    expect(desksBuyLine(withLimit(a, 3, null), root).long).toContain("grants in flight no limit (3 open)");
  });
  it("shows open of the limit at the goal that sets it, and full when it is reached", () => {
    expect(desksBuyLine(withLimit(a, 3, { goalId: "gl_a", text: "Steer the town", desks: 8, limit: 8, open: 3 }), root).long).toContain("grants in flight 3 of 8,");
    expect(desksBuyLine(withLimit(a, 9, { goalId: "gl_a", text: "Steer the town", desks: 8, limit: 8, open: 9 }), root).long).toContain("grants in flight 9 of 8, full: no new explorer");
  });
  it("names the goal above when the limit binds there", () => {
    expect(desksBuyLine(withLimit(leaf, 1, { goalId: "gl_a", text: "Steer the town", desks: 8, limit: 8, open: 8 }), root).long)
      .toContain("grants in flight 1 of 8 under goal Steer the town (8 open there), full: no new explorer");
  });
});
