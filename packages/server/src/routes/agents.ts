import { AppError, blockedBy, forkStatus, liveForkStatuses, forkSummary, forksOf, canInteract, logOf, sessionView, townBlocked, townSchedules, buildingSchedules, createSchedule, cancelSchedule, editSchedule, decideRetainer, pressRank, scheduleView, actOrigin, topicsOf, wikiOf, type World } from "@muster-town/core";
import { AgentModelPatch, AgentPermissionsPatch, Event, Tile, InterruptInput, RegisterVisitorInput, RetainerDecisionInput, WorkInput, type Agent, type AssignmentCard, type Session } from "@muster-town/schema";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { actorOf, ASK_FIRST, parse, requireUser, type Params } from "../context.ts";

/** A `?limit=` query: a whole number, else the default (forkStatus clamps it to 1..40). */
const limitOf = (raw: string | undefined, dflt: number): number => {
  const n = Number(raw);
  return raw !== undefined && Number.isInteger(n) ? n : dflt;
};

/** Events belonging to a session: the agent's events between its start and end. */
function sessionTranscript(world: World, s: Session): Event[] {
  const rows = world.db.prepare(
    "SELECT * FROM events WHERE agentId = ? AND ts >= ? AND (? IS NULL OR ts <= ?) ORDER BY id ASC LIMIT 2000",
  ).all(s.agentId, s.startedAt, s.endedAt, s.endedAt) as Record<string, unknown>[];
  return rows.map((r) => Event.parse({ ...r, payload: JSON.parse(String(r.payload ?? "{}")) }));
}

