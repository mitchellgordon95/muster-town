import { AppError, townRoleId, type World } from "@muster-town/core";
import type { Agent, Building, DeskActivityInput, RedeployResult, Session, TokenCounts, User } from "@muster-town/schema";
import type { FastifyRequest } from "fastify";
import type { ZodTypeAny, z } from "zod";
import type { BackupJob } from "./backup/index.ts";
import type { Directory } from "./directory/index.ts";
import type { Hub } from "./hub.ts";
import type { CapacityProbe } from "./capacity.ts";
import type { LoadMonitor } from "./load.ts";
import type { Monitor } from "./monitor.ts";
import type { DeployWatch } from "./deploy-watch.ts";

/** Hooks the in-process runtime exposes to the server (`startRuntime` returns this). */
/** where the web client is served (Vite `base`); `/` is the collectives homepage (`home.ts`) */
export const WEB_BASE = "/workshop/";

export interface RuntimeHooks {
  /** Deliver `text` as the next user message of the agent's in-process session. `false` = none (the server queues it). */
  interrupt(agentId: string, text: string, from?: string, now?: boolean): Promise<unknown> | unknown;
  /** A desk reported activity: append `agent.tool`/`agent.thought`/`agent.activity` events (payload.sessionId). */
  onDeskActivity?(agentId: string, input: DeskActivityInput): Promise<unknown> | unknown;
  /** End a work session (desk session-end): dead-session entry, status, charge. Idempotent. */
  finishWorkSession?(sessionId: string, outcome: { tokens?: number; counts?: TokenCounts; byModel?: Record<string, TokenCounts>; costUsd?: number; turns?: number; sdkSessionId?: string | null; finalText?: string | null; error?: string | null; reportSubmitted?: boolean; fundingUsed?: NonNullable<Session["funding"]>; fallback?: boolean; wallMs?: number; cpuMs?: number; stealMs?: number }): Promise<Session>;
  /** A desk polled control for its session: an adopted session (kept running through a redeploy restart) is alive. */
  deskSeen?(agentId: string, sessionId: string): void;
  /** An agent was dismissed (core already retired it): abort its session, `docker rm -f` its desk (volume kept unless purge). */
  onAgentRetired?(agentId: string, opts?: { purge?: boolean }): Promise<unknown> | unknown;
  /** A building was made with no name typed: name it with one cheap-model call (flag dc_42c9cjbzls); resolves with it as it ends up. */
  nameBuilding?(buildingId: string): Promise<Building>;
  /** A research guest asked the guide (gr_00h0bqmpiv step 2): the cheap model's answer, or why not; never throws. */
  askGuide?(call: { system: string; prompt: string }): Promise<{ text: string; error: string | null }>;
  /** A meeting moved to `discussing` via REST: run the facilitator. */
  onMeetingStart?(meetingId: string): Promise<unknown> | unknown;
  /** v1.3: pull main, reinstall, rebuild, restart (exit 75) in the background. A request while one runs joins it (`{ queued: true }`). */
  redeploy?(o: { image: boolean; requestedBy: string }): Promise<RedeployResult> | RedeployResult;
  /** An agent was stopped via REST: abort its running session, if any. */
  stop?(): Promise<unknown> | unknown;
  /** Shut down timers/sessions. */
  close?(): Promise<unknown> | unknown;
  /** One scheduler pass (a hosted runtime has no timer: the host's TickRotation calls this). */
  tickOnce?(): Promise<unknown>;
  /** The last tick's phase timings and the last tick over 500 ms (post-mortem 2026-10-31 item 7): `GET /api/health` `load.tick`. */
  tickStats?(): { last: TickStat | null; slow: TickStat | null };
}

/** One runtime tick's timings (runtime `TickTiming`): total ms of its synchronous phases, the slowest phase, each phase's ms. */
export interface TickStat { at: string; ms: number; phase: string | null; phaseMs: number; phases: Record<string, number>; sub?: Record<string, number> }

/** Who made the request. */
export type Auth =
  | { kind: "user"; user: User }
  | { kind: "agent"; agent: Agent };

declare module "fastify" {
  interface FastifyInstance {
    world: World;
    runtime: RuntimeHooks | null;
    dev: boolean;
    /** event-loop lag, RSS and open WebSocket clients, for `GET /api/health` */
    load: LoadMonitor;
    /** the off-site backup job (null in tests and without one): `GET /api/health` `backup` */
    backup: BackupJob | null;
    /** a drill town (MUSTER_TOWN_RUNTIME=off, throwaway.ts): no runtime, backup restore-only; `GET /api/health` `throwaway: true` */
    throwaway: boolean;
    /** the in-process monitor (null in tests and hosted collectives): `GET /api/health` `monitor`, `POST /api/admin/monitor/test` */
    monitor: Monitor | null;
    /** live vs the deploy branch's tip on GitHub (deploy-watch.ts); null when not watched */
    deployWatch: DeployWatch | null;
    /** the hosted collectives (root app only; null in a hosted collective's app and without a hub) */
    hub: Hub | null;
    /** the self-hosted towns directory (root app where MUSTER_TOWN_DIRECTORY is on; else null): `GET /api/health` `directory` */
    directory: Directory | null;
    /** a hosted collective's export dir (null: env MUSTER_TOWN_EXPORT) */
    exportDir: string | null;
    /** `GET /api/health`: refresh period of its database-backed figures (0 = per request) */
    healthRefreshMs: number;
    /** GET /api/health `capacity` (capacity.ts; root app only, null in a hosted collective's app) */
    capacity: CapacityProbe | null;
  }
  interface FastifyRequest {
    auth: Auth | null;
  }
}

export function bearer(header: string | undefined): string | null {
  if (!header) return null;
  const m = /^Bearer\s+(.+)$/i.exec(header.trim());
  return m ? m[1].trim() : null;
}

