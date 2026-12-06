import { AppError, badRequest, openManagerEntries, LANE_KIND_WINDOWS, type LaneKindWindow, BANK_ACCOUNTING, BANK_MODEL, deskPreset, deskSizeFor, type World, buildingStats, accessContext, canDirect, accessRequestOf, defaultDirectGoal, directGrantsOf, grantDirect, membersView, revokeDirect, boardWithTownDocs, canInteract, decideAccess, resetOwnAccount, pendingAccessRequests, deskSlotRows, requestAccess, townManagerShares, spendTopRows, spendBuildingRow, sessionView, sessionListUsd, cents, setDeskSlot, cabinetCounts, cabinetDocs, reportChains, reviewDeck, presentedReviewDeck, intrayRoutes, funderWeek, rankRunView, listNotices, stepCalibration, legibleMeasures, operatingManualDoc, researchSessionOf, townClaims } from "@muster-town/core";
import { funderSlide, AccessDecisionInput, DirectGrantInput, AccessRequestInput, AddBankFee, AddBankInput, EndBankFee, CreateBuildingInput, DesksPatch, MapLayout, PutPublishInput, SiteVerificationInput, TownDefaultsPatch, DocType, DonateInput, LayoutInput, Membership, PlantFlagInput, RedeployInput, UpdateBuildingInput, apiKeyProblem, grantPricingOf, townEnv, REVIEW_DECK_ID, type AccessRequest, type AuthMe, type RedeployLive } from "@muster-town/schema";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { brotliDecompressSync } from "node:zlib";
import { z } from "zod";
import { HealthCache } from "../health-cache.ts";
import { actorOf, adminToken, funderOf, parse, requireAuth, requireUser, viewerOf, type Params } from "../context.ts";

const EventsQuery = z.object({
  since: z.coerce.number().int().nonnegative().optional(),
  agentId: z.string().optional(),
  buildingId: z.string().optional(),
  /** only system events whose payload.alert is this (e.g. `cache-miss`): the HUD reads the day's alerts that scrolled out of its last 300 events */
  alert: z.string().min(1).max(40).optional(),
  /** only events at or after this ISO time */
  from: z.string().datetime().optional(),
  limit: z.coerce.number().int().positive().max(1000).default(100),
});
const SessionsQuery = z.object({ agentId: z.string().optional(), grantId: z.string().optional(), limit: z.coerce.number().int().positive().max(200).default(50) });
const FunderQuery = z.object({ days: z.coerce.number().int().min(1).max(90).default(7) });
const LimitQuery = z.object({ limit: z.coerce.number().int().positive().max(200).default(30) });
const CabinetQuery = LimitQuery.extend({ type: DocType.optional(), authorId: z.string().optional() });
/** A desk slot's sandbox (Machine or container) and home volume names (manager forks step 7, volume adoption). */
const DeskSlotPut = z.object({ sandboxName: z.string().trim().min(1).max(80), volumeName: z.string().trim().min(1).max(80) });

const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
/** From this machine and not relayed: a reverse proxy or tunnel also connects from loopback, but adds forwarding headers. */
function isLocalDirect(req: FastifyRequest): boolean {
  const h = req.headers;
  return LOOPBACK.has(req.socket.remoteAddress ?? "") && !h["x-forwarded-for"] && !h.forwarded && !h["x-real-ip"] && !h["cf-connecting-ip"];
}

