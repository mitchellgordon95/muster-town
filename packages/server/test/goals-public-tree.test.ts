import { afterEach, describe, expect, it } from "vitest";
import { json, seededApp } from "./helpers.ts";

// GET /api/goals sends each goal's archived key results as counts, GET /api/goals/:id and /api/key-results/:id the rows (gr_nomgfeu5md)
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()!(); });

type Node = { id: string; keyResults: unknown[]; archivedKrs: { total: number; met: number; unverified: number; missed: number }; children: Node[] };
const find = (n: Node, id: string): Node | undefined => n.id === id ? n : n.children.map((c) => find(c, id)).find(Boolean);

describe("the public goal tree over HTTP", () => {
  it("counts a goal's archived key results; the goal's own read and the key result's read carry the rows", async () => {
    const s = await seededApp();
    cleanups.push(s.close);
    const { app, auth, world } = s;
    const goal = (await json(app, "POST", "/api/goals", { headers: auth, body: { parentId: "gl_trust", text: "Grant pages show sessions" } })).body.goal;
    const g = world.grantDesk.create(null, "carbon-cycle", {
      goalId: goal.id, keyResults: [{ text: "Met one", howToCheck: "h", due: "2026-12-31" }, { text: "Missed one", howToCheck: "h", due: "2026-12-31" }],
      objective: "o", approach: "a", steps: [{ size: "M", title: "Step 1", description: "Do the work" }], stopCondition: "s", askTokens: 1000,
    });
    const [met, missed] = g.keyResults.map((k) => world.keyResults.require(k.id));
    world.keyResults.upsert({ ...met!, status: "met", statusNote: "seen live", archivedAt: new Date().toISOString() });
    world.keyResults.upsert({ ...missed!, status: "missed", archivedAt: new Date().toISOString() });

    const node = find((await json(app, "GET", "/api/goals")).body.root, goal.id)!;
    expect(node.keyResults).toEqual([]);
    expect(node.archivedKrs).toEqual({ total: 2, met: 1, unverified: 0, missed: 1 });
    const own = (await json(app, "GET", `/api/goals/${goal.id}`)).body.keyResults as { id: string; status: string; statusNote: string }[];
    expect(own.map((k) => [k.id, k.status])).toEqual([[met!.id, "met"], [missed!.id, "missed"]]);
    const one = await json(app, "GET", `/api/key-results/${met!.id}`);
    expect(one.status).toBe(200);
    expect(one.body.keyResult).toMatchObject({ id: met!.id, text: "Met one", goalId: goal.id, status: "met", statusNote: "seen live" });
    expect((await json(app, "GET", "/api/key-results/kr_nosuchone0")).status).toBe(404);
  });
});
