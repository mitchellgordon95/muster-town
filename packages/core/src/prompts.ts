/**
 * Persona, world rules, and task prompts for every kind of session. Keep them tight.
 * Lives in core so the server can brief desks (`composeWorkBrief`) and the runtime can brief in-process sessions.
 */
import { grantName, ASK_CONTRACT_LINES, ASK_LINT_RULES, type Agent, type Assignment, type Building, type DeskBrief, type DeskWorkspace, type Doc, type Event, type GrantView, type KeyResult, type Meeting, type RepoMode, type Town, type Workspace, commas } from "@muster-town/schema";
import { intrayCounts, intrayOf, isEntry, managerQueue, type QueueItem } from "./domain.ts";
import { mainRedLine } from "./main-fix.ts";
import { currentSlide, decisionOutcomes, decisionTarget, previousMeeting, type DecisionOutcome } from "./meetings.ts";
import { forkMemoryBlock, memoryBlock, memoryIndexBlock, teamBlock, topicIndexBlock, topicPages, WIKI_HOWTO, WIKI_PAGE_CAP, WIKI_TOTAL_CAP, wikiOf } from "./memory.ts";
import { captainUserId, readerDelta } from "./seen.ts";
import { pinnedPagesBlock } from "./pins.ts";
import { townBoardDocs } from "./verbs/docs.ts";
import { TOWN_HALL_ID } from "./world/layout.ts";
import { docGist, NEED, oneLine, sectionOf, trunc } from "./text.ts";
import { clockLine, fromNow, stamp, whenFor } from "./time.ts";
import type { World } from "./world.ts";
import { EXPLORE_CEILING_SHARE } from "./explore.ts";
import { jobOf, type Entry } from "./jobs.ts";

export { docGist, sectionOf } from "./text.ts";

/** What an agent does when started without a task. */
export const CHECK_IN = "No specific task. Check your inbox and the board; if something needs you, do it. If nothing does, submit a short report saying so: don't invent work.";

function worldRules(mode: RepoMode): string {
  return `How the town works:
- You have a body in a pixel town. Call \`look\` first: it tells you where you are, who is nearby, your unread messages, assignments and meetings.
- Knowledge lives in documents. Your building's \`board\` holds only building-wide FYIs (type "fyi"). Everything else published in the building (session reports, which also go to the manager's in-tray; meeting notes; colleagues' articles and notes) is in its filing cabinet, and \`search\` finds it; the library (\`search\`, \`read\`) holds sources and promoted work. Check them before searching the web so you don't redo work.
- \`go\` walks your body to a place (walking is free). \`say\` is heard only within 3 tiles. \`tell\` sends a direct message; use it sparingly, only when a colleague needs to know something now.
- Use \`write\` for source cards (type "source": what the source says, separate from your analysis, with its URL in provenance) and articles. State "building" files it in the building's filing cabinet. Only post to the board (type "fyi", state "building") when everyone in the building needs to know it; if only one colleague does, \`tell\` them instead.
- Link docs and grants by id: a bare doc id (\`dc_…\`) or \`[title](dc_…)\` in any report, doc or message becomes a link to that doc; a bare grant id (\`gr_…\`) becomes a link to that grant or proposal.
- A human may interrupt you mid-session with a message; treat it as direction from your building's manager.
- Messages from humans arrive in your inbox as \`tell\`s; when a human messages you, reply with \`tell\` before anything else.
- If someone mentions you (@YourName) you'll see it in \`inbox\`; a mention is a request to look, not an assignment; reply with \`tell\` or ask your manager for an assignment. Write @Name to point a colleague at your doc, report or meeting remark.
- Skills (docs of type "skill") are reusable how-tos, some with bundled scripts: \`skills\` lists the ones you can use and \`read\` loads one. When you work out a method others could reuse, write it as a skill (\`write\` type "skill", a SKILL.md body).
- ${WIKI_HOWTO}
- Finish with \`submit_report\`. It is mandatory, it must be your last action, and your session ends after it. The report goes to your manager's in-tray and you go idle; you work again when someone gives you an assignment.
${mode === "muster" ? `- You can't wait inside a session: when your turn ends, the session ends, and background tasks, timers and monitors won't wake you. If you can't finish because you're waiting on something, park the work: \`submit_report\` with \`resumeWhen\` (\`{deploy: "<your commit sha>"}\` once you've pushed and need it live, \`{deploy: "<sha>", checks: [...], verifies: [kr ids]}\` when all that is left is to check the live town (the town runs the checks once it is live and closes your work with no new session when they pass; a failing check resumes you with what it returned), \`{assignment: id}\` for a colleague's work, \`{decision: reportId}\` for a review, \`{pr: <number>, merge: true}\` once your pull request is done (the town merges it when its checks pass and closes your work with no new session; red checks, a conflict or a refused merge wake you with the reason; never guess an \`{after}\` time for CI), \`{pr: <number>}\` only when it must not merge yet and you need to see its checks, \`{after: iso}\` for a real time) and \`next\` (one line); your continuation then starts by itself when that holds. \`GET /api/health\` gives the live server's \`commit\`; a change is live when \`git merge-base --is-ancestor <sha> <commit>\` succeeds.` : `- You can't wait inside a session: when your turn ends, the session ends, and background tasks, timers and monitors won't wake you. If you can't finish because you're waiting on something, park the work: \`submit_report\` with \`resumeWhen\` (\`{assignment: id}\` for a colleague's work, \`{decision: reportId}\` for a review, ${mode === "own" ? "`{pr: <number>, merge: true}` once your pull request is done (the town merges it when its checks pass and closes your work with no new session; red checks, a conflict or a refused merge wake you with the reason; never guess an `{after}` time for CI), `{pr: <number>}` only when it must not merge yet and you need to see its checks, " : ""}\`{after: iso}\` for a real time) and \`next\` (one line); your continuation then starts by itself when that holds.`}`;
}

/** The world rules for this server's own collective (muster.town's Workshop); `worldRules` gives the other modes. */
export const WORLD_RULES = worldRules("muster");

export const RESEARCH_RULES = `Research rules:
- Sources first: primary sources (agency data, IPCC, Global Carbon Budget, peer-reviewed papers) over secondary. Cite every source you rely on in provenance.
- Three voices, kept apart: what the source says, what you infer, what you don't know.
- Every number carries units and an uncertainty or range. Don't invent numbers; if you couldn't verify something, say so.
- One question per session. Pick one concrete question and go deep; don't try to cover everything.`;

function reportFormat(mode: RepoMode): string {
  return `Report body (markdown), exactly three sections in this order: ## What I did (short), ## Findings (the substance, with numbers, units, ${mode === "none" ? "sources or links" : "sources or PR links"}), ## What I need from you (one line if nothing: "Nothing needed." Otherwise the single concrete thing a human must do, e.g. ${mode === "none" ? `"Decide whether X."` : `"Merge PR #12." or "Decide whether X."`}). Keep it readable in a minute. Never invent follow-up work to fill space: when the assignment is done, say so and stop. Verdict: continue (the work genuinely needs another session) | pivot | stop (done, or not worth pursuing).`;
}
export const REPORT_FORMAT = reportFormat("muster");

/**
 * Grant C (gr_95svkzi4l6, kr_13txlz2pnc): a grant-lane fork files its key-result evidence with its report; the held grant's
 * checkpoint card assembles from it (there is no manager checkpoint session). Static text: it sits in the cached system prompt.
 */
const GRANT_EVIDENCE = `When your session runs in the grant lane and your work moved one of that grant's key results, file it with your report: \`submit_report\` keyResults: [{id, status, evidence}] (id: a key result of your session's own grant, as the first message lists them; status: open | claimed, never met or missed, a human marks those; say how far along open work is in the report body; evidence: where a human checks it, a PR, a commit, a doc id or a live URL, at most 2000 chars) and, when more tokens would finish it, topUp: {tokens, buys} (how many more tokens and what they would deliver). The grant's checkpoint card in the decision queue is built from what you file: it lists each key result with your note and your name, the grant's reports, and the latest top-up line. Filing for another grant's key results, or from an exploration or directed session, is refused. Every session's work belongs to one job (a grant's, a retainer's, an exploration chunk's, a human's request, or the building's own), and your report is also filed as one entry on that job's thread (GET /api/jobs/<id>). A grant step's report must say what is left of the grant's work after the step: \`submit_report\` left: "<one or two plain sentences>" (not needed when you park).`;

/** Nobody has a lane: an agent owns its assignment across the whole system. */
const OWNERSHIP = `You own your assignment end to end. There are no lanes: do whatever it needs, in any part of the system, rather than handing pieces to others.`;

/** The building's standing rules, set by its manager; empty string when there are none. */
export function standingRules(building: Building | undefined): string {
  const r = building?.rules?.trim();
  return r ? `\n\nStanding rules for the ${building!.name} (from its manager; they apply to every session here and outrank your defaults, but not your assignment's explicit instructions):\n${trunc(r, 8000)}` : "";
}

/** Title prefix of a dead session's entry (a session that ended without \`submit_report\`); old fallback report docs carry it too. */
export const DEAD_SESSION_PREFIX = "Session ended without a report:";

/** Doc types that are an agent's private memory, never listed as its work. */
export const MEMORY_TYPES: readonly string[] = ["notebook", "wiki", "log"];

export const READ_FIRST = "Before answering a human or starting work, `read` the documents above that are relevant; don't restate from memory what you wrote down.";

/**
 * "## Your recent work": the agent's last \`limit\` docs (any type but its memory docs and old fallback report docs; most
 * recently updated first), the full "What I need from you" of its last report, and its unread mentions.
 * \`short\` (meetings): just the doc lines. \`readHint\` (default on) adds the "read before answering" sentence.
 */
export function recentWorkBlock(world: World, agentId: string, opts: { limit?: number; short?: boolean; readHint?: boolean; excludeSessionId?: string; now?: number } = {}): string {
  const limit = opts.limit ?? (opts.short ? 3 : 6);
  const now = opts.now ?? Date.now();
  const where = "authorId = ? AND type NOT IN ('notebook', 'wiki', 'log') AND NOT (type = 'report' AND title LIKE ?) AND (sessionId IS NULL OR sessionId != ?)";
  const params = [agentId, `${DEAD_SESSION_PREFIX}%`, opts.excludeSessionId ?? ""];
  const docs = world.docs.where(where, params, `ORDER BY updatedAt DESC, rowid DESC LIMIT ${Math.max(1, Math.floor(limit))}`);
  const lines = docs.map((d) => `- ${d.type} "${d.title}" (${d.id}, ${fromNow(d.updatedAt, now)}): ${docGist(d)}`);
  const out = [`## Your recent work`, lines.join("\n") || "(you haven't written anything yet)"];
  if (!opts.short) {
    const last = world.docs.first(`${where} AND type = 'report'`, params, "ORDER BY createdAt DESC, rowid DESC");
    const need = last ? sectionOf(last.body, NEED) : "";
    if (last && need) out.push(`\nYour last report "${last.title}" (${last.id}, decision ${last.decision ?? "?"}${last.decisionNote ? `: ${oneLine(last.decisionNote, 300)}` : ""}) said under "${NEED}":\n${trunc(need, 1500)}`);
    const mentions = world.messages.count("toId = ? AND readAt IS NULL AND kind = 'mention'", [agentId]);
    if (mentions) out.push(`\nYou have ${mentions} unread mention${mentions === 1 ? "" : "s"}: check \`inbox\`.`);
  }
  if (opts.readHint ?? true) out.push(`\n${READ_FIRST}`);
  return out.join("\n");
}