/** Town snapshot, auth info, events, buildings, roles, budget, bank, export, redeploy. */
export async function townRoutes(app: FastifyInstance) {
  const world = app.world;

  /**
   * `commit`: the git sha the running server started from (null without a runtime); `git merge-base --is-ancestor <sha> <commit>` says
   * whether a change is live. `load` (read-only): `lagMs` p99 event-loop delay over the last 10 s window, `rssMb`, `wsClients` open now,
   * `tick` `{last, slow}`: the runtime's last tick and last tick over 500 ms, `{at, ms, phase, phaseMs, phases}` (null without a runtime).
   * `backup` (read-only): the off-site copy's `{lastAt, bytes, dest, error}`; null until the bucket and key are set
   * (deploy/README.md "Backups"). Never the key or the bucket credentials. `monitor` (read-only, null without one):
   * `{lastSampleAt, alerts: [{key, level, since, value}]}` (monitor.ts; the VPS pinger reads the red ones). `pinger` (null without a monitor): `{lastSeenAt, state: ok | stale | none, staleAfterMin}`, the outside pinger's last probe (monitor.ts PingerWatch). `deploy` (root app with MUSTER_TOWN_DEPLOY_BRANCH, else null): `{branch,
   * state: current | behind | docs-only | unknown, live, prodTip, behindCommits, behindSince, checkedAt, error}` (deploy-watch.ts). `directory` (root app, only where the
   * directory is on): `{verified, listed, pending, lastTickAt}` (directory/index.ts). `desks` (gr_uhh6u39vv9 step 3): `{backend, size,
   * billCapUsd, billTodayUsd, billPct, overCap, day}`, today's (UTC) desk bill at Fly list prices against the town-wide cap.
   * `throwaway: true` only on a drill town (MUSTER_TOWN_RUNTIME=off, throwaway.ts): `runtime` false, `backup.mode` "restore-only".
   * `budgets`, `backup`, `desks`, `directory` and `funding` come from the database: with `healthRefreshMs` (main.ts, 5 s) they are
   * cached and `figuresAt` is when they were computed; so is `capacity` (root app, capacity.ts): `{at, wsClients: {now, ceiling},
   * tick: {p95Ms, slowMs, samples}, db: {mb, volumeGb}, restarts24h, restartsByCause24h, lastBoot}` against docs/scaling.md "How to check headroom live"; the route itself never touches SQLite (503 post-mortem follow-up A).
   */
  // answers from memory: the database-backed figures are recomputed on a timer (health-cache.ts), so a slow or locked
  // database never makes the Fly check or the pinger time out; `figuresAt` says how old they are
  const figures = new HealthCache(() => {
    // what steps really cost per size, last 30 days (grant-estimate.ts): computed here on the timer, never on a request
    const cal = stepCalibration(world);
    return {
    // goal-directed budgets: exploration (held only with no free tokens or at a goal's cap) and directed (a human asked; metered, never held) today
    budgets: world.grantDesk.laneBudgets(), backup: app.backup?.snapshot() ?? null, desks: desksHealth(world), export: exportHealth(world),
    // legible delegation step 9: the §9 counts (core measures.ts), the Planner's calibration reads them too
    legible: legibleMeasures(world, new Date(), cal),
    stepCalibration: cal,
    // the self-hosted towns directory (root app where it's on): {verified, listed, pending, lastTickAt}
    ...(app.directory ? { directory: app.directory.view() } : {}),
    // a hosted collective: its own key or none (its agents are held), never the host's funding
    // live headroom against docs/scaling.md's triggers (gr_n0p3ast5pp step 3): root app only
    ...(app.capacity ? { capacity: app.capacity.compute() } : {}),
    ...(world.host.hosted ? { funding: world.bank.liveApiKeyInput() ? "api-key" : "none", founder: world.founderProgress(), started: world.hasRun() } : {}),
    };
  }, app.healthRefreshMs, (e) => app.log.warn(`[health] figures refresh failed: ${e instanceof Error ? e.message : String(e)}`));
  app.addHook("onClose", async () => figures.close());

  // the operating manual (1:1 mt_t65exni4et): public, like the library it sits in; /skill.md links it
  app.get("/api/operating-manual", async () => {
    const d = operatingManualDoc(world);
    if (!d) throw new AppError("not_found", "This town has no operating manual yet: a Town Hall doc tagged operating-manual.");
    return { id: d.id, title: d.title, updatedAt: d.updatedAt, author: world.nameOf(d.authorId), body: d.body };
  });

  app.get("/api/health", async () => {
    const { figures: f, at } = figures.get();
    const { budgets, backup, desks, ...rest } = f;
    return { ok: true, runtime: !!app.runtime, commit: world.host.commit ?? null, startedAt: world.host.startedAt ?? null, time: new Date().toISOString(), accounting: BANK_ACCOUNTING, accountingModel: BANK_MODEL, load: { ...app.load.snapshot(), tick: app.runtime?.tickStats?.() ?? null },
      budgets, backup, monitor: app.monitor?.view() ?? null, pinger: app.monitor?.pinger.view() ?? null, deploy: app.deployWatch?.view() ?? null, desks, main: mainHealth(world),
      // the root app (the Workshop) only: how many hosted collectives this process serves at /<slug>/
      ...(app.hub ? { hosted: { count: app.hub.count } } : {}),
      // a drill town (MUSTER_TOWN_RUNTIME=off): no runtime, backup restore-only
      ...(app.throwaway ? { throwaway: true } : {}),
      ...rest, figuresAt: at };
  });

  // the outside pinger's liveness for an outside monitor (gr_7tl5as3s0a, UptimeRobot): 503 when it has been quiet 15 min,
  // or when it is unseen since a restart while the monitor still holds its red alert; 200 otherwise (ok, or none on a fresh boot)
  app.get("/api/health/pinger", async (_req, reply) => {
    if (!app.monitor) return reply.code(404).send({ error: "Not found: this server runs no monitor.", code: "not_found" });
    const v = app.monitor.pinger.view();
    const alert = app.monitor.view().alerts.find((a) => a.key === "pinger") ?? null;
    const stale = v.state === "stale" || (v.state === "none" && alert != null);
    return reply.code(stale ? 503 : 200).header("cache-control", "no-store").send({ ok: !stale, ...v, alert: alert ? { level: alert.level, since: alert.since } : null });
  });

  if (app.dev) {
    // only to a browser on this machine talking to the server directly: never through a proxy or tunnel
    app.get("/api/dev/admin-token", async (req) => {
      if (!isLocalDirect(req)) throw new AppError("forbidden", "The dev admin token is only served to direct loopback requests.");
      const token = adminToken(world);
      if (!token) throw new AppError("not_found", "No admin user yet (town not seeded).");
      return { token };
    });
  }

  // public and polled: the snapshot only. The calibration and the §9 measures are on /api/health (cached) and, for the
  // planning desk's Step sizes tab, GET /api/town/pricing
  app.get("/api/town", async () => {
    const { type: _type, ...snap } = world.snapshot();
    return snap;
  });

  // the planning desk's Step sizes tab (an admin): the table, oversell, and the cached calibration beside them
  app.get("/api/town/pricing", async (req) => {
    const user = requireUser(req);
    world.permissions.requireAdmin({ kind: "user", id: user.id }, "Only an admin reads the step-size pricing here.");
    const { figures: f, at } = figures.get();
    return { ...grantPricingOf(world.town.get()), stepCalibration: f.stepCalibration, figuresAt: at };
  });

  app.get("/api/me", async (req): Promise<AuthMe> => {
    const user = requireUser(req);
    const holder = { kind: "user" as const, id: user.id };
    return {
      user,
      roles: world.permissions.rolesOf(holder),
      avatarAgentId: world.ops.ensureAvatar(user.id).id,
      isAdmin: world.permissions.isAdmin(holder),
      canRedeploy: world.permissions.can(holder, "town.redeploy"),
      canInteract: canInteract(world, user.id),
      accessRequest: accessView(world, accessRequestOf(world, user.id)),
      direct: directGoals(user.id),
      directDefaultGoalId: defaultDirectGoal(world, holder),
      captainOf: world.buildings.all().filter((b) => world.goalTree.captainsBuilding(holder, b.id)).map((b) => b.id),
      researchSession: researchSessionOf(world, user.id),
      directBuildingIds: world.buildings.where("kind != 'town-hall'", [], "ORDER BY createdAt, rowid").filter((b) => canDirect(world, holder, b.id)).map((b) => b.id),
    };
  });

  /** The goals a user may direct work under: granted rows, then the goals they captain (gr_cuobjlny6r). */
  const directGoals = (userId: string): AuthMe["direct"] => {
    const granted = directGrantsOf(world, userId).map((r) => ({ goalId: r.goalId, text: world.goalTree.get(r.goalId)?.text ?? r.goalId, how: "granted" as const }));
    const captained = world.goals.where("ownerId = ? AND status = 'active'", [userId], "ORDER BY createdAt, rowid").map((g) => ({ goalId: g.id, text: g.text, how: "captain" as const }));
    return [...granted, ...captained];
  };

  // Who may interact (dc_f0cumcfubk): a signed-in visitor asks to join; an admin lets them in from the decision queue.
  app.post("/api/access-requests", async (req) => {
    const user = requireUser(req);
    const input = parse(AccessRequestInput, req.body);
    return { accessRequest: requestAccess(world, user.id, input.message ?? "") };
  });

  // Self-service role reset (dc_ia2hybtuax): the signed-in user goes back to a never-granted visitor (core reset.ts).
  // Refused for an admin and the root's captain. Allowlisted past the write gate: a visitor with a pending request may reset too.
  app.post("/api/me/reset", async (req) => {
    const user = requireUser(req);
    const reset = resetOwnAccount(world, user.id);
    for (const id of reset.agentsRetired) {
      try { await app.runtime?.onAgentRetired?.(id, { purge: false }); } catch (e) { app.log.error({ err: e }, "[server] runtime.onAgentRetired failed"); }
    }
    return { reset };
  });

  // pending requests for the admin's HUD notice (gr_fibsfwr4tz step 2): only who may decide them (`town.manage_roles`)
  app.get("/api/access-requests", async (req) => {
    world.permissions.require(actorOf(world, req), "town.manage_roles");
    return { access: pendingAccessRequests(world) };
  });

  app.post<{ Params: Params }>("/api/access-requests/:id/decide", async (req) => {
    const input = parse(AccessDecisionInput, req.body);
    return { accessRequest: decideAccess(world, actorOf(world, req), req.params.id, input.grant, input.directGoalId ?? null) };
  });

  // "Direct work under <goal>" (gr_cuobjlny6r): let-in members with their goals (User stats' Members table), for an
  // admin or a captain; grant and revoke one goal at a time (an admin, or a captain of the goal or one above it).
  app.get("/api/members", async (req) => {
    const actor = actorOf(world, req);
    const h = world.holderOf(actor);
    if (!world.permissions.can(actor, "town.manage_roles") && !(h.kind === "user" && world.goals.first("ownerId = ?", [h.id]))) {
      throw new AppError("forbidden", "Only an admin or a goal's captain sees the members list.", 403, "town.manage_roles");
    }
    return { members: membersView(world) };
  });

  app.post<{ Params: { userId: string } }>("/api/members/:userId/direct", async (req) => {
    const input = parse(DirectGrantInput, req.body);
    return { direct: grantDirect(world, actorOf(world, req), req.params.userId, input.goalId) };
  });

  app.delete<{ Params: { userId: string } }>("/api/members/:userId/direct", async (req) => {
    const input = parse(DirectGrantInput, req.body ?? req.query);
    return { removed: revokeDirect(world, actorOf(world, req), req.params.userId, input.goalId) };
  });

  app.get("/api/events", async (req) => {
    const q = parse(EventsQuery, req.query);
    const base = { agentId: q.agentId, buildingId: q.buildingId, limit: q.limit, from: q.from, ...(q.alert ? { alert: q.alert, types: ["system" as const] } : {}) };
    const events = q.since !== undefined ? world.events.list({ ...base, since: q.since }) : world.events.recent(base);
    return { events };
  });

  /**
   * Sessions, newest first (`agentId` narrows to one agent): each with the raw `tokens`, the five counters, `byModel` and
   * `adjustedOutputTokens` (Bank step 2, derived from the counters at list-price weights, never stored).
   */
  app.get("/api/sessions", async (req) => {
    const q = parse(SessionsQuery, req.query);
    // one grant's sessions (gr_4tf9hd64d5): every one, newest first, each with its list-price dollars, agent name and
    // assignment title; their adjustedOutputTokens sum to GET /api/grants/:id spentTokens (Grants.spent reads the same rows)
    if (q.grantId) {
      const rows = world.sessions.where("grantId = ?", [q.grantId], "ORDER BY startedAt DESC, rowid DESC");
      const sessions = rows.map((s) => ({
        ...sessionView(s), usd: cents(sessionListUsd(s)), agentName: world.nameOf(s.agentId),
        assignmentTitle: (s.assignmentId && world.assignments.get(s.assignmentId)?.title) || null,
      }));
      return { sessions, grantId: q.grantId, tokens: sessions.reduce((n, s) => n + s.adjustedOutputTokens, 0), usd: cents(rows.reduce((n, s) => n + sessionListUsd(s), 0)) };
    }
    const rows = q.agentId
      ? world.sessions.where("agentId = ?", [q.agentId], `ORDER BY startedAt DESC, rowid DESC LIMIT ${q.limit}`)
      : world.sessions.where("1 = 1", [], `ORDER BY startedAt DESC, rowid DESC LIMIT ${q.limit}`);
    return { sessions: rows.map(sessionView) };
  });

  /** Whether the caller may read a session's transcript: an admin, a manager of its building, or the session's agent. */
  const canReadTranscript = (req: FastifyRequest, sessionId: string): boolean => {
    const a = req.auth;
    const s = world.sessions.get(sessionId);
    if (!a || !s) return false;
    if (a.kind === "user" && world.permissions.isUserAdmin(a.user.id)) return true;
    return world.transcripts.canRead(actorOf(world, req), s);
  };

  /** One session: `{ session, transcript }`; `transcript` (size, expiry, url) only for those who may read it, else null. */
  app.get<{ Params: Params }>("/api/sessions/:id", async (req) => {
    const s = world.sessions.require(req.params.id, "session");
    return { session: sessionView(s), transcript: canReadTranscript(req, s.id) ? world.transcripts.info(s.id) : null };
  });

  /**
   * The session's SDK transcript as JSONL (docs/transcripts.md), shown as text (`?download=1` saves it as a file).
   * Admins, managers of the session's building and the session's agent; others get 403, a session without one 404.
   */
  app.get<{ Params: Params; Querystring: { download?: string } }>("/api/sessions/:id/transcript", async (req, reply) => {
    const s = world.sessions.require(req.params.id, "session");
    if (!req.auth) throw new AppError("unauthorized", "Sign in to read a session transcript.");
    if (!canReadTranscript(req, s.id)) throw new AppError("forbidden", "Only an admin, a manager of the session's building or the agent itself can read its transcript.");
    const data = world.transcripts.read(s.id);
    if (!data) throw new AppError("not_found", `No transcript kept for session ${s.id}.`);
    reply.header("content-type", "text/plain; charset=utf-8").header("x-content-type-options", "nosniff").header("cache-control", "private, no-store")
      .header("content-disposition", `${req.query.download ? "attachment" : "inline"}; filename="${s.id}.jsonl"`);
    if (/\bbr\b/.test(String(req.headers["accept-encoding"] ?? ""))) return reply.header("content-encoding", "br").send(data);
    return reply.send(brotliDecompressSync(data));
  });

  // ---- buildings ----
  app.get<{ Params: Params }>("/api/buildings/:id", async (req) => {
    const building = { ...world.buildings.require(req.params.id, "building"), intray: world.ops.intrayCount(req.params.id) };
    const agents = world.agents.where("(homeBuildingId = ? OR buildingId = ?) AND status != 'retired'", [building.id, building.id], "ORDER BY createdAt");
    const meetings = world.meetings.where("buildingId = ?", [building.id], "ORDER BY scheduledAt DESC LIMIT 20");
    const budget = world.budget.summary().buildings.find((b) => b.buildingId === building.id) ?? null;
    return {
      building, agents, meetings, budget, roles: world.permissions.rolesForBuilding(building.id).filter((r) => r.buildingId === building.id),
      // goal-directed: the goal's key results (each with its live grant, if any), the blocked reason (null = not blocked) and the stoplight
      keyResults: world.grantDesk.keyResults(building.id), blocked: world.grantDesk.blocked(building), stoplight: world.grantDesk.stoplight(building),
    };
  });

  // town planning's side bar: the building's assignments running / queued / scheduled, its agents and forks, the live commit
  app.get<{ Params: Params }>("/api/buildings/:id/stats", async (req) => {
    world.buildings.require(req.params.id, "building");
    return { stats: buildingStats(world, req.params.id) };
  });

  app.post("/api/buildings", async (req, reply) => {
    const input = parse(CreateBuildingInput, req.body);
    const created = world.ops.createBuilding(actorOf(world, req), input);
    // no name typed: one cheap-model call names it like a place (flag dc_42c9cjbzls); the goal's short text stays on failure
    const named = !input.name?.trim() && app.runtime?.nameBuilding;
    const building = named ? await app.runtime!.nameBuilding!(created.id).catch(() => world.buildings.require(created.id, "building")) : created;
    return reply.code(201).send({ building });
  });

  app.patch<{ Params: Params }>("/api/buildings/:id", async (req) => {
    const input = parse(UpdateBuildingInput, req.body);
    return { building: world.ops.updateBuilding(actorOf(world, req), req.params.id, input) };
  });

  /** Movable furniture: each piece's footprint, stand tiles, default and current anchor (lot-relative). */
  app.get<{ Params: Params }>("/api/buildings/:id/layout", async (req) => world.layout.pieces(req.params.id));

  /** Rearrange furniture (humans with building.manage). `dryRun` returns errors and the grid as it would look. */
  app.put<{ Params: Params }>("/api/buildings/:id/layout", async (req) => {
    const input = parse(LayoutInput, req.body);
    const actor = actorOf(world, req);
    if (input.dryRun) return world.ops.layoutPreview(actor, req.params.id, input.furniture);
    return { building: world.ops.updateFurniture(actor, req.params.id, input.furniture) };
  });

  /**
   * Manager forks, step 7 (volume adoption, dc_mymt27yz25 §8): the building's desks (n → the named resident or fork
   * sitting there) and its desk slots (n → the sandbox and home volume a fork at that desk gets, table desk_slots).
   * Needs building.manage (or admin). → { desks, slots }
   */
  app.get<{ Params: Params }>("/api/buildings/:id/desk-slots", async (req) => {
    const b = world.buildings.require(req.params.id, "building");
    world.permissions.require(actorOf(world, req), "building.manage", b.id);
    return deskSlotsView(b.id);
  });

  /**
   * Point a desk slot at a sandbox and home volume, e.g. a retired resident's `deskhome-<agentId>` so its ~/pw, notes
   * and checkouts carry over to the forks at that desk. Needs building.manage (or admin). The slot's old sandbox, if
   * one exists, mounts the new volume only after it is removed while idle (the image-push recreate does that). → { slot, desks, slots }
   */
  app.put<{ Params: Params & { n: string } }>("/api/buildings/:id/desk-slots/:n", async (req) => {
    const b = world.buildings.require(req.params.id, "building");
    const actor = actorOf(world, req);
    world.permissions.require(actor, "building.manage", b.id);
    const n = Number(req.params.n);
    if (!Number.isInteger(n) || n < 0 || n >= b.headcount) throw new AppError("bad_request", `Desk slot ${req.params.n} isn't one of ${b.name}'s desks (headcount ${b.headcount}).`, 400);
    const names = parse(DeskSlotPut, req.body);
    const slot = setDeskSlot(world, b.id, n, names);
    world.events.append({ type: "building.updated", buildingId: b.id, agentId: actor.id, text: `${b.name} desk slot ${n} → ${names.volumeName} (${names.sandboxName})`, payload: { fields: ["deskSlot"], deskSlot: slot } });
    return { slot, ...deskSlotsView(b.id) };
  });
  function deskSlotsView(buildingId: string) {
    const desks = (world.db.prepare("SELECT n, agentId FROM desks WHERE buildingId = ? ORDER BY n").all(buildingId) as { n: number; agentId: string }[])
      .map((d) => ({ ...d, agentName: world.agents.get(d.agentId)?.name ?? null }));
    return { desks, slots: deskSlotRows(world, buildingId) };
  }

  /** Host settings that change live (admin): `{maxRunning}` = how many work sessions may run at once. → { desks, slots } */
  app.put("/api/town/desks", async (req) => {
    const user = requireUser(req);
    world.permissions.requireAdmin({ kind: "user", id: user.id }, "Only an admin can change the host's session slots.");
    const desks = world.setDesksConfig(parse(DesksPatch, req.body));
    return { desks, slots: world.host.slots?.() ?? null };
  });

  /**
   * The operating reserve (admin; 1:1 mt_lb7tm75jgb): `{tokens}` of the general balance that exploration and grant funding
   * can't claim; 1:1s, meetings, manage and directed sessions still draw on it. → { operatingReserveTokens, free }
   */
  app.put("/api/town/operating-reserve", async (req) => {
    const user = requireUser(req);
    world.permissions.requireAdmin({ kind: "user", id: user.id }, "Only an admin can change the operating reserve.");
    const { tokens } = parse(z.object({ tokens: z.number().int().nonnegative() }), req.body);
    return { operatingReserveTokens: world.setOperatingReserve(tokens, world.ops.ensureAvatar(user.id).id), free: world.bank.freeTokens?.() ?? null };
  });

  /** The retainer lookahead (admin): `{hours}` of due runs each retainer claims (default 6; docs/bank.md). → { retainerLookaheadHours, free } */
  app.put("/api/town/retainer-lookahead", async (req) => {
    const user = requireUser(req);
    world.permissions.requireAdmin({ kind: "user", id: user.id }, "Only an admin can change the retainer lookahead.");
    const { hours } = parse(z.object({ hours: z.number().int().min(1).max(168) }), req.body);
    return { retainerLookaheadHours: world.setRetainerLookahead(hours, world.ops.ensureAvatar(user.id).id), free: world.bank.freeTokens?.() ?? null };
  });

  /**
   * Search engines' site verification (admin; gr_92sfjss7w3): `{google?, bing?}` tokens shown on the root homepage as
   * google-site-verification and msvalidate.01 meta tags; "" clears one, left out keeps it. Logs it. → { siteVerification }
   */
  app.put("/api/town/site-verification", async (req) => {
    const user = requireUser(req);
    world.permissions.requireAdmin({ kind: "user", id: user.id }, "Only an admin can set the search engines' site verification.");
    const given = parse(SiteVerificationInput, req.body);
    const was = world.town.get().siteVerification ?? {};
    const next = { ...was, ...given };
    const siteVerification = Object.fromEntries(Object.entries(next).filter(([, v]) => v)) as { google?: string; bing?: string };
    world.town.set({ siteVerification });
    const named = Object.keys(siteVerification);
    world.events.append({ type: "system", agentId: world.ops.ensureAvatar(user.id).id, text: `Search engine site verification ${named.length ? `set for ${named.join(" and ")}` : "cleared"}`, payload: { siteVerification: named } });
    return { siteVerification };
  });

  /**
   * The map's shape, town-wide (1:1 mt_q10xf3bkoq): `{layout: "fountain" | "tree" | "radial"}`, by an admin or a goal
   * owner. Redraws the map for everyone at once. → { mapLayout }
   */
  app.put("/api/town/map-layout", async (req) => {
    const user = requireUser(req);
    const { layout } = parse(z.object({ layout: MapLayout }), req.body);
    return { mapLayout: world.setMapLayout(layout, world.ops.ensureAvatar(user.id)) };
  });

  /**
   * The collective defaults (admin; 1:1 mt_n25udpflus decision 3): model, cheap model, max turns, daily budget per agent
   * and code access for every building. Saving writes them through to every lab. → { defaults, buildings }
   */
  /**
   * Publish to GitHub (gr_30f8obzab8; docs/architecture.md "Export"), an admin of this collective: `{repoUrl, token?}`, repoUrl
   * `https://github.com/<owner>/<repo>`; token a GitHub token with Contents read/write, stored encrypted as the runtime-owned
   * secret (409 without a data key); left out = keep the stored one. The hourly export pushes its mirror there.
   * → { publish: {repoUrl, tokenSet, lastPushAt, lastPushCommit, lastPushError} } (never the token; GET /api/town carries it too)
   */
  app.put("/api/town/publish", async (req) => {
    const user = requireUser(req);
    world.permissions.requireAdmin({ kind: "user", id: user.id }, "Only an admin can set where the town publishes.");
    return { publish: world.setPublish(parse(PutPublishInput, req.body), world.ops.ensureAvatar(user.id).id) };
  });

  /** Stop publishing (admin): clears the repo URL, the token and the last-push fields. → { cleared } */
  app.delete("/api/town/publish", async (req) => {
    const user = requireUser(req);
    world.permissions.requireAdmin({ kind: "user", id: user.id }, "Only an admin can stop publishing.");
    return world.clearPublish(world.ops.ensureAvatar(user.id).id);
  });

  app.put("/api/town/defaults", async (req) => {
    const user = requireUser(req);
    world.permissions.requireAdmin({ kind: "user", id: user.id }, "Only an admin can change the collective defaults.");
    const { stepSizes, oversell, exploreTokensPerDeskPerDay, exploreChunkTokens, exploreOn, grantsInFlightPerDesk, ...rest } = parse(TownDefaultsPatch, req.body);
    const by = world.ops.ensureAvatar(user.id).id;
    // the step-size table, oversell (docs/legible-delegation.md §7.3) and the two exploration defaults (gr_bre43gflz9:
    // tokens a desk buys per day, an explorer's chunk, the town's on/off switch, grants in flight per desk) ride the same route; the rest are building defaults
    const t = world.town.get();
    const pricingPatch = { stepSizes, oversell, exploreTokensPerDeskPerDay, exploreChunkTokens, exploreOn, grantsInFlightPerDesk };
    const pricing = Object.values(pricingPatch).some((v) => v !== undefined) ? world.setGrantPricing(pricingPatch, by) : grantPricingOf(t);
    const saved = Object.values(rest).some((v) => v !== undefined) ? world.setTownDefaults(rest, by) : { defaults: world.town.defaults(), buildings: [] };
    return { ...saved, ...pricing };
  });

  /**
   * The building's in-tray: pending reports, oldest first. Readable by anyone. Reports live here, not on the board.
   * The Town Hall's holds the manager agents' reports (rollups, checkpoints, escalations) and, as `grants`, the
   * proposals, counters and checkpoints a human must decide on.
   */
  app.get<{ Params: Params }>("/api/buildings/:id/intray", async (req) => {
    const b = world.buildings.require(req.params.id, "building");
    if (b.kind === "town-hall") {
      // routes: each item's goal, owner, "Mine" and whether this viewer may decide it (docs/goals.md step 4)
      const intray = world.ops.townHallIntray();
      // rankRun: the "Rank now" button (the Secretary's ranking run), only for a human who may press it; `digestRun` is its
      // old name, kept one release for the web. notices: the latest 20 (closed loops, shipped, the slate) beside the asks
      // (docs/legible-delegation.md §8). The digest card is gone: nothing writes one since step 5.
      const viewer = viewerOf(world, req);
      const rankRun = rankRunView(world, viewer);
      return { ...intray, rankRun, digestRun: rankRun, notices: listNotices(world, { limit: 20 }), ...intrayRoutes(world, viewer, intray) };
    }
    // chains: fork-authored reports' place on their assignment chain (the in-tray row's chain badge)
    const reports = world.ops.intray(b.id);
    // entries: what waits for the building's manager on a job's thread with no report behind it (plan dc_uwx045472m step 5)
    return { reports, chains: reportChains(world, reports), entries: openManagerEntries(world, b.id) };
  });

  /**
   * Notices (docs/legible-delegation.md §8): state changes with nothing to do (shipped items, closed loops, verified key
   * results, the Secretary's slate and pattern notes), newest first. Readable by anyone, like the in-tray.
   * `?building=&goal=&kind=&limit=` (limit default 50, at most 200). → { notices }
   */
  app.get<{ Querystring: { building?: string; goal?: string; kind?: string; limit?: string } }>("/api/notices", async (req) => {
    const q = req.query;
    return { notices: listNotices(world, { building: q.building || undefined, goal: q.goal || undefined, kind: q.kind || undefined, limit: q.limit ? Number(q.limit) || undefined : undefined }) };
  });

  /**
   * The review deck (design dc_y7a8g257of §2): the decision queue as slides, computed on each request from the
   * in-tray and key results (zero tokens). Readable by anyone, like the in-tray. `?meeting=<id>`: the deck as that
   * meeting presents it, its slide list pinned (a decided item's slide stays at its number, marked `decided`).
   */
  app.get<{ Querystring: { meeting?: string } }>("/api/review-deck", async (req) => {
    const deck = req.query.meeting ? world.meetings.get(req.query.meeting)?.deck : null;
    const intray = world.ops.townHallIntray();
    const routes = intrayRoutes(world, viewerOf(world, req), intray);
    if (!deck?.pinned || deck.docId !== REVIEW_DECK_ID) return { ...reviewDeck(world), ...routes };
    const { pinned: _pinned, ...d } = presentedReviewDeck(world, deck.pinned);
    return { ...d, ...routes };
  });

  /** A human plants a flag (a short request) in a building: a pending `flag` doc in its in-tray for the manager to delegate (`building.assign`). */
  app.post<{ Params: Params }>("/api/buildings/:id/flags", async (req, reply) => {
    const doc = world.ops.plantFlag(actorOf(world, req), req.params.id, parse(PlantFlagInput, req.body).text);
    reply.code(201);
    return { doc };
  });

  app.get<{ Params: Params }>("/api/buildings/:id/board", async (req) => {
    const { limit } = parse(LimitQuery, req.query);
    world.buildings.require(req.params.id, "building");
    return { docs: boardWithTownDocs(world, req.params.id, limit), ...world.grantDesk.board(req.params.id) };
  });

  /**
   * The filing cabinet: everything the building has published except board FYIs, newest first, optionally narrowed
   * to one doc type and/or author. `counts` (per type and author, unfiltered) drives the folder counts and author filter.
   */
  app.get<{ Params: Params }>("/api/buildings/:id/cabinet", async (req) => {
    const { limit, type, authorId } = parse(CabinetQuery, req.query);
    world.buildings.require(req.params.id, "building");
    return { docs: cabinetDocs(world, req.params.id, limit, { type, authorId }), counts: cabinetCounts(world, req.params.id) };
  });

  // ---- roles ----
  app.get("/api/roles", async (req) => {
    const { buildingId } = parse(z.object({ buildingId: z.string().optional() }), req.query);
    const roles = world.permissions.rolesForBuilding(buildingId);
    const memberships = roles.flatMap((r) => world.memberships.forRole(r.id));
    return { roles, memberships };
  });

  app.post("/api/roles/assign", async (req) => {
    const m = parse(Membership, req.body);
    world.ops.assignRole(actorOf(world, req), m);
    return { ok: true, membership: m };
  });

  app.delete("/api/roles/assign", async (req) => {
    const m = parse(Membership, req.body);
    world.ops.unassignRole(actorOf(world, req), m);
    return { ok: true, membership: m };
  });

  // ---- budget ----
  /** Admins and holders of town.allocate_budget may fund buildings with the town's own credentials (subscription, API key). */
  const canAllocate = (req: FastifyRequest) => {
    const a = requireAuth(req);
    const holder = a.kind === "user" ? { kind: "user" as const, id: a.user.id } : world.agents.require(a.agent.id, "agent");
    return world.permissions.isAdmin(holder) || world.permissions.can(holder, "town.allocate_budget");
  };

  app.post("/api/donate", async (req, reply) => {
    const user = requireUser(req);
    const input = parse(DonateInput, req.body);
    // without an explicit auth: donor-key when the donor gives or has a key, else the town's API key
    const auth = input.auth ?? (input.apiKey || world.users.require(user.id).hasApiKey ? "donor-key" : "api-key");
    if (world.host.hosted && auth === "subscription") throw new AppError("bad_request", "A hosted collective runs on an Anthropic API key only.");
    if (auth !== "donor-key" && !canAllocate(req)) {
      throw new AppError("forbidden", auth === "subscription"
        ? "Only an admin can fund a building from the subscription."
        : "Only an admin can fund a building from the town's API key; donate with your own key instead.");
    }
    const allocation = world.budget.donate(user.id, { ...input, auth });
    return reply.code(201).send({ allocation });
  });

  /** A building's allocations (retired ones too, for their history), newest first, each with what's left. */
  app.get<{ Querystring: { buildingId?: string } }>("/api/allocations", async (req) => {
    const bid = req.query.buildingId;
    const rows = bid ? world.budget.allocationsOf(bid) : world.allocations.all("ORDER BY createdAt DESC, rowid DESC");
    return {
      allocations: rows.map((a) => ({ ...a, remainingTokens: a.retired ? 0 : Math.max(0, a.tokens - a.spentTokens), userName: world.users.get(a.userId)?.name ?? a.userId })),
    };
  });

  /** Retire an allocation: never drawn from again and out of the building's budget; its spend history stays. */
  app.post<{ Params: Params }>("/api/allocations/:id/retire", async (req) => {
    if (!canAllocate(req)) throw new AppError("forbidden", "Only an admin can retire an allocation.");
    return { allocation: world.budget.retire(req.params.id, actorOf(world, req).name) };
  });

  /**
   * Retire the placeholder allocations (labelled house/placeholder, plus `ids`; with `unlabelled`, every unlabelled
   * non-donor allocation from before labels existed). `dryRun` lists them without retiring. Admin only.
   */
  app.post("/api/allocations/retire-placeholders", async (req) => {
    const a = requireAuth(req);
    const onlyAdmin = "Only an admin can retire placeholder allocations.";
    if (a.kind !== "user") throw new AppError("forbidden", onlyAdmin); // a user's own call, never an agent token
    world.permissions.requireAdmin({ kind: "user", id: a.user.id }, onlyAdmin);
    const body = parse(z.object({ ids: z.array(z.string()).default([]), unlabelled: z.boolean().default(false), dryRun: z.boolean().default(false) }), req.body ?? {});
    return { allocations: world.budget.retirePlaceholders({ ...body, byName: actorOf(world, req).name }), dryRun: body.dryRun };
  });

  app.get("/api/budget", async () => {
    const s = world.budget.summary();
    return {
      // both naming styles: core's (allocatedTokens/…) and the web client's (allocated/spent/donated)
      buildings: s.buildings.map((b) => ({ ...b, allocated: b.allocatedTokens, spent: b.spentTokens })),
      users: s.users.map((u) => ({ ...u, donated: u.donatedTokens })),
    };
  });

  // ---- bank ----
  // what the Fly estimate needs: a hosted collective does not pay for the hub's town Machine (muster.town runs the server): townPaidBy "host", window from its creation
  const flyArgs = () => {
    const hosted = !!world.host.hosted;
    return { desks: world.desksConfig(), townOnFly: !!process.env.FLY_APP_NAME && !hosted, hosted };
  };
  app.get("/api/bank", async () => world.bank.summary());
  // public, read-only: total received, used, expired, left, overdrawn and a 30-day projection (docs/bank.md "Finance")
  // `free`: the town-wide free tokens (docs/how-work-gets-done.md §7; core free-tokens.ts), the one number exploration reads
  // `cash` + `cashCheck` (gr_qggxximtru step 2): the last 30 days in cash (plans prorated, API-key sessions at list price, the Fly estimate as /api/finance/fly prices it)
  // every /api/finance read goes through world.bank.reads (core finance-cache.ts, gr_e5131n0dob): computed once per ledger stamp and 30 s
  app.get("/api/finance", async () => {
    const now = new Date();
    const { desks, townOnFly, hosted } = flyArgs();
    return { ...world.bank.reads.finance(now), free: world.bank.freeTokens?.() ?? null, ...world.bank.reads.cash(desks, townOnFly, { capUsdPerDay: desks.billCapUsd, hosted }, now) };
  });
  // public, read-only: `used` by building → grant → assignment from the sessions table; rows sum to used (gr_8gtgmd828o)
  // ?window=today|7d (default today) picks the window of `byLaneKind`, the lane × token-kind table (gr_lwgus14rd2 step 1); every other field is all-time
  // `rows` is the top level only, each with `childCount` (gr_8c049oph8k): the tree under a building is GET /api/finance/spend/building/:id,
  // so the body no longer grows with every grant and assignment ever run (782 kB on 2026-12-02); every other field is computed on the whole tree
  app.get<{ Querystring: { window?: string } }>("/api/finance/spend", async (req) => {
    const window = req.query.window ?? "today";
    if (!(LANE_KIND_WINDOWS as readonly string[]).includes(window)) throw badRequest(`window must be one of ${LANE_KIND_WINDOWS.join(", ")}`);
    const now = new Date();
    const spend = world.bank.reads.spend(now, window as LaneKindWindow);
    // `managerShares` (gr_064fmkq31s step 1): the same window's manage sessions split onto the jobs they worked + upkeep + 1:1s
    return { ...spend, rows: spendTopRows(spend.rows), managerShares: townManagerShares(world, spend.managerWakes.from, now) };
  });
  // public, read-only (gr_8c049oph8k, kr_atq5i6ew8o): one building's row of /api/finance/spend with its whole subtree (grants → steps → assignments,
  // its "Not under a grant" lanes); the Bank's Spending drill-down and a building's Grants tab fetch it when they open the building
  app.get<{ Params: Params }>("/api/finance/spend/building/:id", async (req) => {
    const row = spendBuildingRow(world.bank.reads.spendTree(new Date()).rows, req.params.id);
    if (!row) throw new AppError("not_found", "No building with that id has spent tokens.");
    return { row };
  });
  // public, read-only: what the directed work a meeting started cost (gr_k71b7b6px7, kr_ig4qu7vil3): its rows of /api/finance/spend directedBySource,
  // the meeting's id and its notes doc's summed; the meeting panel's "Work asked for here" line
  app.get<{ Params: Params }>("/api/meetings/:id/cost", async (req) => {
    const m = world.meetings.require(req.params.id, "meeting");
    return { cost: world.bank.reads.sourceCost(m.notesDocId ? [m.id, m.notesDocId] : [m.id]) };
  });
  // public, read-only: what the tokens bought (gr_9rd03fus6j; docs/bank.md "What the tokens bought"): every grant closed in the last
  // ?days= days (default 30, 1-365) with its tokens (its rows of /api/finance/spend) and its shipped titles; boughtCheck re-adds the rows
  app.get<{ Querystring: { days?: string } }>("/api/finance/bought", async (req) => {
    const days = req.query.days === undefined ? undefined : Number(req.query.days);
    if (days !== undefined && !(Number.isInteger(days) && days >= 1 && days <= 365)) throw badRequest("days must be a whole number from 1 to 365");
    return world.bank.reads.bought(days);
  });
  // public, read-only: what the town has promised and to whom (gr_m0gfmbtvte; docs/bank.md "Spoken for"): every claim the free-tokens walk counts
  // (funded grants, retainers, exploration reservations, proposals' asks) with its building, ceiling, spent and left; claimsCheck re-adds each kind to `free`
  app.get("/api/finance/claims", async () => townClaims(world));
  app.get("/api/finance/sources", async () => world.bank.reads.sources());
  // public, read-only: the Bank's ledger as two CSV files a stranger re-adds in a spreadsheet (gr_igal9x7xnx; docs/bank.md
  // "The ledger as CSV"): every session with the adj. tokens booked for it, every Bank credit; /api/finance ledgerCheck says what they sum to
  app.get<{ Params: { file: string } }>("/api/finance/ledger/:file", async (req, reply) => {
    const which = req.params.file === "sessions.csv" ? "sessions" : req.params.file === "credits.csv" ? "credits" : null;
    if (!which) throw new AppError("not_found", "The ledger has sessions.csv and credits.csv.");
    return reply.type("text/csv; charset=utf-8").header("content-disposition", `attachment; filename="muster-town-${which}.csv"`).send(world.bank.ledgerCsv(which));
  });
  // the Fly.io hosting estimate (Bank Transparency, 1:1 mt_s6f8mvjw9h): desks priced only on the fly backend, the town Machine only when the server runs on one;
  // the daily desk bill cap is Prod's desk-perf step 3 (gr_uhh6u39vv9): desks.billCapUsd, as health `desks` shows it
  app.get<{ Querystring: { days?: string } }>("/api/finance/fly", async (req) => {
    const { desks, townOnFly, hosted } = flyArgs();
    const days = req.query.days ? Number(req.query.days) : undefined;
    return world.bank.reads.fly(desks, townOnFly, { capUsdPerDay: desks.billCapUsd, windowDays: Number.isFinite(days) ? days : undefined, hosted });
  });

  app.post("/api/bank/inputs", async (req, reply) => {
    const user = requireUser(req);
    const body = parse(AddBankInput, req.body);
    // a hosted collective runs on API keys only: no subscription inputs (docs/hosted-collectives.md, own-key block)
    if (world.host.hosted && body.source !== "api-key") throw new AppError("bad_request", "A hosted collective runs on an Anthropic API key only.");
    if (world.host.hosted && body.apiKey && apiKeyProblem(body.apiKey)) throw new AppError("bad_request", apiKeyProblem(body.apiKey)!);
    const input = world.bank.addInput(user.id, body);
    return reply.code(201).send({ input });
  });

  app.delete<{ Params: Params }>("/api/bank/inputs/:id", async (req) => {
    const user = requireUser(req);
    return { input: world.bank.cancelInput(user.id, req.params.id) };
  });

  // Plans paid for (gr_qggxximtru step 1; docs/bank.md "Plans paid for"): what the town pays in cash for a subscription plan.
  // GET is public and read-only; an admin records or ends one. A hosted collective has no plans (core refuses there).
  app.get("/api/bank/fees", async () => ({ fees: world.bank.fees() }));
  app.post("/api/bank/fees", async (req, reply) => {
    const user = requireUser(req);
    const fee = world.bank.addFee(user.id, parse(AddBankFee, req.body));
    return reply.code(201).send({ fee });
  });
  app.post<{ Params: Params }>("/api/bank/fees/:id/end", async (req) => {
    const user = requireUser(req);
    return { fee: world.bank.endFee(user.id, req.params.id, parse(EndBankFee, req.body).to) };
  });

  // "Try now": clear an observed credential limit (core availability.ts) so the next session may try the input again
  app.post<{ Params: Params }>("/api/bank/limits/:id/clear", async (req) => {
    const user = requireUser(req);
    return { limit: world.bank.clearLimit(user.id, req.params.id) };
  });

  // public, read-only: every funding stream (earmarks too), what each can still pay, and the expected session size a key
  // stream must cover to be picked (goal tree step 7; the Donate form's small-donation warning reads it)
  app.get("/api/bank/streams", async () => world.streams.list());

  /**
   * The funder filter (docs/goals.md "Funder attribution", goal tree build step 8): one funder's window, read-only. The
   * literal story (sessions on their key or their grant's input), the pro rata story (their share of the subscription
   * week), the goals their money reached, and the deck's slide 1 for it. `me` = the signed-in human; guests get 401.
   */
  app.get<{ Params: { userId: string } }>("/api/funders/:userId/week", async (req) => {
    const week = funderWeek(world, funderOf(req, req.params.userId), parse(FunderQuery, req.query).days);
    return { ...week, slide: funderSlide(week) };
  });

  // Bank step 4: run the drift job by hand for a UTC day (default today so far); admins only
  app.post("/api/bank/drift", async (req) => {
    const user = requireUser(req);
    const day = String((req.body as { day?: unknown } | undefined)?.day ?? new Date().toISOString().slice(0, 10));
    return { rows: world.bank.runDriftByHand(user.id, day), bank: world.bank.summary() };
  });

  // ---- export ----
  app.post("/api/export", async (req) => {
    const actor = actorOf(world, req);
    if (!world.permissions.isAdmin(actor) && !world.permissions.can(actor, "town.manage_buildings")) {
      throw new AppError("forbidden", "Only admins can run the export.");
    }
    requireAuth(req);
    const r = world.export(app.exportDir ?? townEnv("EXPORT") ?? "./export");
    return { commit: r.commit, changed: r.changed, files: r.files, dir: r.dir };
  });

  // ---- redeploy (v1.3): pull main, rebuild, restart; progress arrives as `system` events ----
  /** The runtime's live view (anyone may read it, like the redeploy events): the HUD checks its event-derived banner against this. */
  app.get("/api/admin/redeploy", async (): Promise<RedeployLive> =>
    world.host.redeployStatus?.() ?? { running: false, phase: "idle", waitingFor: [], since: null });
  app.post("/api/admin/redeploy", async (req, reply) => {
    const actor = actorOf(world, req);
    world.permissions.require(actor, "town.redeploy");
    const input = parse(RedeployInput, req.body);
    if (!app.runtime?.redeploy) throw new AppError("internal", "runtime not available", 503);
    const r = await app.runtime.redeploy({ image: input.image, ...(input.restart ? { restart: input.restart } : {}), requestedBy: actor.name });
    return reply.code(r.started ? 202 : 200).send(r);
  });

  /**
   * Monitor (monitor.ts): one red test alert (event + FYI; the server sends no SMS or email); admins only.
   * `?metric=<key>` (e.g. `desk-steal`) tags it with that metric's key; default key `test`.
   */
  app.post("/api/admin/monitor/test", async (req) => {
    const user = requireUser(req);
    world.permissions.requireAdmin({ kind: "user", id: user.id }, "Only an admin can send a test alert.");
    if (!app.monitor) throw new AppError("internal", "This server runs no monitor.", 503);
    const metric = (req.query as { metric?: unknown }).metric;
    if (metric !== undefined && (typeof metric !== "string" || !app.monitor.keys().includes(metric))) {
      throw new AppError("bad_request", `metric must be one of: ${app.monitor.keys().join(", ")}`, 400);
    }
    return app.monitor.test(user.name, metric);
  });
}

