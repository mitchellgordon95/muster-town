/**
 * The Secretary (grant gr_kdlogzzo5s, design dc_8gbluwrdgi; town hall mt_v09cn7a8yr decision 3): a Town Hall resident
 * beside the Planner (who stays its manager) that keeps the humans' in-tray digestible. Since legible delegation step 5
 * (docs/legible-delegation.md §6) it operates the stream of asks instead of writing a digest card, on Fable (Mitchell:
 * "the secretary should be fable by default. this kind of high-level judgment work i think requires that level of
 * competence."):
 *
 * - **Rank** (`RANK_RUN_PROMPT`): reads the open asks (`rank` with no arguments), sets each one's `rank`, defers an ask
 *   that is moot until another resolves (`deferAsk`), and files the money slate (fund now, hold until, skip) as a
 *   `slate` notice citing ask ids (`applyRank`). It runs on events, not a schedule (grant gr_mcuj10tupi): a human's
 *   decision (`afterDecision`), a new ask (`afterNewAsk`, in 15-minute batches), an overdue need (`needsOverdue`) and a
 *   "Rank now" press (`pressRank`) each queue one run
 *   of the Town Hall's own job (jb_town-hall, rule building), capped at RANK_TOKENS_PER_RUN by the run itself
 *   (`runCapTokens`; `townHallRun`). No daily schedule is made and no retainer is asked; the old "Daily ask ranking"
 *   schedule, while one is still live, runs as before. "Rank now" is refused when nothing changed since the last
 *   ranking (`rankNothingNew`).
 * - **Surface patterns** (the weekly run, `PATTERN_RUN_PROMPT`): reads the week's asks, shipped notices and events and files one
 *   `pattern` notice of convergences and repeats (`filePattern`), with an optional rule as a policy ask.
 * - **Propose a rule**: only from the pattern note's rule (never after a decided policy ask or `act_in_1on1`), the policy
 *   ask on a rule, with the Secretary's own card (`proposeRule`; the town writes none); deciding "Add" appends the line to the policy ledger (a Town Hall doc
 *   of type `policy`, a town pin always on: its rule lines are in every session's "## Pinned pages"). It never appends on its own.
 *
 * - **Render the backstop** (1:1 mt_t65exni4et decision 2 point 3): a need its manager left unrendered for an hour (the
 *   Town Hall's own after TOWN_HALL_NEED_GRACE_MS) (`overdueNeeds`) queues one run (`needsOverdue`, from the runtime
 *   tick), cancelled while still queued if its needs got cards meanwhile; `rank` with `render` files the card and the
 *   manager is told.
 *
 * It never funds, continues, cuts or approves anything: the humans decide every ask. The `digest` doc type stays
 * readable for old cards; nothing writes one any more.
 */
import { grantName, isGone, NOT_GONE, Agent, type Ask, type Assignment, type DigestRunView, type Doc, type Grant, type Meeting, type Notice, type Schedule } from "@muster-town/schema";
import { askGoalDepth, askGoalId, deferAsk, entriesSinceCard, foldAsk, overtakeAsk, rankedAsks, rewriteAsk, setRank } from "./asks.ts";
import { askOnOwnNeed, renderNeed, secondCardRefused } from "./ask-verb.ts";
import { createAssignment, createDoc, managerAgentOf, sendMessage, setAssignmentStatus, updateDoc } from "./domain.ts";
import { openNeed, overdueNeeds, type Need } from "./needs.ts";
import { syncManagerRoles } from "./entities.ts";
import { AppError, badRequest, forbidden } from "./errors.ts";
import { fileNotice } from "./notices.ts";
import { appendEntry } from "./jobs.ts";
import { humanOrigin } from "./origin.ts";
import { overtakeCandidates, type AskFacts } from "./overtake.ts";
import { healthLine, townHealth } from "./health.ts";
import { legibleMeasures } from "./measures.ts";
import { queueHealthBlock } from "./queue-health.ts";
import { holderOf } from "./permissions.ts";
import { canDecideRetainer } from "./retainers.ts";
import { createSchedule, raiseRetainerPerRun } from "./schedules.ts";
import { stamp, utcDate, whenFor } from "./time.ts";
import { newId, nowIso, truncate } from "./util.ts";
import { TOWN_HALL_ID } from "./world/layout.ts";
import type { World } from "./world.ts";

const SECRETARY_TITLE = "Secretary";
/** The Secretary and its runs: Fable (docs/legible-delegation.md §6, §10). Its judgment is the product; never the cheap model. */
export const SECRETARY_MODEL = "claude-fable-5-1";
/** One Secretary run on Fable reads the open asks and the money history and writes ranks and a slate: est. 40,000 Bank tokens, each run's standing cap (`runCapTokens`). */
export const RANK_TOKENS_PER_RUN = 40_000;
/** One weekly pattern run reads a week of asks, shipped notices and events and writes one notice: est. 60,000 Bank tokens. */
const PATTERN_TOKENS_PER_RUN = 60_000;
const RANK_SCHEDULE_TITLE = "Daily ask ranking";
/** A ranking run with no schedule behind it ("Rank now"; grant gr_mcuj10tupi): one under way at a time is found by it. */
const RANK_RUN_TITLE = "Rank the open asks";
const PATTERN_SCHEDULE_TITLE = "Weekly pattern note";
/** The weekly schedule runs this long (a schedule is renewed on purpose; MAX_SCHEDULE_DAYS is 90). */
const PATTERN_DAYS = 84;
const WEEK_MS = 7 * 24 * 3_600_000;

const DIRECTION = "Keep the humans' decision queue in order: rank the open asks as they arrive and as decisions land, with a money slate (fund, hold, skip), note the week's patterns, propose rules for the policy ledger, and in a 1:1 act only on what the human said.";

const fmt = (n: number) => n >= 1_000_000 ? `${(n / 1_000_000).toFixed(2).replace(/\.?0+$/, "")}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n);
const oneLine = (s: string, max = 140) => { const t = s.replace(/\s+/g, " ").trim(); return t.length > max ? `${t.slice(0, max - 1)}…` : t; };

/**
 * The ranking rule (Mitchell, 1:1 mt_mjxwzdhhd7): the collective's own goal tree, never a ledger line. Every ranking
 * (the daily run, the decision run, the 1:1) orders by it; a new ask's default rank at filing (`rankOnFiling`) is its
 * first clause in code.
 */
export const RANK_RULE = "this collective's own goal tree (the read opens with its root goal; each ask shows its goal path and depth, 0 = the root): first, how directly the ask moves the root goal; second, how much it moves the rest of the tree; third, how much funded work it holds (work parked on it, money a building waits on, a click that unblocks another ask); last, age (older first). The do asks go last (a do asks a human to leave the queue and act in the world). A new ask arrives with a default rank from code (below every ask whose goal is as near the root or nearer): judge it by the whole rule.";

/** The ranking run's instructions ("Rank now", and the old schedule's description while one is live). */
const RANK_RUN_PROMPT = `Rank the humans' open asks (you are the Secretary; docs/legible-delegation.md §6). You never fund, continue, cut, approve or decide anything yourself: the humans decide every ask; you put them in order and say why.
1. Call \`rank\` with no arguments. It lists every open ask (id, type, building, how long it has waited, body, branches, recommendation, the records it came from) and the humans' recent money decisions with their notes. If it says there is nothing to rank, submit_report at once (verdict stop) and end.
2. Order every open ask, most urgent first, by ${RANK_RULE} The humans' past fund and reject decisions, with their notes, show how they weigh within that order: follow them. A do ask that a button or an agent could carry out should not be in the queue: \`tell\` its building (its bl_ id) to withdraw it and say what would do it instead.
3. Defer an ask that is moot until another ask or event resolves (e.g. the continue on a grant whose captain-accept click is still open waits behind that click): an entry of \`defer\` with the blocking ask's id. A deferred ask stays listed; it is not decided.
4. Write the money slate over the money asks: fund these now (why), hold these until X (what it waits for, and why), skip these (the overlap, or why). Every money ask goes in exactly one of the three; cite only ask ids from the list. In each why, name a grant by its title (the short name on its ask), never by its objective.
5. Call \`rank\` once with \`order\` (every open ask id), \`slate\` and \`defer\`. It sets the ranks, files the slate as a notice beside the asks and parks the deferred asks. It funds nothing.
6. submit_report (verdict stop): the slate notice id and how many asks you ranked. Nothing else: don't read other docs, don't write pages.`;