/** Resolve a bearer token to a user or agent (null if missing/unknown). */
export function resolveToken(world: World, token: string | null): Auth | null {
  if (!token) return null;
  const row = world.tokens.resolve(token);
  if (!row) return null;
  if (row.kind === "user") {
    const user = world.users.get(row.id);
    return user ? { kind: "user", user } : null;
  }
  const agent = world.agents.get(row.id);
  return agent ? { kind: "agent", agent } : null;
}

export function requireAuth(req: FastifyRequest): Auth {
  if (!req.auth) throw new AppError("unauthorized", "Missing or invalid bearer token.");
  return req.auth;
}

export function requireUser(req: FastifyRequest): User {
  const a = requireAuth(req);
  if (a.kind !== "user") throw new AppError("forbidden", "This endpoint needs a user token, not an agent token.");
  return a.user;
}

/**
 * The funder filter (goal tree step 8): whose money a request asks about. "me" = the signed-in human; another user id
 * needs a sign-in too (a human or an agent; the Bank's streams are public, but guests see nothing new).
 */
export function funderOf(req: FastifyRequest, id: string): string {
  if (id === "me") return requireUser(req).id;
  requireAuth(req);
  return id;
}

/** The agent that acts for this request: a user's avatar (permissions resolve to the user), or the agent itself. */
export function actorOf(world: World, req: FastifyRequest): Agent {
  const a = requireAuth(req);
  return a.kind === "user" ? world.ops.ensureAvatar(a.user.id) : world.agents.require(a.agent.id, "agent");
}

/** The signed-in viewer as an agent (a human's avatar), or undefined when anonymous: reads that differ per viewer but need no sign-in. */
export function viewerOf(world: World, req: FastifyRequest): Agent | undefined {
  const a = req.auth;
  if (!a) return undefined;
  return a.kind === "user" ? world.ops.ensureAvatar(a.user.id) : world.agents.get(a.agent.id) ?? undefined;
}

/** Holder id used for draft visibility ("" for anonymous). */
export function viewerId(req: FastifyRequest): string {
  const a = req.auth;
  if (!a) return "";
  return a.kind === "user" ? a.user.id : a.agent.id;
}

/** Parse with a schema; failures become 400 `{error, code: "bad_request"}`. */
export function parse<S extends ZodTypeAny>(schema: S, value: unknown): z.output<S> {
  const r = schema.safeParse(value ?? {});
  if (!r.success) {
    const msg = r.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ");
    throw new AppError("bad_request", `Invalid input: ${msg}`);
  }
  return r.data;
}

/**
 * Who may interact (dc_f0cumcfubk): the user a request acts for (a user token, a human avatar, a bring-your-own
 * visitor agent), or null for residents and service agents, which the gate leaves alone.
 */
export function interactingUser(world: World, auth: Auth | null): string | null {
  if (!auth) return null;
  if (auth.kind === "user") return auth.user.id;
  const a = auth.agent;
  return (a.kind === "human" || a.kind === "visitor") && a.ownerUserId ? a.ownerUserId : null;
}

/** Writes a signed-in visitor may make before an admin lets them in. */
export const INTERACT_ALLOWLIST = new Set(["POST /auth/logout", "POST /api/auth/github/device", "POST /api/access-requests",
  // Start a collective (docs/hosted-collectives.md step 3): a stranger signed in with GitHub, before anyone lets them in
  "POST /api/collectives",
  // the self-hosted towns directory (design dc_d6chojzl2a): no account, no approval
  "POST /api/directory/register", "POST /api/directory/verify",
  // the join funnel's guest-card view count (gr_fibsfwr4tz step 3): it is the card a visitor sees; the homepage's visitor count (gr_zoo2cf2zpp)
  "POST /api/join-funnel/view", "POST /api/join-funnel/home",
  // the three doors (gr_y9bpvx197c): counting which door a visitor took; asking to captain a goal is open to anyone signed in
  "POST /api/join-funnel/door", "POST /api/goals/:id/captain-requests",
  // marking a bulletin board note read (flag dc_04q4h8s229) is reading, not taking part
  "POST /api/bulletin/:id/read",
  // a browser error report (gr_cyqzweu6ed): the page telling the town it crashed is not taking part
  "POST /api/client-errors",
  // a research guest (gr_00h0bqmpiv) answers the consent screen and stops the session: a visitor, never let in
  "POST /research/agree", "POST /research/decline", "POST /api/research/end",
  // and asks the guide (step 2): a question, never a change to the town
  "POST /api/research/guide",
  // and ticks a first-session task (gr_7u3lm88fqt): a note in their own transcript, never a change to the town
  "POST /api/research/tasks",
  // and talks to it aloud (step 3): starting the call and its words, never a change to the town
  "POST /api/research/voice", "POST /api/research/voice/lines",
  // the self-service role reset (dc_ia2hybtuax): putting yourself back to a visitor is never taking part
  "POST /api/me/reset",
  // a research friend's recording (gr_oi1nj61b6t): the route itself takes only the consented friend, let in or not
  "POST /api/research/:id/recording", "POST /api/research/:id/chunks",
  // minting a research link: core canMintResearchLink takes only an admin or the town's test account (never let in:
  // it is a stranger by design), so the gate is the route's own (Mitchell's e2e permission, dc_rezri99ptw)
  "POST /api/research/links"]);
export const ASK_FIRST = "Ask for access first: you can watch and read, but taking part needs an admin to let you in (Ask to join on the guest card).";

export function adminToken(world: World): string | null {
  const m = world.memberships.forRole(townRoleId("admin")).find((x) => x.holderKind === "user");
  return m ? world.tokens.getOrCreate("user", m.holderId) : null;
}

export type Params = { id: string };
