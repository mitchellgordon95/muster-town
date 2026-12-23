import { describe, expect, it } from "vitest";
import { TREE_FUNDING_TTL_MS, type PublicGoalNode } from "../src/index.ts";
import { seededWorld } from "./helpers.ts";

const LAB = "carbon-cycle";

/** A lab goal with `n` archived key results (met, met unverified, missed in turn) on a draft grant of the lab. */
function setup(n = 3) {
  const s = seededWorld();
  const { world, admin } = s;
  const tree = world.goalTree;
  const goal = tree.create(admin, { parentId: "gl_trust", text: "A funder sees what every token bought" });
  tree.attach(admin, LAB, goal.id);
  const archive = (count: number, from = 0): void => {
    if (count > 5) { archive(5, from); archive(count - 5, from + 5); return; }
    const g = world.grantDesk.create(null, LAB, {
      goalId: goal.id, keyResults: Array.from({ length: count }, (_, i) => ({ text: `kr ${from + i} ${"x".repeat(200)}`, howToCheck: "h".repeat(200), due: "2026-12-31" })),
      objective: "o", approach: "a", steps: [{ size: "M", title: "Step 1", description: "Do the work" }], stopCondition: "s", askTokens: 1000,
    });
    const statuses = ["met", "met-unverified", "missed"] as const;
    g.keyResults.forEach((k, i) => world.keyResults.upsert({ ...world.keyResults.require(k.id), status: statuses[(from + i) % 3]!, statusNote: "n".repeat(800), archivedAt: new Date().toISOString() }));
  };
  archive(n);
  return { ...s, tree, goal, archive };
}

const find = (n: PublicGoalNode, id: string): PublicGoalNode | null => n.id === id ? n : n.children.map((c) => find(c, id)).find(Boolean) ?? null;

describe("GET /api/goals's tree (gr_nomgfeu5md): counts, not key result rows", () => {
  it("sends each goal's archived key results as counts and no rows; tree() still has the rows", () => {
    const { tree, goal } = setup(4);
    const node = find(tree.publicTree(), goal.id)!;
    expect(node.keyResults).toEqual([]);
    expect(node.archivedKrs).toEqual({ total: 4, met: 2, unverified: 1, missed: 1 });
    expect(find(tree.publicTree(), "gl_fund")!.archivedKrs).toEqual({ total: 0, met: 0, unverified: 0, missed: 0 });
    const full = tree.tree();
    const walk = (n: typeof full): number => n.keyResults.length + n.children.reduce((s, c) => s + walk(c), 0);
    expect(walk(full)).toBe(4);
  });

  it("its body stays flat as key results close", () => {
    const { tree, archive } = setup(3);
    const before = JSON.stringify({ root: tree.publicTree() }).length;
    archive(30, 3);
    const after = JSON.stringify({ root: tree.publicTree() }).length;
    // only the counts' digits and the new grant's in-flight count change
    expect(after - before).toBeLessThan(20);
  });

  it("its funding blocks match tree()'s", () => {
    const { tree, goal } = setup();
    const pub = find(tree.publicTree(), goal.id)!, full = tree.tree();
    const fullNode = (function f(n: typeof full): typeof full | null { return n.id === goal.id ? n : n.children.map(f).find(Boolean) ?? null; })(full)!;
    expect(pub.funding).toEqual(fullNode.funding);
    expect(tree.publicTree().funding).toEqual(full.funding);
  });
});

describe("the tree's funding cache", () => {
  it("reuses the funding blocks while nothing they read changed, within the TTL and the same day", () => {
    const { tree } = setup();
    const t0 = new Date("2026-12-23T12:00:00Z");
    tree.publicTree({}, t0);
    const n = tree.fundingComputed;
    tree.publicTree({}, new Date(t0.getTime() + 1_000));
    tree.publicTree({ retired: true }, new Date(t0.getTime() + 2_000));
    expect(tree.fundingComputed).toBe(n);
    tree.publicTree({}, new Date(t0.getTime() + TREE_FUNDING_TTL_MS + 1));
    expect(tree.fundingComputed).toBe(n + 1);
  });

  it("recomputes on a new UTC day", () => {
    const { tree } = setup();
    const t0 = new Date("2026-12-23T23:59:59Z");
    tree.publicTree({}, t0);
    const n = tree.fundingComputed;
    tree.publicTree({}, new Date("2026-12-24T00:00:01Z"));
    expect(tree.fundingComputed).toBe(n + 1);
  });

  it("recomputes when a goal, a building or a grant changes", () => {
    const { tree, world, admin, goal, archive } = setup();
    const t = new Date();
    const at = (ms: number) => new Date(t.getTime() + ms);
    tree.publicTree({}, t);
    let n = tree.fundingComputed;
    // a new goal shows at once, with its own funding block
    const added = tree.create(admin, { parentId: "gl_join", text: "A stranger finishes useful work" });
    expect(find(tree.publicTree({}, at(1)), added.id)!.funding).toBeTruthy();
    expect(tree.fundingComputed).toBe(++n);
    tree.update(admin, goal.id, { text: "A funder sees what every token bought, per goal" });
    tree.publicTree({}, at(2));
    expect(tree.fundingComputed).toBe(++n);
    world.buildings.upsert({ ...world.buildings.require(LAB), headcount: world.buildings.require(LAB).headcount + 1 });
    tree.publicTree({}, at(3));
    expect(tree.fundingComputed).toBe(++n);
    archive(1, 50);
    tree.publicTree({}, at(4));
    expect(tree.fundingComputed).toBe(++n);
  });
});
