import { grantName, type Grant, type KeyResult, type Notice } from "@muster-town/schema";
import { spendOutcome, type KrCounts, type SpendNode, type SpendOutcome } from "./finance-spend.ts";

/**
 * What the tokens bought (gr_9rd03fus6j; docs/bank.md "What the tokens bought"): every grant closed in the last `days`
 * days, with the adjusted tokens its sessions used (its grant rows of GET /api/finance/spend, summed across buildings)
 * and what it shipped (the `shipped` notices close_grant wrote for it). A grant closed with no shipped notice falls back
 * to its met key results, labelled as such. Read-only and zero-token. `boughtCheck` holds Σ rows against the same
 * grants' rows in the spend tree, and done + cut against Σ rows.
 */

export const BOUGHT_DAYS = 30;
export const BOUGHT_IDENTITY = "Σ bought rows = Σ /api/finance/spend grant rows of the grants closed in the window; done + cut = Σ bought rows";
const DAY = 86_400_000;

/** shipped = its close named what shipped; key-results = no shipped notice, its met key results stand in; nothing = neither */
export type BoughtBy = "shipped" | "key-results" | "nothing";

export interface BoughtRow {
  id: string;
  title: string;
  buildingId: string | null;
  building: string | null;
  outcome: Grant["outcome"];
  /** done (closed done or met) or cut (cut, stopped, spent) */
  outcomeGroup: Exclude<SpendOutcome, "open">;
  closedAt: string;
  /** adjusted tokens its sessions used, all time: Σ its grant rows of /api/finance/spend */
  tokens: number;
  /** what a human granted it (null when never funded) */
  grantTokens: number | null;
  /** its shipped notices' titles, oldest first */
  shipped: { title: string; at: string }[];
  /** its met key results (met and met, unverified), only when it has no shipped notice */
  keyResultsMet: { text: string; unverified: boolean }[];
  boughtBy: BoughtBy;
  krCounts: KrCounts;
}

export interface FinanceBought {
  days: number;
  from: string;
  to: string;
  /** most recently closed first */
  rows: BoughtRow[];
  totals: {
    grants: number;
    tokens: number;
    done: { count: number; tokens: number };
    cut: { count: number; tokens: number };
    shippedItems: number;
    byBoughtBy: Record<BoughtBy, { count: number; tokens: number }>;
  };
  /** human requests marked done in the window ("Done: …" shipped notices that name no grant); their cost is on /api/finance/spend directedBySource */
  requests: { done: number };
  boughtCheck: { ok: boolean; diff: number; rowsSum: number; spendSum: number; outcomeDiff: number; identity: string };
  at: string;
}

export interface BoughtInputs {
  /** /api/finance/spend `rows` */
  spendRows: SpendNode[];
  grants: (Pick<Grant, "id" | "objective" | "status"> & Partial<Pick<Grant, "title" | "buildingId" | "outcome" | "closedAt" | "grantTokens">>)[];
  /** shipped notices (other kinds are ignored) */
  notices: Pick<Notice, "kind" | "title" | "refs" | "createdAt">[];
  keyResults: (Pick<KeyResult, "grantId" | "status"> & { text: string })[];
  buildings: { id: string; name: string }[];
  days?: number;
}

/** Every grant row of the spend tree, tokens summed by grant id (a grant can have rows in two buildings). */
export function spendTokensByGrant(rows: SpendNode[]): Map<string, number> {
  const out = new Map<string, number>();
  const walk = (n: SpendNode) => {
    if (n.kind === "grant" && n.id) out.set(n.id, (out.get(n.id) ?? 0) + n.tokens);
    for (const c of n.children ?? []) walk(c);
  };
  for (const r of rows) walk(r);
  return out;
}