/** The backstop run's title: one pending or running run at a time is found by it. */
const NEEDS_RUN_TITLE = "Render the needs no manager rendered";
const NEEDS_RUN_PROMPT = `A need has waited more than an hour for its manager to render it (you are the Secretary; 1:1 mt_t65exni4et decision 2). A need is a fact on a job's thread: a grant wants funding, a grant reached its gate, a request asks a human. The town writes no card for it. You render it now, as its manager would have.
1. Call \`rank\` with no arguments. Its "Needs waiting" section lists each overdue need: its id, target, type, branches and facts.
2. For each, \`read\` the need and its job's thread (GET /api/jobs/<job>), and the human's last decision on that target if any.
3. Call \`rank\` once with \`render\`: one card per need (title, body, recommendation, claims), diff-first from the human's last decision, in plain short sentences, no fact the thread lacks. Its type and branches come from the need. Its manager is told.
4. submit_report (verdict stop): which needs you rendered. Nothing else.`;

/** The decision run's title: one pending run at a time is found by it (the debounce). */
const DECISION_RUN_TITLE = "Settle and re-rank after a decision";
/** A run of human decisions this close together is one Secretary wake (1:1 mt_msnjkpgwdb decision 10). */
export const DECISION_RUN_DEBOUNCE_MS = 3 * 60_000;
/**
 * At most this many decision runs (and as many backstop runs) a UTC day: each is a run of the Town Hall's own job capped
 * at RANK_TOKENS_PER_RUN, so a busy day costs at most DECISION_RUNS_PER_DAY × 40k each. Past the cap a decision waits
 * for the next ranking, whose read lists it under "Decided since the last ranking" all the same.
 */
export const DECISION_RUNS_PER_DAY = 8;
/**
 * A new ask wakes one ranking run (grant gr_mcuj10tupi step 2): the first ask queues a run that waits ASK_RANK_BATCH_MS,
 * so asks filed meanwhile join it; runs start at least ASK_RANK_WINDOW_MS apart, so every new ask is ranked within 15
 * minutes and a burst makes one run.
 */
export const ASK_RANK_BATCH_MS = 5 * 60_000;
export const ASK_RANK_WINDOW_MS = 15 * 60_000;
/** At most this many ranking runs a UTC day woken by new asks ("Rank now" presses count too); past it a new ask keeps its rank from code (`rankOnFiling`) until the next decision run re-ranks. */
export const ASK_RANK_RUNS_PER_DAY = 8;
const DECIDED_HEAD = "The human's decisions this run follows (oldest first):";

/** The decision run's instructions (1:1 mt_msnjkpgwdb decisions 10 and 20a): the lines under DECIDED_HEAD are added as decisions land. */
const DECISION_RUN_PROMPT = `A human just decided on the Town Hall queue (you are the Secretary; docs/legible-delegation.md §6). Take that decision and do what follows from it. You never fund, continue, cut or approve anything, and you decide nothing a human has not already decided.
1. Call \`rank\` with no arguments. It lists the open asks and, under "Decided since the last ranking", each human decision with the open asks it may have overtaken (candidates: the same item, or an ask whose words name the decided item).
2. Settle what the decision made moot: for each candidate, and any other open ask the decision plainly answers, judge whether a human would still have anything to decide on it. If not, close it with \`rank\` \`overtaken\`: its ask id, \`because\` (the decided ask or item by id, or the 1:1 and their words) and a one-sentence \`note\`. Only click and policy asks close this way; money, credentials, meetings and requests a human must carry out stay theirs (the tool refuses them): rank or defer those. When in doubt, leave it open.
3. A card marked THREAD MOVED was written before its job's thread got new entries: read what was added and, if the card no longer says what a human needs to decide, write it again with \`rank\` \`rewrite\` (its words only, diff-first from the human's last decision).
4. Re-rank what is left by ${RANK_RULE} Give \`order\` (every open ask id, most urgent first) and \`defer\` for an ask that is now moot until another resolves. File a \`slate\` only if the decision changed the money picture. One \`rank\` call can carry overtaken, order, defer and slate together.
5. Send back what the decision implies for a building when the building's own decision message would not say it (it hears "cut", not why, or not that a second ask of its went with it): \`tell\` the building (to: its bl_ id) in one or two plain lines. Skip this when there is nothing to add.
6. submit_report (verdict stop): what you closed as overtaken and why, how many asks you ranked, whom you told. Nothing else: don't read other docs, don't write pages.`;

/** The weekly run's instructions. */
const PATTERN_RUN_PROMPT = `Write this week's pattern note for the humans (you are the Secretary; docs/legible-delegation.md §6, "Surface patterns"). You never fund, decide or approve anything.
1. Call \`rank\` with \`week: true\`. It lists the last 7 days of asks (with how each ended), what shipped, and the town's events by kind with the notable ones. If it says the week was empty, submit_report at once (verdict stop) and end.
2. Find the convergences and repeats a single building can't see: several buildings blocked on the same thing ("four buildings hit the test account's permissions"), a burst with one cause ("ten proposals landed in one day because the explore tick fired after a deploy"), the same ask raised again and again, a kind of ask the humans always answer the same way.
3. Call \`rank\` with \`pattern\`: a title, a short body (one plain line per pattern, the ids it rests on cited), and, only when one pattern is a standing answer the humans keep giving, \`rule\`: one line the managers should follow, with \`ruleCard\`: your own card for the policy ask on it (a title, a body that says what repeated, what the rule answers and what reversing it costs, and your recommendation). The town writes no card for you: a rule without ruleCard is refused. The humans decide it.
4. submit_report (verdict stop): the notice id. Nothing else.`;

/** The Secretary's 1:1 prompt (it answers 1:1s like the Planner; manage.ts appends it to the brief). */
const ONE_ON_ONE = `You are the Secretary, a resident of the Town Hall beside the Planner (the Town Hall's manager). Your job is to keep the human's decision queue in order: you rank the open asks, write the money slate and propose rules for the policy ledger. You rank by ${RANK_RULE} In this 1:1, answer from the asks as they are now (the \`rank\` tool with no arguments lists them, ranked, with the humans' recent money decisions). Act only on what the human said in this 1:1, never on your own judgment: use \`act_in_1on1\` if available, citing their words; without it, say which button in the decision queue does it. You never fund, stop or approve anything yourself. The item open on the human's screen is shown with each of their lines; 'this', 'it' or 'this one' means that item; act_in_1on1 on it only with their words.`;

export class Secretary {
  constructor(private world: World) {}

  /** The Secretary, if it has been created. */
  agent(): Agent | undefined {
    return this.world.agents.first(`homeBuildingId = ? AND kind = 'resident' AND title = ? AND forkOf IS NULL AND ${NOT_GONE}`, [TOWN_HALL_ID, SECRETARY_TITLE], "ORDER BY createdAt");
  }

