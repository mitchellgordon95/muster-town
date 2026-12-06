import { isGone, Doc, QUEUE_ORDER, type Agent, type Ask, type Assignment, type AssignmentQueue, type Building, type AccessRequestView, type CaptainRequestView, type GrantView, type LaneFields, type Message, type Origin, type ReviewDecision, type ScheduleView, type WaitFor } from "@muster-town/schema";
import { AppError } from "./errors.ts";
import { answerEntry, appendEntry, flagJobId, openJob, openManagerEntries, type Entry } from "./jobs.ts";
import { unrenderedNeeds } from "./needs.ts";
import { DIRECTED, meetingHadHuman, resolveLane, type Lane } from "./lanes.ts";
import type { Holder } from "./permissions.ts";
import { humanOrigin, meetingOrigin, sourceOrigin } from "./origin.ts";
import { describeWait } from "./waits.ts";
import { requestDone } from "./notices.ts";
import { extractSection, firstLine, newId, nowIso, truncate } from "./util.ts";
import type { World } from "./world.ts";
import type { BlockedBuilding } from "./grants.ts";
import { pendingAccessCount, pendingAccessRequests } from "./access.ts";
import { pendingCaptainCount, pendingCaptainRequests } from "./captain.ts";
import { askedRetainerCount, pendingRetainers } from "./retainers.ts";
import { rankedAsks } from "./asks.ts";

/** Doc as shown in lists (board, search). */
export interface DocSummary {
  id: string; type: Doc["type"]; state: Doc["state"]; title: string; author: string; authorId: string;
  buildingId: string | null; createdAt: string; updatedAt: string;
  verdict?: Doc["verdict"]; decision?: Doc["decision"]; requestStatus?: Doc["requestStatus"]; excerpt: string;
}

export function summarizeDoc(world: World, d: Doc): DocSummary {
  return {
    id: d.id, type: d.type, state: d.state, title: d.title, author: world.nameOf(d.authorId), authorId: d.authorId,
    buildingId: d.buildingId, createdAt: d.createdAt, updatedAt: d.updatedAt,
    ...(d.verdict ? { verdict: d.verdict } : {}), ...(d.decision ? { decision: d.decision } : {}),
    ...(d.requestStatus ? { requestStatus: d.requestStatus } : {}),
    excerpt: truncate(d.body.replace(/\s+/g, " ").trim(), 200),
  };
}

/** Insert a new doc (fills id/timestamps/defaults) and append `doc.created`. */
export function createDoc(world: World, fields: Omit<Partial<Doc>, "id" | "createdAt" | "updatedAt"> & Pick<Doc, "type" | "title" | "body" | "authorId" | "authorKind"> & { id?: string; createdAt?: string }, eventText?: string): Doc {
  const ts = nowIso();
  const doc = world.docs.upsert(Doc.parse({ state: "draft", ...fields, id: fields.id ?? newId("dc"), createdAt: fields.createdAt ?? ts, updatedAt: fields.createdAt ?? ts }));
  const agentId = doc.authorKind === "agent" ? doc.authorId : null;
  world.events.append({ type: "doc.created", agentId, buildingId: doc.buildingId, text: eventText ?? `${world.nameOf(doc.authorId)} wrote ${doc.type} "${doc.title}"`, payload: { docId: doc.id, docType: doc.type, state: doc.state } });
  // the town's standing pages get their town pin as they are published (design dc_8194l8soj4 §4)
  world.skills.seed(doc);
  return doc;
}

/** Patch a doc (bumps updatedAt). */
export function updateDoc(world: World, id: string, patch: Partial<Doc>): Doc {
  return world.docs.patch(id, { ...patch, updatedAt: nowIso() });
}

/** Whether `holder` may see the doc: drafts are private to their author. */
export function canSeeDoc(holder: Holder, d: Doc): boolean {
  return d.state !== "draft" || d.authorId === holder.id;
}

/**
 * A new pending assignment. `lane` (goal-directed budgets) is validated by `resolveLane`; left out, a continuation
 * (`fromAssignmentId`, or the assignment behind `fromReportId`) inherits its lane, else it is directed. `laneOverride`
 * skips the validation (system-made work such as the checkpoint assignment).
 */
