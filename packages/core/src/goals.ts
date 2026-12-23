import { isJudgedKr,
  CreateGoalInput, DecideGoalProposalInput, ProposeGoalInput, ROOT_GOAL_ID, RetireGoalInput, UpdateGoalInput,
  Event, type Agent, type Building, type Goal, type GoalFunding, type GoalProposal, type KeyResult, clip, isOpenKr,
} from "@muster-town/schema";
import { answererOf } from "./chain-of-command.ts";
import { retireAsks } from "./asks.ts";
import { sendMessage } from "./domain.ts";
import { noticeAgentMeetings } from "./meetings.ts";
import { desksTotalAt, freeTokensAll, goalFunding } from "./free-tokens.ts";
import { withTickMemo } from "./tick-memo.ts";
import { AppError, badRequest, forbidden } from "./errors.ts";
import type { Actor } from "./ops.ts";
import { holderOf, townRoleId, type Holder } from "./permissions.ts";
import { fileGoalProposal, noteOnGoalProposal, type GoalProposalWords } from "./needs.ts";
import { newId, nowIso } from "./util.ts";
import type { World } from "./world.ts";

/** The root's words before the town has a goal (migration 061 and ensure()). */
const ROOT_PLACEHOLDER = "The town goal";
/** The Workshop's placeholder pillars that migration 061 seeds under every root (id, seeded words). */
const PLACEHOLDER_PILLARS: [string, string][] = [["gl_fund", "Fund"], ["gl_join", "Join"], ["gl_trust", "Trust"]];

/** A goal as GET /api/goals returns it: its path from the root, its effective owner, its children, key results and attached buildings. */
export interface GoalNode extends Goal {
  /** the effective owner (captain): this goal's, else the nearest owned ancestor's; the root always has one */
  owner: { goalId: string; userId: string; name: string };
  /** attached here: `headcount` = the building's desks (docs/goals.md "Effort steering is desks"), `inUse` = desks seated now */
  buildings: { id: string; name: string; headcount: number; inUse: number }[];
  keyResults: (KeyResult & { grantId: string | null })[];
  /** the effective exploration cap (own `exploreCapTokensPerDay` is on the goal itself; null there = inherited) and the free tokens under it */
  funding: GoalFunding;
  children: GoalNode[];
}

/** A goal's archived key results, counted (GET /api/goals): `total` counts every archived one, met and missed among them. */
export interface ArchivedKrCounts { total: number; met: number; unverified: number; missed: number }
/** A goal as GET /api/goals returns it (`publicTree`): no key result rows (GET /api/goals/:id lists them), their counts instead. */
export interface PublicGoalNode extends Omit<GoalNode, "children"> { archivedKrs: ArchivedKrCounts; children: PublicGoalNode[] }

/** The key results a goal shows as history: archived ones and judged ones (met, met unverified, missed). */
const TREE_KR_WHERE = "(archivedAt IS NOT NULL OR status IN ('met', 'met-unverified', 'missed'))";
/** How long GET /api/goals reuses its funding blocks while nothing they read changed (finance-cache.ts uses 30 s). */
export const TREE_FUNDING_TTL_MS = 15_000;
/** A proposal as the API returns it: flagged when it reaches outside the proposing building's subtree. */
export type GoalProposalView = GoalProposal & { proposedByName: string; outsideScope: boolean };


/**
 * The town goal tree (docs/goals.md, build step 1): one root (the town goal), any goal may have child goals, key results
 * are dated leaves under a goal, and every building is attached to exactly one goal. Admins (`goals.edit`) edit it
 * anywhere; a goal's owner (a human) edits, and decides and funds grants, within its subtree; managers and their forks
 * propose. History is the event log. `null` actor = system: no permission checks.
 */
export class Goals {
  constructor(private world: World) {}

  // ---- reading ----
  get(id: string): Goal | undefined { return this.world.goals.get(id); }
  require(id: string): Goal { return this.world.goals.require(id, "goal"); }
  root(): Goal { return this.require(ROOT_GOAL_ID); }

  children(id: string, opts: { retired?: boolean } = {}): Goal[] {
    return this.world.goals.where(opts.retired ? "parentId = ?" : "parentId = ? AND status = 'active'", [id], "ORDER BY position, createdAt, rowid");
  }

  /** The goal and its ancestors, the goal first, the root last. */
  ancestors(id: string): Goal[] {
    const out: Goal[] = [];
    const seen = new Set<string>();
    for (let g = this.get(id); g && !seen.has(g.id); g = g.parentId ? this.get(g.parentId) : undefined) { out.push(g); seen.add(g.id); }
    return out;
  }

  /** "Root › … › goal" texts, for briefs and errors. */
  pathText(id: string, max = 60): string {
    return this.ancestors(id).reverse().map((g) => clip(g.text, max)).join(" › ");
  }

  /** The goal and every goal under it (retired ones included: their archived key results stay theirs). */
  subtreeIds(id: string): Set<string> {
    const ids = new Set<string>([id]);
    const all = this.world.goals.all();
    for (let grew = true; grew;) {
      grew = false;
      for (const g of all) if (g.parentId && ids.has(g.parentId) && !ids.has(g.id)) { ids.add(g.id); grew = true; }
    }
    return ids;
  }

  /** The goal the building is attached to (the root when not repaired yet). */
  attachmentOf(b: Building | string): string {
    const building = typeof b === "string" ? this.world.buildings.get(b) : b;
    return (building?.goalId && this.get(building.goalId) ? building.goalId : ROOT_GOAL_ID);
  }

  /** A building's purpose: the text of the goal it is attached to (1:1 mt_n25udpflus decision 3: the stored `goal` text is no longer edited; old rows without a goal tree fall back to it). */
  purposeOf(b: Building): string {
    return this.get(this.attachmentOf(b))?.text ?? b.goal;
  }

  /** The name a building gets when none is typed: its goal's short text (at most 40 characters, cut at a word). */
  defaultName(goalId: string): string {
    const text = this.get(goalId)?.text.trim().replace(/\s+/g, " ") || "New building";
    if (text.length <= 40) return text;
    const cut = text.slice(0, 39);
    return `${(cut.lastIndexOf(" ") > 20 ? cut.slice(0, cut.lastIndexOf(" ")) : cut).replace(/[\s,;:.(-]+$/, "")}…`;
  }

  /** The building's subtree: its attachment and everything under it. */
  scopeOf(buildingId: string): Set<string> {
    return this.subtreeIds(this.attachmentOf(buildingId));
  }

  /** Every key result under the building's subtree, in tree order (open and archived). */
  keyResultsInScope(buildingId: string): KeyResult[] {
    const scope = this.scopeOf(buildingId);
    return this.world.keyResults.where("goalId IS NOT NULL", [], "ORDER BY position, rowid").filter((k) => scope.has(k.goalId!));
  }

  /** The one scope check for grants and lanes: the key result is open (not met, missed or archived) and in the building's subtree. */
  inScope(buildingId: string, krId: string): boolean {
    const kr = this.world.keyResults.get(krId);
    return !!kr && isOpenKr(kr) && !!kr.goalId && this.scopeOf(buildingId).has(kr.goalId);
  }

  // ---- owners ----
  /**
   * The effective owner of a goal: its own, else the nearest owned ancestor's. The root always has a captain (seeded
   * and repaired by `ensure()`), so this is always a user; a root without one (a town with no admin yet) throws.
   */
  ownerOf(goalId: string): { goalId: string; userId: string } {
    // the chain-of-command rule is one pure function (chain-of-command.ts); the World only supplies the goals
    const a = answererOf(goalId, (id) => this.get(id), ROOT_GOAL_ID);
    const userId = a.userId ?? this.firstAdminId();
    if (!userId) throw badRequest("The town goal has no captain: the town has no admin user yet.");
    return { goalId: a.answererGoalId, userId };
  }

