import { grantName, ROOT_GOAL_ID, grantPricingOf, type ExploreRule, type FreeTokens, type GoalFunding, type GrantsInFlightLimit } from "@muster-town/schema";
import type { Repos } from "./store.ts";
import { reservationLeft } from "./explore.ts";
import { stepCalibration } from "./grant-estimate.ts";
import { expectedRemaining } from "./grant-forecast.ts";
import { retainerClaims } from "./retainers.ts";
import { tickMemo } from "./tick-memo.ts";
import type { World } from "./world.ts";

type OverdraftedClaim = NonNullable<FreeTokens["overdrafted"]>[number];

/**
 * Free tokens and the exploration cap (docs/how-work-gets-done.md §7, §8; build step 1, as_1nuoiauxlw). There are no
 * Bank pools: one general balance, plus earmarks (a credit scoped to a goal's subtree). Four kinds of claim sit on them:
 * funded grants' remaining tokens (granted − spent, moved toward their expected spend by the town's `oversell`), open proposals' asks, open exploration reservations, and funded
 * retainers (tokensPerRun × runs left of a schedule a human approved, retainers.ts). Each claim
 * is paid where its session would draw (the draw order): the nearest earmark walking up from its goal, then the general
 * balance. Free tokens under a goal = what the claims leave of the general balance less the operating reserve (town
 * `operatingReserveTokens`, 1:1 mt_lb7tm75jgb: kept for manager sessions: deciding reports, 1:1s, meetings; work sessions of every lane wait while the balance is within it, lanes.ts) + of the earmarks at or above it.
 * Read-only: nothing is stored but the reservations.
 */

/**
 * Every exploration cap on the path from a goal up to the root, nearest first (cycle-safe). The sum of exploration
 * opened today under each of these goals can't pass its cap (docs/how-work-gets-done.md §8). A goal's cap derives from
 * its desks (gr_bre43gflz9 step 1): desks × the town default `exploreTokensPerDeskPerDay`, where its desks are the desk
 * total in force there (`desksTotalAt`) when one is set, else the headcounts of the buildings at or under it
 * (`desksUnder`). The goal's own `exploreCapTokensPerDay` column stays in the DB but nothing reads it.
 */
export function exploreCapsOnPath(world: World, goalId: string): { tokensPerDay: number; goalId: string }[] {
  const perDesk = grantPricingOf(world.town.get()).exploreTokensPerDeskPerDay;
  const caps: { tokensPerDay: number; goalId: string }[] = [];
  const seen = new Set<string>();
  for (let g = world.goals.get(goalId); g && !seen.has(g.id); g = g.parentId ? world.goals.get(g.parentId) : undefined) {
    seen.add(g.id);
    caps.push({ tokensPerDay: desksAt(world, g.id) * perDesk, goalId: g.id });
  }
  return caps;
}

/** The desks a goal's exploration cap counts: the desk total in force there when one is set, else the desks under it. */
export function desksAt(world: World, goalId: string): number {
  return desksTotalAt(world.goals, goalId)?.total ?? desksUnder(world, goalId);
}

/**
 * The binding exploration cap at a goal: the SMALLEST cap on the path to the root, with the goal that sets it (the
 * nearest one on a tie); null only for a goal not in the tree. Caps combine as the minimum (1:1 mt_a6wb51enia, gr_yu6qw3j9x5).
 */
export function exploreCapAt(world: World, goalId: string): { tokensPerDay: number; goalId: string } | null {
  let min: { tokensPerDay: number; goalId: string } | null = null;
  for (const c of exploreCapsOnPath(world, goalId)) if (!min || c.tokensPerDay < min.tokensPerDay) min = c;
  return min;
}

/**
 * The desk total in force at a goal (1:1 mt_a6wb51enia, gr_yu6qw3j9x5): the SMALLEST `desksTotal` on the path to the
 * root, with the goal that sets it (the nearest one on a tie); null = none. Like the exploration cap, a captain can
 * tighten a total set above them but never loosen it.
 */
