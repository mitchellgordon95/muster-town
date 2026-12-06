/**
 * Pure helpers for the Town Hall goal editor (docs/goals.md "The Town Hall goal editor"): who may edit a node, the
 * rows the tree shows, archived key results folded under their goal, past-due dates, and the retire dialog's choices.
 */
import { isJudgedKr } from "@muster-town/schema";
import type { GoalProduced, GoalTreeNode } from "@muster-town/schema";
import { fmtTokens } from "../format";

export type TreeKr = GoalTreeNode["keyResults"][number];

/** A key result is archived once it is met or missed (a grant closed as done marks them met; a human marks or flips them) or archived on its own. */
export const isArchived = (k: Pick<TreeKr, "status" | "archivedAt">) => !!k.archivedAt || isJudgedKr(k.status);

/** "✓ 4 done, 1 missed" for a goal's archived key results, or null when it has none. */
export function archivedLine(krs: Pick<TreeKr, "status" | "archivedAt">[]): string | null {
  const done = krs.filter((k) => isArchived(k) && k.status !== "missed").length;
  const missed = krs.filter((k) => isArchived(k) && k.status === "missed").length;
  if (!done && !missed) return null;
  return `✓ ${done} done${missed ? `, ${missed} missed` : ""}`;
}

/**
 * The goal detail's "Key results" heading. It counts only what it names: open ones as "(2)", or "(2 open)" when
 * archived ones also fold under it ("✓ 3 done" is their own line), and no count when none is open, so the heading
 * never says 0 above a "3 done" line.
 */
export function krHeading(krs: Pick<TreeKr, "status" | "archivedAt">[]): string {
  const open = krs.filter((k) => !isArchived(k)).length;
  if (!open) return "Key results";
  return `Key results (${open}${open < krs.length ? " open" : ""})`;
}

/** An open key result's due date is past (amber in the tree). `today` is YYYY-MM-DD. */
export function pastDue(k: Pick<TreeKr, "due" | "status" | "archivedAt">, today: string): boolean {
  return !!k.due && !isArchived(k) && k.due < today;
}

/** Find a goal in the tree. */
export function findGoal(root: GoalTreeNode, id: string): GoalTreeNode | null {
  if (root.id === id) return root;
  for (const c of root.children) { const hit = findGoal(c, id); if (hit) return hit; }
  return null;
}

/** The goal's path from the root (the root first, the goal last). */
export function pathTo(root: GoalTreeNode, id: string): GoalTreeNode[] {
  if (root.id === id) return [root];
  for (const c of root.children) { const p = pathTo(c, id); if (p.length) return [root, ...p]; }
  return [];
}

/**
 * `goals.edit` at a node as the web sees it: a town admin (or a role with goals.edit) anywhere; otherwise the owner of
 * the node or of a goal above it (the tree carries each node's effective owner, so one comparison covers inheritance).
 * Mirrors core Goals.canEdit; the server checks again.
 */
export function canEditGoal(node: Pick<GoalTreeNode, "owner">, me: { userId: string | null; townWide: boolean }): boolean {
  if (me.townWide) return true;
  return !!me.userId && node.owner.userId === me.userId;
}

/** Every goal id at or under `id`. */
export function subtreeIds(node: GoalTreeNode): Set<string> {
  const out = new Set<string>([node.id]);
  for (const c of node.children) for (const id of subtreeIds(c)) out.add(id);
  return out;
}

/** The goals a building's subtree covers: its attachment and everything under it (the building filter). */
export function buildingScope(root: GoalTreeNode, buildingId: string): Set<string> {
  const walk = (n: GoalTreeNode): GoalTreeNode | null => n.buildings.some((b) => b.id === buildingId) ? n : n.children.map(walk).find(Boolean) ?? null;
  const at = walk(root);
  return at ? subtreeIds(at) : new Set();
}

/** Every building attached anywhere in the tree, in tree order. */
export function allBuildings(root: GoalTreeNode): { id: string; name: string }[] {
  return [...root.buildings, ...root.children.flatMap(allBuildings)];
}

/**
 * The desks working a goal (docs/goals.md "Effort steering is desks"): the headcount of every building attached at it
 * or anywhere below, and how many of those desks are seated now. The root's total is the town's desks.
 */
export function subtreeDesks(node: Pick<GoalTreeNode, "buildings" | "children">): { desks: number; inUse: number } {
  return node.children.map(subtreeDesks).reduce((a, c) => ({ desks: a.desks + c.desks, inUse: a.inUse + c.inUse }), {
    desks: node.buildings.reduce((n, b) => n + b.headcount, 0),
    inUse: node.buildings.reduce((n, b) => n + b.inUse, 0),
  });
}

/** "6 desks", "1 desk". */
export const deskWord = (n: number): string => `${n} desk${n === 1 ? "" : "s"}`;

/** One line of the tree as the editor lists it: the goal and its depth. Retired goals only when `retired`. */
export function treeRows(root: GoalTreeNode, retired: boolean, depth = 0): { node: GoalTreeNode; depth: number }[] {
  if (root.status === "retired" && !retired) return [];
  return [{ node: root, depth }, ...root.children.flatMap((c) => treeRows(c, retired, depth + 1))];
}

/**
 * The Retire dialog's picture: the open key results and attached buildings that must move (the goal's and any below
 * it), and the active siblings they may move to. Without a sibling, retiring is refused while anything must move.
 */