  /**
   * The collective's first admin user, who captains the root when nobody else does: the earliest admin with a GitHub
   * account (on muster.town, Mitchell; a hosted collective, its founder), else the earliest admin (a fresh seed's).
   * Same rule as migration 078.
   */
  firstAdminId(): string | null {
    const row = this.world.db.prepare(
      `SELECT m.holderId AS id FROM memberships m JOIN users u ON u.id = m.holderId
        WHERE m.roleId = ? AND m.holderKind = 'user' ORDER BY (u.githubId IS NULL), m.rowid LIMIT 1`,
    ).get(townRoleId("admin")) as { id: string } | undefined;
    return row?.id ?? null;
  }

  /**
   * The root always has a captain (1:1 mt_cyd2t5ioob decision 7): a root with none gets the first admin. A root captained
   * by an admin with no GitHub account (a seeded placeholder) passes to the first admin who has one, the hosted
   * collective's founder. Idempotent; runs at boot, after seeding and when a hosted collective's founder is let in.
   */
  ensureRootCaptain(): void {
    const root = this.get(ROOT_GOAL_ID);
    if (!root) return;
    const first = this.firstAdminId();
    if (!first || root.ownerId === first) return;
    const current = root.ownerId ? this.world.users.get(root.ownerId) : null;
    if (current && (current.githubId != null || !this.world.users.get(first)?.githubId)) return;
    this.setOwner(null, root, first);
  }

  /** Does the actor (a human, as its user) own the goal or one of its ancestors? Owners are humans only for now. */
  owns(actor: Actor, goalId: string): boolean {
    if (!actor) return true;
    const h = holderOf(actor);
    if (h.kind !== "user") return false;
    return this.ancestors(goalId).some((g) => g.ownerId === h.id);
  }

  /**
   * Captain steering rights (gr_zsm1piyqyx): a human who captains the goal a building is attached to, or a goal above
   * it, steers that building like its reviewer does: decides its rollups and reports, runs 1:1s there as staff, plants
   * flags there. Agents never count, nor does the system (no actor), and never the Town Hall (its captain is the root
   * captain; admins already pass every gate). Use beside the role checks, never instead of them.
   */
  captainsBuilding(actor: Agent | Holder | null | undefined, buildingId: string | null | undefined): boolean {
    if (!actor || !buildingId) return false;
    const b = this.world.buildings.get(buildingId);
    if (!b || b.kind === "town-hall") return false;
    const h = holderOf(actor);
    if (h.kind !== "user") return false;
    return this.ancestors(this.attachmentOf(b)).some((g) => g.ownerId === h.id);
  }

  /** `goals.edit` at the goal: town-wide (admins), or as an owner of it or an ancestor. */
  canEdit(actor: Actor, goalId: string): boolean {
    if (!actor) return true;
    if (this.world.permissions.can(actor, "goals.edit")) return true;
    return this.owns(actor, goalId);
  }

  requireEdit(actor: Actor, goalId: string): void {
    if (!this.canEdit(actor, goalId)) throw forbidden("goals.edit", `Only an admin or the captain of "${clip(this.get(goalId)?.text ?? goalId, 80)}" (or a goal above it) can change it; managers propose with propose_goal.`);
  }

  /**
   * Where a Town Hall item routes (docs/goals.md "Routing"): a grant proposal or checkpoint to its goal, a goal proposal
   * to its target or parent, a rollup to the building's attachment, a captain request to its goal; the item goes to that
   * goal's owner.
   */
  route(item: { grantId?: string; proposalId?: string; buildingId?: string; goalId?: string }): { goalId: string; userId: string } {
    let goalId: string = ROOT_GOAL_ID;
    if (item.goalId && this.get(item.goalId)) goalId = item.goalId;
    else if (item.grantId) {
      const g = this.world.grants.get(item.grantId);
      goalId = (g?.goalId && this.get(g.goalId) ? g.goalId : null) ?? (g ? this.attachmentOf(g.buildingId) : ROOT_GOAL_ID);
    } else if (item.proposalId) {
      const p = this.world.goalProposals.get(item.proposalId);
      goalId = (p && this.nodeOfProposal(p)) ?? ROOT_GOAL_ID;
    } else if (item.buildingId) goalId = this.attachmentOf(item.buildingId);
    return this.ownerOf(goalId);
  }

  // ---- the tree ----
  /** The whole tree from the root (retired goals left out unless asked), with every archived key result row: for in-process readers (the review deck, the Planner's `plan`). */
  tree(opts: { retired?: boolean } = {}): GoalNode {
    // goals keep no open key results (docs/how-work-gets-done.md §4): only the archived ones of their grants, as history
    const krs = new Map<string, KeyResult[]>();
    for (const k of this.world.keyResults.where(`goalId IS NOT NULL AND ${TREE_KR_WHERE}`, [], "ORDER BY position, rowid")) krs.set(k.goalId!, [...(krs.get(k.goalId!) ?? []), k]);
    const free = freeTokensAll(this.world);
    return this.buildTree(opts, (g) => ({ keyResults: krs.get(g.id) ?? [], funding: goalFunding(this.world, g.id, free.get(g.id)) }));
  }

  /**
   * GET /api/goals (gr_nomgfeu5md): the tree as `tree()` but with no key result rows, only each goal's archived counts
   * (`archivedKrs`), so the body stays flat as grants close (it was 610 KB, 94% archived key results, findings
   * dc_akb6jkp4px). A goal's rows come from GET /api/goals/:id when the panel opens it. The funding blocks (the costly
   * part: free tokens under every goal) are cached while the rows they read hold (`fundingStamp`) and for at most
   * TREE_FUNDING_TTL_MS, the way the Bank's reads are (finance-cache.ts): a running session's bookings show within it.
   */
  publicTree(opts: { retired?: boolean } = {}, now = new Date()): PublicGoalNode {
    const counts = new Map<string, ArchivedKrCounts>();
    const rows = this.world.db.prepare(`SELECT goalId, status, COUNT(*) AS n FROM key_results WHERE goalId IS NOT NULL AND ${TREE_KR_WHERE} GROUP BY goalId, status`).all() as { goalId: string; status: string; n: number }[];
    for (const r of rows) {
      const c = counts.get(r.goalId) ?? { total: 0, met: 0, unverified: 0, missed: 0 };
      c.total += r.n;
      if (r.status === "met") c.met += r.n; else if (r.status === "met-unverified") c.unverified += r.n; else if (r.status === "missed") c.missed += r.n;
      counts.set(r.goalId, c);
    }
    const funding = this.fundingAll(now);
    return this.buildTree(opts, (g) => ({
      keyResults: [], archivedKrs: counts.get(g.id) ?? { total: 0, met: 0, unverified: 0, missed: 0 },
      funding: funding.get(g.id) ?? goalFunding(this.world, g.id, undefined, now),
    })) as PublicGoalNode;
  }

  /** funding computations run (misses), for tests */
  fundingComputed = 0;
  private fundingCache: { stamp: string; at: number; day: number; v: Map<string, GoalFunding> } | null = null;

  /** What the funding blocks read, besides the clock and running bookings: the goals' own settings, the buildings' attachments and desks, the grants' statuses, the open reservations and the town's pricing. */
  private fundingStamp(): string {
    const r = this.world.db.prepare(`SELECT
      (SELECT group_concat(id || ':' || IFNULL(goalId, '') || ':' || headcount, ',') FROM buildings) AS buildings,
      (SELECT group_concat(s, ',') FROM (SELECT status || '=' || COUNT(*) || '/' || MAX(rowid) AS s FROM grants GROUP BY status)) AS grants,
      (SELECT COUNT(*) || ':' || COUNT(closedAt) || ':' || IFNULL(MAX(rowid), 0) FROM bank_reservations) AS reservations`).get() as Record<string, string | null>;
    return `${r.buildings}|${r.grants}|${r.reservations}|${JSON.stringify(this.world.town.get())}|${JSON.stringify(this.world.goals.all())}`;
  }

