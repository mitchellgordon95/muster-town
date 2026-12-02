import type { BankCredit, BankDebit, BankInput, Session } from "@muster-town/schema";
import { bankModelOf, sessionTokens } from "./bank.ts";
import { cents, sessionListUsd } from "./finance.ts";
import type { Repos } from "./store.ts";

/**
 * The Bank's ledger as rows a stranger can download and re-add (gr_igal9x7xnx; docs/bank.md "The ledger as CSV").
 * Read-only. `GET /api/finance/ledger/sessions.csv` is every session in the sessions table (the ledger keeps nothing
 * from before its cutoff), one row each, with the adjusted tokens the Bank booked for it; `credits.csv` is every Bank
 * credit. `GET /api/finance` `ledgerCheck` says what the files add up to and how far that is from `used` and `credited`.
 */

/** b44a0b8 (PR #131) went live: from then on a session's counters are exactly what the Bank debited for it. */
export const LEDGER_EXACT_FROM = "2026-10-31T00:36:54.000Z";
export const LEDGER_IDENTITY = "Σ sessions.csv adjusted_tokens + diff = used; Σ credits.csv tokens = credited";
export const LEDGER_DIFF_IDENTITY = "diff = Σ byAgent (debits − sessions) + donation spend";
/** how many agents `byAgent` lists by size of their diff; the rest are summed in `otherAgents` */
export const LEDGER_AGENTS_LISTED = 20;

export const SESSION_COLUMNS = [
  "session_id", "started_at", "ended_at", "status", "building_id", "building", "agent_id", "agent", "purpose", "lane", "grant_id", "assignment_id",
  "model", "booked_in", "input", "output", "cache_read", "cache_write_5m", "cache_write_1h", "adjusted_tokens", "usd_list_price",
] as const;
export const CREDIT_COLUMNS = ["credit_id", "created_at", "expires_at", "input_id", "input", "source", "funder", "raw_tokens", "tokens"] as const;

type LedgerCell = string | number | null;
export type LedgerRow = LedgerCell[];

export type LedgerSession = Pick<Session, "id" | "agentId" | "assignmentId" | "purpose" | "status" | "model" | "bankModel" | "byModel" | "startedAt" | "endedAt" | "lane" | "grantId"
  | "input" | "output" | "cacheRead" | "cacheWrite5m" | "cacheWrite1h">;

export interface LedgerInputs {
  sessions: LedgerSession[];
  credits: Pick<BankCredit, "id" | "inputId" | "rawTokens" | "tokens" | "createdAt" | "expiresAt">[];
  debits: Pick<BankDebit, "agentId" | "tokens">[];
  inputs?: Pick<BankInput, "id" | "label" | "source" | "userId">[];
  /** agent id → its name and home building */
  agents?: Map<string, { name: string; buildingId: string | null }>;
  /** assignment id → its building (a session's building is its assignment's, else its agent's home) */
  assignmentBuildings?: Map<string, string>;
  buildingNames?: Map<string, string>;
  userNames?: Map<string, string>;
}

/** Every session, oldest first (by startedAt, then id); `adjusted_tokens` is `sessionTokens`, what the Bank booked. */
export function ledgerSessionRows(inp: Pick<LedgerInputs, "sessions" | "agents" | "assignmentBuildings" | "buildingNames">): LedgerRow[] {
  const sorted = [...inp.sessions].sort((a, b) => a.startedAt.localeCompare(b.startedAt) || a.id.localeCompare(b.id));
  return sorted.map((s) => {
    const agent = inp.agents?.get(s.agentId);
    const buildingId = (s.assignmentId ? inp.assignmentBuildings?.get(s.assignmentId) : undefined) ?? agent?.buildingId ?? null;
    return [
      s.id, s.startedAt, s.endedAt ?? null, s.status, buildingId, buildingId ? inp.buildingNames?.get(buildingId) ?? buildingId : null,
      s.agentId, agent?.name ?? s.agentId, s.purpose, s.lane ?? null, s.grantId ?? null, s.assignmentId ?? null,
      s.model, bankModelOf(s), s.input ?? 0, s.output ?? 0, s.cacheRead ?? 0, s.cacheWrite5m ?? 0, s.cacheWrite1h ?? 0,
      sessionTokens(s), cents(sessionListUsd(s)),
    ];
  });
}

/** Every Bank credit, oldest first (by createdAt, then id); `tokens` is adjusted output tokens, as `credited` adds them. */
export function ledgerCreditRows(inp: Pick<LedgerInputs, "credits" | "inputs" | "userNames">): LedgerRow[] {
  const inputs = new Map((inp.inputs ?? []).map((i) => [i.id, i]));
  const sorted = [...inp.credits].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  return sorted.map((c) => {
    const i = inputs.get(c.inputId);
    return [c.id, c.createdAt, c.expiresAt ?? null, c.inputId, i?.label ?? null, i?.source ?? null, i ? inp.userNames?.get(i.userId) ?? i.userId : null, c.rawTokens ?? 0, c.tokens];
  });
}

/**
 * One CSV cell (RFC 4180): quoted when it holds a comma, a quote or a line break. A text cell that a spreadsheet would
 * read as a formula (starts with = + - @, a tab or a carriage return) gets a leading apostrophe; numbers are left alone.
 */
