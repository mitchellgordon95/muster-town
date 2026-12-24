/**
 * The captain's commands (gr_3dikrfbrn7 step 2): the decision queue, one ask's card, a branch pressed, a grant decided,
 * all on the API the town itself uses and as the human `muster-town login` signed in. The queue's order is schema's
 * `hydrantQueue`, the same function the Town Hall hydrant draws, so the terminal and the town show one queue.
 *
 *   muster-town queue [--all|--mine]                       GET /api/buildings/town-hall/intray (+ GET /api/asks on an old server)
 *   muster-town ask <id>                                    GET /api/asks/:id
 *   muster-town decide <ask> <branch> [--tokens N] [--note]  POST /api/asks/:id/decide
 *   muster-town grant <action> <gr> [--tokens N] [--note]    POST /api/grants/:id/decide
 */
import { cardsBeingWritten, hydrantQueue, kindWord, buildingOf, waitingSince, type Ask, type AskClaim, type GrantView, type QueueItem, type QueueRead, type QueueView } from "@muster-town/schema";
import { request } from "./client.ts";
import { CliError, type Connection } from "./profile.ts";

const one = (s: unknown, n = 110) => {
  const t = String(s ?? "").replace(/\s+/g, " ").trim();
  return t.length > n ? t.slice(0, n - 1) + "…" : t;
};

/** "3 min", "5 h", "2 d": how long ago `iso` was. */
function ago(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return "";
  const min = Math.max(0, Math.round((now - Date.parse(iso)) / 60_000));
  return min < 90 ? `${min} min` : min < 48 * 60 ? `${Math.round(min / 60)} h` : `${Math.round(min / 1440)} d`;
}

/** A claim's last check as one line, as the card draws it: "✓ checked 4 min ago", "✗ …", "… pending", "… check by hand". */
function claimLine(c: AskClaim, now = Date.now()): string {
  const ref = c.check.ref ? ` ${c.check.ref}` : "";
  const check = !c.result ? `… ${c.check.kind === "manual" ? "check by hand" : "pending"}` : `${c.result.ok ? "✓" : "✗"} checked ${ago(c.result.at, now)} ago${c.result.note ? `: ${one(c.result.note, 80)}` : ""}`;
  return `${c.text}\n      [${c.check.kind}${ref}] ${check}`;
}

const branchList = (a: Pick<Ask, "branches">) => a.branches.map((b, i) => `${i + 1}. ${b.label}${b.action ? ` (${b.action})` : ""}`).join("  ");

function itemTitle(x: QueueItem): string {
  switch (x.kind) {
    case "ask": return x.ask.title;
    case "report": return x.doc.title;
    case "grant": return x.grant.title ?? x.grant.id;
    case "retainer": return x.retainer.title;
    case "captain": case "access": return x.id;
    case "blocked": return `${x.blocked.name}: ${x.blocked.reason}`;
  }
}

/** The queue as text, front first: each ask with its type, recommendation and branches; then the cards being written. */
export function formatQueue(read: QueueRead, view: QueueView, now = Date.now()): string {
  const items = hydrantQueue(read, view);
  const all = view === "all" ? items.length : hydrantQueue(read, "all").length;
  const out = [`Decision queue (${view}): ${items.length} item${items.length === 1 ? "" : "s"}${all > items.length ? `, ${all - items.length} more under --all` : ""}`];
  items.forEach((x, i) => {
    const b = buildingOf(x);
    const meta = [kindWord(x), b, x.kind === "ask" && x.ask.status === "deferred" ? "deferred" : "", `waiting ${ago(waitingSince(x), now)}`].filter(Boolean).join(" · ");
    out.push(`\n${i + 1}. ${one(itemTitle(x))}\n   ${x.id} · ${meta}`);
    if (x.kind === "ask") {
      if (x.ask.recommendation) out.push(`   Recommends: ${one(x.ask.recommendation, 160)}`);
      if (x.ask.branches.length) out.push(`   Branches: ${branchList(x.ask)}`);
    }
  });
  if (!items.length) out.push("\nNothing waits on you.");
  const routes = read.routes ?? {};
  const keep = <T extends { id: string }>(xs: T[] | undefined) => (view === "all" ? xs ?? [] : (xs ?? []).filter((x) => routes[x.id]?.mine));
  const writing = cardsBeingWritten({ grants: keep(read.grants), retainers: keep(read.retainers), captains: keep(read.captains), access: read.access ?? [] }, read.asks ?? []);
  if (writing.length) {
    out.push("\nCards being written (nothing to decide yet):");
    writing.forEach((w) => out.push(`  ${w.id}${w.buildingId ? ` · ${w.buildingId}` : ""}  ${w.text}`));
  }
  return out.join("\n");
}