export function desksTotalAt(goals: Repos["goals"], goalId: string): { total: number; goalId: string } | null {
  let min: { total: number; goalId: string } | null = null;
  const seen = new Set<string>();
  for (let g = goals.get(goalId); g && !seen.has(g.id); g = g.parentId ? goals.get(g.parentId) : undefined) {
    seen.add(g.id);
    if (g.desksTotal != null && (!min || g.desksTotal < min.total)) min = { total: g.desksTotal, goalId: g.id };
  }
  return min;
}

/** The grant statuses that count as in flight (gr_bre43gflz9 step 3): waiting for a human, or drawing on its ceiling. */
const IN_FLIGHT_STATUSES = ["proposed", "countered", "funded", "checkpoint"] as const;

/**
 * Pure (gr_bre43gflz9 step 3): of the goals on a path, each with its desks and the grants in flight under it, the
 * binding limit: desks × `perDesk` (floored, at least 0), the goal with the least room (`limit - open`, the nearest on a
 * tie). Null when the factor is null (no limit) or the path is empty.
 */
export function bindingGrantsInFlight(path: readonly { goalId: string; text: string; desks: number; open: number }[], perDesk: number | null): GrantsInFlightLimit | null {
  if (perDesk == null) return null;
  let min: GrantsInFlightLimit | null = null;
  for (const g of path) {
    const limit = Math.max(0, Math.floor(g.desks * perDesk));
    if (!min || limit - g.open < min.limit - min.open) min = { goalId: g.goalId, text: g.text, desks: g.desks, limit, open: g.open };
  }
  return min;
}

/** The goal of each grant in flight (`grantGoalOf`: its goal, else its building's), one entry per grant. */
function inFlightGoals(world: World): string[] {
  const ph = IN_FLIGHT_STATUSES.map(() => "?").join(", ");
  return world.grants.where(`status IN (${ph})`, [...IN_FLIGHT_STATUSES]).map((g) => grantGoalOf(world, g));
}

/** Grants in flight filed at or under a goal; `goals` = `inFlightGoals` when the caller already has it. */
export function grantsInFlightUnder(world: World, goalId: string, goals = inFlightGoals(world)): number {
  const under = world.goalTree.subtreeIds(goalId);
  return goals.filter((id) => under.has(id)).length;
}

/**
 * The grants-in-flight limit binding at a goal (gr_bre43gflz9 step 3): every goal on its path to the root, with its
 * desks (`desksAt`) and its grants in flight, reduced by `bindingGrantsInFlight`; null = the town default is no limit.
 */
export function grantsInFlightAt(world: World, goalId: string): GrantsInFlightLimit | null {
  const perDesk = grantPricingOf(world.town.get()).grantsInFlightPerDesk;
  if (perDesk == null) return null;
  const path: { goalId: string; text: string; desks: number; open: number }[] = [];
  const goals = inFlightGoals(world);
  const seen = new Set<string>();
  for (let g = world.goals.get(goalId); g && !seen.has(g.id); g = g.parentId ? world.goals.get(g.parentId) : undefined) {
    seen.add(g.id);
    path.push({ goalId: g.id, text: g.text, desks: desksAt(world, g.id), open: grantsInFlightUnder(world, g.id, goals) });
  }
  return bindingGrantsInFlight(path, perDesk);
}

/** The reason a goal at its grants-in-flight limit gives (the explore block and a proposal's note show it); null = room left. */
export function grantsInFlightHeld(l: GrantsInFlightLimit | null): string | null {
  if (!l || l.open < l.limit) return null;
  const text = l.text.length > 80 ? `${l.text.slice(0, 79)}…` : l.text;
  return `grants in flight full under goal "${text}" (${l.goalId}): ${l.open} open, limit ${l.limit} (${l.desks} desk${l.desks === 1 ? "" : "s"} × the town's grants in flight per desk)`;
}

