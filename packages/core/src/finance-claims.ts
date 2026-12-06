import { grantName, ROOT_GOAL_ID, type FreeTokens } from "@muster-town/schema";
import { claims, freeTokensAll, type Claim } from "./free-tokens.ts";
import type { World } from "./world.ts";

/**
 * What the town has promised and to whom (gr_m0gfmbtvte; docs/bank.md "Spoken for"): every claim the free-tokens walk
 * (free-tokens.ts) counts against the root goal, one row each, with its building, goal, ceiling, spent and left. Funded
 * grants that claim nothing (spent to or past their ceiling) are listed too, with left 0, so a reader sees every live
 * grant. Read-only and zero-token. `claimsCheck` re-adds each kind's rows and holds the sum against the free term the
 * same walk gives /api/finance `free` (funded → fundedRemainingTokens, ask → openAsksTokens, reserved → reservedTokens,
 * retainer → retainerTokens and retainerJobs).
 */

export type ClaimKind = Claim["kind"];
export const CLAIM_KINDS: readonly ClaimKind[] = ["funded", "retainer", "reserved", "ask"];
export const CLAIMS_IDENTITY = "for each kind, Σ rows' left = its /api/finance free term (funded = fundedRemainingTokens, ask = openAsksTokens, reserved = reservedTokens, retainer = retainerTokens)";
const FREE_TERM: Record<ClaimKind, keyof FreeTokens> = { funded: "fundedRemainingTokens", ask: "openAsksTokens", reserved: "reservedTokens", retainer: "retainerTokens" };
const DAY = 86_400_000;

export interface ClaimRow {
  kind: ClaimKind;
  /** a grant (gr_), an exploration reservation (rv_) or a retainer's schedule (sc_) */
  id: string;
  title: string;
  buildingId: string | null;
  building: string | null;
  /** the goal its claim is paid under */
  goalId: string;
  goal: string | null;
  /** grants: funded, checkpoint (held at its ceiling), proposed or countered; a reservation: open; a retainer: funded */
  status: string;
  /** when the claim began: funded (a grant), proposed (an ask), opened (a reservation), approved (a retainer) */
  at: string;
  ageDays: number;
  /** what it was given or asks for: a grant's ceiling, an ask's tokens, a reservation's chunk, a retainer's approved total; null when unknown */
  ceiling: number | null;
  /** adjusted tokens it has used so far (a grant's sessions, a reservation's sessions); null for an ask and a retainer */
  spent: number | null;
  /** what the walk counts against the Bank now: its claim (a funded grant's ceiling left, moved by the town's oversell when set) */
  left: number;
  /** grants with a plan: steps done and planned */
  stepsDone: number | null;
  stepsPlanned: number | null;
  /** a funded grant that has spent more than its ceiling */
  pastCeiling: boolean;
  /** what the overdraft walk does not cover of it (0 = fully backed; asks are never counted short) */
  shortTokens: number;
}

export interface FinanceClaims {
  /** in the walk's order: retainers, funded grants by funding time, reservations, then asks */
  rows: ClaimRow[];
  totals: Record<ClaimKind, { count: number; tokens: number }> & { all: { count: number; tokens: number } };
  /** the root goal's free tokens from the same walk (the /api/finance `free` object) */
  free: FreeTokens | null;
  claimsCheck: { ok: boolean; kinds: Record<ClaimKind, { rowsSum: number; free: number; diff: number }>; retainerJobs: { rows: number; free: number }; identity: string };
  at: string;
}

