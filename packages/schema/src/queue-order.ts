/**
 * The decision queue's order (docs/legible-delegation.md §3; Mitchell's post docs/engineering-human-oversight.txt):
 * what the human pops off the front, one item at a time. One pure function for every view: the Town Hall hydrant (web
 * panels/DecisionQueue.tsx) and `muster-town queue` (cli) both import it, so the two orders are one (gr_3dikrfbrn7 step 2).
 *
 * The live asks come first, in the Secretary's order (sortAsks: rank, then oldest, deferred last). Then every waiting
 * item no ask is about (a report, a building blocked with no key results), oldest first, so nothing waiting is lost. The
 * items an ask is about are its record, one click down from its card, not queue items of their own.
 *
 * Only asks are decided (1:1 mt_t65exni4et decision 3): a grant proposal, a held grant, a retainer, a captain or an
 * access request is a need the town raised, and until its manager (or the Secretary) renders its ask it is not a queue
 * item. It shows as one plain line under the queue (cardsBeingWritten), with nothing to press.
 */
import type { AccessRequestView, Ask, CaptainRequestView, Doc, GrantView, IntrayRoute, ScheduleView } from "./index.ts";

/** A building blocked with no key results (GET /api/buildings/town-hall/intray `blocked`). */
export interface QueueBlocked { buildingId: string; name: string; reason: string; since: string | null }

export type QueueItem =
  | { kind: "ask"; id: string; ask: Ask }
  | { kind: "report"; id: string; doc: Doc }
  | { kind: "grant"; id: string; grant: GrantView }
  | { kind: "retainer"; id: string; retainer: ScheduleView }
  | { kind: "captain"; id: string; req: CaptainRequestView }
  | { kind: "access"; id: string; req: AccessRequestView }
  | { kind: "blocked"; id: string; blocked: QueueBlocked };

/** The waiting items of a decision queue read, already filtered to the viewer's view. */
export interface QueueInput {
  asks: Ask[];
  reports: Doc[]; grants: GrantView[]; retainers: ScheduleView[]; captains: CaptainRequestView[];
  access: AccessRequestView[]; blocked: QueueBlocked[];
}

/** The Secretary's order: deferred last, then rank (1 = first; unranked after ranked), then oldest. */
export function sortAsks<T extends Pick<Ask, "status" | "createdAt" | "rank">>(asks: T[]): T[] {
  const r = (a: T) => (typeof a.rank === "number" ? a.rank : Number.POSITIVE_INFINITY);
  return [...asks].sort((a, b) => Number(a.status === "deferred") - Number(b.status === "deferred") || r(a) - r(b) || a.createdAt.localeCompare(b.createdAt));
}

/** The hydrant's ask count: every live ask, open or deferred (a deferred one still waits on a human). */
export const openAskCount = (asks: Pick<Ask, "status">[]) => asks.filter((a) => a.status === "open" || a.status === "deferred").length;

/** Every id an ask is about or came from: an item with one of these ids is that ask's record, not a queue item. */
export function askedIds(asks: Pick<Ask, "targetId" | "sourceDocId">[]): Set<string> {
  const ids = new Set<string>();
  for (const a of asks) {
    if (a.targetId) ids.add(a.targetId);
    if (a.sourceDocId) ids.add(a.sourceDocId);
  }
  return ids;
}

/** An ask's route: its own (the server routes every live ask by its goal, gr_0vuiuqcw8p), else its item's, else none. */
export function askRoute(a: Pick<Ask, "id" | "targetId" | "sourceDocId">, routes: Record<string, IntrayRoute>): IntrayRoute | undefined {
  return routes[a.id] ?? routes[a.targetId ?? ""] ?? routes[a.sourceDocId ?? ""];
}

/** Under "Mine", the asks routed to the viewer, and every ask with no route at all. */
export function mineAsks<T extends Pick<Ask, "id" | "targetId" | "sourceDocId">>(asks: T[], routes: Record<string, IntrayRoute>, mine: boolean): T[] {
  if (!mine) return asks;
  return asks.filter((a) => { const r = askRoute(a, routes); return !r || r.mine; });
}

/** When an item started waiting (its line's "how long it has waited"). */
export function waitingSince(x: QueueItem): string | null {
  switch (x.kind) {
    case "ask": return x.ask.createdAt;
    case "report": return x.doc.createdAt;
    case "grant": return x.grant.updatedAt;
    case "retainer": return x.retainer.updatedAt;
    case "captain": case "access": return x.req.createdAt;
    case "blocked": return x.blocked.since;
  }
}

/**
 * The queue, front first. `allAsks` is every ask the read carried (before the view's filter), so an item whose ask is
 * only hidden by the view still counts as asked. Grants, retainers, captain and access requests enter only through
 * their ask (see cardsBeingWritten for the ones still waiting for it).
 */