  /** Every goal's funding block (retired ones too), from the cache while its stamp holds and `now` is within the TTL and the same UTC day. */
  private fundingAll(now: Date): Map<string, GoalFunding> {
    const stamp = this.fundingStamp(), t = now.getTime(), day = Math.floor(t / 86_400_000), c = this.fundingCache;
    if (c && c.stamp === stamp && c.day === day && Math.abs(t - c.at) < TREE_FUNDING_TTL_MS) return c.v;
    const v = withTickMemo(this.world.db, () => {
      const free = freeTokensAll(this.world, now);
      return new Map(this.world.goals.all().map((g) => [g.id, goalFunding(this.world, g.id, free.get(g.id), now)] as const));
    });
    this.fundingComputed++;
    this.fundingCache = { stamp, at: t, day, v };
    return v;
  }

  private buildTree<X extends { keyResults: KeyResult[]; funding: GoalFunding }>(opts: { retired?: boolean }, extra: (g: Goal) => X): GoalNode {
    const goals = this.world.goals.all();
    const byParent = new Map<string, Goal[]>();
    for (const g of goals) {
      if (!g.parentId || (!opts.retired && g.status === "retired")) continue;
      byParent.set(g.parentId, [...(byParent.get(g.parentId) ?? []), g]);
    }
    // desks are the steer (docs/goals.md "Effort steering is desks"): each building's headcount and the desks seated now
    const attached = new Map<string, GoalNode["buildings"]>();
    for (const b of this.world.buildings.all()) {
      const at = this.attachmentOf(b);
      attached.set(at, [...(attached.get(at) ?? []), { id: b.id, name: b.name, headcount: b.headcount, inUse: Math.min(b.headcount, this.world.layout.deskCount(b.id)) }]);
    }
    const names = new Map<string, string>();
    const ownerName = (id: string) => {
      if (!names.has(id)) names.set(id, this.world.users.get(id)?.name ?? id);
      return names.get(id)!;
    };
    const byId = new Map(goals.map((g) => [g.id, g]));
    const rootOwner = this.ownerOf(ROOT_GOAL_ID);
    const node = (g: Goal): GoalNode => {
      const a = answererOf(g.id, (id) => byId.get(id), ROOT_GOAL_ID);
      const owner = a.userId ? { goalId: a.answererGoalId, userId: a.userId } : rootOwner;
      const kids = (byParent.get(g.id) ?? []).sort((a, b) => a.position - b.position || a.createdAt.localeCompare(b.createdAt));
      return { ...g, owner: { ...owner, name: ownerName(owner.userId) }, buildings: attached.get(g.id) ?? [], ...extra(g), children: kids.map((c) => node(c)) };
    };
    return node(this.root());
  }

  // ---- editing (admins, or the owner within their subtree) ----
  create(actor: Actor, input: CreateGoalInput): Goal {
    const inp = CreateGoalInput.parse(input);
    const parent = this.requireActive(inp.parentId);
    this.requireEdit(actor, parent.id);
    this.requireSources(inp.sourceDocIds);
    const last = this.world.goals.first("parentId = ?", [parent.id], "ORDER BY position DESC");
    const now = nowIso();
    const by = actor ? holderOf(actor).id : null;
    const g = this.world.goals.upsert({
      id: newId("gl"), parentId: parent.id, position: inp.position ?? (last ? last.position + 1 : 0), text: inp.text, ownerId: null, status: "active",
      retiredAt: null, retiredBy: null, retiredNote: "", createdBy: by, editedBy: null, sourceDocIds: inp.sourceDocIds, exploreCapTokensPerDay: null, explore: null, exploreChunkTokens: null, desksTotal: null, createdAt: now, updatedAt: now,
    });
    this.event("goal.created", actor, `Goal added under "${clip(parent.text, 60)}": ${g.text}`, { goalId: g.id, parentId: parent.id, text: g.text });
    return g;
  }

  /**
   * Set a goal's own owner (its captain; null = inherited) and post `goal.owned`. The callers check who may: `update`
   * (goals.edit on the goal above) and an accepted captain request (captain.ts, the node's current captain or an admin).
   */
  setOwner(actor: Actor, g: Goal, ownerId: string | null): Goal {
    if (ownerId && !this.world.users.get(ownerId)) throw badRequest(`Captains are humans: ${ownerId} is not a user id.`);
    const next = this.world.goals.upsert({ ...g, ownerId, editedBy: actor ? holderOf(actor).id : null, updatedAt: nowIso() });
    const name = ownerId ? this.world.users.get(ownerId)!.name : "(inherited)";
    this.event("goal.owned", actor, `${name} captains "${clip(next.text, 80)}"`, { goalId: g.id, ownerId, fromOwnerId: g.ownerId });
    return next;
  }

  /** Words, order, a move (parentId) or the owner (ownerId: a user; set by an admin or the owner of a goal above it). */
  update(actor: Actor, id: string, input: UpdateGoalInput): Goal {
    const inp = UpdateGoalInput.parse(input);
    const g = this.requireActive(id);
    const by = actor ? holderOf(actor).id : null;
    let next = g;
    if (inp.text !== undefined || inp.position !== undefined || inp.sourceDocIds !== undefined) {
      this.requireEdit(actor, g.id);
      if (inp.sourceDocIds) this.requireSources(inp.sourceDocIds);
      next = this.world.goals.upsert({ ...next, ...(inp.text !== undefined && { text: inp.text }), ...(inp.position !== undefined && { position: inp.position }), ...(inp.sourceDocIds !== undefined && { sourceDocIds: inp.sourceDocIds }), editedBy: by, updatedAt: nowIso() });
      // the root is the town goal
      if (g.id === ROOT_GOAL_ID && inp.text !== undefined) this.world.town.set({ goal: inp.text });
      this.event("goal.edited", actor, `Goal edited: ${next.text}`, { goalId: g.id, text: next.text, fromText: g.text, position: next.position });
    }
    if (inp.parentId !== undefined && inp.parentId !== g.parentId) next = this.move(actor, next, inp.parentId);
    if (inp.ownerId !== undefined && inp.ownerId !== g.ownerId) {
      // owners set owners below them: the goal above must be theirs. The root has none above it: only a town-wide admin
      // names its captain (1:1 mt_cyd2t5ioob decision 6: Mitchell captains the root); the root always has one (decision 7)
      if (g.id === ROOT_GOAL_ID) {
        if (actor && !this.world.permissions.can(actor, "goals.edit")) throw forbidden("goals.edit", "Only a town admin names the root's captain.");
        if (!inp.ownerId) throw badRequest("The town goal always has a captain: name another one instead.");
      } else this.requireEdit(actor, g.parentId!);
      next = this.setOwner(actor, next, inp.ownerId);
    }
    // the exploration cap the buildings under it inherit (docs/how-work-gets-done.md §8): a human funder's with goals.edit
    // here (an admin or the goal's owner); a manager agent can't change its own exploration
    if (inp.exploreCapTokensPerDay !== undefined && inp.exploreCapTokensPerDay !== g.exploreCapTokensPerDay) {
      this.requireEdit(actor, g.id);
      if (actor && !this.world.permissions.can(actor, "building.fund") && !this.owns(actor, g.id)) throw forbidden("building.fund", "Only a human funder (an admin or the goal's captain) can set an exploration cap.");
      next = this.world.goals.upsert({ ...next, exploreCapTokensPerDay: inp.exploreCapTokensPerDay, editedBy: by, updatedAt: nowIso() });
      const v = inp.exploreCapTokensPerDay;
      this.event("goal.edited", actor, `Exploration cap on "${clip(next.text, 80)}": ${v === null ? "inherited" : `${v.toLocaleString("en-US")} tokens/day`}`,
        { goalId: g.id, exploreCapTokensPerDay: v, fromExploreCapTokensPerDay: g.exploreCapTokensPerDay });
    }
    // the explore rule (docs/how-work-gets-done.md §3): on/off and the chunk, set where the cap is (same funders)
    for (const key of ["explore", "exploreChunkTokens"] as const) {
      const v = inp[key];
      if (v === undefined || v === g[key]) continue;
      this.requireEdit(actor, g.id);
      if (actor && !this.world.permissions.can(actor, "building.fund") && !this.owns(actor, g.id)) throw forbidden("building.fund", "Only a human funder (an admin or the goal's captain) can set the explore rule.");
      next = this.world.goals.upsert({ ...next, [key]: v, editedBy: by, updatedAt: nowIso() });
      const what = key === "explore" ? `Exploration ${v === null ? "inherited" : v ? "on" : "off"}` : `Exploration chunk ${v === null ? "inherited" : `${(v as number).toLocaleString("en-US")} tokens`}`;
      this.event("goal.edited", actor, `${what} on "${clip(next.text, 80)}"`, { goalId: g.id, [key]: v, [`from${key[0].toUpperCase()}${key.slice(1)}`]: g[key] });
    }
    // desks per subtree (1:1 mt_a6wb51enia, gr_yu6qw3j9x5): the same funders as the cap; a captain tightens the total in
    // force above but never exceeds it (an admin may, though the smaller one above still binds). Setting it below the
    // desks there now is allowed: it only blocks further raises (requireDesksFit).
    if (inp.desksTotal !== undefined && inp.desksTotal !== g.desksTotal) {
      this.requireEdit(actor, g.id);
      const admin = !actor || this.world.permissions.can(actor, "building.fund");
      if (!admin && !this.owns(actor, g.id)) throw forbidden("building.fund", "Only a human funder (an admin or the goal's captain) can set a desk total.");
      const above = g.parentId ? desksTotalAt(this.world.goals, g.parentId) : null;
      if (!admin && inp.desksTotal !== null && above && inp.desksTotal > above.total) {
        throw badRequest(`"${clip(this.get(above.goalId)?.text ?? above.goalId, 80)}" sets a desk total of ${above.total}; a goal under it can't have more (ask its captain to raise it).`);
      }
      next = this.world.goals.upsert({ ...next, desksTotal: inp.desksTotal, editedBy: by, updatedAt: nowIso() });
      const v = inp.desksTotal;
      this.event("goal.edited", actor, `Desk total on "${clip(next.text, 80)}": ${v === null ? "none" : `${v} desks`}`, { goalId: g.id, desksTotal: v, fromDesksTotal: g.desksTotal });
    }
    if (next === g) throw badRequest("Nothing to change: give text, position, parentId, ownerId, sourceDocIds, exploreCapTokensPerDay, explore, exploreChunkTokens or desksTotal.");
    return next;
  }

