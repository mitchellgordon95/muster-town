import { describe, expect, it } from "vitest";
import { FINANCE_CACHE_TTL_MS } from "../src/index.ts";
import { seededWorld } from "./helpers.ts";

const OPUS = "claude-opus-5-5";
const counts = (output: number) => ({ input: 0, output, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0 });
const strip = (x: unknown) => JSON.parse(JSON.stringify(x));

// gr_e5131n0dob step 2: the finance reads' row caches (ledger-rows.ts) stay in step with the tables
describe("ledger row caches", () => {
  function world0() {
    const s = seededWorld();
    const { world, seed, by } = s;
    world.bank.addInput(seed.admin.id, { label: "Key", source: "api-key", model: "m", tokens: 500_000, apiKey: "sk-1" });
    const mei = by("Mei");
    const se = world.ops.startSession(mei.id, { purpose: "manage", model: OPUS });
    world.ops.endSession(se.id, { status: "done", counts: counts(20_000) });
    world.budget.charge(mei.id, 20_000, 0.5);
    return { ...s, mei };
  }
  const repos = (world: any) => (world.bank as unknown as { repos: any }).repos;
  /** every cached table's rows equal a fresh read of the table, in the same order */
  const inStep = (world: any) => {
    for (const [t, c] of world.bank.reads.rows.caches) expect(strip(c.rows())).toEqual(strip(t.all()));
  };

  it("follows inserts, updates and deletes made through the table, reading only what changed", () => {
    const { world, mei } = world0();
    const r = world.bank.reads;
    inStep(world);
    const sessions = r.rows.caches.get(repos(world).sessions)!;
    expect(sessions.reloads).toBe(1);
    // a session starts (insert), books usage, then ends (update): all seen without a full read
    const se = world.ops.startSession(mei.id, { purpose: "work", model: OPUS });
    world.budget.charge(mei.id, 1_000, 0.1);
    inStep(world);
    world.ops.endSession(se.id, { status: "done", counts: counts(5_000) });
    inStep(world);
    // a deleted row leaves
    repos(world).sessions.delete(se.id);
    inStep(world);
    expect(sessions.reloads).toBe(1);
    expect(sessions.refreshes).toBeGreaterThan(0);
  });

  it("reads the whole table again when a raw SQL insert or delete changes its count", () => {
    const { world, mei } = world0();
    const r = world.bank.reads;
    inStep(world);
    const sessions = r.rows.caches.get(repos(world).sessions)!;
    world.db.prepare("INSERT INTO sessions (id, agentId, purpose, status, model, startedAt, endedAt) VALUES ('se_raw', ?, 'work', 'done', ?, ?, ?)").run(mei.id, OPUS, new Date().toISOString(), new Date().toISOString());
    inStep(world);
    world.db.prepare("DELETE FROM sessions WHERE id = 'se_raw'").run();
    inStep(world);
    expect(sessions.reloads).toBeGreaterThanOrEqual(2);
  });

  it("a miss after a session ends gives the uncached figures, and no read changes a shared row", () => {
    const { world, mei } = world0();
    const r = world.bank.reads, b = world.bank, desks = { backend: "fly", size: "performance-1x" } as never;
    const t0 = new Date();
    r.finance(t0); r.spend(t0, "7d");
    const se = world.ops.startSession(mei.id, { purpose: "manage", model: OPUS });
    world.budget.charge(mei.id, 3_000, 0.1);
    world.ops.endSession(se.id, { status: "done", counts: counts(3_000) });
    // rows are frozen under vitest (ledger-rows.ts): a computation that changed one would throw here.
    // The result cache is time-keyed (as_riocm43841): the miss comes once its window has passed
    const now = new Date(t0.getTime() + FINANCE_CACHE_TTL_MS);
    expect(strip(r.finance(now))).toEqual(strip(b.finance(now)));
    expect(strip(r.cash(desks, false, {}, now))).toEqual(strip(b.cash(desks, false, {}, now)));
    for (const w of ["today", "7d"] as const) expect(strip(r.spend(now, w))).toEqual(strip(b.spend(now, w)));
    expect(strip(r.sources(now))).toEqual(strip(b.sources(now)));
    expect(strip(r.fly(desks, false, { windowDays: 7 }, now))).toEqual(strip(b.fly(desks, false, { windowDays: 7 }, now)));
    expect(strip(r.bought(30, now))).toEqual(strip(b.bought(30, now)));
  });
});