export function queueItems(t: QueueInput, allAsks: Pick<Ask, "targetId" | "sourceDocId">[] = t.asks): QueueItem[] {
  const live = sortAsks(t.asks.filter((a) => a.status === "open" || a.status === "deferred"));
  const asked = askedIds(allAsks);
  const free = <T extends { id: string }>(xs: T[]) => xs.filter((x) => !asked.has(x.id));
  const rest: QueueItem[] = [
    ...free(t.reports).map((doc) => ({ kind: "report" as const, id: doc.id, doc })),
    ...t.blocked.map((blocked) => ({ kind: "blocked" as const, id: `blocked:${blocked.buildingId}`, blocked })),
  ];
  rest.sort((a, b) => (waitingSince(a) ?? "9").localeCompare(waitingSince(b) ?? "9"));
  return [...live.map((ask) => ({ kind: "ask" as const, id: ask.id, ask })), ...rest];
}

/** GET /api/buildings/town-hall/intray as the queue reads it (lists optional, as an older server may leave them out). */
export interface QueueRead {
  asks?: Ask[]; reports?: Doc[]; grants?: GrantView[]; retainers?: ScheduleView[]; captains?: CaptainRequestView[];
  access?: AccessRequestView[]; blocked?: QueueBlocked[]; routes?: Record<string, IntrayRoute>; defaultView?: "mine" | "all";
}

/** The viewer's view of the queue: "mine" keeps the items routed to them, "all" keeps everything. */
export type QueueView = "mine" | "all";

/**
 * The hydrant's queue for one view, front first: the read's lists filtered to the view, then queueItems. `keep` filters
 * the reports, grants, retainers and captain requests (default: under "mine" the ones routed to the viewer); a view of
 * its own (the web's "funded") passes its own. Access requests and blocked buildings are never filtered.
 */
export function hydrantQueue(read: QueueRead, view: QueueView, keep?: <T extends { id: string }>(xs: T[]) => T[]): QueueItem[] {
  const routes = read.routes ?? {};
  const k = keep ?? (<T extends { id: string }>(xs: T[]) => (view === "all" ? xs : xs.filter((x) => routes[x.id]?.mine)));
  return queueItems({
    asks: mineAsks(read.asks ?? [], routes, view !== "all"),
    reports: k(read.reports ?? []), grants: k(read.grants ?? []), retainers: k(read.retainers ?? []), captains: k(read.captains ?? []),
    access: read.access ?? [], blocked: read.blocked ?? [],
  }, read.asks ?? []);
}

/** A need the town raised with no ask yet: one plain line, nothing to decide on it. */
export interface CardBeingWritten { id: string; buildingId: string | null; text: string; since: string | null }

/**
 * The needs waiting for their card, oldest first: a proposed or held grant, an asked retainer, a captain or an access
 * request no ask is about. `buildingName` turns a building id into its name ("Proposal from Prod: its card is being written.").
 */
export function cardsBeingWritten(t: Pick<QueueInput, "grants" | "retainers" | "captains" | "access">, allAsks: Pick<Ask, "targetId" | "sourceDocId">[], buildingName: (id: string) => string | null = () => null): CardBeingWritten[] {
  const asked = askedIds(allAsks);
  const line = (what: string, b: string | null) => { const n = b ? buildingName(b) : null; return `${what}${n ? ` from ${n}` : ""}: its card is being written.`; };
  const out: CardBeingWritten[] = [
    ...t.grants.filter((g) => !asked.has(g.id) && (g.status === "proposed" || g.status === "checkpoint"))
      .map((g) => ({ id: g.id, buildingId: g.buildingId, since: g.updatedAt, text: line(g.status === "checkpoint" ? "Held grant" : "Proposal", g.buildingId) })),
    ...t.retainers.filter((x) => !asked.has(x.id) && x.retainer === "asked")
      .map((x) => ({ id: x.id, buildingId: x.buildingId, since: x.updatedAt, text: line("Retainer", x.buildingId) })),
    ...t.captains.filter((r) => !asked.has(r.id)).map((r) => ({ id: r.id, buildingId: null, since: r.createdAt, text: line("Captain request", null) })),
    ...t.access.filter((r) => !asked.has(r.id)).map((r) => ({ id: r.id, buildingId: null, since: r.createdAt, text: line("Join request", null) })),
  ];
  return out.sort((a, b) => (a.since ?? "9").localeCompare(b.since ?? "9"));
}

/** A queue line's kind word: the ask's type, else what the item is. */
export function kindWord(x: QueueItem): string {
  switch (x.kind) {
    case "ask": return x.ask.type === "money" ? "tokens" : x.ask.type; // the card's header word: "is asking for tokens"
    case "report": return x.doc.type === "flag" ? "flag" : "report";
    case "grant": return x.grant.status === "checkpoint" ? "checkpoint" : "proposal";
    case "retainer": return "retainer";
    case "captain": return "captain ask";
    case "access": return "join ask";
    case "blocked": return "blocked";
  }
}

/** The building an item concerns, or null (the town). */
export function buildingOf(x: QueueItem): string | null {
  switch (x.kind) {
    case "ask": return x.ask.buildingId ?? null;
    case "report": return x.doc.buildingId ?? null;
    case "grant": return x.grant.buildingId;
    case "retainer": return x.retainer.buildingId;
    case "blocked": return x.blocked.buildingId;
    default: return null;
  }
}