  private move(actor: Actor, g: Goal, parentId: string): Goal {
    if (g.id === ROOT_GOAL_ID) throw badRequest("The root can't move.");
    const parent = this.requireActive(parentId);
    if (this.subtreeIds(g.id).has(parent.id)) throw badRequest("A goal can't move under itself or one of its own children.");
    this.requireEdit(actor, g.parentId!);
    this.requireEdit(actor, parent.id);
    const last = this.world.goals.first("parentId = ?", [parent.id], "ORDER BY position DESC");
    const next = this.world.goals.upsert({ ...g, parentId: parent.id, position: last ? last.position + 1 : 0, editedBy: actor ? holderOf(actor).id : null, updatedAt: nowIso() });
    this.event("goal.moved", actor, `Goal moved under "${clip(parent.text, 60)}": ${g.text}`, { goalId: g.id, parentId: parent.id, fromParentId: g.parentId });
    return next;
  }

  /**
   * Retire a goal (and everything under it). Its open key results (with their grants) and the buildings attached under it
   * move to `moveTo`, a sibling; with any of them left and no sibling picked, it is refused, so nothing is orphaned.
   */
  /** What retiring a goal moves: the open key results and the buildings attached anywhere in its subtree. */
  retireImpact(id: string): { open: KeyResult[]; attached: Building[] } {
    const sub = this.subtreeIds(id);
    return {
      open: this.world.keyResults.where("goalId IS NOT NULL").filter((k) => sub.has(k.goalId!) && isOpenKr(k)),
      attached: this.world.buildings.all().filter((b) => sub.has(this.attachmentOf(b))),
    };
  }

  retire(actor: Actor, id: string, input: RetireGoalInput = {}): Goal {
    const inp = RetireGoalInput.parse(input);
    const g = this.requireActive(id);
    if (g.id === ROOT_GOAL_ID) throw badRequest("The root can't be retired.");
    this.requireEdit(actor, g.id);
    const sub = this.subtreeIds(g.id);
    const { open, attached } = this.retireImpact(g.id);
    let to: Goal | undefined;
    if (inp.moveTo) {
      to = this.requireActive(inp.moveTo);
      if (to.parentId !== g.parentId || to.id === g.id) throw badRequest(`${inp.moveTo} is not a sibling of the goal being retired: pick one under "${clip(this.get(g.parentId!)?.text ?? "", 60)}".`);
      this.requireEdit(actor, to.id);
      // the buildings move onto the sibling: one building per goal holds there too
      const labs = attached.filter((b) => b.kind === "lab");
      if (labs.length > 1) throw new AppError("conflict", `Retiring "${clip(g.text, 80)}" would put ${labs.length} buildings (${labs.map((b) => b.name).join(", ")}) on "${clip(to.text, 80)}": one building per goal. Attach all but one elsewhere first.`);
      if (labs.length) this.requireGoalFree(to.id, labs[0].id);
    } else if (open.length || attached.length) {
      throw new AppError("conflict", `Retiring "${clip(g.text, 80)}" would orphan ${[open.length && `${open.length} open key result${open.length === 1 ? "" : "s"} (${open.map((k) => k.id).join(", ")})`, attached.length && `${attached.length} attached building${attached.length === 1 ? "" : "s"} (${attached.map((b) => b.name).join(", ")})`].filter(Boolean).join(" and ")}: pick a sibling to move them to (moveTo), or move or close them first.`);
    }
    const by = actor ? holderOf(actor).id : null;
    const now = nowIso();
    return this.world.transaction(() => {
      for (const k of open) {
        this.placeKr(k, to!.id, now);
        this.world.events.append({ type: "kr.updated", agentId: actor?.id ?? null, buildingId: this.world.krBuildingId(k), text: `Key result moved to "${clip(to!.text, 60)}": ${k.text}`, payload: { keyResultId: k.id, status: k.status, from: k.status, goalId: to!.id, fromGoalId: k.goalId, by: by ?? "system", edited: false } });
      }
      for (const b of attached) this.setAttachment(actor, b, to!.id);
      for (const gid of sub) {
        const x = this.world.goals.get(gid);
        if (x && x.status === "active") this.world.goals.upsert({ ...x, status: "retired", retiredAt: now, retiredBy: by, retiredNote: inp.note, updatedAt: now });
      }
      this.event("goal.retired", actor, `Goal retired: ${g.text}`, { goalId: g.id, moveTo: to?.id ?? null, movedKeyResults: open.map((k) => k.id), movedBuildings: attached.map((b) => b.id), note: inp.note });
      return this.require(g.id);
    });
  }