/** Desks under a goal: the sum of the headcounts of the buildings attached at or under it. */
export function desksUnder(world: World, goalId: string): number {
  const under = world.goalTree.subtreeIds(goalId);
  return world.buildings.all().filter((b) => under.has(world.goalTree.attachmentOf(b))).reduce((s, b) => s + b.headcount, 0);
}

/**
 * The explore rule in effect at a goal: off when the town switch `exploreOn` is off (gr_bre43gflz9 step 2), else on/off
 * from the nearest ancestor-or-self that sets it (null = on; old goal ask cards' `explore:` still write it), and the chunk
 * one explorer reserves, the town default `exploreChunkTokens` (gr_bre43gflz9 step 1: no longer a goal field; the goal's
 * own column stays in the DB, read by nothing, so `chunkFrom` is always null).
 */
export function exploreRuleAt(world: World, goalId: string): ExploreRule {
  const town = grantPricingOf(world.town.get());
  const rule: ExploreRule = { on: town.exploreOn, onFrom: null, chunkTokens: town.exploreChunkTokens, chunkFrom: null };
  // the town switch (gr_bre43gflz9 step 2) is the one on/off a human edits; off wins over every goal
  if (!town.exploreOn) return rule;
  const seen = new Set<string>();
  for (let g = world.goals.get(goalId); g && !seen.has(g.id); g = g.parentId ? world.goals.get(g.parentId) : undefined) {
    seen.add(g.id);
    if (g.explore !== null) { rule.on = g.explore; rule.onFrom = g.id; break; }
  }
  return rule;
}

/** One claim on the Bank: the goal its work sits on, its tokens, and what it is (for the overdraft walk's order and its list). */
export interface Claim { goalId: string; tokens: number; kind: "funded" | "ask" | "reserved" | "retainer"; id: string; title: string; at: string }

/**
 * The overdraft walk's order (Mitchell, 2026-11-01): claims are covered by the usable balance first come, first served by
 * urgency. Retainers first (their runs are due at a time), then funded grants by when they were funded, then open
 * exploration reservations, then proposals' asks last (an ask is not yet a promise, so it soaks up a shortfall first).
 */
const ORDER: Record<Claim["kind"], number> = { retainer: 0, funded: 1, reserved: 2, ask: 3 };
const byOrder = (a: Claim, b: Claim) => ORDER[a.kind] - ORDER[b.kind] || a.at.localeCompare(b.at) || a.id.localeCompare(b.id);

/** The goal a grant's work sits on (its `goalId`, else its building's attachment): where its claim is paid from. */
export function grantGoalOf(world: World, g: { buildingId: string; id: string }): string {
  return world.streams.nodeOf({ buildingId: g.buildingId, grantId: g.id }, g.buildingId);
}

/** Every claim in the town: live grants' remaining, open proposals' asks, open reservations (`except`: leave that grant's claim out). */
export function claims(world: World, except?: string, now = new Date()): Claim[] {
  const out: Claim[] = [];
  const nodeOf = (g: { buildingId: string; id: string }) => grantGoalOf(world, g);
  // overbooking (docs/legible-delegation.md §7.3): a funded grant claims ceilingRemaining × (1 − oversell) +
  // expectedRemaining × oversell; at oversell 0 (the default) that is its ceiling's remainder, untouched
  const { oversell } = grantPricingOf(world.town.get());
  const cal = oversell > 0 ? stepCalibration(world, now) : null;
  for (const g of world.grants.where("status IN ('funded', 'checkpoint')")) {
    if (g.id === except) continue;
    const ceilingLeft = Math.max(0, (g.grantTokens ?? 0) - world.grantDesk.spent(g.id));
    const left = cal ? Math.round(ceilingLeft * (1 - oversell) + expectedRemaining(world, g, cal, ceilingLeft) * oversell) : ceilingLeft;
    if (left > 0) out.push({ goalId: nodeOf(g), tokens: left, kind: "funded", id: g.id, title: grantName(g), at: g.fundedAt ?? g.createdAt });
  }
  for (const g of world.grants.where("status IN ('proposed', 'countered')")) {
    if (g.id === except) continue;
    if (g.askTokens > 0) out.push({ goalId: nodeOf(g), tokens: g.askTokens, kind: "ask", id: g.id, title: grantName(g), at: g.createdAt });
  }
  // an open reservation claims what its sessions haven't spent yet (they draw on it first; their spend is already off the balance)
  for (const r of world.bankReservations.where("closedAt IS NULL")) {
    const left = reservationLeft(world, r);
    if (left > 0) out.push({ goalId: r.goalId, tokens: left, kind: "reserved", id: r.id, title: `exploration reservation ${r.id}`, at: r.openedAt });
  }
  // a funded retainer claims tokensPerRun × runs left (1:1 mt_cyd2t5ioob decision 2; retainers.ts)
  for (const c of retainerClaims(world, now)) out.push({ ...c, kind: "retainer" });
  return out.sort(byOrder);
}