export function financeBought(inp: BoughtInputs, now = new Date()): FinanceBought {
  const days = inp.days ?? BOUGHT_DAYS;
  const from = new Date(now.getTime() - days * DAY).toISOString(), to = now.toISOString();
  const spent = spendTokensByGrant(inp.spendRows);
  const names = new Map(inp.buildings.map((b) => [b.id, b.name]));
  const closed = inp.grants.filter((g) => g.status === "closed" && g.closedAt && g.closedAt > from && g.closedAt <= to);
  const ids = new Set(closed.map((g) => g.id));
  const shippedBy = new Map<string, { title: string; at: string }[]>();
  let requestsDone = 0;
  for (const n of [...inp.notices].sort((a, b) => a.createdAt.localeCompare(b.createdAt))) {
    if (n.kind !== "shipped") continue;
    const gid = n.refs.find((r) => ids.has(r));
    if (gid) (shippedBy.get(gid) ?? shippedBy.set(gid, []).get(gid)!).push({ title: n.title, at: n.createdAt });
    else if (!n.refs.some((r) => r.startsWith("gr_")) && n.createdAt > from && n.createdAt <= to) requestsDone++;
  }
  const krsBy = new Map<string, BoughtInputs["keyResults"]>();
  for (const k of inp.keyResults) if (k.grantId && ids.has(k.grantId)) (krsBy.get(k.grantId) ?? krsBy.set(k.grantId, []).get(k.grantId)!).push(k);

  const rows: BoughtRow[] = closed.map((g): BoughtRow => {
    const krs = krsBy.get(g.id) ?? [];
    const counts: KrCounts = { met: 0, missed: 0, claimed: 0, open: 0 };
    for (const k of krs) {
      if (k.status === "met" || k.status === "missed" || k.status === "claimed") counts[k.status]++;
      else if (k.status === "met-unverified") counts.unverified = (counts.unverified ?? 0) + 1;
      else counts.open++;
    }
    const shipped = shippedBy.get(g.id) ?? [];
    const keyResultsMet = shipped.length ? [] : krs.filter((k) => k.status === "met" || k.status === "met-unverified").map((k) => ({ text: k.text, unverified: k.status === "met-unverified" }));
    const group = spendOutcome({ status: g.status, outcome: g.outcome ?? null });
    return {
      id: g.id, title: grantName(g), buildingId: g.buildingId ?? null, building: g.buildingId ? names.get(g.buildingId) ?? g.buildingId : null,
      outcome: g.outcome ?? null, outcomeGroup: group === "open" ? "cut" : group, closedAt: g.closedAt!,
      tokens: spent.get(g.id) ?? 0, grantTokens: g.grantTokens ?? null,
      shipped, keyResultsMet, boughtBy: shipped.length ? "shipped" : keyResultsMet.length ? "key-results" : "nothing", krCounts: counts,
    };
  }).sort((a, b) => b.closedAt.localeCompare(a.closedAt) || a.id.localeCompare(b.id));

  const add = (o: { count: number; tokens: number }, t: number) => { o.count++; o.tokens += t; };
  const totals: FinanceBought["totals"] = {
    grants: rows.length, tokens: 0, done: { count: 0, tokens: 0 }, cut: { count: 0, tokens: 0 }, shippedItems: 0,
    byBoughtBy: { shipped: { count: 0, tokens: 0 }, "key-results": { count: 0, tokens: 0 }, nothing: { count: 0, tokens: 0 } },
  };
  for (const r of rows) {
    totals.tokens += r.tokens;
    totals.shippedItems += r.shipped.length;
    add(totals[r.outcomeGroup], r.tokens);
    add(totals.byBoughtBy[r.boughtBy], r.tokens);
  }
  // the spend side, read again from the tree: every grant row whose grant closed in the window
  let spendSum = 0;
  for (const [id, t] of spent) if (ids.has(id)) spendSum += t;
  const rowsSum = rows.reduce((s, r) => s + r.tokens, 0);
  const diff = rowsSum - spendSum, outcomeDiff = totals.done.tokens + totals.cut.tokens - rowsSum;
  return {
    days, from, to, rows, totals, requests: { done: requestsDone },
    boughtCheck: { ok: diff === 0 && outcomeDiff === 0, diff, rowsSum, spendSum, outcomeDiff, identity: BOUGHT_IDENTITY },
    at: to,
  };
}