  /**
   * The desk totals (1:1 mt_a6wb51enia, gr_yu6qw3j9x5): would the building (null = a new one) with `headcount` desks,
   * attached at `goalId`, put any goal on that path over its `desksTotal`? Every total on the path is checked (a larger
   * one higher up covers more buildings). 409 naming the goal and its total. A rule of the tree, not a permission:
   * admins and the system are held too. Call it only when desks grow (a raise, a new building, a move in).
   */
  requireDesksFit(buildingId: string | null, goalId: string, headcount: number): void {
    const buildings = this.world.buildings.all();
    for (const g of this.ancestors(goalId)) {
      if (g.desksTotal == null) continue;
      const under = this.subtreeIds(g.id);
      const others = buildings.filter((b) => b.id !== buildingId && under.has(this.attachmentOf(b))).reduce((s, b) => s + b.headcount, 0);
      if (others + headcount > g.desksTotal) {
        const name = buildingId ? this.world.buildings.get(buildingId)?.name ?? buildingId : "a new building";
        throw new AppError("conflict", `Desk total reached: "${clip(g.text, 80)}" (${g.id}) allows ${g.desksTotal} desks under it and has ${others} elsewhere, so ${name} can have at most ${Math.max(0, g.desksTotal - others)}, not ${headcount}. Lower another building's desks there or ask that goal's captain to raise its total.`);
      }
    }
  }

  /** Attach a building to a goal (its one attachment; never unset): `goals.edit` on both the old and the new goal. */
  attach(actor: Actor, buildingId: string, goalId: string): Building {
    const b = this.world.buildings.require(buildingId, "building");
    if (!goalId) throw badRequest("A building is always attached to a goal: pick one.");
    const to = this.requireActive(goalId);
    if (b.goalId === to.id) return b;
    if (actor) {
      // a human; the building's own manager agent can't move it
      if (holderOf(actor).kind !== "user") throw forbidden("goals.edit", "Only a human attaches a building to a goal; propose it instead.");
      this.requireEdit(actor, this.attachmentOf(b));
      this.requireEdit(actor, to.id);
    }
    // one building per goal (labs only), then moving in brings its desks: the totals on the new path must hold them
    if (b.kind === "lab") this.requireGoalFree(to.id, b.id);
    this.requireDesksFit(b.id, to.id, b.headcount);
    return this.setAttachment(actor, b, to.id);
  }

  private setAttachment(actor: Actor, b: Building, goalId: string): Building {
    const next = this.world.buildings.upsert({ ...b, goalId });
    this.world.events.append({
      type: "goal.attached", agentId: actor?.id ?? null, buildingId: b.id, text: `${b.name} attached to "${clip(this.get(goalId)?.text ?? goalId, 80)}"`,
      payload: { goalId, fromGoalId: b.goalId ?? null, by: actor ? holderOf(actor).id : "system" },
    });
    this.world.grantDesk.syncBlocked(b.id);
    return next;
  }

  // ---- one building per goal (docs/goals.md "One building per goal"; 1:1 mt_msnjkpgwdb decision 13) ----
  /** The lab attached directly at the goal, oldest first (labs only: the Town Hall is not a work building). */
  buildingOn(goalId: string, exceptBuildingId?: string): Building | undefined {
    return this.world.buildings.where("goalId = ? AND kind = 'lab'", [goalId], "ORDER BY createdAt, rowid").find((b) => b.id !== exceptBuildingId);
  }

  /**
   * The nearest building up the chain: the lab on the goal itself, else on the nearest goal above it; undefined when
   * the chain has none. It owns the goal and everything under it (a parent building has no authority over a child
   * building: nesting is legal). The one shared lookup: a visitor's registration and adopt read it.
   */
  nearestBuilding(goalId: string): Building | undefined {
    for (const g of this.ancestors(goalId)) {
      const b = this.buildingOn(g.id);
      if (b) return b;
    }
    return undefined;
  }

  /**
   * One building per goal: 409 when a lab already sits directly on `goalId` (createBuilding, attach, adopt, retire's
   * move, and import through createBuilding). Nesting stays legal (a building on a goal under another building's goal,
   * UI / UX under Steer). The root is exempt: it is where a building with no goal picked lands (seeds, imports, tests).
   */
  requireGoalFree(goalId: string, exceptBuildingId?: string): void {
    if (goalId === ROOT_GOAL_ID) return;
    const b = this.buildingOn(goalId, exceptBuildingId);
    if (b) throw new AppError("conflict", `${b.name} (${b.id}) already works on "${clip(this.get(goalId)?.text ?? goalId, 80)}": one building per goal. Register a visitor there, or attach to a goal under it (nesting is allowed).`);
  }

  // ---- proposals (managers and their forks; a human accepts or cuts) ----
  /** `propose_goal`: a change to the tree for a human to accept or cut. A newer one on the same target supersedes the older. */
  propose(actor: Actor, input: ProposeGoalInput): GoalProposalView {
    const inp = ProposeGoalInput.parse(input);
    const by = actor ? holderOf(actor) : { kind: "user" as const, id: "system" };
    // the Planner (a Town Hall resident) proposes for no building (docs/goals.md "The planning agent")
    const planner = this.world.reorgs.isPlanner(actor);
    const buildingId = planner ? null : inp.buildingId ?? (actor && "homeBuildingId" in actor ? actor.homeBuildingId ?? null : null);
    if (buildingId) this.world.buildings.require(buildingId, "building");
    if (inp.reorgId) {
      const c = this.world.goalChanges.get(inp.reorgId);
      if (!c) throw badRequest(`${inp.reorgId} is not a "Change this goal" (gc_…).`);
      if (c.status === "decided") throw badRequest(`Change ${c.id} is already decided; propose without reorgId.`);
    }
    // managers and their forks propose for their building; humans may too
    if (actor && by.kind !== "user" && !planner) {
      const b = buildingId ? this.world.buildings.get(buildingId) : undefined;
      const manager = this.world.permissions.managerOfFork(actor)?.id ?? actor.id;
      if (!b || b.managerAgentId !== manager) throw forbidden("building.manage", "Only a building's manager (or its fork) proposes goal changes for it.");
    }
    const fields: Record<string, string> = {};
    if (inp.text) fields.text = inp.text;
    if (inp.howToCheck) fields.howToCheck = inp.howToCheck;
    if (inp.due) fields.due = inp.due;
    const kr = inp.targetId ? this.world.keyResults.get(inp.targetId) : undefined;
    switch (inp.action) {
      case "add-goal":
        if (!inp.parentId || !inp.text) throw badRequest("add-goal needs parentId (the goal it goes under) and text.");
        this.requireActive(inp.parentId);
        break;
      case "add-kr":
        throw badRequest("Key results belong to grants now (docs/how-work-gets-done.md §4): propose a grant with its own keyResults (propose_grant).");
      case "edit":
        if (!inp.targetId || !Object.keys(fields).length) throw badRequest("edit needs targetId (a goal or key result) and the new text (and for a key result howToCheck or due).");
        if (!kr) this.requireActive(inp.targetId);
        break;
      case "move":
        if (!inp.targetId || !inp.parentId) throw badRequest("move needs targetId (a goal or key result) and parentId (where it goes).");
        if (!kr) this.requireActive(inp.targetId);
        this.requireActive(inp.parentId);
        break;
      case "retire":
        if (!inp.targetId || kr) throw badRequest("retire needs targetId (a goal); a sibling to move its open key results to goes in parentId.");
        this.requireActive(inp.targetId);
        break;
      case "promote":
        if (!kr) throw badRequest("promote needs targetId (a key result to turn into a goal).");
        break;
    }
    const now = nowIso();
    // 1:1 mt_dwsxo7oms8 decision 4: the proposal is an entry on the proposer's thread and its need follows; both or neither
    const p = this.world.transaction(() => {
      const p = this.world.goalProposals.upsert({
        id: newId("gp"), action: inp.action, targetId: inp.targetId ?? null, parentId: inp.parentId ?? null, fields, why: inp.why, proposedBy: by.id,
        buildingId, reorgId: inp.reorgId ?? null, sourceDocIds: inp.sourceDocIds, status: "open", decidedBy: null, decidedAt: null, note: "", resultId: null, foldedInto: null, createdAt: now,
      });
      if (inp.targetId) {
        for (const old of this.world.goalProposals.where("status = 'open' AND action = ? AND targetId = ? AND buildingId IS ? AND id != ?", [inp.action, inp.targetId, buildingId, p.id])) {
          this.world.goalProposals.upsert({ ...old, status: "superseded", decidedAt: now });
          retireAsks(this.world, "goalProposal", old.id, `Superseded by the newer goal proposal ${p.id}.`);
        }
      }
      fileGoalProposal(this.world, p, this.proposalWords(p, actor, planner));
      return p;
    });
    const view = this.proposalView(p);
    this.world.events.append({ type: "goal.proposal", agentId: actor?.id ?? null, buildingId, text: `Goal proposal (${p.action}): ${clip(fields.text ?? this.targetText(p), 100)}`, payload: { proposalId: p.id, action: p.action, status: p.status, outsideScope: view.outsideScope } });
    return view;
  }