/** Pure: totals and the check of claim rows against the walk's free terms. */
export function claimsTotals(rows: Pick<ClaimRow, "kind" | "left">[], free: FreeTokens | null): Pick<FinanceClaims, "totals" | "claimsCheck"> {
  const zero = () => ({ count: 0, tokens: 0 });
  const totals = { funded: zero(), retainer: zero(), reserved: zero(), ask: zero(), all: zero() };
  for (const r of rows) {
    totals[r.kind].count++; totals[r.kind].tokens += r.left;
    totals.all.count++; totals.all.tokens += r.left;
  }
  const kinds = {} as FinanceClaims["claimsCheck"]["kinds"];
  let ok = !!free;
  for (const k of CLAIM_KINDS) {
    const f = free ? Number(free[FREE_TERM[k]] ?? 0) : 0;
    kinds[k] = { rowsSum: totals[k].tokens, free: f, diff: totals[k].tokens - f };
    if (kinds[k].diff !== 0) ok = false;
  }
  // a retainer row claims > 0 by construction, so its count is the walk's retainerJobs
  const retainerJobs = { rows: rows.filter((r) => r.kind === "retainer" && r.left > 0).length, free: free?.retainerJobs ?? 0 };
  if (retainerJobs.rows !== retainerJobs.free) ok = false;
  return { totals, claimsCheck: { ok, kinds, retainerJobs, identity: CLAIMS_IDENTITY } };
}

/** GET /api/finance/claims: the root goal's claims as rows, and their check against the walk (one `now` for both). */
export function townClaims(world: World, now = new Date()): FinanceClaims {
  const free = freeTokensAll(world, now).get(ROOT_GOAL_ID) ?? null;
  const short = new Map((free?.overdrafted ?? []).map((o) => [o.id, o.shortTokens]));
  const buildingName = (id: string | null | undefined) => (id ? world.buildings.get(id)?.name ?? null : null);
  const goalText = (id: string) => world.goals.get(id)?.text ?? null;
  const age = (at: string) => Math.max(0, Math.floor((now.getTime() - Date.parse(at)) / DAY));
  const list = claims(world, undefined, now);
  // a funded grant at or past its ceiling claims nothing, so the walk leaves it out: list it with left 0
  const claimed = new Set(list.filter((c) => c.kind === "funded").map((c) => c.id));
  const spentOut: Claim[] = world.grants.where("status IN ('funded', 'checkpoint')").filter((g) => !claimed.has(g.id))
    .map((g) => ({ kind: "funded" as const, id: g.id, title: grantName(g), goalId: world.streams.nodeOf({ buildingId: g.buildingId, grantId: g.id }, g.buildingId), tokens: 0, at: g.fundedAt ?? g.createdAt }));
  const all = [...list, ...spentOut].sort((a, b) => kindOrder(a.kind) - kindOrder(b.kind) || a.at.localeCompare(b.at) || a.id.localeCompare(b.id));
  const rows: ClaimRow[] = all.map((c) => {
    const base = { kind: c.kind, id: c.id, title: c.title, goalId: c.goalId, goal: goalText(c.goalId), at: c.at, ageDays: age(c.at), left: c.tokens, shortTokens: short.get(c.id) ?? 0 };
    if (c.kind === "funded" || c.kind === "ask") {
      const g = world.grants.get(c.id)!;
      const spent = Math.round(world.grantDesk.spent(g.id));
      const ceiling = c.kind === "funded" ? g.grantTokens ?? null : g.askTokens;
      const planned = g.steps.length || null;
      return {
        ...base, buildingId: g.buildingId, building: buildingName(g.buildingId), status: g.status, ceiling,
        spent: c.kind === "funded" ? spent : null,
        stepsDone: planned ? planned - world.grantDesk.stepsNotDone(g).length : null, stepsPlanned: planned,
        pastCeiling: c.kind === "funded" && ceiling != null && spent > ceiling,
      };
    }
    if (c.kind === "reserved") {
      const r = world.bankReservations.get(c.id);
      return { ...base, buildingId: r?.buildingId ?? null, building: buildingName(r?.buildingId), status: "open", ceiling: r?.tokens ?? null, spent: r ? Math.max(0, r.tokens - c.tokens) : null, stepsDone: null, stepsPlanned: null, pastCeiling: false };
    }
    const s = world.schedules.get(c.id);
    return { ...base, buildingId: s?.buildingId ?? null, building: buildingName(s?.buildingId), status: "funded", ceiling: s?.retainerTokens ?? null, spent: null, stepsDone: null, stepsPlanned: null, pastCeiling: false };
  });
  return { rows, ...claimsTotals(rows, free), free, at: now.toISOString() };
}

const kindOrder = (k: ClaimKind) => CLAIM_KINDS.indexOf(k);