/** One ask's card: what the human decides from. */
export function formatAsk(a: Ask, now = Date.now()): string {
  const meta = [a.type === "money" ? "tokens" : a.type, a.status, a.buildingId, a.targetId ? `about ${a.targetId}` : "", `waiting ${ago(a.createdAt, now)}`].filter(Boolean).join(" · ");
  const out = [`# ${a.title}`, `${a.id} · ${meta}`, "", a.body.trim() || "(no body)"];
  if (a.recommendation) out.push("", `Recommends: ${a.recommendation}`);
  out.push("", "Branches:");
  a.branches.forEach((b, i) => out.push(`  ${i + 1}. ${b.label}${b.action ? `  (does: ${b.action})` : ""}`));
  if (a.claims.length) {
    out.push("", "Claims:");
    a.claims.forEach((c) => out.push(`  - ${claimLine(c, now)}`));
  }
  if (a.status !== "open" && a.status !== "deferred") out.push("", `Decided: ${a.decision ?? a.status}${a.decidedBy ? ` by ${a.decidedBy}` : ""}${a.decidedAt ? ` at ${a.decidedAt}` : ""}`);
  else out.push("", `Decide: muster-town decide ${a.id} <branch number or label> [--tokens N] [--note "..."]`);
  return out.join("\n");
}

/** The branch the human named: its number (from 1) or its label in any case; else their own words, as given. */
function branchOf(a: Pick<Ask, "branches">, said: string): string {
  const n = /^\d+$/.test(said.trim()) ? Number(said.trim()) : NaN;
  if (Number.isInteger(n)) {
    const b = a.branches[n - 1];
    if (!b) throw new CliError(`No branch ${n}. Branches: ${branchList(a)}`);
    return b.label;
  }
  return a.branches.find((b) => b.label.toLowerCase() === said.trim().toLowerCase())?.label ?? said;
}

const tokensOf = (s: string | undefined): number | undefined => {
  if (s === undefined) return undefined;
  const n = Number(s.replace(/[_,]/g, "").replace(/k$/i, "000"));
  if (!Number.isInteger(n) || n <= 0) throw new CliError(`--tokens takes a positive whole number (e.g. 300000 or 300k), not "${s}".`);
  return n;
};

export async function readQueue(conn: Connection): Promise<QueueRead> {
  const auth = !!conn.token;
  const read = await request<QueueRead>(conn, "GET", "/api/buildings/town-hall/intray", { auth });
  if (!read.asks) read.asks = (await request<{ asks: Ask[] }>(conn, "GET", "/api/asks", { auth })).asks;
  return read;
}

export async function getAsk(conn: Connection, id: string): Promise<Ask> {
  return (await request<{ ask: Ask }>(conn, "GET", `/api/asks/${encodeURIComponent(id)}`, { auth: !!conn.token })).ask;
}

export async function decide(conn: Connection, id: string, said: string, o: { tokens?: string; note?: string }): Promise<{ ask: Ask; act?: string }> {
  const decision = branchOf(await getAsk(conn, id), said);
  const body: Record<string, unknown> = { decision };
  const tokens = tokensOf(o.tokens);
  if (tokens) body.tokens = tokens;
  if (o.note?.trim()) body.note = o.note.trim();
  return request<{ ask: Ask; act?: string }>(conn, "POST", `/api/asks/${encodeURIComponent(id)}/decide`, { body });
}

export const GRANT_ACTIONS = ["fund", "counter", "reject", "continue", "adjust", "cut"] as const;

export async function decideGrant(conn: Connection, action: string, id: string, o: { tokens?: string; note?: string }): Promise<GrantView> {
  if (!(GRANT_ACTIONS as readonly string[]).includes(action)) throw new CliError(`Unknown grant action "${action}". Use one of: ${GRANT_ACTIONS.join(", ")}.`);
  const body: Record<string, unknown> = { action, note: o.note?.trim() ?? "" };
  const tokens = tokensOf(o.tokens);
  if (tokens) body.tokens = tokens;
  return (await request<{ grant: GrantView }>(conn, "POST", `/api/grants/${encodeURIComponent(id)}/decide`, { body })).grant;
}