  /** A proposal's words for its thread entry and need (needs.ts `fileGoalProposal`). `actor` null: the boot repair, which reads the proposer back. */
  proposalWords(p: GoalProposal, actor: Actor | null = null, planner = false): GoalProposalWords {
    const kr = p.targetId ? this.world.keyResults.get(p.targetId) : undefined;
    const subject = p.action === "add-goal" ? p.fields.text ?? "" : this.targetText(p);
    const parent = p.parentId ? this.get(p.parentId)?.text ?? p.parentId : null;
    const agent = actor ?? this.world.agents.get(p.proposedBy) ?? null;
    const b = p.buildingId ? this.world.buildings.get(p.buildingId) : undefined;
    const authorKind: GoalProposalWords["authorKind"] = !agent || holderOf(agent).kind === "user" ? "human"
      : planner || !b ? "manager" : b.managerAgentId === agent.id ? "manager" : "fork";
    return { subject, subjectKind: kr || p.action === "promote" ? "key result" : "goal", parent, proposedByName: this.world.nameOf(p.proposedBy), authorKind };
  }

  listProposals(opts: { status?: GoalProposal["status"]; buildingId?: string } = {}): GoalProposalView[] {
    const where = [opts.status && "status = ?", opts.buildingId && "buildingId = ?"].filter(Boolean).join(" AND ") || "1 = 1";
    const params = [opts.status, opts.buildingId].filter((x): x is string => !!x);
    return this.world.goalProposals.where(where, params, "ORDER BY createdAt, rowid").map((p) => this.proposalView(p));
  }

  /** Accept (with optional edited words) or cut a proposal: a human with `goals.edit` where it lands. Cutting tells the proposer. */
  decideProposal(actor: Actor, id: string, input: DecideGoalProposalInput): GoalProposalView {
    const inp = DecideGoalProposalInput.parse(input);
    const p = this.world.goalProposals.require(id, "goal proposal");
    if (p.status !== "open") throw new AppError("conflict", `This proposal is already ${p.status}.`);
    if (actor && holderOf(actor).kind !== "user") throw forbidden("goals.edit", "Only a human accepts or cuts a goal proposal.");
    const node = this.nodeOfProposal(p);
    if (node) this.requireEdit(actor, node);
    const by = actor ? holderOf(actor).id : "system";
    // the words the human changed when accepting (the Planner's `plan` reads them back as "edited and accepted")
    const edits: Record<string, string> = { ...(inp.text && { text: inp.text }), ...(inp.howToCheck && { howToCheck: inp.howToCheck }), ...(inp.due && { due: inp.due }) };
    const edited = inp.action === "accept" && Object.entries(edits).some(([k, v]) => p.fields[k] !== v);
    const next = this.world.transaction(() => {
      let resultId: string | null = null;
      if (inp.action === "accept") resultId = this.apply(actor, p, { ...p.fields, ...edits });
      return this.world.goalProposals.upsert({ ...p, status: inp.action === "accept" ? "accepted" : "cut", decidedBy: by, decidedAt: nowIso(), note: inp.note, resultId });
    });
    this.world.events.append({ type: "goal.proposal", agentId: actor?.id ?? null, buildingId: p.buildingId, text: `Goal proposal ${next.status}: ${clip(p.fields.text ?? this.targetText(p), 100)}`, payload: { proposalId: p.id, action: p.action, status: next.status, resultId: next.resultId, ...(edited && { edited: true, acceptedFields: { ...p.fields, ...edits } }) } });
    // the human's decision answers the need on the thread (with the card they saw) and retires its ask (decision 4)
    const words = inp.action === "accept" ? (inp.text || inp.howToCheck || inp.due ? "Edit and accept" : "Accept") : "Cut";
    retireAsks(this.world, "goalProposal", p.id, `${words}: goal proposal ${p.id} ${next.status}${inp.note ? `. ${inp.note}` : "."}`, actor ? holderOf(actor).id : false);
    if (this.world.agents.get(p.proposedBy)) {
      sendMessage(this.world, { kind: "system", fromId: by, fromKind: actor ? holderOf(actor).kind : "system", toId: p.proposedBy, body: `Your goal proposal ${p.id} (${p.action}: ${clip(p.fields.text ?? this.targetText(p), 120)}) was ${next.status}${inp.note ? `: ${inp.note}` : "."}` });
      // a proposer in a live meeting (the Planner in its 1:1) hears it there at once, not only in its inbox afterwards
      noticeAgentMeetings(this.world, p.proposedBy, `${this.world.nameOf(by)} decided goal proposal ${p.id} (${p.action}: "${clip(inp.text || p.fields.text || this.targetText(p), 100)}"): ${words}${inp.note ? `, note: ${inp.note}` : ""}. ${next.resultId ? `Result: ${next.resultId}.` : "Nothing changed in the goal tree."}`);
    }
    this.toFolded(p, by.startsWith("us_") ? "human" : "code", by, `${this.world.nameOf(by)} decided goal proposal ${p.id}, which this one was folded into: ${words}${inp.note ? `. ${inp.note}` : "."}`);
    return this.proposalView(next);
  }

  // ---- the proposer's own moves (verb `plan`, 1:1 mt_8vinx8akae): withdraw, rewrite, fold; never accept or cut ----
  /** Who may take back, rewrite or fold a proposal: its proposer, or the manager (or a fork) of the building it was filed for. */
  private mayManage(actor: Agent, p: GoalProposal): boolean {
    return p.proposedBy === actor.id || (!!p.buildingId && this.world.permissions.can(actor, "building.manage", p.buildingId));
  }

  private ownOpen(actor: Agent, id: string, verb: string): GoalProposal {
    const p = this.world.goalProposals.require(id, "goal proposal");
    if (p.status !== "open") throw new AppError("conflict", `${verb}: goal proposal ${id} is already ${p.status}.`);
    if (!this.mayManage(actor, p)) {
      const b = p.buildingId ? this.world.buildings.get(p.buildingId) : undefined;
      throw forbidden("building.manage", `${verb}: goal proposal ${id} was proposed by ${this.world.nameOf(p.proposedBy)}${b ? ` for ${b.name} (${b.id}); only its manager ${verb}s it` : `; only its proposer ${verb}s it`}. A human decides it in the decision queue.`);
    }
    return p;
  }

  /** A line on the thread of every proposal folded into `p` (its decision or withdrawal reaches them too). */
  private toFolded(p: GoalProposal, authorKind: "human" | "code" | "manager", authorId: string, note: string): void {
    for (const f of this.world.goalProposals.where("status = 'folded' AND foldedInto = ?", [p.id], "ORDER BY createdAt, rowid")) {
      noteOnGoalProposal(this.world, f, { authorKind, authorId, note, moved: { kind: "goal-proposal-survivor", proposalId: f.id, into: p.id } });
    }
  }