export function createAssignment(world: World, a: { agentId: string; title: string; description: string; createdBy: Holder | { kind: "system"; id: string }; fromReportId?: string | null; fromMeetingId?: string | null; fromAssignmentId?: string | null; buildingId?: string; front?: boolean; waitFor?: WaitFor | null; parked?: number; lane?: LaneFields; laneOverride?: Lane; origin?: Origin | null; model?: string | null; reservationId?: string | null; runCapTokens?: number | null }): Assignment {
  let agent = world.agents.require(a.agentId, "agent");
  // work routing (1:1 mt_lsyqj98z0w): work goes to a building, never to a forking manager as a worker. Callers don't
  // pick a queue: a fork's work (a park continuation, a review follow-up) and work naming a forking manager go on the
  // building queue, held by the manager until a fork takes it. Everyone else keeps it on its own queue: a manager whose
  // building has no forks (the Town Hall's Secretary), a visitor (an offer). What a forking manager itself must
  // decide (a tell, a mention, an outbox answer, a grant countered or rejected) is an in-tray row (wakes.ts), never a job.
  if (agent.forkOf) agent = world.agents.require(agent.forkOf, "agent");
  const queue: AssignmentQueue = a.agentId !== agent.id || isForkingManager(world, agent) ? "building" : "agent";
  const buildingId = a.buildingId ?? agent.homeBuildingId ?? agent.buildingId;
  if (!buildingId) throw new AppError("bad_request", `${agent.name} has no building to work in.`);
  const fromReport = a.fromReportId ? world.docs.get(a.fromReportId) : undefined;
  const fromId = a.fromAssignmentId ?? fromReport?.assignmentId ?? null;
  const from = fromId ? world.assignments.get(fromId) : undefined;
  const meeting = a.fromMeetingId ? world.meetings.get(a.fromMeetingId) : undefined;
  const lane = a.laneOverride ?? resolveLane(world, buildingId, a.createdBy, a.lane, { from, fromMeeting: !!a.fromMeetingId, humanMeetingId: meeting && meetingHadHuman(meeting) ? meeting.id : undefined });
  // wakes step 1: the human it traces to: given, else a human's own act (assign, decision, flag, 1:1), else what it continues
  const origin = a.origin !== undefined ? a.origin
    : a.createdBy.kind === "user" ? humanOrigin(a.createdBy.id, a.fromMeetingId ?? a.fromReportId ?? null)
    : fromReport?.authorKind === "user" ? humanOrigin(fromReport.authorId, fromReport.id)
    : (meeting && meetingOrigin(meeting)) ?? from?.origin
    // directed work traces to the human source it cites (meeting, tell, human doc, notes), at the source's own time
    ?? (lane.lane === "directed" && lane.sourceId ? sourceOrigin(world, lane.sourceId) : null);
  const ts = nowIso();
  const id = newId("as");
  const assignment = world.assignments.upsert({
    id, agentId: agent.id, buildingId, title: a.title, description: a.description, status: "pending",
    createdBy: a.createdBy.id, createdByKind: a.createdBy.kind === "system" ? "user" : a.createdBy.kind,
    fromMeetingId: a.fromMeetingId ?? null, fromReportId: a.fromReportId ?? null, reportId: null,
    fromAssignmentId: a.fromAssignmentId ?? null, position: a.front ? frontPosition(world, agent.id) : Date.now(), createdAt: ts, updatedAt: ts,
    waitFor: a.waitFor ?? null, ...(a.parked ? { parked: a.parked } : {}), ...lane, heldReason: null, origin, reservationId: a.reservationId ?? null,
    // the chain is the first assignment's id: a retry, a park continuation and a review follow-up continue `from`'s
    chainId: from ? from.chainId ?? from.id : id, queue, model: a.model ?? null, grantStep: null,
    // a retry or park continuation of a capped run keeps its cap (grant gr_mcuj10tupi)
    runCapTokens: a.runCapTokens ?? from?.runCapTokens ?? null,
    // v1.4: a visitor's loop runs outside the town, so its assignments are offers it accepts (never scheduled)
    ...(agent.kind === "visitor" ? { offered: true } : {}),
  });
  // plan dc_uwx045472m step 4: the lane picks the job (a grant's ceiling, a retainer's per-run, an exploration chain's
  // chunk, a human source's pocket, else the building's own); a new chunk or pocket job is created here
  const jobId = openJob(world, assignment);
  world.events.append({ type: "assignment.created", agentId: agent.id, buildingId, text: `${assignment.offered ? "Offered to" : "New assignment for"} ${agent.name}: ${a.title}${assignment.waitFor ? ` (waits on ${describeWait(world, assignment.waitFor)})` : ""}`, payload: { assignmentId: assignment.id, jobId, chainId: assignment.chainId, queue, lane: assignment.lane, grantId: assignment.grantId, offered: !!assignment.offered, waitFor: assignment.waitFor, createdBy: a.createdBy.id, fromReportId: a.fromReportId ?? null, fromMeetingId: a.fromMeetingId ?? null, origin } });
  return assignment;
}

/** The agent's pending assignments in queue order (the scheduler runs the first). */
export function pendingQueue(world: World, agentId: string): Assignment[] {
  return world.assignments.where("agentId = ? AND status = 'pending'", [agentId], QUEUE_ORDER);
}

/** The pending assignment the scheduler runs next for this agent (offers to visitors never run; nor do waiting ones). */
export function nextPending(world: World, agentId: string): Assignment | undefined {
  return world.assignments.first(`agentId = ? AND status = 'pending' AND (offered IS NULL OR offered = 0) AND waitFor IS NULL${ownQueue(world, agentId)}`, [agentId], QUEUE_ORDER);
}

/** Building-queue work held by the manager waits for a fork; a fork runs the building-queue assignment it took. */
const ownQueue = (world: World, agentId: string) => world.agents.get(agentId)?.forkOf ? "" : " AND queue = 'agent'";

/** Manager forks: the building's queue (pending, `queue = 'building'`, not yet taken by a fork) in queue order, waiting ones included. */
export function buildingQueue(world: World, buildingId: string): Assignment[] {
  return world.assignments.where("buildingId = ? AND status = 'pending' AND queue = 'building' AND agentId IN (SELECT id FROM agents WHERE forkOf IS NULL)", [buildingId], QUEUE_ORDER);
}

