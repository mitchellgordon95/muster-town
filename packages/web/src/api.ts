/**
 * Typed client for the Muster Town server (REST + WS). The same `Api` interface is
 * implemented by `mock/server.ts` so the whole UI runs without a backend (VITE_MOCK=1).
 */
import type { z } from "zod";
import type {
  ReviewDeck, DigestCard, DigestRunView, TownPublish, BankStreams, TownHealth, FunderWeek, ReviewSlide,
  AccessRequest, AccessRequestView, CaptainRequest, CaptainRequestView, Agent, Allocation, Assignment, AssignmentCard, AuthMe, BlockedAssignment, BuildingStats, ScheduleView, RedeployLive, Building, BuildingDefaults, ClientMessage, MapLayout, DesksConfig, Doc, Event, Lot, Meeting, MeetingFocusKind, Place, Role, Membership, SessionSlots, Tile,
  ServerMessage, SessionView, TokenCounts, TokenMix, LedgerCutoff, CreateBuildingInput, UpdateBuildingInput, RegisterVisitorInput,
  ReviewInput, PinInput, PinView, SkillView, PutSecretInput, SecretView, WorkInput, DonateInput, AddBankInput, BankInput, AddBankFee, BankFee, CreateMeetingInput, DocState, DocType, Mailbox, Permission, DecideGrantInput, DecideAskInput, CloseGrantInput, StopGrantInput, GrantView, KeyResult, UpdateKeyResultInput, Stoplight,
  Ask, AskType, FeedNotice, Notice, NoticeKind, StepCalibration, StepSize, StepSizeTable,
  GoalTreeNode, Goal, GoalProposal, GoalSpend, GoalProduced, QueueBoard, IntrayRoutes, CreateGoalInput, UpdateGoalInput, RetireGoalInput, DecideGoalProposalInput, ChangeGoalInput, ReviewKeyResultInput, GoalChangeView, FreeTokens,
} from "@muster-town/schema";
import { grantPricingOf, isJudgedKr } from "@muster-town/schema";
import { arrivalSource, visitorId } from "./visitor";
import { knownNames } from "./names";
import type { ClientErrorPost, ClientErrorSource } from "./clientErrors";

export type In<T extends z.ZodTypeAny> = z.input<T>;
export type Snapshot = Extract<ServerMessage, { type: "snapshot" }>;
export type Grid = Snapshot["grid"];

/** GET /api/sessions/:id: the session and, for an admin, its building's manager or its agent, its kept transcript file. */
/** GET /api/sessions?grantId=: one session of a grant, with its list-price dollars (core sessionListUsd), agent name and assignment title. */
export type GrantSession = SessionView & { usd: number; agentName: string; assignmentTitle: string | null };
/** GET /api/sessions?grantId=: every session the grant paid for, newest first; `tokens` = Σ adjustedOutputTokens (= the grant's spentTokens). */
export interface GrantSessions { grantId: string; sessions: GrantSession[]; tokens: number; usd: number }
export interface SessionDetail { session: SessionView; transcript: { url: string; bytes: number; lines: number; expiresAt: string } | null }

export interface AgentDetail {
  agent: Agent;
  recentEvents: Event[];
  currentSession: SessionView | null;
  latestReport: Doc | null;
  /** titles of the agent's wiki pages: what it knows (public) */
  memoryTopics?: string[];
  /** the agent's memory (wiki pages, newest first, and its log): only for its owner, its building's managers and admins */
  memory?: { wiki: Doc[]; log: Doc | null };
  assignments: Assignment[];
  /** v1.4, visitors only: unread inbox messages, unread mentions, open offers */
  mailbox?: Mailbox;
  /** v1.5: what the agent can do (town-level, plus building-scoped for its home building) */
  effectivePermissions?: Permission[];
  permissions?: AgentPermissionsView;
  /** manager forks (step 5): a fork's assignment, session, report and edited topic pages */
  fork?: ForkSummary;
}
/** A manager and all its forks' spend (GET /api/agents/:id/forks `family`), as core's familySpend: adjusted tokens the Bank booked. */
export interface FamilySpend { today: number; /** the forks' part of today */ forksToday: number; total: number; usdTotal: number; forks: number }

/** One manager fork (GET /api/agents/:id `fork`, GET /api/agents/:id/forks), as core's forkSummary. */
export interface ForkSummary {
  agent: Agent;
  forkOfName: string;
  assignmentId: string | null;
  assignmentTitle: string | null;
  chainId: string | null;
  hop: number | null;
  sessionId: string | null;
  /** the session's adjusted output tokens */
  tokens: number;
  /** the session's wall, CPU and steal ms (null = running or not measured) */
  wallMs?: number | null;
  cpuMs?: number | null;
  stealMs?: number | null;
  /** the desk Machine size it ran on (null = host, docker or before the size was recorded) */
  cpuKind?: "shared" | "performance" | null;
  cpus?: number | null;
  memoryMb?: number | null;
  /** a kept transcript exists for the session */
  transcript: boolean;
  reportId: string | null;
  reportTitle: string | null;
  pagesEdited: { id: string; title: string }[];
}
/** A fork-authored report's place on its assignment chain (the in-tray's chain badge). */
export interface ReportChain { chainId: string; hop: number; prevReportId: string | null; sessionId: string | null; assignmentId: string; forkOf: string | null }
/** v1.5: how an agent's permissions resolve (GET /api/agents/:id, PATCH /api/agents/:id/permissions). */
export interface AgentPermissionsView {
  inheritsOwner: boolean;
  deniedPermissions: Permission[];
  ownerUserId: string | null;
  ownerName: string | null;
  /** the caller is the owner or an admin */
  canEdit: boolean;
  /** the owner's effective permissions; only sent when `canEdit` */
  ownerPermissions?: Permission[];
  /** the caller is the owner, an admin or a manager of its home building: may pick its model */
  canSetModel?: boolean;
}
/** GET /api/funders/:userId/week: the funder's window and the review deck's slide 1 for it (goal tree step 8) */
export type FunderWeekView = FunderWeek & { slide: ReviewSlide };
export interface StartNextResult { assignment: Assignment; agent: Agent; when: "now" | "after-current" }
/** One `tell` between an agent and your avatar (GET /api/agents/:id/thread). */
export interface ThreadMessage { id: string; fromId: string; toId: string; from: string; mine: boolean; body: string; at: string }
/** `POST /api/media`: the stored file and the markdown to cite it with. */
/** A research session as an admin sees it (GET /api/research, gr_00h0bqmpiv; core research.ts): never its token. */
export interface ResearchSessionAdmin {
  id: string; friendName: string; createdAt: string; expiresAt: string; openedAt: string | null;
  status: "invited" | "consented" | "declined" | "ended"; consentedAt: string | null; declinedAt: string | null; endedAt: string | null;
}
/** One line of a research session's transcript (gr_00h0bqmpiv step 2): the friend's question, the guide's answer or a note. */
export interface GuideLine { at: string; speaker: "friend" | "guide" | "note" | "task" | "answer"; text: string; screen?: string | null; voice?: boolean }
/** How the mic talks to the guide (step 3): "live" = a speech service call (the town has the key), "browser" = the browser's own speech. */
export type GuideVoice = "live" | "browser";
export interface UploadedMedia { media: { id: string; url: string; mime: string; bytes: number }; markdown: string }
export interface DocQuery { state?: DocState; type?: DocType; buildingId?: string; q?: string; limit?: number }
export interface CabinetQuery { type?: DocType; authorId?: string; limit?: number }
/** `GET /api/buildings/:id/cabinet`: the matching docs (newest first) and unfiltered counts per (type, author). */
export interface Cabinet { docs: Doc[]; counts: { type: DocType; authorId: string; n: number }[] }
export interface EventQuery { since?: number; agentId?: string; buildingId?: string; limit?: number; /** system events whose payload.alert is this */ alert?: string; /** at or after this ISO time */ from?: string }
/** `GET /api/budget` — the contract only says "per-building allocated/spent and per-user donated". */
export interface Budget {
  buildings: { buildingId: string; allocated: number; spent: number; spentUsd?: number; tokensToday?: number; tokensAllTime?: number }[];
  users: { userId: string; name?: string; donated: number }[];
}
/** Unspent allocation tokens by funding mode (retired allocations left out). */
export interface HeldByAuth { subscription: number; apiKey: number; donorKey: number }
/** `GET /api/allocations?buildingId=`: a building's allocations (retired ones too), newest first. */
export type AllocationRow = Allocation & { remainingTokens: number; userName: string };
/**
 * `GET /api/finance` (public) — core's FinanceSummary: what the town received, used, let expire and has left, in adj. tokens.
 * Identity: used + expired + left = total + overdrawn (overdrawn = usage past what was received, the overshoot debt).
 */
export interface Finance {
  total: number; credited: number; donated: number;
  used: number; usedBank: number; usedDonations: number;
  expired: number;
  left: number; leftBank: number; leftDonations: number;
  overdrawn: number;
  /** `overdrawn` by where it sits; the parts sum to `overdrawn` */
  overdrawnBreakdown: { durableOvershoot: number; subscriptionOverdrawn: number; deletedCreditDebits: number; allocationOverspent: number };
  /** the usage ledger's all-time total; can exceed `used` by usage nothing funds */
  usageLedger: number;
  projection: {
    days: number; trailingDailyBurn: number; burnDays: number; projectedUse30d: number;
    /** expected tokens per day from active recurring inputs (= GET /api/bank dailyInflowTokens) */
    dailyInflow: number;
    /** trailingDailyBurn − dailyInflow; negative when the inflow covers the burn */
    netDailyBurn: number;
    projectedInflow30d: number;
    /** floor(left / netDailyBurn); null when runway is "covered" or "no-usage" */
    runwayDays: number | null;
    runway: "covered" | "days" | "no-usage";
  };
  sumCheck: { ok: boolean; diff: number; identity: string };
  /** the adjusted-token mix: what 1 adj. token is made of over the last 7 days of usage, recomputed daily (absent from an older server) */
  mix?: TokenMix;
  /** where the ledger starts: records from before correct accounting were deleted (migration 117); null or absent when none were */
  cutoff?: LedgerCutoff | null;
  /** dollars at API list price (display only): used = Σ sessions' list cost (each at its booking model's output price) + the rest at $20/M; left, burn and inflow at Opus 5.5's $20/M */
  usd?: { used: number; left: number; burnPerDay: number; inflowPerDay: number; pricedAt: "api-list" };
  /**
   * what the last 30 days cost in cash (gr_qggxximtru step 2; core finance-cash.ts): plan fees prorated, API-key sessions at
   * list price, the Fly estimate; listUsd = the list-price value of the work in the same window, perDollar = listUsd / total
   * (null when nothing was paid). Absent from an older server.
   */
  cash?: FinanceCash;
  /** plans + apiKeys + hosting = total within $0.01 */
  cashCheck?: { ok: boolean; diff: number; text: string };
  /** the last 30 UTC days (at most back to the ledger's start), one row per day: Bank debits (by building) and credits (core finance-daily.ts, gr_epbcgb0hvs); absent from an older server */
  daily?: FinanceDaily;
  /** Σ daily used = the Bank's used since the window start, and each day's buildings sum to its used */
  dailyCheck?: { ok: boolean; diff: number; rowsUsed: number; usedSinceStart: number; buildingDiff: number; laneDiff?: number; expiredDiff?: number; rowsExpired?: number; identity: string };
  /** how much subscription credit came in, was used, expired undrawn or is left, 7 and 30 days, per credit (core finance-utilization.ts, gr_z13gmx54su); absent from an older server */
  utilization?: FinanceUtilization;
  /** work versus coordination over 7 and 30 days, from session rows (core finance-split.ts, gr_3ougmyubdm); absent from an older server */
  split?: FinanceSplit;
  /** each day's limits exploration and grant tokens = its byLane; desk-hours busy ≤ available (gr_6c24p5uy01); absent from an older server */
  limitsCheck?: { ok: boolean; diff: number; overDays: number; noEnd: number; identity: string };
  /** past days use today's headcounts and cap; held work is today's only */
  limitsNote?: string;
  /** what the two ledger CSV files add up to against used and credited, and where any sessions diff sits (core finance-ledger.ts, gr_igal9x7xnx); absent from an older server */
  ledgerCheck?: FinanceLedgerCheck;
  at: string;
}
/** One agent whose Bank debits differ from its sessions in sessions.csv (diff = debits − sessions). */
export interface LedgerAgentDiff { agentId: string; name: string; debits: number; sessions: number; diff: number; firstAt: string | null; lastAt: string | null }
/**
 * `GET /api/finance` `ledgerCheck`: Σ sessions.csv adjusted_tokens + sessions.diff = used; Σ credits.csv tokens = credited.
 * sessions.diff = Σ explained.byAgent diff + otherAgents.diff + donations (explained.ok); beforeExact = the part on agents
 * whose sessions all started before exactFrom.
 */
export interface FinanceLedgerCheck {
  ok: boolean; identity: string;
  sessions: { rows: number; sum: number; used: number; diff: number; running: number };
  credits: { rows: number; sum: number; credited: number; diff: number };
  explained: { ok: boolean; identity: string; byAgent: LedgerAgentDiff[]; otherAgents: { agents: number; diff: number }; donations: number; beforeExact: number; exactFrom: string };
  paths: { sessions: string; credits: string };
}
/** One window of `utilization`: the subscription credits created in it; used + expired + left = credited, per credit. */
export interface UtilizationWindow {
  days: number; from: string; to: string;
  credits: number; credited: number; used: number; expired: number; left: number;
  /** used / credited and expired / credited, 0..1 */
  usedShare: number; expiredShare: number;
  /** draws past a credit's size (overdrawn, not in used) */
  drawnPastSize: number;
  /** durable (API key) credits in the window: they never expire, so they sit outside the identity */
  durable: number;
  /** what held spending back over the window (gr_6c24p5uy01); absent from an older server */
  limits?: WindowLimits;
}
/**
 * What held spending back one UTC day (core finance-limits.ts, gr_6c24p5uy01): desk-hours busy of available (today's
 * headcounts), exploration tokens against today's town cap and when the cap was reached, grant-lane tokens, grant
 * assignments queued, and (today only) the pending assignments held now.
 */