  /** The proposer takes back its own open proposal: status withdrawn with the note, its ask retired and its need answered. */
  withdrawProposal(actor: Agent, id: string, note: string): GoalProposalView {
    const p = this.ownOpen(actor, id, "withdraw");
    if (!note.trim()) throw badRequest("withdraw: say why in note.");
    const reason = `Withdrawn by ${actor.name}: ${clip(note, 400)}`;
    const next = this.world.transaction(() => {
      const next = this.world.goalProposals.upsert({ ...p, status: "withdrawn", decidedBy: actor.id, decidedAt: nowIso(), note });
      retireAsks(this.world, "goalProposal", p.id, reason);
      this.toFolded(p, "manager", actor.id, `Goal proposal ${p.id}, which this one was folded into, was withdrawn by ${actor.name}: ${clip(note, 300)}`);
      return next;
    });
    this.world.events.append({ type: "goal.proposal", agentId: actor.id, buildingId: p.buildingId, text: `Goal proposal withdrawn: ${clip(p.fields.text ?? this.targetText(p), 100)}`, payload: { proposalId: p.id, action: p.action, status: "withdrawn", note } });
    return this.proposalView(next);
  }

  /**
   * The proposer writes its open proposal's words and why again whole: the card the human saw leaves the queue, and a new
   * entry and need carry the new words (the old ones stay on the thread, quoted under "Was"). Its manager (the Secretary
   * for the Town Hall's) renders the new need; the town writes no card.
   */
  rewriteProposal(actor: Agent, id: string, input: { text?: string; why: string }): GoalProposalView {
    const p = this.ownOpen(actor, id, "rewrite");
    if (input.text && p.action !== "add-goal" && p.action !== "edit" && p.action !== "promote") throw badRequest(`rewrite: a ${p.action} proposal has no words to change; give only why.`);
    const fields = input.text ? { ...p.fields, text: input.text } : p.fields;
    if (fields.text === p.fields.text && input.why === p.why) throw badRequest(`rewrite: ${id} already says that.`);
    const was = [p.fields.text ? `Words: ${p.fields.text}` : "", `Why: ${p.why || "not given"}`].filter(Boolean).join("\n");
    const rev = this.world.events.list({ types: ["goal.proposal"], limit: 5000 }).filter((e) => e.payload.proposalId === p.id && e.payload.rewritten === true).length + 1;
    const next = this.world.transaction(() => {
      const next = this.world.goalProposals.upsert({ ...p, fields, why: input.why });
      retireAsks(this.world, "goalProposal", p.id, `Rewritten by ${actor.name}: the card is written again from the new words.`);
      fileGoalProposal(this.world, next, this.proposalWords(next, null, this.world.reorgs.isPlanner(this.world.agents.get(next.proposedBy) ?? null)), { rev, was, by: actor.id });
      return next;
    });
    this.world.events.append({ type: "goal.proposal", agentId: actor.id, buildingId: p.buildingId, text: `Goal proposal rewritten: ${clip(fields.text ?? this.targetText(p), 100)}`, payload: { proposalId: p.id, action: p.action, status: "open", rewritten: true, was: { fields: p.fields, why: p.why } } });
    return this.proposalView(next);
  }

  /**
   * Fold a duplicate open proposal into another on the same target or the same parent: status folded with `foldedInto`,
   * its ask retired and its need answered with the note, a line on the survivor's thread; the human's decision on the
   * survivor is written on the folded one's thread (`toFolded`). The Planner folds across proposers; anyone else only
   * proposals it may manage.
   */
  foldProposal(actor: Agent, id: string, into: string, note: string): GoalProposalView {
    if (id === into) throw badRequest(`fold: ${id} can't fold into itself.`);
    const planner = this.world.reorgs.isPlanner(actor);
    const p = planner ? this.world.goalProposals.require(id, "goal proposal") : this.ownOpen(actor, id, "fold");
    const s = planner ? this.world.goalProposals.require(into, "goal proposal") : this.ownOpen(actor, into, "fold");
    for (const x of [p, s]) if (x.status !== "open") throw new AppError("conflict", `fold: goal proposal ${x.id} is already ${x.status}.`);
    if (!(p.targetId ? p.targetId === s.targetId : p.parentId && p.parentId === s.parentId)) throw badRequest(`fold: ${id} and ${into} are not about the same goal: fold only a duplicate on the same target, or under the same parent.`);
    const reason = `Folded into goal proposal ${s.id} ("${clip(s.fields.text ?? this.targetText(s), 80)}") by ${actor.name}: ${clip(note, 300)}`;
    const next = this.world.transaction(() => {
      const next = this.world.goalProposals.upsert({ ...p, status: "folded", foldedInto: s.id, decidedBy: actor.id, decidedAt: nowIso(), note });
      retireAsks(this.world, "goalProposal", p.id, reason);
      noteOnGoalProposal(this.world, s, { authorKind: "manager", authorId: actor.id, note: `Goal proposal ${p.id} ("${clip(p.fields.text ?? this.targetText(p), 80)}") was folded into this one by ${actor.name}: ${clip(note, 300)}`, moved: { kind: "goal-proposal-folded", proposalId: p.id, into: s.id } });
      // proposals folded into this one follow it to the survivor
      for (const f of this.world.goalProposals.where("status = 'folded' AND foldedInto = ?", [p.id], "ORDER BY createdAt, rowid")) this.world.goalProposals.upsert({ ...f, foldedInto: s.id });
      return next;
    });
    this.world.events.append({ type: "goal.proposal", agentId: actor.id, buildingId: p.buildingId, text: `Goal proposal folded into ${s.id}: ${clip(p.fields.text ?? this.targetText(p), 100)}`, payload: { proposalId: p.id, action: p.action, status: "folded", into: s.id, note } });
    return this.proposalView(next);
  }

  /** Make the change an accepted proposal describes (as the deciding human); returns the goal or key result it made or changed. */
  private apply(actor: Actor, p: GoalProposal, f: Record<string, string>): string {
    const kr = p.targetId ? this.world.keyResults.get(p.targetId) : undefined;
    const sources = p.sourceDocIds.filter((d) => { const doc = this.world.docs.get(d); return doc && doc.state !== "draft"; });
    switch (p.action) {
      case "add-goal": return this.create(actor, { parentId: p.parentId!, text: f.text, sourceDocIds: sources }).id;
      case "add-kr": throw badRequest("Key results belong to grants now (docs/how-work-gets-done.md §4): cut this proposal; its building proposes a grant with the key result instead.");
      case "edit":
        if (kr) return this.world.grantDesk.updateKeyResult(null, kr.id, { ...(f.text && { text: f.text }), ...(f.howToCheck && { howToCheck: f.howToCheck }), ...(f.due && { due: f.due }) }).id;
        return this.update(actor, p.targetId!, { text: f.text }).id;
      case "move":
        if (kr) return this.moveKr(actor, kr, p.parentId!).id;
        return this.update(actor, p.targetId!, { parentId: p.parentId! }).id;
      case "retire": return this.retire(actor, p.targetId!, { moveTo: p.parentId ?? undefined }).id;
      case "promote": {
        if (!kr) throw badRequest(`${p.targetId} is not a key result.`);
        const g = this.create(actor, { parentId: kr.goalId ?? ROOT_GOAL_ID, text: f.text ?? kr.text, sourceDocIds: sources });
        this.moveKr(actor, kr, g.id);
        return g.id;
      }
    }
  }

  /**
   * Put a key result under a goal. A key result's goalId is a copy of its grant's, written only with the grant: so its
   * grant moves, and every key result of that grant with it. One written before grants carried them moves alone.
   */
  private placeKr(kr: KeyResult, goalId: string, now: string): KeyResult {
    const g = kr.grantId ? this.world.grants.get(kr.grantId) : undefined;
    if (!g) return this.world.keyResults.upsert({ ...kr, goalId, updatedAt: now });
    if (g.goalId !== goalId) this.world.grants.upsert({ ...g, goalId, updatedAt: now });
    for (const k of this.world.keyResults.where("grantId = ?", [g.id])) if (k.goalId !== goalId) this.world.keyResults.upsert({ ...k, goalId, updatedAt: now });
    return this.world.keyResults.require(kr.id, "key result");
  }

