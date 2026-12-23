import { afterEach, describe, expect, it, vi } from "vitest";
import { FINANCE_CACHE_TTL_MS } from "../src/index.ts";
import { seededWorld } from "./helpers.ts";

const OPUS = "claude-opus-5-5";
const counts = (output: number) => ({ input: 0, output, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0 });

// gr_e5131n0dob step 1: the finance reads computed once per ledger stamp and 30 s (finance-cache.ts)
describe("finance reads cache", () => {
  afterEach(() => vi.useRealTimers());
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
  const desks = { backend: "fly", size: "performance-1x" } as never;

  it("gives the same figures as the uncached reads", () => {
    const { world } = world0();
    const now = new Date(), r = world.bank.reads, b = world.bank;
    const strip = (x: unknown) => JSON.parse(JSON.stringify(x));
    expect(strip(r.finance(now))).toEqual(strip(b.finance(now)));
    expect(strip(r.cash(desks, false, {}, now))).toEqual(strip(b.cash(desks, false, {}, now)));
    for (const w of ["today", "7d"] as const) expect(strip(r.spend(now, w))).toEqual(strip(b.spend(now, w)));
    expect(strip(r.sources(now))).toEqual(strip(b.sources(now)));
    expect(strip(r.fly(desks, false, { windowDays: 7 }, now))).toEqual(strip(b.fly(desks, false, { windowDays: 7 }, now)));
    expect(strip(r.bought(30, now))).toEqual(strip(b.bought(30, now)));
    expect(r.finance(now).ledgerCheck).toEqual(b.finance(now).ledgerCheck);
  });

  it("a second read within the TTL scans no table; both spend windows and the drill-down share one spend tree", () => {
    // t0 + TTL must stay on t0's UTC day (a new day is a new cache key): pin the clock to midday, not the real "now",
    // which fails in the last TTL of every UTC day (found by a shifted-clock run).
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-02T12:00:00.000Z"));
    const { world } = world0();
    const r = world.bank.reads, t0 = new Date();
    r.finance(t0); r.spend(t0, "today"); r.sources(t0); r.fly(desks, false, {}, t0); r.bought(undefined, t0); r.cash(desks, false, {}, t0);
    const computed = r.cache.computed;
    const repos = (world.bank as unknown as { repos: any }).repos;
    const scans = [vi.spyOn(world.sessions, "all"), vi.spyOn(world.sessions, "where"), vi.spyOn(world.assignments, "all"), vi.spyOn(repos.bankDebits, "all"), vi.spyOn(repos.bankCredits, "all"), vi.spyOn(repos.usage, "all")];
    const t1 = new Date(t0.getTime() + FINANCE_CACHE_TTL_MS - 1_000);
    const again = r.finance(t1);
    r.spend(t1, "today"); r.sources(t1); r.fly(desks, false, {}, t1); r.bought(undefined, t1); r.cash(desks, false, {}, t1); r.spendTree(t1);
    expect(r.cache.computed).toBe(computed);
    for (const s of scans) expect(s).not.toHaveBeenCalled();
    expect(again).toBe(r.finance(t0));
    // the other window computes its lane table, not the tree again
    r.spend(t1, "7d");
    expect(r.cache.computed).toBe(computed + 1);
    // past the TTL it computes again
    r.finance(new Date(t0.getTime() + FINANCE_CACHE_TTL_MS + 1));
    expect(r.cache.computed).toBe(computed + 2);
  });

  it("a session ending, a session starting or a new Bank credit invalidates; a running booking waits for the TTL", () => {
    const { world, seed, mei } = world0();
    const r = world.bank.reads, now = new Date();
    const used0 = r.finance(now).used;
    // a running session's booking: debit + usage, no session change, so the cached figure stands until the TTL
    world.budget.charge(mei.id, 5_000, 0.1);
    expect(r.finance(now).used).toBe(used0);
    // a session starts: recomputed
    const se = world.ops.startSession(mei.id, { purpose: "manage", model: OPUS });
    const c1 = r.cache.computed;
    r.finance(now);
    expect(r.cache.computed).toBe(c1 + 1);
    // it ends: recomputed, with its tokens
    world.ops.endSession(se.id, { status: "done", counts: counts(7_000) });
    world.budget.charge(mei.id, 7_000, 0.2);
    const after = r.finance(now);
    expect(r.cache.computed).toBe(c1 + 2);
    expect(after.used).toBe(world.bank.finance(now).used);
    expect(after.used).toBeGreaterThan(used0);
    // a new credit: recomputed, the received figure follows
    const got0 = r.sources(now);
    world.bank.addInput(seed.admin.id, { label: "Key 2", source: "api-key", model: "m", tokens: 1_000, apiKey: "sk-2" });
    expect(r.sources(now)).not.toBe(got0);
    const fresh = world.bank.finance(now);
    expect(r.finance(now).credited).toBe(fresh.credited);
    expect(fresh.credited).toBeGreaterThan(0);
  });

  it("a new UTC day recomputes even within the TTL", () => {
    const { world } = world0();
    const r = world.bank.reads;
    r.sources(new Date("2026-12-06T23:59:50Z"));
    const c = r.cache.computed;
    r.sources(new Date("2026-12-07T00:00:05Z"));
    expect(r.cache.computed).toBe(c + 1);
  });
});