export interface DayLimits {
  deskHoursBusy: number; deskHours: number; desks: number;
  exploration: { tokens: number; cap: number | null; capGoalId: string | null; reachedAt: string | null };
  grantTokens: number; grantsQueued: number;
  /** today: held now; past days: null (not recorded) */
  held: number | null;
}
/** A window's limits: deskShare = busy / available (0..1), capDays = days the exploration cap was reached, grantDays = days grant work spent tokens. */
export interface WindowLimits { days: number; from: string; to: string; deskHoursBusy: number; deskHours: number; deskShare: number; capDays: number; grantDays: number }
export interface FinanceUtilization {
  d7: UtilizationWindow; d30: UtilizationWindow;
  /** diff: used + expired + left vs credited; dailyDiff: credited + durable vs Σ the daily rows' credited */
  check: { ok: boolean; diff: number; dailyDiff: number; identity: string };
}
export type SplitLane = "grant" | "exploration" | "directed" | "retainer" | "manager" | "other";
export interface SplitPart { tokens: number; usd: number; sessions: number; /** 0..1 of the window's total */ share: number }
/** One window of `split`: today and the days-1 full UTC days before it. */
export interface SplitWindow {
  days: number; from: string; to: string;
  total: { tokens: number; usd: number; sessions: number };
  work: SplitPart; coordination: SplitPart; other: SplitPart;
  byLane: Record<SplitLane, SplitPart>;
}
/** `GET /api/finance` `split`: work = grant + exploration + directed + retainer sessions; coordination = manager (manage) wakes; other = the rest. */
export interface FinanceSplit {
  d7: SplitWindow; d30: SplitWindow;
  groups: { work: SplitLane[]; coordination: SplitLane[]; other: SplitLane[] };
  /** parts = Σ sessions in the window = Σ the window's daily rows' sessionsTokens */
  check: { ok: boolean; diff: number; dailyDiff: number; identity: string };
}
/** `GET /api/finance` `daily`: one row per UTC day, oldest first (core FinanceDaily). */
export interface FinanceDaily {
  days: number; from: string; to: string;
  /** byLane / sessionsTokens: that day's session spend by lane (gr_3ougmyubdm); absent from an older server */
  rows: { day: string; used: number; credited: number; byBuilding: Record<string, number>; byLane?: Record<SplitLane, number>; sessionsTokens?: number; /** subscription credit that expired undrawn that day, by expiresAt day (gr_z13gmx54su); absent from an older server */ expired?: number; /** what held spending back that day (gr_6c24p5uy01); absent from an older server */ limits?: DayLimits }[];
  /** buildings by their window total, largest first */
  buildings: { id: string; name: string; tokens: number }[];
  usedBefore: number; undatedUsed: number; usageLedgerInWindow: number;
  /** expired credit dated before `from` (absent from an older server) */
  expiredBefore?: number;
}
export interface FinanceCash {
  windowDays: number; from: string; to: string;
  plans: number; apiKeys: number; hosting: number; total: number;
  listUsd: number; perDollar: number | null;
  planRows: { id: string; label: string; usdPerMonth: number; activeDays: number; usd: number }[];
  apiKeySessions: number;
  /** a hosted collective: runs on API keys only, so plans is $0 by design (absent from an older server) */
  hosted?: boolean;
  pricedAt: "cash";
}
/** One row of `GET /api/finance/spend`: a building, grant or assignment, or a synthetic row (no grant, no assignment, unattributed, weight mismatch, not funded). */
export interface SpendNode {
  kind: "building" | "grant" | "step" | "off-step" | "no-grant" | "lane" | "assignment" | "no-assignment" | "unattributed" | "weight-mismatch" | "not-funded";
  /** null for the synthetic rows (a lane row's id is its lane, a step row's "step-N") */
  id: string | null;
  /** a grant row's name is its short title (first clause, at most 60 characters) */
  name: string;
  /** grant rows only: the grant's full objective */
  objective?: string;
  tokens: number;
  /** tokens / used; negative for the weight-mismatch and not-funded rows */
  share: number;
  sessions: number;
  /** the row's dollars at API list price, to the cent (optional here: a server older than the dollars sends none) */
  usd?: number;
  /** grant rows of a known grant only (gr_dt1l35tydx): tokens granted (null until funded), status, outcome once closed, its group (done / cut / open) and key results by status */
  grantTokens?: number | null;
  status?: string;
  outcome?: string | null;
  outcomeGroup?: "done" | "cut" | "open";
  krCounts?: { met: number; missed: number; claimed: number; open: number; unverified?: number };
  /** lane rows under "Not under a grant" (gr_utygatbi85): which lane */
  lane?: NoGrantLane;
  /** directed assignment rows: the human source (meeting, doc or tell) and who asked; nulls = not recorded */
  source?: { id: string | null; kind: "meeting" | "doc" | "tell" | null; askedById: string | null; askedBy: string | null };
  /** exploration assignment rows: the proposal its fork filed, or null = no proposal */
  proposal?: { id: string; title: string; state: "funded" | "rejected" | "withdrawn" | "open" } | null;
  /** step rows under a step-priced grant (gr_3na7vdmd52): the step's number (0-based), size, table price, spent ÷ price and its latest assignment's status */
  step?: SpendStep;
  /** absent on the default GET /api/finance/spend (gr_8c049oph8k): GET /api/finance/spend/building/:id sends a building's */
  children?: SpendNode[];
  /** top-level rows of the default GET /api/finance/spend: how many children the row has (fetched on demand) */
  childCount?: number;
}
/** A step row's price and ratio (`SpendNode.step`). */
export interface SpendStep { index: number; size: "S" | "M" | "L"; price: number; ratio: number; status: "pending" | "active" | "done" | "cancelled" | null }
/** The lane rows under a building's "Not under a grant" row. */
export type NoGrantLane = "directed" | "exploration" | "retainer" | "manager" | "before";
/** `noGrant` of `GET /api/finance/spend`: every building's "Not under a grant" row summed and split by lane. */
export interface SpendNoGrant {
  tokens: number; sessions: number; usd: number;
  byLane: Record<NoGrantLane, { tokens: number; sessions: number; usd: number; assignments: number }>;
  exploration: { assignments: number; proposals: number; funded: number; rejected: number; withdrawn: number; open: number };
  directed: { assignments: number; withSource: number; withAsker: number };
}
/** One human request's directed spend (`directedBySource.rows`): a meeting, doc or tell, summed across buildings. */
export interface DirectedSourceRow {
  id: string; kind: "meeting" | "doc" | "tell" | null;
  /** the meeting's or published doc's title; null for a tell (private) or a source not found */
  title: string | null; at: string | null;
  askedById: string | null; askedBy: string | null;
  tokens: number; usd: number; sessions: number; assignments: number;
  buildings: { id: string | null; name: string }[];
}
/** One human's directed spend (`directedBySource.byAsker`); askedById null = not recorded. */
export interface DirectedAsker { askedById: string | null; askedBy: string | null; tokens: number; usd: number; sessions: number; assignments: number; requests: number }
/** `directedBySource` of `GET /api/finance/spend` (gr_k71b7b6px7): Σ rows + untraced = the directed lane (`check`). */
export interface DirectedBySource {
  rows: DirectedSourceRow[]; byAsker: DirectedAsker[];
  untraced: { tokens: number; usd: number; sessions: number; assignments: number };
  total: { tokens: number; usd: number; sessions: number; assignments: number; requests: number };
  check: { ok: boolean; diff: number; identity: string };
}
/** `GET /api/meetings/:id/cost` (gr_k71b7b6px7): the directed work that names the meeting or its notes doc, from `directedBySource`. */
export interface SourceCost { ids: string[]; tokens: number; usd: number; sessions: number; assignments: number; rows: DirectedSourceRow[] }
/** The token kinds of a lane × kind table, in column order. */
export type TokenKind = "input" | "output" | "cacheRead" | "cacheWrite5m" | "cacheWrite1h";
/** One row of `byLaneKind`: a lane (manager = purpose manage, other = every other purpose and lane-less work) or the total. */
export interface LaneKindRow {
  lane: "grant" | "exploration" | "directed" | "retainer" | "manager" | "other" | "total";
  sessions: number;
  /** per kind: adjusted tokens and dollars at API list price */
  kinds: Record<TokenKind, { tokens: number; usd: number }>;
  tokens: number; usd: number;
  /** (cache write 5 min + 1 h dollars) / the row's dollars */
  cacheWriteShare: number;
}
export interface LaneKindTable { rows: LaneKindRow[]; total: LaneKindRow; notCounted: { sessions: number; tokens: number; usd: number } }
/**
 * `byLaneKind` of `GET /api/finance/spend?window=today|7d` (gr_lwgus14rd2 step 1): the window's sessions by lane × token
 * kind; back-filled sessions (no real breakdown) are in `notCounted`. `buildings` holds the same table per building id
 * ("none" = no building). rows + notCounted = sessionsTokens within rounding (`check`).
 */
export interface SpendByLaneKind extends LaneKindTable {
  window: "today" | "7d"; from: string; to: string; windowNote: string; sessionsTokens: number;
  check: { ok: boolean; diff: number; identity: string };
  buildings: Record<string, LaneKindTable>;
}
/** One manager-wakes line: wakes (purpose manage sessions), their adjusted tokens and $, reports decided and asks acted on inside them, per wake, per decision (null when none). */
export interface ManagerWakeLine {
  wakes: number; tokens: number; usd: number; decided: number;
  /** the ask actions counted in `decided` (asks acted on, once per ask per wake, and ranking runs; gr_3ougmyubdm); absent from an older server */
  askActions?: number;
  perWake: number; perDecision: number | null;
}
/**
 * `managerWakes` of `GET /api/finance/spend` (gr_lwgus14rd2 step 3): per building id, the manager's wakes per UTC day
 * (newest first, days with a wake only) over the last 7 full days and today, whatever `?window=` is; town `total`.
 */
export interface ManagerWakes {
  from: string; to: string; windowNote: string;
  buildings: Record<string, { days: (ManagerWakeLine & { day: string })[]; total: ManagerWakeLine }>;
  total: ManagerWakeLine; manageTokens: number;
  check: { ok: boolean; diff: number; identity: string };
}
/** One row of `GET /api/finance/bought` (gr_9rd03fus6j): a grant closed in the window, what it cost and what it shipped. */
export interface BoughtRow {
  id: string; title: string; buildingId: string | null; building: string | null;
  outcome: string | null; outcomeGroup: "done" | "cut"; closedAt: string;
  /** adjusted tokens its sessions used, all time: Σ its grant rows of /api/finance/spend */
  tokens: number; grantTokens: number | null;
  shipped: { title: string; at: string }[];
  /** only when it has no shipped notice: its met key results stand in */
  keyResultsMet: { text: string; unverified: boolean }[];
  boughtBy: "shipped" | "key-results" | "nothing";
  krCounts: { met: number; missed: number; claimed: number; open: number; unverified?: number };
}
/** `GET /api/finance/bought` (public, gr_9rd03fus6j): every grant closed in the last `days` days, most recent first; boughtCheck ties the rows to /api/finance/spend. */
export interface FinanceBought {
  days: number; from: string; to: string;
  rows: BoughtRow[];
  totals: {
    grants: number; tokens: number;
    done: { count: number; tokens: number }; cut: { count: number; tokens: number };
    shippedItems: number;
    byBoughtBy: Record<BoughtRow["boughtBy"], { count: number; tokens: number }>;
  };
  requests: { done: number };
  boughtCheck: { ok: boolean; diff: number; rowsSum: number; spendSum: number; outcomeDiff: number; identity: string };
  at: string;
}
/** One row of `GET /api/finance/claims` (gr_m0gfmbtvte): a claim behind "spoken for" (core finance-claims.ts ClaimRow). */
export interface ClaimRow {
  kind: "funded" | "retainer" | "reserved" | "ask";
  id: string; title: string; buildingId: string | null; building: string | null; goalId: string; goal: string | null;
  status: string; at: string; ageDays: number;
  ceiling: number | null; spent: number | null; left: number;
  stepsDone: number | null; stepsPlanned: number | null; pastCeiling: boolean; shortTokens: number;
}
/** `GET /api/finance/claims` (public, gr_m0gfmbtvte): every claim the free-tokens walk counts; claimsCheck ties each kind's rows to its /api/finance free term. */
export interface FinanceClaims {
  rows: ClaimRow[];
  totals: Record<ClaimRow["kind"] | "all", { count: number; tokens: number }>;
  free: FreeTokens | null;
  claimsCheck: { ok: boolean; kinds: Record<ClaimRow["kind"], { rowsSum: number; free: number; diff: number }>; retainerJobs: { rows: number; free: number }; identity: string };
  at: string;
}
/** `GET /api/finance/spend` (public) — core's FinanceSpend: `used` by building → grant → assignment; the top-level rows sum to `used`. */
export interface FinanceSpend {
  used: number; sessionsTotal: number; unattributed: number;
  /** pre-conversion sessions priced at their own model here vs at Opus weights in the Bank's ledger: pricing, not spend */
  weightMismatch: number; weightMismatchNote: string; convertedAt: string | null;
  /** where the ledger starts (as on GET /api/finance) */
  cutoff?: LedgerCutoff | null;
  notFunded: number;
  /** `notFunded` by building from usage rows with no Bank debit for the same agent within 2 s (dc_cvp89lj91o), tokens desc; buildingId null = "unattributed" */
  notFundedSplit: { buildingId: string | null; buildingName: string; usageRows: number; tokens: number }[];
  /** the latest unpaid usage row's time (when it stopped); null when none */
  notFundedLastAt: string | null;
  /** an estimate: the part of it a donation straight to the building may have paid for */
  notFundedAllocationPaid: number;
  /** the split's sum vs `notFunded` (exact); ok when equal */
  notFundedSplitCheck: { sum: number; notFunded: number; ok: boolean; reason?: string };
  rows: SpendNode[];
  check: { ok: boolean; diff: number; identity: string };
  /** the same in dollars at API list price; `used` equals GET /api/finance `usd.used` */
  usd?: { used: number; sessionsTotal: number; unattributed: number; weightMismatch: number; notFunded: number };
  /** the rows' dollars summed vs `usd.used` */
  usdSumCheck?: { ok: boolean; diff: number; identity: string };
  /** the grant rows summed by outcome, each grant once across buildings (optional here: an older server sends none) */
  grants?: { count: number; funded: number; spent: number; byOutcome: Record<"done" | "cut" | "open", { count: number; tokens: number }>; overFunding: { count: number; tokens: number }; estimates?: { closed: number; inside: number; unit: string; badRanges: string[] } };
  /** byOutcome's tokens vs Σ the grant rows' tokens */
  grantsCheck?: { ok: boolean; diff: number; identity: string };
  /** the non-grant half by lane (optional here: an older server sends none) */
  noGrant?: SpendNoGrant;
  /** Σ lane rows vs Σ "Not under a grant" rows */
  noGrantCheck?: { ok: boolean; diff: number; identity: string };
  /** the directed lane by human request (gr_k71b7b6px7); absent from an older server */
  directedBySource?: DirectedBySource;
  /** how steps ran against their price across the collective (core `stepCalibration`, gr_3na7vdmd52); null/absent on an older server */
  steps?: StepCalibration | null;
  /** the size table the step rows are priced at */
  stepPrices?: Record<"S" | "M" | "L", number> | null;
  /** Σ step rows + off-step rows vs Σ the step-priced grant rows */
  stepsCheck?: { ok: boolean; diff: number; grants: number; identity: string };
  at: string;
  /** the window's lane × token-kind table (optional here: an older server sends none) */
  byLaneKind?: SpendByLaneKind;
  /** manager wakes per building per day, 8 days (optional here: an older server sends none) */
  managerWakes?: ManagerWakes;
}
/** One dated credit of a Bank input in `GET /api/finance/sources`; `expiredTokens` is what expired undrawn (subscription credits only). */
export interface SourceCredit { id: string; createdAt: string; expiresAt: string | null; tokens: number; expiredTokens: number }
/**
 * `GET /api/finance/sources` (public) — core's FinanceSources: where the tokens came from. One row per Bank input (with its
 * dated credits; a synthetic `id: null` row holds credits of deleted inputs) and one per direct donation (a retired one
 * counts min(size, spent) as `tokens`). creditedTokens + donatedTokens = totalReceived, which equals /api/finance `total`.
 */
