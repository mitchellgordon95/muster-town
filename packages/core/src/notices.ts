/**
 * Notices (docs/legible-delegation.md §8, build step 5): a state change with nothing to do, stored as a row of
 * `notices` (migration 102) and listed newest first (`GET /api/notices`, and the latest 20 beside the asks in the Town
 * Hall in-tray). Written in code where the change happens: a grant's close (one `shipped` notice per item its manager names: its
 * "What you'd see" line and picture), a funded grant closed as done (`closed-loop`: funded on, for, closed at, what it
 * bought), a key result a human marked met (`verified`), and the Secretary's runs (`slate`, `pattern`; secretary.ts).
 * `gate` is a grant's step gate: a step report whose forecast is within the ceiling (`fileForecast`, grant-forecast.ts;
 * past it the forecast is recorded on the grant and its events, and asks nothing: the hold at the ceiling is the only gate). Nothing here asks or decides anything.
 */
import { grantName, NoticeKind, Notice, ROOT_GOAL_ID, type FeedNotice, type Assignment, type Grant, type KeyResult } from "@muster-town/schema";
import { badRequest } from "./errors.ts";
import { utcDate } from "./time.ts";
import { newId, nowIso } from "./util.ts";
import type { World } from "./world.ts";

const fmt = (n: number) => n.toLocaleString("en-US");
const oneLine = (s: string, max = 400) => { const t = s.replace(/\s+/g, " ").trim(); return t.length > max ? `${t.slice(0, max - 1)}…` : t; };
const MEDIA = /^\/api\/media\/(mf_[a-z0-9]+)(?:\.[a-z0-9]+)?$/;
/** A picture's media id when it is an upload (`/api/media/mf_….png`), else its src as given; null when none. */
const pictureOf = (src: string | undefined) => (src ? MEDIA.exec(src)?.[1] ?? src : null);

/** File a notice and log `notice.filed`. */
export function fileNotice(world: World, n: Omit<Notice, "id" | "createdAt"> & { createdAt?: string }): Notice {
  const notice = world.notices.upsert(Notice.parse({ ...n, id: newId("nt"), createdAt: n.createdAt ?? nowIso() }));
  world.events.append({ type: "notice.filed", buildingId: notice.buildingId, text: `Notice (${notice.kind}): ${oneLine(notice.title, 140)}`, payload: { noticeId: notice.id, kind: notice.kind, refs: notice.refs } });
  return notice;
}

/**
 * The SQL that keeps a goal's notices: those filed on the goal or any goal below it (gr_6kangldj4t step 1); on the
 * root, also the ones filed on no goal (the Town Hall's slate and pattern notes hang there).
 */
export function goalNoticeWhere(world: World, goalId: string): { sql: string; args: unknown[] } {
  const ids = [...world.goalTree.subtreeIds(goalId)];
  const sql = `goalId IN (${ids.map(() => "?").join(", ")})`;
  return goalId === ROOT_GOAL_ID ? { sql: `(${sql} OR goalId IS NULL)`, args: ids } : { sql, args: ids };
}

/**
 * A shipped notice whose grant has a closed-loop card (gr_p875127exg step 2): the card already lists it, so the
 * unfiltered feed shows the grant once. The card's grant is its only ref; a shipped notice names it among its refs. Only
 * a card on the same goal and building folds it, so a goal or building filter never hides an item whose card it drops.
 */
const FOLDED = `NOT (kind = 'shipped' AND EXISTS (SELECT 1 FROM notices c WHERE c.kind = 'closed-loop' AND c.goalId IS notices.goalId AND c.buildingId IS notices.buildingId AND notices.refs LIKE '%"' || json_extract(c.refs, '$[0]') || '"%'))`;

/**
 * `GET /api/notices`: newest first, filtered by building, goal (with its whole subtree) and kind; at most `limit`
 * (default 50, at most 200). With no kind filter a closed grant shows once: its shipped notices leave the list and sit
 * in its closed-loop card as `items`, each with its picture (gr_p875127exg step 2). Kind = shipped lists them one by one.
 */
