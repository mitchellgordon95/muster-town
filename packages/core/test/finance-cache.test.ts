import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FinanceCache, FINANCE_CACHE_TTL_MS } from "../src/index.ts";
import { seededWorld } from "./helpers.ts";

const OPUS = "claude-opus-5-5";
const counts = (output: number) => ({ input: 0, output, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0 });

// gr_e5131n0dob: the finance reads computed at most once per 30 s window, refreshed in the background (finance-cache.ts)
describe("finance reads cache", () => {
  // Each test reads t0 = new Date() and then t0 + up to the TTL, which must stay on t0's UTC day (a new day is a
  // new cache key). Pin the clock to midday, not the real "now", which fails in the last TTL of every UTC day
  // (found by a shifted-clock run, dc_l0iu7f2az4). Only Date is faked: the background refresh's timers stay real.
  beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date("2026-12-02T12:00:00.000Z")); });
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

  it("no ledger change recomputes inside the window; past the TTL the figures follow, exact (as_riocm43841)", () => {
    const { world, seed, mei } = world0();
    const r = world.bank.reads, t0 = new Date();
    r.cache.defer = () => {};
    const first = r.finance(t0), got0 = r.sources(t0), c0 = r.cache.computed;
    // a booking, a session starting and ending, a new credit: none recomputes within the TTL
    world.budget.charge(mei.id, 5_000, 0.1);
    const se = world.ops.startSession(mei.id, { purpose: "manage", model: OPUS });
    world.ops.endSession(se.id, { status: "done", counts: counts(7_000) });
    world.budget.charge(mei.id, 7_000, 0.2);
    world.bank.addInput(seed.admin.id, { label: "Key 2", source: "api-key", model: "m", tokens: 1_000, apiKey: "sk-2" });
    const t1 = new Date(t0.getTime() + 5_000);
    expect(r.finance(t1)).toBe(first);
    expect(r.sources(t1)).toBe(got0);
    expect(r.cache.computed).toBe(c0);
    // the lagging answer still adds up: one computation, one ledger
    expect(first.ledgerCheck.ok).toBe(true);
    // past the TTL: recomputed, the same figures as the uncached read
    const t2 = new Date(t0.getTime() + FINANCE_CACHE_TTL_MS);
    const after = r.finance(t2), fresh = world.bank.finance(t2);
    expect(after.used).toBe(fresh.used);
    expect(after.credited).toBe(fresh.credited);
    expect(after.used).toBeGreaterThan(first.used);
    expect(after.ledgerCheck.ok).toBe(true);
  });

  it("after half the TTL a read gets the cached answer at once and one background refresh runs (single flight)", () => {
    const { world, mei } = world0();
    const r = world.bank.reads, t0 = new Date(), queue: (() => void)[] = [];
    r.cache.defer = (f) => { queue.push(f); };
    const first = r.finance(t0), c0 = r.cache.computed;
    world.budget.charge(mei.id, 5_000, 0.1);
    // before half the TTL: no refresh
    r.finance(new Date(t0.getTime() + FINANCE_CACHE_TTL_MS / 2 - 1));
    expect(queue).toHaveLength(0);
    // after it: the stale answer, and one refresh queued however many reads arrive
    const half = new Date(t0.getTime() + FINANCE_CACHE_TTL_MS / 2);
    expect(r.finance(half)).toBe(first);
    expect(r.finance(new Date(half.getTime() + 1_000))).toBe(first);
    expect(queue).toHaveLength(1);
    expect(r.cache.computed).toBe(c0);
    queue.shift()!();
    expect(r.cache.computed).toBe(c0 + 1);
    expect(r.cache.refreshed).toBe(1);
    const next = r.finance(half);
    expect(next).not.toBe(first);
    expect(next.used).toBe(world.bank.finance(half).used);
    // the refreshed entry is fresh from the read's time: good for the TTL from there
    r.finance(new Date(half.getTime() + FINANCE_CACHE_TTL_MS / 2 - 1));
    expect(queue).toHaveLength(0);
  });

  it("a queued refresh is dropped when a fresher entry landed first, and a failing one keeps the old entry", () => {
    const queue: (() => void)[] = [];
    const c = new FinanceCache(1_000, undefined, (f) => { queue.push(f); });
    let n = 0;
    expect(c.get("k", new Date(0), () => ++n)).toBe(1);
    expect(c.get("k", new Date(600), () => ++n)).toBe(1);
    expect(queue).toHaveLength(1);
    // past the TTL a read computes on the spot; the queued refresh then has nothing to do
    expect(c.get("k", new Date(1_200), () => ++n)).toBe(2);
    queue.shift()!();
    expect(n).toBe(2);
    expect(c.refreshed).toBe(0);
    // a refresh that throws: logged, the old entry stands, a later read can queue again
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(c.get("k", new Date(1_800), () => { throw new Error("boom"); })).toBe(2);
    queue.shift()!();
    expect(err).toHaveBeenCalled();
    expect(c.get("k", new Date(1_900), () => ++n)).toBe(2);
    expect(queue).toHaveLength(1);
    err.mockRestore();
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