export interface FinanceSources {
  inputs: {
    id: string | null; label: string; source: "api-key" | "subscription" | null; recurrence: "once" | "daily" | "weekly" | "monthly" | null;
    who: string; createdAt: string | null; cancelledAt: string | null;
    /** a recurring input limited to N credits (null or absent = until cancelled); nextCreditAt null = none due */
    creditsTotal?: number | null; creditsLeft?: number | null; nextCreditAt?: string | null;
    tokens: number; firstAt: string | null; lastAt: string | null; expiredTokens: number; credits: SourceCredit[];
  }[];
  donations: {
    id: string; label: string; who: string; buildingId: string; buildingName: string; createdAt: string;
    auth: "subscription" | "api-key" | "donor-key"; retired: boolean; sizeTokens: number; spentTokens: number; tokens: number;
  }[];
  creditedTokens: number; donatedTokens: number; totalReceived: number; expiredTokens: number;
  sumCheck: { ok: boolean; diff: number; identity: string };
  financeTotal: number; matchesFinance: boolean;
  at: string;
}
/** One Fly Machine size's list price in `GET /api/finance/fly`. */
export interface FlyRate { preset: string; memoryMb: number; usdPerMonth: number; usdPerHour: number }
/** A building's desk time and cost in `GET /api/finance/fly` (over the window, or within one day). */
export interface FlyBuilding { id: string | null; name: string; deskMs: number; deskUsd: number; sessions: number }
/**
 * `GET /api/finance/fly` (public) — core's FinanceFly: what hosting on Fly.io costs, estimated from the town's own
 * records at Fly's list prices, per UTC day over the window (default 30 days, `?days=`): desk sessions' wall time ×
 * the desk Machine size's $/h, split by building, plus the town Machine's share of the day. Identities: per day
 * desk + town = total, and Σ days desk time = Σ buildings desk time. `notCounted` says what Fly bills that isn't here.
 */
export interface FinanceFly {
  windowDays: number; from: string; to: string;
  rates: { desk: FlyRate | null; town: FlyRate | null; extraRamUsdPerGbMonth: number; region: string; source: string; pricedAt: string };
  desksBackend: string; townOnFly: boolean; capUsdPerDay: number | null;
  /** "host": a hosted collective, the server is run by muster.town (no town Machine cost, townUsd 0); "self": its own server */
  townPaidBy: "self" | "host";
  /** a hosted collective's creation (its first event); the window starts no earlier than that day. null = self-hosted */
  createdAt: string | null;
  today: { day: string; deskUsd: number; townUsd: number; totalUsd: number; capUsdPerDay: number | null; underCap: boolean | null };
  days: { day: string; deskMs: number; deskUsd: number; townUsd: number; totalUsd: number; sessions: number; buildings: FlyBuilding[] }[];
  buildings: FlyBuilding[];
  totals: { deskMs: number; deskHours: number; deskUsd: number; townUsd: number; totalUsd: number; sessions: number; unmeasuredSessions: number };
  notCounted: string[]; assumptions: string[];
  sumCheck: { ok: boolean; diff: number; identity: string; daysOk: boolean; buildingsOk: boolean };
  at: string;
}
/** A building's view of the Bank: what's left of the one balance (0 for the Town Hall) and what it holds outside it. */
export interface BankBuildingShare { buildingId: string; name: string; expiringTokens: number; durableTokens: number; heldTokens: number; heldByAuth?: HeldByAuth }
export interface BankContributor { userId: string; name: string; tokens: number; bankTokens: number; donatedTokens: number }
/** `GET /api/bank` — core's BankSummary: the one balance, the inputs, each building's view, the top contributors and the town-wide free tokens. */
export interface Bank {
  balanceTokens: number;
  /** subscription tokens that expire at the next daily renewal */
  expiringTokens: number;
  /** API-key tokens, kept until spent */
  durableTokens: number;
  /** unspent tokens donated straight to buildings (outside the Bank's balance) */
  heldTokens: number;
  /** heldTokens by funding mode (older servers leave it out) */
  heldByAuth?: HeldByAuth;
  /** balanceTokens + heldTokens */
  townTokens: number;
  /** what the inputs credited, in adjusted output tokens (every Bank figure is, since step 3) */
  creditedTokens: number;
  /** the raw total of the credits' counters (older servers leave it out) */
  rawCreditedTokens?: number;
  /** what the inputs credited as the five counters */
  creditedCounts: TokenCounts;
  /** the credits' counters priced at list price (matches creditedTokens to rounding) */
  adjustedCreditedTokens: number;
  dailyInflowTokens: number;
  /** per input: `debitedTokens` (what grants it pays for drew by name) and `balanceTokens` (what it can still pay; member funding). Older servers leave them out. */
  inputs: (BankInput & { userName: string; creditedCounts: TokenCounts; adjustedCreditedTokens: number; debitedTokens?: number; balanceTokens?: number; limits?: BankLimit[] })[];
  buildings: BankBuildingShare[];
  /** town-wide free tokens (the root goal's; docs/how-work-gets-done.md §7); null or left out by older servers */
  free?: FreeTokens | null;
  /** the operating reserve (manager sessions draw on it; work of every lane waits while the balance is within it; exploration and grant funding can't claim it) and the town-wide free tokens; older servers leave them out */
  reserveTokens?: number;
  freeTokens?: number;
  contributors: BankContributor[];
  /** Bank step 4: the latest drift run (null before the first; older servers leave it out) */
  drift?: BankDrift | null;
  /** Bank step 5: unexpected out-of-tokens deaths, last 7 days (older servers leave it out) */
  deaths?: BankDeaths;
  /** the subscription's observed cap (older servers leave it out) */
  cap?: BankCapState;
}
export interface BankDeaths {
  since: string; capDeaths: number; exhausted: number; total: number;
  events: { ts: string; kind: "cap" | "exhausted"; agentId: string | null; buildingId: string | null; sessionId: string | null; text: string }[];
}
/** An observed limit on a Bank input (core availability.ts): a model or plan limit, billing, or auth; older servers leave them out. */
export interface BankLimit {
  id: string; inputId: string; scope: string; kind: "model-limit" | "window" | "billing" | "auth"; reason: string;
  until: string | null; probeAt: string | null; failures: number; since: string; lastAt: string; inForce: boolean; text: string;
}
export interface BankCapState {
  inputId: string | null; spentToday: number; windowStart: string; resetsAt: string; cappedAt: string | null;
}
/** One drift row (core's DriftRow): ratio = adjusted output tokens × output list price / the SDK's costUsd */
interface DriftRow {
  day: string; model: string | null; building: string | null; sessions: number; backfilled: number;
  adjustedOutputTokens: number; adjustedUsd: number; costUsd: number; ratio: number | null;
}
export interface BankDrift { day: string; ranAt: string; models: DriftRow[]; buildings: DriftRow[] }
/** A movable piece of furniture (anchors and offsets are lot-relative tiles). */
export interface LayoutPiece {
  key: string; label: string; at: Tile; current: Tile;
  cells: { dx: number; dy: number; tile: number }[]; stands: Tile[]; wall?: boolean; table?: boolean;
}
export interface RoomLayout { lot?: Lot; pieces: LayoutPiece[] }
export interface LayoutPreview { errors: { key: string | null; message: string }[]; furniture: Record<string, Tile>; grid: Grid; places: Place[] }

/** Town planning: the new building drawn on the map (name etc. as for createBuilding, plus its lot). */

/** An ask as the in-tray reads it (`rank`: the Secretary's order, 1 = first, null = unranked). */
export type AskView = Ask;
/** GET /api/town: the snapshot (the step-size calibration is on GET /api/town/pricing and /api/health). */
export type TownRead = Snapshot;
/** GET /api/town/pricing (an admin): the step-size table, oversell, and the cached calibration beside them. */
export interface PricingRead { stepSizes: StepSizeTable; oversell: number; exploreTokensPerDeskPerDay?: number; exploreChunkTokens?: number; exploreOn?: boolean; grantsInFlightPerDesk?: number | null; stepCalibration: StepCalibration | null; figuresAt: string }
/** GET /api/health as the web reads it: the town's funding, and the cached step-size calibration (the funding slate's expected spend). */
export interface HealthRead { ok?: boolean; commit?: string | null; funding?: TownHealth["funding"]; founder?: TownHealth["founder"]; stepCalibration?: StepCalibration | null; legible?: LegibleView }
/** A median with its sample (core queue-health.ts). */
export interface MedianView { median: number | null; sample: number }
/** Per ask type, what a human's decision cost (core queue-health.ts QueueTypeRow). */
export interface QueueTypeView { decisionHours: MedianView; minutesOnCard: MedianView; firstSeenMinutes: MedianView; lines: MedianView; questions: MedianView }
/** GET /api/health `legible` (core measures.ts LegibleMeasures, gr_pdja05z2f1): the 14-day queue and grant measures the Town health tab shows in plain words. */
export interface LegibleView {
  at: string; windowDays: number; openAsks: number;
  asksPerTarget: { targets: number; ratio: number | null; folds: number };
  oldestOpenAskHours: number | null;
  timeToDecision: Partial<Record<AskType, { medianHours: number; sample: number }>>;
  retiredBeforeRead: { retired: number; unread: number };
  topUpsPerFundedGrant: { topUps: number; funded: number; ratio: number | null };
  holdShare: { held: number; closed: number; share: number | null };
  spentOverSize: Partial<Record<StepSize, { ratio: number | null; sample: number }>>;
  sessionsPerStep: { median: number | null; steps: number };
  cardRewrites: { filed: number; rewritten: number; rate: number | null; withWarnings: number };
  heldAtGates: { grants: number; tokens: number; oldestHours: number | null };
  screenViews: { views: number; users: number; open: number };
  queue: {
    at: string; windowDays: number; byType: Partial<Record<AskType, QueueTypeView>>;
    gates: { funded: number; gates: number; perGrant: number | null; heldNow: number; live: number; holdShareToday: number | null; granted: number; spent: number; budgetUsed: number | null; warning: boolean; thresholds: { fewGatesPerGrant: number; highBudgetUsed: number } };
  };
}
/** PUT /api/town/defaults with the grant pricing fields: what the server saved. */
export interface GrantPricing { stepSizes: StepSizeTable; oversell: number; exploreTokensPerDeskPerDay: number; exploreChunkTokens: number; exploreOn: boolean; /** null = no limit (gr_bre43gflz9 step 3) */ grantsInFlightPerDesk: number | null }
/** PUT /api/town/defaults: the grant pricing and exploration fields to change. */
export type GrantPricingPatch = Partial<GrantPricing>;

/**
 * An entry on a job's thread that waits for a building's manager and has no report behind it (core jobs.ts): a session
 * that ended without a report, a human's counter, reject, cut or missed key result, a tell, a mention, an outbox answer.
 */
export interface ThreadEntry { id: string; jobId: string; authorKind: string; authorId: string; level: string; note: string; body: string; moved: Record<string, unknown>; assignmentId: string | null; createdAt: string }
/** GET /api/buildings/:id/intray: `grants` (proposed, countered, checkpoint) only for the Town Hall; `asks` and `notices` only for the Town Hall; `entries` only for a building */
/**
 * What managing a job cost (gr_064fmkq31s): its share of each manager wake that worked it (reviewed its reports, acted on
 * its asks, wrote on its thread), all time. Never part of the grant's spend against its ceiling or its gate's numbers.
 */