/**
 * The assignment the scheduler starts next: the first runnable pending one (as `nextPending`) that `Budget.canStart`
 * lets through. Ones the lane gate holds stay pending with their `heldReason` and are skipped, so a held grant task
 * doesn't block exploration queued behind it. Undefined when nothing can start (or the agent is out of budget).
 */
export function nextStartable(world: World, agentId: string): Assignment | undefined {
  if (!world.budget.canStart(agentId)) return undefined;
  return world.assignments.where(`agentId = ? AND status = 'pending' AND (offered IS NULL OR offered = 0) AND waitFor IS NULL${ownQueue(world, agentId)}`, [agentId], QUEUE_ORDER)
    .find((a) => world.budget.canStart(agentId, a));
}

/** A position ahead of every pending assignment of the agent (except `exceptId`). */
function frontPosition(world: World, agentId: string, exceptId?: string): number {
  const row = world.db.prepare("SELECT MIN(position) AS p FROM assignments WHERE agentId = ? AND status = 'pending' AND id IS NOT ?").get(agentId, exceptId ?? null) as { p: number | null };
  return row.p === null ? Date.now() : row.p - 1;
}

/** Put a pending assignment at the front of its agent's queue. */
export function moveToFront(world: World, id: string): Assignment {
  const a = world.assignments.require(id, "assignment");
  if (a.status !== "pending") throw new AppError("conflict", `Assignment "${a.title}" is ${a.status}, not queued.`);
  const head = nextPending(world, a.agentId);
  if (head?.id === a.id) return a;
  return world.assignments.upsert({ ...a, position: frontPosition(world, a.agentId, a.id), updatedAt: nowIso() });
}

export function setAssignmentStatus(world: World, id: string, status: Assignment["status"], extra: Partial<Assignment> = {}): Assignment {
  const cur = world.assignments.require(id, "assignment");
  if (cur.status !== status && (cur.status === "done" || cur.status === "cancelled")) throw new AppError("conflict", `Assignment "${cur.title}" is already ${cur.status}.`);
  const a = world.assignments.upsert({ ...cur, ...extra, status, updatedAt: nowIso() });
  if (cur.status !== status) world.events.append({ type: "assignment.status", agentId: a.agentId, buildingId: a.buildingId, text: `Assignment "${a.title}" is ${status}`, payload: { assignmentId: id, status, from: cur.status } });
  return a;
}

/** `id` may be given (a human's tell stamps an origin via its own message id); `origin` defaults to none. */
export function sendMessage(world: World, m: Omit<Message, "id" | "createdAt" | "readAt" | "meetingId" | "docId" | "origin"> & { id?: string; meetingId?: string | null; docId?: string | null; origin?: Origin | null }): Message {
  return world.messages.upsert({ meetingId: null, docId: null, origin: null, ...m, id: m.id ?? newId("ms"), createdAt: nowIso(), readAt: null });
}

/** "Proposal for next session" section → {title, text}. */
export function extractProposal(body: string): { title: string; text: string } | null {
  const text = extractSection(body, /proposal/i);
  if (!text) return null;
  const title = firstLine(text);
  return title ? { title, text } : null;
}

const DECISION_VERB: Record<ReviewDecision, string> = { approve: "Acknowledged", continue: "Continued", redirect: "Redirected", stop: "Stopped" };

/**
 * Apply a decision to a pending report (hub semantics). Every decision acknowledges the report.
 * - approve: nothing else; no assignment.
 * - continue: next assignment from the report's Proposal section (note appended).
 * - redirect: next assignment from the note (required); the proposal is appended as context.
 * - stop: author stopped; its pending/active assignments cancelled.
 * `opts.lane` sets the next assignment's lane (as `assign`; e.g. directed with the human source); left out it inherits.
 * Shared by the `review` verb, REST, the auto policy, and meeting decisions.
 */
