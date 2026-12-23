// Bank finance reads, cold and cached, on a synthetic ledger (gr_e5131n0dob). Desk only; never touches muster.town.
// Run from the repo root: node_modules/.bin/tsx scripts/stress/finance-bench.mts [sessions=5000] 2>/dev/null | grep '^{'
// Prints one JSON line: per read, the cold ms (median of 3 uncached calls), the miss ms (median of 3 calls through
// world.bank.reads after its result cache is cleared, its row caches warm: what a load costs after a session ends) and
// the cached ms (median of 20 calls through world.bank.reads), and the churn ms: one load right after a session
// starts and ends, median of 10 (as_riocm43841: a ledger change no longer recomputes inside the 30 s window).
// Same-figures check (step 2): DB=/tmp/bench.db keeps the synthetic ledger in a file (seeded once), NOW=<iso> fixes the
// clock and OUT=<file> writes every read's JSON there; run it on two commits against one file and diff the two OUTs.
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { World, townManagerShares } from "@muster-town/core";

const ROOT = process.env.REPO ?? join(dirname(fileURLToPath(import.meta.url)), "../..");
const N = Number(process.argv[2] ?? 5000);
const world = World.open(process.env.DB ?? ":memory:");
const now = process.env.NOW ? Date.parse(process.env.NOW) : Date.now(), iso = (ms: number) => new Date(now - ms).toISOString();
const seeded = (world.db.prepare("SELECT COUNT(*) AS n FROM sessions WHERE id LIKE 'se_b_%'").get() as { n: number }).n > 0;
if (!seeded) {
const seed = world.seedDefaults({ importDir: join(ROOT, "buildings/carbon-cycle"), townJsonPath: join(ROOT, "town.json") });
world.bank.addInput(seed.admin.id, { label: "bench", source: "subscription", model: "claude-sonnet-5-5", tokens: 1, recurrence: "daily", weeklyCapTokens: 1, nextCreditAt: "2099-01-01T00:00:00.000Z", token: "sk-ant-oat01-bench" });
const inp = world.bank.subscriptionInput()!;
// live 2026-12-03: 4,804 sessions over ~45 days; about 3 debits and 3 usage rows per session; 2,500 assignments; ~60 credits
for (let i = 0; i < 8; i++) world.ops.createBuilding(null, { name: `Bench ${i}`, headcount: 4 });
const ag = world.agents.all().filter((a: any) => a.kind === "resident").map((a: any) => a.id);
const bl = world.buildings.all().map((b: any) => b.id);
const SPAN = 45 * 86_400_000;
world.db.transaction(() => {
  const cr = world.db.prepare("INSERT INTO bank_credits (id, inputId, output, tokens, createdAt, expiresAt) VALUES (?, ?, ?, ?, ?, ?)");
  for (let i = 0; i < 60; i++) cr.run(`bc_b_${i}`, inp.id, 5e7, 5e7, iso(i * SPAN / 60), iso(i * SPAN / 60 - 7 * 86_400_000));
  const as = world.db.prepare("INSERT INTO assignments (id, agentId, buildingId, title, description, status, createdBy, createdByKind, createdAt, updatedAt) VALUES (?, ?, ?, ?, '', 'done', 'system', 'agent', ?, ?)");
  for (let i = 0; i < N / 2; i++) as.run(`as_b_${i}`, ag[i % ag.length], bl[i % bl.length], `bench ${i}`, iso(i * SPAN / (N / 2)), iso(i * SPAN / (N / 2)));
  const se = world.db.prepare("INSERT INTO sessions (id, agentId, assignmentId, purpose, status, model, input, output, cacheRead, startedAt, endedAt) VALUES (?, ?, ?, ?, 'done', 'claude-opus-5-5', ?, ?, ?, ?, ?)");
  const de = world.db.prepare("INSERT INTO bank_debits (id, buildingId, agentId, creditId, createdAt, input, output, cacheRead, tokens) VALUES (?, ?, ?, ?, ?, 10, ?, 70, ?)");
  const us = world.db.prepare("INSERT INTO usage (id, agentId, buildingId, output, tokens, createdAt) VALUES (?, ?, ?, ?, ?, ?)");
  for (let i = 0; i < N; i++) {
    const t = i * SPAN / N, out = 20_000 + (i % 200) * 500;
    se.run(`se_b_${i}`, ag[i % ag.length], i % 3 ? `as_b_${i % (N / 2)}` : null, i % 5 ? "work" : "manage", 2_000, out, 300_000, iso(t + 600_000), iso(t));
    for (let j = 0; j < 3; j++) {
      de.run(`bd_b_${i}_${j}`, bl[i % bl.length], ag[i % ag.length], `bc_b_${Math.floor(i * 60 / N)}`, iso(t + j * 60_000), Math.round(out / 3), Math.round(out / 3));
      us.run(`us_b_${i}_${j}`, ag[i % ag.length], bl[i % bl.length], Math.round(out / 3), Math.round(out / 3), iso(t + j * 60_000));
    }
  }
  // a few sessions still running (no endedAt), one with a per-model breakdown
  const run = world.db.prepare("INSERT INTO sessions (id, agentId, assignmentId, purpose, status, model, input, output, cacheRead, byModel, startedAt) VALUES (?, ?, ?, 'work', 'running', ?, 1000, ?, 50000, ?, ?)");
  for (let i = 0; i < 3; i++) run.run(`se_b_run_${i}`, ag[i], `as_b_${i}`, i ? "claude-opus-5-5" : "claude-fable-5-1", 5_000 * (i + 1), i ? null : JSON.stringify({ "claude-fable-5-1": { input: 1000, output: 4000, cacheRead: 50000, cacheWrite5m: 0, cacheWrite1h: 0 }, "claude-haiku-5-5": { input: 0, output: 1000, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0 } }), iso(i * 300_000));
})();
}
const D = () => new Date(process.env.NOW ? now : Date.now());
const desks = world.desksConfig(), fo = { capUsdPerDay: desks.billCapUsd, hosted: false };
const med = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const time = (f: () => unknown, n: number) => { const xs: number[] = []; for (let i = 0; i < n; i++) { const t0 = performance.now(); f(); xs.push(performance.now() - t0); } return Math.round(med(xs) * 10) / 10; };
const b = world.bank, r = (b as any).reads;
const reads: Record<string, [() => unknown, (() => unknown) | null]> = {
  finance: [() => b.finance(D()), r && (() => r.finance(D()))],
  cash: [() => b.cash(desks, false, fo, D()), r && (() => r.cash(desks, false, fo, D()))],
  free: [() => b.freeTokens?.(), null],
  spendToday: [() => b.spend(D(), "today"), r && (() => r.spend(D(), "today"))],
  spend7d: [() => b.spend(D(), "7d"), r && (() => r.spend(D(), "7d"))],
  managerShares: [() => townManagerShares(world, iso(7 * 86_400_000), D()), null],
  sources: [() => b.sources(D()), r && (() => r.sources(D()))],
  fly: [() => b.fly(desks, false, fo, D()), r && (() => r.fly(desks, false, fo, D()))],
  bought: [() => b.bought(undefined, D()), r && (() => r.bought(undefined, D()))],
};
const out: any = { sessions: N, cold: {}, miss: {}, cached: {} };
const dump: Record<string, unknown> = {};
for (const [k, [cold, cached]] of Object.entries(reads)) {
  out.cold[k] = time(cold, 3);
  if (cached) {
    dump[k] = cached();
    if (process.env.OUT && k !== "free" && k !== "managerShares") dump[k + ".uncached"] = cold();
    out.miss[k] = time(() => { r.cache.clear(); cached(); }, 3);
    cached(); out.cached[k] = time(cached, 20);
  }
}
if (process.env.OUT) (await import("node:fs")).writeFileSync(process.env.OUT, JSON.stringify(dump, null, 1));
// churn: a session starts and ends before every load (what 13 running sessions do live): the request-path ms of
// finance and spend7d, median of 10 such loads, with a warm cache
if (r) {
  out.churn = {};
  for (const k of ["finance", "spend7d"]) {
    reads[k][1]!();
    const xs: number[] = [];
    for (let i = 0; i < 10; i++) {
      const se = world.ops.startSession(world.agents.all()[0].id, { purpose: "manage", model: "claude-opus-5-5" });
      world.ops.endSession(se.id, { status: "done" });
      const t0 = performance.now(); reads[k][1]!(); xs.push(performance.now() - t0);
    }
    out.churn[k] = Math.round(med(xs) * 10) / 10;
  }
  out.computed = r.cache.computed;
}
console.log(JSON.stringify(out));
process.exit(0);