export interface Managing { tokens: number; wakes: number; decisions: number }
/** A grant as its own page reads it: GET /api/grants/:id's `grant` with the sibling `managing` (absent on an older server). */
export type GrantPage = GrantView & { managing?: Managing };
export interface Intray extends Partial<IntrayRoutes> { asks?: AskView[]; notices?: Notice[]; entries?: ThreadEntry[]; reports: Doc[]; chains?: Record<string, ReportChain>; grants: GrantView[]; access?: AccessRequestView[]; captains?: CaptainRequestView[]; retainers?: ScheduleView[]; blocked?: { buildingId: string; name: string; reason: string; since: string | null }[]; stopped?: GrantView[]; digest?: DigestCard | null; digestRun?: DigestRunView | null }
/** A goal key result with the live (funded or checkpoint) grant working on it, if any, and who wrote / last edited it (core's GoalKeyResult). */
/** A goal proposal as GET /api/goal-proposals returns it (core GoalProposalView): flagged when outside the proposer's subtree. */
export type GoalProposalView = GoalProposal & { proposedByName: string; outsideScope: boolean };
export type GoalKeyResult = KeyResult & { grantId: string | null; createdByName?: string | null; editedByName?: string | null };
/** One browser error kind (core client-errors.ts ClientErrorKind): GET /api/client-errors, gr_cyqzweu6ed. */
export interface ClientErrorKindView { signature: string; source: ClientErrorSource; message: string; frame: string; panel: string | null; route: string | null; firstCommit: string | null; lastCommit: string | null; count: number; firstSeen: string; lastSeen: string; newSinceDeploy: boolean }
/** `newSinceDeploy`: kinds first seen since the running server started (`deployedAt`, its startedAt) */
export interface ClientErrorsView { from: string; to: string; deployedAt: string | null; kinds: ClientErrorKindView[]; total: number; newSinceDeploy: number }
/** One server error kind (core client-errors.ts ServerErrorKind): GET /api/server-errors, gr_v3vnp2goqj. `where` is the route of a 500 or the runtime's label. */
export interface ServerErrorKindView { signature: string; where: string; message: string; frame: string; firstCommit: string | null; lastCommit: string | null; count: number; firstSeen: string; lastSeen: string; newSinceDeploy: boolean }
export interface ServerErrorsView { from: string; to: string; deployedAt: string | null; kinds: ServerErrorKindView[]; total: number; newSinceDeploy: number }

/** The join funnel's counted steps (core join-funnel.ts FUNNEL_STEPS). */
export interface JoinFunnelCounts { homeViews: number; guestCardViews: number; guestVisitors: number; signInStarted: number; signInDone: number; signInFailed: number; signIns: number; asked: number; letIn: number; declined: number; acted: number; doorFund: number; doorCaptain: number; doorAgent: number; homePage2: number; homePage3: number; homeSkip: number; homeOpen: number; homeTile: number; homeCard: number }
/** GET <prefix>/api/engagement (flag dc_r7u6bkaei4, core engagement.ts): what this collective's signed-in humans did here, per UTC day, counts only. */
export interface EngagementCounts { humans: number; spoke: number; oneOnOnes: number; flags: number; decisions: number; asked: number; letIn: number; declined: number; acted: number }
/** GET <prefix>/api/health-stats (gr_8bxoy2heif, core health.ts): paperwork share, cache hits, overrun past holds, tokens per report; counts only. */
export interface HealthLineView {
  sessions: number; tokens: number; paperworkTokens: number; paperworkShare: number | null; cacheRead: number; cacheWrite: number;
  hitRatio: number | null; medianCacheWrite: number | null; overrunTokens: number; reports: number; perReport: number | null;
  byLane: Record<string, { tokens: number; reports: number; perReport: number | null }>;
}
export interface TownHealthView {
  from: string; to: string; thresholds: { paperworkMax: number; hitMin: number };
  days: ({ day: string } & HealthLineView)[]; weeks: ({ week: string } & HealthLineView)[]; last24h: HealthLineView;
  notCounted: { sessions: number; tokens: number };
  /** funded grants quiet now (gr_ko4k7e5i4o): no work in flight, no open ask, no thread entry for 72 h */
  quiet?: { count: number; tokensHeld: number; grants: { grantId: string; title: string; buildingId: string; quietSince: string; tokensHeld: number }[] };
  definitions: Record<"paperwork" | "hitRatio" | "medianCacheWrite" | "overrun" | "perReport" | "quiet", string>;
}
export interface EngagementView { days: number; from: string; to: string; daily: ({ day: string } & EngagementCounts)[]; totals: EngagementCounts; medianDecisionMs: number | null }
/** One collective's funnel: the days with any count (UTC), its totals and its median wait to decision. */
interface JoinFunnelCollective {
  slug: string; days: number; from: string; to: string; decisions: number; medianDecisionMs: number | null;
  daily: ({ day: string } & JoinFunnelCounts)[]; totals: JoinFunnelCounts;
  sources: JoinFunnelView["sources"]; blogReads: JoinFunnelView["blogReads"];
}
/** GET /api/join-funnel (gr_fibsfwr4tz step 3): the last 30 days summed over every collective on this server (a hosted one: itself), counts only, then each collective. */
export interface JoinFunnelView {
  days: number; from: string; to: string; decisions: number; medianDecisionMs: number | null;
  totals: JoinFunnelCounts;
  collectives: JoinFunnelCollective[];
  /** gr_ox3fmliv9n: per day, homepage and guest-card visitors by source (a ref: tag, a referrer host, or direct); they add up to that day's homeViews / guestVisitors */
  sources: { day: string; step: "homeViews" | "guestVisitors"; source: string; count: number }[];
  /** gr_ox3fmliv9n: per day, each blog post's reads (GETs by browsers, bots left out) by source */
  blogReads: { day: string; slug: string; source: string; count: number }[];
  /** the root's only (gr_ngg1z160a8 step 2): each hosted collective's founder road, dates null until they happen */
  founders?: { slug: string; state: "active" | "retired"; createdAt: string; keyAdded: boolean; firstSessionAt: string | null; firstProposalAt: string | null; firstGrantFundedAt: string | null }[];
}

/** GET /api/members (gr_cuobjlny6r): a let-in member and the goals they may direct work under (none = no 1:1s). */
export interface MemberView {
  userId: string; name: string; githubLogin: string | null; avatarUrl: string | null;
  /** when they were let in; null for a member made another way */
  letInAt: string | null;
  direct: { goalId: string; text: string; grantedBy: string; createdAt: string }[];
}

/** GET /api/buildings/:id/key-results */
export interface KeyResultsView { keyResults: GoalKeyResult[]; blocked: string | null }
/** A building's exploration today (core grants.ts ExplorationBudget): spent today, free tokens under its goal, the cap over it (null = uncapped). */
export interface ExplorationBudget { spentTodayTokens: number; freeTokens: number; cap: { tokensPerDay: number; goalId: string; spentTodayTokens: number } | null }
/** GET /api/buildings/:id/board: the FYIs plus the budget part (core's GrantBoard; the Town Hall has no grants). */
export interface Board {
  /** the Town Hall's FYIs first (townWide: true, on every building's board but the Town Hall's own), then the building's */
  docs: (Doc & { townWide?: boolean })[];
  goal: string;
  /** the goal's key results, each with the live grant on it (null = open for exploration) */
  keyResults: GoalKeyResult[];
  /** "blocked: no key results to work toward", or null */
  blocked: string | null;
  /** green / yellow / red with the one-line reason; null for the Town Hall */
  stoplight: Stoplight | null;
  grants: GrantView[];
  /** open proposals (proposed or countered), newest first: several can be open at once */
  proposals: GrantView[];
  /** exploration today, the free tokens under the building's goal and the cap over it (null = uncapped) */
  exploration: ExplorationBudget;
}

export interface WriteDocInput { type?: DocType; title: string; body: string; state?: "draft" | "building"; tags?: string[]; /** FYIs only: the board to post to ("town-hall" = a town-wide FYI) */ buildingId?: string }
export type RequestAction = "claim" | "done" | "delete" | "withdraw" | "decline";

export interface Socket { send(msg: ClientMessage): void; close(): void }
export interface SocketHandlers { onMessage(msg: unknown): void; onOpen(): void; onClose(): void }

/** a recorded chunk as POSTed: rrweb events on the client clock, seq-numbered so a retry is a no-op */
/** A research recording as an admin lists it (GET /api/research/recordings, gr_oi1nj61b6t): its time base and size, never its events. */
export interface ResearchRecording { rsId: string; userId: string; userName: string | null; startedAt: string; chunks: number[]; bytes: number; events: number; lastAt: string }
/** One page of a recording's events (GET /api/research/:id/events?from=): each event's `t` is ms from `meta.startedAt`. */
export interface ResearchEventsPage { meta: ResearchRecording; events: { type: number; timestamp: number; t: number; data?: unknown }[]; next: number | null }
export interface ResearchChunk { seq: number; clientStartMs: number; events: { type: number; timestamp: number; data?: unknown }[] }

