/** `Api` implemented against the in-memory Sim. Same interface as HttpApi, so every panel works offline. */
import type { Tile, AccessRequest, AccessRequestView, CaptainRequest, CaptainRequestView, Agent, Assignment, AssignmentCard, AuthMe, BlockedAssignment, BlockedBy, BuildingStats, ScheduleView, Building, Doc, Event, Meeting, MeetingFocusKind, Membership, MapLayout, RedeployLive, ReviewDeck, ReviewSlide } from "@muster-town/schema";
import { BuildingDefaults, grantName, NEW_LAB_LOT, REVIEW_DECK_ID, desksForLot, funderSlide, parseDeck } from "@muster-town/schema";
import { BACKFILL, BOARD_TYPES, ZERO_TOKENS, addTokens, backfillFamily, splitRaw, type FreeTokens, type GoalTreeNode, type GoalSpend, type GoalProduced, type QueueBoard, type FunderWeek } from "@muster-town/schema";
import type { Api, ResearchChunk, AgentDetail, AllocationRow, Bank, Budget, Finance, FinanceBought, BoughtRow, FinanceClaims, ClaimRow, FinanceFly, FinanceSources, FinanceSpend, SpendNode, FinanceSplit, FinanceUtilization, UtilizationWindow, DayLimits, WindowLimits, LaneKindRow, ManagerWakes, SpendByLaneKind, SplitLane, SplitPart, SplitWindow, Cabinet, CabinetQuery, DocQuery, EventQuery, In, LayoutPreview, FunderWeekView, EngagementView, HealthLineView, TownHealthView, JoinFunnelView, MemberView, RoomLayout, RequestAction, SessionDetail, GrantSession, GrantSessions, Socket, SocketHandlers, ThreadMessage, WriteDocInput, PluginWithPage, GrantPricingPatch } from "../api";
import { ApiError } from "../api";
import type { ClientErrorKindView, ClientErrorsView, ServerErrorsView, GoalProposalView, GuideLine, GuideVoice, ResearchEventsPage, ResearchRecording, ResearchSessionAdmin } from "../api";
import { DEMO_ID, demoEvents, demoRecording, demoSession, demoTranscript } from "./researchFixture";
import type { ClientErrorPost } from "../clientErrors";
import type { GrantView, BankStreams, PinInput, PutSecretInput, SecretView, PinView, SkillView } from "@muster-town/schema";
import type { CreateBuildingInput, UpdateBuildingInput, RegisterVisitorInput, ReviewInput, WorkInput, DonateInput, CreateMeetingInput, DocState, AddBankInput, BankInput, AddBankFee, BankFee, DecideGrantInput, DecideAskInput, CloseGrantInput, StopGrantInput, UpdateKeyResultInput, KeyResult } from "@muster-town/schema";
import { Sim, newId, now, spent } from "./sim";
import { asks as fixtureAsks, explorationSpentToday, legible, memoryDocs, notices as fixtureNotices, stepCalibration } from "./fixture";
import type { Ask, FeedNotice, Notice, NoticeKind } from "@muster-town/schema";
import { branchAct, CLOSING_QUESTIONS, FIRST_SESSION_TASKS, grantPricingOf } from "@muster-town/schema";
import manualMd from "../../../../docs/manual.md?raw";

const wait = (ms = 120) => new Promise((r) => setTimeout(r, ms));
/** toy dollars: Opus 5.5 output at $20 per million tokens, to the cent (core bankTokensUsd + cents) */
const toyUsd = (tokens: number) => Math.round(tokens * 20 / 1e4) / 100;
/**
 * A toy lane × token-kind table (gr_lwgus14rd2 step 1): fixed Opus counters per lane (7d = 5 × today), one back-filled
 * session not counted, all in the Town Workshop; rows + notCounted = sessionsTokens exactly.
 */
function toyLaneKind(window: "today" | "7d"): SpendByLaneKind {
  const k = window === "7d" ? 5 : 1;
  const W = { input: 0.2, output: 1, cacheRead: 0.01, cacheWrite5m: 0.25, cacheWrite1h: 0.4 } as const;
  const kinds = ["input", "output", "cacheRead", "cacheWrite5m", "cacheWrite1h"] as const;
  const raw: [LaneKindRow["lane"], number, number[]][] = [
    ["grant", 4, [20_000, 60_000, 9_000_000, 30_000, 150_000]],
    ["exploration", 1, [5_000, 15_000, 2_000_000, 10_000, 40_000]],
    ["directed", 1, [2_000, 8_000, 900_000, 4_000, 10_000]],
    ["manager", 6, [10_000, 30_000, 5_000_000, 20_000, 120_000]],
    ["other", 3, [1_000, 6_000, 300_000, 2_000, 0]],
  ];
  const row = (lane: LaneKindRow["lane"], sessions: number, counts: number[]): LaneKindRow => {
    const cells = Object.fromEntries(kinds.map((kind, i) => { const t = Math.round(counts[i]! * k * W[kind]); return [kind, { tokens: t, usd: toyUsd(t) }]; })) as LaneKindRow["kinds"];
    const tokens = kinds.reduce((s, kind) => s + cells[kind].tokens, 0);
    return { lane, sessions: sessions * k, kinds: cells, tokens, usd: toyUsd(tokens), cacheWriteShare: tokens ? Math.round((cells.cacheWrite5m.tokens + cells.cacheWrite1h.tokens) / tokens * 1e4) / 1e4 : 0 };
  };
  const rows = raw.map(([lane, n, c]) => row(lane, n, c));
  const total = row("total", rows.reduce((s, r) => s + r.sessions, 0) / k, kinds.map((_, i) => raw.reduce((s, r) => s + r[2][i]!, 0)));
  const notCounted = { sessions: 1, tokens: 1_000 * k, usd: toyUsd(1_000 * k) };
  const table = { rows, total, notCounted };
  const day = new Date(); day.setUTCHours(0, 0, 0, 0);
  const from = new Date(day.getTime() - (window === "7d" ? 7 : 0) * 86_400_000).toISOString();
  return {
    window, from, to: now(), windowNote: window === "today" ? "today so far (UTC)" : "the last 7 full UTC days and today so far", ...table,
    sessionsTokens: rows.reduce((s, r) => s + r.tokens, 0) + notCounted.tokens, check: { ok: true, diff: 0, identity: "Σ lane × kind rows + not counted (back-filled) = Σ sessions in the window" },
    buildings: { workshop: table },
  };
}
/** Toy `split` (gr_3ougmyubdm) from the toy daily rows' byLane: the last 7 and all 30 rows, so it closes on them exactly. */
// the toy's used share (core finance-utilization.ts): one subscription credit per row, drawn by that row's used up to its
// size; every credit but today's has expired, so used + expired + left = credited exactly
function toyUtilization(rows: { day: string; used: number; credited: number }[]): FinanceUtilization {
  const window = (n: number): UtilizationWindow => {
    const tail = rows.slice(-n);
    let credited = 0, used = 0, expired = 0, left = 0;
    tail.forEach((r, i) => {
      const u = Math.min(r.used, r.credited);
      credited += r.credited; used += u;
      if (i === tail.length - 1) left += r.credited - u; else expired += r.credited - u;
    });
    const share = (x: number) => (credited ? Math.round((x / credited) * 10_000) / 10_000 : 0);
    return { days: n, from: tail[0]!.day, to: tail[tail.length - 1]!.day, credits: tail.length, credited, used, expired, left, usedShare: share(used), expiredShare: share(expired), drawnPastSize: 0, durable: 0 };
  };
  return { d7: window(7), d30: window(30), check: { ok: true, diff: 0, dailyDiff: 0, identity: "used + expired + left = subscription tokens credited in the window, per credit" } };
}
function toySplit(rows: { day: string; byLane: Record<SplitLane, number> }[]): FinanceSplit {
  const lanes: SplitLane[] = ["grant", "exploration", "directed", "retainer", "manager", "other"];
  const groups: FinanceSplit["groups"] = { work: ["grant", "exploration", "directed", "retainer"], coordination: ["manager"], other: ["other"] };
  const win = (rs: typeof rows): SplitWindow => {
    const t = (ls: SplitLane[]) => rs.reduce((n, r) => n + ls.reduce((m, l) => m + r.byLane[l], 0), 0);
    const total = t(lanes);
    const part = (ls: SplitLane[]): SplitPart => { const tokens = t(ls); return { tokens, usd: toyUsd(tokens), sessions: rs.length * ls.length * 3, share: total ? Math.round((tokens / total) * 1e4) / 1e4 : 0 }; };
    const byLane = Object.fromEntries(lanes.map((l) => [l, part([l])])) as Record<SplitLane, SplitPart>;
    return { days: rs.length, from: rs[0]!.day, to: rs[rs.length - 1]!.day, total: { tokens: total, usd: toyUsd(total), sessions: rs.length * 18 }, work: part(groups.work), coordination: part(groups.coordination), other: part(groups.other), byLane };
  };
  return { d7: win(rows.slice(-7)), d30: win(rows), groups, check: { ok: true, diff: 0, dailyDiff: 0, identity: "work + coordination + other = Σ sessions in the window = Σ the window's daily rows (sessionsTokens)" } };
}

/**
 * Toy manager wakes (gr_lwgus14rd2 step 3): the Town Workshop's manager wakes on each of the 8 days (one
 * more than the fold), each wake 40,000 adj. tokens; days sum to the total exactly.
 */
function toyManagerWakes(): ManagerWakes {
  const day = new Date(); day.setUTCHours(0, 0, 0, 0);
  const line = (wakes: number, decided: number) => { const tokens = wakes * 40_000; return { wakes, tokens, usd: toyUsd(tokens), decided, askActions: Math.floor(decided / 2), perWake: wakes ? 40_000 : 0, perDecision: decided ? Math.round(tokens / decided) : null }; };
  const counts: [number, number][] = [[4, 4], [6, 3], [2, 0], [5, 5], [3, 1], [7, 2], [1, 1], [2, 2]];
  const days = counts.map(([w, d], i) => ({ day: new Date(day.getTime() - i * 86_400_000).toISOString().slice(0, 10), ...line(w, d) }));
  const total = line(counts.reduce((s, c) => s + c[0], 0), counts.reduce((s, c) => s + c[1], 0));
  return {
    from: new Date(day.getTime() - 7 * 86_400_000).toISOString(), to: now(), windowNote: "the last 7 full UTC days and today so far",
    buildings: { workshop: { days, total } }, total, manageTokens: total.tokens,
    check: { ok: true, diff: 0, identity: "Σ days = each building's total; Σ buildings = Σ manage sessions in the window" },
  };
}
const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x));

/** the mock tree's exploration caps set on a goal (tokens/day), inherited one level down; the root's is town-wide */
const MOCK_CAP: Record<string, number> = { gl_town: 3_000_000 };
/** desk totals per subtree (core free-tokens.ts `desksTotalAt`): Join sets one so the tree shows "Desks: N of M" */
const MOCK_DESKS: Record<string, number> = { gl_join: 12 };
const F_SPENT_TODAY = () => Object.values(explorationSpentToday).reduce((s, n) => s + n, 0);

// the Balance tab's ledger links (core finance-ledger.ts, gr_igal9x7xnx): the toy's sessions file is 3,849 short of used, all
// on one agent whose sessions ran before exact session counts (the shape of the live diff), so the traced sentence shows
function toyLedgerCheck(used: number, credited: number, creditRows: number): NonNullable<Finance["ledgerCheck"]> {
  const diff = used > 3_849 ? 3_849 : 0, exactFrom = "2026-10-31T00:36:54.000Z";
  const byAgent = diff ? [{ agentId: "ag_toy_early", name: "Nell 1", debits: 10_000 + diff, sessions: 10_000, diff, firstAt: "2026-10-28T10:00:00.000Z", lastAt: "2026-10-30T22:00:00.000Z" }] : [];
  return {
    ok: true, identity: "Σ sessions.csv adjusted_tokens + diff = used; Σ credits.csv tokens = credited",
    sessions: { rows: 1_284, sum: used - diff, used, diff, running: 2 },
    credits: { rows: creditRows, sum: credited, credited, diff: 0 },
    explained: { ok: true, identity: "diff = Σ byAgent (debits − sessions) + donation spend", byAgent, otherAgents: { agents: 0, diff: 0 }, donations: 0, beforeExact: diff, exactFrom },
    paths: { sessions: "/api/finance/ledger/sessions.csv", credits: "/api/finance/ledger/credits.csv" },
  };
}

export class MockApi implements Api {
  readonly mock = true;
  private sim = new Sim();
  /** two schedules on the Carbon Cycle Lab, one paused (the building panel's Schedule list, the marks on its schedule board) */
  private schedules = new Map<string, ScheduleView>([["sc_nightly", {
    id: "sc_nightly", buildingId: "bl_carbon", title: "Nightly: check the live rollup", description: "Read the latest rollup and check its numbers against the live town.",
    nextRunAt: new Date(Date.now() + 3 * 3600_000).toISOString(), everyMinutes: null, dailyAt: ["08:00", "20:00"], endsAt: new Date(Date.now() + 14 * 86400_000).toISOString(), maxRuns: null, paused: false,
    lane: "exploration", grantId: null, gap: "rollup numbers drift from the live town", sourceId: null, pages: [], model: null, origin: null,
    status: "active", endedReason: null, lastRunAt: null, lastAssignmentId: null, runs: 2, createdBy: "ag_moss", createdByKind: "agent",
    tokensPerRun: 0, retainer: "none", retainerTokens: null, retainerDecidedBy: null, retainerDecidedAt: null, retainerNote: null, missedRuns: 0, missedSince: null, takerId: null, runsLeft: 27, askTokens: 0, drawnTokens: 0, claimTokens: 0,
    createdAt: new Date(Date.now() - 2 * 86400_000).toISOString(), updatedAt: new Date().toISOString(),
  }], ["sc_weekly", {
    id: "sc_weekly", buildingId: "bl_carbon", title: "Every 6 h: refresh the emissions source cards", description: "Re-check the Global Carbon Budget source cards for new releases.",
    nextRunAt: new Date(Date.now() + 5 * 3600_000).toISOString(), everyMinutes: 360, dailyAt: null, endsAt: new Date(Date.now() + 7 * 86400_000).toISOString(), maxRuns: null, paused: true,
    lane: "retainer", grantId: null, gap: "source cards go stale", sourceId: null, pages: [], model: null, origin: null,
    status: "active", endedReason: null, lastRunAt: null, lastAssignmentId: null, runs: 0, createdBy: "ag_moss", createdByKind: "agent",
    // a retainer ask (1:1 mt_cyd2t5ioob decision 2): the decision queue's "Retainers for scheduled jobs" row and deck slide
    tokensPerRun: 3_000, retainer: "asked", retainerTokens: null, retainerDecidedBy: null, retainerDecidedAt: null, retainerNote: null, missedRuns: 0, missedSince: null, takerId: null, runsLeft: 28, askTokens: 84_000, drawnTokens: 0, claimTokens: 0, buildingName: "Carbon Cycle Lab",
    createdAt: new Date(Date.now() - 86400_000).toISOString(), updatedAt: new Date().toISOString(),
  }]]);
  private started = false;
  private prevStatus = new Map<string, Agent["status"]>();
  /** v1.4: unread messages per visitor (the fixture visitor starts with two) */
  private unread = new Map<string, number>([["ag_visitor", 2]]);

  private need<T>(x: T | undefined, what: string): T {
    if (x === undefined || x === null) throw new ApiError(`${what} not found`, "not_found", 404);
    return x;
  }

  /** who may interact (dc_f0cumcfubk): one stranger already waiting in the decision queue; `?as=visitor` can ask too */
  private access: AccessRequestView[] = [{ id: "ar_octo", userId: "us_octo", message: "I'd like to help with the onboarding copy", status: "pending", decidedBy: null, createdAt: new Date(Date.now() - 40 * 60_000).toISOString(), decidedAt: null, name: "Octo Cat", githubLogin: "octocat", avatarUrl: null }];

  /** "Ask to captain this goal" (gr_bwm0iz7rwl): Octo already asks to captain Trust */
  private captains: CaptainRequestView[] = [{ id: "cr_octo", goalId: "gl_trust", userId: "us_octo", note: "I review finance pages for a living", status: "pending", decidedBy: null, decisionNote: "", createdAt: new Date(Date.now() - 25 * 60_000).toISOString(), decidedAt: null, name: "Octo Cat", githubLogin: "octocat", avatarUrl: null, goalText: "Trust", captainId: "us_mitchell", captainName: "Mitchell" }];
  async askToCaptain(goalId: string, note = ""): Promise<CaptainRequest> {
    await wait(120);
    if (this.captains.some((r) => r.goalId === goalId && r.userId === "us_guest" && r.status === "pending")) throw new ApiError("You already asked to captain this goal; it is waiting for a decision.", "conflict", 409);
    const r: CaptainRequestView = { id: `cr_${Date.now().toString(36)}`, goalId, userId: "us_guest", note: note.trim().slice(0, 280), status: "pending", decidedBy: null, decisionNote: "", createdAt: new Date().toISOString(), decidedAt: null, name: "Guest", githubLogin: "guest", avatarUrl: null, goalText: goalId, captainId: "us_mitchell", captainName: "Mitchell" };
    this.captains.push(r);
    return clone(r);
  }
  async captainRequests(goalId: string) { await wait(); return clone(this.captains.filter((r) => r.goalId === goalId && r.status === "pending")); }
  async decideCaptain(id: string, action: "accept" | "decline", note = ""): Promise<CaptainRequest> {
    await wait(120);
    const r = this.need(this.captains.find((x) => x.id === id), "captain request");
    if (r.status !== "pending") throw new ApiError(`This request was already ${r.status}.`, "conflict", 409);
    Object.assign(r, { status: action === "accept" ? "accepted" : "declined", decidedBy: "us_mitchell", decisionNote: note, decidedAt: new Date().toISOString() });
    this.retireAsks(id, `captain ${action}`);
    return clone(r);
  }