export function applyDecision(world: World, docId: string, decision: ReviewDecision, note: string, decider: Holder | { kind: "system"; id: string }, opts: { waitFor?: WaitFor | null; assigneeId?: string | null; lane?: LaneFields } = {}): { doc: Doc; assignment: Assignment | null } {
  note = note.trim();
  if (decision === "redirect" && !note) throw new AppError("bad_request", "Redirect needs a note: it becomes the next assignment.");
  const report = world.docs.require(docId, "doc");
  if (report.type === "flag") return decideFlag(world, report, decision, note, decider, opts);
  const doc = updateDoc(world, docId, { decision, decisionNote: note || undefined, decidedBy: decider.id, decidedAt: nowIso() });
  const author = world.agents.get(report.authorId);
  const decided = world.events.append({ type: "doc.decision", agentId: author?.id ?? null, buildingId: doc.buildingId, text: `${DECISION_VERB[decision]}: "${doc.title}"${note ? ` (${truncate(note, 80)})` : ""}`, payload: { docId, decision, note, decidedBy: decider.id } });
  // the one loop: the decision is the answer to the report's entry on its job's thread (the id the back-fill would give it)
  answerEntry(world, `en_${docId}`, decider, decision, note, { id: `en_ev${decided.id}` });
  let assignment: Assignment | null = null;
  // a human's own request whose last report this settles (by the town at submit, or its manager's approve / stop): their Done notice
  const told = () => { const done = world.assignments.first("reportId = ?", [docId]); if (done) requestDone(world, doc, done); };
  if (decision === "approve") told();
  if (!author || decision === "approve") return { doc, assignment };
  // grant B: the next plan step this report queued by itself (submit_report) waits on the review: stop and redirect cancel it
  if (decision === "stop" || decision === "redirect") {
    for (const a of world.assignments.where("fromReportId = ? AND status = 'pending' AND grantStep IS NOT NULL AND parked IS NULL", [docId])) setAssignmentStatus(world, a.id, "cancelled");
  }
  if (decision === "stop") {
    for (const a of world.assignments.where("agentId = ? AND status IN ('pending','active')", [author.id])) setAssignmentStatus(world, a.id, "cancelled");
    if (author.currentAssignmentId) world.agents.patch(author.id, { currentAssignmentId: null });
    // a gone author stays gone: stop would be the first step of a revive (docs/invariants/agent-lifecycle.md)
    if (!isGone(author)) world.setStatus(author.id, "stopped", `${author.name} was stopped after review`);
    told();
    return { doc, assignment };
  }
  // P2: a parked report (its author queued its own continuation with `resumeWhen`). Approve leaves it parked (it
  // resumes by itself); Continue resumes it now; Redirect cancels it for the note.
  const parked = world.assignments.first("fromReportId = ? AND status = 'pending' AND parked IS NOT NULL", [docId], "ORDER BY createdAt");
  if (parked && decision === "continue") {
    assignment = world.assignments.upsert({ ...parked, waitFor: opts.waitFor ?? null, description: note ? `${parked.description}\n\nManager's note: ${note}` : parked.description, updatedAt: nowIso() });
    if (author.status === "stopped") world.setStatus(author.id, "idle");
    return { doc, assignment };
  }
  if (parked) setAssignmentStatus(world, parked.id, "cancelled");
  const proposal = extractProposal(report.body);
  let title: string, description: string;
  if (decision === "continue") {
    title = proposal?.title ?? `Continue: ${report.title}`;
    description = [
      proposal ? `Proposal from your report "${report.title}":\n\n${proposal.text}` : `Continue from your report "${report.title}" (${report.id}); it had no Proposal section.`,
      ...(note ? [`Manager's note: ${note}`] : []),
    ].join("\n\n");
  } else {
    title = truncate(firstLine(note) || note, 120);
    description = [
      `Your manager redirected you after your report "${report.title}" (${report.id}):\n\n${note}`,
      ...(proposal ? [`For context, your report proposed:\n\n${proposal.text}`] : []),
    ].join("\n\n");
  }
  // a manager's own report continued or redirected: createAssignment makes the next step a fork's (building queue)
  assignment = createAssignment(world, { agentId: author.id, title, description, createdBy: decider, fromReportId: report.id, waitFor: opts.waitFor, lane: opts.lane });
  if (author.status === "stopped") world.setStatus(author.id, "idle");
  return { doc, assignment };
}

// ---- flags (town hall 2026-10-25 evening, decision 3) ----

/**
 * A human plants a flag in a building: a short note (its first line is the title) that lands in the building's in-tray
 * as a pending `flag` doc, where the manager delegates it (`applyDecision` → `decideFlag`). Needs `building.assign` on
 * that building and a human actor: agents assign work directly. Nothing else routes it (no nearest-manager logic).
 */
export function plantFlag(world: World, actor: Agent, buildingId: string, text: string): Doc {
  const building = world.buildings.require(buildingId, "building");
  if (building.kind === "town-hall") throw new AppError("bad_request", "Plant the flag in a building, not the Town Hall: it has no manager to delegate it.");
  if (actor.kind !== "human") throw new AppError("forbidden", "Only a human plants a flag; as an agent, give the work with `assign`.");
  // a captain of the building's goal (or one above) plants there too (gr_zsm1piyqyx); outside their subtree still 403
  if (!world.goalTree.captainsBuilding(actor, buildingId)) world.permissions.require(actor, "building.assign", buildingId);
  const body = text.trim();
  if (!body) throw new AppError("bad_request", "A flag needs a note: what you want done.");
  const holder = world.holderOf(actor);
  // it stands where the planter stands (dc_r40dq3znse), until the building's manager walks there and picks it up
  const flagPos = world.layout.isWalkable(actor.pos.x, actor.pos.y) ? { x: actor.pos.x, y: actor.pos.y } : undefined;
  const flag = createDoc(world, {
    type: "flag", state: "building", title: truncate(firstLine(body) || body, 120), body, decision: "pending",
    authorId: holder.id, authorKind: holder.kind, buildingId, flagPos,
  }, `${actor.name} planted a flag in ${building.name}: ${truncate(firstLine(body) || body, 80)}`);
  // plan step 5: a flag opens its own pocket job; its first entry is the human's, and the manager delegates it
  appendEntry(world, { id: `en_${flag.id}`, jobId: flagJobId(buildingId, flag.id), authorKind: "human", authorId: holder.id, level: "manager", note: flag.title, body, docId: flag.id, moved: { kind: "flag" }, createdAt: flag.createdAt });
  return flag;
}

/** The place id an agent walks to (`go`) to pick up a flag standing on the map. */
export const flagPlaceId = (docId: string) => `flag:${docId}`;