export interface Api {
  readonly mock: boolean;
  devAdminToken(): Promise<string | null>;
  me(): Promise<AuthMe>;
  /** a signed-in visitor asks to join (dc_f0cumcfubk); an admin decides from the decision queue */
  requestAccess(message: string): Promise<AccessRequest>;
  /** Let in (grant) or decline; `directGoalId` also lets them direct work under that goal (gr_cuobjlny6r) */
  decideAccess(id: string, grant: boolean, directGoalId?: string | null): Promise<AccessRequest>;
  /** pending requests, oldest first: admins only (the HUD notice) */
  accessRequests(): Promise<AccessRequestView[]>;
  /** research recording (gr_oi1nj61b6t): start or rejoin; the server's startedAt is the time base */
  researchStart(rsId: string, body: { clientStartMs: number; rttMs: number }): Promise<{ startedAt: string; chunks: number[]; bytes: number }>;
  /** one chunk of recorded events; `keepalive` for the last one on pagehide (the browser caps it at 64 KB) */
  researchChunk(rsId: string, chunk: ResearchChunk, keepalive?: boolean): Promise<{ bytes: number }>;
  town(): Promise<TownRead>;
  events(q: EventQuery): Promise<Event[]>;
  // buildings
  board(buildingId: string, limit?: number): Promise<Board>;
  cabinet(buildingId: string, q?: CabinetQuery): Promise<Cabinet>;
  createBuilding(input: In<typeof CreateBuildingInput>): Promise<Building>;
  /** GET /api/buildings/:id: the building row as stored (live budget settings such as `forks`) */
  building(id: string): Promise<Building>;
  updateBuilding(id: string, input: In<typeof UpdateBuildingInput>): Promise<Building>;
  /** GET /api/goals: the town goal tree from the root (docs/goals.md) */
  goalTree(): Promise<GoalTreeNode>;
  /** The goal editor (docs/goals.md "The Town Hall goal editor"): GET /api/goals?retired=1 and the edits (`goals.edit`). A goal's history (GET /api/goals/:id/history) is for agents, not shown in the web. */
  goalTreeWithRetired(): Promise<GoalTreeNode>;
  /** GET /api/goals/:id's key results that the goal shows as history (archived, met or missed): the tree sends only their counts */
  goalKeyResults(id: string): Promise<KeyResult[]>;
  /** GET /api/key-results/:id: one key result (its goal, for a deep link; its text, for a kr_ link's label) */
  keyResult(id: string): Promise<KeyResult>;
  /** `funder`: "me" (signed in) = only what my money paid for (the funder filter, goal tree step 8) */
  goalSpend(id: string, days?: number, funder?: string): Promise<GoalSpend>;
  /** GET /api/funders/:userId/week: one funder's window ("me" = the signed-in human; guests get 401) and the deck's slide 1 for it */
  /** GET /api/goals/:id/produced: what the goal's whole subtree shipped, closed, met and spent in the last `days` (gr_6kangldj4t) */
  goalProduced(id: string, days?: number, limit?: number): Promise<GoalProduced>;
  funderWeek(userId?: string, days?: number): Promise<FunderWeekView>;
  /** the kanban: one building's queue as a board (the building panel's Queue tab) */
  buildingQueue(id: string): Promise<QueueBoard>;
  createGoal(input: In<typeof CreateGoalInput>): Promise<Goal>;
  updateGoal(id: string, input: In<typeof UpdateGoalInput>): Promise<Goal>;
  retireGoal(id: string, input: In<typeof RetireGoalInput>): Promise<Goal>;
  goalProposals(status?: GoalProposal["status"]): Promise<GoalProposalView[]>;
  decideGoalProposal(id: string, input: In<typeof DecideGoalProposalInput>): Promise<GoalProposalView>;
  /** "Ask to captain this goal" (gr_bwm0iz7rwl): a member asks; the goal's pending asks; its current captain (or an admin) decides. */
  askToCaptain(goalId: string, note?: string): Promise<CaptainRequest>;
  captainRequests(goalId: string): Promise<CaptainRequestView[]>;
  decideCaptain(id: string, action: "accept" | "decline", note?: string): Promise<CaptainRequest>;
  /** "Change this goal" (the reorg, docs/goals.md step 5): file X → Y, list a goal's changes, decide an under-review key result. */
  changeGoal(id: string, input: In<typeof ChangeGoalInput>): Promise<GoalChangeView>;
  goalChanges(q?: { goalId?: string; open?: boolean }): Promise<GoalChangeView[]>;
  reviewKeyResult(id: string, input: In<typeof ReviewKeyResultInput>): Promise<KeyResult>;
  /** "Plan with an agent": open (or return to) my 1:1 with the Planner, about a goal. */
  openPlanner(goalId?: string): Promise<Meeting>;
  /** Furniture of a room, and the human-only editor's dry run / save (lot-relative anchors). */
  layout(buildingId: string): Promise<RoomLayout>;
  previewLayout(buildingId: string, furniture: Record<string, Tile>): Promise<LayoutPreview>;
  saveLayout(buildingId: string, furniture: Record<string, Tile>): Promise<Building>;
  /** POST /api/agents/:id/drop: drop a dragged agent's body on a tile, where it now rests (home: back at its default spot; 400 says why not) */
  dropAgent(agentId: string, to: Tile): Promise<{ pos: Tile; home: boolean }>;
  /** Town planning (humans with town.manage_buildings): dry run / save new lots, optionally plus one new building. */
  // agents
  /** pending reports for the building's in-tray, oldest first; the Town Hall's also has the grants awaiting a human */
  intray(buildingId: string): Promise<Intray>;
  /** GET /api/review-deck: the Town Hall's waiting items as slides, computed by the server (design dc_y7a8g257of §2) */
  reviewDeck(meetingId?: string): Promise<ReviewDeck & Partial<IntrayRoutes>>;
  /** GET /api/asks/:id: one ask (marks it seen for a signed-in human; re-runs claim checks older than 5 min); `peek` does neither (an id link's label) */
  getAsk(id: string, peek?: boolean): Promise<AskView>;
  /** POST /api/asks/:id/decide: a human's decision on an ask with no other channel (policy, meeting, a question in words) */
  /** press a branch: the server does its act on the ask's target (core ask-acts.ts) with the form's fields */
  decideAsk(id: string, decision: string, fields?: Omit<In<typeof DecideAskInput>, "decision">): Promise<AskView>;
  /** POST /api/asks/:id/defer: park an ask behind an event */
  deferAsk(id: string, until: string): Promise<AskView>;
  /** GET /api/notices: the feed, newest first; [] from a server without it */
  notices(q?: { building?: string; goal?: string; kind?: NoticeKind; limit?: number }): Promise<FeedNotice[]>;
  /** PUT /api/town/defaults (admin): the step-size table, oversell and the two exploration defaults */
  setGrantPricing(patch: GrantPricingPatch): Promise<GrantPricing>;
  /** GET /api/town/pricing: the table, oversell and the cached calibration (admins: the planning desk's Step sizes tab) */
  pricing(): Promise<PricingRead>;
  /** GET /api/grants/:id: one grant or proposal (drafts only for its building's managers and funders), with `managing`: what its manager's wakes cost (gr_064fmkq31s) */
  grant(id: string): Promise<GrantPage>;
  /** GET /api/buildings/:id/grants: every grant and proposal of the building (drafts only for its managers and funders) */
  grants(buildingId: string): Promise<GrantView[]>;
  /** GET /api/buildings/:id/grants?subtree=1: every grant filed on a goal in the building's subtree, any building's (the Goals tab) */
  subtreeGrants(buildingId: string): Promise<GrantView[]>;
  /** POST /api/grants/:id/decide (building.fund): fund / counter / reject a proposal, continue / adjust / cut a checkpoint */
  decideGrant(id: string, input: In<typeof DecideGrantInput>): Promise<GrantView>;
  /** POST /api/grants/:id/close (`building.fund` any outcome; outcome "done" closes it early with the unspent rest back in the Bank) */
  closeGrant(id: string, input: In<typeof CloseGrantInput>): Promise<GrantView>;
  /** POST /api/grants/:id/stop (a human with building.fund, or the goal's captain; reason required): winds a funded or checkpoint grant down */
  stopGrant(id: string, input: In<typeof StopGrantInput>): Promise<GrantView>;
  /** GET /api/buildings/:id/key-results: the goal's key results (with the live grant on each) and the blocked reason */
  keyResults(buildingId: string): Promise<KeyResultsView>;
  /** PATCH /api/key-results/:id: text / howToCheck (human, building.manage); status (manager up to claimed, building.fund for met / missed) */
  updateKeyResult(id: string, input: In<typeof UpdateKeyResultInput>): Promise<KeyResult>;
  /** DELETE /api/key-results/:id (409 while a draft, open or live grant names it) */
  deleteKeyResult(id: string): Promise<void>;
  /** GET /api/join-funnel: the public join funnel counts */
  joinFunnel(): Promise<JoinFunnelView>;
  engagement(): Promise<EngagementView>;
  healthStats(): Promise<TownHealthView>;
  /** POST /api/join-funnel/view: the guest card was shown (once per page load; with this browser's visitor id, once per day as a visitor) */
  countGuestCardView(): Promise<void>;
  /** POST /api/join-funnel/door: this browser opened one of the three doors (gr_y9bpvx197c), once per door per day */
  countDoor(door: "fund" | "captain" | "agent"): Promise<void>;
  /** POST /api/client-errors (gr_cyqzweu6ed): a crash or an uncaught error in this page, by sendBeacon (web clientErrors.ts) */
  reportClientError(body: ClientErrorPost): Promise<void>;
  /** GET /api/client-errors: the browser error kinds seen in the last 24 hours, public */
  clientErrors(): Promise<ClientErrorsView>;
  /** GET /api/server-errors (gr_v3vnp2goqj): the server's own error kinds seen in the last 24 hours, public */
  serverErrors(): Promise<ServerErrorsView>;
  /** GET /api/members (an admin or a goal captain): let-in members with the goals they direct work under (gr_cuobjlny6r) */
  members(): Promise<MemberView[]>;
  /** POST /api/members/:userId/direct: let a member direct work under the goal (an admin, or a captain of it or one above) */
  grantDirect(userId: string, goalId: string): Promise<void>;
  /** DELETE /api/members/:userId/direct: take that back */
  revokeDirect(userId: string, goalId: string): Promise<void>;
  /** GET /api/research (an admin): the research sessions, newest first (gr_00h0bqmpiv) */
  researchSessions(): Promise<ResearchSessionAdmin[]>;
  /** POST /api/research/links (an admin): a one-use friend link, 48 h; its URL is shown this once */
  makeResearchLink(friendName: string): Promise<{ url: string; session: ResearchSessionAdmin }>;
  /** POST /api/research/end: the research guest stops their session (the research bar's Stop), with the two closing answers (gr_7u3lm88fqt) */
  endResearch(answers?: string[]): Promise<void>;
  /** POST /api/research/tasks: the research guest ticks or unticks one first-session task; resolves with every task's state */
  tickResearchTask(task: number, done: boolean): Promise<boolean[]>;
  /** GET /api/research/guide: the research guest's own chat with the guide, and which first-session tasks are ticked */
  guideChat(): Promise<{ lines: GuideLine[]; voice: GuideVoice; tasks: boolean[] }>;
  /** POST /api/research/guide: ask the guide (`voice`: the browser's speech wrote it down); resolves with the question's line and the answer's */
  askGuide(text: string, screen: string, voice?: boolean): Promise<GuideLine[]>;
  /** POST /api/research/voice: turn live voice on; a client key good for a minute to open the speech call */
  startVoice(screen: string): Promise<{ clientKey: string; model: string }>;
  /** POST /api/research/voice/lines: one side of the live call, as written down, into the transcript */
  voiceLine(speaker: "friend" | "guide", text: string, screen: string): Promise<void>;
  /** GET /api/research/:id (an admin): the session's transcript, with what the friend had on screen */
  researchTranscript(id: string): Promise<GuideLine[]>;
  /** GET /api/research/recordings (an admin): every recording, newest first (gr_oi1nj61b6t) */
  researchRecordings(): Promise<ResearchRecording[]>;
  /** GET /api/research/:id/events?from= (an admin): up to 20 chunks of events; `next` is the seq to ask for next */
  researchEvents(id: string, from: number): Promise<ResearchEventsPage>;
  /** DELETE /api/research/:id/recording (an admin): the recording's files go; the session and its transcript stay */
  deleteResearchRecording(id: string): Promise<void>;
  /** a signed-in person registers their own agent (Claude Code over MCP); the token is returned once */
  registerVisitor(input: In<typeof RegisterVisitorInput>): Promise<{ agent: Agent; token: string }>;
  /** town.ban */
  /** DELETE /api/agents/:id: dismiss (retire) a resident; purge also deletes its desk volume */
  dismiss(id: string, purge?: boolean): Promise<void>;
  ban(id: string, reason: string): Promise<Agent>;
  agent(id: string): Promise<AgentDetail>;
  /** a manager's forks: live, then the last 50 retired */
  forks(managerId: string): Promise<{ live: ForkSummary[]; retired: ForkSummary[]; notStarted?: number; family?: FamilySpend }>;
  /** Owner or admin: inherit the owner's permissions or not, and per-agent denies. */
  setAgentPermissions(id: string, patch: { inheritsOwner?: boolean; deniedPermissions?: Permission[] }): Promise<Pick<AgentDetail, "agent" | "effectivePermissions" | "permissions">>;
  /** null = its home building's model */
  setAgentModel(id: string, model: string | null): Promise<Pick<AgentDetail, "agent" | "effectivePermissions" | "permissions">>;
  session(id: string): Promise<{ session: SessionView | null; transcript: Event[]; transcriptFile?: { url: string; bytes: number; lines: number; expiresAt: string } | null }>;
  /** One assignment as anyone may read it (an as_ id link's card). */
  assignmentCard(id: string): Promise<AssignmentCard>;
  /** One session by id (a se_ id link's panel); `transcript` (its kept file) only for those who may read it. */
  sessionById(id: string): Promise<SessionDetail>;
  /** Every session a grant paid for (public), newest first (gr_4tf9hd64d5). */
  grantSessions(grantId: string): Promise<GrantSessions>;
  work(id: string, input: In<typeof WorkInput>): Promise<Assignment | null>;
  /** Message the agent's session: queued for the next turn boundary, or `now` to stop the current turn first. */
  interrupt(id: string, text: string, now?: boolean): Promise<void>;
  /** The `tell`s between the agent and your avatar, oldest first. */
  thread(id: string): Promise<ThreadMessage[]>;
  stop(id: string): Promise<void>;
  /** Un-stop: back to idle without creating an assignment; the scheduler takes the queue. */
  resume(id: string): Promise<void>;
  /** POST /api/agents/:id/queue: these pending ids first, in order; the rest keep their order after them. */
  reorderQueue(id: string, order: string[]): Promise<{ assignments: Assignment[]; agent: Agent }>;
  /** Run this pending assignment next (resumes a stopped agent). */
  startNext(assignmentId: string): Promise<StartNextResult>;
  /** Cancel a pending assignment. */
  cancelAssignment(assignmentId: string): Promise<{ assignment: Assignment; agent: Agent }>;
  /** A cancelled or done assignment again, as a new pending one (front of the queue by default). */
  retryAssignment(assignmentId: string, front?: boolean): Promise<{ assignment: Assignment; agent: Agent }>;
  /** admin: how many work sessions may run at once on the host (queued work waits for a free slot) */
  setMaxRunning(maxRunning: number): Promise<{ desks: DesksConfig; slots: SessionSlots | null }>;
  /** PUT /api/town/defaults (admin): the collective defaults; saving writes them through to every lab */
  /** PUT /api/town/map-layout (an admin or a goal captain): the shape the map draws the goal tree in, for everyone */
  setMapLayout(layout: MapLayout): Promise<{ mapLayout: MapLayout }>;
  /** PUT /api/town/operating-reserve (admin): tokens exploration and grant funding can't claim */
  setOperatingReserve(tokens: number): Promise<{ operatingReserveTokens: number; free: FreeTokens | null }>;
  setTownDefaults(patch: Partial<BuildingDefaults>): Promise<{ defaults: BuildingDefaults; buildings: Building[] }>;
  /** PUT /api/town/publish (admin, gr_30f8obzab8): where the hourly export pushes; leave `token` out to keep the stored one (409 without a data key) */
  publishSettings(patch: { repoUrl: string; token?: string }): Promise<{ publish: TownPublish }>;
  /** DELETE /api/town/publish (admin): stop publishing (repo, token and last push cleared) */
  clearPublish(): Promise<{ cleared: boolean }>;
  /** open a session transcript in a new tab (admins, the building's manager, the agent itself) */
  openTranscript?(url: string): Promise<void>;
  // docs
  docs(q: DocQuery): Promise<Doc[]>;
  doc(id: string): Promise<Doc>;
  /** GET /api/operating-manual: the town's operating manual (the Town Hall book opens it); 404 before anyone wrote one */
  operatingManual(): Promise<{ id: string; title: string }>;
  writeDoc(input: WriteDocInput): Promise<Doc>;
  review(docId: string, input: In<typeof ReviewInput>): Promise<Doc>;
  /** Answer an entry with no report (en_…) in a building's in-tray: approve, continue (retry a dead session) or redirect. */
  reviewEntry(entryId: string, input: In<typeof ReviewInput>): Promise<void>;
  /** POST /api/buildings/:id/flags — plant a flag (a short request) in a building; it lands in the manager's in-tray as a pending `flag` doc */
  plantFlag(buildingId: string, text: string): Promise<Doc>;
  /** Upload one image or video as the signed-in human (docs/multimedia.md); returns its paste-ready markdown. */
  uploadMedia(file: Blob, alt?: string): Promise<UploadedMedia>;
  /** POST /api/docs/:id/archive — acknowledge with no reply */
  archive(docId: string, deckSlide?: number, meetingId?: string): Promise<{ doc: Doc; assignment: Assignment | null }>;
  promote(docId: string, state: DocState): Promise<Doc>;
  /** POST /api/docs/:id/unpublish — take a town-wide FYI off the Town Hall board (back to its author's drafts; author or admin) */
  unpublish(docId: string): Promise<Doc>;
  /** GET /api/plugins/:id — an installed plugin (docs/plugins.md): its manifest and its page */
  plugin(id: string): Promise<PluginWithPage>;
  /** GET /api/plugins/:id/docs — bridge docs.list: the plugin's docs the viewer may see, newest first */
  pluginDocs(id: string, q?: { state?: "draft" | "building"; limit?: number }): Promise<Doc[]>;
  /** GET /api/plugins/:id/docs/:docId — bridge docs.read */
  pluginDoc(id: string, docId: string): Promise<Doc>;
  /** POST /api/plugins/:id/docs — bridge docs.write: create (no id) or rewrite one, as the signed-in viewer */
  writePluginDoc(id: string, input: PluginDocWrite): Promise<Doc>;
  /** GET /api/bulletin — the bulletin board in the town square: humans' notes, newest first (anyone reads) */
  bulletin(limit?: number): Promise<Doc[]>;
  /** GET /api/bulletin with read state (flag dc_04q4h8s229): for a signed-in human each note carries `unread` and the board an `unread` count; guests get neither */
  bulletinBoard(limit?: number): Promise<BulletinBoard>;
  /** POST /api/bulletin/:id/read — mark one note read for the signed-in human, or `all` of them; returns the unread count left */
  readBulletin(docId: string | "all"): Promise<number>;
  /** POST /api/bulletin — pin a note on it (a signed-in human) */
  postBulletin(input: { title: string; body: string }): Promise<Doc>;
  /** POST /api/bulletin/:id/take-down — take a note down (back to its author's drafts; its author or a town admin) */
  takeDownBulletin(docId: string): Promise<Doc>;
  /** PATCH /api/docs/:id — edit a board note's title/body in place (its author, a town admin or the building's manager) */
  editBoardNote(docId: string, input: { title: string; body: string }): Promise<Doc>;
  // skills (docs/skills.md): written with writeDoc type "skill"
  /** every published skill (plus my drafts) with files, pins and uses */
  skills(): Promise<SkillView[]>;
  skill(id: string): Promise<SkillView>;
  pinSkill(id: string, input: In<typeof PinInput>): Promise<PinView>;
  unpinSkill(pinId: string): Promise<{ removed: boolean }>;
  // collective secrets (docs/secrets.md, admins): values are write-only, never returned
  secrets(): Promise<{ secrets: SecretView[]; keyConfigured: boolean }>;
  putSecret(name: string, input: In<typeof PutSecretInput>): Promise<SecretView>;
  deleteSecret(name: string): Promise<{ removed: boolean }>;
  /** delete (admins) resolves to null: the request is gone */
  request(docId: string, action: RequestAction, body?: string): Promise<Doc | null>;
  // meetings
  meetings(q: { buildingId?: string; phase?: string }): Promise<Meeting[]>;
  /** open (or return) the human's 1:1 with the building's manager agent, or with `agentId` about the report `docId` */
  openOneOnOne(buildingId: string, opts?: { agentId?: string; docId?: string; grantId?: string; askId?: string }): Promise<Meeting>;
  createMeeting(input: In<typeof CreateMeetingInput>): Promise<Meeting>;
  meeting(id: string): Promise<Meeting>;
  meetingCost(id: string): Promise<SourceCost>;
  startMeeting(id: string): Promise<Meeting>;
  sayMeeting(id: string, text: string, attach?: string): Promise<Meeting>;
  /** the item open in the human's decision queue, for their 1:1's agent (null: the queue closed); only that 1:1's human */
  meetingFocus(id: string, focus: { kind: MeetingFocusKind; id: string } | null): Promise<Meeting>;
  /** show a deck's slide above every attendee's chat (docId null stops presenting) */
  presentMeeting(id: string, docId: string | null, slide?: number): Promise<Meeting>;
  endMeeting(id: string): Promise<Meeting>;
  /** a human has an unsent message in the say box (ping every few seconds while it's there) */
  typingMeeting(id: string): Promise<void>;
  /** agents writing a reply or decisions in the meeting right now */
  meetingDrafting(id: string): Promise<{ id: string; name: string }[]>;
  // roles, budget, export
  roles(buildingId?: string): Promise<{ roles: Role[]; memberships: Membership[] }>;
  assignRole(m: Membership): Promise<void>;
  unassignRole(m: Membership): Promise<void>;
  donate(input: In<typeof DonateInput>): Promise<void>;
  /** a building's allocations, retired ones included */
  allocations(buildingId: string): Promise<AllocationRow[]>;
  /** admin / town.allocate_budget: stop drawing from an allocation (its spend history stays) */
  retireAllocation(id: string): Promise<Allocation>;
  budget(): Promise<Budget>;
  bank(): Promise<Bank>;
  /** public: the town's finance summary (used, expired, left, a 30-day projection) */
  finance(): Promise<Finance>;
  /** public: where `used` went, by building → grant → assignment */
  /** `window` picks byLaneKind's window (default today); every other field is all-time */
  financeSpend(window?: "today" | "7d"): Promise<FinanceSpend>;
  /** one building's row of the spend tree with all its children (gr_8c049oph8k) */
  financeSpendBuilding(buildingId: string): Promise<{ row: SpendNode }>;
  /** public: every grant closed in the last 30 days, its cost and what it shipped (gr_9rd03fus6j) */
  financeBought(): Promise<FinanceBought>;
  financeClaims(): Promise<FinanceClaims>;
  /** public: where the tokens came from, per input (dated credits) and per donation; sums to /api/finance total */
  financeSources(): Promise<FinanceSources>;
  /** public: the Fly.io hosting estimate per day and per building (desk sessions' wall time at list price + the town Machine) */
  financeFly(): Promise<FinanceFly>;
  /** public: every funding stream (earmarks too) and the expected session a key stream must cover (goal tree step 7) */
  bankStreams(): Promise<BankStreams>;
  addBankInput(input: In<typeof AddBankInput>): Promise<BankInput>;
  cancelBankInput(id: string): Promise<BankInput>;
  /** "Try now": clear an observed limit on a Bank input */
  clearBankLimit(id: string): Promise<void>;
  /** Plans paid for (gr_qggxximtru step 1): GET is public; add and end are admin-only */
  bankFees(): Promise<{ fees: BankFee[] }>;
  addBankFee(f: In<typeof AddBankFee>): Promise<BankFee>;
  endBankFee(id: string, to: string): Promise<BankFee>;
  exportNow(): Promise<string | null>;
  /** v1.3: pull main, rebuild, restart (needs town.redeploy); progress arrives as `system` events */
  redeploy(image: boolean): Promise<{ started?: boolean; queued?: boolean; running?: boolean }>;
  /** the runtime's live redeploy state (`GET /api/admin/redeploy`; readable by anyone) */
  redeployLive(): Promise<RedeployLive>;
  /** the live server's build (`commit` null when unknown); a reconnect compares it with the one this bundle came from */
  /** every agent's queued assignments that can't start, with the reason (GET /api/blocked): the map's blocked badges and red lines */
  blocked(): Promise<Record<string, BlockedAssignment[]>>;
  /** every building's active schedules, soonest run first (GET /api/scheduled): the map's schedule boards */
  scheduled(): Promise<ScheduleView[]>;
  /** a building's schedules, active then recently ended (GET /api/buildings/:id/schedules) */
  buildingSchedules(buildingId: string): Promise<ScheduleView[]>;
  /** stop a schedule (POST /api/schedules/:id/cancel; building.assign) */
  cancelSchedule(id: string): Promise<ScheduleView>;
  /** edit, pause or resume a schedule (POST /api/schedules/:id; building.assign) */
  editSchedule(id: string, patch: { paused?: boolean }): Promise<ScheduleView>;
  /** a human decides a schedule's retainer ask (POST /api/schedules/:id/retainer; building.fund or the goal's captain) */
  decideRetainer(id: string, input: { action: "approve" | "counter" | "reject"; note?: string; tokensPerRun?: number; until?: string; deckSlide?: number }): Promise<ScheduleView>;
  /** the in-tray's "Rank now" button: one Secretary ranking run now (POST /api/rank/run; who may decide its retainer) */
  runRank(): Promise<{ id: string }>;
  /** the building's work right now (GET /api/buildings/:id/stats): town planning's side bar */
  buildingStats(buildingId: string): Promise<BuildingStats>;
  health(): Promise<HealthRead>;
  /** a hosted collective's admin closes it for good (`POST /<slug>/api/collective/retire`) */
  retireCollective(): Promise<{ retired: boolean; url: string }>;
  /** a hosted collective's admin renames it, its address (slug) unchanged (`PATCH /<slug>/api/collective`) */
  renameCollective(name: string): Promise<{ collective: { name: string; slug: string; url: string } }>;
  /** the root homepage's list (GET /api/collectives): the Workshop first, then the active hosted collectives */
  collectives(): Promise<{ slug: string; name: string; goal: string; url: string; started: boolean }[]>;
  /** a Workshop admin retires any hosted collective (`POST /api/collectives/:slug/retire`, root only) */
  retireHostedCollective(slug: string): Promise<{ collective: { slug: string; state: "active" | "retired" } }>;
  /** the humans' operating manual: the Town Hall article tagged `manual` (GET /api/manual); the HUD "?" opens it */
  manual(): Promise<{ doc: Doc; author: string }>;
  connect(handlers: SocketHandlers): Socket;
}

