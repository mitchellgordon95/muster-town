/**
 * The Planner's read of the goal tree (verb `plan` with no write fields; 1:1 mt_8vinx8akae, Mitchell 2026-12-07: "model
 * it with how the Secretary currently sees and manages the decision queue"). One source of truth for the tree walk and the
 * proposal lines, shared by the 1:1 brief (goal-changes.ts `plannerBrief`) and the verb, so a brief built at session start
 * and a read made mid-conversation say the same thing. The brief is stamped "as of" its build time; `plan` reads it live.
 */
import { ROOT_GOAL_ID, isOpenKr, type Agent, type GoalProposal } from "@muster-town/schema";
import { AppError } from "./errors.ts";
import type { GoalNode, GoalProposalView } from "./goals.ts";
import { oneLine } from "./text.ts";
import type { VerbIn } from "./verbs/types.ts";
import type { World } from "./world.ts";

/** How many decided proposals `plan` lists by default, newest first. */
const PLAN_DECISIONS_DEFAULT = 20;

/** A proposal's state as the Planner reads it: "edited and accepted" when the human changed the words when accepting. */
type ProposalState = "open" | "accepted" | "edited and accepted" | "cut" | "superseded" | "withdrawn" | "folded";

/** The tree from `scope` (default the root), one line per goal with its captain, attachments and open key results. */
export function planTreeText(world: World, scope: string = ROOT_GOAL_ID): string {
  const tree = world.goalTree.tree();
  const find = (n: GoalNode): GoalNode | null => n.id === scope ? n : n.children.map(find).find(Boolean) ?? null;
  const lines: string[] = [];
  const walk = (n: GoalNode, depth: number) => {
    const pad = "  ".repeat(depth);
    const done = n.keyResults.filter((k) => !isOpenKr(k)).length;
    lines.push(`${pad}- ${n.id} "${oneLine(n.text, 140)}" (captain ${n.owner.name}${n.buildings.length ? `; attached: ${n.buildings.map((b) => b.name).join(", ")}` : ""}${done ? `; ${done} archived key results` : ""})`);
    for (const k of n.keyResults.filter(isOpenKr)) lines.push(`${pad}  · ${k.id} [${k.status}${k.due ? `, due ${k.due}` : ", no date"}${k.underReviewSince ? ", under review" : ""}${k.grantId ? `, grant ${k.grantId}` : ", no grant"}] ${oneLine(k.text, 140)}`);
    for (const c of n.children) walk(c, depth + 1);
  };
  walk(find(tree) ?? tree, 0);
  return lines.join("\n");
}

/** Each decided proposal's decision event payload (goals.ts `decideProposal`), newest first per proposal. */
function decisionPayloads(world: World): Map<string, Record<string, unknown>> {
  const out = new Map<string, Record<string, unknown>>();
  for (const e of world.events.list({ types: ["goal.proposal"], desc: true, limit: 5000 })) {
    const id = typeof e.payload.proposalId === "string" ? e.payload.proposalId : null;
    if (id && e.payload.status !== "open" && !out.has(id)) out.set(id, e.payload);
  }
  return out;
}

function proposalState(p: GoalProposal, decision?: Record<string, unknown>): ProposalState {
  if (p.status === "accepted" && decision?.edited === true) return "edited and accepted";
  return p.status;
}

/** One proposal as the Planner reads it: id, state, action, proposer, its own words, and the decision (who, when, note). */
function proposalLine(world: World, p: GoalProposalView, decision?: Record<string, unknown>): string {
  const state = proposalState(p, decision);
  const where = [p.targetId && `on ${p.targetId}`, p.parentId && `under ${p.parentId}`].filter(Boolean).join(" ");
  const words = p.fields.text ? `"${oneLine(p.fields.text, 160)}"` : "";
  const accepted = decision?.acceptedFields && typeof decision.acceptedFields === "object" ? (decision.acceptedFields as Record<string, string>) : null;
  const decided = p.status === "open" ? "" : p.status === "superseded"
    ? ` · superseded${p.decidedAt ? ` at ${p.decidedAt}` : ""}`
    : p.status === "withdrawn" || p.status === "folded"
    ? ` · ${p.status}${p.foldedInto ? ` into ${p.foldedInto}` : ""} by ${p.decidedBy ? world.nameOf(p.decidedBy) : "unknown"}${p.decidedAt ? ` at ${p.decidedAt}` : ""}${p.note ? `, note: "${oneLine(p.note, 200)}"` : ""}`
    : ` · ${state} by ${p.decidedBy ? world.nameOf(p.decidedBy) : "unknown"}${p.decidedAt ? ` at ${p.decidedAt}` : ""}${p.note ? `, note: "${oneLine(p.note, 200)}"` : ""}${state === "edited and accepted" && accepted?.text ? `, accepted words: "${oneLine(accepted.text, 160)}"` : ""}${p.resultId ? ` → ${p.resultId}` : ""}`;
  return `- ${p.id} [${state}] ${p.action}${where ? ` ${where}` : ""} by ${p.proposedByName}${words ? `: ${words}` : ""}${decided}`;
}