  async devAdminToken() { return "mock-admin-token"; }
  async requestAccess(message: string): Promise<AccessRequest> {
    await wait(120);
    const mine = this.access.find((r) => r.userId === "us_guest" && r.status === "pending");
    if (mine) return clone(mine);
    const r: AccessRequestView = { id: `ar_${Date.now().toString(36)}`, userId: "us_guest", message: message.trim().slice(0, 140), status: "pending", decidedBy: null, createdAt: new Date().toISOString(), decidedAt: null, name: "Guest", githubLogin: "guest", avatarUrl: null };
    this.access.push(r);
    return clone(r);
  }
  async decideAccess(id: string, grant: boolean, directGoalId?: string | null): Promise<AccessRequest> {
    await wait(120);
    const r = this.need(this.access.find((x) => x.id === id), "access request");
    if (r.status !== "pending") throw new ApiError(`This request was already ${r.status}.`, "conflict", 409);
    Object.assign(r, { status: grant ? "granted" : "declined", decidedBy: "us_mitchell", decidedAt: new Date().toISOString() });
    if (grant && directGoalId) await this.grantDirect(r.userId, directGoalId);
    this.retireAsks(id, grant ? "access granted" : "access declined");
    return clone(r);
  }
  private direct: { userId: string; goalId: string; grantedBy: string; createdAt: string }[] = [];
  async members(): Promise<MemberView[]> {
    await wait(60);
    const letIn = this.access.filter((r) => r.status === "granted");
    const rows: MemberView[] = [{ userId: "us_pat", name: "Pat Lee", githubLogin: "patlee", avatarUrl: null, letInAt: new Date(Date.now() - 3 * 86_400_000).toISOString(), direct: [] },
      ...letIn.map((r) => ({ userId: r.userId, name: r.name, githubLogin: r.githubLogin, avatarUrl: r.avatarUrl, letInAt: r.decidedAt, direct: [] }))];
    return clone(rows.map((m) => ({ ...m, direct: this.direct.filter((d) => d.userId === m.userId).map((d) => ({ ...d, text: d.goalId === "gl_town" ? this.sim.town.goal || "The town goal" : d.goalId })) })));
  }
  async grantDirect(userId: string, goalId: string) {
    await wait(120);
    if (!this.direct.some((d) => d.userId === userId && d.goalId === goalId)) this.direct.push({ userId, goalId, grantedBy: "us_mitchell", createdAt: new Date().toISOString() });
  }
  async revokeDirect(userId: string, goalId: string) {
    await wait(120);
    this.direct = this.direct.filter((d) => !(d.userId === userId && d.goalId === goalId));
  }
  private research: ResearchSessionAdmin[] = [demoSession];
  async researchSessions(): Promise<ResearchSessionAdmin[]> { await wait(60); return clone(this.research); }
  async makeResearchLink(friendName: string) {
    await wait(120);
    const now = Date.now();
    const session: ResearchSessionAdmin = { id: `rx_mock${this.research.length}`, friendName, createdAt: new Date(now).toISOString(), expiresAt: new Date(now + 48 * 3_600_000).toISOString(), openedAt: null, status: "invited", consentedAt: null, declinedAt: null, endedAt: null };
    this.research.unshift(session);
    return { url: `${location.origin}/research/mock-token-${session.id}`, session: clone(session) };
  }
  /** the mock friend's Stop (`?research=1`): the closing answers go in this tab's transcript, then the bar says stopped */
  async endResearch(answers?: string[]) {
    await wait(60);
    const at = new Date().toISOString();
    if (answers) this.guide.push(...CLOSING_QUESTIONS.map((q, i): GuideLine => ({ at, speaker: "answer", text: `${q} ${answers[i]?.trim() || "(skipped)"}` })));
    this.researchEnded = at;
  }
  private researchEnded = "";
  private tasks = FIRST_SESSION_TASKS.map(() => false);
  async tickResearchTask(task: number, done: boolean) {
    await wait(60);
    this.tasks[task] = done;
    this.guide.push({ at: new Date().toISOString(), speaker: "task", text: `${done ? "Ticked" : "Unticked"} task ${task + 1}: ${FIRST_SESSION_TASKS[task]}` });
    return [...this.tasks];
  }
  private guide: GuideLine[] = [];
  async guideChat(): Promise<{ lines: GuideLine[]; voice: GuideVoice; tasks: boolean[] }> {
    await wait(60);
    return { lines: clone(this.guide.filter((l) => l.speaker !== "task" && l.speaker !== "answer")), voice: "browser", tasks: [...this.tasks] };
  }
  async askGuide(text: string, screen: string, voice = false): Promise<GuideLine[]> {
    await wait(600);
    const lines: GuideLine[] = [
      { at: new Date().toISOString(), speaker: "friend", text, screen, voice },
      { at: new Date().toISOString(), speaker: "guide", text: "The hydrant in the Town Hall is the decision queue: what waits on a human, one item at a time. Walk into the Town Hall and click it to look.", voice },
    ];
    this.guide.push(...lines);
    return clone(lines);
  }
  async researchTranscript(id: string): Promise<GuideLine[]> { await wait(60); return clone(id === DEMO_ID ? demoTranscript() : this.guide); }
  /** the research page (gr_oi1nj61b6t step 2): the hand-built demo session, plus this tab's own recording when `?research=1` made one */
  async researchRecordings(): Promise<ResearchRecording[]> {
    await wait(60);
    const r = this.recording;
    const mine: ResearchRecording[] = r.startedAt ? [{ rsId: "rx_mockfriend", userId: "us_mitchell", userName: "You (this tab)", startedAt: r.startedAt, chunks: [...r.chunks.keys()],
      bytes: [...r.chunks.values()].reduce((a, b) => a + b, 0), events: 0, lastAt: new Date().toISOString() }] : [];
    return clone([...mine, demoRecording].filter((m) => !this.deletedRecordings.has(m.rsId)));
  }
  private deletedRecordings = new Set<string>();
  async deleteResearchRecording(id: string): Promise<void> {
    await wait(60);
    if (!(await this.researchRecordings()).some((m) => m.rsId === id)) throw new ApiError(`No recording for research session ${id}.`, "not_found", 404);
    this.deletedRecordings.add(id);
  }
  async researchEvents(id: string, _from: number): Promise<ResearchEventsPage> {
    await wait(120);
    const all = await this.researchRecordings();
    const meta = all.find((m) => m.rsId === id);
    if (!meta) throw new ApiError(`No recording for research session ${id}.`, "not_found", 404);
    if (id === DEMO_ID) return { meta, events: clone(demoEvents()), next: null };
    const events = this.recording.raw.flatMap((raw) => {
      const c = JSON.parse(raw) as ResearchChunk;
      return c.events.map((e) => ({ ...e, t: Math.max(0, Math.round(e.timestamp - c.clientStartMs)) }));
    });
    return { meta, events, next: null };
  }
  /** the mock town has no speech key: the mic uses the browser's speech */
  async startVoice(): Promise<{ clientKey: string; model: string }> { await wait(60); throw new Error("Live voice is not set up in this town."); }
  async voiceLine(speaker: "friend" | "guide", text: string, screen: string) { await wait(30); this.guide.push({ at: new Date().toISOString(), speaker, text, screen, voice: true }); }
  async accessRequests(): Promise<AccessRequestView[]> {
    await wait(60);
    return clone(this.access.filter((r) => r.status === "pending"));
  }
  /** the mock's recording: chunk sizes by seq (the browser console reads `__research`) */
  private recording = { startedAt: "", chunks: new Map<number, number>(), raw: [] as string[] };
  async researchStart(_rsId: string, _body: { clientStartMs: number; rttMs: number }) {
    this.recording.startedAt ||= new Date().toISOString();
    (globalThis as { __research?: unknown }).__research = this.recording;
    return { startedAt: this.recording.startedAt, chunks: [...this.recording.chunks.keys()], bytes: [...this.recording.chunks.values()].reduce((a, b) => a + b, 0) };
  }
  async researchChunk(_rsId: string, chunk: ResearchChunk) {
    const raw = JSON.stringify(chunk);
    if (!this.recording.chunks.has(chunk.seq)) this.recording.raw.push(raw);
    this.recording.chunks.set(chunk.seq, raw.length);
    return { bytes: [...this.recording.chunks.values()].reduce((a, b) => a + b, 0) };
  }
  /** `?research=1`: the signed-in user is a consented research friend, so the recorder runs (gr_oi1nj61b6t) */
  async me(): Promise<AuthMe> {
    const r = await this.meBase();
    return new URLSearchParams(location.search).get("research") ? { ...r, researchSession: { id: "rx_mockfriend", status: this.researchEnded ? "ended" as const : "consented" as const, openedAt: null, consentedAt: this.recording.startedAt || null, endedAt: this.researchEnded || null } } : r;
  }
  private async meBase(): Promise<AuthMe> {
    await wait(60);
    // `?as=visitor` signs in as a plain visitor so read-only views can be checked; `?as=member` as a let-in member (Ask to captain)
    const as = new URLSearchParams(location.search).get("as");
    if (as === "member") return clone({ user: { ...this.sim.users[0], id: "us_guest", name: "Guest", githubLogin: "guest" }, roles: [], avatarAgentId: "ag_me", isAdmin: false, canInteract: true, accessRequest: null, direct: [], directDefaultGoalId: null, directBuildingIds: [] });
    // `?as=newmember`: let in while away (gr_58n37j410s step 2): the HUD shows the one-time "You're in" card
    if (as === "newmember") return clone({ user: { ...this.sim.users[0], id: "us_guest", name: "Guest", githubLogin: "guest" }, roles: [], avatarAgentId: "ag_me", isAdmin: false, canInteract: true,
      accessRequest: { status: "granted", message: "", decidedAt: "2026-11-01T01:00:00.000Z", deciders: [this.sim.users[0].name], typicalWaitMs: 900_000, decidedByName: this.sim.users[0].name }, direct: [], directDefaultGoalId: null, directBuildingIds: [] });
    if (as === "visitor") {
      const mine = [...this.access].reverse().find((r) => r.userId === "us_guest");
      return clone({ user: { ...this.sim.users[0], id: "us_guest", name: "Guest", githubLogin: "guest" }, roles: this.sim.roles.filter((r) => r.id === "rl_visitor"), avatarAgentId: "ag_me", isAdmin: false,
        canInteract: mine?.status === "granted", accessRequest: mine ? { status: mine.status, message: mine.message, decidedAt: mine.decidedAt, deciders: [this.sim.users[0].name], typicalWaitMs: null, decidedByName: mine.decidedAt ? this.sim.users[0].name : null } : null, direct: [], directDefaultGoalId: null, directBuildingIds: [] });
    }
    const roleIds = new Set(this.sim.memberships.filter((m) => m.holderKind === "user" && m.holderId === "us_mitchell").map((m) => m.roleId));
    return clone({ user: this.sim.users[0], roles: this.sim.roles.filter((r) => roleIds.has(r.id)), avatarAgentId: "ag_me", isAdmin: true, canInteract: true, accessRequest: null, direct: [], directDefaultGoalId: "gl_town", directBuildingIds: this.sim.buildings.filter((b) => b.kind !== "town-hall").map((b) => b.id) });
  }
  async town() { await wait(); return this.sim.snapshot(); }
  async events(q: EventQuery): Promise<Event[]> {
    await wait(80);
    let ev = this.sim.events.filter((e) => (q.since === undefined || e.id > q.since) && (!q.agentId || e.agentId === q.agentId) && (!q.buildingId || e.buildingId === q.buildingId)
      && (!q.alert || (e.type === "system" && e.payload.alert === q.alert)) && (!q.from || e.ts >= q.from));
    ev = ev.slice(-(q.limit ?? 100));
    return clone(ev);
  }
  async board(buildingId: string, limit = 30) {
    await wait();
    const fyis = (bid: string) => [...this.sim.docs.values()].filter((d) => d.buildingId === bid && d.state === "building" && BOARD_TYPES.includes(d.type)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, limit);
    const hall = this.sim.buildings.find((b) => b.kind === "town-hall");
    const town = hall && hall.id !== buildingId ? fyis(hall.id).map((d) => ({ ...d, townWide: true })) : [];
    const b = this.sim.buildings.find((x) => x.id === buildingId);
    const board = this.sim.grantBoard(buildingId), goalId = b?.goalId ?? "gl_town";
    const cap = this.capAt(goalId);
    const exploration = { ...board.exploration, freeTokens: this.free(goalId).freeTokens, cap: cap ? { ...cap, spentTodayTokens: F_SPENT_TODAY() } : null };
    return clone({ docs: [...town, ...fyis(buildingId)], ...board, exploration });
  }
  async cabinet(buildingId: string, q: CabinetQuery = {}) {
    await wait();
    const filed = [...this.sim.docs.values()].filter((d) => d.buildingId === buildingId && d.state !== "draft" && !BOARD_TYPES.includes(d.type));
    const counts = new Map<string, Cabinet["counts"][number]>();
    for (const d of filed) {
      const k = `${d.type} ${d.authorId}`;
      const c = counts.get(k) ?? { type: d.type, authorId: d.authorId, n: 0 };
      c.n++;
      counts.set(k, c);
    }
    const docs = filed.filter((d) => (!q.type || d.type === q.type) && (!q.authorId || d.authorId === q.authorId))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, q.limit ?? 30);
    return clone({ docs, counts: [...counts.values()] });
  }
  async createBuilding(i: In<typeof CreateBuildingInput>) { await wait(); return clone(this.sim.createBuilding(i.name || "New building", "", i.headcount ?? desksForLot(NEW_LAB_LOT), i.goalId)); }
  /** the nearest goal at or above (one level: the mock tree is flat) that sets an exploration cap; null = uncapped */
  private capAt(goalId: string): { tokensPerDay: number; goalId: string } | null {
    // the smallest cap on the path wins, like core free-tokens.ts exploreCapAt
    const caps = [goalId, "gl_town"].flatMap((g) => MOCK_CAP[g] ? [{ tokensPerDay: MOCK_CAP[g], goalId: g }] : []);
    return caps.reduce<{ tokensPerDay: number; goalId: string } | null>((m, c) => !m || c.tokensPerDay < m.tokensPerDay ? c : m, null);
  }
  /** the desk total in force at a goal (the root or the goal's top-level pillar, the mock tree is two levels deep) with the desks under the goal that sets it */
  private desksAt(goalId: string): { total: number; goalId: string; desks: number } | null {
    const pillar = goalId === "gl_town" ? null : goalId.split("_").slice(0, 2).join("_");
    const sets = ["gl_town", pillar, goalId].flatMap((g) => g && MOCK_DESKS[g] != null ? [{ total: MOCK_DESKS[g], goalId: g }] : []);
    const min = sets.reduce<{ total: number; goalId: string } | null>((m, c) => !m || c.total < m.total ? c : m, null);
    if (!min) return null;
    const under = (gid: string | null | undefined) => min.goalId === "gl_town" || (gid ?? "gl_town") === min.goalId || (gid ?? "").startsWith(`${min.goalId}_`);
    return { ...min, desks: this.sim.buildings.filter((b) => under(b.goalId)).reduce((s, b) => s + b.headcount, 0) };
  }
  /** Free tokens under a goal, like core free-tokens.ts: the general balance + earmarks at or above it, less every live grant's remaining and open ask (no reservations in the toy) */
  private free(goalId: string): FreeTokens {
    const live = this.bankInputs.filter((i) => !i.cancelledAt);
    const generalTokens = live.filter((i) => !i.goalId).reduce((s, i) => s + i.creditedTokens, 0);
    const earmarkTokens = live.filter((i) => i.goalId === goalId || i.goalId === "gl_town").reduce((s, i) => s + i.creditedTokens, 0);
    const grants = [...this.sim.grants.values()];
    const fundedRemainingTokens = grants.filter((g) => g.status === "funded" || g.status === "checkpoint").reduce((s, g) => s + Math.max(0, (g.grantTokens ?? 0) - g.spentTokens), 0);
    const openAsksTokens = grants.filter((g) => g.status === "proposed" || g.status === "countered").reduce((s, g) => s + g.askTokens, 0);
    const reserveTokens = this.sim.town.operatingReserveTokens;
    const freeTokens = Math.max(0, generalTokens - reserveTokens - fundedRemainingTokens - openAsksTokens) + earmarkTokens;
    const funded = [...this.schedules.values()].filter((x) => x.status === "active" && x.retainer === "funded");
    const retainerTokens = funded.reduce((t, x) => t + x.claimTokens, 0);
    return { goalId, generalTokens, reserveTokens, earmarkTokens, fundedRemainingTokens, openAsksTokens, reservedTokens: 0, retainerTokens, retainerJobs: funded.length, freeTokens: Math.max(0, freeTokens - retainerTokens) };
  }
  /** the mock's goal tree: the root with its Fund/Join/Trust placeholders (the root sets an exploration cap its children inherit); buildings sit where their goalId says */
  async goalTree(): Promise<GoalTreeNode> {
    await wait();
    const owner = { goalId: "gl_town", userId: "us_mitchell", name: "Mitchell" };
    const node = (id: string, parentId: string | null, text: string, children: GoalTreeNode[] = []): GoalTreeNode => ({
      id, parentId, text, status: "active", ownerId: null, owner, keyResults: [], children,
      exploreCapTokensPerDay: MOCK_CAP[id] ?? null, explore: null, exploreChunkTokens: null, desksTotal: MOCK_DESKS[id] ?? null,
      funding: { exploreCap: this.capAt(id), explore: { on: true, onFrom: null, chunkTokens: 100_000, chunkFrom: null }, exploreSpentTodayTokens: F_SPENT_TODAY(), desksTotal: this.desksAt(id), free: this.free(id) },
      buildings: this.sim.buildings.filter((b) => (b.goalId ?? "gl_town") === id).map((b) => ({ id: b.id, name: b.name, headcount: b.headcount, inUse: Math.min(b.headcount, [...this.sim.agents.values()].filter((a) => a.homeBuildingId === b.id && a.status === "working").length) })),
    });
    // a second level so the canvas shows grandchildren (folded behind +N chips as it opens); the root has a captain of its own (Mitchell)
    const root = node("gl_town", null, this.sim.town.goal || "The town goal", [
      node("gl_fund", "gl_town", "Fund", [node("gl_fund_see", "gl_fund", "A funder sees what every token bought, per goal and per week")]),
      node("gl_join", "gl_town", "Join", [node("gl_join_start", "gl_join", "A signed-in stranger can start their own collective from the web in minutes"), node("gl_join_first", "gl_join", "A stranger finishes useful work in their first session without help")]),
      node("gl_trust", "gl_town", "Trust", [node("gl_trust_up", "gl_trust", "The town stays up as it grows")]),
      // a fourth child, as on the live town: the canvas must open with all four readable at 1280×800 (gr_nhayb7s9bd)
      node("gl_known", "gl_town", "People who would use Muster Town know that it exists"),
    ]);
    root.ownerId = "us_mitchell";
    return clone(root);
  } // desks follow floor space: a sent headcount is ignored
  async goalTreeWithRetired() { return this.goalTree(); }
  // the mock's goals hold no archived key results (its key results sit on grants)
  async goalKeyResults(_id: string): Promise<KeyResult[]> { await wait(); return []; }
  async keyResult(id: string): Promise<KeyResult> { await wait(); return clone(this.need(this.sim.keyResults.get(id), "key result")) as KeyResult; }
  async goalSpend(id: string, days = 7): Promise<GoalSpend> {
    await wait();
    const z = { grant: 0, exploration: 0, directed: 0, retainer: 0, managing: 0, oneOnOnes: 0, none: 0 };
    const now = Date.now();
    return { goalId: id, days, from: new Date(now - days * 86_400_000).toISOString(), to: new Date(now).toISOString(), total: 0, sessions: 0, byLane: z, series: [], seriesUnit: "day", byBuilding: [], byGrant: [], results: [], visitors: 0 };
  }
  /** the goal and every goal under it in the mock tree (empty for an unknown goal) */
  private async subtreeOf(id: string): Promise<Set<string>> {
    const out = new Set<string>();
    const walk = (n: GoalTreeNode, inside: boolean) => { const on = inside || n.id === id; if (on) out.add(n.id); n.children.forEach((c) => walk(c, on)); };
    walk(await this.goalTree(), false);
    return out;
  }
  /** GET /api/goals/:id/produced: the subtree's shipped notices in the window, newest first; grants closed and key results from the fixture's closed-loop and verified notices */
  async goalProduced(id: string, days = 30, limit = 5): Promise<GoalProduced> {
    const ids = await this.subtreeOf(id);
    const to = Date.now(), from = to - days * 86_400_000;
    const rows = this.noticeRows.filter((n) => (n.goalId ? ids.has(n.goalId) : id === "gl_town" && ids.size > 0) && Date.parse(n.createdAt) >= from)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const shipped = rows.filter((n) => n.kind === "shipped");
    const closed = rows.filter((n) => n.kind === "closed-loop");
    const met = rows.filter((n) => n.kind === "verified");
    return {
      goalId: id, days, from: new Date(from).toISOString(), to: new Date(to).toISOString(),
      counts: { shipped: shipped.length, grantsClosed: closed.length, keyResultsMet: met.length + closed.length, keyResultsUnverified: closed.length, keyResultsMissed: 0, tokens: closed.length * 450_000 + shipped.length * 120_000 },
      shipped: clone(shipped.slice(0, limit).map((n) => ({ id: n.id, title: n.title, body: n.body, picture: n.picture, buildingId: n.buildingId, goalId: n.goalId, refs: n.refs, createdAt: n.createdAt }))),
      grants: closed.map((n) => ({ id: n.refs.find((r) => r.startsWith("gr_")) ?? n.id, title: n.title, goalId: n.goalId, buildingId: n.buildingId ?? "workshop", outcome: "done", closedAt: n.createdAt, spentTokens: 450_000, grantTokens: 1_000_000 })),
      keyResults: met.map((n) => ({ id: n.refs[0] ?? n.id, text: n.title, status: "met" as const, at: n.createdAt })),
    };
  }
  async funderWeek(userId = "me", days = 7): Promise<FunderWeekView> {
    await wait();
    const now = Date.now(), at = (h: number) => new Date(now - h * 3_600_000).toISOString();
    const mine = this.bankInputs.filter((i) => !i.cancelledAt || i.goalId);
    const key = mine.find((i) => i.source === "api-key");
    const line = (h: number, tokens: number, title: string, building: string, grant: string | null): FunderWeek["literal"]["sessions"][number] => ({
      sessionId: `se_toy${h}`, at: at(h), purpose: "work", tokens, assignmentId: `as_toy${h}`, title, buildingId: building, buildingName: this.sim.buildings.find((b) => b.id === building)?.name ?? building,
      goalId: key?.goalId ?? "gl_town", grantId: grant, grantName: grant ? "Visitors finish a first task" : null, reportId: null, reportTitle: null, inputId: key?.id ?? null,
    });
    const literal = key ? [line(3, 84_000, "Draft the starter brief", this.sim.buildings[0]?.id ?? "workshop", "gr_toy"), line(27, 51_000, "Check the brief live", this.sim.buildings[0]?.id ?? "workshop", "gr_toy")] : [];
    const week: FunderWeek = {
      userId, userName: "Mitchell", days, from: new Date(now - days * 86_400_000).toISOString(), to: new Date(now).toISOString(),
      streams: mine.map((i) => ({ inputId: i.id, label: i.label, source: i.source, story: i.source === "api-key" ? "literal" : "pro-rata", goalId: i.goalId ?? null, goalPath: i.goalId ?? null, balance: i.creditedTokens, cancelledAt: i.cancelledAt, creditedTokens: i.source === "subscription" ? 3_500_000 : 0, sessions: i === key ? literal.length : 0, tokens: i === key ? 135_000 : 0 })),
      literal: { tokens: literal.reduce((n, l) => n + l.tokens, 0), sessions: literal },
      proRata: { share: 0, yourCreditedTokens: 0, poolCreditedTokens: 0, poolSessions: 0, poolTokens: 0, tokens: 0, byAssignment: [] },
      goalIds: key?.goalId ? [key.goalId] : [], everything: !key,
    };
    return clone({ ...week, slide: funderSlide(week) });
  }
  async buildingQueue(id: string): Promise<QueueBoard> {
    await wait();
    const b = this.sim.buildings.find((x) => x.id === id);
    return { lanes: b ? [{ buildingId: b.id, buildingName: b.name, desks: b.headcount, exploreBlock: "the last 3 explorers found nothing; next may start at 2026-11-20 05:30 UTC", queued: [], held: [], running: [], done: [] }] : [], at: new Date().toISOString() };
  }
  /** two open proposals the Planner drafted in a 1:1 (no ask in the queue): the Goal tree's "2 proposals waiting" and its list */
  private proposals: GoalProposalView[] = [
    { id: "gp_mockadd01", action: "add-goal", targetId: null, parentId: "gl_join", fields: { text: "A new member knows what to do in their first minute" }, why: "Mitchell asked the Planner for a goal on first-minute clarity.", proposedBy: "ag_planner", buildingId: null, reorgId: null, sourceDocIds: [], status: "open", decidedBy: null, decidedAt: null, note: "", resultId: null, foldedInto: null, createdAt: "2026-12-06T20:00:00Z", proposedByName: "Planner", outsideScope: false },
    { id: "gp_mockedit1", action: "edit", targetId: "gl_trust_up", parentId: null, fields: { text: "The town stays up and fast as it grows" }, why: "Speed is part of staying up.", proposedBy: "ag_planner", buildingId: null, reorgId: null, sourceDocIds: [], status: "open", decidedBy: null, decidedAt: null, note: "", resultId: null, foldedInto: null, createdAt: "2026-12-06T21:00:00Z", proposedByName: "Planner", outsideScope: false },
  ];
  async goalProposals(status?: string) { await wait(); return clone(this.proposals.filter((p) => !status || p.status === status)); }
  async createGoal(): Promise<never> { throw new ApiError("Editing the goal tree needs the real server.", "unsupported", 501); }
  async updateGoal(): Promise<never> { throw new ApiError("Editing the goal tree needs the real server.", "unsupported", 501); }
  async retireGoal(): Promise<never> { throw new ApiError("Editing the goal tree needs the real server.", "unsupported", 501); }
  /** the mock marks it decided (the tree itself does not change): enough for the waiting count to drop */
  async decideGoalProposal(id?: string, input?: { action: "accept" | "cut"; note?: string }): Promise<GoalProposalView> {
    await wait();
    const p = this.proposals.find((x) => x.id === id && x.status === "open");
    if (!p) throw new ApiError("Editing the goal tree needs the real server.", "unsupported", 501);
    Object.assign(p, { status: input?.action === "cut" ? "cut" : "accepted", decidedBy: "us_mitchell", decidedAt: now(), note: input?.note ?? "" });
    this.sim.event("goal.proposal", null, `Goal proposal ${p.status}`, { proposalId: p.id }, null); // the Goal tree and the queue reload on it
    return clone(p);
  }
  async changeGoal(): Promise<never> { throw new ApiError("Editing the goal tree needs the real server.", "unsupported", 501); }
  async goalChanges() { await wait(); return []; }
  async reviewKeyResult(): Promise<never> { throw new ApiError("Editing the goal tree needs the real server.", "unsupported", 501); }
  /** the mock's Planner (fixture ag_planner) takes its own 1:1 at the Town Hall, as core createOneOnOne does */
  async openPlanner() {
    const hall = this.sim.buildings.find((x) => x.kind === "town-hall");
    const planner = hall ? [...this.sim.agents.values()].find((a) => a.homeBuildingId === hall.id && a.title === "Planner") : undefined;
    if (!hall || !planner) throw new ApiError("The Planner needs the real server.", "unsupported", 501);
    return this.openOneOnOne(hall.id, { agentId: planner.id });
  }
  async intray(buildingId: string) {
    await wait();
    const b = this.need(this.sim.buildings.find((x) => x.id === buildingId), "building");
    const hall = b.kind === "town-hall";
    return clone({ ...this.sim.intray(buildingId), ...(hall ? { asks: this.openAsks(), notices: this.noticeRows.slice(0, 20) } : {}), access: b.kind === "town-hall" ? this.access.filter((r) => r.status === "pending") : [], captains: b.kind === "town-hall" ? this.captains.filter((r) => r.status === "pending") : [], retainers: b.kind === "town-hall" ? [...this.schedules.values()].filter((x) => x.status === "active" && (x.retainer === "asked" || x.retainer === "countered")) : [] });
  }
  /** A small stand-in for the server's review deck (core/src/review-deck.ts): slide 1, one slide per grant or report. */
  async reviewDeck(): Promise<ReviewDeck> {
    await wait();
    const t = this.sim.intray(this.sim.buildings.find((b) => b.kind === "town-hall")?.id ?? "town-hall");
    const slide = (x: Omit<ReviewSlide, "notes" | "pictures" | "since" | "waiters" | "history" | "buildingId">, since: string | null = null): ReviewSlide =>
      ({ notes: "", pictures: [], since, waiters: 0, history: "", buildingId: null, ...x });
    const slides: ReviewSlide[] = [slide({ key: "town", kind: "town", itemId: null, group: 0, title: "State of the town", text: `# Review deck: the state of the town\n\n**${t.grants.length + t.reports.length} decisions below.**` })];
    for (const g of t.grants.filter((x) => x.status !== "countered")) {
      const kind = g.status === "checkpoint" ? "checkpoint" : "proposal";
      slides.push(slide({ key: `${kind}:${g.id}`, kind, itemId: g.id, grantId: g.id, group: kind === "checkpoint" ? 1 : 4, title: grantName(g), text: `## ${grantName(g)}\n\n**What it is:** ${g.objective}\n\n**Your call:** fund, counter or reject` }, g.updatedAt));
    }
    for (const d of t.reports) slides.push(slide({ key: `report:${d.id}`, kind: "report", itemId: d.id, docIds: [d.id], group: 5, title: d.title, text: `## ${d.title}\n\n${d.body}` }, d.createdAt));
    slides.sort((a, b) => a.group - b.group);
    // like core review-deck.ts (legible delegation step 5): one slide per ask in rank order, an item slide under the ask's header when the item has one
    const ranked = this.openAsks().sort((a, b) => (a.rank ?? 1e9) - (b.rank ?? 1e9) || a.createdAt.localeCompare(b.createdAt));
    const used = new Set<ReviewSlide>();
    const asked = ranked.map((a) => {
      const d = slides.find((x) => !used.has(x) && x.itemId && x.itemId === a.targetId);
      const head = `_Ask${a.rank ? ` #${a.rank}` : ""} (${a.type}): ${a.title}_\n\n${a.recommendation ? `**Recommended:** ${a.recommendation}\n\n` : ""}`;
      if (d) { used.add(d); return { ...d, text: head + d.text, askId: a.id }; }
      return slide({ key: `ask:${a.id}`, kind: "ask", itemId: a.id, askId: a.id, group: a.type === "money" ? 4 : 5, title: a.title,
        text: `## ${a.title}\n\n${head}${a.body}\n\n**Choices:** ${a.branches.map((b) => b.label).join(" · ")}` }, a.createdAt);
    });
    const town = slides.shift()!;
    const rest = slides.filter((x) => !used.has(x));
    const slate = this.noticeRows.find((x) => x.kind === "slate");
    slides.length = 0;
    if (slate) slides.push(slide({ key: `slate:${slate.id}`, kind: "slate", itemId: null, group: 0, title: slate.title, text: `## ${slate.title}\n\n${slate.body}` }, slate.createdAt));
    slides.push(town, ...asked, ...rest);
    return clone({ title: "Review deck", generatedAt: new Date().toISOString(), slides });
  }
  async grant(id: string) {
    await wait(60);
    const g = clone(this.need(this.sim.grants.get(id), "grant"));
    // what managing it cost (gr_064fmkq31s): a grant that has spent was reviewed; one wake per ~60k spent, a tenth of its spend
    const wakes = Math.ceil(g.spentTokens / 60_000);
    return wakes ? { ...g, managing: { tokens: Math.round(g.spentTokens / 10), wakes, decisions: wakes + 1 } } : g;
  }
  async grants(buildingId: string) { await wait(60); return clone([...this.sim.grants.values()].filter((g) => g.buildingId === buildingId && g.status !== "draft")); }
  /** as core's Grants.list subtree: grants filed on a goal under the building's attachment (the mock's tree) */
  async subtreeGrants(buildingId: string) {
    const b = this.need(this.sim.buildings.find((x) => x.id === buildingId), "building");
    const walk = (n: GoalTreeNode): GoalTreeNode | null => n.id === (b.goalId ?? "gl_town") ? n : n.children.map(walk).find(Boolean) ?? null;
    const at = walk(await this.goalTree());
    const ids = (n: GoalTreeNode): string[] => [n.id, ...n.children.flatMap(ids)];
    const scope = new Set(at ? ids(at) : []);
    return clone([...this.sim.grants.values()].filter((g) => g.status !== "draft" && !!g.goalId && scope.has(g.goalId)));
  }
  async decideGrant(id: string, i: In<typeof DecideGrantInput>) {
    await wait();
    // like the server: continue is refused at the ceiling (a held grant is adjusted or cut)
    if (i.action === "continue") throw new ApiError("A grant holds only at its ceiling: adjust it (a new ceiling) or cut it.", "conflict", 409);
    const g = clone(this.sim.decideGrant(id, i));
    this.retireAsks(id, `grant ${i.action}`);
    return g;
  }
  // ---- asks and notices (docs/legible-delegation.md §4, §8), like core asks.ts and notices.ts ----
  private askRows: Ask[] = clone(fixtureAsks);
  private noticeRows: Notice[] = clone(fixtureNotices);
  /** open and deferred asks, oldest first (core openAsks) */
  private openAsks() { return this.askRows.filter((a) => a.status === "open" || a.status === "deferred").sort((a, b) => a.createdAt.localeCompare(b.createdAt)); }
  /** the target's deciding event fired: its live asks retire (core retireAsks) */
  private retireAsks(targetId: string, reason: string) {
    for (const a of this.askRows) if (a.targetId === targetId && (a.status === "open" || a.status === "deferred")) Object.assign(a, { status: "retired", retiredBy: reason, updatedAt: now(), history: [...a.history, { at: now(), action: "retire", by: "system", note: reason }] });
  }
  async getAsk(id: string) { await wait(40); return clone(this.need(this.askRows.find((a) => a.id === id), "ask")); }
  /** like core actOnAsk: the pressed branch's act is done on the target, then the ask is decided if its hook left it live */
  async decideAsk(id: string, label: string, fields: Omit<In<typeof DecideAskInput>, "decision"> = {}) {
    await wait(60);
    const note = fields.note;
    const decision = note?.trim() ? `${label}. ${note.trim()}` : label;
    const a = this.need(this.askRows.find((x) => x.id === id), "ask");
    if (a.status !== "open" && a.status !== "deferred") throw new ApiError(`This ask is ${a.status}.`, "conflict", 409);
    const b = a.branches.find((x) => x.label.trim().toLowerCase() === label.trim().toLowerCase());
    const act = b ? branchAct(a, b) : null;
    const t = a.targetId ?? "";
    if (act?.kind === "grant") await this.decideGrant(t, { action: act.action, note: note ?? "", ...(fields.tokens ? { tokens: fields.tokens } : {}) });
    else if (act?.kind === "retainer") await this.decideRetainer(t, { action: act.action, note });
    else if (act?.kind === "captain") await this.decideCaptain(t, act.action, note);
    else if (act?.kind === "access") await this.decideAccess(t, act.grant);
    else if (act?.kind === "request") await this.request(t, act.action, note);
    else if (act?.kind === "goal") await this.decideGoalProposal(t, { action: act.action === "cut" ? "cut" : "accept", note });
    if (a.status !== "open" && a.status !== "deferred") return clone(a);
    Object.assign(a, { status: "decided", decision, decidedBy: "us_mitchell", decidedAt: now(), updatedAt: now(), history: [...a.history, { at: now(), action: "decide", by: "us_mitchell", note: decision }] });
    return clone(a);
  }
  async deferAsk(id: string, until: string) {
    await wait(60);
    const a = this.need(this.askRows.find((x) => x.id === id), "ask");
    Object.assign(a, { status: "deferred", deferredUntil: until, updatedAt: now(), history: [...a.history, { at: now(), action: "defer", by: "us_mitchell", note: until }] });
    return clone(a);
  }
  /** GET /api/notices: newest first, filtered by building, goal and kind (default 50, at most 200) */
  async notices(q: { building?: string; goal?: string; kind?: NoticeKind; limit?: number } = {}) {
    await wait(60);
    // the goal filter covers the subtree; the root also keeps notices filed with no goal (core notices.ts goalNoticeWhere)
    const ids = q.goal ? await this.subtreeOf(q.goal) : null;
    const inGoal = (n: Notice) => !ids || (n.goalId ? ids.has(n.goalId) : q.goal === "gl_town" && ids.size > 0);
    // with no kind filter a closed grant shows once: its shipped notices sit in its closed-loop card as items (core notices.ts listNotices)
    const loops = this.noticeRows.filter((n) => n.kind === "closed-loop");
    const folded = (n: Notice) => !q.kind && n.kind === "shipped" && loops.some((c) => n.refs.includes(c.refs[0]!) && c.goalId === n.goalId && c.buildingId === n.buildingId);
    const rows: FeedNotice[] = this.noticeRows.filter((n) => (!q.building || n.buildingId === q.building) && inGoal(n) && (!q.kind || n.kind === q.kind) && !folded(n))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, Math.min(200, q.limit ?? 50));
    if (q.kind) return clone(rows);
    return clone(rows.map((n) => {
      const items = n.kind === "closed-loop" ? this.noticeRows.filter((s) => s.kind === "shipped" && s.refs.includes(n.refs[0]!) && s.goalId === n.goalId && s.buildingId === n.buildingId).sort((a, b) => a.createdAt.localeCompare(b.createdAt)) : [];
      return items.length ? { ...n, items: items.map((it) => ({ id: it.id, title: it.title, body: it.body, picture: it.picture })) } : n;
    }));
  }
  /** GET /api/town/pricing (admin): the table, oversell and the calibration */
  async pricing() { await wait(); return { ...clone(grantPricingOf(this.sim.town)), stepCalibration: clone(stepCalibration), figuresAt: now() }; }
  /** PUT /api/town/defaults with the step-size table and oversell (admin) */
  async setGrantPricing(patch: GrantPricingPatch) {
    await wait(60);
    const next = grantPricingOf({ ...this.sim.town, ...Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)) });
    Object.assign(this.sim.town, next);
    return clone(next);
  }
  async closeGrant(id: string, i: In<typeof CloseGrantInput>) { await wait(); return clone(this.sim.closeGrant(id, i)); }
  async stopGrant(id: string, i: In<typeof StopGrantInput>) { await wait(); return clone(this.sim.stopGrant(id, i.reason)); }
  async keyResults(buildingId: string) { await wait(); this.need(this.sim.buildings.find((b) => b.id === buildingId), "building"); return clone(this.sim.grantBoard(buildingId)); }
  async updateKeyResult(id: string, i: In<typeof UpdateKeyResultInput>) { await wait(); return clone(this.sim.updateKeyResult(id, i)); }
  async deleteKeyResult(id: string) { await wait(); this.sim.deleteKeyResult(id); }
  async engagement(): Promise<EngagementView> {
    await wait();
    const day = (ago: number) => new Date(Date.now() - ago * 86_400_000).toISOString().slice(0, 10);
    const zero = { humans: 0, spoke: 0, oneOnOnes: 0, flags: 0, decisions: 0, asked: 0, letIn: 0, declined: 0, acted: 0 };
    const daily = [
      { ...zero, day: day(6), humans: 2, spoke: 5, oneOnOnes: 1, decisions: 3 },
      { ...zero, day: day(2), humans: 3, spoke: 9, flags: 2, decisions: 6, asked: 1, letIn: 1, acted: 1 },
      { ...zero, day: day(0), humans: 1, spoke: 2, oneOnOnes: 1, decisions: 1 },
    ];
    const totals = Object.fromEntries((Object.keys(zero) as (keyof typeof zero)[]).map((k) => [k, daily.reduce((n, r) => n + r[k], 0)])) as typeof zero;
    return { days: 30, from: day(29), to: day(0), daily, totals: { ...totals, humans: 4 }, medianDecisionMs: 3 * 3_600_000 };
  }
  async healthStats(): Promise<TownHealthView> {
    await wait();
    const day = (ago: number) => new Date(Date.now() - ago * 86_400_000).toISOString().slice(0, 10);
    const line = (paper: number, hit: number, overrun: number): HealthLineView => ({
      sessions: 40, tokens: 900_000, paperworkTokens: Math.round(900_000 * paper), paperworkShare: paper, cacheRead: Math.round(9e6 * hit), cacheWrite: Math.round(9e6 * (1 - hit)),
      hitRatio: hit, medianCacheWrite: 61_000, overrunTokens: overrun, reports: 20, perReport: 45_000,
      byLane: { grant: { tokens: 500_000, reports: 10, perReport: 50_000 }, directed: { tokens: 250_000, reports: 6, perReport: 41_667 }, manager: { tokens: 150_000, reports: 4, perReport: 37_500 } },
    });
    const days = Array.from({ length: 14 }, (_, i) => ({ day: day(13 - i), ...line(0.1 + (i % 4) * 0.03, 0.62 + (i % 5) * 0.05, i === 11 ? 30_000 : 0) }));
    const weeks = [3, 2, 1, 0].map((w) => ({ week: day(w * 7 + 3), ...line(0.13, 0.72, w === 0 ? 30_000 : 0) }));
    return {
      from: day(27), to: new Date().toISOString(), thresholds: { paperworkMax: 0.15, hitMin: 0.7 }, days, weeks, last24h: line(0.18, 0.66, 30_000),
      notCounted: { sessions: 3, tokens: 12_000 },
      quiet: { count: 1, tokensHeld: 140_000, grants: [{ grantId: "gr_quietdemo1", title: "A grant nobody closed", buildingId: "workshop", quietSince: new Date(Date.now() - 5 * 86_400_000).toISOString(), tokensHeld: 140_000 }] },
      definitions: { quiet: "Funded grants with no work in flight, no open ask and no thread entry for 72 hours.", paperwork: "Kickoff, checkpoint and manager-wake tokens ÷ (grant lane + those).", hitRatio: "Cache reads ÷ (reads + writes).", medianCacheWrite: "The median session's cache writes.", overrun: "Tokens past a grant's 100% hold.", perReport: "A lane's tokens ÷ its reports." },
    };
  }
  private guestCardViews = 41;
  async joinFunnel(): Promise<JoinFunnelView> {
    await wait();
    const day = (ago: number) => new Date(Date.now() - ago * 86_400_000).toISOString().slice(0, 10);
    const to = day(0), from = day(29);
    const zero = { homeViews: 0, guestCardViews: 0, guestVisitors: 0, signInStarted: 0, signInDone: 0, signInFailed: 0, signIns: 0, asked: 0, letIn: 0, declined: 0, acted: 0, doorFund: 0, doorCaptain: 0, doorAgent: 0, homePage2: 0, homePage3: 0, homeSkip: 0, homeOpen: 0, homeTile: 0, homeCard: 0 };
    const workshop = [
      { ...zero, day: day(6), homeViews: 5, guestCardViews: 9, guestVisitors: 4, signInStarted: 2, signInDone: 1, signInFailed: 1, signIns: 1 },
      { ...zero, day: day(2), homeViews: 7, homeCard: 6, guestCardViews: 14, guestVisitors: 6, signInStarted: 1, signIns: 1, asked: 1, letIn: 1, doorFund: 1, doorCaptain: 1, doorAgent: 2, homePage2: 5, homePage3: 4, homeSkip: 3, homeOpen: 1, homeTile: 2 },
      { ...zero, day: day(0), homeViews: 3, guestCardViews: this.guestCardViews - 23, guestVisitors: 2, asked: 1 },
    ];
    const hosted = [{ ...zero, day: day(2), guestCardViews: 4, guestVisitors: 2, signInStarted: 1, signIns: 1, asked: 1, declined: 1 }];
    const sources = [{ day: day(0), step: "homeViews" as const, source: "news.ycombinator.com", count: 2 }, { day: day(0), step: "homeViews" as const, source: "direct", count: 1 }];
    const blogReads = [{ day: day(0), slug: "engineering-human-oversight-with-decision-queues", source: "ref:hn", count: 3 }];
    const sum = (rows: typeof workshop) => Object.fromEntries((Object.keys(zero) as (keyof typeof zero)[]).map((k) => [k, rows.reduce((n, r) => n + r[k], 0)])) as typeof zero;
    const collectives = [
      { slug: "workshop", days: 30, from, to, daily: workshop, totals: sum(workshop), decisions: 1, medianDecisionMs: 3 * 3_600_000, sources, blogReads },
      { slug: "hollyville", days: 30, from, to, daily: hosted, totals: sum(hosted), decisions: 1, medianDecisionMs: 15_000, sources: [], blogReads: [] },
    ];
    return { days: 30, from, to, decisions: 2, medianDecisionMs: Math.round((3 * 3_600_000 + 15_000) / 2), totals: sum([...workshop, ...hosted]), collectives, sources, blogReads };
  }
  async countGuestCardView() { this.guestCardViews++; }
  async countDoor(_door: "fund" | "captain" | "agent") { /* the mock keeps no door counts */ }
  /** browser errors (gr_cyqzweu6ed): kept by message and panel, as the server keeps them by signature */
  private clientErrorKinds: ClientErrorKindView[] = [];
  async reportClientError(b: ClientErrorPost) {
    const signature = `${b.source}: ${b.message}`, now = new Date().toISOString();
    const k = this.clientErrorKinds.find((x) => x.signature === signature);
    if (k) { k.count++; k.lastSeen = now; return; }
    this.clientErrorKinds.push({ signature, source: b.source, message: b.message, frame: "", panel: b.panel, route: b.route || null, firstCommit: "mock", lastCommit: "mock", count: 1, firstSeen: now, lastSeen: now, newSinceDeploy: true });
  }
  async clientErrors(): Promise<ClientErrorsView> {
    await wait();
    const kinds = clone(this.clientErrorKinds).sort((a, b) => b.count - a.count);
    return { from: new Date(Date.now() - 86_400_000).toISOString(), to: new Date().toISOString(), deployedAt: null, kinds, total: kinds.reduce((n, k) => n + k.count, 0), newSinceDeploy: kinds.filter((k) => k.newSinceDeploy).length };
  }
  /** server errors (gr_v3vnp2goqj): the mock server never fails, so its list is empty */
  async serverErrors(): Promise<ServerErrorsView> {
    await wait();
    return { from: new Date(Date.now() - 86_400_000).toISOString(), to: new Date().toISOString(), deployedAt: null, kinds: [], total: 0, newSinceDeploy: 0 };
  }
  async dismiss(id: string, purge = false) { await wait(); this.sim.dismiss(id, purge); }
  async ban(id: string, reason: string) { await wait(); return clone(this.sim.ban(id, reason)); }
  async building(id: string) { await wait(); return clone(this.need(this.sim.buildings.find((x) => x.id === id), "building")); }
  async updateBuilding(id: string, i: In<typeof UpdateBuildingInput>) {
    await wait();
    const b = this.need(this.sim.buildings.find((x) => x.id === id), "building");
    const { headcount: _ignored, ...rest } = i; // desks follow floor space: a sent headcount is ignored, like the server
    Object.assign(b, rest);
    this.sim.emit({ type: "building", building: b }); // no intray: the client keeps the last count
    this.sim.event("building.updated", null, `${b.name} settings updated`, {}, id);
    return clone(b);
  }
  // the mock has no furniture model: the editor needs the real server
  async layout(): Promise<RoomLayout> { throw new ApiError("Edit layout needs the real server.", "unsupported", 501); }
  async previewLayout(): Promise<LayoutPreview> { throw new ApiError("Edit layout needs the real server.", "unsupported", 501); }
  async saveLayout(): Promise<Building> { throw new ApiError("Edit layout needs the real server.", "unsupported", 501); }
  async dropAgent(): Promise<{ pos: Tile; home: boolean }> { throw new ApiError("Moving a resident needs the real server.", "unsupported", 501); }
  async registerVisitor(i: In<typeof RegisterVisitorInput>) { await wait(); return { agent: clone(this.sim.createVisitor(i.name, i.buildingId ?? (i.goalId ? this.sim.buildings.find((b) => b.goalId === i.goalId)?.id : undefined))), token: `mt_mock_${Math.random().toString(36).slice(2, 14)}` }; }
  async setAgentPermissions(): Promise<never> { throw new ApiError("Agent permissions need the real server.", "unsupported", 501); }
  async setAgentModel(id: string, model: string | null) {
    await wait();
    const agent = this.need(this.sim.agents.get(id), "agent");
    agent.model = model;
    return clone({ agent, effectivePermissions: [], permissions: { inheritsOwner: agent.inheritsOwner, deniedPermissions: agent.deniedPermissions, ownerUserId: agent.ownerUserId, ownerName: null, canEdit: false, canSetModel: true } });
  }
  async agent(id: string): Promise<AgentDetail> {
    await wait();
    const agent = this.need(this.sim.agents.get(id), "agent");
    const reports = [...this.sim.docs.values()].filter((d) => d.type === "report" && d.authorId === id).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return clone({
      agent, recentEvents: this.sim.events.filter((e) => e.agentId === id).slice(-50),
      permissions: { inheritsOwner: agent.inheritsOwner, deniedPermissions: agent.deniedPermissions, ownerUserId: agent.ownerUserId, ownerName: null, canEdit: false, canSetModel: agent.kind === "resident" }, effectivePermissions: [],
      currentSession: agent.status === "working" ? { id: `se_${id}`, agentId: id, assignmentId: agent.currentAssignmentId, meetingId: null, purpose: "work" as const, backend: "host" as const, status: "running" as const, model: agent.model ?? "claude-opus-5-5", sdkSessionId: null, ...splitRaw(agent.spentTokensToday, agent.model), tokens: agent.spentTokensToday, adjustedOutputTokens: Math.round(agent.spentTokensToday / BACKFILL[backfillFamily(agent.model)].ratio), costUsd: agent.spentUsdTotal, turns: 12, reportId: null, error: null, startedAt: new Date(Date.now() - 15 * 60_000).toISOString(), endedAt: null } : null,
      latestReport: reports[0] ?? null,
      memoryTopics: memoryDocs.filter((d) => d.authorId === id && d.type === "wiki").map((d) => d.title),
      memory: { wiki: memoryDocs.filter((d) => d.authorId === id && d.type === "wiki"), log: memoryDocs.find((d) => d.authorId === id && d.type === "log") ?? null },
      assignments: [...this.sim.assignments.values()].filter((a) => a.agentId === id).sort((a, b) => {
        const rank = (x: Assignment) => (x.status === "active" ? 0 : x.status === "pending" ? 1 : 2);
        return rank(a) - rank(b) || (a.status === "pending" && b.status === "pending" ? a.position - b.position : b.updatedAt.localeCompare(a.updatedAt));
      }),
      ...(agent.forkOf ? { fork: this.sim.forkSummary(agent)! } : {}),
      ...(agent.kind === "visitor" ? { mailbox: {
        unread: this.unread.get(id) ?? 0, mentions: 0,
        offered: [...this.sim.assignments.values()].filter((a) => a.agentId === id && a.status === "pending" && a.offered).length,
      } } : {}),
    });
  }
  async forks(managerId: string) { await wait(); return clone(this.sim.forksOf(managerId)); }
  async session(id: string) {
    const d = await this.agent(id);
    const since = d.currentSession?.startedAt ?? new Date(Date.now() - 90 * 60_000).toISOString();
    return { session: d.currentSession, transcript: clone(this.sim.events.filter((e) => e.agentId === id && e.ts >= since)) };
  }
  async assignmentCard(id: string): Promise<AssignmentCard> {
    await wait(60);
    const a = this.need(this.sim.assignments.get(id), "assignment");
    const agent = this.sim.agents.get(a.agentId);
    const live = agent?.status === "working" && agent.currentAssignmentId === a.id;
    return {
      id: a.id, title: a.title, description: a.description, status: a.status, lane: a.lane, grantId: a.grantId, gap: a.gap, sourceId: a.sourceId,
      agentId: a.agentId, agentName: agent?.name ?? null, buildingId: a.buildingId, buildingName: this.sim.buildings.find((b) => b.id === a.buildingId)?.name ?? null,
      reportId: a.reportId, fromReportId: a.fromReportId, fromMeetingId: a.fromMeetingId, fromAssignmentId: a.fromAssignmentId, chainId: a.chainId,
      heldReason: a.heldReason, createdAt: a.createdAt, updatedAt: a.updatedAt,
      sessions: live ? [{ id: `se_${a.agentId}`, status: "running", startedAt: new Date(Date.now() - 15 * 60_000).toISOString(), endedAt: null, adjustedOutputTokens: 0, turns: 12, reportId: null }] : [],
    };
  }
  /** The toy grant's spend as three sessions (one errored with no tokens), so the grant page's Sessions section has rows that sum to spentTokens. */
  async grantSessions(grantId: string): Promise<GrantSessions> {
    await wait(60);
    const g = this.sim.grants.get(grantId);
    const spent = g?.spentTokens ?? 0;
    if (!g || !spent) return { grantId, sessions: [], tokens: 0, usd: 0 };
    const agentId = g.proposedBy;
    const parts = [Math.round(spent * 0.6), 0, spent - Math.round(spent * 0.6)];
    const sessions = parts.map((tokens, i): GrantSession => ({
      id: `se_${grantId}_${i}`, agentId, assignmentId: null, meetingId: null, purpose: "work", backend: "docker", status: i === 1 ? "error" : "done", model: "claude-opus-5-5", sdkSessionId: null,
      input: 0, output: tokens, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0, tokens, costUsd: 0, turns: 10, reportId: i === 1 ? null : `dc_${grantId}_${i}`,
      error: i === 1 ? "desk lost" : null, startedAt: new Date(Date.now() - (i + 1) * 3_600_000).toISOString(), endedAt: new Date(Date.now() - (i + 1) * 3_000_000).toISOString(),
      adjustedOutputTokens: tokens, usd: tokens * 20 / 1e6, agentName: this.sim.agents.get(agentId)?.name ?? agentId, assignmentTitle: `${g.objective}, step ${3 - i}`,
    } as GrantSession));
    return { grantId, sessions, tokens: spent, usd: spent * 20 / 1e6 };
  }
  async sessionById(id: string): Promise<SessionDetail> {
    const d = await this.agent(this.need(id.startsWith("se_") ? id.slice(3) : undefined, "session"));
    return { session: this.need(d.currentSession ?? undefined, "session"), transcript: null };
  }
  async work(id: string, i: In<typeof WorkInput>) { await wait(); return clone(this.sim.startWork(id, i.title, i.description)); }
  async interrupt(id: string, text: string, now = false) {
    await wait();
    const a = this.need(this.sim.agents.get(id), "agent");
    const working = a.status === "working";
    this.sim.event("system", id, `Interrupt for ${a.name}: ${text}`, { interrupt: true, text, now, sessionId: working ? `se_${id}` : null });
    if (!working) return;
    setTimeout(() => this.sim.event("agent.thought", id, `Noted, ${text.length > 40 ? "adjusting course" : `"${text}"`}. I'll fold that into this session.`), now ? 800 : 4000);
  }
  private tells: { id: string; fromId: string; toId: string; body: string; at: string }[] = [];
  async thread(id: string): Promise<ThreadMessage[]> {
    await wait(60);
    return this.tells.filter((m) => (m.fromId === "ag_me" && m.toId === id) || (m.fromId === id && m.toId === "ag_me"))
      .map((m) => ({ ...m, from: this.sim.agents.get(m.fromId)?.name ?? "Someone", mine: m.fromId === "ag_me" }));
  }
  async stop(id: string) { await wait(); this.sim.patchAgent(id, { status: "stopped", activity: "" }); this.sim.event("agent.status", id, "Stopped by Mitchell"); }
  async resume(id: string) {
    await wait();
    if (this.sim.agents.get(id)?.status !== "stopped") return;
    this.sim.patchAgent(id, { status: "idle" }); this.sim.event("agent.status", id, "Resumed by Mitchell");
    window.setTimeout(() => this.sim.runNext(id), 1200); // the scheduler takes the queue
  }
  private ownAsg(id: string) {
    const a = this.need(this.sim.assignments.get(id), "assignment");
    return { a, agent: this.need(this.sim.agents.get(a.agentId), "agent") };
  }
  async reorderQueue(id: string, order: string[]) {
    await wait();
    const agent = this.need(this.sim.agents.get(id), "agent");
    const q = this.sim.queue(id);
    const ids = new Set(q.map((a) => a.id));
    for (const x of order) if (!ids.has(x)) throw new ApiError(`${x} isn't one of ${agent.name}'s queued assignments.`, "bad_request", 400);
    const listed = new Set(order);
    const all = [...order.map((x) => q.find((a) => a.id === x)!), ...q.filter((a) => !listed.has(a.id))];
    const base = q.length ? q[0].position : 0;
    all.forEach((a, i) => { a.position = base + i; this.sim.putAssignment(a); });
    return clone({ assignments: all, agent });
  }
  async startNext(id: string) {
    await wait();
    const { a, agent } = this.ownAsg(id);
    if (a.status !== "pending") throw new ApiError(`Assignment "${a.title}" is ${a.status}, not queued.`, "conflict", 409);
    const q = this.sim.queue(agent.id);
    if (q[0]?.id !== a.id) { a.position = q[0].position - 1; this.sim.putAssignment(a); }
    if (agent.status === "stopped") { this.sim.patchAgent(agent.id, { status: "idle" }); this.sim.event("agent.status", agent.id, `Resumed by Mitchell to start "${a.title}"`); }
    const busy = agent.status === "working" || agent.status === "in-meeting";
    if (!busy) window.setTimeout(() => this.sim.runNext(agent.id), 1200);
    return clone({ assignment: a, agent, when: busy ? "after-current" as const : "now" as const });
  }
  async cancelAssignment(id: string) {
    await wait();
    const { a, agent } = this.ownAsg(id);
    if (a.status !== "pending") throw new ApiError(a.status === "active" ? `"${a.title}" is running: stop the agent to end it.` : `Assignment "${a.title}" is already ${a.status}.`, "conflict", 409);
    a.status = "cancelled"; this.sim.putAssignment(a);
    return clone({ assignment: a, agent });
  }
  async retryAssignment(id: string, front = true) {
    await wait();
    const { a, agent } = this.ownAsg(id);
    if (a.status !== "cancelled" && a.status !== "done") throw new ApiError(`Only cancelled or done assignments can be retried; "${a.title}" is ${a.status}.`, "conflict", 409);
    const n = this.sim.newAssignment(agent.id, { title: a.title, description: a.description, fromReportId: a.fromReportId, fromAssignmentId: a.id, front });
    window.setTimeout(() => this.sim.runNext(agent.id), 1200);
    return clone({ assignment: n, agent });
  }

  async setMapLayout(layout: MapLayout) {
    await wait();
    this.sim.town.mapLayout = layout;
    return clone({ mapLayout: layout });
  }

  async setOperatingReserve(tokens: number) {
    await wait();
    this.sim.town.operatingReserveTokens = tokens;
    return clone({ operatingReserveTokens: tokens, free: this.free("gl_town") });
  }

  async setTownDefaults(patch: Partial<BuildingDefaults>) {
    await wait();
    const defaults = BuildingDefaults.parse({ codeAccess: !!this.sim.town.workspace, ...this.sim.town.defaults, ...patch });
    this.sim.town.defaults = defaults;
    const buildings = this.sim.buildings.filter((b) => b.kind === "lab").map((b) => Object.assign(b, defaults));
    for (const b of buildings) this.sim.emit({ type: "building", building: b });
    return clone({ defaults, buildings });
  }

  async publishSettings(patch: { repoUrl: string; token?: string }) {
    await wait();
    const prev = this.sim.town.publish;
    const same = prev?.repoUrl === patch.repoUrl && !patch.token;
    const publish = { repoUrl: patch.repoUrl, tokenSet: !!patch.token || !!prev?.tokenSet, lastPushAt: same ? prev!.lastPushAt : null, lastPushCommit: same ? prev!.lastPushCommit : null, lastPushError: same ? prev!.lastPushError : null };
    const tokenSource = publish.tokenSet ? "own" as const : "collective" as const; // the mock collective has a GH_TOKEN
    this.sim.town.publish = { ...publish, tokenSource };
    return clone({ publish: this.sim.town.publish });
  }

  async clearPublish() {
    await wait();
    const cleared = !!this.sim.town.publish;
    delete this.sim.town.publish;
    return { cleared };
  }

  async setMaxRunning(maxRunning: number) {
    await wait();
    this.sim.maxRunning = maxRunning;
    const running = [...this.sim.agents.values()].filter((a) => a.status === "working").length;
    return { desks: { backend: "auto" as const, image: "muster-town-desk", ghToken: "gh-cli" as const, snapshot: "muster-town-desk", maxRunning, transcriptDays: 90, billCapUsd: 10 }, slots: { running, max: maxRunning } };
  }

  async docs(q: DocQuery) {
    await wait();
    const text = q.q?.toLowerCase().trim();
    return clone([...this.sim.docs.values()]
      .filter((d) => (!q.state || d.state === q.state) && (!q.type || d.type === q.type) && (!q.buildingId || d.buildingId === q.buildingId) && (!text || (d.title + " " + d.body).toLowerCase().includes(text)))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, q.limit ?? 100));
  }
  async doc(id: string) { await wait(60); return clone(this.need(this.sim.docs.get(id), "doc")); }
  async operatingManual() {
    await wait(60);
    const d = this.need([...this.sim.docs.values()].find((x) => x.state !== "draft" && x.tags.includes("operating-manual")), "operating manual");
    return { id: d.id, title: d.title };
  }
  async writeDoc(i: WriteDocInput) {
    await wait();
    return clone(this.sim.putDoc({ id: newId("dc"), type: i.type ?? "note", state: i.state ?? "draft", title: i.title, body: i.body, authorId: "us_mitchell", authorKind: "user", buildingId: i.buildingId ?? null, provenance: { sourceIds: [], urls: [] }, tags: i.tags ?? [], createdAt: now(), updatedAt: now() }));
  }
  async unpublish(docId: string) {
    await wait();
    const d = this.need(this.sim.docs.get(docId), "doc");
    const hall = this.sim.buildings.find((b) => b.kind === "town-hall");
    if (d.buildingId !== hall?.id || d.state !== "building" || !BOARD_TYPES.includes(d.type)) throw new ApiError("Only a town-wide FYI on the Town Hall board can be taken off it here.", "bad_request", 400);
    return clone(this.sim.putDoc({ ...d, state: "draft", updatedAt: now() }));
  }
  async bulletin(limit = 50) {
    await wait(60);
    return clone([...this.sim.docs.values()].filter((d) => d.type === "bulletin" && d.state === "building").sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, limit));
  }
  /** = core bulletinNotesFor: the mock is signed in as Mitchell (`?guest` never reaches the API's read state), so every note carries `unread`. */
  async bulletinBoard(limit = 50) {
    const docs = (await this.bulletin(limit)).map((d) => ({ ...d, unread: d.authorId !== "us_mitchell" && !this.bulletinRead.has(d.id) }));
    return { docs, unread: docs.filter((d) => d.unread).length };
  }
  async readBulletin(docId: string) {
    await wait();
    if (docId === "all") for (const d of this.sim.docs.values()) { if (d.type === "bulletin" && d.state === "building") this.bulletinRead.add(d.id); }
    else if (this.need(this.sim.docs.get(docId), "doc").type !== "bulletin") throw new ApiError("Only a bulletin board note is marked read here.", "bad_request", 400);
    else this.bulletinRead.add(docId);
    return (await this.bulletinBoard(200)).unread;
  }
  /** notes the mock's signed-in human (Mitchell) has opened */
  private readonly bulletinRead = new Set<string>();
  async postBulletin(i: { title: string; body: string }) {
    await wait();
    const title = i.title.trim(), body = i.body.trim();
    if (!title || !body) throw new ApiError("A note needs a title and a body.", "bad_request", 400);
    return clone(this.sim.putDoc({ id: newId("dc"), type: "bulletin", state: "building", title, body, authorId: "us_mitchell", authorKind: "user", buildingId: null, provenance: { sourceIds: [], urls: [] }, tags: [], createdAt: now(), updatedAt: now() }));
  }
  async takeDownBulletin(docId: string) {
    await wait();
    const d = this.need(this.sim.docs.get(docId), "doc");
    if (d.type !== "bulletin" || d.state !== "building") throw new ApiError("Only a note on the bulletin board can be taken down here.", "bad_request", 400);
    return clone(this.sim.putDoc({ ...d, state: "draft", updatedAt: now() }));
  }
  async editBoardNote(docId: string, i: { title: string; body: string }) {
    await wait();
    const d = this.need(this.sim.docs.get(docId), "doc");
    if (d.state !== "building" || !BOARD_TYPES.includes(d.type)) throw new ApiError("Only a note on a board (a published FYI) can be edited here.", "bad_request", 400);
    const title = i.title.trim(), body = i.body.trim();
    if (!title || !body) throw new ApiError("A board note needs a title and a body.", "bad_request", 400);
    return clone(this.sim.putDoc({ ...d, title, body, updatedAt: now() }));
  }
  async review(docId: string, i: In<typeof ReviewInput>) { await wait(); return clone(this.sim.review(docId, i.decision, i.note ?? "", i.assigneeId)); }
  /** The mock town's in-trays hold no entries without a report, so there is none to answer. */
  async reviewEntry(entryId: string) { await wait(); throw new ApiError(`No entry ${entryId} in the mock town.`, "not_found", 404); }
  async plantFlag(buildingId: string, text: string) { await wait(); this.need(this.sim.buildings.find((b) => b.id === buildingId), "building"); return clone(this.sim.plantFlag(buildingId, text)); }
  async archive(docId: string) { await wait(); this.need(this.sim.docs.get(docId), "doc"); return clone(this.sim.archive(docId)); }
  async uploadMedia(file: Blob, alt = "") {
    await wait(400);
    const id = newId("mf");
    const ext = ({ "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp", "video/webm": "webm", "video/mp4": "mp4" } as Record<string, string>)[file.type];
    if (!ext) throw new ApiError(`Unsupported media type ${file.type || "(none)"}`, "bad_request", 400);
    const url = `${URL.createObjectURL(file)}#${id}.${ext}`;
    return { media: { id, url, mime: file.type, bytes: file.size }, markdown: `![${alt || (ext === "webm" || ext === "mp4" ? "video" : "screenshot")}](${url})` };
  }
  async ask(docId: string, question: string) {
    await wait(700);
    const d = this.need(this.sim.docs.get(docId), "doc");
    const who = this.sim.agents.get(d.authorId)?.name ?? "The author";
    const need = /^##+\s*What I need from you[^\n]*\n+([^\n]+)/im.exec(d.body)?.[1]?.trim();
    const pr = /PR #(\d+)/.exec(d.body)?.[1];
    const q = question.toLowerCase();
    if (pr && /pr|pull|merge/.test(q)) return `${who} opened PR #${pr}. Talk to ${who} to have it merged.`;
    if (/need|want|ask/.test(q)) return need ? `${who} says: "${need}"` : `The report doesn't have a "What I need from you" section.`;
    const findings = /^##+\s*Findings[^\n]*\n+([^\n]+)/im.exec(d.body)?.[1]?.trim();
    return findings ? `The main finding: ${findings.replace(/^-\s*/, "")}` : `I can only see the report text, and it doesn't say. Talk to ${who}.`;
  }
  async promote(docId: string, state: DocState) {
    await wait();
    const d = this.need(this.sim.docs.get(docId), "doc");
    d.state = state;
    this.sim.event("doc.state", null, `"${d.title}" moved to the ${state}`, { docId });
    return clone(this.sim.putDoc(d));
  }
  private skillPins: PinView[] = [];
  private skillView(d: Doc): SkillView {
    const fm = /^---\n([\s\S]*?)\n---/.exec(d.body)?.[1] ?? "";
    const field = (k: string) => new RegExp(`^${k}:\\s*(.*)$`, "m").exec(fm)?.[1]?.trim() ?? "";
    return { id: d.id, name: field("name") || d.title, description: field("description"), state: d.state, buildingId: d.buildingId, authorId: d.authorId,
      author: this.sim.agents.get(d.authorId)?.name ?? "Mitchell", files: [], pins: this.skillPins.filter((p) => p.docId === d.id), uses7d: 0, uses30d: 0, updatedAt: d.updatedAt };
  }
  async skills() { await wait(); return clone([...this.sim.docs.values()].filter((d) => d.type === "skill" && d.state !== "draft").map((d) => this.skillView(d))); }
  async skill(id: string) { await wait(60); return clone(this.skillView(this.need(this.sim.docs.get(id), "skill"))); }
  async pinSkill(id: string, i: In<typeof PinInput>) {
    await wait();
    this.need(this.sim.docs.get(id), "skill");
    const scope = i.scope ?? "agent";
    const pin: PinView = { id: newId("sp"), docId: id, scope, targetId: scope === "town" ? null : i.targetId ?? null, mode: i.mode ?? "listed", pinnedBy: "us_mitchell", pinnedByKind: "user",
      byHuman: true, seeded: false, createdAt: now(), targetName: scope === "town" ? null : i.targetId ?? null, pinnedByName: "Mitchell", suspended: null };
    this.skillPins = [...this.skillPins.filter((p) => !(p.docId === id && p.scope === pin.scope && p.targetId === pin.targetId)), pin];
    return clone(pin);
  }
  private secretRows: SecretView[] = [];
  async secrets() { await wait(); return clone({ secrets: this.secretRows, keyConfigured: true }); }
  async putSecret(name: string, i: In<typeof PutSecretInput>) {
    await wait();
    const cur = this.secretRows.find((x) => x.name === name);
    const grants = { town: i.grants?.town ?? cur?.grants.town ?? false, buildings: i.grants?.buildings ?? cur?.grants.buildings ?? [], agents: i.grants?.agents ?? cur?.grants.agents ?? [], skills: i.grants?.skills ?? cur?.grants.skills ?? [] };
    const row: SecretView = { name, grants, set: !!i.value || !!cur?.set, updatedAt: now(), updatedBy: "us_mitchell" };
    this.secretRows = [...this.secretRows.filter((x) => x.name !== name), row].sort((a, b) => a.name.localeCompare(b.name));
    return clone(row);
  }
  async deleteSecret(name: string) { await wait(); const n = this.secretRows.length; this.secretRows = this.secretRows.filter((x) => x.name !== name); return { removed: this.secretRows.length < n }; }
  async unpinSkill(pinId: string) { await wait(); const n = this.skillPins.length; this.skillPins = this.skillPins.filter((p) => p.id !== pinId); return { removed: this.skillPins.length < n }; }
  async request(docId: string, action: RequestAction, body?: string) {
    await wait();
    const d = this.need(this.sim.docs.get(docId), "doc");
    if (action === "done" || action === "decline" || action === "delete") this.retireAsks(docId, `request ${action}`);
    if (action === "delete") { this.sim.docs.delete(docId); this.sim.emit({ type: "outbox", open: this.sim.outboxOpen() }); return null; }
    if (action === "withdraw" || action === "decline") {
      d.requestStatus = action === "withdraw" ? "withdrawn" : "declined"; d.requestNote = body || "(no note)"; d.requestDecidedById = "us_mitchell";
      this.sim.putDoc(d); this.sim.emit({ type: "outbox", open: this.sim.outboxOpen() }); return d;
    }
    d.requestStatus = "done";
    d.claimedByUserId = "us_mitchell";
    {
      const hr = this.sim.putDoc({ id: newId("dc"), type: "human-report", state: "library", title: `Re: ${d.title}`, body: body || "(no details)", authorId: "us_mitchell", authorKind: "user", buildingId: d.buildingId, provenance: { sourceIds: [], urls: [] }, tags: [], createdAt: now(), updatedAt: now() });
      this.sim.event("doc.created", null, `Mitchell answered a request: ${d.title}`, { docId: hr.id });
    }
    const out = clone(this.sim.putDoc(d));
    this.sim.emit({ type: "outbox", open: this.sim.outboxOpen() });
    return out;
  }

  async meetings(q: { buildingId?: string; phase?: string }) {
    await wait();
    return clone([...this.sim.meetings.values()].filter((m) => (!q.buildingId || m.buildingId === q.buildingId) && (!q.phase || m.phase === q.phase)));
  }
  async createMeeting(i: In<typeof CreateMeetingInput>) {
    await wait();
    const attendees = i.attendeeIds ?? [...this.sim.agents.values()].filter((a) => a.kind === "resident" && (i.buildingId ? a.homeBuildingId === i.buildingId : true)).map((a) => a.id);
    const m: Meeting = { id: newId("mt"), focus: null, kind: i.kind, buildingId: i.buildingId, title: i.title || `${i.kind[0].toUpperCase()}${i.kind.slice(1)}`, scheduledAt: i.scheduledAt ?? now(), phase: i.startNow ? "collecting" : "scheduled", facilitatorId: "ag_moss", attendeeIds: attendees, agenda: Array.isArray(i.agenda) ? i.agenda.filter((a) => a.trim()).map((a, n) => `${n + 1}. ${a.trim()}`).join("\n") : i.agenda ?? "",
      brings: { mode: i.brings?.mode ?? "status", text: i.brings?.text ?? "" }, askHumans: i.askHumans ?? i.kind === "town-hall", deck: i.deck ? { docId: i.deck.docId, slide: 1, presenterId: "us_mitchell" } : null, summaries: {}, transcript: [], decisions: [], notesDocId: null, withUserId: null, createdAt: now(), startedAt: null, endedAt: null };
    if (m.phase === "collecting" && m.brings.mode === "nothing") { m.phase = "discussing"; m.startedAt = now(); }
    this.sim.putMeeting(m);
    this.sim.event("meeting.created", null, `${m.title} ${m.phase === "collecting" ? "is collecting summaries" : "scheduled"}`, { meetingId: m.id }, i.buildingId);
    if (m.phase === "collecting") this.collectSummaries(m);
    return clone(m);
  }
  async openOneOnOne(buildingId: string, opts: { agentId?: string; docId?: string; grantId?: string; askId?: string } = {}) {
    await wait();
    const b = this.need(this.sim.buildings.find((x) => x.id === buildingId), "building");
    const mgr = opts.agentId ? this.sim.agents.get(opts.agentId) : b.managerAgentId ? this.sim.agents.get(b.managerAgentId) : undefined;
    if (!mgr) throw new ApiError(`${b.name} has no manager agent; send a message instead.`, "conflict", 409);
    const open = [...this.sim.meetings.values()].find((m) => m.kind === "one-on-one" && m.facilitatorId === mgr.id && m.phase === "discussing");
    // Steer from an ask card (core createOneOnOne askId): the human's first line presents the ask, the 1:1 follows it
    const ask = opts.askId ? this.askRows.find((a) => a.id === opts.askId) : undefined;
    const present = (m: Meeting) => {
      if (!ask || m.transcript.some((u) => u.text.includes(`(${ask.id})`))) return;
      m.focus = { kind: "ask", id: ask.id, at: now() };
      m.transcript.push({ speakerId: "us_mitchell", speakerKind: "user", text: `I'd like to talk about ${b.name}'s ask "${ask.title}" (${ask.id}) in my decision queue, on job jb_${ask.targetId ?? b.id} (its thread: GET /api/jobs/jb_${ask.targetId ?? b.id}).`, at: now() });
      this.sim.putMeeting(m);
      this.utter(m.id, mgr.id, `I have "${ask.title}" and its thread open. What would you like to change?`, 1200);
    };
    if (open) { present(open); return clone(open); }
    const m: Meeting = { id: newId("mt"), focus: null, kind: "one-on-one", buildingId, title: `1:1: Mitchell and ${mgr.name}`, scheduledAt: now(), phase: "discussing", facilitatorId: mgr.id, attendeeIds: [mgr.id], agenda: "", brings: { mode: "nothing", text: "" }, askHumans: false, deck: null, summaries: {}, transcript: [], decisions: [], notesDocId: null, withUserId: "us_mitchell", createdAt: now(), startedAt: now(), endedAt: null };
    this.sim.putMeeting(m);
    this.sim.event("meeting.created", mgr.id, `Mitchell opened a 1:1 with ${mgr.name}`, { meetingId: m.id }, buildingId);
    if (ask) present(m);
    else this.utter(m.id, mgr.id, "Hi Mitchell. What's on your mind?", 1200);
    return clone(m);
  }
  private collectSummaries(m: Meeting) {
    m.attendeeIds.forEach((id, i) => setTimeout(() => {
      const cur = this.sim.meetings.get(m.id);
      const a = this.sim.agents.get(id);
      if (!cur || cur.summaries[id] || !a || cur.phase !== "collecting") return;
      cur.summaries[id] = `Working on ${a.title.toLowerCase()}.\nNo blockers.\nNext: one concrete question from my last report.`;
      this.sim.putMeeting(cur);
    }, 2500 * (i + 1)));
  }
  async meeting(id: string) { await wait(60); return clone(this.need(this.sim.meetings.get(id), "meeting")); }
  /** the toy's directed rows by id; a finished toy 1:1 that no row names borrows the costliest toy request, so the panel's cost line shows in the mock */
  async meetingCost(id: string) {
    await wait(60);
    const m = this.need(this.sim.meetings.get(id), "meeting");
    const ids = m.notesDocId ? [m.id, m.notesDocId] : [m.id];
    const all = toyDirectedBySource().rows;
    let rows = all.filter((r) => ids.includes(r.id));
    if (!rows.length && m.kind === "one-on-one" && m.phase === "done") rows = [{ ...all[0]!, id: m.id, title: m.title }];
    const sum = (k: "tokens" | "usd" | "sessions" | "assignments") => rows.reduce((t, r) => t + r[k], 0);
    return { ids, rows, tokens: sum("tokens"), usd: Math.round(sum("usd") * 100) / 100, sessions: sum("sessions"), assignments: sum("assignments") };
  }
  async startMeeting(id: string) {
    await wait();
    const m = this.need(this.sim.meetings.get(id), "meeting");
    m.phase = "discussing"; m.startedAt = now();
    for (const a of m.attendeeIds) {
      const cur = this.sim.agents.get(a);
      if (cur && cur.status !== "in-meeting") this.prevStatus.set(a, cur.status);
      this.sim.patchAgent(a, { status: "in-meeting", activity: m.title, currentMeetingId: id });
    }
    this.sim.event("meeting.phase", m.facilitatorId, `${m.title} started`, { meetingId: id }, m.buildingId);
    this.utter(m.id, m.facilitatorId ?? "ag_moss", "Agenda: one line each on what you learned, then we pick next questions. Humans, jump in any time.", 800);
    this.utter(m.id, "ag_noor", "Airborne fraction is flat within error. I want to test for a trend with ENSO removed.", 3500);
    this.utter(m.id, "ag_tomas", "The land sink dipped in 2023. I'm checking whether that's El Niño or a trend.", 6500);
    return clone(m);
  }
  private utter(meetingId: string, speakerId: string, text: string, delay: number) {
    setTimeout(() => {
      const m = this.sim.meetings.get(meetingId);
      if (!m || m.phase !== "discussing") return;
      m.transcript.push({ speakerId, speakerKind: "agent", text, at: now() });
      this.sim.putMeeting(m);
      this.sim.event("meeting.utterance", speakerId, text, { meetingId }, m.buildingId);
    }, delay);
  }
  async sayMeeting(id: string, text: string) {
    await wait(80);
    const m = this.need(this.sim.meetings.get(id), "meeting");
    m.transcript.push({ speakerId: "us_mitchell", speakerKind: "user", text, at: now() });
    this.sim.putMeeting(m);
    if (m.phase === "discussing" && m.kind === "one-on-one" && m.facilitatorId) this.draftWithTools(m, m.facilitatorId, text);
    else if (m.phase === "discussing") this.utter(id, m.facilitatorId ?? "ag_moss", `Thanks Mitchell, noted: "${text.slice(0, 60)}". I'll fold that into the decisions.`, 1800);
    return clone(m);
  }
  /** A 1:1 reply the way the live town drafts one: five reads and a grep stream in as tool calls, then the line carries them. */
  private draftWithTools(m: Meeting, agentId: string, text: string) {
    const calls = [
      { what: "Reading \"Bank fees: what a donor pays\"", result: "# Bank fees: what a donor pays" },
      { what: "Reading MeetingPanel.tsx" }, { what: "Reading meetings.ts" }, { what: "Reading describe.ts" },
      { what: "Reading \"UI / UX goal and key results\"", result: "Goal: \"Make Muster Town beautiful and intuitive\"." },
      { what: "Searching code for \"agent.tool\"", result: "Command failed: grep exited 2", isError: true },
    ];
    this.drafting.set(m.id, agentId);
    calls.forEach((c, i) => setTimeout(() => this.sim.event("agent.tool", agentId, c.what, { tool: i === 0 || i === 4 ? "mcp__town__read" : i === 5 ? "Grep" : "Read" }, m.buildingId), 700 * (i + 1)));
    setTimeout(() => {
      this.drafting.delete(m.id);
      const cur = this.sim.meetings.get(m.id);
      if (!cur || cur.phase !== "discussing") return;
      cur.transcript.push({ speakerId: agentId, speakerKind: "agent", text: `I read the fee doc and the meeting panel. On "${text.slice(0, 60)}": yes, I'll queue it.`, at: now(), tools: calls });
      this.sim.putMeeting(cur);
      this.sim.event("meeting.utterance", agentId, cur.transcript.at(-1)!.text, { meetingId: m.id }, m.buildingId);
    }, 700 * (calls.length + 2));
  }
  private drafting = new Map<string, string>();
  async presentMeeting(id: string, docId: string | null, slide = 1) {
    await wait(40);
    const m = this.need(this.sim.meetings.get(id), "meeting");
    if (!docId) { m.deck = null; this.sim.putMeeting(m); return clone(m); }
    const slides = docId === REVIEW_DECK_ID ? (await this.reviewDeck()).slides : parseDeck(this.need(this.sim.docs.get(docId), "doc").body).slides;
    const n = Math.min(Math.max(1, slide), Math.max(1, slides.length));
    if (!m.deck || m.deck.docId !== docId || m.deck.slide !== n) m.transcript.push({ speakerId: "system", speakerKind: "system", text: slides[n - 1]?.title ? `— slide ${n}: ${slides[n - 1]!.title}` : `— slide ${n}`, at: now() });
    m.deck = { docId, slide: n, presenterId: "us_mitchell" };
    this.sim.putMeeting(m);
    return clone(m);
  }
  async typingMeeting(_id: string) { await wait(20); }
  async meetingFocus(id: string, focus: { kind: MeetingFocusKind; id: string } | null) {
    await wait(20);
    const m = this.need(this.sim.meetings.get(id), "meeting");
    if ((m.focus?.kind ?? null) === (focus?.kind ?? null) && (m.focus?.id ?? null) === (focus?.id ?? null)) return clone(m);
    m.focus = focus ? { ...focus, at: now() } : null;
    this.sim.putMeeting(m);
    return clone(m);
  }
  async meetingDrafting(id: string) {
    await wait(20);
    const a = this.drafting.get(id);
    return a ? [{ id: a, name: this.sim.agents.get(a)?.name ?? a }] : [];
  }
  async endMeeting(id: string) {
    await wait();
    const m = this.need(this.sim.meetings.get(id), "meeting");
    m.decisions = [
      { text: "Noor: test the airborne-fraction trend with ENSO and volcanic years removed.", assigneeId: "ag_noor", assignmentId: null },
      { text: "Tomas and Mei: compare 2023 land and ocean sink anomalies side by side.", assigneeId: "ag_tomas", assignmentId: null },
    ];
    m.phase = "done"; m.endedAt = now();
    const notes = this.sim.putDoc({ id: newId("dc"), type: "meeting-notes", state: "building", title: `${m.title} notes`, body: `# ${m.title}\n\n## Decisions\n${m.decisions.map((d) => `- ${d.text}`).join("\n")}\n\n## Transcript\n${m.transcript.map((u) => `- **${this.sim.agents.get(u.speakerId)?.name ?? "Mitchell"}:** ${u.text}`).join("\n")}`, authorId: m.facilitatorId ?? "ag_moss", authorKind: "agent", buildingId: m.buildingId, provenance: { sourceIds: [], urls: [] }, tags: [], createdAt: now(), updatedAt: now() });
    m.notesDocId = notes.id;
    for (const a of m.attendeeIds) {
      const cur = this.sim.agents.get(a);
      if (cur?.status === "in-meeting") this.sim.patchAgent(a, { status: this.prevStatus.get(a) ?? "idle", activity: "", currentMeetingId: null });
      this.prevStatus.delete(a);
    }
    this.sim.putMeeting(m);
    this.sim.event("meeting.decisions", m.facilitatorId, `${m.title} ended with ${m.decisions.length} decisions`, { meetingId: id }, m.buildingId);
    return clone(m);
  }

  async roles(buildingId?: string) {
    await wait();
    const roles = this.sim.roles.filter((r) => !buildingId || r.scope === "town" || r.buildingId === buildingId);
    const ids = new Set(roles.map((r) => r.id));
    return clone({ roles, memberships: this.sim.memberships.filter((m) => ids.has(m.roleId)) });
  }
  async assignRole(m: Membership) { await wait(); if (!this.sim.memberships.some((x) => x.roleId === m.roleId && x.holderId === m.holderId)) this.sim.memberships.push(m); }
  async unassignRole(m: Membership) { await wait(); this.sim.memberships = this.sim.memberships.filter((x) => !(x.roleId === m.roleId && x.holderId === m.holderId)); }
  async donate(i: In<typeof DonateInput>) {
    await wait();
    const auth = i.auth ?? (i.apiKey ? "donor-key" : "api-key");
    this.sim.allocations.push({ id: newId("al"), userId: "us_mitchell", buildingId: i.buildingId, tokens: i.tokens, ...spent(0), spentUsd: 0, createdAt: now(), auth, label: i.label?.trim() ?? "", retired: false });
    this.sim.users[0].donatedTokens += i.tokens;
    this.sim.event("allocation.created", null, `Mitchell donated ${(i.tokens / 1e6).toFixed(1)}M tokens${i.label ? ` (${i.label})` : ""}`, {}, i.buildingId);
    this.sim.emitBuilding(i.buildingId);
  }
  async allocations(buildingId: string): Promise<AllocationRow[]> {
    await wait();
    return clone(this.sim.allocations.filter((a) => a.buildingId === buildingId).sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map((a) => ({ ...a, remainingTokens: a.retired ? 0 : Math.max(0, a.tokens - a.spentTokens), userName: this.sim.users.find((u) => u.id === a.userId)?.name ?? a.userId })));
  }
  async retireAllocation(id: string) {
    await wait();
    const a = this.sim.allocations.find((x) => x.id === id);
    if (!a) throw new ApiError("No such allocation", "not_found", 404);
    a.retired = true;
    this.sim.event("system", null, `Mitchell retired ${a.label || a.id}`, { allocationId: id }, a.buildingId);
    this.sim.emitBuilding(a.buildingId);
    return clone(a);
  }
  async budget(): Promise<Budget> {
    await wait();
    const buildings = this.sim.buildings.filter((b) => b.kind !== "town-hall").map((b) => {
      const al = this.sim.allocations.filter((a) => a.buildingId === b.id && !a.retired);
      return { buildingId: b.id, allocated: al.reduce((s, a) => s + a.tokens, 0), spent: al.reduce((s, a) => s + a.spentTokens, 0), spentUsd: al.reduce((s, a) => s + a.spentUsd, 0), tokensToday: this.sim.budgetOf(b.id).tokensToday, tokensAllTime: this.sim.budgetOf(b.id).tokensAllTime };
    });
    return { buildings, users: this.sim.users.map((u) => ({ userId: u.id, name: u.name, donated: u.donatedTokens })) };
  }
  // a toy Bank: every input credits its tokens once, right away; subscriptions are the expiring part
  // the owner's daily subscription (the general balance free tokens come from), and one member input with balance: the
  // in-tray's Fund offers "Pay from" it (member funding)
  private bankInputs: BankInput[] = [{
    id: "bi_mitchell_max", userId: "us_mitchell", label: "Mitchell's Max plan", source: "subscription", model: "claude-opus-5-5", tokens: 20_000_000, recurrence: "daily",
    weeklyCapTokens: 120_000_000, nextCreditAt: null, creditedTokens: 20_000_000, hasApiKey: true, cancelledAt: null, createdAt: now(), goalId: null, idleNotifiedAt: null, creditsTotal: null, creditsLeft: null,
  }, {
    id: "bi_mitchell_key", userId: "us_mitchell", label: "Mitchell's API key", source: "api-key", model: "claude-sonnet-5-5", tokens: 3_000_000, recurrence: "once",
    weeklyCapTokens: null, nextCreditAt: null, creditedTokens: 3_000_000, hasApiKey: true, cancelledAt: null, createdAt: now(), goalId: null, idleNotifiedAt: null, creditsTotal: null, creditsLeft: null,
  }, {
    // a donor trying the town for three days first (1:1 mt_p3ge56kg03): credit 1 of 3 made, 2 still due
    id: "bi_ada_trial", userId: "us_mitchell", label: "Ada's trial key", source: "api-key", model: "claude-opus-5-5", tokens: 1_000_000, recurrence: "daily",
    weeklyCapTokens: null, nextCreditAt: new Date(Date.now() + 86_400_000).toISOString(), creditedTokens: 1_000_000, hasApiKey: true, cancelledAt: null, createdAt: now(), goalId: null, idleNotifiedAt: null, creditsTotal: 3, creditsLeft: 2,
  }];
  // a toy finance summary over the toy Bank: nothing expired or overdrawn, a flat burn
  async finance(): Promise<Finance> {
    const b = await this.bank();
    const credited = this.bankInputs.filter((i) => !i.cancelledAt).reduce((s, i) => s + i.creditedTokens, 0);
    const donated = this.sim.allocations.reduce((s, a) => s + a.tokens, 0);
    const leftBank = b.balanceTokens, leftDonations = b.heldTokens;
    const usedBank = Math.max(0, credited - leftBank), usedDonations = Math.max(0, donated - leftDonations);
    const used = usedBank + usedDonations, total = credited + donated, left = leftBank + leftDonations;
    const burn = Math.round(used / 7);
    const diff = used + left - total;
    return {
      total, credited, donated, used, usedBank, usedDonations, expired: 0, left, leftBank, leftDonations, overdrawn: 0,
      overdrawnBreakdown: { durableOvershoot: 0, subscriptionOverdrawn: 0, deletedCreditDebits: 0, allocationOverspent: 0 }, usageLedger: used,
      projection: (() => {
        const inflow = b.dailyInflowTokens, net = burn - inflow;
        const runway = burn === 0 ? "no-usage" as const : net <= 0 ? "covered" as const : "days" as const;
        return { days: 30, trailingDailyBurn: burn, burnDays: 7, projectedUse30d: burn * 30, dailyInflow: inflow, netDailyBurn: net, projectedInflow30d: inflow * 30, runwayDays: runway === "days" ? Math.floor(left / net) : null, runway };
      })(),
      sumCheck: { ok: diff === 0, diff, identity: "used + expired + left = total + overdrawn" },
      // a toy adjusted-token mix (core token-mix.ts): 1.15M raw tokens = 50k adj. tokens at Opus 5.5 weights
      mix: {
        unitModel: "claude-opus-5-5", weights: { input: 0.2, output: 1, cacheRead: 0.01, cacheWrite5m: 0.25, cacheWrite1h: 0.4 },
        formula: "adj. tokens = output + 0.2 × input + 0.01 × cache read + 0.25 × cache write (5 min) + 0.4 × cache write (1 h)",
        windowDays: 7, from: new Date(Date.now() - 7 * 86_400_000).toISOString().slice(0, 10) + "T00:00:00.000Z", to: now().slice(0, 10) + "T00:00:00.000Z", computedAt: now(), source: "usage", sessions: 42,
        counts: { input: 100_000, output: 10_000, cacheRead: 1_000_000, cacheWrite5m: 40_000, cacheWrite1h: 0 }, rawTokens: 1_150_000, adjustedTokens: 50_000, rawPerAdjusted: 23,
        rawShare: { input: 100 / 1150, output: 10 / 1150, cacheRead: 1000 / 1150, cacheWrite5m: 40 / 1150, cacheWrite1h: 0 },
        costShare: { input: 0.4, output: 0.2, cacheRead: 0.2, cacheWrite5m: 0.2, cacheWrite1h: 0 },
      },
      // the toy's sessions are all Opus-booked: every token at $20 per million
      usd: { used: toyUsd(used), left: toyUsd(left), burnPerDay: toyUsd(burn), inflowPerDay: toyUsd(b.dailyInflowTokens), pricedAt: "api-list" },
      ...this.toyCash(toyUsd(burn * 30)),
      // the toy Bank has drawn nothing yet: the chart gets a toy 120M over the window so its bars show
      ...this.toyDaily(usedBank || 120_000_000, b.dailyInflowTokens),
      ledgerCheck: toyLedgerCheck(used, credited, this.bankInputs.filter((i) => !i.cancelledAt).length),
      at: now(),
    };
  }
  // the Balance tab's "Day by day" chart (core finance-daily.ts): `usedBank` spread over 30 UTC days and the toy's
  // buildings (a weekday wave, so the bars move), one credit a day; the rows sum to usedBank exactly, so the check is ✓
  private toyDaily(usedBank: number, inflow: number): Pick<Finance, "daily" | "dailyCheck" | "split" | "utilization" | "limitsCheck" | "limitsNote"> {
    const DAY = 86_400_000, days = 30, today = Date.parse(now().slice(0, 10) + "T00:00:00.000Z");
    const bs = this.sim.buildings.filter((b) => b.kind !== "town-hall");
    const weights = Array.from({ length: days }, (_, i) => 1 + 0.6 * Math.sin(i / 2.3) + (i % 7 === 5 ? -0.5 : 0));
    const wsum = weights.reduce((a, w) => a + w, 0);
    let given = 0;
    const rows = weights.map((w, i) => {
      const used = i === days - 1 ? usedBank - given : Math.floor((usedBank * w) / wsum);
      given += used;
      const byBuilding: Record<string, number> = {};
      let left = used;
      bs.forEach((b, j) => {
        const t = j === bs.length - 1 ? left : Math.floor(left * (j === 0 ? 0.4 : 0.35 + 0.1 * Math.sin(i + j)));
        if (t > 0) byBuilding[b.id] = t;
        left -= t;
      });
      // the toy's session spend = its used, split by lane with coordination drifting between ~35% and ~55% (gr_3ougmyubdm)
      const shares: [SplitLane, number][] = [["manager", 0.45 + 0.1 * Math.sin(i / 3)], ["grant", 0.22], ["directed", 0.16], ["exploration", 0.05], ["other", 0.03]];
      const byLane: Record<SplitLane, number> = { grant: 0, exploration: 0, directed: 0, retainer: 0, manager: 0, other: 0 };
      let rest = used;
      for (const [l, f] of shares) { byLane[l] = Math.floor(used * f); rest -= byLane[l]; }
      byLane.retainer = rest;
      return { day: new Date(today - (days - 1 - i) * DAY).toISOString().slice(0, 10), used, credited: inflow || 1_000_000, byBuilding, byLane, sessionsTokens: used, expired: 0 };
    });
    // each toy day's credit lasts until the next day: what that day did not draw expires on the next row (gr_z13gmx54su)
    rows.forEach((r, i) => { r.expired = i === 0 ? 0 : Math.max(0, rows[i - 1]!.credited - rows[i - 1]!.used); });
    // what held spending back (gr_6c24p5uy01): today's desks, a few desk-hours busy a day, the exploration and grant
    // tokens taken from byLane (so the check closes), a toy cap reached on the days that explored the most, held today only
    const desks = bs.reduce((s, b) => s + b.headcount, 0);
    const explore = rows.map((r) => r.byLane.exploration).sort((a, z) => a - z);
    const cap = explore[Math.floor(explore.length * 0.6)]!;
    const limits: DayLimits[] = rows.map((r, i) => {
      const last = i === days - 1, hours = last ? Math.max(1, new Date(now()).getUTCHours()) : 24;
      const reached = r.byLane.exploration >= cap;
      return {
        deskHoursBusy: Math.round(desks * hours * (0.02 + 0.03 * Math.abs(Math.sin(i / 2))) * 100) / 100, deskHours: desks * hours, desks,
        exploration: { tokens: r.byLane.exploration, cap, capGoalId: "gl_town", reachedAt: reached ? `${r.day}T${String(9 + (i % 12)).padStart(2, "0")}:15:00.000Z` : null },
        grantTokens: r.byLane.grant, grantsQueued: r.byLane.grant > 0 ? 1 + (i % 3) : 0, held: last ? 2 : null,
      };
    });
    const withLimits = rows.map((r, i) => ({ ...r, limits: limits[i]! }));
    const windowLimits = (k: number): WindowLimits => {
      const tail = withLimits.slice(-k), busy = tail.reduce((s, r) => s + r.limits.deskHoursBusy, 0), avail = tail.reduce((s, r) => s + r.limits.deskHours, 0);
      return { days: k, from: tail[0]!.day, to: tail[k - 1]!.day, deskHoursBusy: Math.round(busy * 100) / 100, deskHours: Math.round(avail * 100) / 100, deskShare: avail ? Math.round((busy / avail) * 1e4) / 1e4 : 0, capDays: tail.filter((r) => r.limits.exploration.reachedAt).length, grantDays: tail.filter((r) => r.limits.grantTokens > 0).length };
    };
    const utilization = toyUtilization(rows);
    utilization.d7.limits = windowLimits(7); utilization.d30.limits = windowLimits(30);
    const totals = new Map<string, number>();
    for (const r of rows) for (const [id, t] of Object.entries(r.byBuilding)) totals.set(id, (totals.get(id) ?? 0) + t);
    const buildings = [...totals].map(([id, tokens]) => ({ id, name: bs.find((b) => b.id === id)?.name ?? id, tokens })).sort((a, z) => z.tokens - a.tokens);
    return {
      daily: { days, from: rows[0]!.day, to: rows[days - 1]!.day, rows: withLimits, buildings, usedBefore: 0, undatedUsed: 0, usageLedgerInWindow: usedBank },
      dailyCheck: { ok: true, diff: 0, rowsUsed: usedBank, usedSinceStart: usedBank, buildingDiff: 0, laneDiff: 0, identity: "Σ daily used = Bank used since the window start; each day's buildings sum to its used; each day's lanes sum to its session spend" },
      split: toySplit(rows),
      utilization,
      limitsCheck: { ok: true, diff: 0, overDays: 0, noEnd: 0, identity: "each day's limits exploration and grant tokens = its byLane; desk-hours busy ≤ available" },
      limitsNote: "Headcounts and the exploration cap are not versioned: every day uses today's desks and today's cap. Held work is today's only. Host sessions (managers, the Secretary) use no desk.",
    };
  }
  // Paid in cash, last 30 days (gr_qggxximtru step 2) as core finance-cash.ts counts it: the toy fees prorated over the
  // 30 days, no API-key sessions (the toy has no sessions table) and $0 hosting (financeFly: the toy runs on no Fly Machine)
  private toyCash(listUsd: number): Pick<Finance, "cash" | "cashCheck"> {
    const DAY = 86_400_000, to = Date.now(), from = to - 30 * DAY;
    const r2 = (x: number) => Math.round(x * 100) / 100;
    const planRows = this.bankFeeRows.flatMap((f) => {
      const start = Date.parse(`${f.fromDate}T00:00:00.000Z`), end = f.toDate ? Date.parse(`${f.toDate}T00:00:00.000Z`) + DAY : Infinity;
      const ms = Math.max(0, Math.min(end, to) - Math.max(start, from));
      return ms > 0 ? [{ id: f.id, label: f.label, usdPerMonth: f.usdPerMonth, activeDays: r2(ms / DAY), usd: r2((f.usdPerMonth * ms) / (30 * DAY)) }] : [];
    });
    const plans = r2(planRows.reduce((s2, r) => s2 + (r.usdPerMonth * r.activeDays) / 30, 0)), total = plans;
    return {
      cash: { windowDays: 30, from: new Date(from).toISOString(), to: new Date(to).toISOString(), plans, apiKeys: 0, hosting: 0, total, listUsd, perDollar: total > 0 ? r2(listUsd / total) : null, planRows, apiKeySessions: 0, pricedAt: "cash" },
      cashCheck: { ok: true, diff: 0, text: `plans + API keys + hosting = total: $${total.toFixed(2)}` },
    };
  }
  // the toy has no sessions table: all of `used` (and a toy unpaid part) is one building row
  // like the server (gr_8c049oph8k): the top level only, each row with its childCount; a building's tree on demand
  async financeSpend(window: "today" | "7d" = "today"): Promise<FinanceSpend> {
    const full = await this.spendTree(window);
    return { ...full, rows: full.rows.map(({ children, ...r }) => (children?.length ? { ...r, childCount: children.length } : r)) };
  }
  async financeSpendBuilding(buildingId: string): Promise<{ row: SpendNode }> {
    const row = (await this.spendTree()).rows.find((r) => r.kind === "building" && r.id === buildingId);
    if (!row) throw new Error("No building with that id has spent tokens.");
    return { row };
  }
  private async spendTree(window: "today" | "7d" = "today"): Promise<FinanceSpend> {
    const { used } = await this.finance();
    // sessions counted past what was paid: one building row and a toy not-funded row (so the Spending tab shows its note,
    // split two buildings and the unattributed part, summing to it exactly); with a not-funded row nothing is unattributed
    const notFunded = used ? 1_200 : 0;
    const notFundedSplit: FinanceSpend["notFundedSplit"] = notFunded ? [
      { buildingId: "workshop", buildingName: "Town Workshop", usageRows: 3, tokens: 800 },
      { buildingId: "bl_research", buildingName: "Research", usageRows: 2, tokens: 300 },
      { buildingId: null, buildingName: "unattributed", usageRows: 1, tokens: 100 },
    ] : [];
    const share = (t: number) => (used ? t / used : 0);
    // two toy grants splitting the building's spend: one done within its funding, one cut past it (gr_dt1l35tydx)
    const done = Math.round((used + notFunded) * 0.6), cut = used + notFunded - done;
    const toyGrants = [
      { kind: "grant" as const, id: "gr_toy_done", name: "The Bank shows its spending", objective: "The Bank shows its spending", tokens: done, sessions: 1, grantTokens: Math.round(done * 1.1), status: "closed", outcome: "done", outcomeGroup: "done" as const, krCounts: { met: 1, missed: 0, claimed: 0, open: 0 }, children: toySteps(done) },
      { kind: "grant" as const, id: "gr_toy_cut", name: "A tour of the Bank", objective: "A tour of the Bank", tokens: cut, sessions: 1, grantTokens: Math.round(cut * 0.6), status: "closed", outcome: "cut", outcomeGroup: "cut" as const, krCounts: { met: 0, missed: 0, claimed: 2, open: 0 } },
    ];
    const toyStepsCheck = { ok: true, diff: 0, grants: used ? 1 : 0, identity: "Σ step rows + off-step rows = Σ step-priced grant rows (every building)" };
    const grants: FinanceSpend["grants"] = used ? {
      count: 2, funded: toyGrants[0].grantTokens + toyGrants[1].grantTokens, spent: done + cut,
      byOutcome: { done: { count: 1, tokens: done }, cut: { count: 1, tokens: cut }, open: { count: 0, tokens: 0 } },
      overFunding: { count: 1, tokens: cut - toyGrants[1].grantTokens },
    } : undefined;
    const rows: FinanceSpend["rows"] = used ? [
      { kind: "building", id: "workshop", name: "Town Workshop", tokens: used + notFunded, share: share(used + notFunded), sessions: 2, usd: toyUsd(used + notFunded), children: toyGrants.map((g) => ({ ...g, share: share(g.tokens), usd: toyUsd(g.tokens) })) },
      { kind: "not-funded", id: null, name: "Not funded: work sessions the Bank never charged", tokens: -notFunded, share: share(-notFunded), sessions: 0, usd: toyUsd(-notFunded) },
    ] : [];
    const usd = { used: toyUsd(used), sessionsTotal: toyUsd(used + notFunded), unattributed: 0, weightMismatch: 0, notFunded: toyUsd(notFunded) };
    const usdDiff = Math.round((rows.reduce((s, r) => s + (r.usd ?? 0), 0) - usd.used) * 100) / 100;
    return { used, sessionsTotal: used + notFunded, unattributed: 0, weightMismatch: 0, weightMismatchNote: "The toy Bank was born adjusted: no pre-conversion sessions.", convertedAt: null, notFunded, notFundedSplit, notFundedLastAt: notFunded ? "2026-10-26T22:52:13.738Z" : null, notFundedAllocationPaid: notFunded ? 300 : 0, notFundedSplitCheck: { sum: notFunded, notFunded, ok: true }, rows, check: { ok: true, diff: 0, identity: "buildings + unattributed − weight mismatch − not funded = used" }, usd, usdSumCheck: { ok: Math.abs(usdDiff) < 0.01, diff: usdDiff, identity: "buildings + unattributed − weight mismatch − not funded = used, in dollars at API list price" }, ...(grants ? { grants, grantsCheck: { ok: true, diff: 0, identity: "done + cut + still open = Σ grant rows' tokens (every building)" } } : {}), noGrant: toyNoGrant(), noGrantCheck: { ok: true, diff: 0, identity: "Σ lane rows = Σ \"Not under a grant\" rows (every building)" }, steps: clone(stepCalibration), stepPrices: { ...TOY_STEP_PRICES }, stepsCheck: toyStepsCheck, at: now(), byLaneKind: toyLaneKind(window), managerWakes: toyManagerWakes(), directedBySource: toyDirectedBySource() };
  }
  // the toy's sources, counted like its finance(): each live input credited once at creation, each donation at its size
  async financeSources(): Promise<FinanceSources> {
    const { total } = await this.finance();
    const name = (id: string) => this.sim.users.find((u) => u.id === id)?.name ?? "";
    const inputs: FinanceSources["inputs"] = this.bankInputs.filter((i) => !i.cancelledAt).map((i) => ({
      id: i.id, label: i.label, source: i.source, recurrence: i.recurrence, who: name(i.userId), createdAt: i.createdAt, cancelledAt: i.cancelledAt,
      creditsTotal: i.creditsTotal, creditsLeft: i.creditsLeft, nextCreditAt: i.nextCreditAt, tokens: i.creditedTokens, firstAt: i.createdAt, lastAt: i.createdAt, expiredTokens: 0,
      credits: [{ id: `${i.id}_c1`, createdAt: i.createdAt, expiresAt: null, tokens: i.creditedTokens, expiredTokens: 0 }],
    }));
    const donations: FinanceSources["donations"] = this.sim.allocations.map((a) => ({
      id: a.id, label: a.label, who: name(a.userId), buildingId: a.buildingId, buildingName: this.sim.buildings.find((b) => b.id === a.buildingId)?.name ?? a.buildingId,
      createdAt: a.createdAt, auth: a.auth, retired: a.retired, sizeTokens: a.tokens, spentTokens: a.spentTokens, tokens: a.tokens,
    }));
    const creditedTokens = inputs.reduce((s, r) => s + r.tokens, 0), donatedTokens = donations.reduce((s, d) => s + d.tokens, 0);
    const totalReceived = creditedTokens + donatedTokens;
    return {
      inputs, donations, creditedTokens, donatedTokens, totalReceived, expiredTokens: 0,
      sumCheck: { ok: true, diff: 0, identity: "credits + donations = total received" }, financeTotal: total, matchesFinance: totalReceived === total, at: now(),
    };
  }
  async bankStreams(): Promise<BankStreams> {
    await wait();
    return {
      expectedSessionTokens: 120_000, sampleSessions: 0, idleDays: 7,
      streams: this.bankInputs.filter((i) => !i.cancelledAt || i.goalId).map((i) => ({
        inputId: i.id, label: i.label, userId: i.userId, userName: "Mitchell", source: i.source, recurrence: i.recurrence, tokens: i.tokens,
        goalId: i.goalId ?? null, goalPath: i.goalId, balance: i.creditedTokens, coversSession: i.creditedTokens >= 120_000,
        daysToCover: null, lastDrawAt: null, idle: null, cancelledAt: i.cancelledAt, createdAt: i.createdAt,
      })),
    };
  }
  // what the tokens bought (gr_9rd03fus6j): the toy spend tree's two closed grants, one with shipped titles, one cut with none
  async financeBought(): Promise<FinanceBought> {
    const sp = await this.spendTree();
    const grantRows = sp.rows.flatMap((r) => r.children ?? []).filter((r) => r.kind === "grant" && r.id);
    const at = now(), DAY = 86_400_000;
    const rows: BoughtRow[] = grantRows.map((g, i) => {
      const done = g.outcomeGroup === "done";
      const shipped = done ? [{ title: "The Spending tab lists every building's grants", at }, { title: "Each grant row opens its sessions", at }] : [];
      return {
        id: g.id!, title: g.name, buildingId: "workshop", building: "Town Workshop", outcome: g.outcome ?? null, outcomeGroup: done ? "done" : "cut",
        closedAt: new Date(Date.now() - (i + 1) * DAY).toISOString(), tokens: g.tokens, grantTokens: g.grantTokens ?? null,
        shipped, keyResultsMet: [], boughtBy: shipped.length ? "shipped" : "nothing", krCounts: g.krCounts ?? { met: 0, missed: 0, claimed: 0, open: 0 },
      };
    });
    const sum = (xs: BoughtRow[]) => ({ count: xs.length, tokens: xs.reduce((s2, r) => s2 + r.tokens, 0) });
    const tokens = sum(rows).tokens;
    return {
      days: 30, from: new Date(Date.now() - 30 * DAY).toISOString(), to: at, rows,
      totals: {
        grants: rows.length, tokens, done: sum(rows.filter((r) => r.outcomeGroup === "done")), cut: sum(rows.filter((r) => r.outcomeGroup === "cut")),
        shippedItems: rows.reduce((s2, r) => s2 + r.shipped.length, 0),
        byBoughtBy: { shipped: sum(rows.filter((r) => r.boughtBy === "shipped")), "key-results": sum(rows.filter((r) => r.boughtBy === "key-results")), nothing: sum(rows.filter((r) => r.boughtBy === "nothing")) },
      },
      requests: { done: 1 },
      boughtCheck: { ok: true, diff: 0, rowsSum: tokens, spendSum: tokens, outcomeDiff: 0, identity: "Σ bought rows = Σ /api/finance/spend grant rows of the grants closed in the window; done + cut = Σ bought rows" },
      at,
    };
  }
  // what is spoken for (gr_m0gfmbtvte): the toy's funded and checkpoint grants, open asks and funded retainers, summing to its free("gl_town") terms
  async financeClaims(): Promise<FinanceClaims> {
    await wait();
    const free = this.free("gl_town"), at = now(), DAY = 86_400_000;
    const bname = (id: string | null) => (id ? this.sim.buildings.find((b) => b.id === id)?.name ?? id : null);
    const age = (iso: string) => Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / DAY));
    const grants = [...this.sim.grants.values()];
    const grantRow = (g: GrantView, kind: "funded" | "ask"): ClaimRow => {
      const since = (kind === "funded" ? g.fundedAt : null) ?? g.createdAt;
      const ceiling = kind === "funded" ? g.grantTokens ?? null : g.askTokens;
      return {
        kind, id: g.id, title: grantName(g), buildingId: g.buildingId, building: bname(g.buildingId), goalId: g.goalId ?? "gl_town", goal: null,
        status: g.status, at: since, ageDays: age(since), ceiling, spent: kind === "funded" ? g.spentTokens : null,
        left: kind === "funded" ? Math.max(0, (g.grantTokens ?? 0) - g.spentTokens) : g.askTokens,
        stepsDone: g.steps.length ? g.checkpointsDone.length : null, stepsPlanned: g.steps.length || null,
        pastCeiling: kind === "funded" && ceiling != null && g.spentTokens > ceiling, shortTokens: 0,
      };
    };
    const rows: ClaimRow[] = [
      ...[...this.schedules.values()].filter((x) => x.status === "active" && x.retainer === "funded").map((x): ClaimRow => ({
        kind: "retainer", id: x.id, title: x.title, buildingId: x.buildingId, building: bname(x.buildingId), goalId: "gl_town", goal: null, status: "funded",
        at: x.retainerDecidedAt ?? x.createdAt, ageDays: age(x.retainerDecidedAt ?? x.createdAt), ceiling: x.retainerTokens, spent: null, left: x.claimTokens,
        stepsDone: null, stepsPlanned: null, pastCeiling: false, shortTokens: 0,
      })),
      ...grants.filter((g) => g.status === "funded" || g.status === "checkpoint").map((g) => grantRow(g, "funded")),
      ...grants.filter((g) => g.status === "proposed" || g.status === "countered").map((g) => grantRow(g, "ask")),
    ];
    const kinds = ["funded", "retainer", "reserved", "ask"] as const;
    const term = { funded: free.fundedRemainingTokens, retainer: free.retainerTokens ?? 0, reserved: free.reservedTokens, ask: free.openAsksTokens };
    const tot = (xs: ClaimRow[]) => ({ count: xs.length, tokens: xs.reduce((t, r) => t + r.left, 0) });
    const totals = { funded: tot(rows.filter((r) => r.kind === "funded")), retainer: tot(rows.filter((r) => r.kind === "retainer")), reserved: tot([]), ask: tot(rows.filter((r) => r.kind === "ask")), all: tot(rows) };
    const ck = Object.fromEntries(kinds.map((k) => [k, { rowsSum: totals[k].tokens, free: term[k], diff: totals[k].tokens - term[k] }])) as FinanceClaims["claimsCheck"]["kinds"];
    const retainerJobs = { rows: totals.retainer.count, free: free.retainerJobs ?? 0 };
    const ok = kinds.every((k) => ck[k].diff === 0) && retainerJobs.rows === retainerJobs.free;
    return { rows, totals, free, claimsCheck: { ok, kinds: ck, retainerJobs, identity: "for each kind, Σ rows' left = its /api/finance free term" }, at };
  }
  // the toy runs on no Fly Machine: desks and the town are unpriced, so every Fly line is $0 over an empty 7-day window
  async financeFly(): Promise<FinanceFly> {
    const today = now().slice(0, 10);
    const days: FinanceFly["days"] = Array.from({ length: 7 }, (_, i) => ({ day: new Date(Date.now() - i * 86_400_000).toISOString().slice(0, 10), deskMs: 0, deskUsd: 0, townUsd: 0, totalUsd: 0, sessions: 0, buildings: [] }));
    return {
      windowDays: 7, from: days[6]!.day, to: today,
      rates: { desk: null, town: null, extraRamUsdPerGbMonth: 6, region: "iad", source: "https://docs.fly.io/about/pricing", pricedAt: "2026-10-29" },
      desksBackend: "host", townOnFly: false, townPaidBy: "self", createdAt: null, capUsdPerDay: null,
      today: { day: today, deskUsd: 0, townUsd: 0, totalUsd: 0, capUsdPerDay: null, underCap: null },
      days, buildings: [], totals: { deskMs: 0, deskHours: 0, deskUsd: 0, townUsd: 0, totalUsd: 0, sessions: 0, unmeasuredSessions: 0 },
      notCounted: ["Volume storage, stopped Machines' root file systems and bandwidth"],
      assumptions: ["The toy town runs on no Fly Machine: nothing is priced"],
      sumCheck: { ok: true, diff: 0, identity: "per day desk + town = total; Σ days desk time = Σ buildings desk time", daysOk: true, buildingsOk: true },
      at: now(),
    };
  }
  async bank(): Promise<Bank> {
    await wait();
    const live = this.bankInputs.filter((i) => !i.cancelledAt);
    const expiringTokens = live.filter((i) => i.source === "subscription").reduce((s, i) => s + i.creditedTokens, 0);
    const durableTokens = this.bankInputs.filter((i) => i.source === "api-key").reduce((s, i) => s + i.creditedTokens, 0);
    const key = { subscription: "subscription", "api-key": "apiKey", "donor-key": "donorKey" } as const;
    const heldOf = (bid?: string) => {
      const h = { subscription: 0, apiKey: 0, donorKey: 0 };
      for (const a of this.sim.allocations) if (!a.retired && (!bid || a.buildingId === bid)) h[key[a.auth]] += Math.max(0, a.tokens - a.spentTokens);
      return h;
    };
    const sum = (h: { subscription: number; apiKey: number; donorKey: number }) => h.subscription + h.apiKey + h.donorKey;
    const heldByAuth = heldOf();
    const heldTokens = sum(heldByAuth);
    // one balance: every building sees all of it
    const buildings = this.sim.buildings.map((b) => ({ buildingId: b.id, name: b.name, expiringTokens, durableTokens, heldTokens: sum(heldOf(b.id)), heldByAuth: heldOf(b.id) }));
    const contributors = this.sim.users.map((u) => {
      const bankTokens = this.bankInputs.filter((i) => i.userId === u.id).reduce((s, i) => s + i.creditedTokens, 0);
      return { userId: u.id, name: u.name, tokens: bankTokens + u.donatedTokens, bankTokens, donatedTokens: u.donatedTokens };
    }).filter((c) => c.tokens > 0).sort((a, b) => b.tokens - a.tokens);
    // the back-fill split prices at exactly raw / ratio (docs/bank.md), so the mock's adjusted figure is that ratio
    const inputs = this.bankInputs.map((i) => ({ ...i, userName: this.sim.users.find((u) => u.id === i.userId)?.name ?? i.userId, creditedCounts: splitRaw(i.creditedTokens, i.model), adjustedCreditedTokens: Math.round(i.creditedTokens / BACKFILL[backfillFamily(i.model)].ratio), debitedTokens: 0, balanceTokens: i.cancelledAt ? 0 : i.creditedTokens }));
    // core dailyInflowOf's rule: an input limited to N credits counts only those still due in the next 30 days
    const perDay = (i: BankInput) => (i.recurrence === "daily" ? i.tokens : i.recurrence === "weekly" ? i.tokens / 7 : i.recurrence === "monthly" ? i.tokens / 30 : 0);
    const dailyInflowTokens = Math.round(live.reduce((s, i) => s + (i.creditsLeft != null && i.recurrence !== "once" ? Math.min(i.creditsLeft * i.tokens / 30, perDay(i)) : perDay(i)), 0));
    return clone({
      balanceTokens: expiringTokens + durableTokens, expiringTokens, durableTokens, heldTokens, heldByAuth, townTokens: expiringTokens + durableTokens + heldTokens, dailyInflowTokens: Math.round(dailyInflowTokens),
      creditedTokens: this.bankInputs.reduce((s, i) => s + i.creditedTokens, 0),
      creditedCounts: inputs.reduce((s, i) => addTokens(s, i.creditedCounts), { ...ZERO_TOKENS }),
      adjustedCreditedTokens: inputs.reduce((s, i) => s + i.adjustedCreditedTokens, 0),
      inputs,
      buildings, contributors, free: this.free("gl_town"), reserveTokens: this.sim.town.operatingReserveTokens, freeTokens: this.free("gl_town").freeTokens,
    });
  }
  async addBankInput(i: In<typeof AddBankInput>) {
    await wait();
    const input: BankInput = {
      id: newId("bi"), userId: "us_mitchell", label: i.label, source: i.source, model: i.model, tokens: i.tokens, recurrence: i.recurrence ?? "once",
      weeklyCapTokens: i.weeklyCapTokens ?? null, creditedTokens: i.tokens, hasApiKey: !!(i.apiKey || i.token), cancelledAt: null, createdAt: now(), goalId: i.goalId ?? null, idleNotifiedAt: null,
      creditsTotal: i.times ?? null, creditsLeft: i.times != null ? i.times - 1 : null,
      nextCreditAt: i.recurrence && i.recurrence !== "once" && i.times !== 1 ? new Date(Date.now() + 86_400_000 * ({ daily: 1, weekly: 7, monthly: 30 } as const)[i.recurrence]).toISOString() : null,
    };
    this.bankInputs.push(input);
    this.sim.event("bank.input", null, `Mitchell added ${i.label} to the Bank`, {}, null);
    return clone(input);
  }
  async cancelBankInput(id: string) {
    await wait();
    const i = this.bankInputs.find((x) => x.id === id);
    if (!i) throw new ApiError("No such input", "not_found", 404);
    Object.assign(i, { cancelledAt: now(), hasApiKey: false });
    return clone(i);
  }
  async clearBankLimit(_id: string) { await wait(); }
  // Plans paid for (gr_qggxximtru step 1): two toy fees so the mock Bank's Inputs tab shows the section
  private bankFeeRows: BankFee[] = [
    { id: "bf_max20", label: "Max 20x", paidBy: "us_mitchell", usdPerMonth: 200, fromDate: "2026-10-20", toDate: null, createdAt: "2026-10-20T00:00:00.000Z" },
    { id: "bf_max5", label: "Max 5x", paidBy: "us_mitchell", usdPerMonth: 100, fromDate: "2026-09-01", toDate: "2026-10-19", createdAt: "2026-09-01T00:00:00.000Z" },
  ];
  async bankFees() { await wait(); return clone({ fees: this.bankFeeRows }); }
  async addBankFee(f: In<typeof AddBankFee>) {
    await wait();
    const fee: BankFee = { id: `bf_${Date.now().toString(36)}`, label: f.label, paidBy: "us_mitchell", usdPerMonth: f.usdPerMonth, fromDate: f.from, toDate: f.to ?? null, createdAt: now() };
    this.bankFeeRows = [fee, ...this.bankFeeRows].sort((a, b) => b.fromDate.localeCompare(a.fromDate));
    return clone(fee);
  }
  async endBankFee(id: string, to: string) {
    await wait();
    const f = this.bankFeeRows.find((x) => x.id === id);
    if (!f) throw new ApiError("No such plan fee", "not_found", 404);
    f.toDate = to;
    return clone(f);
  }
  async exportNow() { await wait(400); this.sim.event("export.done", null, "Exported town to git", {}, null); return "a1b2c3d"; }
  /** the mock runtime's live redeploy view (GET /api/admin/redeploy) */
  private live: RedeployLive = { running: false, phase: "idle", waitingFor: [], since: null };
  async redeployLive() { await wait(60); return { ...this.live }; }
  async health() { return { ok: true, commit: "mock", stepCalibration: clone(stepCalibration), legible: clone(legible) }; }
  async plugin(): Promise<PluginWithPage> { throw new Error("Plugins need a live town; the mock has none."); }
  async pluginDocs(): Promise<Doc[]> { throw new Error("Plugins need a live town; the mock has none."); }
  async pluginDoc(): Promise<Doc> { throw new Error("Plugins need a live town; the mock has none."); }
  async writePluginDoc(): Promise<Doc> { throw new Error("Plugins need a live town; the mock has none."); }
  async retireCollective(): Promise<{ retired: boolean; url: string }> { throw new Error("The mock server hosts no collectives."); }
  async renameCollective(_name: string): Promise<{ collective: { name: string; slug: string; url: string } }> { throw new Error("The mock server hosts no collectives."); }
  async collectives() { return []; }
  async retireHostedCollective(): Promise<{ collective: { slug: string; state: "active" | "retired" } }> { throw new Error("The mock server hosts no collectives."); }
  async manual() {
    await wait(60);
    const body = manualMd.replace(/^# .*\n+/, "");
    return clone({ doc: { ...this.sim.docs.values().next().value!, id: "dc_manual", type: "article" as const, state: "library" as const, title: "Operating manual", body, tags: ["manual"], authorId: "us_mitchell" }, author: "Mitchell" });
  }
  /** like core's townBlocked, for the waits the mock has: a colleague's assignment, a decision, a deploy, a time */
  async blocked() {
    await wait(40);
    const out: Record<string, BlockedAssignment[]> = {};
    for (const a of this.sim.assignments.values()) {
      const w = a.status === "pending" ? a.waitFor : null;
      if (!w) continue;
      let b: BlockedBy;
      if ("assignment" in w) {
        const t = this.sim.assignments.get(w.assignment);
        if (!t || t.status === "done" || t.status === "cancelled") continue;
        b = { kind: "assignment", targetId: t.id, agentId: t.agentId, text: `waits on assignment "${t.title}" (${this.sim.agents.get(t.agentId)?.name ?? t.agentId})` };
      } else if ("decision" in w) {
        const d = this.sim.docs.get(w.decision);
        b = { kind: "decision", targetId: w.decision, placeId: `intray:${d?.buildingId ?? a.buildingId}`, text: `waits for a decision on "${d?.title ?? w.decision}"` };
      } else if ("deploy" in w) {
        b = { kind: "deploy", targetId: w.deploy, placeId: `door:${a.buildingId}`, text: w.deploy === "next" ? "waits for the next redeploy" : `waits for deploy ${w.deploy.slice(0, 7)} (live is mock)` };
      } else if ("pr" in w) {
        b = { kind: "pr", targetId: String(w.pr), placeId: `door:${a.buildingId}`, text: `waiting on PR #${w.pr} checks: ${Math.round((Date.now() - Date.parse(a.createdAt)) / 60_000)} min so far (mock)` };
      } else continue; // a time: parked work resumes by itself, not blocked
      (out[a.agentId] ??= []).push({ assignmentId: a.id, title: a.title, blockedBy: b });
    }
    return clone(out);
  }
  /** like core's townSchedules: every building's active schedules, soonest first */
  async scheduled() {
    await wait(40);
    return clone([...this.schedules.values()].filter((x) => x.status === "active").sort((x, y) => (x.nextRunAt ?? "").localeCompare(y.nextRunAt ?? "")));
  }
  async buildingSchedules(buildingId: string) {
    await wait(40);
    return clone([...this.schedules.values()].filter((x) => x.buildingId === buildingId));
  }
  async cancelSchedule(id: string) {
    await wait(40);
    const x = this.schedules.get(id);
    if (!x) throw new Error("not found");
    const e: ScheduleView = { ...x, status: "ended", endedReason: "cancelled", nextRunAt: null, retainer: x.retainer === "none" ? "none" : "ended", runsLeft: 0, claimTokens: 0 };
    this.schedules.set(id, e);
    return clone(e);
  }
  /** like core's editSchedule, the pause / resume part */
  async editSchedule(id: string, patch: { paused?: boolean }) {
    await wait(40);
    const x = this.schedules.get(id);
    if (!x) throw new Error("not found");
    const e: ScheduleView = { ...x, ...patch, updatedAt: now() };
    this.schedules.set(id, e);
    return clone(e);
  }
  /** like core's decideRetainer: approve claims tokensPerRun × runs left, counter waits on the manager, reject holds the runs */
  async decideRetainer(id: string, input: { action: "approve" | "counter" | "reject"; note?: string }) {
    await wait(40);
    const x = this.need(this.schedules.get(id), "schedule");
    if (x.retainer !== "asked") throw new ApiError(`This retainer is ${x.retainer}, not asked.`, "conflict", 409);
    const approve = input.action === "approve";
    const e: ScheduleView = { ...x, retainer: approve ? "funded" : input.action === "counter" ? "countered" : "rejected", retainerTokens: approve ? x.askTokens : null, claimTokens: approve ? x.askTokens : 0, retainerNote: input.note || null, retainerDecidedBy: "us_mitchell", retainerDecidedAt: now(), updatedAt: now() };
    this.schedules.set(id, e);
    this.retireAsks(id, `retainer ${input.action}`);
    return clone(e);
  }
  /** like core's pressRank: the mock has no Secretary runs, so nothing to rank */
  async runRank(): Promise<{ id: string }> {
    await wait(40);
    throw new ApiError("Nothing to rank: no ask arrived or changed since the last ranking.", "conflict", 409);
  }
  /** like core's buildingStats (the side bar of town planning): its assignments and agents; blocked ones aren't told apart here */
  async buildingStats(buildingId: string) {
    await wait(40);
    const assignments = { running: 0, queued: 0, blocked: 0, scheduled: 0 };
    for (const a of this.sim.assignments.values()) {
      if (a.buildingId !== buildingId) continue;
      if (a.status === "active") assignments.running++;
      else if (a.status === "pending") assignments.queued++;
    }
    assignments.scheduled = [...this.schedules.values()].filter((x) => x.buildingId === buildingId && x.status === "active").length;
    const mine = [...this.sim.agents.values()].filter((g) => g.homeBuildingId === buildingId && g.kind === "resident" && g.status !== "retired");
    const stats: BuildingStats = { assignments, agents: mine.filter((g) => !g.forkOf).length, forks: mine.filter((g) => g.forkOf).length,
      working: mine.filter((g) => g.status === "working").length, host: { commit: "mock", startedAt: null } };
    return clone(stats);
  }
  /**
   * At boot, like a server restarted mid-drain: a stale "waiting for Moss" drain (the live view already says nothing runs),
   * then the startup's terminal event; and docker is down (a red notice until the "docker-up" event).
   */
  private bootNotices() {
    const run = { state: "scheduled", requestedBy: "Mitchell", commits: 2, working: ["ag_moss"], blocked: [] };
    this.sim.event("system", null, "Redeploy: draining, waiting for 1 session(s) to end: Moss (up to 30 min)", { redeploy: true, run, step: "drain", phase: "start", working: ["ag_moss"] }, null);
    this.sim.event("system", null, "Docker is not running: code desks can't start; workshop sessions are paused", { alert: "docker-down" }, null);
    setTimeout(() => this.sim.event("system", null, "Redeploy: ended by a server restart (the run was interrupted)",
      { redeploy: true, run: { ...run, state: "aborted", working: [] }, phase: "end", terminal: true, ok: false, aborted: true }, null), 4000);
    setTimeout(() => { this.sim.dockerUp = true; this.sim.event("system", null, "Docker is back: code desks resume", { alert: "docker-up" }, null); }, 45_000);
  }
  async redeploy(image: boolean) {
    // like runtime/redeploy.ts: each event carries the run; the drain holds one idle resident and waits on a working one
    const residents = [...this.sim.agents.values()].filter((a) => a.kind === "resident");
    const working = residents.filter((a) => a.status === "working").slice(0, 1).map((a) => a.id);
    const blocked = residents.filter((a) => a.status === "idle").slice(0, 1).map((a) => a.id);
    const run = (state: string, commits: number | null, w: string[] = [], b: string[] = []) => ({ state, requestedBy: "You", commits, working: w, blocked: b });
    const steps: [string, ReturnType<typeof run>, number][] = [
      ["Redeploy requested by You", run("running", null), 0],
      ["Redeploy: git pull --rebase origin main … ok (3 commits)", run("running", 3), 400],
      ["Redeploy: npm install … skipped (package-lock.json unchanged)", run("running", 3), 800],
      ["Redeploy: build web … ok", run("running", 3), 1200],
      ...(image ? [["Redeploy: docker build desk image … ok", run("running", 3), 1600] as [string, ReturnType<typeof run>, number]] : []),
      ...(working.length ? [["Redeploy: draining, waiting for 1 session(s) to end", run("scheduled", 3, working, blocked), 2000] as [string, ReturnType<typeof run>, number]] : []),
      ["Redeploy: restarting server", run("restarting", 3), 9000],
      ["Redeploy finished: the server is back up with 3 new changes", run("done", 3), 11000],
    ];
    for (const [text, r, at] of steps) {
      setTimeout(() => {
        const last = at === steps[steps.length - 1][2];
        const state = r.state;
        this.live = state === "done" ? { running: false, phase: "idle", waitingFor: [], since: null }
          : { running: true, phase: state === "scheduled" ? "drain" : state === "restarting" ? "restarting" : "build web", waitingFor: r.working.map((id) => this.sim.agents.get(id)?.name ?? id), since: new Date().toISOString() };
        this.sim.event("system", null, text, { redeploy: true, run: r, ...(at === 0 ? { phase: "requested" } : {}), ...(state === "restarting" || last ? { terminal: true } : {}) }, null);
      }, at);
    }
    return { started: true };
  }

  connect(h: SocketHandlers): Socket {
    let off: (() => void) | null = null;
    let authed = false;
    // like the server: every socket streams at once (guests read-only); `auth` re-sends the snapshot signed in
    const stream = () => {
      off?.();
      setTimeout(() => h.onMessage(this.sim.snapshot()), 40);
      off = this.sim.subscribe((msg) => h.onMessage(msg));
      if (!this.started) { this.started = true; this.sim.start(); this.bootNotices(); for (const m of this.sim.meetings.values()) if (m.phase === "collecting") this.collectSummaries(m); }
    };
    setTimeout(() => { h.onOpen(); if (!authed) stream(); }, 30);
    return {
      send: (m) => {
        if (m.type === "auth") {
          authed = true;
          stream();
        } else if (!authed) {
          h.onMessage({ type: "error", message: "read-only guest: sign in (send auth first) to move or talk" });
        } else if (m.type === "human.move") {
          const a = this.sim.agents.get("ag_me");
          if (a) { a.pos = { x: m.x, y: m.y }; this.sim.emit({ type: "agents.pos", positions: [{ id: a.id, x: m.x, y: m.y, status: "idle" }] }); }
        } else if (m.type === "human.say") {
          this.sim.event("agent.said", "ag_me", `Mitchell: ${m.text}`, { text: m.text }, null);
        }
      },
      close: () => { off?.(); h.onClose(); },
    };
  }
}
;