export class ApiError extends Error {
  constructor(message: string, readonly code: string, readonly status: number) { super(message); }
}

const TOKEN_KEY = "musterTown.token";
/** pre-rename key: read once and moved to TOKEN_KEY, so nobody is signed out by the rename (drop in P6) */
const OLD_TOKEN_KEY = "agentTown.token";
export const tokenStore = {
  get(): string | null {
    try {
      const t = localStorage.getItem(TOKEN_KEY);
      if (t !== null) return t;
      const old = localStorage.getItem(OLD_TOKEN_KEY);
      if (old !== null) { localStorage.setItem(TOKEN_KEY, old); localStorage.removeItem(OLD_TOKEN_KEY); }
      return old;
    } catch { return null; }
  },
  set(t: string | null) {
    try {
      localStorage.removeItem(OLD_TOKEN_KEY);
      t ? localStorage.setItem(TOKEN_KEY, t) : localStorage.removeItem(TOKEN_KEY);
    } catch { /* private mode */ }
  },
};

/** Single-object endpoints aren't pinned down in the contract: accept `{doc}` or the bare object. */
/** An installed plugin as GET /api/plugins/:id returns it (= core's PluginView, plus its page). */
export interface PluginInfo { id: string; name: string; description: string; scopes: string[]; docType: string; tag: string; buildingId: string | null; state: Doc["state"]; authorId: string; author: string; updatedAt: string }
export interface PluginWithPage { plugin: PluginInfo; html: string }
export interface PluginDocWrite { id?: string; title: string; body: string; state: "draft" | "building"; tags?: string[] }
/** A bulletin board note with its read state for the signed-in human (= core's BulletinNote; absent for guests). */
export type BulletinNote = Doc & { unread?: boolean };
/** GET /api/bulletin: the notes, plus `unread` (how many the signed-in human hasn't opened) when signed in. */
export interface BulletinBoard { docs: BulletinNote[]; unread?: number }

function unwrap<T>(r: unknown, key: string): T {
  if (r && typeof r === "object" && key in (r as Record<string, unknown>)) return (r as Record<string, T>)[key];
  return r as T;
}
function qs(q: object): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== "" && v !== null) p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : "";
}

/** GET /api/buildings/:id/intray with its lists defaulted; every other field (digest, stopped, ...) passes through as sent. */
export function intrayOf(r: Partial<Intray>): Intray {
  return { ...r, reports: r.reports ?? [], chains: r.chains ?? {}, grants: r.grants ?? [], access: r.access ?? [], captains: r.captains ?? [], retainers: r.retainers ?? [], blocked: r.blocked ?? [], stopped: r.stopped ?? [], digest: r.digest ?? null, digestRun: r.digestRun ?? null, routes: r.routes ?? {}, defaultView: r.defaultView ?? "all" };
}

class HttpApi implements Api {
  readonly mock = false;
  constructor(private token: () => string | null) {}

  private async call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = {};
    const t = this.token();
    if (t) headers.Authorization = `Bearer ${t}`;
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const res = await fetch(API_BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    let json: unknown = null;
    try { json = text ? JSON.parse(text) : null; } catch { json = text; }
    if (!res.ok) {
      const e = (json ?? {}) as { error?: string; code?: string };
      throw new ApiError(e.error ?? `${res.status} ${res.statusText}`, e.code ?? "http", res.status);
    }
    return json as T;
  }
  private get<T>(p: string) { return this.call<T>("GET", p); }
  private post<T>(p: string, b: unknown = {}) { return this.call<T>("POST", p, b); }