/**
 * An agent arrived on a flag's tile (`go flag:<id>`). The building's manager (any agent with building.review there) picks it up: it leaves the map (the
 * in-tray entry stays as the record) and the manager gets its text to read. Anyone else just stands by it.
 */
export function pickUpFlag(world: World, me: Agent, flag: Doc): { pickedUp: boolean; flag: { id: string; title: string; body: string; by: string; buildingId: string | null }; note?: string } {
  const view = { id: flag.id, title: flag.title, body: flag.body, by: world.nameOf(flag.authorId), buildingId: flag.buildingId };
  if (flag.pickedUpAt) return { pickedUp: false, flag: view, note: `${world.nameOf(flag.pickedUpBy ?? "")} already picked it up.` };
  // whoever decides the building's in-tray picks it up: its manager agent, or an agent holding building.review there
  if (!flag.buildingId || !world.permissions.can(me, "building.review", flag.buildingId)) {
    const b = flag.buildingId ? world.buildings.get(flag.buildingId) : undefined;
    const manager = b ? managerAgentOf(world, b) : undefined;
    return { pickedUp: false, flag: view, note: `Only ${manager ? manager.name : "the building's manager"} picks this flag up.` };
  }
  const doc = updateDoc(world, flag.id, { pickedUpAt: nowIso(), pickedUpBy: me.id });
  world.events.append({ type: "doc.updated", agentId: me.id, buildingId: doc.buildingId, text: `${me.name} picked up ${view.by}'s flag: ${truncate(doc.title, 80)}`, payload: { docId: doc.id, flagPickedUp: true } });
  return { pickedUp: true, flag: view, note: "Picked up. Now delegate it with `review` (continue or redirect with assigneeId), or approve it if nothing needs doing." };
}

/**
 * Decide a flag. approve = handled, no assignment. continue = the flag's note becomes a directed assignment verbatim;
 * redirect = the decider's note does, with the flag as context. It goes to the building queue (a fork of the manager
 * runs it); `assigneeId` names only the manager itself or a visitor homed in the building (1:1 mt_wngibcr98b decision 1:
 * no standing residents). The lane is directed in any building: a human asked for it, as with a meeting decision. stop
 * has no agent to stop.
 */
function decideFlag(world: World, flag: Doc, decision: ReviewDecision, note: string, decider: Holder | { kind: "system"; id: string }, opts: { waitFor?: WaitFor | null; assigneeId?: string | null }): { doc: Doc; assignment: Assignment | null } {
  if (decision === "stop") throw new AppError("bad_request", "A flag has no agent to stop: approve it (handled), or continue/redirect it (the building queue).");
  // an agent (the manager) walks to a flag standing on the map and picks it up before deciding it; a human decides from the in-tray
  if (decider.kind === "agent" && flag.flagPos && !flag.pickedUpAt) throw new AppError("bad_request", `Pick the flag up first: it stands on the map at (${flag.flagPos.x}, ${flag.flagPos.y}). \`go\` to ${flagPlaceId(flag.id)}, read it, then decide it.`);
  let assignee: Agent | undefined;
  if (decision !== "approve") {
    const building = world.buildings.get(flag.buildingId ?? "");
    const manager = managerAgentOf(world, building);
    if (!opts.assigneeId) {
      const visitor = visitorManagerRefusal(world, building);
      if (visitor) throw visitor;
      if (!manager) throw new AppError("bad_request", `${building?.name ?? "The building"} has no manager agent to fork: approve the flag, or name a visitor of the building (assigneeId).`);
      assignee = manager;
    } else {
      assignee = world.agents.require(opts.assigneeId, "agent");
      const home = assignee.homeBuildingId ?? assignee.buildingId;
      if (assignee.kind === "human" || home !== flag.buildingId || (assignee.id !== manager?.id && assignee.kind !== "visitor")) throw new AppError("bad_request", `${assignee.name} can't take the flag: leave assigneeId out to queue it to ${building?.name ?? "the building"} (a fork of the manager runs it), or name a visitor of the building (naming the manager queues it to the building too).`);
      if (isGone(assignee)) throw new AppError("bad_request", `${assignee.name} is ${assignee.status} and can't take the flag.`);
    }
  }
  const doc = updateDoc(world, flag.id, { decision, decisionNote: note || undefined, decidedBy: decider.id, decidedAt: nowIso() });
  const decided = world.events.append({ type: "doc.decision", agentId: assignee?.id ?? null, buildingId: doc.buildingId, text: `${DECISION_VERB[decision]} flag "${doc.title}"${assignee ? ` → ${assignee.name}` : ""}${note ? ` (${truncate(note, 80)})` : ""}`, payload: { docId: flag.id, decision, note, decidedBy: decider.id, assigneeId: assignee?.id ?? null } });
  answerEntry(world, `en_${flag.id}`, decider, decision, note, { id: `en_ev${decided.id}` });
  if (!assignee) return { doc, assignment: null };
  const by = world.nameOf(flag.authorId);
  const title = decision === "continue" ? flag.title : truncate(firstLine(note) || note, 120);
  const description = decision === "continue"
    ? `${by} planted a flag in your building (${flag.id}):\n\n${flag.body}${note ? `\n\nYour manager's note: ${note}` : ""}`
    : `Your manager ${world.nameOf(decider.id)} gave you ${by}'s flag (${flag.id}):\n\n${note}\n\nThe flag said:\n\n${flag.body}`;
  // the manager named (or not) → its building queue when it forks (createAssignment); a visitor gets an offer and a message
  const assignment = createAssignment(world, { agentId: assignee.id, title, description, createdBy: decider, fromReportId: flag.id, waitFor: opts.waitFor, laneOverride: { ...DIRECTED, sourceId: flag.id } });
  if (assignment.queue === "agent") sendMessage(world, { kind: "system", fromId: decider.id, fromKind: "system", toId: assignee.id, body: `New assignment from ${world.nameOf(decider.id)} (${by}'s flag): ${title}${opts.waitFor ? ` (starts after ${describeWait(world, opts.waitFor)})` : ""}` });
  if (assignee.status === "stopped") world.setStatus(assignee.id, "idle");
  return { doc, assignment };
}

