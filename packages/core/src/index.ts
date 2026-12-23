/**
 * @muster-town/core — SQLite-backed world: store, layout/pathfinding/tick, verbs, permissions,
 * budgets, events, git export, v0 import, seed. No framework imports.
 */
export { World, repoKey, type HostHooks, type MainCi, type PrChecks, type SnapshotMessage } from "./world.ts";
export { AppError, forbidden, notFound, badRequest, isAppError, type ErrorCode } from "./errors.ts";
export { openDb, migrate, integrityCheck, sealCopy, type DB } from "./db.ts";
export { Table, whereOf, type ObjSchema, type SqlFragment, type TableOptions } from "./table.ts";
export { Memberships, Tokens, Users, BankInputs, TownMeta, hashToken, type Repos, type TokenRow, type TokenKind } from "./store.ts";
export { EventLog, type NewEvent, type EventQuery, type EventType } from "./events.ts";
export { Permissions, holderOf, isAgent, townRoleId, buildingRoleId, type Holder, type BuildingRoleName, type TownRoleName } from "./permissions.ts";
export { Budget, PLACEHOLDER_LABEL, startOfLocalDay, type ChargeResult, type BudgetSummary, type Funding } from "./budget.ts";
export { previousUtcDay } from "./drift.ts";
export { reconcileFunding, reconciled, RECONCILED_MARKER, type ReconcileResult } from "./reconcile.ts";
export { Skills, parseSkillMd, type SkillMd } from "./skills.ts";
export { pinnedPagesBlock } from "./pins.ts";
export { forkStatus, liveForkStatuses, ToolResults, resultLine, inputLine, type ForkStatus, type ForkStatusCall } from "./forkstatus.ts";
export { RESEARCH_CHUNK_MAX_BYTES } from "./research-recordings.ts";
export { Transcripts, TRANSCRIPT_DEFAULT_DAYS, TRANSCRIPT_MAX_BYTES, TRANSCRIPT_MAX_UPLOAD, brotli, type TranscriptInfo } from "./transcripts.ts";
export { Media, MEDIA_MAX_BYTES, MEDIA_DAILY_BYTES, MEDIA_TYPES, mediaUrl, type MediaInfo } from "./media.ts";
export { Secrets, REPO_TOKEN_SECRET, PUBLISH_TOKEN_SECRET, dataKeyFrom, encryptSecret, decryptSecret } from "./secrets.ts";
export { Goals, TREE_FUNDING_TTL_MS, type ArchivedKrCounts, type GoalNode, type GoalProposalView, type PublicGoalNode } from "./goals.ts";
export { Streams } from "./streams.ts";
export { funderWeek, funderWeights } from "./funders.ts";
export { Reorgs, REORG_PREP_MS, PLANNER_TITLE, PLANNER_UNPAID } from "./goal-changes.ts";
export { Grants, CHECKPOINTS, type ExplorationBudget, type DirectedBudget, type GrantBoard, type GoalKeyResult, type BlockedBuilding } from "./grants.ts";
export { Availability, classifyFailure, inForce, limitEnds, limitText, type CredentialFailure } from "./availability.ts";
export { BANK_ACCOUNTING, Bank, FinanceReads, HOSTED_KEY_ONLY_HOLD, NO_KEY_HOLD, NO_TOKEN_HOLD, NoCredential, TOKEN_PRICES, type Credential, BANK_MODEL, adjustedOfUsage, bankModelOf, booked, sessionTokens, sliceBooked, type Booked, adjustedOutputTokens, listCostUsd, sessionView, tokenPrices, tokenWeights, type BankContributor, type BankSummary } from "./bank.ts";
export { MODEL_ESTIMATE_SYSTEM, modelEstimatePrompt, parseModelEstimate, stepCalibration } from "./grant-estimate.ts";
export { bankTokensUsd, cents, dailyInflowOf, financeSummary, sessionListUsd, townFinance, FINANCE_BURN_DAYS, FINANCE_PROJECTION_DAYS, type FinanceInputs, type FinanceSession, type FinanceSummary, type FinanceUsd, type OverdrawnBreakdown } from "./finance.ts";
export { goalSpend, worldGoalSpend, type GoalSpendInputs } from "./goal-spend.ts";
export { buildingBoard, goalBoard, queueLane, QUEUE_DONE_MS } from "./kanban.ts";
export { queueMainFix, type RedCommit } from "./main-fix.ts";
export { linkPostmortem, postmortemBuilding, postmortemNote, postmortemTag, queuePostmortem } from "./postmortems.ts";
export { intrayRoutes } from "./intray-routes.ts";
export { bankConvertedAt, countersSince, directedBySource, sourceCost, type SourceCost, DIRECTED_SOURCE_IDENTITY, type DirectedBySource, type DirectedSourceRow, type DirectedAsker, financeSpend, grantTitle, spendBuildingRow, spendTopRows, spendGrants, spendOutcome, GRANTS_IDENTITY, ledgerBookedBeforeConversion, notFundedUsage, townSpend, NO_ASSIGNMENT, NO_BUILDING, NO_GRANT, NOT_FUNDED, OFF_STEP, STEPS_IDENTITY, stepPriced, type SpendStep, NOT_FUNDED_MATCH_MS, NOT_FUNDED_SPLIT_REASON, NOT_FUNDED_UNATTRIBUTED, SPEND_IDENTITY, UNATTRIBUTED, WEIGHT_MISMATCH, type FinanceSpend, type NotFundedBuilding, type SpendInputs, type SpendKind, type SpendNode, type SpendGrants, type SpendOutcome, type KrCounts } from "./finance-spend.ts";
export { financeDaily, FINANCE_DAILY_DAYS, type FinanceDaily, type FinanceDailyCheck, type FinanceDailyInputs, type FinanceDailyRow } from "./finance-daily.ts";
export { spendByLaneKind, laneKindRow, LANE_KIND_WINDOWS, type LaneKindWindow, type SpendByLaneKind } from "./finance-lane-kind.ts";
export { managerWakes } from "./finance-manager-wakes.ts";
export { managerShares, managerActs, townManagerShares, jobManaging, type ManagerShares, type ManagingLine } from "./finance-manager-shares.ts";
export { financeSplit, SPLIT_GROUPS, SPLIT_LANES, type FinanceSplit, type SplitLane, type SplitWindow } from "./finance-split.ts";
export { financeLimits, limitsCheck, windowLimits, townExploreCap, LIMITS_IDENTITY, LIMITS_NOTE, type DayLimits, type WindowLimits, type LimitsCheck, type FinanceLimitsInputs } from "./finance-limits.ts";
export { financeUtilization, utilizationAgainstDaily, UTILIZATION_IDENTITY, type FinanceUtilization, type UtilizationWindow } from "./finance-utilization.ts";
export { financeSources, townSources, DELETED_INPUT, SOURCES_IDENTITY, type FinanceSources, type SourceCredit, type SourceDonation, type SourceInput, type SourcesInputs } from "./finance-sources.ts";
export { cashCheck, financeCash, CASH_FLY_DAYS, CASH_IDENTITY, CASH_WINDOW_DAYS, type CashCheck, type CashInputs, type FinanceCash } from "./finance-cash.ts";
export { financeFly, flyRate, townFly, DESK_MACHINE_DEFAULTS, FLY_IDENTITY, FLY_NOT_COUNTED, FLY_PRICES, TOWN_MACHINE, type FinanceFly, type FlyBuilding, type FlyDay, type FlyDayBuilding, type FlyInputs, type FlyOptions, type FlyRate } from "./finance-fly.ts";
export { townClaims, claimsTotals, CLAIM_KINDS, CLAIMS_IDENTITY, type ClaimKind, type ClaimRow, type FinanceClaims } from "./finance-claims.ts";
export { financeBought, spendTokensByGrant, BOUGHT_DAYS, BOUGHT_IDENTITY, type BoughtBy, type BoughtInputs, type BoughtRow, type FinanceBought } from "./finance-bought.ts";
export { csvCell, ledgerCheck, ledgerCreditRows, ledgerSessionRows, toCsv, townLedgerInputs, CREDIT_COLUMNS, LEDGER_AGENTS_LISTED, LEDGER_DIFF_IDENTITY, LEDGER_EXACT_FROM, LEDGER_IDENTITY, SESSION_COLUMNS, type LedgerAgentDiff, type LedgerCheck, type LedgerInputs, type LedgerRow, type LedgerSession } from "./finance-ledger.ts";
export { deskPreset, deskSizeFor, DESK_FALLBACK_SIZE, type DeskBill, type DeskSize } from "./desk-bill.ts";
export { desksAt, desksTotalAt, desksUnder, exploreCapAt, exploreCapsOnPath, exploreRuleAt, exploreSpentToday, freeTokens, freeTokensAll, goalFunding, grantsInFlightAt, grantsInFlightHeld, grantsInFlightUnder, bindingGrantsInFlight } from "./free-tokens.ts";
export { EXPLORE_CEILING_SHARE, EXPLORE_MAX_GAP_MS, EXPLORE_MIN_GAP_MS, assignmentSpent, emptyExplorations, exploreBlock, exploreGapMs, exploreResetAt, exploreOrder, exploreTick, reservationLeft, type SubTimer } from "./explore.ts";
export { JOURNAL_MAX_LINES, JOURNAL_SEED_DAYS, JOURNAL_TITLE, ensureJournal, ensureJournals, journalLine, reportReason } from "./exploration-journal.ts";
export { SESSION_CIRCUIT_BREAKER, circuitBreakerTick, type CircuitCut } from "./circuit-breaker.ts";
export { Ops, type Actor, type ThreadMessage } from "./ops.ts";
export { createBuilding, STARTER_MANAGER_MODEL, updateBuilding, syncManagerRoles, createResident, registerVisitor, ensureAvatar, createUser, updateFurniture, followRelayout } from "./entities.ts";
export { RESIDENT_NAMES, suggestResidentName } from "./names.ts";
export { forkManager, retireFork, nextForkN, forkModels, checkForkModel, forkableQueue, freeDesks, liveForks, chainDesk, deskSlotRow, deskSlotRows, setDeskSlot, forkDeskSlot, type DeskSlotRow, forkSummary, forksOf, familySpend, type FamilySpend, reportChain, reportChains, requestForkStop, stopOverdueForks, STOP_FORK_TIMEOUT_MS, type ForkSummary, type ReportChain } from "./forks.ts";
export { decisionKey, decisionWakes, keyResultEntry, mentionKey, mentionWake, relayKey, relayWake, RELAY_MAX_AGE_MS, RELAY_MAX_HOPS, requestAnswerKey, requestAnswerWake } from "./wakes.ts";
export { chainTip, checkWaits, describeWait, validateWait, waitMet } from "./waits.ts";
export { blockedBy, buildingStats, waitsOnTime, townBlocked } from "./blockers.ts";
export { attachablePages, buildingSchedules, cancelSchedule, createSchedule, describeRepeat, editSchedule, endSchedule, fireSchedules, nextOccurrence, scheduleTaker, townSchedules, DEFAULT_SCHEDULE_DAYS, MAX_SCHEDULE_DAYS } from "./schedules.ts";
export { Presence, STAMP_EVERY_MS, OFFLINE_AFTER_MS, PRESENCE_TICK_MS, OFFER_TTL_MS, type TouchResult } from "./presence.ts";
export { upsertGithubUser, type GithubProfile, type GithubUpsertResult } from "./github-users.ts";
export { countBlogRead, countHookView, countFunnel, countSignIn, SIGN_IN_FAILS, type SignInFail, countFunnelDecision, countVisitor, countVisitorFrom, funnelSource, isAutomatedClient, MAX_SOURCES_PER_DAY, type BlogReadRow, type HookViewRow, type FunnelSourceRow, type SourceStep, joinFunnel, sumFunnels, DOORS, HOME_STEPS, FUNNEL_DAYS, FUNNEL_STEPS, type DoorStep, type HomeStep, type FunnelStep, type FunnelCounts, type FunnelDay, type JoinFunnel } from "./join-funnel.ts";
export { clientErrorOf, clientErrors, recordClientError, recordServerError, reportServerError, serverErrorOf, serverErrors, setServerErrorWorld } from "./client-errors.ts";
export { addVoiceLine, beginGuideTurn, beginVoice, endGuideTurn, GUIDE_MAX_CHARS, guideChatOf, researchTranscript, VOICE_KEY_SECRET, VOICE_MAX_STARTS, VOICE_MODEL, voiceNote, voiceSession, type TranscriptLine } from "./research-guide.ts";
export { CLOSING_ANSWER_MAX_CHARS, endWithAnswers, tasksDone, tickTask } from "./research-tasks.ts";
export { answerResearch, canMintResearchLink, mintResearchLink, openResearchLink, researchSession, researchSessionOf, researchSessions, REFUSED as RESEARCH_REFUSED, RESEARCH_LINK_HOURS, RESEARCH_TEST_MINTER, type ResearchSessionRow, type ResearchSessionView } from "./research.ts";
export { engagement } from "./engagement.ts";
export { healthOf, healthLine, grantHolds, townHealth, isoWeekStart, PAPERWORK_MAX, HIT_MIN, type TownHealth, type HealthLine, type HealthInputs, type GrantHold, type QuietLine } from "./health.ts";
export { QUIET_MS, quietGrants, quietTick, type QuietGrant } from "./quiet-grants.ts";
export { requestAccess, decideAccess, pendingAccessRequests, pendingAccessCount, accessContext, accessRequestOf, canInteract, countMemberAct, parseAccessMessage, ASK_AGAIN_MS } from "./access.ts";
export { requestCaptain, decideCaptain, canDecideCaptain, pendingCaptainRequests, pendingCaptainCount } from "./captain.ts";
export { resetOwnAccount } from "./reset.ts";
export { decideRetainer, scheduleView } from "./retainers.ts";
export { migrateRoles, type MigrateRolesResult } from "./migrate-roles.ts";
export {
  applyDecision, createAssignment, createDoc, updateDoc, extractProposal, summarizeDoc, canSeeDoc, sendMessage,
  setAssignmentStatus, pendingQueue, nextPending, nextStartable, buildingQueue, moveToFront, intrayOf, intrayCount, intrayCounts, townHallIntray, grantsAwaitingDecision,
  managerAgentOf, forkableManagerOf, isForkingManager, moveManagerRowsToBuildingQueue, decisionQueue, queueLabel, intrayWorker, isEntry, isTownHallItem, managerQueue, type QueueItem, requirePendingReport, plantFlag, pickUpFlag, flagPlaceId, type DocSummary,
} from "./domain.ts";
export { archiveReport, type ArchiveResult } from "./archive.ts";
export { extractMentions, notifyMentions, type MentionContext } from "./mentions.ts";
export { canDirect, canGrantDirect, defaultDirectGoal, directGrantsOf, grantDirect, revokeDirect, membersView, type DirectGrant, type MemberView } from "./direct.ts";
export { focusBlock, focusTarget, setMeetingFocus } from "./meeting-focus.ts";
export { createMeeting, createOneOnOne, setMeetingPhase, meetingSpeak, noteOneOnOneWorking, clearOneOnOneWorking, meetingNotice, noticeAgentMeetings, SYSTEM_SPEAKER, meetingDecide, endMeeting, type MeetingBy, humanTyping, agentsDrafting, defaultAttendees, defaultFacilitator, previousMeeting, agendaText, bringsLine, decisionOutcomes, decisionTarget, type DecisionOutcome, presentSlide, currentSlide, deckSlides, slideLine, recordSlideDecision, type CurrentSlide } from "./meetings.ts";
export { makeVerbs, verbImpls, type Verbs, type VerbResult } from "./verbs/index.ts";
export type { VerbIn, VerbRawIn } from "./verbs/types.ts";
export { HEARING_RANGE, nearbyAgents } from "./verbs/social.ts";
export { installedPlugins, listPluginDocs, pluginView, readPluginDoc, requirePlugin, writePluginDoc, type PluginView, type PluginWrite } from "./plugins.ts";
export { parsePlugin, PLUGIN_SCOPES, type PluginManifest } from "./plugin-manifest.ts";
export { bulletinNotes, bulletinNotesFor, bulletinUnreadCount, markBulletinRead, postBulletin, takeDownBulletin, type BulletinNote } from "./bulletin.ts";
export { searchDocs, ftsQuery, boardDocs, boardWithTownDocs, townBoardDocs, canPostTownBoard, unpublishTownFyi, canEditBoardNote, editBoardNote, cabinetDocs, cabinetCounts } from "./verbs/docs.ts";
export { exportWorld, exportDoneEvent, importExport, docExportPath, maskTokens, type ExportResult, type PublishTarget } from "./export.ts";
export { importV0, type ImportV0Options, type ImportV0Result } from "./import-v0.ts";
export { seedDefaults, seedManual, findManual, MANUAL_TAG, originUrl, HOUSE_BUDGET_TOKENS, HOUSE_LABEL, type SeedOptions, type SeedResult } from "./seed.ts";
export * as prompts from "./prompts.ts";
export * from "./prompts.ts";
export * from "./memory.ts";
export {
  computeLayout, labSize, tileAt, TOWN_HALL_ID, TOWN_HALL_SIZE, MAX_HEADCOUNT, MOD_SEATS, TOWN_HALL_FIXTURES, TOWN_HALL_RESTS,
  type Grid, type DeskSlot, type LayoutResult,
} from "./world/layout.ts";
export { defaultSide, deriveRoads, doorOf, doorstepOf, type Roads, type Side } from "./world/road.ts";
export { treeLayout, type TreeLayout, type TreeGoal, type TreeBuilding, type Plaza } from "./world/tree.ts";
export { findPath, isWalkable, nearestWalkable } from "./world/path.ts";
export { piecesFor, validateLayout, resolveFurniture, movedOnly, type Piece, type Furniture, type LayoutError } from "./world/furniture.ts";
export { WorldMap } from "./world/map.ts";
export { Movement, WALK_TILES_PER_SEC, WALK_TIMEOUT_MS } from "./world/movement.ts";
export { Emitter, newId, newToken, nowIso, chebyshev, slugify, parseFrontmatter, stringifyFrontmatter, extractSection, firstLine } from "./util.ts";
export { reviewDeck, presentedReviewDeck, decisionWaiters, grantHistoryLine } from "./review-deck.ts";
export { rankRunView, pressRank } from "./secretary.ts";
export { goalNoticeWhere, listNotices } from "./notices.ts";
export { goalProduced } from "./goal-produced.ts";
export { stamp, utcDate, fromNow, whenFor, waitedFor, clockLine, guessedTimes, guessedTimesWarning } from "./time.ts";
export { parseMeminfo, readMeminfo, type MemInfo } from "./meminfo.ts";
export { actOrigin } from "./origin.ts";
export { stayReason, TALK_MS, walkHome, walkIdleHome } from "./home.ts";
export { BUST_TURN_RATE, CACHE_MISS_SHARE, cacheMissCheck, checkCacheMiss, MIN_SESSIONS, MIN_TURNS, sessionBust, storedTurns, turnUsage, type Turn } from "./cache-miss.ts";
export { tickMemo, withTickMemo } from "./tick-memo.ts";
// legible delegation steps 3-4: asks, what each human has seen, claim checks, the shared SSRF guard
export { canDecideAsk, decideAsk, deferAsk, openAsks } from "./asks.ts";
export { actOf, actOnAsk } from "./ask-acts.ts";
export { answerEntry, appendEntry, bookEntryTokens, entryOf, fileDeadSession, jobThread, openManagerEntries, type Entry } from "./jobs.ts";
export { answer, asksSomething, type Answer, type EntryFacts } from "./answer.ts";
export { namesLiveCheck, statusAtClose } from "./kr-evidence.ts";
export { markSeen } from "./seen.ts";
// legible delegation steps 9-10: the measures, the Planner's calibration schedule, the town dictionary
export { legibleMeasures } from "./measures.ts";
export { ensureCalibrationSchedule } from "./planner.ts";
export { ensureDictionary } from "./dictionary.ts";
export { operatingManualDoc } from "./operating-manual.ts";
export { claimsStale, runClaimChecks } from "./ask-checks.ts";
export { blockedAddress, safeGet, type Fetcher } from "./net-guard.ts";
export { FinanceCache, FINANCE_CACHE_TTL_MS } from "./finance-cache.ts";