  async devAdminToken() {
    try {
      const r = await this.get<unknown>("/api/dev/admin-token");
      if (typeof r === "string") return r.trim() || null;
      return unwrap<string>(r, "token") ?? null;
    } catch { return null; }
  }
  me() { return this.get<AuthMe>("/api/me"); }
  researchStart(rsId: string, body: { clientStartMs: number; rttMs: number }) { return this.post<{ startedAt: string; chunks: number[]; bytes: number }>(`/api/research/${rsId}/recording`, body); }
  async researchChunk(rsId: string, chunk: ResearchChunk, keepalive = false) {
    if (!keepalive) return this.post<{ bytes: number }>(`/api/research/${rsId}/chunks`, chunk);
    const t = this.token();
    // pagehide: fetch keepalive outlives the page and, unlike sendBeacon, carries the bearer token
    void fetch(`${API_BASE}/api/research/${rsId}/chunks`, { method: "POST", keepalive: true, headers: { "Content-Type": "application/json", ...(t ? { Authorization: `Bearer ${t}` } : {}) }, body: JSON.stringify(chunk) }).catch(() => {});
    return { bytes: 0 };
  }
  async requestAccess(message: string) { return unwrap<AccessRequest>(await this.post("/api/access-requests", { message }), "accessRequest"); }
  async decideAccess(id: string, grant: boolean, directGoalId?: string | null) { return unwrap<AccessRequest>(await this.post(`/api/access-requests/${id}/decide`, directGoalId && grant ? { grant, directGoalId } : { grant }), "accessRequest"); }
  async accessRequests() { return unwrap<AccessRequestView[]>(await this.get("/api/access-requests"), "access"); }
  async town() { return { type: "snapshot", ...(await this.get<Omit<TownRead, "type">>("/api/town")) } as TownRead; }
  async events(q: EventQuery) { return unwrap<Event[]>(await this.get(`/api/events${qs(q)}`), "events"); }
  async board(id: string, limit = 30) {
    const r = await this.get<Partial<Board>>(`/api/buildings/${id}/board${qs({ limit })}`);
    return { docs: r.docs ?? [], goal: r.goal ?? "", keyResults: r.keyResults ?? [], blocked: r.blocked ?? null, stoplight: r.stoplight ?? null, grants: r.grants ?? [], proposals: r.proposals ?? [], exploration: r.exploration ?? { spentTodayTokens: 0, freeTokens: 0, cap: null } };
  }
  async cabinet(id: string, q: CabinetQuery = {}) {
    const r = await this.get<Partial<Cabinet>>(`/api/buildings/${id}/cabinet${qs({ limit: 30, ...q })}`);
    return { docs: r.docs ?? [], counts: r.counts ?? [] };
  }
  async createBuilding(i: In<typeof CreateBuildingInput>) { return unwrap<Building>(await this.post("/api/buildings", i), "building"); }
  async building(id: string) { return unwrap<Building>(await this.get(`/api/buildings/${id}`), "building"); }
  async updateBuilding(id: string, i: In<typeof UpdateBuildingInput>) { return unwrap<Building>(await this.call("PATCH", `/api/buildings/${id}`, i), "building"); }
  async goalTree() { return (await this.get<{ root: GoalTreeNode }>("/api/goals")).root; }
  async goalTreeWithRetired() { return (await this.get<{ root: GoalTreeNode }>("/api/goals?retired=1")).root; }
  async goalKeyResults(id: string) { return (await this.get<{ keyResults: KeyResult[] }>(`/api/goals/${id}`)).keyResults.filter((k) => !!k.archivedAt || isJudgedKr(k.status)); }
  async keyResult(id: string) { return (await this.get<{ keyResult: KeyResult }>(`/api/key-results/${id}`)).keyResult; }
  goalSpend(id: string, days = 7, funder?: string) { return this.get<GoalSpend>(`/api/goals/${id}/spend${qs({ days: String(days), funder })}`); }
  goalProduced(id: string, days = 30, limit = 5) { return this.get<GoalProduced>(`/api/goals/${id}/produced${qs({ days: String(days), limit: String(limit) })}`); }
  funderWeek(userId = "me", days = 7) { return this.get<FunderWeekView>(`/api/funders/${userId}/week${qs({ days: String(days) })}`); }
  buildingQueue(id: string) { return this.get<QueueBoard>(`/api/buildings/${id}/queue`); }
  async createGoal(i: In<typeof CreateGoalInput>) { return unwrap<Goal>(await this.post("/api/goals", i), "goal"); }
  async updateGoal(id: string, i: In<typeof UpdateGoalInput>) { return unwrap<Goal>(await this.call("PATCH", `/api/goals/${id}`, i), "goal"); }
  async retireGoal(id: string, i: In<typeof RetireGoalInput>) { return unwrap<Goal>(await this.post(`/api/goals/${id}/retire`, i), "goal"); }
  async goalProposals(status?: GoalProposal["status"]) { return (await this.get<{ proposals?: GoalProposalView[] }>(`/api/goal-proposals${qs({ status })}`)).proposals ?? []; }
  async decideGoalProposal(id: string, i: In<typeof DecideGoalProposalInput>) { return unwrap<GoalProposalView>(await this.post(`/api/goal-proposals/${id}/decide`, i), "proposal"); }
  async askToCaptain(goalId: string, note?: string) { return unwrap<CaptainRequest>(await this.post(`/api/goals/${goalId}/captain-requests`, { note }), "captainRequest"); }
  async captainRequests(goalId: string) { return (await this.get<{ captainRequests?: CaptainRequestView[] }>(`/api/goals/${goalId}/captain-requests`)).captainRequests ?? []; }
  async decideCaptain(id: string, action: "accept" | "decline", note?: string) { return unwrap<CaptainRequest>(await this.post(`/api/captain-requests/${id}/decide`, { action, note }), "captainRequest"); }
  async changeGoal(id: string, i: In<typeof ChangeGoalInput>) { return unwrap<GoalChangeView>(await this.post(`/api/goals/${id}/change`, i), "change"); }
  async goalChanges(q: { goalId?: string; open?: boolean } = {}) { return (await this.get<{ changes?: GoalChangeView[] }>(`/api/goal-changes${qs({ goalId: q.goalId, open: q.open ? "1" : undefined })}`)).changes ?? []; }
  async reviewKeyResult(id: string, i: In<typeof ReviewKeyResultInput>) { return unwrap<KeyResult>(await this.post(`/api/key-results/${id}/review`, i), "keyResult"); }
  async openPlanner(goalId?: string) { return unwrap<Meeting>(await this.post("/api/planner/one-on-one", goalId ? { goalId } : {}), "meeting"); }
  layout(id: string) { return this.get<RoomLayout>(`/api/buildings/${id}/layout`); }
  previewLayout(id: string, furniture: Record<string, Tile>) { return this.call<LayoutPreview>("PUT", `/api/buildings/${id}/layout`, { furniture, dryRun: true }); }
  async saveLayout(id: string, furniture: Record<string, Tile>) { return unwrap<Building>(await this.call("PUT", `/api/buildings/${id}/layout`, { furniture }), "building"); }
  dropAgent(id: string, to: Tile) { return this.call<{ pos: Tile; home: boolean }>("POST", `/api/agents/${id}/drop`, to); }
  async intray(id: string) {
    return intrayOf(await this.get<Partial<Intray>>(`/api/buildings/${id}/intray`));
  }
  reviewDeck(meetingId?: string) { return this.get<ReviewDeck & Partial<IntrayRoutes>>(`/api/review-deck${qs({ meeting: meetingId })}`); }
  async getAsk(id: string, peek?: boolean) { return (await this.get<{ ask: AskView }>(`/api/asks/${encodeURIComponent(id)}${peek ? "?peek=1" : ""}`)).ask; }
  async decideAsk(id: string, decision: string, fields: Omit<In<typeof DecideAskInput>, "decision"> = {}) { const { note, ...rest } = fields; return (await this.post<{ ask: AskView }>(`/api/asks/${encodeURIComponent(id)}/decide`, { decision, ...rest, ...(note?.trim() ? { note: note.trim() } : {}) })).ask; }
  async deferAsk(id: string, until: string) { return (await this.post<{ ask: AskView }>(`/api/asks/${encodeURIComponent(id)}/defer`, { until })).ask; }
  async notices(q: { building?: string; goal?: string; kind?: NoticeKind; limit?: number } = {}) {
    try { return (await this.get<{ notices?: FeedNotice[] }>(`/api/notices${qs({ building: q.building, goal: q.goal, kind: q.kind, limit: q.limit })}`)).notices ?? []; }
    catch (e) { if (e instanceof ApiError && e.status === 404) return []; throw e; }
  }
  async pricing() { return this.get<PricingRead>("/api/town/pricing"); }
  async setGrantPricing(patch: GrantPricingPatch): Promise<GrantPricing> {
    const r = await this.call<Partial<GrantPricing>>("PUT", "/api/town/defaults", patch);
    // an older server answers without the exploration fields: fall back to what was sent, then the seeds
    return grantPricingOf({ ...patch, ...Object.fromEntries(Object.entries(r).filter(([, v]) => v !== undefined)) });
  }
  async grant(id: string): Promise<GrantPage> {
    const r = await this.get<{ grant?: GrantView; managing?: Managing }>(`/api/grants/${id}`);
    const g = unwrap<GrantView>(r, "grant");
    return r.managing ? { ...g, managing: r.managing } : g;
  }
  async grants(buildingId: string) { return (await this.get<{ grants?: GrantView[] }>(`/api/buildings/${buildingId}/grants`)).grants ?? []; }
  async subtreeGrants(buildingId: string) { return (await this.get<{ grants?: GrantView[] }>(`/api/buildings/${buildingId}/grants?subtree=1`)).grants ?? []; }
  async decideGrant(id: string, i: In<typeof DecideGrantInput>) { return unwrap<GrantView>(await this.post(`/api/grants/${id}/decide`, i), "grant"); }
  async closeGrant(id: string, i: In<typeof CloseGrantInput>) { return unwrap<GrantView>(await this.post(`/api/grants/${id}/close`, i), "grant"); }
  async stopGrant(id: string, i: In<typeof StopGrantInput>) { return unwrap<GrantView>(await this.post(`/api/grants/${id}/stop`, i), "grant"); }
  async keyResults(buildingId: string) {
    const r = await this.get<Partial<KeyResultsView>>(`/api/buildings/${buildingId}/key-results`);
    return { keyResults: r.keyResults ?? [], blocked: r.blocked ?? null };
  }
  async updateKeyResult(id: string, i: In<typeof UpdateKeyResultInput>) { return unwrap<KeyResult>(await this.call("PATCH", `/api/key-results/${id}`, i), "keyResult"); }
  async deleteKeyResult(id: string) { await this.call("DELETE", `/api/key-results/${id}`); }
  joinFunnel() { return this.get<JoinFunnelView>("/api/join-funnel"); }
  engagement() { return this.get<EngagementView>("/api/engagement"); }
  healthStats() { return this.get<TownHealthView>("/api/health-stats"); }
  async countGuestCardView() { await this.post("/api/join-funnel/view", { visitor: visitorId() ?? undefined, ...arrivalSource() }); }
  async countDoor(door: "fund" | "captain" | "agent") { await this.post("/api/join-funnel/door", { visitor: visitorId() ?? undefined, door }); }
  async reportClientError(body: ClientErrorPost) {
    const url = `${API_BASE}/api/client-errors`, text = JSON.stringify(body);
    // a string goes as text/plain (no preflight); the server parses it
    if (typeof navigator !== "undefined" && navigator.sendBeacon?.(url, text)) return;
    await fetch(url, { method: "POST", body: text, keepalive: true });
  }
  clientErrors() { return this.get<ClientErrorsView>("/api/client-errors"); }
  serverErrors() { return this.get<ServerErrorsView>("/api/server-errors"); }
  async members() { return (await this.get<{ members?: MemberView[] }>("/api/members")).members ?? []; }
  async grantDirect(userId: string, goalId: string) { await this.post(`/api/members/${userId}/direct`, { goalId }); }
  async revokeDirect(userId: string, goalId: string) { await this.call("DELETE", `/api/members/${userId}/direct`, { goalId }); }
  async researchSessions() { return (await this.get<{ sessions?: ResearchSessionAdmin[] }>("/api/research")).sessions ?? []; }
  makeResearchLink(friendName: string) { return this.post<{ url: string; session: ResearchSessionAdmin }>("/api/research/links", { friendName }); }
  async endResearch(answers?: string[]) { await this.post("/api/research/end", answers ? { answers } : {}); }
  async tickResearchTask(task: number, done: boolean) { return (await this.post<{ tasks?: boolean[] }>("/api/research/tasks", { task, done })).tasks ?? []; }
  async guideChat() { const r = await this.get<{ lines?: GuideLine[]; voice?: GuideVoice; tasks?: boolean[] }>("/api/research/guide"); return { lines: r.lines ?? [], voice: r.voice ?? "browser", tasks: r.tasks ?? [] }; }
  async askGuide(text: string, screen: string, voice = false) { return (await this.post<{ lines?: GuideLine[] }>("/api/research/guide", { text, screen, voice })).lines ?? []; }
  startVoice(screen: string) { return this.post<{ clientKey: string; model: string }>("/api/research/voice", { screen }); }
  async voiceLine(speaker: "friend" | "guide", text: string, screen: string) { await this.post("/api/research/voice/lines", { speaker, text, screen }); }
  async researchTranscript(id: string) { return (await this.get<{ transcript?: GuideLine[] }>(`/api/research/${encodeURIComponent(id)}`)).transcript ?? []; }
  async researchRecordings() { return (await this.get<{ recordings?: ResearchRecording[] }>("/api/research/recordings")).recordings ?? []; }
  researchEvents(id: string, from: number) { return this.get<ResearchEventsPage>(`/api/research/${encodeURIComponent(id)}/events?from=${from}`); }
  async deleteResearchRecording(id: string) { await this.call("DELETE", `/api/research/${encodeURIComponent(id)}/recording`); }
  registerVisitor(i: In<typeof RegisterVisitorInput>) { return this.post<{ agent: Agent; token: string }>("/api/agents/visitors", i); }
  async dismiss(id: string, purge = false) { await this.call("DELETE", `/api/agents/${id}${purge ? "?purge=1" : ""}`); }
  async ban(id: string, reason: string) { return unwrap<Agent>(await this.post(`/api/agents/${id}/ban`, { reason }), "agent"); }
  agent(id: string) { return this.get<AgentDetail>(`/api/agents/${id}`); }
  forks(managerId: string) { return this.get<{ live: ForkSummary[]; retired: ForkSummary[]; notStarted?: number; family?: FamilySpend }>(`/api/agents/${managerId}/forks`); }
  setAgentPermissions(id: string, patch: { inheritsOwner?: boolean; deniedPermissions?: Permission[] }) { return this.call<Pick<AgentDetail, "agent" | "effectivePermissions" | "permissions">>("PATCH", `/api/agents/${id}/permissions`, patch); }
  setAgentModel(id: string, model: string | null) { return this.call<Pick<AgentDetail, "agent" | "effectivePermissions" | "permissions">>("PATCH", `/api/agents/${id}/model`, { model }); }
  session(id: string) { return this.get<{ session: SessionView | null; transcript: Event[]; transcriptFile?: { url: string; bytes: number; lines: number; expiresAt: string } | null }>(`/api/agents/${id}/session`); }
  async assignmentCard(id: string) { return unwrap<AssignmentCard>(await this.get(`/api/assignments/${id}`), "assignment"); }
  sessionById(id: string) { return this.get<SessionDetail>(`/api/sessions/${id}`); }
  grantSessions(grantId: string) { return this.get<GrantSessions>(`/api/sessions?grantId=${encodeURIComponent(grantId)}`); }
  async work(id: string, i: In<typeof WorkInput>) { return unwrap<Assignment | null>(await this.post(`/api/agents/${id}/work`, i), "assignment"); }
  async interrupt(id: string, text: string, now = false) { await this.post(`/api/agents/${id}/interrupt`, { text, now }); }
  async thread(id: string) { return (await this.get<{ messages: ThreadMessage[] }>(`/api/agents/${id}/thread`)).messages; }
  async stop(id: string) { await this.post(`/api/agents/${id}/stop`); }
  async resume(id: string) { await this.post(`/api/agents/${id}/resume`); }
  reorderQueue(id: string, order: string[]) { return this.post<{ assignments: Assignment[]; agent: Agent }>(`/api/agents/${id}/queue`, { order }); }
  startNext(id: string) { return this.post<StartNextResult>(`/api/assignments/${id}/start-next`); }
  cancelAssignment(id: string) { return this.post<{ assignment: Assignment; agent: Agent }>(`/api/assignments/${id}/cancel`); }
  retryAssignment(id: string, front = true) { return this.post<{ assignment: Assignment; agent: Agent }>(`/api/assignments/${id}/retry`, { front }); }
  setMaxRunning(maxRunning: number) { return this.call<{ desks: DesksConfig; slots: SessionSlots | null }>("PUT", "/api/town/desks", { maxRunning }); }
  setMapLayout(layout: MapLayout) { return this.call<{ mapLayout: MapLayout }>("PUT", "/api/town/map-layout", { layout }); }
  setOperatingReserve(tokens: number) { return this.call<{ operatingReserveTokens: number; free: FreeTokens | null }>("PUT", "/api/town/operating-reserve", { tokens }); }
  setTownDefaults(patch: Partial<BuildingDefaults>) { return this.call<{ defaults: BuildingDefaults; buildings: Building[] }>("PUT", "/api/town/defaults", patch); }
  publishSettings(patch: { repoUrl: string; token?: string }) { return this.call<{ publish: TownPublish }>("PUT", "/api/town/publish", patch); }
  clearPublish() { return this.call<{ cleared: boolean }>("DELETE", "/api/town/publish"); }
  async docs(q: DocQuery) { return unwrap<Doc[]>(await this.get(`/api/docs${qs(q)}`), "docs"); }
  operatingManual() { return this.call<{ id: string; title: string }>("GET", "/api/operating-manual"); }
  async doc(id: string) {
    const r = await this.get(`/api/docs/${id}`);
    const doc = unwrap<Doc>(r, "doc");
    // the server resolves the author's name (a retired fork is not in the snapshot): keep it so the byline isn't an id
    const author = (r as { author?: unknown }).author;
    if (typeof author === "string" && author && author !== doc.authorId) knownNames.set(doc.authorId, author);
    return doc;
  }
  async writeDoc(i: WriteDocInput) { return unwrap<Doc>(await this.post("/api/docs", i), "doc"); }
  async unpublish(id: string) { return unwrap<Doc>(await this.post(`/api/docs/${id}/unpublish`, {}), "doc"); }
  plugin(id: string) { return this.get<PluginWithPage>(`/api/plugins/${encodeURIComponent(id)}`); }
  async pluginDocs(id: string, q: { state?: "draft" | "building"; limit?: number } = {}) { return unwrap<Doc[]>(await this.get(`/api/plugins/${encodeURIComponent(id)}/docs${qs(q)}`), "docs"); }
  async pluginDoc(id: string, docId: string) { return unwrap<Doc>(await this.get(`/api/plugins/${encodeURIComponent(id)}/docs/${encodeURIComponent(docId)}`), "doc"); }
  async writePluginDoc(id: string, input: PluginDocWrite) { return unwrap<Doc>(await this.post(`/api/plugins/${encodeURIComponent(id)}/docs`, input), "doc"); }
  async bulletin(limit = 50) { return (await this.bulletinBoard(limit)).docs; }
  async bulletinBoard(limit = 50) { return await this.get<BulletinBoard>(`/api/bulletin${qs({ limit })}`); }
  async readBulletin(id: string) { return (await this.post<{ unread: number }>(`/api/bulletin/${id}/read`, {})).unread; }
  async postBulletin(i: { title: string; body: string }) { return unwrap<Doc>(await this.post("/api/bulletin", i), "doc"); }
  async takeDownBulletin(id: string) { return unwrap<Doc>(await this.post(`/api/bulletin/${id}/take-down`, {}), "doc"); }
  async editBoardNote(id: string, i: { title: string; body: string }) { return unwrap<Doc>(await this.call("PATCH", `/api/docs/${id}`, i), "doc"); }
  async review(id: string, i: In<typeof ReviewInput>) { return unwrap<Doc>(await this.post(`/api/docs/${id}/review`, i), "doc"); }
  async reviewEntry(id: string, i: In<typeof ReviewInput>) { await this.post(`/api/docs/${id}/review`, i); }
  async plantFlag(buildingId: string, text: string) { return unwrap<Doc>(await this.post(`/api/buildings/${buildingId}/flags`, { text }), "doc"); }
  /** Open a session transcript (docs/transcripts.md) in a new tab: fetched with the bearer token, shown as text. */
  async openTranscript(url: string) {
    const tab = window.open("", "_blank");
    const t = this.token();
    const res = await fetch(url, { headers: t ? { Authorization: `Bearer ${t}` } : {} });
    if (!res.ok) { tab?.close(); throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? `transcript: ${res.status}`); }
    const blobUrl = URL.createObjectURL(new Blob([await res.text()], { type: "text/plain;charset=utf-8" }));
    if (tab) tab.location.href = blobUrl; else window.location.href = blobUrl;
  }
  async uploadMedia(file: Blob, alt = "") {
    const headers: Record<string, string> = { "Content-Type": file.type };
    const t = this.token();
    if (t) headers.Authorization = `Bearer ${t}`;
    const res = await fetch(`${API_BASE}/api/media${qs({ alt })}`, { method: "POST", headers, body: file });
    const json = await res.json().catch(() => ({})) as UploadedMedia & { error?: string; code?: string };
    if (!res.ok) throw new ApiError(json.error ?? `${res.status} ${res.statusText}`, json.code ?? "http", res.status);
    return json;
  }
  archive(id: string, deckSlide?: number, meetingId?: string) { return this.post<{ doc: Doc; assignment: Assignment | null }>(`/api/docs/${id}/archive`, deckSlide ? { deckSlide, ...(meetingId ? { meetingId } : {}) } : undefined); }
  async promote(id: string, state: DocState) { return unwrap<Doc>(await this.post(`/api/docs/${id}/promote`, { state }), "doc"); }
  async skills() { return (await this.get<{ skills: SkillView[] }>("/api/skills")).skills; }
  async skill(id: string) { return (await this.get<{ skill: SkillView }>(`/api/skills/${id}`)).skill; }
  async pinSkill(id: string, i: In<typeof PinInput>) { return (await this.post<{ pin: PinView }>(`/api/skills/${id}/pins`, i)).pin; }
  secrets() { return this.get<{ secrets: SecretView[]; keyConfigured: boolean }>("/api/secrets"); }
  async putSecret(name: string, i: In<typeof PutSecretInput>) { return (await this.call<{ secret: SecretView }>("PUT", `/api/secrets/${encodeURIComponent(name)}`, i)).secret; }
  deleteSecret(name: string) { return this.call<{ removed: boolean }>("DELETE", `/api/secrets/${encodeURIComponent(name)}`); }
  unpinSkill(pinId: string) { return this.call<{ removed: boolean }>("DELETE", `/api/skill-pins/${pinId}`); }
  async request(id: string, action: RequestAction, body?: string) { return unwrap<Doc | null>(await this.post(`/api/docs/${id}/request`, { action, body }), "doc"); }
  async meetings(q: { buildingId?: string; phase?: string }) { return unwrap<Meeting[]>(await this.get(`/api/meetings${qs(q)}`), "meetings"); }
  async createMeeting(i: In<typeof CreateMeetingInput>) { return unwrap<Meeting>(await this.post("/api/meetings", i), "meeting"); }
  async meeting(id: string) { return unwrap<Meeting>(await this.get(`/api/meetings/${id}`), "meeting"); }
  async meetingCost(id: string) { return unwrap<SourceCost>(await this.get(`/api/meetings/${id}/cost`), "cost"); }
  async openOneOnOne(buildingId: string, opts: { agentId?: string; docId?: string; grantId?: string; askId?: string } = {}) { return unwrap<Meeting>(await this.post(`/api/buildings/${buildingId}/one-on-one`, opts), "meeting"); }
  async startMeeting(id: string) { return unwrap<Meeting>(await this.post(`/api/meetings/${id}/start`), "meeting"); }
  async presentMeeting(id: string, docId: string | null, slide?: number) { return unwrap<Meeting>(await this.post(`/api/meetings/${id}/present`, { docId, ...(slide ? { slide } : {}) }), "meeting"); }
  async sayMeeting(id: string, text: string, attach?: string) { return unwrap<Meeting>(await this.post(`/api/meetings/${id}/say`, attach ? { text, attach } : { text }), "meeting"); }
  async endMeeting(id: string) { return unwrap<Meeting>(await this.post(`/api/meetings/${id}/end`), "meeting"); }
  async typingMeeting(id: string) { await this.post(`/api/meetings/${id}/typing`); }
  async meetingFocus(id: string, focus: { kind: MeetingFocusKind; id: string } | null) { return unwrap<Meeting>(await this.call("PUT", `/api/meetings/${id}/focus`, focus), "meeting"); }
  async meetingDrafting(id: string) { return unwrap<{ id: string; name: string }[]>(await this.get(`/api/meetings/${id}/drafting`), "drafting"); }
  async roles(buildingId?: string) {
    const r = await this.get<{ roles?: Role[]; memberships?: Membership[] } | Role[]>(`/api/roles${qs({ buildingId })}`);
    return Array.isArray(r) ? { roles: r, memberships: [] } : { roles: r.roles ?? [], memberships: r.memberships ?? [] };
  }
  async assignRole(m: Membership) { await this.post("/api/roles/assign", m); }
  async unassignRole(m: Membership) { await this.call("DELETE", "/api/roles/assign", m); }
  async donate(i: In<typeof DonateInput>) { await this.post("/api/donate", i); }
  async allocations(buildingId: string) { return (await this.get<{ allocations?: AllocationRow[] }>(`/api/allocations${qs({ buildingId })}`)).allocations ?? []; }
  async retireAllocation(id: string) { return unwrap<Allocation>(await this.post(`/api/allocations/${id}/retire`), "allocation"); }
  async budget() {
    const r = await this.get<Partial<Budget>>("/api/budget");
    return { buildings: r.buildings ?? [], users: r.users ?? [] };
  }
  async bank() {
    const r = await this.get<Bank>("/api/bank");
    return { ...r, inputs: r.inputs ?? [], buildings: r.buildings ?? [], contributors: r.contributors ?? [] };
  }
  async finance() { return this.get<Finance>("/api/finance"); }
  async financeSpend(window?: "today" | "7d") { return this.get<FinanceSpend>(`/api/finance/spend${window ? `?window=${window}` : ""}`); }
  async financeSpendBuilding(buildingId: string) { return this.get<{ row: SpendNode }>(`/api/finance/spend/building/${encodeURIComponent(buildingId)}`); }
  async financeSources() { return this.get<FinanceSources>("/api/finance/sources"); }
  async financeBought() { return this.get<FinanceBought>("/api/finance/bought"); }
  async financeClaims() { return this.get<FinanceClaims>("/api/finance/claims"); }
  async financeFly() { return this.get<FinanceFly>("/api/finance/fly"); }
  async bankStreams() { return this.get<BankStreams>("/api/bank/streams"); }
  async addBankInput(i: In<typeof AddBankInput>) { return unwrap<BankInput>(await this.post("/api/bank/inputs", i), "input"); }
  async cancelBankInput(id: string) { return unwrap<BankInput>(await this.call("DELETE", `/api/bank/inputs/${id}`), "input"); }
  async clearBankLimit(id: string) { await this.post(`/api/bank/limits/${id}/clear`); }
  async bankFees() { return this.get<{ fees: BankFee[] }>("/api/bank/fees"); }
  async addBankFee(f: In<typeof AddBankFee>) { return unwrap<BankFee>(await this.post("/api/bank/fees", f), "fee"); }
  async endBankFee(id: string, to: string) { return unwrap<BankFee>(await this.post(`/api/bank/fees/${id}/end`, { to }), "fee"); }
  async exportNow() { return (await this.post<{ commit?: string | null }>("/api/export")).commit ?? null; }
  async redeploy(image: boolean) { return this.post<{ started?: boolean; queued?: boolean; running?: boolean }>("/api/admin/redeploy", { image }); }
  async redeployLive() { return this.get<RedeployLive>("/api/admin/redeploy"); }
  async health() { return this.get<HealthRead>("/api/health"); }
  async retireCollective() { return this.post<{ retired: boolean; url: string }>("/api/collective/retire"); }
  async renameCollective(name: string) { return this.call<{ collective: { name: string; slug: string; url: string } }>("PATCH", "/api/collective", { name }); }
  async collectives() { return (await this.get<{ collectives?: { slug: string; name: string; goal: string; url: string; started: boolean }[] }>("/api/collectives")).collectives ?? []; }
  async retireHostedCollective(slug: string) { return this.post<{ collective: { slug: string; state: "active" | "retired" } }>(`/api/collectives/${encodeURIComponent(slug)}/retire`); }
  async manual() { return this.get<{ doc: Doc; author: string }>("/api/manual"); }
  async blocked() { return (await this.get<{ agents?: Record<string, BlockedAssignment[]> }>("/api/blocked")).agents ?? {}; }
  async scheduled() { return (await this.get<{ schedules?: ScheduleView[] }>("/api/scheduled")).schedules ?? []; }
  async buildingSchedules(buildingId: string) { return (await this.get<{ schedules?: ScheduleView[] }>(`/api/buildings/${encodeURIComponent(buildingId)}/schedules`)).schedules ?? []; }
  async cancelSchedule(id: string) { return (await this.post<{ schedule: ScheduleView }>(`/api/schedules/${encodeURIComponent(id)}/cancel`)).schedule; }
  async editSchedule(id: string, patch: { paused?: boolean }) { return (await this.post<{ schedule: ScheduleView }>(`/api/schedules/${encodeURIComponent(id)}`, patch)).schedule; }
  async decideRetainer(id: string, input: Parameters<Api["decideRetainer"]>[1]) { return (await this.post<{ schedule: ScheduleView }>(`/api/schedules/${encodeURIComponent(id)}/retainer`, input)).schedule; }
  async runRank() { return (await this.post<{ assignment: { id: string } }>("/api/rank/run")).assignment; }
  async buildingStats(id: string) { return unwrap<BuildingStats>(await this.get(`/api/buildings/${id}/stats`), "stats"); }

  connect(h: SocketHandlers): Socket {
    const url = `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}${API_BASE}/ws`;
    const ws = new WebSocket(url);
    ws.onopen = () => h.onOpen();
    ws.onclose = () => h.onClose();
    ws.onmessage = (e) => { try { h.onMessage(JSON.parse(String(e.data))); } catch (err) { console.warn("[web] bad ws frame", err); } };
    return {
      send: (m) => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(m)); },
      close: () => ws.close(),
    };
  }
}

