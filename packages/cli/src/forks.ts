/**
 * Every fork, live (gr_3dikrfbrn7 step 3): what each running fork in the collective is doing, as the human
 * `muster-town login` signed in, on the routes the town itself serves (fork_status's own read and rule).
 *
 *   muster-town forks [--watch] [--every 5] [--limit 3]   GET /api/forks?limit=
 *   muster-town fork <fork|assignment> [--limit 10]        GET /api/forks/:id?limit=
 *
 * The shape is core's ForkStatus; the CLI depends on schema only, so it keeps its own structural copy here.
 */
import { request } from "./client.ts";
import { CliError, type Connection } from "./profile.ts";

interface ForkCall { at: string; tool: string; what: string; input: string; result: string | null; isError: boolean }
interface ForkView {
  fork: { id: string; name: string; status: string };
  building?: { id: string; name: string } | null;
  assignment: { id: string; title: string; lane: string; grantId: string | null; sourceId: string | null; status: string } | null;
  session: { id: string; status: string; startedAt: string; endedAt: string | null; minutes: number; adjustedTokensSoFar: number; reportId: string | null } | null;
  lastThought: { at: string; text: string } | null;
  calls: ForkCall[];
  note: string;
}
interface ForksRead { forks: ForkView[]; hidden: number }

const one = (s: unknown, n: number) => {
  const t = String(s ?? "").replace(/\s+/g, " ").trim();
  return t.length > n ? t.slice(0, n - 1) + "…" : t;
};
const tokens = (n: number) => n.toLocaleString("en-US");
const hhmmss = (iso: string) => iso.slice(11, 19);

/** `--limit` / `--every` as a positive number, else a CliError before any request. */
export function positive(raw: string | undefined, flag: string, dflt: number): number {
  if (raw === undefined) return dflt;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) throw new CliError(`${flag} takes a positive number (got "${raw}").`);
  return n;
}

export const readForks = (conn: Connection, limit: number) => request<ForksRead>(conn, "GET", `/api/forks?limit=${Math.round(limit)}`);
export const readFork = (conn: Connection, id: string, limit: number) => request<ForkView>(conn, "GET", `/api/forks/${encodeURIComponent(id)}?limit=${Math.round(limit)}`);

/** A call as one line: "21:40:12 Bash  command: npm test → Tests 42 passed" (✗ for an error result). */
const callLine = (c: ForkCall) => `${hhmmss(c.at)} ${c.tool}  ${one(c.input || c.what, 90)}${c.result !== null ? ` ${c.isError ? "✗" : "→"} ${one(c.result, 70)}` : ""}`;

const lane = (f: ForkView) => !f.assignment ? "" : `${f.assignment.lane}${f.assignment.grantId ? ` ${f.assignment.grantId}` : ""}`;

/** `muster-town forks`: one line per fork (building, fork, assignment, lane, minutes, tokens) and its last call under it. */
export function formatForks(r: ForksRead, now = new Date()): string {
  const out = [`Live forks: ${r.forks.length}${r.hidden ? ` (${r.hidden} more you may not read)` : ""} · ${now.toISOString().slice(0, 19).replace("T", " ")} UTC`];
  if (!r.forks.length) out.push(r.hidden ? "  (none you may read)" : "  (no fork is running)");
  const wb = Math.max(...r.forks.map((f) => (f.building?.name ?? "").length), 0);
  const wf = Math.max(...r.forks.map((f) => f.fork.name.length), 0);
  for (const f of r.forks) {
    const s = f.session;
    const head = [
      f.assignment ? `${f.assignment.id} "${one(f.assignment.title, 60)}"` : "no assignment",
      lane(f),
      s ? `${s.minutes} min` : "starting",
      s ? `${tokens(s.adjustedTokensSoFar)} tokens` : "",
    ].filter(Boolean).join(" · ");
    out.push(`  ${(f.building?.name ?? "").padEnd(wb)}  ${f.fork.name.padEnd(wf)}  ${head}`);
    const last = f.calls.at(-1);
    out.push(`  ${"".padEnd(wb)}  ${"".padEnd(wf)}  ${last ? `last: ${callLine(last)}` : s ? "last: (no tool call yet)" : one(f.note, 100)}`);
  }
  return out.join("\n");
}

/** `muster-town fork <id>`: the fork_status verb's read, calls oldest first. */
export function formatFork(f: ForkView): string {
  const s = f.session;
  const out = [`${f.fork.name} (${f.fork.id}) · ${f.fork.status}${f.building ? ` · ${f.building.name}` : ""}`];
  if (f.assignment) out.push(`Assignment: ${f.assignment.id} "${f.assignment.title}" · ${lane(f)}${f.assignment.sourceId ? ` · source ${f.assignment.sourceId}` : ""} · ${f.assignment.status}`);
  if (s) out.push(`Session: ${s.id} · ${s.status} · started ${s.startedAt.slice(0, 19).replace("T", " ")} UTC · ${s.minutes} min · ${tokens(s.adjustedTokensSoFar)} tokens${s.reportId ? ` · report ${s.reportId}` : ""}`);
  if (f.lastThought) out.push(`Thought (${hhmmss(f.lastThought.at)}): ${one(f.lastThought.text, 200)}`);
  out.push(f.calls.length ? `Calls (${f.calls.length}, oldest first):` : "Calls: none yet.");
  for (const c of f.calls) out.push(`  ${callLine(c)}`);
  out.push(f.note);
  return out.join("\n");
}