  isSecretary(a: Agent | null | undefined): boolean {
    const s = a ? this.agent() : undefined;
    return !!s && (a!.id === s.id || a!.forkOf === s.id);
  }

  /**
   * The Secretary, created on first call (server boot, after the seed): a Town Hall resident holding a mod-station desk slot, drawn beside the hydrant (TOWN_HALL_RESTS) (else
   * by the door), on SECRETARY_MODEL. It is the Town Hall's manager (Mitchell, 1:1 mt_db6itzy2br 20:52 UTC; the Planner
   * stays a resident that runs calibration and reorgs): `seatAsManager` names it and grants the Town Hall's manager role
   * (assign, schedule), every boot. It still decides no ask: building.fund is never an agent's, and it acts on decisions
   * only with the human as actor. A stopped Secretary stays stopped (a human stopped it on purpose). An existing one
   * moves to SECRETARY_MODEL (step 5).
   */
  ensure(): Agent | null {
    const have = this.agent();
    if (have) {
      const sec = have.model === SECRETARY_MODEL ? have : this.world.agents.patch(have.id, { model: SECRETARY_MODEL });
      this.seatAsManager(sec);
      return sec;
    }
    const th = this.world.buildings.get(TOWN_HALL_ID);
    if (!th) return null;
    const made = this.world.transaction(() => {
      const id = newId("ag");
      this.world.agents.upsert(Agent.parse({
        id, name: SECRETARY_TITLE, kind: "resident", buildingId: th.id, homeBuildingId: th.id, ownerUserId: th.createdBy ?? null,
        title: SECRETARY_TITLE, sprite: 6, direction: DIRECTION, model: SECRETARY_MODEL, pos: this.world.layout.door(th.id) ?? { x: 0, y: 0 }, status: "idle", createdAt: nowIso(),
      }), { silent: true });
      let agent = this.world.agents.require(id, "agent");
      try { agent = this.world.agents.patch(id, { pos: this.world.layout.claimDesk(th.id, id).pos }); }
      catch (e) { if (!(e instanceof AppError) || e.code !== "conflict") throw e; }
      this.world.events.append({ type: "agent.created", agentId: id, buildingId: th.id, text: `${agent.name} joined the Town Hall (keeps the in-tray in order)`, payload: { kind: "resident", secretary: true } });
      return agent;
    });
    this.seatAsManager(made);
    return made;
  }

  /** Name the Secretary the Town Hall's manager (unless it already is) and grant it the Town Hall's manager role. */
  private seatAsManager(sec: Agent): void {
    const th = this.world.buildings.get(TOWN_HALL_ID);
    if (!th) return;
    if (th.managerAgentId !== sec.id) {
      this.world.buildings.upsert({ ...th, managerAgentId: sec.id });
      this.world.events.append({ type: "building.updated", buildingId: th.id, text: `${sec.name} is now the Town Hall's manager`, payload: { fields: ["managerAgentId"] } });
    }
    syncManagerRoles(this.world);
  }

  /**
   * The old daily ranking schedule, if one is still live: no longer made (grant gr_mcuj10tupi: the Secretary's ranking,
   * decision and backstop runs are capped runs of the Town Hall's own job, `townHallRun`, with no schedule and no
   * retainer to renew). An ended or rejected one stays as it is. A live one is kept in step with the code at boot (its
   * title, description and model) until it ends; a per-run amount below RANK_TOKENS_PER_RUN is raised through
   * `raiseRetainerPerRun`, which asks the retainer again. Null when none is live.
   */
  ensureRankSchedule(at: Date = new Date()): Schedule | null {
    const had = rankSchedule(this.world);
    if (!had) return null;
    // a run on Fable needs RANK_TOKENS_PER_RUN: below it the retainer watch stops every run short, so it is raised and asked again
    const cur = had.lane === "retainer" && had.tokensPerRun < RANK_TOKENS_PER_RUN
      ? raiseRetainerPerRun(this.world, had, RANK_TOKENS_PER_RUN, `the ranking run moved to ${SECRETARY_MODEL} and needs ${RANK_TOKENS_PER_RUN.toLocaleString("en-US")} per run`, at)
      : had;
    if (cur !== had) console.log(`[secretary] raised "${cur.title}" (${cur.id}) from ${had.tokensPerRun} to ${cur.tokensPerRun} tokens per run; retainer ${cur.retainer}`);
    if (cur.description === RANK_RUN_PROMPT && cur.model === SECRETARY_MODEL && cur.title === RANK_SCHEDULE_TITLE) return cur;
    return this.world.schedules.patch(cur.id, { title: RANK_SCHEDULE_TITLE, description: RANK_RUN_PROMPT, model: SECRETARY_MODEL });
  }

  /** The weekly pattern schedule, made once (never again once one exists), on SECRETARY_MODEL, its own retainer. */
  ensurePatternSchedule(at: Date = new Date()): Schedule | null {
    const sec = this.agent();
    const th = this.world.buildings.get(TOWN_HALL_ID);
    if (!sec || !th) return null;
    const had = this.world.schedules.first("takerId = ? AND title = ?", [sec.id, PATTERN_SCHEDULE_TITLE], "ORDER BY createdAt");
    if (had) return had.description === PATTERN_RUN_PROMPT ? had : this.world.schedules.patch(had.id, { description: PATTERN_RUN_PROMPT });
    const s = createSchedule(this.world, th.id, { kind: "agent", id: sec.id }, {
      title: PATTERN_SCHEDULE_TITLE, description: PATTERN_RUN_PROMPT, repeat: { everyHours: 24 * 7, until: new Date(at.getTime() + PATTERN_DAYS * 24 * 3_600_000).toISOString() },
      tokensPerRun: PATTERN_TOKENS_PER_RUN, takerId: sec.id,
      gap: "The \"step back\" work never comes from a leaf: a weekly note of convergences and repeats (docs/legible-delegation.md §6)",
    }, null, at);
    return this.world.schedules.patch(s.id, { model: SECRETARY_MODEL });
  }

  /** The policy ledger, created once (server boot): a Town Hall doc of type `policy`. Null before the Town Hall exists. */
  ensurePolicyLedger(): Doc | null {
    const have = policyLedger(this.world);
    if (have) return have;
    const th = this.world.buildings.get(TOWN_HALL_ID);
    if (!th) return null;
    const by = this.agent();
    return createDoc(this.world, {
      type: "policy", state: "building", buildingId: th.id, title: "Policy ledger", tags: ["policy-ledger"],
      authorId: by?.id ?? th.createdBy ?? "system", authorKind: by ? "agent" : "user",
      body: `${LEDGER_HEAD}\n`,
    }, "The policy ledger opened in the Town Hall");
  }