/**
 * The system prompt of a work session: only what is the same from one session to the next (docs/prompt-caching.md),
 * so it is byte-identical for every fork of one building whatever its assignment, and for every work session of one
 * manager. A fork (\`forkOf\` = its manager's name) is not named here: its own name and id, the goals and grants with
 * this session's lane, the town board, its manager's memory and its branch open the first message (\`workStateBlock\`).
 * A manager's work session also carries the fixed in-tray rules (\`intrayRules\`); its in-tray rows, team and grants
 * are live, so they are in the first message too.
 */
export function workSystemPrompt(agent: Agent, building: Building, town: Town, opts: { desk?: boolean; skills?: string; buildings?: string; purpose?: string; repo?: RepoMode; forkOf?: string; intrayRules?: string } = {}): string {
  const repo = opts.repo ?? "muster";
  // no clock, no names of today's work, nothing live: it would break the provider's cache on the whole prefix
  const who = opts.forkOf
    ? `You are a fork of ${opts.forkOf}, the manager of the ${building.name} of ${town.name}: one of the copies of ${opts.forkOf} that run the building's work, each on its own assignment. ${OWNERSHIP}`
    : `You are ${agent.name}, a resident of the ${building.name} of ${town.name}. ${OWNERSHIP}`;
  const ids = opts.forkOf ? `Your building id: ${building.id}. Your own name and agent id open the first message.` : `Your agent id: ${agent.id}. Your building id: ${building.id}.`;
  return `${who}
Town goal: ${town.goal || "(none set)"}
Building goal: ${opts.purpose ?? (building.goal || "(none set)")}
${ids}
This prompt holds only what is the same every session. What is live now (the server's clock, ${opts.forkOf ? "who you are, " : ""}the goals and grants with this session's lane, the town-wide FYIs, ${opts.intrayRules ? "your in-tray, team and grants, the index of your wiki and log" : opts.forkOf ? `${opts.forkOf}'s memory and the topic pages for your work` : "your wiki and log"}, your branch) opens the first message, then your assignment.

${worldRules(repo)}

${RESEARCH_RULES}

${reportFormat(repo)}

${GRANT_EVIDENCE}

You have about ${building.maxTurnsPerSession} turns; budget them. ${opts.desk
    ? "You work at your own desk: a private sandbox computer with your home directory (/home/agent), a shell, Python with the usual scientific libraries, and the web. Files you keep there persist between sessions; the town library is still where shared work goes."
    : "Your only tools are the town tools (mcp__town__*), WebSearch and WebFetch."}${opts.buildings ? `\n\n${opts.buildings}` : ""}${standingRules(building)}${opts.skills ? `\n\n${opts.skills}` : ""}${opts.intrayRules ? `\n\n${opts.intrayRules}` : ""}`;
}

/** The pieces of a work session's prompt: the fixed ones go to \`workSystemPrompt\`, the live ones to \`workStateBlock\`. */
export interface WorkSessionParts {
  /** live: a fork's copy of its manager's memory, a manager's wiki index, a resident's wiki and log */
  memory: string;
  /** live, the building's manager only: in-tray rows, team and queue, grants */
  team?: string;
  keyResults?: string;
  townBoard?: string;
  /** fixed */
  buildings: string;
  purpose: string;
  repo: RepoMode;
  /** fixed: a fork's manager's name */
  forkOf?: string;
  /** fixed, the building's manager only: how to work the in-tray */
  intrayRules?: string;
}

/**
 * The parts of an agent's work session (the manager agent of a building gets the team), and in goal-directed buildings
 * the Key results block for \`assignment\`'s session.
 */
export function sessionMemory(world: World, agent: Agent, building: Building, assignment?: Assignment | null): WorkSessionParts {
  const manager = building.managerAgentId === agent.id && building.kind !== "town-hall";
  const keyResults = keyResultsBlock(world, building, assignment);
  const grants = manager ? managerGrantsBlock(world, building) : "";
  const townBoard = townBoardBlock(world);
  const forkOf = agent.forkOf ? world.agents.get(agent.forkOf)?.name ?? agent.forkOf : undefined;
  // a fork gets its attached pages and its manager's log (dc_mymt27yz25 §5.2); a manager a pointer to its wiki (pages
  // read on demand, as on a team-lead wake); everyone else their own wiki and log. The building's topic pages and a
  // manager's wiki pages are listed pins in the system prompt (design dc_8194l8soj4 §3), not copied here.
  const memory = agent.forkOf ? forkMemoryBlock(world, agent, assignment) : manager ? memoryIndexBlock(world, agent.id) : memoryBlock(world, agent.id);
  return {
    memory, repo: world.repoMode(), purpose: world.goalTree.purposeOf(building) || "(none set)", buildings: buildingsLine(world, building),
    ...(forkOf ? { forkOf } : {}),
    ...(townBoard ? { townBoard } : {}),
    ...(manager ? { team: [managerIntrayRows(world, building, agent.id), teamBlock(world, building, agent.id), grants].filter(Boolean).join("\n\n"), intrayRules: managerIntrayRules(world.repoMode(), world.captainName()) } : {}),
    ...(keyResults ? { keyResults } : {}),
  };
}

/** The fixed parts of a work session, for \`workSystemPrompt\`. */
export function fixedParts(p: WorkSessionParts): { buildings: string; purpose: string; repo: RepoMode; forkOf?: string; intrayRules?: string } {
  return { buildings: p.buildings, purpose: p.purpose, repo: p.repo, ...(p.forkOf ? { forkOf: p.forkOf } : {}), ...(p.intrayRules ? { intrayRules: p.intrayRules } : {}) };
}

/**
 * The live half of a work session's brief: everything \`workSystemPrompt\` leaves out, in one block that \`workPrompt\`
 * puts after the clock (docs/prompt-caching.md, layer 2): a fork's own name and id, the goals and grants with this
 * session's lane, a manager's in-tray rows, team and grants, the town board, the memory, and the branch.
 */
export function workStateBlock(agent: Agent, parts: WorkSessionParts, workspace?: { dir: string; branch: string; base: string }): string {
  return [
    parts.forkOf ? `You are ${agent.name} (agent id ${agent.id}), a fork of ${parts.forkOf}.` : "",
    parts.keyResults ?? "",
    parts.team ?? "",
    parts.townBoard ?? "",
    parts.memory,
    workspace ? workspaceBlock(workspace) : "",
  ].filter((x) => x.trim()).join("\n\n");
}

/**
 * "Other buildings" (presence, 1:1 mt_3jtclcoxl2): every other building's name and id and its manager's name and id,
 * one line, so a session (a fork too) never searches docs to find a manager. \`town\` says who is in each now.
 */
export function buildingsLine(world: World, building: Building): string {
  const rows = world.buildings.all().filter((b) => b.id !== building.id).map((b) => {
    const m = b.managerAgentId ? world.agents.get(b.managerAgentId) : undefined;
    return `${b.name} (${b.id}) → ${m ? `${m.name} (${m.id})` : "no manager"}`;
  });
  return `Other buildings (building → manager; \`tell\` the manager or the building id, \`town\` shows who is in each now): ${rows.length ? rows.join("; ") : "none"}.`;
}

/**
 * "Town-wide FYIs": the Town Hall board's FYIs (town-wide rules), newest first, in every work session's brief before
 * the building's standing rules. Empty string when the Town Hall board is empty.
 */
export function townBoardBlock(world: World, limit = 10): string {
  if (!world.buildings.get(TOWN_HALL_ID)) return "";
  const docs = townBoardDocs(world, limit);
  if (!docs.length) return "";
  const each = Math.max(400, Math.floor(6000 / docs.length));
  return `Town-wide FYIs (the Town Hall board; they apply in every building):\n${docs.map((d) => `### ${d.title} (${d.id})\n${trunc(d.body.trim(), each)}`).join("\n\n")}`;
}

/**
 * How a planner sizes a step: by the shape of the work, never by a token number (gr_ftuhi8k21i step 2). The table's
 * values stay in the Planner's calibration brief, the admin pricing tab and the computed ask; a prompt that showed
 * them let a planner size to the number, so a table change moved the sizes it was meant to measure.
 */
export const SIZE_SHAPE_RULE = "S: one small change in one or two files with its test, or one read of the live town; M: one feature across a few files or two packages, with tests and a PR; L: a change across several packages, a migration with its views, or a long investigation";

/** The ideas an explorer may turn into a grant: open key results dropped when key results merged into grants (migration 069). */
const DROPPED_KR_NOTE = "dropped when key results merged into grants";

/**
 * Goal-directed buildings: "Goals and grants", right after the building goal (docs/how-work-gets-done.md §4): the
 * building's subtree, each goal with its live grants and their own key results (status, due, how to check, spend /
 * grant), the open proposals, the ideas left from the dropped goal key results, today's exploration, and the session's
 * own lane. Empty string in the Town Hall.
 */
export function keyResultsBlock(world: World, building: Building, assignment?: Assignment | null): string {
  if (building.kind === "town-hall") return "";
  const board = world.grantDesk.board(building.id);
  const tree = world.goalTree;
  const at = tree.attachmentOf(building);
  const krLine = (k: KeyResult, indent: string) => `${indent}- ${k.id} [${k.status}${k.due ? `, due ${k.due}` : ""}${k.underReviewSince ? ", under review" : ""}] ${oneLine(k.text, 160)} (how to check: ${oneLine(k.howToCheck, 160)})`;
  const grantLines = (g: GrantView, indent: string) => [
    `${indent}- grant ${g.id} "${grantName(g)}" (${g.status === "checkpoint" ? "at checkpoint: its sessions are held" : g.status === "funded" ? "funded" : `${g.status}: a human decides it in the decision queue`}; ${g.grantTokens ? `${commas(g.spentTokens)} / ${commas(g.grantTokens)} tokens` : `asks ${commas(g.askTokens)} tokens`}). Its key results:`,
    ...g.keyResults.filter((k) => !k.archivedAt).map((k) => krLine(k, `${indent}    `)),
  ];
  const all = [...board.grants, ...board.proposals];
  const lines: string[] = [];
  const walk = (goalId: string, indent: string) => {
    const g = tree.get(goalId);
    if (!g) return;
    const mine = all.filter((x) => (x.goalId ?? at) === goalId);
    lines.push(`${indent}Goal ${g.id}: ${oneLine(g.text, 200)}`, ...(mine.length ? mine.flatMap((x) => grantLines(x, `${indent}  `)) : [`${indent}  (no grant under it)`]));
    for (const c of tree.children(goalId)) walk(c.id, `${indent}  `);
  };
  walk(at, "");
  const met = board.keyResults.filter((k) => k.status === "met").length;
  const missed = board.keyResults.filter((k) => k.status === "missed").length;
  const ideas = board.keyResults.filter((k) => k.archivedAt && k.statusNote.startsWith(DROPPED_KR_NOTE)).slice(0, 8);
  const owner = tree.ownerOf(at);
  const ownerName = world.users.get(owner.userId)?.name ?? owner.userId;
  const attached = `Attached to: ${tree.pathText(at)} (captain: ${ownerName}). Key results belong to grants: a grant is filed against a goal in this subtree and carries its own dated key results; goals keep none open.${met || missed ? ` Archived: ${met} met, ${missed} missed.` : ""}`;
  // plan dc_uwx045472m step 4: the session's job, its budget rule and its pocket (the rule replaces the lane)
  const job = assignment ? jobOf(assignment) : null;
  const head = job ? `This session: job ${job.id} (rule ${job.rule}${job.pocketRef ? `, pocket ${job.pocketRef}` : ""})` : "";
  const lane = !assignment ? "" : assignment.lane === "grant"
    ? `${head}, grant ${assignment.grantId}.${assignment.grantStep != null ? " Your report on this step says what is left of the grant's work (`left`)." : ""}`
    : assignment.lane === "exploration"
      ? assignment.reservationId ? `${head}.\n${explorerBrief(world, building, assignment)}` : `${head}, exploration on gap: ${oneLine(assignment.gap ?? "", 300)}. Its report is a findings note for the manager's next proposal.`
      : `${head}, directed (a human asked for it${assignment.sourceId ? `: ${assignment.sourceId}` : " directly"})${assignment.gap ? `, on gap: ${oneLine(assignment.gap, 300)}` : ""}.`;
  return `Goals and grants (this building is goal-directed: every session runs in a lane, grant, exploration or directed):
${attached}
${lines.join("\n")}${ideas.length ? `\nIdeas left from the old goal key results (dropped when key results merged into grants; a grant proposal can take one up): ${ideas.map((k) => `"${oneLine(k.text, 120)}"`).join("; ")}` : ""}
Exploration today: ${commas(board.exploration.spentTodayTokens)} tokens (no allowance: held only when no tokens are free under the goal${board.exploration.cap ? ` or the cap of ${commas(board.exploration.cap.tokensPerDay)} / day from the desks of goal ${board.exploration.cap.goalId} is reached, ${commas(board.exploration.cap.spentTodayTokens)} used` : ""}). Free tokens under the goal: ${commas(board.exploration.freeTokens)}. Directed today: ${commas(board.directed.spentTodayTokens)} tokens (a human asked; never held for money).${lane ? `\n${lane}` : ""}`;
}

/**
 * The explorer's brief (docs/how-work-gets-done.md §3): a session the runtime's explore tick queued on a reserved chunk.
 * Around the goal block above it adds what the building shipped lately, the open proposals under its goal, and a digest of
 * the building's recent events; then the one instruction: pick one direction, end with one grant proposal or a note why not.
 */
export function explorerBrief(world: World, building: Building, assignment: Assignment): string {
  const r = assignment.reservationId ? world.bankReservations.get(assignment.reservationId) : undefined;
  const at = world.goalTree.attachmentOf(building);
  const under = world.goalTree.subtreeIds(at);
  const shipped = world.notices.where("kind IN ('shipped', 'closed-loop') AND buildingId = ?", [building.id], "ORDER BY createdAt DESC, rowid DESC LIMIT 5");
  const open = world.grants.where("status IN ('proposed', 'countered')", [], "ORDER BY createdAt DESC").filter((g) => { const b = world.buildings.get(g.buildingId); return under.has(g.goalId ?? (b ? world.goalTree.attachmentOf(b) : "")); });
  const day = new Date(Date.now() - 24 * 3600_000).toISOString();
  const recent = world.events.list({ buildingId: building.id, from: day, types: ["doc.decision", "assignment.status", "exploration.proposed", "exploration.closed"], desc: true, limit: 12 });
  return [
    `This session: exploration. The town's explore tick reserved ${commas(r?.tokens ?? 0)} tokens (${assignment.reservationId}) under goal ${at} because a desk here was idle and tokens were free. Your sessions draw on that chunk; you are asked to wrap up at ${Math.round(EXPLORE_CEILING_SHARE * 100)}% of it, and what you don't spend returns.`,
    `Pick ONE direction under the goal (the goal, its grants and their key results above, and the ideas left from the old goal key results; don't duplicate an open proposal), investigate it this session (the live town, the code, the web), and end with ONE grant proposal: \`propose_grant\` with goalId (this goal or one under it), keyResults (1-5, each text, howToCheck and a due date: what a human checks in the live town to call the work done), steps (1-5, each title, size S, M or L by the shape of the work (${SIZE_SHAPE_RULE}; no XL: split a bigger step) and description: one session of work; funding queues step 1 and each step's report the next), title (3-8 words: the name every card and row uses), objective, approach and stopCondition (the ask is the sum of the sizes, computed by the town); your findings doc in findingsDocIds. It goes straight to the decision queue and credits ${building.name}. If nothing is worth a grant, propose nothing and say why in a short report. Then \`submit_report\` (verdict stop).`,
    shipped.length ? `What the building shipped lately: ${shipped.map((n) => `"${oneLine(n.title, 100)}" (${n.createdAt.slice(0, 10)})`).join("; ")}.` : "The building has shipped nothing yet.",
    open.length ? `Open proposals under this goal: ${open.map((g) => `${g.id} "${grantName(g)}" (${g.status}, asks ${commas(g.askTokens)})`).join("; ")}.` : "No proposal is open under this goal.",
    recent.length ? `The building's last day: ${recent.map((e) => `${stamp(e.ts)} ${oneLine(e.text, 120)}`).join(" · ")}` : "",
  ].filter(Boolean).join("\n");
}

/** Goal-directed buildings: how the manager works with grants and their key results (`assign` lanes, `propose_grant`, `close_grant`). */
export function managerGrantsBlock(world: World, building: Building): string {
  if (building.kind === "town-hall") return "";
  const open = world.grants.where("buildingId = ? AND status IN ('proposed', 'countered')", [building.id], "ORDER BY createdAt, rowid");
  return `## Grants (this building is goal-directed)
The town has one goal tree (docs/goals.md): your building is attached to one goal, and your subtree is that goal and every goal under it. Admins and a goal's captain (the human who owns it) edit the tree; you propose changes with \`propose_goal\` (add, edit, move or retire a goal), and a human accepts or cuts each. Key results belong to grants (docs/how-work-gets-done.md §4): a grant is filed against a goal in your subtree and carries its own 1-5 key results, each something a human can check in the live town by a date. \`propose_grant\` with goalId (default your building's goal), keyResults (text, howToCheck, due), a title (3-8 words: the name every card and row uses), an objective, the approach, a stop condition and its sized steps. Funding it runs the plan; closing it as done marks its key results met, and only a human marks one missed, on the grant.
Every \`assign\` names its lane: "grant" with the grantId of a funded grant (its key results are implied), or "exploration" with a gap (one sentence on what is missing between the goal and the live town). Work that traces to a human ask is "directed": give lane "directed" with sourceId = the human-authored source it comes from (a meeting with a human or its notes, a flag, a human-report, a human's tell); \`review\` continue/redirect and meeting decisions take the same lane fields. Directed work draws the free tokens under your goal like exploration (held while none are free; metered on its own: "Directed today"); a gap says what it is for. Without a human source you can't create directed work: unguided exploration runs on the free tokens under your goal (the Bank's balance and earmarks less funded grants' remaining, open proposals' asks and reservations), with no daily allowance; a human may set an exploration cap on a goal. Assignments whose grant is at checkpoint, or exploration with no free tokens or past its goal's cap, stay pending (held), never cancelled.
${open.length ? `Open proposals (several can be open at once, each decided on its own): ${open.map((g) => `${g.id} (${g.status})${g.status === "countered" ? `; it is your move: answer the counter with \`propose_grant\` and grantId ${g.id} (the revised plan, key results included, rewrites it under the same id)` : "; a human decides it in the decision queue"}`).join("; ")}. Another plan can get its own proposal now.` : "No proposal is open. Explorers propose on their own: the runtime's explore tick reserves a chunk and queues an explorer on an idle desk while tokens are free under your goal, and its proposal goes straight to the decision queue."}
A proposal carries its plan as 1-5 steps (\`propose_grant\` steps: title, size, description, optional model and pages; one session each, each with a check a human can make in the live town). Each step is sized S, M or L by the shape of the work, not by tokens (${SIZE_SHAPE_RULE}); the ask is their sum, computed by the town (you never write a token number). No XL: split a step bigger than L into two. Funding queues step 1 on your building queue by itself (a fork runs it, charged to the grant); each step's report queues the next step by itself unless its verdict is pivot. Approve a step's report to let the plan go on; stop or redirect it to cancel the queued next step (a pivot queues nothing: you decide). A human's counter wakes you with "Answer the counter on …" (re-propose with \`propose_grant\`), a rejection with "Grant … rejected: read the note". A funded grant runs to its ceiling (its tokens) and holds only there (sessions already running finish and book). Every step's report files a forecast on the grant (steps done and left, spent, projected total); when it projects past the ceiling, the town files the money ask itself (Adjust or Cut); add your own words to it with \`ask\` on that grant only if the card lacks them. At a hold new sessions on it wait for a human to adjust or cut it in the decision queue; the checkpoint card assembles itself from the grant's reports and the key-result evidence its forks file with \`submit_report\`: nothing for you to write. When a grant's work is done before its tokens are (its key results can be claimed with evidence a human can check), close it yourself with \`close_grant\` (grantId, the evidence as note, and \`shipped\`: what a human can now see or do): it closes as done, the unspent tokens return to the Bank, and its key results are marked met, or met, unverified when the evidence names no live check (a human can flip one to missed). To change a proposal that is still waiting (proposed or countered), \`withdraw_grant\` (grantId, why as note: it leaves the in-tray, its key results archive, the note stays on the grant), then \`propose_grant\` fresh.`;
}

export function workPrompt(assignment: Assignment, lastReport: Doc | undefined, recentWork?: string, chain?: string, now = Date.now(), state?: string): string {
  const prev = chain !== undefined ? `\n\n${chain}` : lastReport
    ? `\n\nYour previous report: "${lastReport.title}" (${lastReport.id}, verdict ${lastReport.verdict ?? "?"}, decision ${lastReport.decision ?? "?"}${lastReport.decisionNote ? `, note: ${lastReport.decisionNote}` : ""}). \`read\` it if you need the details.`
    : "\n\nThis is your first session.";
  // the clock opens the brief (standing rule 5) here, in the first message, not in the cached system prompt (docs/prompt-caching.md)
  return `${clockLine(now)}${state ? `\n\n${state}` : ""}

Your assignment (${assignment.id}): ${assignment.title}

${assignment.description}${prev}${recentWork ? `\n\n${recentWork}` : ""}

Start with \`look\`, then the board. End with \`submit_report\`.`;
}

/** The longest previous-report body the chain block quotes (reports run 1 to 3k chars). */
const CHAIN_REPORT_MAX = 6000;
/** How many earlier hops the chain block lists (newest kept). */
const CHAIN_HOPS_MAX = 10;
export const CHAIN_PLAN_RULE = "A plan the next session needs goes in your report's Findings (or a topic page), not only in a desk file: a desk file is a cache, and the next session on this work may run at another desk.";

/**
 * Manager forks (dc_mymt27yz25 §5.3): a fork's work prompt carries its assignment chain in place of "Your previous
 * report": the previous report on the chain in full, the earlier hops on one line (title, id, verdict), and the rule
 * on where a plan goes. On a fresh chain: "This is the first session on this work." `excludeSessionId` leaves out the
 * session's own report (a desk brief is composed after the session starts).
 */
export function chainBlock(world: World, assignment: Assignment, excludeSessionId?: string): string {
  const chainId = assignment.chainId ?? assignment.id;
  const reports = world.docs.where(
    `type = 'report' AND assignmentId IN (SELECT id FROM assignments WHERE chainId = ? OR id = ?)${excludeSessionId ? " AND (sessionId IS NULL OR sessionId != ?)" : ""}`,
    excludeSessionId ? [chainId, assignment.id, excludeSessionId] : [chainId, assignment.id], "ORDER BY createdAt, rowid");
  if (!reports.length) return `This is the first session on this work (chain ${chainId}).\n\n${CHAIN_PLAN_RULE}`;
  const prev = reports[reports.length - 1];
  const earlier = reports.slice(0, -1).slice(-CHAIN_HOPS_MAX);
  const skipped = reports.length - 1 - earlier.length;
  const body = prev.body.length > CHAIN_REPORT_MAX ? `${prev.body.slice(0, CHAIN_REPORT_MAX)}\n…(cut; \`read\` ${prev.id} for the rest)` : prev.body;
  const hops = earlier.length
    ? `\n\nEarlier on this chain (oldest first${skipped ? `, ${skipped} older not listed` : ""}): ${earlier.map((d) => `"${oneLine(d.title, 100)}" (${d.id}, verdict ${d.verdict ?? "?"})`).join("; ")}.`
    : "";
  return `This work continues chain ${chainId} (${reports.length} report${reports.length === 1 ? "" : "s"} so far). The previous report on it: "${prev.title}" by ${world.nameOf(prev.authorId)} (${prev.id}, verdict ${prev.verdict ?? "?"}, decision ${prev.decision ?? "?"}${prev.decisionNote ? `, note: ${prev.decisionNote}` : ""}):

<previous-report>
${body}
</previous-report>${hops}

${CHAIN_PLAN_RULE}`;
}

/** Why a manager escalates instead of deciding: the four criteria of docs/waterfall.md §3.1. */
function escalationCriteria(mode: RepoMode, captain = "Mitchell"): string {
  const him = captain === "Mitchell" ? "him" : captain;
  return `Decide yourself unless the decision (a) changes the building goal or a key result, (b) spends money outside a funded grant or exploration, (c) needs a human in the real world (\`request_human\`), or (d) the report's author asks for something only a human can give (${mode === "none" ? "" : "merge rights, "}a secret, a credential, a decision ${captain} reserved). Those go to ${captain} as an ask the moment they appear (\`ask\`, or \`review\` with \`ask\` on the in-tray item that raised it), one ask per decision, unless they already have a channel: a request (\`request_human\`) or a grant proposal reaches ${him} on its own, so file no ask for it.`;
}
export const ESCALATION_CRITERIA = escalationCriteria("muster");

/** "Live: fa73e88 since 2026-10-31 07:12 UTC (4 h ago)": what the running server is. */
function liveLine(world: World, now: number): string {
  const { commit, startedAt } = world.host;
  if (!commit) return "Live: unknown (no runtime)";
  return `Live: ${commit.slice(0, 7)}${startedAt ? ` since ${whenFor(startedAt, "agent", now)}` : ""}`;
}

/**
 * "## Your in-tray" for a building's manager agent: its forks' (and its own) pending reports it works, the decision verbs,
 * the escalation criteria and how to ask the humans (docs/waterfall.md §3.1). Nothing in it reaches the humans by
 * itself: they see the asks the manager files, and the notices of what shipped.
 */
export function managerIntrayBlock(world: World, building: Building, managerId: string, now = Date.now()): string {
  return `${managerIntrayRows(world, building, managerId, now)}\n\n${managerIntrayRules(world.repoMode(), world.captainName())}`;
}

/**
 * The live half of the in-tray: "## Your in-tray" with its pending rows, then one status line (the live commit and
 * today's spend by lane). It changes every session, so it belongs in the first
 * message of a team-lead session (`managerStateBlock`), never in the cached system prompt (docs/prompt-caching.md).
 */
function managerIntrayRows(world: World, building: Building, managerId: string, now = Date.now()): string {
  const pending = managerQueue(world, building.id);
  const rows = pending.map((d) => {
    if (isEntry(d)) return `- ${entryLine(d, world.nameOf.bind(world))} (${fromNow(d.createdAt, now)})`;
    if (d.type === "flag") return `- ${d.id} FLAG by ${world.nameOf(d.authorId)} (${fromNow(d.createdAt, now)})${flagWhere(d)}: ${oneLine(d.body, 200)}`;
    const need = sectionOf(d.body, NEED);
    return `- ${d.id} "${oneLine(d.title, 100)}" by ${world.nameOf(d.authorId)} (verdict ${d.verdict ?? "?"}, ${fromNow(d.createdAt, now)}${d.tags.includes("parked") ? ", parked" : ""})${need ? `: needs: ${oneLine(need, 160)}` : ""}`;
  });
  const lanes = { exploration: world.grantDesk.exploration(building.id), directed: world.grantDesk.directed(building.id) };
  return `## Your in-tray (you work it; ${world.captainName()} doesn't see these reports)
${rows.length ? rows.join("\n") : "(empty)"}

${world.repoMode() === "muster" ? `${liveLine(world, now)}. ` : ""}Spend today by lane: exploration ${commas(lanes.exploration.spentTodayTokens)} tokens (free under your goal: ${commas(lanes.exploration.freeTokens)}), directed ${commas(lanes.directed.spentTodayTokens)} tokens.`;
}

/**
 * The fixed half of the in-tray: how to decide reports and flags, and how the humans hear from the manager. Byte-identical from one
 * session to the next, so it sits in the cached system prompt. The numbers it refers to are in the in-tray rows' status line.
 */
function managerIntrayRules(mode: RepoMode, captain = "Mitchell"): string {
  const he = captain === "Mitchell" ? "he" : captain;
  return `Working the in-tray. It holds only what needs your judgment. Every session's report is one entry on its job's thread (a grant's, a retainer's, an exploration's, a human's request, or your building's own; GET /api/jobs/<id>), and each entry is answered at the lowest level that can settle it. The town settles by itself, and you never see, a report that needs nobody: a grant step that says continue with the next step queued behind it, finished work that asks nothing, a parked report, an exploration that ended in a proposal. What reaches you: a pivot, a report whose "What I need from you" asks something, work that says continue with nothing queued behind it, the last step of a grant's plan (closing it is yours: \`close_grant\`), a visitor's report, a flag, and entries that have no report (their ids start en_). Those are: a session that ended without a report (\`review\` continue = the same work goes back on the queue as it was, redirect = your note becomes the work, approve = drop it); a human's counter, reject or cut of your grant, or a key result marked missed (make your move first: \`propose_grant\` with grantId answers a counter, \`withdraw_grant\` drops it, \`assign\` gives work; then approve); a human's tell, @mention or outbox answer addressed to you (reply with \`tell\`, \`assign\` what it calls for, then approve). \`read\` an en_ id for its full text. A NEED TO RENDER is a fact on one of your threads that only a human can decide: a grant your building proposed wants funding, a grant reached its gate, a request your building filed asks a human, or a goal proposal your building made (\`propose_goal\`) waits for Accept, Edit and accept or Cut. The town writes no card for it: you write the ask with \`ask\` on its target (the grant, the request or the gp_ proposal id), after reading the need and the thread. Its type and branches are fixed by the need; you write the title, body, recommendation and claims to the card rules below (diff-first from the human's last decision on it, plain short sentences). It leaves your in-tray once the card is filed. Left unrendered for an hour, the Secretary renders it and tells you. What only a human can settle about one item (money, permission, a credential, a rule, an act in the real world): pass it up with \`review\` approve and \`ask\` (type, title, body, branches, recommendation): it becomes a card in ${captain}'s queue, the item leaves your in-tray, and the decision comes back to you on the same thread. ${mode === "none" ? "" : `Merging PRs is the town's job, not a session's: a fork parks its PR with \`resumeWhen: {pr: N, merge: true}\` and the town merges it when green. Never queue, continue or redirect work whose only job is to check a PR's CI and merge it. If an open PR still needs merging (a report parked on plain \`{pr: N}\`, or one that asks for the merge), \`assign\` it with \`waitFor: {pr: N, merge: true}\`: the town merges it on green and the assignment closes with no session; it runs only if the PR is red or conflicts. ${mode === "muster" ? "Checking the live town is the town's job too: work whose last step is an HTTP or API read of the live town parks with `resumeWhen: {deploy: sha, checks, verifies}`, and you `assign` such a check with `waitFor: {deploy: sha, checks, verifies}`; never queue a session that only reads the live town. " : ""}`}Decide each report with \`review\` (\`read\` it first): approve = acknowledge finished work (the default; idle is fine), continue = its proposal becomes the author's next assignment, redirect = your note becomes it, stop = the author stops. A FLAG is a quick request a human planted in this building. One that stands on the map: walk to it first (\`go\` to flag:<its id>), which picks it up and gives you its text; then decide it with \`review\`: continue = the flag's text becomes a directed assignment on the building queue verbatim (a fork of you runs it), redirect = your note does, with the flag as context; leave assigneeId out (it is only for offering it to a visitor); approve only when nothing needs doing. It is directed work (a human asked): it runs when tokens are free under your goal, like exploration. Your own work reports (from work you assigned yourself) land here too: decide them the same way. Undecided reports stay here. ${escalationCriteria(mode, captain)}

How ${captain} hears from you. There are no rollups (\`submit_report\` with \`rollup: true\` is refused). Three things reach ${he === "he" ? "him" : captain}, each when it happens: (1) what shipped: when you \`close_grant\`, give \`shipped\` (at most 5 items: a title in plain words, what a human now sees or can do; \`whatYoudSee\`, where in the live town and the live numbers, or that it is API-only; one uploaded picture when there is one). Each becomes a notice in ${captain}'s feed and a line of the grant's closed-loop notice; a step that lands files its own notice already. (2) what only a human can settle: an ask (below). (3) everything else is the record on the job threads, which ${captain} reads on the grant's page when ${he} wants it: write nothing for it.

${askCardRules(captain)}`;
}

/**
 * Legible delegation step 3 (docs/legible-delegation.md §5): how a manager writes the ask cards it files (`ask`, `review` with `ask`):
 * the contract per type (refused when missing), the style rules (prompted, warned, never refused), diff-first, and one worked example (examples steer better than rules).
 * Fixed text, in the cached system prompt; the reader's delta it refers to is live (`captainDeltaBlock`).
 */
function askCardRules(captain: string): string {
  const contract = (Object.keys(ASK_CONTRACT_LINES) as (keyof typeof ASK_CONTRACT_LINES)[]).map((t) => `${t}: ${ASK_CONTRACT_LINES[t]}`).join(". ");
  return `Asks. File one card per thing only a human can do, when the need appears: \`ask\` (type, title, body, branches, recommendation; targetId for a grant, retainer or key result), or \`review\` with \`ask\` to pass up an in-tray item. The server refuses a card only when it lacks structure: two branches, a recommendation, its type's contract. Contract: ${contract}. Style (the server does not refuse it: it files the card and keeps any rule it breaks as a warning, so get it right the first time): ${ASK_LINT_RULES.filter((r) => r.name !== "recommendation" && r.name !== "branches").map((r) => r.says).join(", ")}. Write in the active voice: say who does what ("Prod merged the PR", not "the PR was merged"). Use the town dictionary's words, as its block below defines them. Write each card diff-first from "## What ${captain} has seen" in your first message: start from ${captain}'s own last decision and words, never a briefing from scratch. The linter cannot check two duties, so they are yours: add a picture (an uploaded screenshot) when the decision is about something a human would see, and shape the card to the act it asks for (a fund card says what the money buys, a gate card what is done and left, a request card what the human does and where). Example. As first written: "Continue gr_q1jrelx2ty at its checkpoint (about 150,000 more is enough: one session merges PR #392 and closes it) or cut it, in which case the docs PR merges under exploration and its second key result stays unclaimed." As a card, body:
Prod asks for 150k more tokens to finish the self-host grant.
You funded this at 600k on Oct 31. It has spent 474k. Three of four steps shipped. A stranger can now run a town from a published image, and CI restores a backup from it on every green main.
One step is left. A docs PR points self-host path B at the image. One session does it.
If you continue: 150k, then the grant closes.
If you cut: the PR merges under exploration. One key result stays unclaimed.
with targetId gr_q1jrelx2ty, branches Continue and Cut, recommendation "Continue: one session finishes it", claims [{text: "PR #392 is green and mergeable", check: {kind: "pr", ref: "392"}}].`;
}

/**
 * "## What <captain> has seen": for each open grant of the building (proposed, countered, funded, held), the captain's
 * reader's delta (core seen.ts): when they last opened it, their last decision, what they said about it, the reports
 * they have not read. Live, so it goes in the first message (`managerStateBlock`), never the cached system prompt.
 */
function captainDeltaBlock(world: World, building: Building, now: number): string {
  const userId = captainUserId(world);
  const grants = world.grants.where("buildingId = ? AND status IN ('proposed', 'countered', 'funded', 'checkpoint')", [building.id], "ORDER BY createdAt, rowid");
  if (!userId || !grants.length) return "";
  const who = world.captainName();
  const rows = grants.map((g) => {
    const d = readerDelta(world, userId, { kind: "grant", id: g.id });
    const parts = [
      d.lastSeen ? `last opened it ${whenFor(d.lastSeen, "agent", now)}` : "has never opened it",
      d.lastDecided ? `last decided "${d.lastDecided.action}" ${whenFor(d.lastDecided.at, "agent", now)}${d.lastDecided.note ? `, noting "${oneLine(d.lastDecided.note, 120)}"` : ""}` : "has not decided on it",
      ...d.lastSaid.map((s) => `said "${oneLine(s.line, 160)}" in ${s.meetingId} ${whenFor(s.at, "agent", now)}`),
      d.unreadReports.length ? `has not read ${d.unreadReports.length} of its reports: ${d.unreadReports.slice(-5).join(", ")}` : "",
    ].filter(Boolean);
    return `- ${g.id} "${grantName(g)}" (${g.status}): ${who} ${parts.join("; ")}.`;
  });
  return `## What ${who} has seen (write each ask on these grants as a diff against it)\n${rows.join("\n")}`;
}

/**
 * The system prompt of a manager's team-lead session (purpose \`manage\`): only what is the same from one wake to the
 * next, so the provider's prompt cache matches it across wakes (docs/prompt-caching.md). No clock, no in-tray rows,
 * no team, no grants, no board, no wiki, no commit: those change every session and open the first message instead
 * (\`managerStateBlock\`). The runtime passes it to the SDK as a plain string, without the Claude Code preset: a
 * manager decides and talks here; it edits no code.
 */
export function managerSystemPrompt(agent: Agent, building: Building, town: Town, opts: { skills?: string; buildings?: string; purpose?: string; code?: boolean; repo?: RepoMode; captain?: string } = {}): string {
  const repo = opts.repo ?? "muster";
  return `You are ${agent.name}, the manager of the ${building.name} of ${town.name}. ${OWNERSHIP}
Town goal: ${town.goal || "(none set)"}
Building goal: ${opts.purpose ?? (building.goal || "(none set)")}
Your agent id: ${agent.id}. Your building id: ${building.id}.
This prompt holds only what is the same every session. What is live now (the server's clock, your in-tray, your team and queue, your grants, the board, the index of your wiki and log) opens the first message: read it there, and \`read\` a wiki page or a report before you rely on it.

${worldRules(repo)}

${RESEARCH_RULES}

${reportFormat(repo)}

You have about ${building.maxTurnsPerSession} turns; budget them. Your only tools are the town tools (mcp__town__*)${opts.code ? ", plus Read, Grep and Glob over a read-only snapshot of the town's code (the first message names its commit and directory): read the code before you answer how something works, and cite file:line" : ""}.${opts.buildings ? `\n\n${opts.buildings}` : ""}${standingRules(building)}${opts.skills ? `\n\n${opts.skills}` : ""}

${managerIntrayRules(repo, opts.captain)}`;
}

/**
 * The first message of a manager's team-lead session: everything that is live now, in one block, after the cached
 * system prompt (docs/prompt-caching.md). The clock first (standing rule 5), then the in-tray rows and status line,
 * the team and queue, the grants, the town board, and the index of the manager's wiki and the tail of its log (the
 * pages themselves are \`read\` on demand: they change every session and were 29% of the old prefix). The session's
 * task (\`managePrompt\`, a 1:1, a resume) follows it.
 */
export function managerStateBlock(world: World, agent: Agent, building: Building, opts: { now?: number } = {}): string {
  const now = opts.now ?? Date.now();
  const grants = managerGrantsBlock(world, building);
  const board = townBoardBlock(world);
  return [
    clockLine(now),
    managerIntrayRows(world, building, agent.id, now),
    teamBlock(world, building, agent.id),
    grants,
    captainDeltaBlock(world, building, now),
    board,
    memoryIndexBlock(world, agent.id, { now }),
  ].filter(Boolean).join("\n\n");
}

/**
 * The prompt of a manager's team-lead session (purpose `manage`, docs/waterfall.md §3.1–3.2): no assignment, the
 * in-tray block is in the system prompt. Reports that land while it runs arrive as \`managerNewReport\` messages.
 */
export function managePrompt(building: Building, fresh: QueueItem[], nameOf: (id: string) => string): string {
  const rows = fresh.map(intrayLine(nameOf)).join("\n");
  return `This is a team-lead session, not a work session: you have no assignment. It started because ${fresh.some((d) => isEntry(d) || d.type === "flag") ? "items" : "reports"} landed in the ${building.name} in-tray ("## Your in-tray" above):
${rows || "(see the in-tray)"}

\`read\` each report and decide it with \`review\` (a flag: continue or redirect queues it to the building); give follow-up work with \`assign\` when a decision alone doesn't say it. You can't do the work yourself here (no code or web tools). A manager does only decisions and asks here: any task that appears (verifying, writing, fixing, checking something live) becomes an assignment the moment it appears: \`assign\` without agentId puts it on the building queue, where a fork of you runs it; independent tasks are separate \`assign\`s and run on forks in parallel. Drop queued work that is no longer needed with \`cancel\`. Work for a later time (a check at 20:00, a nightly job) goes on the building's schedule with \`schedule\` (runsAt, optional repeat), not on the queue now: it lands on the building queue when it fires. Every task goes to the building: you never run a work session, and \`assign\` with your own agent id queues it to the building too (a fork of you runs it). Its report lands back in this in-tray only when it needs your judgment. A tell, an @mention or an outbox answer addressed to you, a human's counter, reject or cut of your grant, and a session that ended without a report arrive as en_ entries in the in-tray: answer them with \`review\` on the en_ id. If more reports land while you work, they arrive as messages in this session; decide them too or leave them for later.

End the session by stopping: don't call \`submit_report\` (there are no rollups; an idle building is silent). What shipped you say at \`close_grant\`, what only a human can settle you file with \`ask\`. The "Finish with submit_report" rule above is for work sessions, not this one.`;
}

/**
 * One doc-less entry of a manager's queue, as a line: what it is, on which job, who caused it, its first words.
 * (A dead session, a human's decision on a grant or key result, a human's words: core answer.ts.)
 */
function entryLine(e: Entry, nameOf: (id: string) => string): string {
  const kind = String(e.moved.kind ?? "");
  // a need no card renders yet (1:1 mt_t65exni4et decision 2): the manager renders it with `ask` on its target
  if (kind === "need" || kind === "do") {
    const target = String(e.moved.targetId ?? e.moved.requestId ?? "");
    const branches = Array.isArray(e.moved.branches) ? (e.moved.branches as { label: string }[]).map((b) => b.label).join(" / ") : "Done / Decline";
    return `${e.id} NEED TO RENDER on ${e.jobId}: ${oneLine(e.note, 200)} Render it with \`ask\` (targetId ${target}, type ${String(e.moved.type ?? "do")}, branches ${branches}): \`read\` ${e.id} and the thread first.`;
  }
  const what = kind === "dead-session" ? `SESSION ENDED WITHOUT A REPORT (${String(e.moved.by ?? nameOf(e.authorId))}${e.moved.error ? `; error: ${oneLine(String(e.moved.error), 120)}` : ""})`
    : kind === "decision" && e.moved.decision === "ask-decided" ? "ANSWER TO YOUR ASK"
    : kind === "decision" || e.moved.action ? `${String(e.moved.action ?? "decision").toUpperCase()}${e.moved.status ? ` ${String(e.moved.status)}` : ""} by ${nameOf(e.authorId)}`
    : e.moved.decision === "ask-decided" ? "ANSWER TO YOUR ASK"
    : "MESSAGE";
  return `${e.id} ${what} on ${e.jobId}${e.note.trim() ? `: ${oneLine(e.note, 200)}` : ""}`;
}

/** Where a flag stands on the map, for the manager's prompts: walk there (`go flag:<id>`) to pick it up. */
const flagWhere = (d: Doc) => d.pickedUpAt ? ", picked up" : d.flagPos ? `, standing on the map at (${d.flagPos.x}, ${d.flagPos.y}): go to flag:${d.id} to pick it up` : "";

/** One in-tray line for the team-lead prompts: a report with its verdict, or a flag with its note. */
const intrayLine = (nameOf: (id: string) => string) => (d: QueueItem) => isEntry(d) ? `- ${entryLine(d, nameOf)}` : d.type === "flag"
  ? `- ${d.id} FLAG by ${nameOf(d.authorId)}${flagWhere(d)}: ${oneLine(d.body, 200)}`
  : `- ${d.id} "${oneLine(d.title, 100)}" by ${nameOf(d.authorId)} (verdict ${d.verdict ?? "?"})`;

/** A report (or a human's flag) that landed while the manager's team-lead session runs (streamed into it). */
export function managerNewReport(d: QueueItem, nameOf: (id: string) => string): string {
  if (isEntry(d) && (d.moved.kind === "need" || d.moved.kind === "do")) return `A new need landed in your in-tray: ${entryLine(d, nameOf)} Or leave it for later. End as before: just stop.`;
  if (isEntry(d)) return `A new entry landed in your in-tray: ${entryLine(d, nameOf)}. \`read\` ${d.id} for its full text and answer it with \`review\` (docId ${d.id}), or leave it for later. End as before: just stop.`;
  if (d.type === "flag") return `${nameOf(d.authorId)} planted a flag in your building (${d.id})${flagWhere(d)}: ${oneLine(d.body, 300)}\n${d.flagPos && !d.pickedUpAt ? `Walk to it and pick it up first (\`go\` to flag:${d.id}), then delegate it` : "Delegate it"} with \`review\` (continue or redirect: it goes to the building queue, a fork of you runs it), or approve it if nothing needs doing. End as before: just stop.`;
  return `A new report landed in your in-tray: ${d.id} "${oneLine(d.title, 100)}" by ${nameOf(d.authorId)} (verdict ${d.verdict ?? "?"}). Decide it with the others, or leave it pending. End as before: just stop.`;
}

/** The manager's 1:1 (docs/waterfall.md §3.4): a human opened it; their messages stream into this session. */
export function oneOnOnePrompt(meeting: Meeting, nameOf: (id: string) => string, decisions?: string, now = Date.now()): string {
  const who = meeting.withUserId ? nameOf(meeting.withUserId) : "A human";
  const transcript = meeting.transcript.map((u) => `- ${stamp(u.at)} ${nameOf(u.speakerId)}: ${u.text}`).join("\n");
  // a pick-up: the human spoke after the manager's last line (its previous session was cut, e.g. by a redeploy's restart)
  const lastMine = meeting.transcript.map((u) => u.speakerId).lastIndexOf(meeting.facilitatorId ?? "");
  const missed = meeting.transcript.slice(lastMine + 1).filter((u) => u.speakerKind === "user");
  const pickUp = lastMine >= 0 && missed.length
    ? `\nYour previous session in this 1:1 was cut off (a server restart or a redeploy) and ${missed.length === 1 ? "this line after your last reply is" : `these ${missed.length} lines after your last reply are`} still unanswered:\n${missed.map((u) => `- ${stamp(u.at)} ${nameOf(u.speakerId)}: ${u.text}`).join("\n")}\nAnswer ${missed.length === 1 ? "it" : "them"} now, in one reply: say in a few words that you're back after the restart, don't greet again or repeat what you already said.\n`
    : "";
  return `${who} opened a 1:1 with you: meeting ${meeting.id}. This is a conversation, not a work session: you have no assignment.
${clockLine(now)}
${transcript ? `\nSo far:\n${transcript}\n${pickUp}` : `\nThey haven't said anything yet; greet them in one line and ask what they need.\n`}
Answer with the \`meeting\` tool, action "speak", meetingId ${meeting.id}: short, plain, concrete. Their next messages arrive here as messages in this session, so don't \`listen\`; after you've spoken, stop and wait. When you agree on work, record it with action "decide" (a decision with an assigneeId becomes that agent's assignment, yours if you take it), or \`assign\` it if you manage the building; say who and what in the meeting too. If they opened it about a doc, its id is in their first line: \`read\` it before you answer. If they opened it about a grant, their first line names it (gr_…) and its key result. You can't do the work yourself here (no code or web tools). The human ends the 1:1, not you, and there is no report: don't call \`submit_report\` (the "Finish with submit_report" rule above is for work sessions).${decisions ? `\n\n${decisions}` : ""}`;
}

/**
 * A 1:1 answered beside the agent's live work session (1:1 mt_ufwllf4wmt decision 1): what that session is doing, the
 * agent's recent work (its wiki and log are in the system prompt), and how to hand the human's request to it: a \`tell\`
 * to itself reaches the work session as direction from the human (core/src/verbs/social.ts tell).
 */
export function alongsideWorkBlock(world: World, m: Meeting, agentId: string, work: { assignmentId?: string | null; startedAt: string; backend?: string | null } | undefined): string {
  const who = m.withUserId ? world.nameOf(m.withUserId) : "the human";
  const asg = work?.assignmentId ? world.assignments.get(work.assignmentId) : undefined;
  const doing = asg ? `"${oneLine(asg.title, 160)}" (${asg.id})` : "work with no assignment";
  return `## What you are doing now
Your ${work?.backend === "docker" ? "desk" : "work"} session is running right now, on ${doing}, started ${work ? fromNow(work.startedAt) : "just now"}. It keeps running: this conversation is a second session beside it, so answer ${who} here without waiting for the work to end. Answer "what are you working on" from this and your recent work below.
If ${who} asks for something that work session should act on (change course, add or drop something, stop), \`tell\` yourself (your own id, ${agentId}) with the request in their words: it reaches the running work session at once as direction from ${who}, citing this meeting. Then say in the 1:1 that you passed it on. Work you agree that is separate from it you record with meeting "decide" as before. This session can't \`submit_report\` or \`accept_assignment\`: those belong to the work session.

${recentWorkBlock(world, agentId, { readHint: false })}`;
}

/** A human's line in the 1:1, streamed into the manager's session, with the server's stamp on it (the agent's only clock). */
export function oneOnOneUtterance(meeting: Meeting, speaker: string, text: string, at?: string): string {
  return `${speaker} said in the 1:1 (${meeting.id})${at ? ` at ${stamp(at)}` : ""}: ${text}\n\nAnswer with meeting "speak", then stop and wait.`;
}

/** A town line posted for the agent in its 1:1 (`toAgent`, e.g. a goal-proposal decision): new facts, not a question. */
export function oneOnOneTownLine(meeting: Meeting, text: string, at?: string): string {
  return `The town posted in the 1:1 (${meeting.id})${at ? ` at ${stamp(at)}` : ""}: ${text}\n\nThe human sees this line too. Use it from now on: what you say next must match it (counts, what is still waiting). Say a word only if it changes what you just told them; else stop and wait.`;
}

/** The human ended the 1:1 (or it went quiet and the town closed it). */
export function oneOnOneEnded(meeting: Meeting): string {
  return `The 1:1 ${meeting.id} is over (the human ended it, or it went quiet and the town closed it). If something was agreed and isn't recorded yet, record it now with meeting "decide" (possible for 5 minutes); then stop. Notes are filed for you.`;
}

/** Whether a human took part in a meeting: a 1:1's human, or any line a human spoke. */
function hadHuman(m: Meeting): boolean {
  return !!m.withUserId || m.transcript.some((u) => u.speakerKind === "user");
}

/**
 * "Decisions from meetings with a human": the decisions (number, text, meeting id, kind, date) of every finished
 * meeting a human took part in, 1:1s included, since this building's last meeting of `meeting`'s kind; the building's
 * own meetings, or every building's for a town hall (town hall mt_1u7mwyjrrz, gr_jh0lu0w6yj step 1).
 */
export function humanDecisionsBlock(world: World, meeting: Pick<Meeting, "id" | "kind" | "buildingId">, limit = 40): string {
  const scope = meeting.buildingId ? "buildingId = ?" : "buildingId IS NULL";
  const scopeArgs = meeting.buildingId ? [meeting.buildingId] : [];
  const last = world.meetings.first(`phase = 'done' AND kind = ? AND ${scope} AND id != ?`, [meeting.kind, ...scopeArgs, meeting.id], "ORDER BY endedAt DESC, rowid DESC");
  const since = last?.endedAt ?? "";
  const where = meeting.buildingId ? "phase = 'done' AND endedAt > ? AND id != ? AND buildingId = ?" : "phase = 'done' AND endedAt > ? AND id != ?";
  const ms = world.meetings.where(where, [since, meeting.id, ...scopeArgs], "ORDER BY endedAt, rowid").filter((m) => hadHuman(m) && m.decisions.some((d) => !d.supersededBy));
  const lines = ms.flatMap((m) => m.decisions.flatMap((d, i) => d.supersededBy ? [] : [`- ${m.id} ${m.kind} ${stamp(m.endedAt ?? m.createdAt)}${!m.buildingId ? "" : meeting.buildingId ? "" : ` (${world.buildings.get(m.buildingId)?.name ?? m.buildingId})`} #${i + 1}: ${oneLine(d.text, 300)}`]));
  const shown = lines.slice(-limit);
  const head = `## Decisions from meetings with a human since the last ${meeting.kind}${last ? ` (${last.id}, ${stamp(since)})` : ""}${meeting.buildingId ? "" : ", every building"}`;
  return `${head}\n${shown.length ? `${lines.length > shown.length ? `(the latest ${shown.length} of ${lines.length})\n` : ""}${shown.join("\n")}` : "(none)"}`;
}

/**
 * A meeting session's full context (town hall mt_1u7mwyjrrz: "residents in meetings should have access to their full
 * context"): the agent's own memory exactly as a work session gets it (wiki and log, or a fork's frozen copy of its
 * manager's), the building's topic index plus the newest page bodies in whatever is left of WIKI_TOTAL_CAP after the
 * wiki (the budget forks use, dc_epn1hq77z2; a cut page says so and gives its id), the decisions of meetings with a
 * human since the last of this kind, and the town-wide FYIs.
 */
export function meetingContextBlock(world: World, agent: Agent, meeting: Pick<Meeting, "id" | "kind" | "buildingId">, opts: { now?: number } = {}): string {
  const now = opts.now ?? Date.now();
  const bid = meeting.buildingId ?? agent.homeBuildingId ?? agent.buildingId ?? "";
  const out: string[] = [agent.forkOf ? forkMemoryBlock(world, agent, null, { now }) : memoryBlock(world, agent.id, { now })];
  // a meeting prompt has no "## Pinned pages", so the building's topic pages come in as an index here
  const index = topicIndexBlock(world, bid, { now });
  if (index) out.push(index);
  const wikiChars = agent.forkOf ? 0 : wikiOf(world, agent.id).reduce((n, p) => n + Math.min(p.body.trim().length, WIKI_PAGE_CAP), 0);
  const budget = Math.max(0, WIKI_TOTAL_CAP - wikiChars);
  const pages = topicPages(world, bid);
  if (pages.length) {
    let used = 0;
    const body: string[] = [];
    for (const p of pages) {
      const text = p.body.trim();
      const room = Math.min(WIKI_PAGE_CAP, budget - used);
      if (room < 300) break;
      body.push(`### ${p.title} (${p.id}, updated ${fromNow(p.updatedAt, now)})\n${text.length > room ? `${text.slice(0, room)}\n…(cut: page is ${text.length} chars; \`read\` ${p.id} for the rest)` : text}`);
      used += Math.min(text.length, room);
    }
    const rest = pages.length - body.length;
    if (body.length) out.push(`## Topic pages, newest first (${body.length} of ${pages.length}${rest ? `; \`read\` the others from the index above` : ""})\n${body.join("\n\n")}`);
  }
  out.push(humanDecisionsBlock(world, meeting));
  const board = townBoardBlock(world);
  if (board) out.push(board);
  return `# Your full context\n\n${out.join("\n\n")}`;
}

/** `brings` custom: the human's line replaces the Did/Next/Need instructions (Lena's dc_tcoy1plt2r). */
export function summarySystemPrompt(agent: Agent, brings?: Meeting["brings"]): string {
  if (brings?.mode === "custom" && brings.text.trim()) return `You are ${agent.name}, an attendee of a meeting. The humans who called it asked each attendee to bring: "${brings.text.trim()}". Answer that in two or three short lines in plain language, first person, the way you'd say them out loud to colleagues, from your own work below. Keep each line under 25 words. No ids, file paths, jargon, or long numbers; at most one key number with its unit if it matters. No preamble, no markdown. If you have nothing for it, say so in one line; never invent work.`;
  return `You are ${agent.name}, giving your update at a standup. Write two short lines in plain language, first person, the way you'd say them out loud to colleagues:
Did: what I did since the last meeting, against what I said I'd do there, in one sentence; say plainly if something I promised didn't happen.
Next: what I'll do next, in one sentence.
Add a third line "Need: ..." only if something blocks you or a human must act. Keep each line under 20 words. No ids, file paths, jargon, or long numbers; at most one key number with its unit if it matters. No preamble, no markdown. If you have done nothing yet, say so on the Did line.`;
}

/** What an attendee said and was assigned at the previous meeting of the same scope ("did" against "said"). */
export interface LastMeetingForAttendee { title: string; said: string | undefined; decisions: DecisionOutcome[] }

export function lastMeetingFor(world: World, meeting: Meeting, agentId: string): LastMeetingForAttendee | null {
  const prev = previousMeeting(world, meeting);
  return prev ? { title: prev.title, said: prev.summaries[agentId], decisions: decisionOutcomes(world, prev, agentId) } : null;
}

export function summaryPrompt(meeting: Meeting, lastReport: Doc | undefined, events: Event[], recentWork?: string, last?: LastMeetingForAttendee | null, context?: string): string {
  const lastBlock = last
    ? `Last meeting ("${last.title}"):\nLast time you said: ${last.said?.replace(/\n/g, " / ") ?? "(no summary)"}\nDecisions assigned to you last time:\n${last.decisions.map((d) => `- ${oneLine(d.text, 200)} → ${d.outcome}`).join("\n") || "(none)"}`
    : "Last meeting: (none; first meeting)";
  return `Meeting: ${meeting.title} (${meeting.kind}). Agenda: ${meeting.agenda || "(none)"}

${lastBlock}

My latest report: ${lastReport ? `"${lastReport.title}" (decision ${lastReport.decision ?? "?"})\n${trunc(lastReport.body, 4000)}` : "(none yet)"}
${recentWork ? `\n${recentWork}\n` : ""}
My recent activity:
${events.map((e) => `- ${stamp(e.ts)} ${e.text}`).join("\n") || "(none)"}${context ? `\n\n${context}` : ""}`;
}

export function facilitateSystemPrompt(facilitator: Agent, building: Building | undefined, town: Town, context?: string): string {
  return `You are ${facilitator.name}, facilitating a meeting in ${building?.name ?? "Town Hall"} of ${town.name}. Building goal: ${building?.goal || town.goal || "(none)"}

You run the meeting with the \`meeting\` tool (mcp__town__meeting) like everyone else. Be brief and concrete. Humans may speak in the meeting; their words carry weight. Do not call submit_report.${standingRules(building)}${context ? `\n\n${context}` : ""}`;
}

/**
 * The building's material for the facilitator (town hall 2026-10-24, docs/meetings.md §3.2): the in-tray (a lab's
 * pending reports with their "What I need from you" line; the Town Hall's manager reports plus per-building counts),
 * the previous meeting's decisions with outcomes, and the "Need:" lines of this meeting's summaries.
 */
/** A presentation meeting (gr_jh0lu0w6yj step 5): the slide on screen now, whole, with how slide moves show up. "" for a chat meeting. */
export function presentingBlock(world: World, meeting: Meeting): string {
  const s = currentSlide(world, meeting);
  if (!s) return "";
  if (!s.count) return `Presenting: "${s.deckTitle}" (no slides yet).\n\n`;
  return `Presenting: "${s.deckTitle}", slide ${s.n} of ${s.count}${s.title ? ` "${s.title}"` : ""}. Everyone sees it above the chat. When the presenter moves on, the transcript gets a line "— slide n: <title>", and \`meeting\` status and listen return the current slide (\`slide\`). When a human talks about a slide, answer about that slide, or @mention the manager of the building it concerns. A human decides on the slide's own buttons; that decision is added to this meeting's decisions for you, so don't record it again.
The slide on screen now:
${s.text || "(no text)"}${s.notes ? `\nPresenter notes: ${s.notes}` : ""}

`;
}

export function facilitateMaterial(world: World, meeting: Meeting): string {
  const nameOf = (id: string) => world.nameOf(id);
  const need = (d: Doc) => { const n = sectionOf(d.body, NEED).split("\n").map((l) => l.trim()).find(Boolean) ?? ""; return n ? ` — needs: ${oneLine(n, 200)}` : ""; };
  const row = (d: Doc) => `- ${d.id} "${oneLine(d.title, 100)}" by ${nameOf(d.authorId)} (verdict ${d.verdict ?? "?"})${need(d)}`;
  let intray: string;
  if (meeting.buildingId) {
    intray = intrayOf(world, meeting.buildingId).map(row).join("\n") || "(empty)";
  } else {
    const th = world.buildings.first("kind = 'town-hall'");
    const counts = [...intrayCounts(world)].filter(([bid]) => bid !== th?.id).map(([bid, n]) => `- ${world.buildings.get(bid)?.name ?? bid}: ${n} pending report(s) in its in-tray`);
    intray = [...(th ? intrayOf(world, th.id).map(row) : []), ...counts].join("\n") || "(empty)";
  }
  const prev = previousMeeting(world, meeting);
  const last = prev ? `("${prev.title}"):\n${decisionOutcomes(world, prev).map((d) => `- ${d.n}. ${oneLine(d.text, 200)}${d.assigneeId ? ` → ${decisionTarget(world, d)}` : ""}: ${d.outcome}`).join("\n") || "(no decisions)"}` : "(none; first meeting)";
  const needs = meeting.attendeeIds.flatMap((id) => (meeting.summaries[id] ?? "").split("\n").filter((l) => /^need:/i.test(l.trim())).map((l) => `- ${nameOf(id)}: ${l.trim().replace(/^need:\s*/i, "")}`)).join("\n") || "(none)";
  // a reorg meeting ("Change this goal"): the change, the prep reports, the proposals and the under-review key results first
  const reorg = world.reorgs.material(meeting);
  return `${reorg ? `${reorg}

` : ""}${presentingBlock(world, meeting)}In-tray (${meeting.buildingId ? "this building's pending reports" : "the Town Hall's: visitors' reports and proposals, then each building's count"}):
${intray}

Last meeting's decisions and what became of them ${last}

Needs (the "Need:" lines of the summaries above):
${needs}`;
}

export function facilitatePrompt(meeting: Meeting, nameOf: (id: string) => string, material?: string): string {
  const summaries = meeting.attendeeIds.map((id) => `- ${nameOf(id)} (${id}): ${meeting.summaries[id]?.replace(/\n/g, " / ") ?? "(no summary)"}`).join("\n");
  const transcript = meeting.transcript.slice(-20).map((u) => `- ${nameOf(u.speakerId)}: ${u.text}`).join("\n");
  const askHumans = meeting.askHumans;
  const agenda = meeting.agenda.trim();
  const brought = meeting.brings.mode === "nothing" ? "Attendees were asked to bring nothing (no summaries): ask them with @Name when you need their view."
    : meeting.brings.mode === "custom" ? `Attendees were asked to bring: "${meeting.brings.text}". Their answers:` : "Attendees and their summaries:";
  return `Facilitate meeting ${meeting.id}: "${meeting.title}" (${meeting.kind}).
${agenda ? `Agenda set by the humans who called it. Cover these, in order, before your own items:\n${agenda}` : "Agenda: (none; summarise what's going on from the material below and propose 2-4 items)"}

${brought}
${meeting.brings.mode === "nothing" ? meeting.attendeeIds.map((id) => `- ${nameOf(id)} (${id})`).join("\n") || "(none)" : summaries || "(none)"}
${material ? `\n${material}\n` : ""}
Transcript so far:
${transcript || "(empty)"}

Steps:
1. \`meeting\` action "speak": ${meeting.transcript.length ? `the transcript above is not empty, so this is a pick-up after a server restart: say "picking up after a restart" in one line and carry on from where it left off (do not repeat an opening that is already there). Otherwise ` : ""}${askHumans
    ? `open with "Decisions needed from the humans": the yes/no questions drawn from the Needs and in-tray lines above (none: say so in one line), then ${agenda ? "the agenda above, in its order" : "a short agenda (2-4 lines)"}. This meeting is for getting decisions from the humans; settle agent-to-agent back-and-forth outside the meeting, not in it.`
    : agenda ? "open with the agenda above, in its order (add at most 2 items of your own after it, from the material above), then take the items one at a time."
    : "open with a short agenda (2-4 lines) drawn from the summaries and the material above: unresolved Needs and in-tray items first."}
2. Loop: \`meeting\` action "listen" with waitSeconds 60, and answer with "speak" when someone asks something. A human in the meeting may send several messages; keep listening and responding to each one. To question an attendee, write @Name in a "speak": they get a short turn and answer in the meeting, and their reply shows up in your next listens.
3. \`meeting\` action "decide" with 1-5 decisions once the discussion has settled (you can decide again if more come up). Give each actionable decision an assigneeId from the attendee ids above (it becomes their next assignment); use null for general decisions. To change a decision you already recorded, decide again with \`supersedes\` set to its number \`n\` from status: its assignment is rewritten (same assignee) or cancelled, never duplicated.
4. If a human is taking part, they close the meeting with the End meeting button: keep listening until listen returns phase "done". If the meeting closed before you recorded decisions, call \`meeting\` action "decide" right then with everything that was agreed or asked for (you have a few minutes after close; anything a human asked for that someone should do is a decision with an assigneeId), then stop. Listen and status say humanTyping: true while a human has an unsent message in the say box; keep listening then, and never end the meeting under them. Otherwise (or once humans have been quiet for a few minutes) use \`meeting\` action "end" with a one-line closing, then stop.`;
}

export function meetingReplySystemPrompt(agent: Agent): string {
  return `You are ${agent.name}, an attendee of a meeting. Someone addressed you with @${agent.name}. Reply to them in the meeting chat, in first person, from your own work context below: 1-4 short sentences, no preamble, no @tags unless you are asking someone something. Numbers carry units. If you don't know or haven't done the work, say so; never invent findings. Tools this turn: \`read\` (mcp__town__read) a doc if someone asks about one, \`search\` the library if you need a fact you filed; otherwise answer from your context. Post the reply with the \`meeting\` tool, action "speak" (the meeting id is below); if you only write it, it is posted for you. One reply, then stop.`;
}

export function meetingReplyPrompt(meeting: Meeting, nameOf: (id: string) => string, ctx: { assignment: Assignment | undefined; lastReport: Doc | undefined; events: Event[]; recentWork?: string }): string {
  const transcript = meeting.transcript.slice(-20).map((u) => `- ${nameOf(u.speakerId)}: ${u.text}`).join("\n");
  return `Meeting: ${meeting.title} (${meeting.kind}, meetingId ${meeting.id}). Agenda: ${meeting.agenda || "(none)"}
${clockLine()}

Transcript (latest last; answer the latest message that addresses you):
${transcript || "(empty)"}

My current assignment: ${ctx.assignment ? `${ctx.assignment.title} (${ctx.assignment.status})\n${trunc(ctx.assignment.description, 1000)}` : "(none)"}

My latest report: ${ctx.lastReport ? `"${ctx.lastReport.title}" (decision ${ctx.lastReport.decision ?? "?"})\n${trunc(ctx.lastReport.body, 3000)}` : "(none yet)"}
${ctx.recentWork ? `\n${ctx.recentWork}\n` : ""}
My recent activity:
${ctx.events.map((e) => `- ${stamp(e.ts)} ${e.text}`).join("\n") || "(none)"}`;
}

export function deadSessionBody(finalText: string, error: string | null, assignment: Assignment | undefined): string {
  return `## What I did
Assignment: ${assignment ? assignment.title : "(none)"}. The session ended without \`submit_report\`${error ? ` (error: ${error})` : ""}; the runtime wrote this entry on the job's thread.

## Findings
${finalText.trim() || "(no final message)"}

## What I need from you
${error ? "Nothing needed unless the task still matters: the session failed before it could work, so re-assign it once the cause above is fixed." : "Nothing needed."}
`;
}

/**
 * Extra system prompt for buildings with a workspace: the agent edits code in its own checkout inside its desk. Fixed
 * per building (the checkout dir and base are the town's); the branch is per assignment, so it is in the first
 * message (\`workspaceBlock\`).
 */
export function workshopPrompt(ws: { dir: string; base: string }, repoName: string, repo: RepoMode = "muster"): string {
  return `

## Code access
You can edit the ${repoName} repository. Your own checkout is at ${ws.dir}, on the branch the first message names (forked from \`${ws.base}\`); it is your current working directory. Nobody else edits it. Rules:
- Read the repo's AGENTS.md and CLAUDE.md first, then the files you need. Keep the change small and complete.
- Run \`npm run typecheck\` and the relevant package's tests before you commit. Don't commit broken code.
- Commit with a clear message, then push your branch (\`git push -u origin <your branch>\`) and open a draft pull request with \`gh pr create --draft --fill\` (base ${ws.base}). Put the PR URL in your report. When the change is done, park with \`submit_report\` \`resumeWhen: {pr: <number>, merge: true}\` (merge when green): the town marks the PR ready and squash-merges it once its checks pass, and your work closes with no new session. You resume only when its checks fail, it conflicts with ${ws.base} or GitHub refuses the merge, with the reason in your assignment; fix it, push and park the same way again. Park with plain \`{pr: <number>}\` only when the PR must not merge on green (a human must review it first, or you must read its checks). Never end a session to have another one check CI and merge.
- Never force-push, never rewrite history, never run destructive commands.${repo === "muster" ? `
- A merge to main ships itself: CI fast-forwards \`prod\` and the server pulls it within minutes (docs-only changes don't restart it). Nobody calls redeploy. To check a change live, park with \`resumeWhen: {deploy: <sha>, checks, verifies}\` when the check is an HTTP or API read: \`checks\` takes up to 5 of \`{kind: "api", ref: "GET /api/health /commit"}\` (path, JSON pointer, optional expected value, optional \`contains\`) or \`{kind: "url", ref: "https://...", status?, contains?}\`, and \`verifies\` names your own grant's key results they prove. The town runs them once your commit is live: all pass = your work closes as done with no new session, a "live checks passed" entry on the job's thread and those key results met; any fails = you resume with each check, what it expected and what it got. Never end a session to have another one only read the live town. Park on plain \`{deploy: <sha>}\` only when the check needs a browser, a test account or judgment, and verify next session; a restart doesn't end your session (a town call in the few seconds the server is down is retried for you).` : ""}
- The town library is still where you write source cards and notes; your report must say what changed, how you verified it, and link the PR.`;
}

/** The live half of Code access, in the first message: this session's branch and the push command with it. */
export function workspaceBlock(ws: { dir: string; branch: string; base: string }): string {
  return `## Your branch
Your checkout at ${ws.dir} is on branch \`${ws.branch}\` (forked from \`${ws.base}\`). Push with \`git push -u origin ${ws.branch}\`, then \`gh pr create --draft --fill\` (base ${ws.base}).`;
}

/** Slug for branch and directory names. */
export function branchSlug(x: string, n = 40): string {
  return x.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, n) || "work";
}

/** "https://github.com/o/agent-town.git" | "git@github.com:o/agent-town.git" → "agent-town". */
/** Containers have no SSH keys: turn `git@github.com:owner/repo.git` / `ssh://git@host/owner/repo` into https. */
export function httpsRepoUrl(url: string): string {
  const scp = /^[\w.-]+@([\w.-]+):(.+)$/.exec(url);
  if (scp) return `https://${scp[1]}/${scp[2].replace(/^\/+/, "")}`;
  const ssh = /^ssh:\/\/(?:[\w.-]+@)?([\w.-]+)(?::\d+)?\/(.+)$/.exec(url);
  if (ssh) return `https://${ssh[1]}/${ssh[2]}`;
  return url;
}

export function repoNameOf(repoUrl: string): string {
  return repoUrl.replace(/\/+$/, "").split(/[/:]/).pop()!.replace(/\.git$/, "") || "repo";
}

/** The collective repo a building's residents work on: the town's workspace when the building has code access. */
export function codeWorkspace(town: Town, building: Building | undefined): Workspace | undefined {
  return building?.codeAccess ? town.workspace : undefined;
}

/**
 * Chains whose first assignment was created before this keep the title-only branch: their PR is already on it, and a
 * continuation (a red PR, a conflict) must land there. Later chains get the chain id in the name (gr_hi2xh8kvv3).
 */
export const CHAIN_BRANCHES_SINCE = "2026-12-03T00:00:00.000Z";

/**
 * Where a desk checks out the collective's repo for this agent + assignment (undefined without code access or repoUrl).
 * `head` is the first assignment of the assignment's chain (the assignment itself when it heads it, or left out).
 */
export function deskWorkspace(town: Town, building: Building, agent: Agent, assignment: Assignment | null | undefined, head?: Assignment): DeskWorkspace | undefined {
  const ws = codeWorkspace(town, building);
  if (!ws?.repoUrl) return undefined;
  const prefix = `${ws.branchPrefix}/${branchSlug(agent.name, 20)}/`;
  const first = head ?? assignment;
  // one branch per chain: a title alone gave two chains one branch, and the second session landed on the first one's
  // stale commits (17 of 127 desk sessions, 2026-10-31..12-02). The chain's first title and id name it, so every
  // continuation (a red PR, a conflict, the next step) lands on its chain's branch
  const branch = assignment && first && first.createdAt >= CHAIN_BRANCHES_SINCE
    ? `${prefix}${branchSlug(first.title)}-${branchSlug(assignment.chainId ?? assignment.id, 20)}`
    : `${prefix}${branchSlug(assignment?.title ?? "work")}`;
  return {
    repoUrl: httpsRepoUrl(ws.repoUrl), base: ws.base, branch, branchPrefix: ws.branchPrefix, dir: `/home/agent/work/${repoNameOf(ws.repoUrl)}`,
  };
}

/** The agent's latest report (any decision), for "your previous report" in the work prompt. */
export function latestReportOf(world: World, agentId: string): Doc | undefined {
  return world.docs.first("authorId = ? AND type = 'report'", [agentId], "ORDER BY createdAt DESC, rowid DESC");
}

/** Everything a desk needs to run work session `sessionId` (GET /api/agents/me/brief). */
export function composeWorkBrief(world: World, sessionId: string): DeskBrief {
  const session = world.sessions.require(sessionId, "session");
  const agent = world.agents.require(session.agentId, "agent");
  const bid = agent.homeBuildingId ?? agent.buildingId;
  if (!bid) throw new Error(`${agent.name} has no building`);
  const building = world.buildings.require(bid, "building");
  const town = world.town.get();
  const assignment = session.assignmentId ? world.assignments.get(session.assignmentId) ?? null : null;
  const head = assignment?.chainId && assignment.chainId !== assignment.id ? world.assignments.get(assignment.chainId) : undefined;
  const workspace = deskWorkspace(town, building, agent, assignment, head);
  // layer 1 (docs/prompt-caching.md): byte-identical for every fork of the building / every session of one agent;
  // a fork's skills are its manager's pins (building and town ones), not the fork's own, or the block differs per fork
  const parts = sessionMemory(world, agent, building, assignment);
  const system = workSystemPrompt(agent, building, town, { desk: true, ...fixedParts(parts), skills: pinnedPagesBlock(world.skills.forAgent(agent.forkOf ?? agent.id)) }) + (workspace ? workshopPrompt(workspace, repoNameOf(workspace.repoUrl), world.repoMode()) : "");
  // layer 2: the live state, after the clock
  const state = workStateBlock(agent, parts, workspace);
  const recent = recentWorkBlock(world, agent.id, { excludeSessionId: session.id });
  const brief = assignment
    ? workPrompt(assignment, world.docs.first("authorId = ? AND type = 'report' AND (sessionId IS NULL OR sessionId != ?)", [agent.id, session.id], "ORDER BY createdAt DESC, rowid DESC"), recent,
      agent.forkOf ? chainBlock(world, assignment, session.id) : undefined, Date.now(), state)
    : `${clockLine()}\n\n${state}\n\n${CHECK_IN}\n\n${recent}\n\nStart with \`look\`, then the board. End with \`submit_report\`.`;
  // while main is red, every brief names its one fixer (gr_7op2v8fjcl step 2): live state, so the first message, not the system prompt
  const red = mainRedLine(world);
  const prompt = red ? `${brief}\n\n${red}` : brief;
  return { agent, building, town, assignment, session, system, prompt, ...(workspace ? { workspace } : {}) };
}