/** The toy town's non-grant half (gr_utygatbi85): empty, every toy session is under a grant. */
function toyNoGrant(): NonNullable<FinanceSpend["noGrant"]> {
  const zero = { tokens: 0, sessions: 0, usd: 0, assignments: 0 };
  return {
    tokens: 0, sessions: 0, usd: 0,
    byLane: { directed: { ...zero }, exploration: { ...zero }, retainer: { ...zero }, manager: { ...zero }, before: { ...zero } },
    exploration: { assignments: 0, proposals: 0, funded: 0, rejected: 0, withdrawn: 0, open: 0 },
    directed: { assignments: 0, withSource: 0, withAsker: 0 },
  };
}

/**
 * The toy's directed lane by request (gr_k71b7b6px7): 12 requests (so the section folds to 10), most from Mitchell's 1:1s,
 * one flag from Ada, one tell, and an untraced remainder. A fixture of its own: the toy tree has no directed rows.
 */
function toyDirectedBySource(): NonNullable<FinanceSpend["directedBySource"]> {
  const ws = { id: "workshop", name: "Town Workshop" }, bt = { id: "bl_vef3v0oux0", name: "Bank Transparency" };
  const req = (i: number, tokens: number, assignments: number, extra: Partial<NonNullable<FinanceSpend["directedBySource"]>["rows"][number]> = {}) => ({
    id: `mt_toy${String(i).padStart(2, "0")}`, kind: "meeting" as const, title: `1:1 with Mitchell #${i}`, at: new Date(Date.now() - i * 86_400_000).toISOString(),
    askedById: "us_mitchell", askedBy: "Mitchell", tokens, usd: toyUsd(tokens), sessions: assignments + 1, assignments, buildings: i % 2 ? [ws, bt] : [ws], ...extra,
  });
  const rows = [
    req(1, 3_510_000, 32), req(2, 2_470_000, 25), req(3, 2_310_000, 24),
    req(4, 1_200_000, 9, { id: "dc_toyflag", kind: "doc", title: "Flag: the Bank chest is hard to find", askedById: "us_ada", askedBy: "Ada" }),
    req(5, 900_000, 7), req(6, 640_000, 5),
    req(7, 410_000, 3, { id: "ms_toytell", kind: "tell", title: null }),
    req(8, 300_000, 3), req(9, 220_000, 2), req(10, 150_000, 2), req(11, 90_000, 1), req(12, 40_000, 1),
  ];
  const untraced = { tokens: 760_000, usd: toyUsd(760_000), sessions: 9, assignments: 8 };
  const total = (xs: { tokens: number; usd: number; sessions: number; assignments: number }[]) => ({
    tokens: xs.reduce((t, r) => t + r.tokens, 0), usd: Math.round(xs.reduce((t, r) => t + r.usd, 0) * 100) / 100,
    sessions: xs.reduce((t, r) => t + r.sessions, 0), assignments: xs.reduce((t, r) => t + r.assignments, 0),
  });
  const ada = rows.filter((r) => r.askedById === "us_ada"), mitchell = rows.filter((r) => r.askedById === "us_mitchell");
  return {
    rows,
    byAsker: [
      { askedById: "us_mitchell", askedBy: "Mitchell", ...total([...mitchell, untraced]), requests: mitchell.length },
      { askedById: "us_ada", askedBy: "Ada", ...total(ada), requests: ada.length },
    ],
    untraced,
    total: { ...total([...rows, untraced]), requests: rows.length },
    check: { ok: true, diff: 0, identity: "Σ requests + untraced = the directed lane (every building)" },
  };
}