export function retirePlan(root: GoalTreeNode, id: string): { openKrs: TreeKr[]; buildings: { id: string; name: string }[]; siblings: GoalTreeNode[] } {
  const node = findGoal(root, id);
  if (!node) return { openKrs: [], buildings: [], siblings: [] };
  const below = (n: GoalTreeNode): GoalTreeNode[] => [n, ...n.children.flatMap(below)];
  const nodes = below(node);
  const parent = node.parentId ? findGoal(root, node.parentId) : null;
  return {
    openKrs: nodes.flatMap((n) => n.keyResults.filter((k) => !isArchived(k))),
    buildings: nodes.flatMap((n) => n.buildings),
    siblings: (parent?.children ?? []).filter((c) => c.id !== id && c.status === "active"),
  };
}

/** Goals a node may move under: any active goal outside its own subtree (a goal can't move under itself). */
export function moveTargets(root: GoalTreeNode, id: string): { node: GoalTreeNode; depth: number }[] {
  const node = findGoal(root, id);
  const mine = node ? subtreeIds(node) : new Set<string>();
  return treeRows(root, false).filter((r) => !mine.has(r.node.id) && r.node.id !== node?.parentId);
}

/** A tree node at a glance: its open key results, how many are funded and past due, and the nearest open due date. */
export function nodeGlance(node: Pick<GoalTreeNode, "keyResults">, today: string): { open: number; funded: number; late: number; nextDue: string | null } {
  const open = node.keyResults.filter((k) => !isArchived(k));
  const dues = open.map((k) => k.due).filter((d): d is string => !!d).sort();
  return { open: open.length, funded: open.filter((k) => !!k.grantId).length, late: open.filter((k) => pastDue(k, today)).length, nextDue: dues[0] ?? null };
}

/**
 * What a move or retire proposal does, in words (the card and core review-deck's goalProposalSlide say the same):
 * "<old> moves under <dest>", "<old> is retired; its open key results and attached buildings go under <dest>", or
 * "<old> is retired; nothing open hangs under it". Null for the other actions.
 */
export function proposalVerb(action: string, dest: string | null, hangs = false): { verb: string; dest: string | null } | null {
  if (action === "move") return dest ? { verb: "moves under", dest } : null;
  if (action !== "retire") return null;
  if (dest) return { verb: "is retired; its open key results and attached buildings go under", dest };
  return { verb: hangs ? "is retired, but no sibling is named for what hangs under it" : "is retired; nothing open hangs under it", dest: null };
}

/**
 * The lines a retire confirmation names: each attached building and each open key result that moves to `dest`
 * ("Town Workshop moves under Steer…"). Empty when nothing moves; a confirmation is asked only when a building does.
 */
export function retireMoves(plan: Pick<ReturnType<typeof retirePlan>, "openKrs" | "buildings">, dest: string): { buildings: string[]; krs: string[] } {
  return {
    buildings: plan.buildings.map((b) => `${b.name} moves under ${dest}`),
    krs: plan.openKrs.map((k) => `Key result "${k.text}" moves under ${dest}`),
  };
}

/** The three doors' "Captain a goal" (gr_y9bpvx197c): the goal tree opens at the root's first active goal, where Ask to captain shows. */
export const CAPTAIN_DOOR = "captain";

/**
 * The phone outline's second line for a goal (grant gr_nhayb7s9bd step 2): its captain, its open key results and its
 * open proposals, e.g. "Captain Mitchell · 2 key results · 1 proposal". Done ones are left out ("0 key results" is
 * not said: the detail shows the done fold).
 */
export function outlineMeta(node: Pick<GoalTreeNode, "owner" | "keyResults">, proposals = 0): string {
  const open = node.keyResults.filter((k) => !isArchived(k)).length;
  const parts = [`Captain ${node.owner.name}`];
  if (open) parts.push(`${open} key result${open === 1 ? "" : "s"}`);
  if (proposals) parts.push(`${proposals} proposal${proposals === 1 ? "" : "s"}`);
  return parts.join(" · ");
}

/** The outline row a key moves to (↑ ↓ Home End), or null for any other key. */
export function outlineStep(key: string, at: number, count: number): number | null {
  if (!count) return null;
  if (key === "ArrowDown") return Math.min(count - 1, at + 1);
  if (key === "ArrowUp") return Math.max(0, at - 1);
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  return null;
}

/** The "What it produced" block's count line (gr_6kangldj4t): "Last 30 days: 3 shipped, 2 grants closed, 5 key results met (1 unverified), 1.2M tokens". */
export function producedLine(p: Pick<GoalProduced, "days" | "counts">): string {
  const c = p.counts;
  const n = (k: number, one: string, many = `${one}s`) => `${k} ${k === 1 ? one : many}`;
  const met = `${n(c.keyResultsMet, "key result")} met${c.keyResultsUnverified ? ` (${c.keyResultsUnverified} unverified)` : ""}`;
  const missed = c.keyResultsMissed ? `, ${c.keyResultsMissed} missed` : "";
  return `Last ${n(p.days, "day")}: ${c.shipped} shipped, ${n(c.grantsClosed, "grant")} closed, ${met}${missed}, ${fmtTokens(c.tokens)} tokens`;
}

/** Where a shipped item links: its grant when it names one (a close_grant notice), else the report or doc it cites, else nothing. */
export function shippedLink(refs: string[]): { kind: "grant" | "doc"; id: string } | null {
  const grant = refs.find((r) => r.startsWith("gr_"));
  if (grant) return { kind: "grant", id: grant };
  const doc = refs.find((r) => r.startsWith("dc_"));
  return doc ? { kind: "doc", id: doc } : null;
}

/** The goal tree's deep link to the whole town's open proposals: `store.open({ kind: "goals", id: PROPOSALS_VIEW })`, hash `#/goals/proposals` (GoalTreePanel). */
export const PROPOSALS_VIEW = "proposals";