/**
 * The building's manager agent, if it can work: the resident set as `managerAgentId` unless it is stopped, banned or
 * retired. A building with one has its in-tray worked by the manager; otherwise humans holding `building.review` do
 * (town hall 2026-10-24, decision 1a: no review-policy setting). Never the Town Hall's: its manager (the Secretary,
 * `Secretary.ensure`; the Planner where no Secretary lives) has no forks and works no in-tray: the decision queue is
 * the humans'. The Secretary's assign names itself (its own queue) and its schedules name it as takerId.
 */
export function managerAgentOf(world: World, building: Building | undefined): Agent | undefined {
  if (!building?.managerAgentId || building.kind === "town-hall") return undefined;
  const a = world.agents.get(building.managerAgentId);
  // a visitor manager (it adopted the goal, `adoptGoal`) manages only while online: offline, the building is unmanaged
  return a && a.kind !== "human" && a.status !== "stopped" && !isGone(a) && !(a.kind === "visitor" && a.status === "offline") ? a : undefined;
}

/**
 * The manager the town can fork and run sessions for: `managerAgentOf` when it is a resident. A visitor manager runs
 * its own sessions (Claude Code over MCP), so the town never forks it nor starts a session as it, and the building's
 * queue is held (1:1 mt_26vin80bpm; docs/invariants/agent-lifecycle.md invariant 10).
 */
export function forkableManagerOf(world: World, building: Building | undefined): Agent | undefined {
  const m = managerAgentOf(world, building);
  return m?.kind === "resident" ? m : undefined;
}

/**
 * Whether the agent is the forkable manager of its home building: work naming it goes on that building's queue
 * (createAssignment), what it must decide is an in-tray row (wakes.ts), and no work session ever starts as it.
 */
export function isForkingManager(world: World, agent: Agent): boolean {
  if (agent.forkOf) return false;
  return forkableManagerOf(world, world.buildings.get(agent.homeBuildingId ?? agent.buildingId ?? ""))?.id === agent.id;
}

/**
 * Boot repair (work routing step 2, idempotent): a pending row on a forking manager's own queue (left from before
 * work went to buildings: a grant answer, a park, a relayed tell) moves to its building's queue, where a fork runs it.
 * One system event (payload.queueRepair) per moved row. Returns the ids it moved.
 */
export function moveManagerRowsToBuildingQueue(world: World): string[] {
  const moved: string[] = [];
  for (const a of world.assignments.where("status = 'pending' AND queue = 'agent'", [])) {
    const agent = world.agents.get(a.agentId);
    if (!agent || !isForkingManager(world, agent)) continue;
    world.assignments.upsert({ ...a, queue: "building", updatedAt: nowIso() });
    world.events.append({ type: "system", agentId: agent.id, buildingId: a.buildingId, text: `"${a.title}" moved from ${agent.name}'s own queue to ${world.buildings.get(a.buildingId)?.name ?? a.buildingId}'s queue: work goes to the building, a fork runs it`, payload: { queueRepair: true, assignmentId: a.id, from: "agent", to: "building" } });
    moved.push(a.id);
  }
  return moved;
}

/**
 * Where work a decider gives an agent goes (a meeting decision names its line by it): a forking manager's is on its
 * building's queue (createAssignment routes it), so a fork runs it and the manager's own session stays on the in-tray
 * (1:1 mt_peubjyoo0k). Null for anyone else (a visitor, a non-forking manager, a fork).
 */
export function decisionQueue(world: World, agentId: string): { queue: "building"; building: Building; manager: Agent } | null {
  const agent = world.agents.get(agentId);
  if (!agent || !isForkingManager(world, agent)) return null;
  const building = world.buildings.require(agent.homeBuildingId ?? agent.buildingId ?? "", "building");
  return { queue: "building", building, manager: agent };
}

/** "Town Workshop queue (a fork of Pix)": how a decision line names building-queue work. */
export function queueLabel(world: World, buildingId: string, managerId: string): string {
  return `${world.buildings.get(buildingId)?.name ?? buildingId} queue (a fork of ${world.nameOf(managerId)})`;
}