/**
 * Free tokens under every goal in one pass (GET /api/goals: the goal editor's Funding block). Keys: goal ids. `except`: a
 * grant whose own claim is left out (funding it asks what is free besides it).
 */
export function freeTokensAll(world: World, now = new Date(), except?: string): Map<string, FreeTokens> {
  // one walk per scheduler pass, not one per queued assignment (tick-memo.ts); callers only read it
  return except === undefined ? tickMemo(world, "freeTokensAll", now, () => walkFreeTokens(world, now)) : walkFreeTokens(world, now, except);
}

function walkFreeTokens(world: World, now: Date, except?: string): Map<string, FreeTokens> {
  const bank = world.bank;
  // what each goal's own live earmarks hold, consumed by the claims under it nearest-first
  const held = new Map<string, number>();
  for (const inp of bank.earmarks()) {
    if (inp.cancelledAt || !inp.goalId) continue;
    held.set(inp.goalId, (held.get(inp.goalId) ?? 0) + bank.inputBalance(inp.id, now));
  }
  const earmark = new Map(held);
  // promised and available (docs/bank.md): claims are covered by what sessions can actually draw on, not by every credit
  const promisedTokens = bank.balance(now);
  const unavailable = bank.unavailable(now);
  const generalTokens = Math.max(0, promisedTokens - unavailable.tokens);
  const reserveTokens = world.town.get().operatingReserveTokens;
  let general = generalTokens - reserveTokens;
  const totals = { funded: 0, ask: 0, reserved: 0, retainer: 0 };
  let retainerJobs = 0;
  const overdrafted: OverdraftedClaim[] = [];
  for (const c of claims(world, except, now)) {
    totals[c.kind] += c.tokens;
    if (c.kind === "retainer") retainerJobs++;
    let left = c.tokens;
    for (const g of world.goalTree.ancestors(c.goalId)) {
      const have = earmark.get(g.id) ?? 0;
      if (have <= 0) continue;
      const take = Math.min(have, left);
      earmark.set(g.id, have - take);
      left -= take;
      if (left <= 0) break;
    }
    // the walk: what the usable general balance (after the reserve) still covers of this claim, in order
    const covered = Math.min(Math.max(0, general), left);
    if (covered < left && c.kind !== "ask") overdrafted.push({ kind: c.kind, id: c.id, title: c.title, tokens: c.tokens, shortTokens: left - covered });
    general -= left;
  }
  const overdraftTokens = overdrafted.reduce((s, o) => s + o.shortTokens, 0);
  const out = new Map<string, FreeTokens>();
  for (const g of world.goals.all()) {
    let earmarkTokens = 0, earmarkLeft = 0;
    for (const a of world.goalTree.ancestors(g.id)) {
      earmarkTokens += held.get(a.id) ?? 0;
      earmarkLeft += earmark.get(a.id) ?? 0;
    }
    out.set(g.id, {
      goalId: g.id, generalTokens, reserveTokens, earmarkTokens, fundedRemainingTokens: totals.funded, openAsksTokens: totals.ask, reservedTokens: totals.reserved,
      retainerTokens: totals.retainer, retainerJobs, freeTokens: Math.max(0, general) + earmarkLeft,
      // shown only when they say something: some credit can't be drawn on, or approved claims aren't backed
      ...(unavailable.tokens > 0 ? { promisedTokens, unavailableTokens: unavailable.tokens, unavailable: unavailable.inputs } : {}),
      ...(overdraftTokens > 0 ? { overdraftTokens, overdrafted } : {}),
    });
  }
  return out;
}