  /** Move a key result under another goal (its grant and the grant's other key results go with it). */
  moveKr(actor: Actor, kr: KeyResult, goalId: string): KeyResult {
    const to = this.requireActive(goalId);
    if (kr.goalId) this.requireEdit(actor, kr.goalId);
    this.requireEdit(actor, to.id);
    const next = this.placeKr(kr, to.id, nowIso());
    this.world.events.append({ type: "kr.updated", agentId: actor?.id ?? null, buildingId: this.world.krBuildingId(kr), text: `Key result moved to "${clip(to.text, 60)}": ${kr.text}`, payload: { keyResultId: kr.id, status: kr.status, from: kr.status, goalId: to.id, fromGoalId: kr.goalId, by: actor ? holderOf(actor).id : "system", edited: false } });
    return next;
  }

  // ---- history (GET /api/goals/:id/history, for agents: the event log is the audit trail; the web shows none since mt_n25udpflus decision 5) ----
  /**
   * A goal's history, newest first: its own goal.* events, its key results' kr.* events, buildings attached to or moved
   * off it, and goal proposals that name it. No audit table: these are the event log's rows.
   */
  history(goalId: string, limit = 100): Event[] {
    this.require(goalId);
    const krIds = this.world.keyResults.where("goalId = ?", [goalId]).map((k) => k.id);
    const proposalIds = this.world.goalProposals.where("targetId = ? OR parentId = ?", [goalId, goalId]).map((p) => p.id);
    const inList = (n: number) => n ? `IN (${Array(n).fill("?").join(",")})` : "IN (NULL)";
    const rows = this.world.db.prepare(
      `SELECT * FROM events WHERE ((type LIKE 'goal.%' OR type = 'bank.pool') AND (json_extract(payload, '$.goalId') = ? OR json_extract(payload, '$.fromGoalId') = ? OR json_extract(payload, '$.parentId') = ?))
        OR (type LIKE 'kr.%' AND (json_extract(payload, '$.keyResultId') ${inList(krIds.length)} OR json_extract(payload, '$.goalId') = ? OR json_extract(payload, '$.fromGoalId') = ?))
        OR (type = 'goal.proposal' AND json_extract(payload, '$.proposalId') ${inList(proposalIds.length)})
       ORDER BY id DESC LIMIT ${Math.min(Math.max(limit, 1), 500)}`,
    ).all(goalId, goalId, goalId, ...krIds, goalId, goalId, ...proposalIds) as Record<string, unknown>[];
    return rows.map((r) => Event.parse({ ...r, payload: JSON.parse(String(r.payload ?? "{}")) }));
  }

  // ---- boot ----
  /** Boot repair (idempotent): the root exists and has a captain, and every building is attached (a null attachment goes to the root). */
  ensure(): void {
    if (!this.get(ROOT_GOAL_ID)) {
      const now = nowIso();
      this.world.goals.upsert({ id: ROOT_GOAL_ID, parentId: null, position: 0, text: this.world.town.get().goal || ROOT_PLACEHOLDER, ownerId: null, status: "active", retiredAt: null, retiredBy: null, retiredNote: "", createdBy: null, editedBy: null, sourceDocIds: [], exploreCapTokensPerDay: null, explore: null, exploreChunkTokens: null, desksTotal: null, createdAt: now, updatedAt: now });
    }
    for (const b of this.world.buildings.where("goalId IS NULL OR goalId NOT IN (SELECT id FROM goals)")) this.world.buildings.upsert({ ...b, goalId: ROOT_GOAL_ID });
    this.ensureRootCaptain();
  }

  /**
   * The root carries the town goal: migration 061 runs before a fresh seed writes it, so a new collective's root reads
   * the placeholder "The town goal"; the seed calls this to give it the town's goal (a hosted collective: the Start form's).
   * Only the placeholder is replaced: a root anyone has worded stays.
   */
  ensureRootText(): void {
    const root = this.get(ROOT_GOAL_ID);
    const goal = this.world.town.get().goal.trim();
    if (!root || !goal || root.text !== ROOT_PLACEHOLDER || root.editedBy) return;
    this.world.goals.upsert({ ...root, text: goal.slice(0, 300), updatedAt: nowIso() });
  }

  /**
   * A hosted collective's tree is its founder's (gr_5ltmbf3a2f): migration 061 seeds the Workshop's placeholder pillars
   * (Fund, Join, Trust) into every database, so a hosted World deletes each one nobody has touched: still its seeded
   * words, no captain, never edited, and nothing hangs on it (no child goal, building, key result, grant, proposal,
   * goal change, captain request, earmarked Bank input or exploration claim). Idempotent; seedDefaults runs it on every
   * boot of a hosted World (hub.open sets `hosted` first), never on the Workshop. Returns the ids it dropped.
   */
  dropPlaceholderPillars(): string[] {
    const db = this.world.db;
    const refs: [string, string][] = [
      ["goals", "parentId"], ["buildings", "goalId"], ["key_results", "goalId"], ["grants", "goalId"],
      ["goal_proposals", "targetId"], ["goal_proposals", "parentId"], ["goal_changes", "goalId"],
      ["goal_captain_requests", "goalId"], ["bank_inputs", "goalId"], ["bank_reservations", "goalId"],
    ];
    const dropped: string[] = [];
    for (const [id, text] of PLACEHOLDER_PILLARS) {
      const g = this.get(id);
      if (!g || g.parentId !== ROOT_GOAL_ID || g.text !== text || g.ownerId || g.editedBy) continue;
      if (refs.some(([t, c]) => db.prepare(`SELECT 1 FROM ${t} WHERE ${c} = ? LIMIT 1`).get(id))) continue;
      this.world.goals.delete(id);
      dropped.push(id);
    }
    return dropped;
  }

  // ---- helpers ----
  private requireActive(id: string): Goal {
    const g = this.require(id);
    if (g.status !== "active") throw badRequest(`Goal ${id} is retired.`);
    return g;
  }

  /** The goal a proposal lands on: its target (a key result's goal), else its parent; `goals.edit` there decides it. */
  nodeOfProposal(p: GoalProposal): string | null {
    if (p.targetId) {
      const kr = this.world.keyResults.get(p.targetId);
      if (kr) return kr.goalId ?? null;
      if (this.get(p.targetId)) return p.targetId;
    }
    return p.parentId && this.get(p.parentId) ? p.parentId : null;
  }

  private proposalView(p: GoalProposal): GoalProposalView {
    const node = this.nodeOfProposal(p);
    const scope = p.buildingId ? this.scopeOf(p.buildingId) : null;
    const outside = !!scope && ([node, p.parentId].filter((x): x is string => !!x).some((x) => !scope.has(x)));
    return { ...p, proposedByName: this.world.nameOf(p.proposedBy), outsideScope: outside };
  }

  private targetText(p: GoalProposal): string {
    const t = p.targetId ? this.world.keyResults.get(p.targetId)?.text ?? this.get(p.targetId)?.text : undefined;
    return t ?? p.targetId ?? "";
  }

  private requireSources(ids: string[]): void {
    for (const id of ids) {
      const d = this.world.docs.get(id);
      if (!d || d.state === "draft") throw badRequest(`Source ${id} is not a published document (meeting notes or a report).`);
    }
  }

  private event(type: "goal.created" | "goal.edited" | "goal.moved" | "goal.retired" | "goal.owned", actor: Actor, text: string, payload: Record<string, unknown>): void {
    this.world.events.append({ type, agentId: actor?.id ?? null, buildingId: null, text, payload: { ...payload, by: actor ? holderOf(actor).id : "system" } });
  }
}