/** The refusal for building-queue work in a visitor-managed building; null when its manager is not a visitor. */
export function visitorManagerRefusal(world: World, building: Building | undefined): AppError | null {
  const m = building?.managerAgentId ? world.agents.get(building.managerAgentId) : undefined;
  if (!building || m?.kind !== "visitor" || isGone(m)) return null;
  return new AppError("conflict", `${building.name}'s manager ${m.name} is a visitor: the town can't fork a visitor, so nothing goes on its building queue. Offer the work to ${m.name} by id (agentId ${m.id}) instead.`);
}

/** Who works this building's in-tray right now. */
export function intrayWorker(world: World, building: Building | undefined): "manager" | "human" {
  return managerAgentOf(world, building) ? "manager" : "human";
}

/**
 * Rollups are retired (plan dc_uwx045472m step 7): an old one still pending is closed at boot (`retireRollups`), so what
 * follows about them is history. A team-lead report was for the humans: a rollup (tagged `rollup` by `submit_report`)
 * lands in the decision queue. Routed by what the report is, not by who wrote it (town hall 2026-10-25, decision 6):
 * a manager's own work report, from an assignment it gave itself or got from a meeting, is an ordinary report in its
 * building's in-tray, which the manager decides in its next team-lead session and folds into its rollup. An unhomed
 * visitor's report (tagged `visitor`, filed under the Town Hall) is one too: the humans work it.
 */
export function isTownHallItem(world: World, doc: Doc): boolean {
  if (doc.type !== "report" || !doc.buildingId) return false;
  const b = world.buildings.get(doc.buildingId);
  if (!b) return false;
  // an unhomed visitor's report is filed under the Town Hall itself (submit_report): the humans work it
  if (doc.tags.includes("visitor")) return b.kind === "town-hall";
  return doc.tags.includes("rollup") && b.kind !== "town-hall";
}

/**
 * Boot repair (idempotent): rollups are retired (plan dc_uwx045472m step 7; Mitchell, 1:1 mt_msnjkpgwdb decision 21: "most
 * of them are rollups. in theory we're getting rid of rollups, right?"). Every rollup still pending in the Town Hall
 * queue is acknowledged by the town, with a code answer on its job's thread. What it really asked is already its own
 * ask (filed when it was submitted), and stays in the queue. Returns the ids it closed.
 */
export function retireRollups(world: World): string[] {
  const pending = world.docs.where("type = 'report' AND decision = 'pending' AND tags LIKE '%\"rollup\"%'", [], "ORDER BY createdAt, rowid");
  for (const d of pending) applyDecision(world, d.id, "approve", "Rollups are retired (1:1 mt_msnjkpgwdb decision 21): what this one asked is its own ask in the decision queue; what it reported is on the job threads.", { kind: "system", id: "system" });
  return pending.map((d) => d.id);
}

const GRANT_INTRAY_STATUSES = ["proposed", "countered", "checkpoint"] as const;

/**
 * The building's in-tray: pending reports, oldest first. For the Town Hall: every building's pending rollups and
 * checkpoint reports; for a lab: its pending work reports, the manager's own included (its rollups go to the Town Hall),
 * and the flags humans planted there (`plantFlag`).
 */
export function intrayOf(world: World, buildingId: string): Doc[] {
  const b = world.buildings.get(buildingId);
  if (b?.kind === "town-hall") {
    return world.docs.where("type = 'report' AND decision = 'pending' AND buildingId IS NOT NULL", [], "ORDER BY createdAt, rowid").filter((d) => isTownHallItem(world, d));
  }
  return world.docs.where("type IN ('report', 'flag') AND decision = 'pending' AND buildingId = ?", [buildingId], "ORDER BY createdAt, rowid").filter((d) => !isTownHallItem(world, d));
}

/** One row of a manager's queue: a pending in-tray doc (a report, a flag), or an entry with no doc that waits for the manager. */
export type QueueItem = Doc | Entry;
export const isEntry = (x: QueueItem): x is Entry => "jobId" in x;

/**
 * A building's queue for whoever works its in-tray (plan dc_uwx045472m A2: "queues are views"): the pending reports and
 * flags the code did not settle (`intrayOf`), and the unanswered entries at level manager that have no doc (a dead
 * session, a human's counter, reject, cut or missed key result, a tell, a mention, an outbox answer), and the needs on
 * its threads that no card renders yet (needs.ts). Oldest first. Not the Town Hall's: the humans' queue is the asks.
 */
export function managerQueue(world: World, buildingId: string): QueueItem[] {
  const b = world.buildings.get(buildingId);
  if (!b || b.kind === "town-hall") return b ? intrayOf(world, buildingId) : [];
  // a need no card renders yet waits for this manager too (1:1 mt_t65exni4et decision 2): rendering it with `ask` clears it
  return [...intrayOf(world, buildingId), ...openManagerEntries(world, buildingId), ...unrenderedNeeds(world, buildingId).map((n) => n.entry)].sort((x, y) => x.createdAt.localeCompare(y.createdAt));
}

/**
 * Grants a human must decide on, every building, oldest first: decision queue rows. Proposed, countered and checkpoint
 * grants. A grant closed as done is not one: its key results are met on close (town hall mt_v09cn7a8yr decision 2).
 */
export function grantsAwaitingDecision(world: World): GrantView[] {
  return world.grants.where(
    `status IN (${GRANT_INTRAY_STATUSES.map((s) => `'${s}'`).join(", ")})`,
    [], "ORDER BY updatedAt, rowid",
  ).map((g) => world.grantDesk.withEstimate(world.grantDesk.view(g)));
}