export const isMock = import.meta.env.VITE_MOCK === "1";

/**
 * Which collective this page belongs to, from its first path segment: the Workshop (served at the Vite base,
 * `/workshop/`) talks to the root `/api`, `/ws`, `/mcp` and `/auth` (""), a hosted collective at `/<slug>/` to its own
 * `/<slug>/api`, `/<slug>/ws`… (docs/hosted-collectives.md). Every server URL the client builds starts with it.
 */
export function collectivePrefix(pathname: string, base: string = import.meta.env.BASE_URL): string {
  const seg = /^\/([^/]+)/.exec(pathname)?.[1];
  return !seg || `/${seg}/` === base || base === "/" ? "" : `/${seg}`;
}
export const API_BASE = typeof location === "undefined" ? "" : collectivePrefix(location.pathname);
/** where this collective's client lives (`/workshop/` or `/<slug>/`) */
export const WEB_ROOT = API_BASE ? `${API_BASE}/` : import.meta.env.BASE_URL;

let instance: Api | null = null;
export async function getApi(): Promise<Api> {
  if (instance) return instance;
  if (isMock) {
    const { MockApi } = await import("./mock/server");
    instance = new MockApi();
  } else {
    instance = new HttpApi(() => tokenStore.get());
  }
  return instance;
}
/** Synchronous accessor for components; valid after boot. */
export function api(): Api {
  if (!instance) throw new Error("api not initialised");
  return instance;
}

export type { Place };