export function listNotices(world: World, f: { building?: string; goal?: string; kind?: string; limit?: number } = {}): FeedNotice[] {
  const where: string[] = [];
  const args: unknown[] = [];
  if (f.building) { where.push("buildingId = ?"); args.push(f.building); }
  if (f.goal) { const g = goalNoticeWhere(world, f.goal); where.push(g.sql); args.push(...g.args); }
  if (f.kind) {
    const k = NoticeKind.safeParse(f.kind);
    if (!k.success) throw badRequest(`kind: one of ${NoticeKind.options.join(", ")}.`);
    where.push("kind = ?"); args.push(k.data);
  } else where.push(FOLDED);
  const limit = Math.min(200, Math.max(1, Math.floor(f.limit ?? 50)));
  const rows = world.notices.where(where.join(" AND "), args, `ORDER BY createdAt DESC, rowid DESC LIMIT ${limit}`).map(readableNotice);
  return f.kind ? rows : rows.map((n) => withItems(world, n));
}

/** A closed-loop card with the shipped notices it folds (same grant, goal and building; FOLDED), oldest first, each with its picture; any other notice as it is. */
function withItems(world: World, n: Notice): FeedNotice {
  const grant = n.kind === "closed-loop" ? n.refs[0] : undefined;
  if (!grant) return n;
  const items = world.notices.where("kind = 'shipped' AND refs LIKE ? AND goalId IS ? AND buildingId IS ?", [`%"${grant}"%`, n.goalId, n.buildingId], "ORDER BY createdAt, rowid").map(readableNotice);
  return items.length ? { ...n, items: items.map((it) => ({ id: it.id, title: it.title, body: it.body, picture: it.picture })) } : n;
}

/**
 * A gate's title (gr_p875127exg step 1): the grant's name first, then the step and the spend; "projected" only when it
 * differs from what is spent (the last step's projection is its spend).
 */
export function gateTitle(name: string, done: number, steps: number, spent: number, ceiling: number, projected: number): string {
  return `${name}: step ${done} of ${steps} done, ${fmt(spent)} of ${fmt(ceiling)} spent${projected !== spent ? `, projected ${fmt(projected)}` : ""}`;
}

/** The line under a human's request closed: what the request's task was (a `requestDone` notice's body). */
const TASK_PREFIX = "Task: ";

const OLD_GATE = /^Step (\d+) of (\d+) landed: ([\d,]+) of ([\d,]+) spent, projected ([\d,]+)$/;
const OLD_GATE_BODY = /^"(.+?)"(?:: ([\s\S]*))?$/;
const num = (s: string) => Number(s.replace(/,/g, ""));

/**
 * A notice as the feed reads it (pure; gr_p875127exg step 1). Notices filed before that step read as outcomes too:
 * an old gate ("Step 2 of 3 landed: …" with the grant's name quoted in its body) gets the grant's name in its title and
 * the report's title as its body; an old request close ("Done: <task>", the report's title as body) gets the report's
 * title as its title and the task below. Anything else, and anything already in the new form, comes back as it was.
 */
export function readableNotice(n: Notice): Notice {
  if (n.kind === "gate") {
    const t = OLD_GATE.exec(n.title);
    const b = t ? OLD_GATE_BODY.exec(n.body) : null;
    if (!t || !b) return n;
    return { ...n, title: gateTitle(b[1], num(t[1]), num(t[2]), num(t[3]), num(t[4]), num(t[5])), body: b[2] ?? "" };
  }
  if (n.kind === "shipped" && n.title.startsWith("Done: ") && n.body.trim()) {
    return { ...n, title: oneLine(n.body, 200), body: `${TASK_PREFIX}${n.title.slice("Done: ".length)}` };
  }
  return n;
}

/** Notices about one id (a grant, a key result) of one kind. */
const noticesOn = (world: World, kind: Notice["kind"], id: string) => world.notices.where("kind = ? AND refs LIKE ?", [kind, `%"${id}"%`]);

const goalOfBuilding = (world: World, id: string | null) => (id ? world.buildings.get(id)?.goalId ?? null : null);

/**
 * A human's own request (a pocket job: a flag, a meeting, a tell) whose last report just closed it: the close is their
 * notice: the report's title, with "Task: <the assignment's title>" below it, and the report and the human's source behind it. A fork and a manager can't
 * `tell` a human, so this is the only way they hear it landed. One caller per way a report is settled: by the town at
 * submit (`submit_report`, verdict stop), by its manager's review (approve or stop), or by the town merging the PR its
 * last report parked on (`closeMerged`, waits.ts). Files nothing while the job still
 * has open work (another assignment of the same source, a parked continuation, a flag not yet decided), and nothing
 * when this report already has a shipped notice. Null when nothing was filed.
 */