/**
 * The overdraft walk's verdict on one claim (a funded grant, a retainer, a reservation): how many of its tokens the usable
 * balance doesn't cover, or 0. Its work holds only when none of it is covered (a claim straddling the line runs).
 */
export function claimShort(world: World, id: string, now = new Date()): { tokens: number; shortTokens: number } | null {
  // the scheduler asks per held row every tick: one walk serves them all for a few seconds, until anything is logged
  // (a credit, a limit, a funded or closed grant, a session's end all append an event)
  const lastEvent = (world.db.prepare("SELECT MAX(id) AS id FROM events").get() as { id: number | null }).id ?? 0;
  let c = walkCache.get(world);
  if (!c || c.lastEvent !== lastEvent || Math.abs(now.getTime() - c.at) > WALK_TTL_MS) {
    c = { at: now.getTime(), lastEvent, rows: freeTokensAll(world, now).get(ROOT_GOAL_ID)?.overdrafted ?? [] };
    walkCache.set(world, c);
  }
  const o = c.rows.find((x) => x.id === id);
  return o ? { tokens: o.tokens, shortTokens: o.shortTokens } : null;
}
const WALK_TTL_MS = 5_000;
const walkCache = new WeakMap<World, { at: number; lastEvent: number; rows: OverdraftedClaim[] }>();

/** Free tokens under one goal (`Bank.freeTokens` in the doc; a goal not in the tree counts as the root). */
export function freeTokens(world: World, goalId: string, now = new Date(), except?: string): FreeTokens {
  const all = freeTokensAll(world, now, except);
  return all.get(goalId) ?? { ...all.get(ROOT_GOAL_ID)!, goalId };
}

/** Exploration spent today (UTC) under a goal: lane-exploration sessions of the buildings attached at or under it, plus the open reservations opened today there (a closed one's spend is in its sessions). */
export function exploreSpentToday(world: World, goalId: string, now = new Date()): number {
  const day = new Date(now); day.setUTCHours(0, 0, 0, 0);
  const under = world.goalTree.subtreeIds(goalId);
  const buildings = world.buildings.all().filter((b) => under.has(world.goalTree.attachmentOf(b))).map((b) => b.id);
  let spent = 0;
  for (const b of buildings) spent += world.grantDesk.laneSpentToday(b, "exploration", now);
  for (const r of world.bankReservations.where("openedAt >= ? AND closedAt IS NULL", [day.toISOString()])) if (under.has(r.goalId)) spent += r.tokens;
  return spent;
}

/** A goal's funding as GET /api/goals shows it: the effective explore rule and exploration cap (and what it has used today) and the free tokens. */
export function goalFunding(world: World, goalId: string, free?: FreeTokens, now = new Date()): GoalFunding {
  const exploreCap = exploreCapAt(world, goalId);
  const desks = desksTotalAt(world.goals, goalId);
  return {
    exploreCap, explore: exploreRuleAt(world, goalId), exploreSpentTodayTokens: exploreCap ? exploreSpentToday(world, exploreCap.goalId, now) : 0,
    desksTotal: desks ? { ...desks, desks: desksUnder(world, desks.goalId) } : null,
    grantsInFlight: { perDesk: grantPricingOf(world.town.get()).grantsInFlightPerDesk, open: grantsInFlightUnder(world, goalId), limit: grantsInFlightAt(world, goalId) },
    free: free ?? freeTokens(world, goalId, now),
  };
}