/** Whether a proposal touches the subtree (its target's goal, or its parent). */
function inScope(world: World, p: GoalProposal, sub: Set<string> | null): boolean {
  if (!sub) return true;
  const node = world.goalTree.nodeOfProposal(p);
  return [node, p.parentId].some((x) => !!x && sub.has(x));
}

/** The open proposals' lines (the brief's list), optionally scoped to a subtree. */
export function openProposalsText(world: World, scope: string = ROOT_GOAL_ID): string {
  const sub = scope === ROOT_GOAL_ID ? null : world.goalTree.subtreeIds(scope);
  return world.goalTree.listProposals({ status: "open" }).filter((p) => inScope(world, p, sub)).map((p) => proposalLine(world, p)).join("\n") || "(none)";
}

/** The open "Change this goal" reorgs, one line each. */
export function openReorgsText(world: World): string {
  return world.reorgs.list({ open: true }).map((c) => `- ${c.id} [${c.status}] "${oneLine(c.fromText, 80)}" → "${oneLine(c.toText, 80)}", meeting ${c.meetingId}`).join("\n") || "(none)";
}

/** `plan` with no write fields: the tree, every proposal with its state and decision, the open reorgs, the last decisions. */
export function planInputsText(world: World, opts: { goalId?: string; limit?: number } = {}, now: Date = new Date()): string {
  const scope = opts.goalId ?? ROOT_GOAL_ID;
  if (!world.goals.get(scope)) throw new AppError("bad_request", `${scope} is not a goal: give a goal id (gl_…) from the tree, or leave goalId out for the whole tree.`);
  const sub = scope === ROOT_GOAL_ID ? null : world.goalTree.subtreeIds(scope);
  const decisions = decisionPayloads(world);
  const all = world.goalTree.listProposals().filter((p) => inScope(world, p, sub));
  const open = all.filter((p) => p.status === "open");
  const decided = all.filter((p) => p.status !== "open").reverse().sort((a, b) => (b.decidedAt ?? "").localeCompare(a.decidedAt ?? ""));
  // reversed before the stable sort, so two decisions in the same millisecond keep the later-filed first
  const limit = opts.limit ?? PLAN_DECISIONS_DEFAULT;
  const counts = (["accepted", "cut", "superseded", "withdrawn", "folded"] as const).map((s) => `${decided.filter((p) => p.status === s).length} ${s}`).join(", ");
  return `The goal tree as of ${now.toISOString()} (live: call \`plan\` again for a fresh read)${sub ? `, under ${scope}` : ""}:
${planTreeText(world, scope)}

Open goal proposals as of ${now.toISOString()} (${open.length}; each waits for a human in the decision queue and on the Goal tree's Proposals strip):
${open.map((p) => proposalLine(world, p)).join("\n") || "(none)"}

Decided goal proposals, newest first (${decided.length}: ${counts}; showing ${Math.min(limit, decided.length)}):
${decided.slice(0, limit).map((p) => proposalLine(world, p, decisions.get(p.id))).join("\n") || "(none)"}

Open "Change this goal" reorgs:
${openReorgsText(world)}`;
}

/**
 * `plan`'s write side, as `rank`'s verbs extend its read: the Planner withdraws or rewrites its own open proposals and
 * folds duplicates (any proposer's). Never accept, edit-and-accept or cut: those stay the human's buttons (the schema is
 * strict, so no such key gets here). Each item runs on its own; one refused item does not undo the others, and a call where every item is refused throws.
 */
export function applyPlan(world: World, me: Agent, input: VerbIn<"plan">): { done: string[]; refused: string[]; note: string } {
  const done: string[] = [];
  const refused: string[] = [];
  const run = (what: string, f: () => unknown) => {
    try { f(); done.push(what); } catch (e) { refused.push(`${what}: ${e instanceof Error ? e.message : String(e)}`); }
  };
  for (const w of input.withdraw ?? []) run(`withdrew ${w.proposalId}`, () => world.goalTree.withdrawProposal(me, w.proposalId, w.note));
  for (const r of input.rewrite ?? []) run(`rewrote ${r.proposalId}`, () => world.goalTree.rewriteProposal(me, r.proposalId, { text: r.text, why: r.why }));
  for (const f of input.fold ?? []) run(`folded ${f.proposalId} into ${f.into}`, () => world.goalTree.foldProposal(me, f.proposalId, f.into, f.note));
  // nothing done: refuse loudly, so a call that moved nothing never reads as a success
  if (!done.length) throw new AppError("bad_request", `plan: nothing done. ${refused.join(" | ")}`.slice(0, 2000));
  return { done, refused, note: `${done.length} done${refused.length ? `, ${refused.length} refused` : ""}. A rewritten proposal's card is rendered again from its new need; a withdrawn or folded one left the queue. Accept, edit-and-accept and cut stay the human's buttons.` };
}