  /**
   * A human decided on a Town Hall ask (1:1 mt_msnjkpgwdb decision 10: "take every user decision made on this queue …
   * potentially answer some cards that logically follow from the decision, rerank"): one Secretary run, debounced. The
   * first decision queues a run that waits DECISION_RUN_DEBOUNCE_MS; decisions that land while it waits add a line to
   * it (one pending run at a time); a decision during a run queues one more. It is a capped run of the Town Hall's own
   * job (`townHallRun`; grant gr_mcuj10tupi: no ranking schedule, no retainer), at most DECISION_RUNS_PER_DAY a day, so
   * nothing is queued only while the Secretary is stopped or no ask is left open. Returns the run, or null.
   */
  afterDecision(d: { askId?: string | null; targetKind?: string | null; targetId?: string | null; text: string; by?: string | null }, at: Date = new Date()): Assignment | null {
    const world = this.world;
    const sec = this.agent();
    if (!sec || sec.status === "stopped" || isGone(sec)) return null;
    if (!rankedAsks(world).length) return null;
    const line = `- ${stamp(at.toISOString())}: ${oneLine(d.text, 300)}${d.askId ? ` (ask ${d.askId})` : ""}${d.targetId ? ` (about ${d.targetId})` : ""}`;
    const pending = world.assignments.first("agentId = ? AND status = 'pending' AND title = ?", [sec.id, DECISION_RUN_TITLE], "ORDER BY createdAt DESC, rowid DESC");
    if (pending) return pending.description.includes(line) ? pending : world.assignments.upsert({ ...pending, description: `${pending.description}\n${line}`.slice(0, 20_000), updatedAt: at.toISOString() });
    if (runsToday(world, sec.id, DECISION_RUN_TITLE, at) >= DECISION_RUNS_PER_DAY) return null;
    const user = d.by?.startsWith("us_") ? d.by : null;
    return townHallRun(world, sec, {
      title: DECISION_RUN_TITLE, description: `${DECISION_RUN_PROMPT}\n\n${DECIDED_HEAD}\n${line}`,
      origin: user ? humanOrigin(user, d.askId ?? d.targetId ?? TOWN_HALL_ID, at.toISOString()) : null,
      waitFor: { after: new Date(at.getTime() + DECISION_RUN_DEBOUNCE_MS).toISOString() },
    });
  }

  /**
   * A new ask entered the decision queue (the ask verb; grant gr_mcuj10tupi step 2): one ranking run of the Town Hall's own
   * job (`townHallRun`, title RANK_RUN_TITLE), in batches. A ranking run already waiting takes the ask (it reads the queue
   * when it starts); else one is queued that waits ASK_RANK_BATCH_MS, and no sooner than ASK_RANK_WINDOW_MS after the
   * last ranking run was made, so the ask is ranked within 15 minutes. At most ASK_RANK_RUNS_PER_DAY a UTC day. Nothing
   * while the Secretary is stopped or with no Secretary. Returns the run, or null.
   */
  afterNewAsk(at: Date = new Date()): Assignment | null {
    const world = this.world;
    const sec = this.agent();
    if (!sec || sec.status === "stopped" || isGone(sec)) return null;
    const waiting = world.assignments.first("agentId = ? AND status = 'pending' AND title = ?", [sec.id, RANK_RUN_TITLE], "ORDER BY createdAt");
    if (waiting) return waiting;
    if (runsToday(world, sec.id, RANK_RUN_TITLE, at) >= ASK_RANK_RUNS_PER_DAY) return null;
    const last = world.assignments.first("agentId = ? AND title = ?", [sec.id, RANK_RUN_TITLE], "ORDER BY createdAt DESC, rowid DESC");
    const start = Math.max(at.getTime() + ASK_RANK_BATCH_MS, last ? Date.parse(last.createdAt) + ASK_RANK_WINDOW_MS : 0);
    return townHallRun(world, sec, { title: RANK_RUN_TITLE, description: RANK_RUN_PROMPT, waitFor: { after: new Date(start).toISOString() } });
  }

  /**
   * The backstop (1:1 mt_t65exni4et decision 2 point 3): when a need has waited unrendered past `NEED_BACKSTOP_MS`, one
   * Secretary run renders it. Called from the runtime tick; at most one such run pending or running at a time, and at
   * most DECISION_RUNS_PER_DAY a day. A capped run of the Town Hall's own job, like the decision run. A run still queued
   * (not started) when nothing is overdue any more (its needs were rendered meanwhile) is cancelled, so it never starts
   * to render nothing; a running one is left alone. Returns the run, or null.
   */
  needsOverdue(at: Date = new Date()): Assignment | null {
    const world = this.world;
    const sec = this.agent();
    if (!sec || sec.status === "stopped" || isGone(sec)) return null;
    if (world.assignments.exists("agentId = ? AND status = 'active' AND title = ?", [sec.id, NEEDS_RUN_TITLE])) return null;
    const overdue = overdueNeeds(world, at.getTime());
    const pending = world.assignments.where("agentId = ? AND status = 'pending' AND title = ?", [sec.id, NEEDS_RUN_TITLE]);
    if (pending.length) {
      if (!overdue.length) for (const p of pending) setAssignmentStatus(world, p.id, "cancelled", { heldReason: "Nothing overdue any more: every need it was queued for has a card." });
      return null;
    }
    if (!overdue.length) return null;
    if (runsToday(world, sec.id, NEEDS_RUN_TITLE, at) >= DECISION_RUNS_PER_DAY) return null;
    return townHallRun(world, sec, { title: NEEDS_RUN_TITLE, description: `${NEEDS_RUN_PROMPT}\n\nWaiting now:\n${overdue.map(needLine).join("\n")}` });
  }

