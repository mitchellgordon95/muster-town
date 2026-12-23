/**
 * Pure helpers for the building panel's Goals tab (it reads the building's subtree of the one goal tree) and the decision queue (goal-directed buildings): the
 * same numbers and statuses as core's `keyResultsBlock` in the desk brief, so the web and the prompt agree.
 */
import { krStatusWords, type GrantView, type KeyResult, type KeyResultStatus } from "@muster-town/schema";
import { ADJ, fmtTokens, fmtTokensExact } from "../format";
import { plural } from "../format.ts";

/** Share of `total` spent, 0..1 (0 when there's no total). */
export function spentShare(spent: number, total: number): number {
  return total > 0 ? Math.max(0, Math.min(1, spent / total)) : 0;
}

/** "1M / 2M tokens (52%) · holds at 1.35M", the grant's bar label (a funded grant's next hold point, exact: grant C gr_95svkzi4l6). */
export function grantSpendLine(g: Pick<GrantView, "spentTokens" | "grantTokens"> & { holdAtTokens?: number | null }): string {
  const total = g.grantTokens ?? 0;
  const hold = g.holdAtTokens != null ? ` · holds at ${fmtTokensExact(g.holdAtTokens)}` : "";
  return `${fmtTokens(g.spentTokens)} / ${fmtTokens(total)} ${ADJ} (${Math.round(spentShare(g.spentTokens, total) * 100)}%)${hold}`;
}

/** Pill tone per key-result status: met green, missed red, claimed / met unverified amber, open neutral. */
export function krTone(s: KeyResultStatus): string {
  return s === "met" ? "ok" : s === "missed" ? "bad" : s === "claimed" || s === "met-unverified" ? "warn" : "";
}

/** The human-readable status, "met, unverified" for "met-unverified". */
export const krStatusLabel = (s: KeyResultStatus) => krStatusWords(s);

/** The statuses a holder may set: `fund` holders judge met / missed; managers (and `manage` holders) go up to claimed. */
const KR_STATUSES: KeyResultStatus[] = ["open", "claimed", "met", "missed"];
export function settableStatuses(canFund: boolean): KeyResultStatus[] {
  return canFund ? KR_STATUSES : KR_STATUSES.filter((s) => s !== "met" && s !== "missed");
}

/** The short blocked label for a building's panel, map sign and the decision queue. */
export const BLOCKED_LABEL = "Blocked: no key results";
/** Who unblocks a blocked building, and how. */
export const UNBLOCK_LINE = "Key results belong to grants now: the building's manager proposes a grant with its own key results, and a human funds it.";

/** The blocked label when a lab is blocked (the server's `blockedAt`), else null. */
export function blockedLabel(b: { kind: string; blockedAt?: string | null }): string | null {
  return b.kind !== "town-hall" && b.blockedAt ? BLOCKED_LABEL : null;
}

/** Why a proposal can't be funded yet (it carries no key results), or null when it can. */
export function unfundableReason(g: Pick<GrantView, "status" | "keyResults">): string | null {
  return g.status === "proposed" && !g.keyResults.length ? "It carries no key results, so it can't be funded: counter it so the manager adds them." : null;
}

/** "Written by Pix, edited by Mitchell" for a goal key result (a manager writes its own building's too); null when unknown (older ones). */
export function krAuthorLine(k: { createdByName?: string | null; editedByName?: string | null }): string | null {
  const by = k.createdByName ?? null, ed = k.editedByName ?? null;
  if (!by) return ed ? `Edited by ${ed}` : null;
  return ed && ed !== by ? `Written by ${by}, edited by ${ed}` : `Written by ${by}`;
}

// ---------- the building panel's Goals tab ----------

/** A grant on the tree (as the goal tree shows it): any but a draft or a rejected proposal. */
export const onTree = (g: Pick<GrantView, "status">) => g.status !== "draft" && g.status !== "rejected";
const OPEN_PROPOSAL = new Set<GrantView["status"]>(["proposed", "countered"]);


/** A goal and every goal under it, the node itself first. */
export function subtreeGoals<N extends { children: N[] }>(node: N): N[] {
  return [node, ...node.children.flatMap((c) => subtreeGoals(c))];
}

