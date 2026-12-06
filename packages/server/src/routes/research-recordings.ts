import { AppError, RESEARCH_CHUNK_MAX_BYTES } from "@muster-town/core";
import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import { parse, requireUser } from "../context.ts";
import { requireResearchReader } from "../research.ts";

const StartInput = z.object({ clientStartMs: z.number().optional(), rttMs: z.number().min(0).max(600_000).optional() });
const ChunkInput = z.object({
  seq: z.number().int().min(0),
  clientStartMs: z.number(),
  events: z.array(z.object({ type: z.number(), timestamp: z.number() }).passthrough()).max(50_000),
});

/** Nothing about a research session may sit in a shared cache. */
const privateReply = (reply: FastifyReply) => reply.header("cache-control", "private, no-store");

/**
 * UX research recordings (grant gr_oi1nj61b6t, core research-recordings.ts). Onboarding's gr_00h0bqmpiv owns the sessions
 * themselves (`/api/research`, `/api/research/:id`, links, consent); these routes are only the recording beside them. Writes: only the friend the research session names,
 * while it is consented (anyone else 403). Delete: an admin only. Reads: an admin or a resident agent of this collective (`requireResearchReader`, research.ts), never cached.
 */
export async function researchRecordingRoutes(app: FastifyInstance) {
  const world = app.world;
  const rec = world.researchRecordings;

  app.post<{ Params: { id: string } }>("/api/research/:id/recording", async (req, reply) => {
    const user = requireUser(req);
    const input = parse(StartInput, req.body);
    const m = rec.start(req.params.id, user.id, new Date(), input);
    return privateReply(reply).send({ rsId: m.rsId, startedAt: m.startedAt, chunks: m.chunks, bytes: m.bytes });
  });

  app.post<{ Params: { id: string } }>("/api/research/:id/chunks", { bodyLimit: RESEARCH_CHUNK_MAX_BYTES }, async (req, reply) => {
    const user = requireUser(req);
    const input = parse(ChunkInput, req.body);
    const { meta, duplicate } = rec.put(req.params.id, user.id, input, new Date());
    return privateReply(reply).code(duplicate ? 200 : 201).send({ seq: input.seq, duplicate, bytes: meta.bytes });
  });

  app.get("/api/research/recordings", async (req, reply) => {
    requireResearchReader(world, req);
    const recordings = rec.list().map((m) => ({ ...m, userName: world.users.get(m.userId)?.name ?? null }));
    return privateReply(reply).send({ recordings });
  });

  app.delete<{ Params: { id: string } }>("/api/research/:id/recording", async (req, reply) => {
    const user = requireUser(req);
    world.permissions.requireAdmin({ kind: "user", id: user.id }, "Only an admin can delete a research recording.");
    if (!rec.remove(req.params.id)) throw new AppError("not_found", `No recording for research session ${req.params.id}.`);
    world.events.append({ type: "system", text: `${user.name} deleted a research recording`, payload: { researchDeleted: [req.params.id], by: user.id } });
    return privateReply(reply).send({ deleted: req.params.id });
  });

  app.get<{ Params: { id: string }; Querystring: { from?: string } }>("/api/research/:id/events", async (req, reply) => {
    requireResearchReader(world, req);
    const from = Number(req.query.from ?? 0);
    if (!Number.isInteger(from) || from < 0) throw new AppError("bad_request", "from: a chunk seq (0 or more)");
    return privateReply(reply).send(rec.events(req.params.id, from));
  });
}