/** The toy's step-size table (the collective default). */
const TOY_STEP_PRICES = { S: 50_000, M: 150_000, L: 400_000 } as const;
/**
 * The toy done grant's step rows (gr_3na7vdmd52): an M step at about its price, an L step past 1.5× its price (so the row
 * reads red) and an Off-step row with the rest; they sum to the grant row. Ratios are against the table, not the toy's scale.
 */
function toySteps(total: number): NonNullable<FinanceSpend["rows"][number]["children"]> {
  const a = Math.round(total * 0.5), b = Math.round(total * 0.4), off = total - a - b;
  const row = (index: number, size: "S" | "M" | "L", tokens: number, title: string) => ({
    kind: "step" as const, id: `step-${index + 1}`, name: `Step ${index + 1}: ${title}`, tokens, share: 0, sessions: 1, usd: toyUsd(tokens),
    step: { index, size, price: TOY_STEP_PRICES[size], ratio: index === 0 ? 0.95 : 1.62, status: "done" as const },
    children: [{ kind: "assignment" as const, id: `as_toy_step${index + 1}`, name: title, tokens, share: 0, sessions: 1, usd: toyUsd(tokens) }],
  });
  return [
    row(0, "M", a, "Build the Spending tab"),
    row(1, "L", b, "Check it live"),
    { kind: "off-step" as const, id: null, name: "Off-step: work on this grant outside its planned steps (follow-ups the manager assigned, sessions with no step recorded)", tokens: off, share: 0, sessions: 1, usd: toyUsd(off) },
  ];
}