/** How long a stopped grant stays on the decision queue and review deck after it closes (gr_8i952perny): 3 days. */
const STOPPED_SHOWN_MS = 3 * 24 * 3_600_000;

/**
 * Grants a human stopped (`Grants.stop`, gr_8i952perny), newest first: every one still `stopping`, and those closed as
 * stopped in the last 3 days. Nothing to decide (the stop was the decision), so they are not counted in the badge; the
 * in-tray and the review deck show who stopped it, why, and what was spent and returned. Withdrawn proposals are not stops.
 */
function stoppedGrants(world: World, now = Date.now()): GrantView[] {
  const since = new Date(now - STOPPED_SHOWN_MS).toISOString();
  return world.grants.where("status = 'stopping' OR (status = 'closed' AND outcome = 'stopped' AND closedAt >= ?)", [since], "ORDER BY updatedAt DESC, rowid DESC")
    .filter((g) => g.history.some((h) => h.action === "stop"))
    .map((g) => world.grantDesk.view(g));
}

/** The decision queue: managers' rollups and checkpoint reports, grants awaiting a human's decision, people asking to join or to captain a goal, blocked buildings (not counted in the badge), and the open asks in the Secretary's rank order (unranked last, oldest first). */
export function townHallIntray(world: World): { reports: Doc[]; grants: GrantView[]; access: AccessRequestView[]; captains: CaptainRequestView[]; retainers: ScheduleView[]; blocked: BlockedBuilding[]; stopped: GrantView[]; asks: Ask[] } {
  const th = world.buildings.first("kind = 'town-hall'");
  // `asks` beside them: every open or deferred ask, oldest first, with its sources (docs/legible-delegation.md §4, asks.ts)
  return { reports: th ? intrayOf(world, th.id) : [], grants: grantsAwaitingDecision(world), access: pendingAccessRequests(world), captains: pendingCaptainRequests(world), retainers: pendingRetainers(world), blocked: world.grantDesk.blockedBuildings(), stopped: stoppedGrants(world), asks: rankedAsks(world) };
}

/** In-tray size as the badge shows it: pending items of that in-tray (the Town Hall's counts its grants and access requests too). */
/** Push the Town Hall's building row (with its in-tray count) to watchers after a request it lists changed. */
export function emitTownHall(world: World): void {
  const th = world.buildings.first("kind = 'town-hall'");
  if (th) world.changes.emit({ type: "building", building: { ...th, intray: intrayCount(world, th.id) } });
}

export function intrayCount(world: World, buildingId: string): number {
  const b = world.buildings.get(buildingId);
  return managerQueue(world, buildingId).length + (b?.kind === "town-hall" ? grantsAwaitingDecision(world).length + pendingAccessCount(world) + pendingCaptainCount(world) + askedRetainerCount(world) : 0);
}

/**
 * In-tray counts by building id (buildings with none are absent). Rollups count for the Town Hall. Each count is
 * `intrayCount` of that building: exactly the items its in-tray lists. A pending report or flag filed under the Town Hall
 * that is not a Town Hall item (not a visitor's report: none is made today, `plantFlag` refuses the Town Hall) is listed
 * nowhere, so it counts nowhere.
 */
export function intrayCounts(world: World): Map<string, number> {
  const th = world.buildings.first("kind = 'town-hall'");
  const counts = new Map<string, number>();
  const bump = (id: string) => counts.set(id, (counts.get(id) ?? 0) + 1);
  for (const d of world.docs.where("type IN ('report', 'flag') AND decision = 'pending' AND buildingId IS NOT NULL")) {
    if (isTownHallItem(world, d)) { if (th) bump(th.id); } else if (d.buildingId !== th?.id) bump(d.buildingId!);
  }
  // entries with no doc that wait for a building's manager count in that building's in-tray
  for (const r of world.db.prepare(`SELECT j.buildingId AS b, COUNT(*) AS n FROM entries e JOIN jobs j ON j.id = e.jobId
    WHERE e.level = 'manager' AND e.docId IS NULL AND NOT EXISTS (SELECT 1 FROM entries x WHERE x.answers = e.id) GROUP BY j.buildingId`).all() as { b: string; n: number }[]) {
    if (r.b !== th?.id) counts.set(r.b, (counts.get(r.b) ?? 0) + r.n);
  }
  for (const n of unrenderedNeeds(world)) if (n.buildingId !== th?.id) bump(n.buildingId);
  if (th) for (let i = grantsAwaitingDecision(world).length + pendingAccessCount(world) + pendingCaptainCount(world) + askedRetainerCount(world); i > 0; i--) bump(th.id);
  return counts;
}

/** Pending report (or flag) check used by the review paths. */
export function requirePendingReport(world: World, docId: string): Doc {
  const doc = world.docs.require(docId, "doc");
  if (doc.type !== "report" && doc.type !== "flag") throw new AppError("bad_request", `Doc ${docId} is a ${doc.type}, not a report or a flag.`);
  if (doc.decision !== "pending") throw new AppError("conflict", `Report already decided (${doc.decision}).`);
  return doc;
}

export function homeOf(agent: Agent): string | null {
  return agent.homeBuildingId ?? agent.buildingId;
}
