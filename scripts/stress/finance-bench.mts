// Bank finance reads, cold and cached, on a synthetic ledger (gr_e5131n0dob). Desk only; never touches muster.town.
// Run from the repo root: node_modules/.bin/tsx scripts/stress/finance-bench.mts [sessions=5000] 2>/dev/null | grep '^{'
// Prints one JSON line: per read, the cold ms (median of 3 uncached calls) and the cached ms (median of 20 calls through
// world.bank.reads), plus how long one stamp read takes and how many computations the cached calls ran.
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { World, townManagerShares } from "@muster-town/core";

const ROOT = process.env.REPO ?? join(dirname(fileURLToPath(import.meta.url)), "../..");
const N = Number(process.argv[2] ?? 5000);
const world = World.open(process.env.DB ?? ":memory:");
const seed = world.seedDefaults({ importDir: join(ROOT, "buildings/carbon-cycle"), townJsonPath: join(ROOT, "town.json") });
world.bank.addInput(seed.admin.id, { label: "bench", source: "subscription", model: "claude-sonnet-5-5", tokens: 1, recurrence: "daily", weeklyCapTokens: 1, nextCreditAt: "2099-01-01T00:00:00.000Z", token: "sk-ant-oat01-bench" });
const inp = world.bank.subscriptionInput()!;
const now = Date.now(), iso = (ms: number) => new Date(now - ms).toISOString();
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
})();
const desks = world.desksConfig(), fo = { capUsdPerDay: desks.billCapUsd, hosted: false };
const med = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const time = (f: () => unknown, n: number) => { const xs: number[] = []; for (let i = 0; i < n; i++) { const t0 = performance.now(); f(); xs.push(performance.now() - t0); } return Math.round(med(xs) * 10) / 10; };
const b = world.bank, r = (b as any).reads;
const reads: Record<string, [() => unknown, (() => unknown) | null]> = {
  finance: [() => b.finance(new Date()), r && (() => r.finance(new Date()))],
  cash: [() => b.cash(desks, false, fo, new Date()), r && (() => r.cash(desks, false, fo, new Date()))],
  free: [() => b.freeTokens?.(), null],
  spendToday: [() => b.spend(new Date(), "today"), r && (() => r.spend(new Date(), "today"))],
  spend7d: [() => b.spend(new Date(), "7d"), r && (() => r.spend(new Date(), "7d"))],
  managerShares: [() => townManagerShares(world, iso(7 * 86_400_000), new Date()), null],
  sources: [() => b.sources(new Date()), r && (() => r.sources(new Date()))],
  fly: [() => b.fly(desks, false, fo, new Date()), r && (() => r.fly(desks, false, fo, new Date()))],
  bought: [() => b.bought(), r && (() => r.bought(undefined, new Date()))],
};
const out: any = { sessions: N, cold: {}, cached: {} };
for (const [k, [cold, cached]] of Object.entries(reads)) {
  out.cold[k] = time(cold, 3);
  if (cached) { cached(); out.cached[k] = time(cached, 20); }
}
if (r) { out.stampMs = time(() => r.cache.stamp(), 50); out.computed = r.cache.computed; }
console.log(JSON.stringify(out));
process.exit(0);