export async function agentRoutes(app: FastifyInstance) {
  const world = app.world;

  app.post("/api/agents/visitors", async (req, reply) => {
    const user = requireUser(req);
    // Connect your agent needs `town.interact`, like the panel; app.ts's write gate already refuses, this keeps the route honest on its own
    if (!canInteract(world, user.id)) throw new AppError("forbidden", ASK_FIRST);
    const input = parse(RegisterVisitorInput, req.body);
    const { agent, token } = world.ops.registerVisitor(user.id, input);
    return reply.code(201).send({ agent, token });
  });

  /** Who may change an agent's permissions: its owner (a user, via their avatar) or an admin. */
  const canEditPermissions = (req: FastifyRequest, agent: Agent): boolean => {
    const a = req.auth;
    if (!a) return false;
    if (a.kind === "user") return agent.ownerUserId === a.user.id || world.permissions.isUserAdmin(a.user.id);
    return a.agent.kind === "human" ? agent.ownerUserId === a.agent.ownerUserId || world.permissions.isAdmin(a.agent) : world.permissions.isAdmin(a.agent);
  };

  /** v1.5: town-level permissions plus building-scoped ones for the agent's home (or current) building. */
  const permissionsView = (req: FastifyRequest, agent: Agent) => {
    const bid = agent.homeBuildingId ?? agent.buildingId;
    const owner = world.permissions.ownerOf(agent);
    const canEdit = canEditPermissions(req, agent);
    return {
      effectivePermissions: world.permissions.effective(agent, bid),
      permissions: {
        inheritsOwner: agent.inheritsOwner,
        deniedPermissions: agent.deniedPermissions,
        ownerUserId: owner?.id ?? null,
        ownerName: owner ? world.users.get(owner.id)?.name ?? null : null,
        canEdit,
        // owner, admin or a manager of its home building may pick its model (shown under the permissions)
        canSetModel: canSetModel(req, agent),
        // what the owner holds, so the owner/admin can pick denies from it
        ...(canEdit && owner ? { ownerPermissions: world.permissions.effective(owner, bid) } : {}),
      },
    };
  };

  /** Owner or admin: toggle inheritance and set per-agent denies. → { agent, effectivePermissions, permissions } */
  app.patch<{ Params: Params }>("/api/agents/:id/permissions", async (req) => {
    const patch = parse(AgentPermissionsPatch, req.body ?? {});
    const agent = world.ops.setAgentPermissions(actorOf(world, req), req.params.id, patch);
    return { agent, ...permissionsView(req, agent) };
  });

  const canSetModel = (req: FastifyRequest, agent: Agent): boolean => {
    if (!req.auth || agent.kind === "human" || agent.status === "retired") return false;
    const actor = actorOf(world, req);
    return !!actor && world.ops.canSetModel(actor, agent);
  };

  /** Owner, admin or home-building manager: the model for its sessions (null = building default). → { agent, effectivePermissions, permissions } */
  app.patch<{ Params: Params }>("/api/agents/:id/model", async (req) => {
    const { model } = parse(AgentModelPatch, req.body ?? {});
    const agent = world.ops.setAgentModel(actorOf(world, req), req.params.id, model);
    return { agent, ...permissionsView(req, agent) };
  });

  /** Who may read an agent's memory (wiki pages and log): its owner, an admin, or a manager of its home building. Page titles are public. */
  const canSeeMemory = (req: FastifyRequest, agent: Agent): boolean => {
    if (!req.auth) return false;
    if (canEditPermissions(req, agent)) return true;
    const viewer = req.auth.kind === "user" ? world.ops.ensureAvatar(req.auth.user.id) : world.agents.get(req.auth.agent.id);
    return !!viewer && (viewer.id === agent.id || world.permissions.can(viewer, "building.manage", agent.homeBuildingId ?? agent.buildingId));
  };

  app.get<{ Params: Params }>("/api/agents/:id", async (req) => {
    const agent = world.agents.require(req.params.id, "agent");
    return {
      agent,
      ...permissionsView(req, agent),
      memoryTopics: topicsOf(world, agent.id),
      ...(canSeeMemory(req, agent) ? { memory: { wiki: wikiOf(world, agent.id), log: logOf(world, agent.id) ?? null } } : {}),
      recentEvents: world.events.recent({ agentId: agent.id, limit: 50 }),
      currentSession: ((s) => (s ? sessionView(s) : null))(world.ops.currentSession(agent.id)),
      latestReport: world.docs.first("type = 'report' AND authorId = ?", [agent.id], "ORDER BY createdAt DESC, rowid DESC") ?? null,
      // active, then the queue in run order, then history newest first
      // a queued one that can't start says why: blockedBy {kind, targetId, text, agentId | placeId}
      assignments: world.assignments.where("agentId = ?", [agent.id],
        "ORDER BY CASE status WHEN 'active' THEN 0 WHEN 'pending' THEN 1 ELSE 2 END, CASE WHEN status = 'pending' THEN position END, updatedAt DESC, rowid DESC LIMIT 50")
        .map((a) => { const b = blockedBy(world, a); return b ? { ...a, blockedBy: b } : a; }),
      // v1.4: visitors' mailbox counts (unread messages, unread mentions, open offers) for the agent panel header
      ...(agent.kind === "visitor" ? { mailbox: world.presence.mailbox(agent.id) } : {}),
      // manager forks: a fork's assignment, session, report and edited topic pages (live or retired)
      ...(agent.forkOf ? { fork: forkSummary(world, agent) } : {}),
    };
  });

  /** A manager's forks (its Forks tab): { live, retired } (the last 50 retired), readable by whoever can see the agent. */
  app.get<{ Params: Params }>("/api/agents/:id/forks", async (req) => forksOf(world, world.agents.require(req.params.id, "agent").id));

  /**
   * Every live fork, for a signed-in human (gr_3dikrfbrn7 step 3, `muster-town forks`): the forks whose status they may
   * read (building.assign on the fork's building, or its transcript), each as fork_status with its last `limit` calls
   * (default 3, at most 40). → { forks: ForkStatus[], hidden } (hidden = live forks they may not read)
   */
  app.get<{ Querystring: { limit?: string } }>("/api/forks", async (req) => {
    const user = requireUser(req);
    return liveForkStatuses(world, world.ops.ensureAvatar(user.id), { limit: limitOf(req.query.limit, 3) });
  });

  /** One fork's fork_status by fork id or assignment id (`muster-town fork <id>`), `limit` calls (default 10). */
  app.get<{ Params: Params; Querystring: { limit?: string } }>("/api/forks/:id", async (req) => {
    const user = requireUser(req);
    const id = req.params.id;
    return forkStatus(world, world.ops.ensureAvatar(user.id), { ...(id.startsWith("as_") ? { assignmentId: id } : { forkId: id }), limit: limitOf(req.query.limit, 10) });
  });

  /** Every agent's blocked queued assignments with the reason (the map's blocked badges and red lines): { agents: { [agentId]: BlockedAssignment[] } } */
  app.get("/api/blocked", async () => ({ agents: townBlocked(world) }));
  /** Every building's active schedules, soonest run first (the map's schedule boards): { schedules: Schedule[] } */
  app.get("/api/scheduled", async () => ({ schedules: townSchedules(world).map((s) => scheduleView(world, s)) }));
  /** A building's schedules (active soonest first, then the 20 most recently ended): { schedules: Schedule[] } */
  app.get<{ Params: Params }>("/api/buildings/:id/schedules", async (req) => ({ schedules: buildingSchedules(world, world.buildings.require(req.params.id, "building").id).map((s) => scheduleView(world, s)) }));
  /** Put a timed job on a building's schedule (building.assign; CreateScheduleInput). → 201 { schedule } */
  app.post<{ Params: Params }>("/api/buildings/:id/schedules", async (req, reply) => {
    const actor = actorOf(world, req);
    const b = world.buildings.require(req.params.id, "building");
    if (!world.permissions.can(actor, "building.assign", b.id)) throw new AppError("forbidden", "You need building.assign on this building to schedule work in it.");
    const schedule = createSchedule(world, b.id, world.holderOf(actor), req.body ?? {}, actOrigin(world, actor, null));
    return reply.code(201).send({ schedule: scheduleView(world, schedule) });
  });
  /** Edit, pause or resume a schedule (building.assign on its building; EditScheduleInput). → { schedule } */
  app.post<{ Params: Params }>("/api/schedules/:id", async (req) => ({ schedule: scheduleView(world, editSchedule(world, actorOf(world, req), req.params.id, req.body ?? {})) }));
  // the decision queue's "Rank now" button: one Secretary ranking run now, booked on its retainer (core pressRank);
  // /api/digest/run is the old name (the "Daily digest" button), kept one release for a web that still calls it
  app.post("/api/rank/run", async (req) => ({ assignment: pressRank(world, actorOf(world, req)) }));
  app.post("/api/digest/run", async (req) => ({ assignment: pressRank(world, actorOf(world, req)) }));
  /**
   * A human decides a schedule's retainer ask (1:1 mt_cyd2t5ioob decision 2): approve (409 when it would dip into the
   * operating reserve), counter (note, tokensPerRun and/or until) or reject. building.fund on its building or its goal's captain.
   */
  app.post<{ Params: Params }>("/api/schedules/:id/retainer", async (req) => ({ schedule: decideRetainer(world, actorOf(world, req), req.params.id, parse(RetainerDecisionInput, req.body)) }));
  /** Stop a schedule (building.assign on its building). → { schedule } */
  app.post<{ Params: Params }>("/api/schedules/:id/cancel", async (req) => ({ schedule: cancelSchedule(world, actorOf(world, req), req.params.id) }));

  app.get<{ Params: Params }>("/api/agents/:id/session", async (req) => {
    const agent = world.agents.require(req.params.id, "agent");
    const session = world.ops.currentSession(agent.id) ?? null;
    // transcriptFile: the kept SDK transcript (docs/transcripts.md), only for an admin, the building's manager or the agent
    const file = session && req.auth && (canEditPermissions(req, agent) || world.transcripts.canRead(actorOf(world, req), session)) ? world.transcripts.info(session.id) : null;
    return { session: session ? sessionView(session) : null, transcript: session ? sessionTranscript(world, session) : [], transcriptFile: file };
  });

  app.post<{ Params: Params }>("/api/agents/:id/work", async (req, reply) => {
    const input = parse(WorkInput, req.body);
    const assignment = world.ops.createWork(actorOf(world, req), req.params.id, input);
    return reply.code(201).send({ assignment });
  });

  /**
   * Drag an agent's body on the map and drop it on a tile (flags dc_mf6oelioq5, dc_d2wkuhoh1l; humans with
   * building.manage on its desk's building, or admins): the tile becomes where it rests and the body moves there; its
   * own default tile clears that; its desk never moves. 400 with the reason on a tile a body can't stand on.
   * → { pos, home } (home: back at its default spot)
   */
  app.post<{ Params: Params }>("/api/agents/:id/drop", async (req) => {
    const to = parse(Tile, req.body);
    return world.ops.dropAgent(actorOf(world, req), req.params.id, to);
  });

  app.post<{ Params: Params }>("/api/agents/:id/interrupt", async (req) => {
    const { text, now = false } = parse(InterruptInput, req.body);
    const agent = world.agents.require(req.params.id, "agent");
    const actor = actorOf(world, req);
    world.ops.requireAgentControl(actor, agent);
    const from = actor.name;
    // In-process session → handed to it directly. Otherwise (desk session, or none yet) → queued; the desk polls control.
    // Either way it waits for the next turn boundary unless `now`, which aborts the current turn first.
    const result = app.runtime ? await app.runtime.interrupt(agent.id, text, from, now) : false;
    if (result === false) {
      const it = world.ops.enqueueInterrupt(agent.id, text, from, now);
      return { ok: true, queued: true, interruptId: it.id };
    }
    return { ok: true, result: result ?? null };
  });

  /** The `tell`s between this agent and the user's avatar, oldest first (last 200). `?userId=` defaults to the caller (another user's needs admin). → { messages } */
  app.get<{ Params: Params }>("/api/agents/:id/thread", async (req) => {
    const { userId } = parse(z.object({ userId: z.string().optional() }), req.query);
    const me = requireUser(req);
    const uid = userId ?? me.id;
    if (uid !== me.id && !world.permissions.isAdmin(world.ops.ensureAvatar(me.id))) throw new AppError("forbidden", "You can only read your own threads.");
    return { messages: world.ops.thread(req.params.id, uid) };
  });

  app.post<{ Params: Params }>("/api/agents/:id/stop", async (req) => {
    const agent = world.ops.stopAgent(actorOf(world, req), req.params.id);
    // The runtime aborts the agent's live session itself from the agent.status/agent.banned event.
    return { agent };
  });

  /** Un-stop: back to `idle` with no new assignment. A no-op unless the agent is `stopped`. → { agent } */
  app.post<{ Params: Params }>("/api/agents/:id/resume", async (req) => {
    return { agent: world.ops.resumeAgent(actorOf(world, req), req.params.id) };
  });

  /** Reorder the queue: `order` (pending assignment ids) first, the rest after in their current order. → { assignments (the queue, in order), agent } */
  app.post<{ Params: Params }>("/api/agents/:id/queue", async (req) => {
    const { order } = parse(z.object({ order: z.array(z.string()) }), req.body);
    const assignments = world.ops.reorderQueue(actorOf(world, req), req.params.id, order);
    return { assignments, agent: world.agents.require(req.params.id, "agent") };
  });

  /** One assignment as a card anyone may read (an as_ id link opens it): AssignmentCard, without its creator or origin. → { assignment } */
  app.get<{ Params: Params }>("/api/assignments/:id", async (req): Promise<{ assignment: AssignmentCard }> => {
    const a = world.assignments.require(req.params.id, "assignment");
    const sessions = world.sessions.where("assignmentId = ?", [a.id], "ORDER BY startedAt, rowid").map((s) => {
      const v = sessionView(s);
      return { id: v.id, status: v.status, startedAt: v.startedAt, endedAt: v.endedAt, adjustedOutputTokens: v.adjustedOutputTokens, turns: v.turns, reportId: v.reportId };
    });
    return { assignment: {
      id: a.id, title: a.title, description: a.description, status: a.status, lane: a.lane, grantId: a.grantId, gap: a.gap, sourceId: a.sourceId,
      agentId: a.agentId, agentName: world.agents.get(a.agentId)?.name ?? null, buildingId: a.buildingId, buildingName: world.buildings.get(a.buildingId)?.name ?? null,
      reportId: a.reportId, fromReportId: a.fromReportId, fromMeetingId: a.fromMeetingId, fromAssignmentId: a.fromAssignmentId, chainId: a.chainId,
      heldReason: a.heldReason, createdAt: a.createdAt, updatedAt: a.updatedAt, sessions,
    } };
  });

  /** Run this pending assignment next. A stopped agent is resumed. → { assignment, agent, when: 'now' | 'after-current' } */
  app.post<{ Params: Params }>("/api/assignments/:id/start-next", async (req) => world.ops.startNext(actorOf(world, req), req.params.id));

  /** Cancel a pending assignment (409 for active/done/cancelled). → { assignment, agent } */
  app.post<{ Params: Params }>("/api/assignments/:id/cancel", async (req) => {
    const assignment = world.ops.cancelAssignment(actorOf(world, req), req.params.id);
    return { assignment, agent: world.agents.require(assignment.agentId, "agent") };
  });

  /** Retry a cancelled or done assignment as a new pending one (`fromAssignmentId`), at the front unless `front: false`. → 201 { assignment, agent } */
  app.post<{ Params: Params }>("/api/assignments/:id/retry", async (req, reply) => {
    const { front } = parse(z.object({ front: z.boolean().default(true) }), req.body ?? {});
    const assignment = world.ops.retryAssignment(actorOf(world, req), req.params.id, { front });
    return reply.code(201).send({ assignment, agent: world.agents.require(assignment.agentId, "agent") });
  });

  /**
   * Retire an agent (API only since 1:1 mt_wngibcr98b decision 1: no web dismiss, no standing residents to manage):
   * building.manage on the agent's home building (or admin). Its row, reports, wiki and log stay (paper trail). `?purge=1` also deletes the desk's home volume.
   * → { agent, cancelledAssignments, revokedTokens, removedMemberships, deskFreed, purge }
   */
  app.delete<{ Params: Params }>("/api/agents/:id", async (req) => {
    const { purge } = parse(z.object({ purge: z.enum(["1", "0", "true", "false"]).optional() }), req.query);
    const p = purge === "1" || purge === "true";
    const r = world.ops.dismissAgent(actorOf(world, req), req.params.id, { purge: p });
    if (app.runtime?.onAgentRetired) {
      try { await app.runtime.onAgentRetired(req.params.id, { purge: p }); } catch (e) { app.log.error({ err: e }, "[server] runtime.onAgentRetired failed"); }
    }
    return { ...r, purge: p };
  });

  /** Ban (town.ban: admins). */
  app.post<{ Params: Params }>("/api/agents/:id/ban", async (req) => {
    const { reason } = parse(z.object({ reason: z.string().default("Banned by a human") }), req.body);
    await world.verbs.ban(actorOf(world, req), { agentId: req.params.id, reason });
    return { agent: world.agents.require(req.params.id, "agent") };
  });
}