/**
 * The Goals tab's three groups (gr_2ph41ceshe): Waits on you (open proposals, countered ones and grants held at their
 * gate, oldest first), Running now (funded and stopping, newest funding first), Done (closed, latest first). Drafts and
 * rejected proposals are not on the plan.
 */
export function planGroups<G extends Pick<GrantView, "status" | "createdAt" | "updatedAt" | "fundedAt">>(grants: G[]): { waits: G[]; running: G[]; done: G[] } {
  const by = (k: (g: G) => string, asc: boolean) => (a: G, b: G) => asc ? k(a).localeCompare(k(b)) : k(b).localeCompare(k(a));
  return {
    waits: grants.filter((g) => OPEN_PROPOSAL.has(g.status) || g.status === "checkpoint").sort(by((g) => g.createdAt, true)),
    running: grants.filter((g) => g.status === "funded" || g.status === "stopping").sort(by((g) => g.fundedAt ?? g.createdAt, false)),
    done: grants.filter((g) => g.status === "closed").sort(by((g) => g.updatedAt, false)),
  };
}

/** The plan's one progress line: "2 grants running · 3 of 8 key results met · 1 waits on you" (met includes met, unverified; key results of grants on the plan). */
export function planProgress(grants: (Pick<GrantView, "status" | "createdAt" | "updatedAt" | "fundedAt"> & { keyResults: Pick<KeyResult, "status">[] })[]): string {
  const { waits, running, done } = planGroups(grants);
  const krs = [...waits, ...running, ...done].flatMap((g) => g.keyResults);
  const met = krs.filter((k) => k.status === "met" || k.status === "met-unverified").length;
  const parts = [`${plural(running.length, "grant")} running`, `${met} of ${plural(krs.length, "key result")} met`];
  if (waits.length) parts.push(`${waits.length} wait${waits.length === 1 ? "s" : ""} on you`);
  return parts.join(" · ");
}

/** The plan side bar's order: open proposals (oldest first), then funded (newest funding first), then checkpoint / stopping / closed / rejected (latest first). Drafts aren't grants yet. */
export function grantGroups<G extends Pick<GrantView, "status" | "createdAt" | "updatedAt" | "fundedAt">>(grants: G[]): { proposals: G[]; funded: G[]; settled: G[] } {
  const by = (k: (g: G) => string, asc: boolean) => (a: G, b: G) => asc ? k(a).localeCompare(k(b)) : k(b).localeCompare(k(a));
  return {
    proposals: grants.filter((g) => OPEN_PROPOSAL.has(g.status)).sort(by((g) => g.createdAt, true)),
    funded: grants.filter((g) => g.status === "funded").sort(by((g) => g.fundedAt ?? g.createdAt, false)),
    settled: grants.filter((g) => g.status === "checkpoint" || g.status === "stopping" || g.status === "closed" || g.status === "rejected").sort(by((g) => g.updatedAt, false)),
  };
}

// ---------- a grant's row in plain words (gr_2ph41ceshe step 2, kr_05zizra03x) ----------