function accessView(world: World, r: AccessRequest | null): AuthMe["accessRequest"] {
  return r ? { status: r.status, message: r.message, decidedAt: r.decidedAt, ...accessContext(world), decidedByName: r.decidedBy ? world.nameOf(r.decidedBy) : null } : null;
}

/**
 * GET /api/health `main` (gr_7op2v8fjcl, kr_mvj61meiwx): main's CI as the runtime last read it from GitHub, from memory (no
 * database read): `{state green|red|pending, sha, failedStep, since, fixer, checkedAt}`; null without a runtime or before its first read.
 */
function mainHealth(world: World) {
  const m = world.host.mainCi?.();
  return m ? { state: m.state, sha: m.sha, failedStep: m.failedStep, since: m.since, fixer: m.fixer, checkedAt: m.checkedAt } : null;
}

/** GET /api/health `desks`: the desk size new sessions get and today's desk bill against the town-wide cap (gr_uhh6u39vv9 step 3). */
function desksHealth(world: World) {
  const desks = world.desksConfig();
  const bill = world.deskBill();
  return { backend: desks.backend, size: deskPreset(deskSizeFor(desks, bill).size), billCapUsd: bill.capUsd, billTodayUsd: bill.todayUsd, billPct: bill.pct, overCap: bill.overCap, day: bill.day };
}

/**
 * GET /api/health `export` (gr_30f8obzab8): the last hourly export's time and commit (from its `export.done`) and the
 * collective's last push to GitHub and its error (from `Town.publish`); nulls when never run or no repo is set.
 */
function exportHealth(world: World): { lastAt: string | null; commit: string | null; lastPushAt: string | null; pushError: string | null } {
  const done = world.events.list({ types: ["export.done"], limit: 1, desc: true })[0];
  const p = world.town.get().publish;
  return { lastAt: done?.ts ?? null, commit: (done?.payload.commit as string | null | undefined) ?? null, lastPushAt: p?.lastPushAt ?? null, pushError: p?.lastPushError ?? null };
}