export function requestDone(world: World, report: { id: string; title: string }, a: Pick<Assignment, "title" | "buildingId" | "lane" | "sourceId" | "grantId">): Notice | null {
  if (a.lane !== "directed" || !a.sourceId || a.grantId) return null;
  if (noticesOn(world, "shipped", report.id).length) return null;
  const open = world.assignments.count("buildingId = ? AND sourceId = ? AND lane = 'directed' AND status IN ('pending', 'active')", [a.buildingId, a.sourceId]);
  if (open) return null;
  const source = world.docs.get(a.sourceId);
  if (source?.type === "flag" && source.decision === "pending") return null;
  return fileNotice(world, {
    kind: "shipped", buildingId: a.buildingId, goalId: goalOfBuilding(world, a.buildingId), title: oneLine(report.title, 200),
    body: `${TASK_PREFIX}${oneLine(a.title, 200)}`, picture: null, refs: [report.id, a.sourceId],
  });
}

/** What a grant shipped, as its manager says it when closing (`close_grant` shipped): a title, what a human would see, an optional picture. */
export interface ShippedItem { title: string; whatYoudSee: string; picture?: string | null }

/**
 * What a closed grant shipped, one `shipped` notice per item (refs: the grant). Plan dc_uwx045472m step 7: shipped
 * notices come from the close, not from a rollup. Filed once per grant: a second close call adds none.
 */
export function shippedAtClose(world: World, g: Grant, items: ShippedItem[]): Notice[] {
  if (!items.length || noticesOn(world, "shipped", g.id).length) return [];
  const goalId = g.goalId ?? goalOfBuilding(world, g.buildingId);
  return items.map((it) => fileNotice(world, {
    kind: "shipped", buildingId: g.buildingId, goalId, title: oneLine(it.title, 200), body: oneLine(it.whatYoudSee), picture: pictureOf(it.picture ?? undefined), refs: [g.id],
  }));
}

/**
 * A funded grant closed as done: "You funded this on <date> for <N>. It closed <date> at <M>. Here is what it bought",
 * then what it shipped (its `shipped` notices, filed at the close) with their "what you'd see" lines; the first picture.
 * One per grant: called again it rewrites the same notice.
 */
export function closedLoopNotice(world: World, g: Grant, spentTokens: number): Notice | null {
  if (!g.fundedAt || g.status !== "closed" || g.outcome !== "done") return null;
  const items = noticesOn(world, "shipped", g.id);
  const bought = items.length ? items.map((it) => `- ${oneLine(it.title, 160)}: ${oneLine(it.body, 300)}`).join("\n") : "Its manager named nothing shipped at the close; its thread (the grant page) has each step's report.";
  const body = `You funded this on ${utcDate(g.fundedAt)} for ${fmt(g.grantTokens ?? 0)} tokens. It closed ${utcDate(g.closedAt ?? nowIso())} at ${fmt(spentTokens)}. Here is what it bought:\n\n${bought}`;
  const fields = { kind: "closed-loop" as const, buildingId: g.buildingId, goalId: g.goalId ?? goalOfBuilding(world, g.buildingId), title: grantName(g), body, picture: items.find((it) => it.picture)?.picture ?? null, refs: [g.id] };
  const had = noticesOn(world, "closed-loop", g.id)[0];
  if (had) return world.notices.upsert({ ...had, ...fields });
  return fileNotice(world, fields);
}

/** A key result a human (or a passed check) verified met: its text, who and the note. */
export function verifiedNotice(world: World, kr: KeyResult, by: string): Notice {
  return fileNotice(world, {
    kind: "verified", buildingId: world.krBuildingId(kr), goalId: kr.goalId, title: oneLine(kr.text, 200),
    body: `${by} verified it met${kr.statusNote ? `: ${oneLine(kr.statusNote, 300)}` : "."}${kr.howToCheck ? `\n\nHow to check: ${oneLine(kr.howToCheck, 300)}` : ""}`,
    picture: null, refs: [kr.id, ...(kr.grantId ? [kr.grantId] : [])],
  });
}