/** "Dec 14" for a YYYY-MM-DD due date (UTC, so it reads the same everywhere). */
const dueDay = (day: string) => new Date(`${day}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

type RowGrant = Pick<GrantView, "status" | "steps" | "stepStates" | "spentTokens" | "grantTokens" | "askTokens" | "closedAt" | "shipped"> & { keyResults: Pick<KeyResult, "status" | "due">[] };

/**
 * What the grant is doing now, in words a stranger reads without a glossary: "step 2 of 3 running: <title>", "next: step
 * 3 of 3, <title>" when no step runs, "A new plan asking 4M tokens" or "Used its budget …" under Waits on you, "closed 2 days ago · shipped 4 things".
 * `ago` formats a time as "2 days ago" (injected so the helper stays pure).
 */
export function grantNowLine(g: RowGrant, ago: (iso: string) => string = (s) => s): string {
  const n = g.steps.length;
  const states = g.stepStates ?? [];
  switch (g.status) {
    case "proposed": return `A new plan asking ${fmtTokens(g.askTokens)} tokens`;
    case "countered": return "You sent it back: the manager is rewriting the plan";
    case "checkpoint": return `Used its budget, ${fmtTokens(g.spentTokens)} of ${fmtTokens(g.grantTokens ?? 0)} tokens: continue or cut it`;
    case "stopping": return "Stopping: it closes once its last report is in";
    case "closed": {
      const k = g.shipped?.length ?? 0;
      return [`Closed${g.closedAt ? ` ${ago(g.closedAt)}` : ""}`, k ? `shipped ${plural(k, "thing")}` : "nothing shipped on record"].join(" · ");
    }
    default: {
      if (!n) return `No steps planned · spent ${fmtTokens(g.spentTokens)} of ${fmtTokens(g.grantTokens ?? 0)} tokens`;
      const running = states.findIndex((s) => s?.status === "active");
      if (running >= 0) return `Step ${running + 1} of ${n} running: ${g.steps[running]!.title}`;
      const next = g.steps.findIndex((_, i) => states[i]?.status !== "done");
      if (next < 0) return `All ${n} steps done: the manager closes it next`;
      const queued = states[next]?.status === "pending";
      return `Next: step ${next + 1} of ${n}${queued ? ", queued" : ""}: ${g.steps[next]!.title}`;
    }
  }
}

/** Days from `today` (YYYY-MM-DD) to `day`: negative when it is past. */
const daysTo = (day: string, today: string) => Math.round((Date.parse(`${day}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);

/**
 * "2 of 3 key results met · next due Dec 14", or "· next was due Dec 20, 3 days late"; "met" counts met, unverified too.
 * The next due date is the earliest among the key results still open or claimed. Null when the grant has none.
 */
export function grantKrLine(g: Pick<RowGrant, "keyResults" | "status">, today: string = new Date().toISOString().slice(0, 10)): string | null {
  const krs = g.keyResults;
  if (!krs.length) return null;
  const met = krs.filter((k) => k.status === "met" || k.status === "met-unverified").length;
  const head = `${met} of ${plural(krs.length, "key result")} met`;
  if (g.status === "closed") return head;
  const due = krs.filter((k) => (k.status === "open" || k.status === "claimed") && k.due).map((k) => k.due!).sort()[0];
  if (!due) return head;
  const d = daysTo(due, today);
  return `${head} · ${d < 0 ? `next was due ${dueDay(due)}, ${plural(-d, "day")} late` : `next due ${dueDay(due)}`}`;
}

/**
 * One key result's due date as a grant page reads it (gr_3puhm1vleo, kr_5xm2s5yz94): "due in 5 days", "due tomorrow", "due
 * today", "3 days late" (`late`: the warn colour) while it is open or claimed; a judged one (met, missed) reads "was due Dec 14".
 * The ISO date goes in the tooltip.
 */
export function krDueWords(k: Pick<KeyResult, "status" | "due">, today: string = new Date().toISOString().slice(0, 10)): { text: string; late: boolean } | null {
  if (!k.due) return null;
  if (k.status !== "open" && k.status !== "claimed") return { text: `was due ${dueDay(k.due)}`, late: false };
  const d = daysTo(k.due, today);
  if (d < 0) return { text: `${plural(-d, "day")} late`, late: true };
  return { text: d === 0 ? "due today" : d === 1 ? "due tomorrow" : `due in ${d} days`, late: false };
}

/** True when the next due date has passed (the line takes the late colour). */
export function grantKrLate(g: Pick<RowGrant, "keyResults" | "status">, today: string = new Date().toISOString().slice(0, 10)): boolean {
  if (g.status === "closed") return false;
  return g.keyResults.some((k) => (k.status === "open" || k.status === "claimed") && k.due != null && daysTo(k.due, today) < 0);
}

/** The exact system status, for the row's title and its fold: "Status: funded · step 2 active · spent 40k of 390k tokens". */
export function grantStatusLine(g: RowGrant): string {
  const states = g.stepStates ?? [];
  const steps = g.steps.length ? ` · steps ${g.steps.map((_, i) => states[i]?.status ?? "not queued").join(", ")}` : "";
  const krs = g.keyResults.length ? ` · key results ${g.keyResults.map((k) => k.status).join(", ")}` : "";
  return `Status: ${g.status}${steps}${krs} · spent ${fmtTokens(g.spentTokens)} of ${fmtTokens(g.grantTokens ?? g.askTokens ?? 0)} tokens`;
}