export function csvCell(v: LedgerCell): string {
  if (v == null) return "";
  if (typeof v === "number") return String(v);
  const s = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** A header line and one line per row, CRLF-free ("\n"), ending in a newline. */
export function toCsv(columns: readonly string[], rows: LedgerRow[]): string {
  return [columns.join(","), ...rows.map((r) => r.map(csvCell).join(","))].join("\n") + "\n";
}

export interface LedgerAgentDiff {
  agentId: string;
  name: string;
  /** Σ the agent's Bank debits */
  debits: number;
  /** Σ its sessions' adjusted tokens (sessions.csv) */
  sessions: number;
  /** debits − sessions */
  diff: number;
  /** its first and last session start (null: debits with no session left in the table) */
  firstAt: string | null;
  lastAt: string | null;
}

/**
 * GET /api/finance `ledgerCheck`: what the two CSV files add up to, against the Bank. `sessions.diff` = used − Σ
 * sessions; it is not always 0 (debits and sessions are separate records), so it is explained: `byAgent` lists each
 * agent whose debits differ from its sessions (largest first), and Σ every agent's difference + the donation spend
 * (which has no debit) = diff exactly (`explained`). `beforeExact` is the part on agents whose sessions all started
 * before LEDGER_EXACT_FROM, when session counters were not yet the debits.
 */
export interface LedgerCheck {
  ok: boolean;
  identity: string;
  sessions: { rows: number; sum: number; used: number; diff: number; running: number };
  credits: { rows: number; sum: number; credited: number; diff: number };
  explained: {
    ok: boolean;
    identity: string;
    byAgent: LedgerAgentDiff[];
    /** agents past the first LEDGER_AGENTS_LISTED: how many and their summed diff */
    otherAgents: { agents: number; diff: number };
    donations: number;
    beforeExact: number;
    exactFrom: string;
  };
  paths: { sessions: string; credits: string };
}

export function ledgerCheck(inp: Pick<LedgerInputs, "sessions" | "credits" | "debits" | "agents">, totals: { used: number; credited: number; usedDonations: number }): LedgerCheck {
  const per = new Map<string, LedgerAgentDiff>();
  const row = (agentId: string) => {
    let r = per.get(agentId);
    if (!r) per.set(agentId, r = { agentId, name: inp.agents?.get(agentId)?.name ?? agentId, debits: 0, sessions: 0, diff: 0, firstAt: null, lastAt: null });
    return r;
  };
  let sum = 0, running = 0;
  for (const s of inp.sessions) {
    const t = sessionTokens(s);
    sum += t;
    if (s.status === "running") running++;
    const r = row(s.agentId);
    r.sessions += t;
    if (!r.firstAt || s.startedAt < r.firstAt) r.firstAt = s.startedAt;
    if (!r.lastAt || s.startedAt > r.lastAt) r.lastAt = s.startedAt;
  }
  for (const d of inp.debits) row(d.agentId).debits += d.tokens;
  const off: LedgerAgentDiff[] = [];
  for (const r of per.values()) { r.diff = r.debits - r.sessions; if (r.diff !== 0) off.push(r); }
  off.sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff) || a.agentId.localeCompare(b.agentId));
  const agentsDiff = off.reduce((s, r) => s + r.diff, 0);
  const beforeExact = off.filter((r) => r.lastAt != null && r.lastAt < LEDGER_EXACT_FROM).reduce((s, r) => s + r.diff, 0);
  const rest = off.slice(LEDGER_AGENTS_LISTED);
  const diff = totals.used - sum;
  const creditsSum = inp.credits.reduce((s, c) => s + c.tokens, 0);
  const explainedOk = agentsDiff + totals.usedDonations === diff;
  return {
    ok: creditsSum === totals.credited && explainedOk,
    identity: LEDGER_IDENTITY,
    sessions: { rows: inp.sessions.length, sum, used: totals.used, diff, running },
    credits: { rows: inp.credits.length, sum: creditsSum, credited: totals.credited, diff: totals.credited - creditsSum },
    explained: {
      ok: explainedOk, identity: LEDGER_DIFF_IDENTITY,
      byAgent: off.slice(0, LEDGER_AGENTS_LISTED), otherAgents: { agents: rest.length, diff: rest.reduce((s, r) => s + r.diff, 0) },
      donations: totals.usedDonations, beforeExact, exactFrom: LEDGER_EXACT_FROM,
    },
    paths: { sessions: "/api/finance/ledger/sessions.csv", credits: "/api/finance/ledger/credits.csv" },
  };
}

/** The ledger's lookups from the world's tables. */
export function townLedgerInputs(repos: Repos): LedgerInputs {
  return {
    sessions: repos.sessions.all(),
    credits: repos.bankCredits.all(),
    debits: repos.bankDebits.all(),
    inputs: repos.bankInputs.all(),
    agents: new Map(repos.agents.all().map((a) => [a.id, { name: a.name, buildingId: a.buildingId ?? null }])),
    assignmentBuildings: new Map(repos.assignments.all().map((a) => [a.id, a.buildingId])),
    buildingNames: new Map(repos.buildings.all().map((b) => [b.id, b.name])),
    userNames: new Map(repos.users.all().map((u) => [u.id, u.name])),
  };
}