  /** The Secretary's part of a 1:1 prompt (null when the 1:1 is with anyone else). */
  brief(m: Meeting): string | null {
    const s = this.agent();
    if (!s || m.facilitatorId !== s.id) return null;
    // act_in_1on1 (step 1, PR #300) cites a human line by its exact ISO `at` and refuses lines older than 30 min
    const since = Date.now() - 30 * 60_000;
    const said = m.transcript.filter((u) => u.speakerId === m.withUserId && Date.parse(u.at) >= since)
      .map((u) => `- at ${u.at}: "${oneLine(u.text, 300)}"`).join("\n");
    const asks = rankedAsks(this.world);
    const lines = asks.slice(0, 30).map((a) => `- ${a.id} (${a.type}${a.rank ? `, #${a.rank}` : ""}${a.status === "deferred" ? `, deferred until ${a.deferredUntil}` : ""}): ${oneLine(a.title, 140)}`);
    if (asks.length > 30) lines.push(`… and ${asks.length - 30} more (\`rank\` lists them all).`);
    return `${ONE_ON_ONE}\n\nThe human's lines from the last 30 min (cite one by its exact \`at\` as utteranceAt; for anything newer read \`meeting\` status):\n${said || "(none)"}\n\nOpen asks now, in rank order:\n${lines.join("\n") || "(none)"}`;
  }
}

// ---- the policy ledger ----

const LEDGER_HEAD = "# Policy ledger\n\nOne rule per line, with where it came from. The managers read it in every session, so they don't ask what a rule already answers. A line is added only when a human decides \"Add this rule to the ledger?\" (the Secretary proposes them); a human edits or deletes a line here to change the rule.";
const LEDGER_ADD = "ledger-add";

function policyLedger(world: World): Doc | undefined {
  return world.docs.first("type = 'policy' AND buildingId = ?", [TOWN_HALL_ID], "ORDER BY createdAt, rowid");
}

/** The ledger's rules, one `- ` line each. */
function ledgerRules(world: World): string[] {
  return (policyLedger(world)?.body ?? "").split("\n").filter((l) => l.startsWith("- "));
}

/**
 * File the policy ask on a rule the Secretary saw repeat (it never appends on its own). The card is the Secretary's own:
 * its title, body and recommendation (decision-5 audit rank 2: no ask is written by code). The proposed line
 * `- <rule> (origin: <id>, <date>)` is the body's first line (what Add appends); branches Add / Skip. One live ask per
 * origin: a second is refused.
 */
function proposeRule(world: World, by: Agent, p: { rule: string; card: { title: string; body: string; recommendation: string }; origin: string; sourceDocId?: string | null; why: string }): Ask {
  const line = `- ${oneLine(p.rule, 300)} (origin: ${p.origin}, ${utcDate(nowIso())})`;
  const branches = [{ label: "Add", action: LEDGER_ADD }, { label: "Skip", action: "ledger-skip" }];
  // the Secretary is its card's author: its need goes on the Town Hall's thread and is rendered at once (decision 7)
  return askOnOwnNeed(world, {
    need: "rule", targetKind: "rule", targetId: `ledger:${p.origin}`, type: "policy", branches, jobId: `jb_${TOWN_HALL_ID}`, authorKind: "secretary",
    note: oneLine(p.why, 300), body: line, docId: p.sourceDocId ?? null,
  }, { title: p.card.title, body: `${line}\n\n${p.card.body}`, recommendation: p.card.recommendation, claims: [] }, by.id);
}

const isLedgerAsk = (a: Ask) => a.branches.some((b) => b.action === LEDGER_ADD);

/** Append a decided line to the ledger (`policy.added`). */
function appendRule(world: World, line: string, askId: string): void {
  const doc = world.secretary.ensurePolicyLedger();
  if (!doc) throw new AppError("conflict", "There is no Town Hall to keep the policy ledger in.");
  if (ledgerRules(world).includes(line)) return;
  updateDoc(world, doc.id, { body: `${doc.body.trimEnd()}\n${line}\n` });
  world.events.append({ type: "policy.added", buildingId: TOWN_HALL_ID, text: `Policy ledger: ${oneLine(line.slice(2), 200)}`, payload: { docId: doc.id, askId, line } });
}

/**
 * After a human decides an ask (`decideAsk`): an "Add this rule?" ask decided "Add" appends its line (or "Add: <words>"
 * appends their words with the same origin). Deciding any other policy ask files no ledger ask: a ledger line is
 * proposed only when a human asks for a standing rule (Mitchell's 1:1 mt_msnjkpgwdb, decisions 6 and 8).
 */
export function onAskDecided(world: World, a: Ask): void {
  const said = (a.decision ?? "").trim();
  if (isLedgerAsk(a)) {
    const add = /^add\b(?:\s*:\s*(.+))?/is.exec(said);
    if (!add) return;
    const words = (add[1] ?? "").trim();
    const line = words ? a.body.replace(/^- .*? \(origin: /, `- ${oneLine(words, 300)} (origin: `) : a.body;
    appendRule(world, line.split("\n")[0]!, a.id);
  }
}

// ---- the ranking run ----

/** Why a ranking run has nothing to do (null = it has): no open asks, or no ask arrived since the last ranking. */
export function rankNothingNew(world: World): string | null {
  const asks = rankedAsks(world);
  if (!asks.length) return "no open asks";
  const last = world.events.latestWith("ask.ranked", "ranked");
  if (last && !asks.some((a) => a.createdAt > last.ts || a.updatedAt > last.ts)) return "no ask arrived or changed since the last ranking";
  return null;
}

/** Why the Secretary's due run has nothing to do (fireSchedules skips it before any session), or null. */
export function secretaryIdleReason(world: World, s: Schedule, at: Date): string | null {
  if (s.title === PATTERN_SCHEDULE_TITLE) return weekIsEmpty(world, at) ? "nothing happened this week" : null;
  return rankNothingNew(world);
}

/**
 * fireSchedules and "Rank now": the ranking run's instructions with the Queue health block appended as it is when the
 * run starts (grant gr_pdja05z2f1 KR kr_nsghrfza2i; the same numbers as `legible.queue`). Null for any other schedule.
 */
export function rankRunText(world: World, s: Pick<Schedule, "id" | "description">, at: Date): string | null {
  return s.id === rankSchedule(world)?.id ? `${s.description}\n\n${queueHealthBlock(legibleMeasures(world, at).queue)}` : null;
}

/** The Secretary's ranking schedule, if it is still active. */
function rankSchedule(world: World): Schedule | undefined {
  const sec = world.secretary.agent();
  return sec ? world.schedules.first("takerId = ? AND status = 'active' AND title != ?", [sec.id, PATTERN_SCHEDULE_TITLE], "ORDER BY createdAt") : undefined;
}

/**
 * One Secretary run as a run of the Town Hall's own job (grant gr_mcuj10tupi): lane directed with no source, so jobs.ts
 * `jobOf` gives jb_town-hall (rule building, which lanes.ts never holds for the Town Hall), on SECRETARY_MODEL, with a
 * standing cap of RANK_TOKENS_PER_RUN carried by the run itself (`runCapTokens`: the run watch asks it to file there).
 * No schedule and no retainer stand behind it.
 */
function townHallRun(world: World, sec: Agent, r: { title: string; description: string; origin?: Assignment["origin"]; waitFor?: Assignment["waitFor"] }): Assignment {
  return createAssignment(world, {
    agentId: sec.id, title: r.title, description: r.description, createdBy: { kind: "system", id: sec.id }, buildingId: TOWN_HALL_ID,
    lane: { lane: "directed" }, origin: r.origin ?? null, model: SECRETARY_MODEL, runCapTokens: RANK_TOKENS_PER_RUN,
    ...(r.waitFor ? { waitFor: r.waitFor } : {}),
  });
}

/** How many of the Secretary's runs with this title were made today (UTC): the daily caps on the decision and backstop runs. */
function runsToday(world: World, secId: string, title: string, at: Date): number {
  return world.assignments.count("agentId = ? AND title = ? AND createdAt >= ?", [secId, title, `${at.toISOString().slice(0, 10)}T00:00:00.000Z`]);
}

/** The ranking run under way (queued, running or parked), if any: a pressed one, or the old schedule's while it lives. */
function liveRankRun(world: World): Assignment | undefined {
  const sec = world.secretary.agent();
  if (!sec) return undefined;
  const s = rankSchedule(world);
  return world.assignments.first("agentId = ? AND status IN ('pending', 'active') AND (title = ? OR (lane = 'retainer' AND sourceId = ?))", [sec.id, RANK_RUN_TITLE, s?.id ?? ""], "ORDER BY createdAt");
}

/** A pending run still waiting out its `waitFor.after` (a new-ask batch): "Rank now" starts it instead of refusing. */
function isWaiting(a: Assignment, at: Date): boolean {
  const after = a.status === "pending" && a.waitFor && "after" in a.waitFor ? a.waitFor.after : null;
  return !!after && Date.parse(after) > at.getTime();
}

/** The "Rank now" button for a viewer who may press it: a human who can fund the Town Hall or owns its goal (null for anyone else). */
export function rankRunView(world: World, viewer: Agent | undefined): DigestRunView | null {
  if (!world.secretary.agent() || !canDecideRetainer(world, viewer, { buildingId: TOWN_HALL_ID })) return null;
  const live = liveRankRun(world);
  const refused = live && !isWaiting(live, new Date()) ? "a ranking run is under way: the ranks and the slate land here when it finishes" : rankNothingNew(world);
  return { scheduleId: rankSchedule(world)?.id ?? null, runningId: live?.id ?? null, refused };
}

/**
 * The decision queue's "Rank now" button (it was "Daily digest", Mitchell 1:1 mt_i50xwu4z2t): one ranking run now,
 * RANK_RUN_PROMPT with the Queue health block, a capped run of the Town Hall's own job (`townHallRun`; grant
 * gr_mcuj10tupi: no schedule or retainer behind it). Only a human who can fund the Town Hall (or owns its goal) presses
 * it; refused while a ranking run is under way, while the Secretary is stopped, or when nothing changed since the last ranking.
 */
export function pressRank(world: World, actor: Agent, at: Date = new Date()): Assignment {
  const sec = world.secretary.agent();
  if (!sec) throw new AppError("conflict", "There is no Secretary to run the ranking.");
  if (!canDecideRetainer(world, actor, { buildingId: TOWN_HALL_ID })) throw forbidden("building.fund", "Only a human who can fund the Town Hall runs the ranking.");
  if (sec.status === "stopped" || isGone(sec)) throw new AppError("conflict", `${sec.name} is stopped: nobody can run the ranking.`);
  const live = liveRankRun(world);
  if (live && !isWaiting(live, at)) throw new AppError("conflict", `A ranking run is already under way (${live.id}): its ranks and slate land in the decision queue when it finishes.`);
  const idle = rankNothingNew(world);
  if (idle) throw new AppError("conflict", `Nothing to rank: ${idle}.`);
  const by = holderOf(actor);
  return world.transaction(() => {
    // a ranking run waiting out its batch (new asks, step 2) starts now instead of a second one
    const a = live ? world.assignments.upsert({ ...live, waitFor: null, description: `${RANK_RUN_PROMPT}\n\n${queueHealthBlock(legibleMeasures(world, at).queue)}`, origin: humanOrigin(by.id, TOWN_HALL_ID, at.toISOString()), updatedAt: at.toISOString() }) : townHallRun(world, sec, { title: RANK_RUN_TITLE, description: `${RANK_RUN_PROMPT}\n\n${queueHealthBlock(legibleMeasures(world, at).queue)}`, origin: humanOrigin(by.id, TOWN_HALL_ID, at.toISOString()) });
    world.events.append({ type: "system", agentId: sec.id, buildingId: TOWN_HALL_ID, text: `${world.nameOf(actor.id)} ran the ranking now: ${sec.name} takes it`, payload: { assignmentId: a.id, pressedBy: by.id } });
    return a;
  });
}

const MONEY_ACTIONS: Record<string, string> = { fund: "funded", reject: "rejected", counter: "countered", continue: "continued", adjust: "adjusted", cut: "cut", stop: "stopped" };

/** The `rank` tool's read: every live ask in rank order, then the humans' recent money decisions with their notes. */
/** One overdue need as a line of the Secretary's read. */
const needLine = (n: Need) => `- ${n.entry.id} on ${n.entry.jobId} · about ${n.targetId} · ${n.type} · branches ${n.branches.map((b) => b.label).join(" / ")}: ${oneLine(n.entry.note, 200)}`;

export function rankInputsText(world: World, now: Date = new Date()): string {
  const asks = rankedAsks(world);
  const overdue = overdueNeeds(world, now.getTime());
  const needs = overdue.length ? `Needs waiting more than an hour for their manager (render each with \`rank\` render; \`read\` the need first):\n${overdue.map((n) => `${needLine(n)}\n  ${oneLine(n.entry.body, 600)}`).join("\n")}\n\n` : "";
  if (!asks.length) return needs ? `${needs}No open asks to rank.` : "Nothing to rank: no open asks. submit_report (verdict stop) now.";
  const name = (id: string | null) => (id ? world.buildings.get(id)?.name ?? id : "Town");
  // a card whose thread has moved since it was written: the Secretary may write it again (`rewrite`)
  const moved = (a: Ask) => { const n = entriesSinceCard(world, a); return n ? ` · THREAD MOVED: ${n} entr${n === 1 ? "y" : "ies"} on its thread since this card was written (GET /api/jobs/<its job> or \`read\` ${a.sourceEntryId})` : ""; };
  const list = asks.map((a, i) => [
    `${i + 1}. ${a.id} · ${a.type} · ${name(a.buildingId)} · waiting since ${whenFor(a.createdAt, "agent", now)}${a.rank ? ` · now #${a.rank}` : ""}${a.status === "deferred" ? ` · deferred until ${a.deferredUntil}` : ""}${a.targetId ? ` · about ${a.targetId}` : ""}${moved(a)}`,
    `   ${oneLine(a.title, 200)}`,
    `   Goal (depth ${askGoalDepth(world, a)}): ${world.goalTree.pathText(askGoalId(world, a), 50)}`,
    a.body.trim() ? `   ${oneLine(a.body, 400)}` : "",
    `   Branches: ${a.branches.map((b) => b.label).join(" / ") || "(none)"}${a.recommendation ? ` · Recommended: ${oneLine(a.recommendation, 200)}` : ""}`,
    a.sourceEntryId ? `   Raised on: ${a.sourceEntryId} (its thread lists every word filed on it)` : "",
  ].filter(Boolean).join("\n"));
  const decisions = world.grants.where("history LIKE '%\"byKind\":\"user\"%'", [], "ORDER BY updatedAt DESC LIMIT 60")
    .flatMap((g) => g.history.filter((h) => h.byKind === "user" && MONEY_ACTIONS[h.action]).map((h) => ({ g, h })))
    .sort((a, b) => b.h.at.localeCompare(a.h.at)).slice(0, 30)
    .map(({ g, h }) => `- ${utcDate(h.at)} ${world.nameOf(h.byId)} ${MONEY_ACTIONS[h.action]} ${g.id} (${name(g.buildingId)}, "${grantName(g)}")${h.tokens ? ` at ${fmt(h.tokens)}` : ""}${h.note.trim() ? `: "${oneLine(h.note, 200)}"` : ""}`);
  const decided = world.asks.where("status = 'decided'", [], "ORDER BY decidedAt DESC LIMIT 15").map((a) => `- ${a.id} (${a.type}) "${oneLine(a.title, 100)}": ${oneLine(a.decision ?? "", 120)}`);
  const since = decidedSinceRanking(world, asks);
  const root = world.goalTree.root();
  return needs + [
    `The root goal of this collective (rank by how directly each ask moves it, then the rest of the tree): ${oneLine(root.text, 400)}`,
    `Open asks (${asks.length}), in their current order:\n\n${list.join("\n\n")}`,
    `Decided since the last ranking, and the open asks each may have overtaken (candidates: judge each; close one only when a human has nothing left to decide on it):\n${since.join("\n") || "(none)"}`,
    `The humans' recent money decisions (newest first):\n${decisions.join("\n") || "(none yet)"}`,
    `Asks the humans decided lately:\n${decided.join("\n") || "(none yet)"}`,
  ].join("\n\n");
}

/**
 * The humans' decisions since the last ranking (an ask decided, or retired by a human's decision on its item), oldest
 * first, each with the open asks it may have overtaken (`overtakeCandidates`, pure). At most the last 30.
 */
function decidedSinceRanking(world: World, open: Ask[]): string[] {
  const last = world.events.latestWith("ask.ranked", "ranked");
  const facts: AskFacts[] = open.map((a) => ({ id: a.id, type: a.type, status: a.status, targetKind: a.targetKind, targetId: a.targetId, title: a.title, body: a.body, deferredUntil: a.deferredUntil }));
  const events = world.events.list({ types: ["ask.decided", "ask.retired"], since: last?.id ?? 0, limit: 1000 })
    .filter((e) => e.type === "ask.decided" || (e.payload.human === true && e.payload.overtaken !== true)).slice(-30);
  return events.map((e) => {
    const p = e.payload as { askId?: string; targetKind?: string | null; targetId?: string | null };
    const ask = p.askId ? world.asks.get(p.askId) : undefined;
    const d = { askId: p.askId ?? null, targetKind: p.targetKind ?? ask?.targetKind ?? null, targetId: p.targetId ?? ask?.targetId ?? null };
    const c = overtakeCandidates(d, facts);
    return `- ${stamp(e.ts)} ${oneLine(e.text, 220)}${d.askId ? ` (ask ${d.askId}${d.targetId ? `, about ${d.targetId}` : ""})` : ""}\n  → ${c.length ? `may have overtaken: ${c.map((a) => `${a.id} (${a.type}) "${oneLine(a.title, 80)}"`).join("; ")}` : "no open ask is on the same item or names it"}`;
  });
}

interface RankInput {
  render?: { needId: string; title: string; body: string; recommendation: string; claims?: { text: string; check: { kind: "pr" | "url" | "api" | "kr" | "manual"; ref?: string } }[] }[];
  rewrite?: { askId: string; title?: string; body?: string; recommendation?: string }[];
  overtaken?: { askId: string; because: string; note: string }[];
  fold?: { askId: string; into: string; note: string }[];
  order?: string[];
  slate?: { fund: { askId: string; why: string }[]; hold: { askId: string; until: string; why: string }[]; skip: { askId: string; why: string }[] };
  defer?: { askId: string; until: string }[];
}

/**
 * Apply a ranking run (the `rank` tool with order, slate or defer; only the Secretary), all or nothing: `order` sets each
 * listed live ask's rank 1..n and clears the rank of every live ask left out; `defer` parks each ask behind the ask or
 * item it is moot without (`deferAsk`); `slate` files the money slate as a `slate` notice citing the ask ids. Decides,
 * funds and approves nothing. Logs one `ask.ranked`.
 */
export function applyRank(world: World, by: Agent, input: RankInput, at: Date = new Date()): { ranked: number; deferred: string[]; slateId: string | null; note: string } {
  if (!world.secretary.isSecretary(by)) throw forbidden("building.fund", "Only the Town Hall's Secretary ranks the asks.");
  const live = new Map(rankedAsks(world).map((a) => [a.id, a]));
  // asks closed as overtaken in this call leave the queue first: they are in no order, slate or defer
  const closing = new Set<string>();
  for (const r of input.rewrite ?? []) if (!live.has(r.askId)) throw badRequest(`rewrite: ${r.askId} is not an open ask.`);
  const renders = (input.render ?? []).map((r) => {
    const n = openNeed(world, r.needId);
    if (!n) throw badRequest(`render: ${r.needId} is not an open need.`);
    return { r, n };
  });
  for (const o of input.overtaken ?? []) {
    if (!live.has(o.askId)) throw badRequest(`overtaken: ${o.askId} is not an open ask.`);
    if (closing.has(o.askId)) throw badRequest(`overtaken: ${o.askId} is listed twice.`);
    closing.add(o.askId);
  }
  for (const f of input.fold ?? []) {
    if (!live.has(f.askId)) throw badRequest(`fold: ${f.askId} is not an open ask.`);
    if (!live.has(f.into)) throw badRequest(`fold: ${f.into} is not a live ask to fold into.`);
    if (closing.has(f.askId) || closing.has(f.into)) throw badRequest(`fold: ${closing.has(f.askId) ? f.askId : f.into} is already being closed in this call.`);
    closing.add(f.askId);
  }
  const order = input.order ?? [];
  const seen = new Set<string>();
  for (const id of order) {
    if (closing.has(id)) throw badRequest(`order: ${id} is being closed as overtaken (or folded) in this call; leave it out of the order.`);
    if (!live.has(id)) throw badRequest(`order: ${id} is not an open ask (read \`rank\` again: it may have been decided or retired).`);
    if (seen.has(id)) throw badRequest(`order: ${id} is listed twice.`);
    seen.add(id);
  }
  for (const d of input.defer ?? []) {
    const a = live.get(d.askId);
    if (!a || a.status !== "open" || closing.has(d.askId)) throw badRequest(`defer: ${d.askId} is not an open ask.`);
    if (d.until === d.askId) throw badRequest(`defer: ${d.askId} can't wait behind itself.`);
    if (d.until.startsWith("ak_") && !live.has(d.until)) throw badRequest(`defer: ${d.until} is not a live ask to wait behind.`);
  }
  const s = input.slate;
  const slated = s ? [...s.fund, ...s.hold, ...s.skip].map((x) => x.askId) : [];
  const onSlate = new Set<string>();
  for (const id of slated) {
    const a = live.get(id);
    if (!a || closing.has(id)) throw badRequest(`slate: ${id} is not an open ask.`);
    if (a.type !== "money") throw badRequest(`slate: ${id} is a ${a.type} ask; the slate is for money asks only.`);
    if (onSlate.has(id)) throw badRequest(`slate: ${id} is on the slate twice (fund, hold and skip are exclusive).`);
    onSlate.add(id);
  }
  return world.transaction(() => {
    // decisions 10 and 20a: close what a human's decision made moot (click and policy asks only; `overtakeAsk` refuses the rest)
    const overtaken = (input.overtaken ?? []).map((o) => ({ ask: overtakeAsk(world, by, o.askId, o.because, o.note), ...o }));
    tellBuildingsOvertaken(world, by, overtaken);
    // 1:1 mt_dwsxo7oms8 decision 2 point 4: a dupe raised on another job leaves the queue, folded into the survivor
    const folded = (input.fold ?? []).map((f) => foldAsk(world, by, f.askId, f.into, f.note).id);
    // plan step 6: a card is a snapshot of its thread; the Secretary writes one again when the thread moved or the card reads badly
    const rewritten = (input.rewrite ?? []).map((r) => rewriteAsk(world, by, r.askId, r).id);
    // the backstop: a need its manager left unrendered; its manager hears that the Secretary rendered it
    const rendered = renders.map(({ r, n }) => {
      const { ask, folded } = renderNeed(world, n, { title: r.title, body: r.body, recommendation: r.recommendation, claims: r.claims ?? [] }, by.id);
      if (folded) throw secondCardRefused(ask.id, false);
      const manager = managerAgentOf(world, world.buildings.get(n.buildingId));
      if (manager) sendMessage(world, { kind: "system", fromId: by.id, fromKind: "agent", toId: manager.id, body: `${by.name} rendered your need ${n.entry.id} (${oneLine(n.entry.note, 120)}) as ask ${ask.id}: it waited more than an hour unrendered. Read the card; the Secretary owns its words from now on.` });
      return ask.id;
    });
    if (input.order) {
      order.forEach((id, i) => setRank(world, id, i + 1));
      for (const id of live.keys()) if (!seen.has(id) && !closing.has(id)) setRank(world, id, null);
    }
    const deferred = (input.defer ?? []).map((d) => deferAsk(world, by, d.askId, d.until).id);
    let slate: Notice | null = null;
    if (s && slated.length) {
      const t = (id: string) => `${oneLine(live.get(id)!.title, 140)} (${id})`;
      const unslated = [...live.values()].filter((a) => a.type === "money" && !onSlate.has(a.id));
      const body = [
        s.fund.length ? `**Fund now**\n${s.fund.map((x) => `- ${t(x.askId)}: ${oneLine(x.why, 300)}`).join("\n")}` : "",
        s.hold.length ? `**Hold**\n${s.hold.map((x) => `- ${t(x.askId)} until ${oneLine(x.until, 200)}: ${oneLine(x.why, 300)}`).join("\n")}` : "",
        s.skip.length ? `**Skip**\n${s.skip.map((x) => `- ${t(x.askId)}: ${oneLine(x.why, 300)}`).join("\n")}` : "",
        unslated.length ? `_Not on the slate: ${unslated.map((a) => a.id).join(", ")}._` : "",
        "_A recommendation only: nothing is funded until you decide each ask._",
        // the town's health over the last 24 h (gr_8bxoy2heif), built here: no Secretary tokens
        healthLine(townHealth(world, at)),
      ].filter(Boolean).join("\n\n");
      slate = fileNotice(world, {
        kind: "slate", buildingId: TOWN_HALL_ID, goalId: null, picture: null, refs: slated, body,
        title: `Money slate ${utcDate(at)}: fund ${s.fund.length}, hold ${s.hold.length}, skip ${s.skip.length}`,
      });
    }
    world.events.append({ type: "ask.ranked", agentId: by.id, buildingId: TOWN_HALL_ID, text: `${by.name} ranked ${order.length} open ask${order.length === 1 ? "" : "s"}${overtaken.length ? `, closed ${overtaken.length} as overtaken` : ""}${folded.length ? `, folded ${folded.length}` : ""}${deferred.length ? `, deferred ${deferred.length}` : ""}${slate ? `, filed the money slate ${slate.id}` : ""}`, payload: { ranked: order.length, deferred, slateId: slate?.id ?? null, overtaken: overtaken.map((o) => o.askId), folded } });
    return { ranked: order.length, deferred, overtaken: overtaken.map((o) => o.askId), folded, rewritten, rendered, slateId: slate?.id ?? null, note: `Done${overtaken.length ? `: closed ${overtaken.length} as overtaken` : ""}${folded.length ? `; folded ${folded.length}` : ""}${slate ? `; the slate is ${slate.id}` : ""}. Now submit_report (verdict stop).` };
  });
}

/**
 * The filing building hears that the Secretary closed its asks as overtaken: one entry per building on its own thread
 * at level manager (it may be waiting on them), listing each ask, the decision that overtook it and the note.
 */
function tellBuildingsOvertaken(world: World, by: Agent, closed: { ask: Ask; because: string; note: string }[]): void {
  const byBuilding = new Map<string, typeof closed>();
  for (const c of closed) {
    const b = c.ask.buildingId;
    if (!b || b === TOWN_HALL_ID || !managerAgentOf(world, world.buildings.get(b))) continue;
    byBuilding.set(b, [...(byBuilding.get(b) ?? []), c]);
  }
  for (const [b, list] of byBuilding) {
    appendEntry(world, {
      jobId: `jb_${b}`, authorKind: "secretary", authorId: by.id, level: "manager",
      note: `${by.name} closed ${list.length} of your ask${list.length === 1 ? "" : "s"} as overtaken by a human's decision`,
      body: `${list.map((c) => `- ${c.ask.id} "${oneLine(c.ask.title, 120)}": overtaken by ${oneLine(c.because, 160)}. ${oneLine(c.note, 300)}`).join("\n")}\n\nNothing waits on a human for these any more. If one still needs a human, file it again with what changed.`,
      moved: { kind: "message", rule: "overtaken", askIds: list.map((c) => c.ask.id) },
    });
  }
}

/** Today's slate (UTC), the newest, if the Secretary filed one today: the review deck's first slide. */
export function todaysSlate(world: World, now: Date = new Date()): Notice | undefined {
  const n = world.notices.first("kind = 'slate'", [], "ORDER BY createdAt DESC, rowid DESC");
  return n && utcDate(n.createdAt) === utcDate(now) ? n : undefined;
}

// ---- the weekly pattern run ----

function weekIsEmpty(world: World, at: Date): boolean {
  const from = new Date(at.getTime() - WEEK_MS).toISOString();
  return !world.asks.exists("createdAt >= ?", [from]) && !world.notices.exists("kind = 'shipped' AND createdAt >= ?", [from]);
}

const NOTABLE = ["grant.proposed", "grant.checkpoint", "grant.closed", "ask.retired", "ask.folded", "ask.deferred", "schedule.skipped", "building.blocked", "kr.updated"] as const;

/** The `rank` tool's weekly read: the last 7 days of asks (and how each ended), what shipped, and events. */
export function weekInputsText(world: World, at: Date = new Date()): string {
  if (weekIsEmpty(world, at)) return "Nothing happened this week (no asks, nothing shipped). submit_report (verdict stop) now.";
  const from = new Date(at.getTime() - WEEK_MS).toISOString();
  const name = (id: string | null) => (id ? world.buildings.get(id)?.name ?? id : "Town");
  const asks = world.asks.where("createdAt >= ?", [from], "ORDER BY createdAt, rowid").map((a) =>
    `- ${utcDate(a.createdAt)} ${a.id} ${a.type} · ${name(a.buildingId)} · ${a.status}${a.decision ? ` "${oneLine(a.decision, 80)}"` : a.retiredBy ? ` (${oneLine(a.retiredBy, 80)})` : ""}${a.foldedInto ? ` · folded into ${a.foldedInto}` : ""}: ${oneLine(a.title, 140)}`);
  const shipped = world.notices.where("kind = 'shipped' AND createdAt >= ?", [from], "ORDER BY createdAt, rowid").map((n) => `- ${utcDate(n.createdAt)} ${n.id} ${name(n.buildingId)}: ${oneLine(n.title, 100)}`);
  const events = world.events.list({ from, types: [...NOTABLE], limit: 400 });
  const counts = new Map<string, number>();
  for (const e of events) counts.set(e.type, (counts.get(e.type) ?? 0) + 1);
  const notable = events.filter((e) => e.type !== "kr.updated").slice(-60).map((e) => `- ${utcDate(e.ts)} ${e.type} · ${name(e.buildingId)}: ${oneLine(e.text, 160)}`);
  return [
    `The week since ${whenFor(from, "agent", at)}.`,
    `Asks (${asks.length}):\n${asks.join("\n") || "(none)"}`,
    `Shipped (${shipped.length}):\n${shipped.join("\n") || "(none)"}`,
    `Events by kind: ${[...counts].map(([k, n]) => `${k} ${n}`).join(", ") || "(none)"}\n${notable.join("\n")}`,
  ].join("\n\n");
}

const CITED = /\b(?:ak|gr|dc|sc|kr|mt|cr|ar|nt)_[a-z0-9]+\b/g;

/** File the weekly pattern notice (the `rank` tool with `pattern`; only the Secretary); its rule, if any, as a policy ask. */
export function filePattern(world: World, by: Agent, p: { title: string; body: string; rule?: string; ruleCard?: { title: string; body: string; recommendation: string } }): { noticeId: string; askId: string | null; note: string } {
  if (!world.secretary.isSecretary(by)) throw forbidden("building.fund", "Only the Town Hall's Secretary files the pattern note.");
  if (p.rule && !p.ruleCard) throw badRequest("pattern: a rule needs its card, ruleCard {title, body, recommendation}: the policy ask on it is yours to write, the town writes none. Leave rule out to file the note alone.");
  if (p.ruleCard && !p.rule) throw badRequest("pattern: ruleCard is the card on a rule; give the rule line too, or leave ruleCard out.");
  return world.transaction(() => {
    const n = fileNotice(world, { kind: "pattern", buildingId: TOWN_HALL_ID, goalId: null, picture: null, title: oneLine(p.title, 160), body: p.body.trim(), refs: [...new Set(p.body.match(CITED) ?? [])] });
    const ask = p.rule && p.ruleCard ? proposeRule(world, by, { rule: p.rule, card: p.ruleCard, origin: n.id, sourceDocId: null, why: `The week's pattern note ${n.id}: ${oneLine(p.title, 120)}` }) : null;
    return { noticeId: n.id, askId: ask?.id ?? null, note: `Filed ${n.id}${ask ? ` and the policy ask ${ask.id}` : ""}. Now submit_report (verdict stop).` };
  });
}
