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
