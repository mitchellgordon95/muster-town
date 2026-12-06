/**
 * UX research recordings (grant gr_oi1nj61b6t, design dc_yh5nowmqhp): what a consented friend saw during a research
 * session, as rrweb DOM events plus our map snapshots and action trail, kept privately next to the database
 * (<data>/research/<rsId>/meta.json and <seq>.ndjson.gz). Never in /api/media (public) or town.db (backed up).
 *
 * Pure core: `placeEvents`, `offsetOf`, `acceptChunk` (data in, data out, the clock an argument). Stateful shell:
 * `ResearchRecordings` (files). Who may write is the research session's own friend while it is consented; the session
 * itself is Onboarding's (gr_00h0bqmpiv step 1), read here through the `ResearchSessionSource` seam (World wires it to core research.ts `researchSession`).
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { AppError } from "./errors.ts";

/** Hard cap per session (kr_f17zyhemtq: a 20-minute session stays under it). */
export const RESEARCH_MAX_BYTES = 60 * 1024 * 1024;
/** A recording is deleted this many days after it started (docs/research-mode.md, Retention). */
export const RESEARCH_KEEP_DAYS = 30;
/** The retention sweep runs at most this often. */
const SWEEP_EVERY_MS = 24 * 3_600_000;
/** One chunk POST, as JSON. */
export const RESEARCH_CHUNK_MAX_BYTES = 1024 * 1024;

/** A research session as Onboarding keeps it (table research_sessions, dc_0evlpy28i3): the friend's user and where consent stands. */
export interface ResearchSession {
  id: string;
  userId: string;
  status: "invited" | "consented" | "declined" | "ended";
  consentedAt: string | null;
}

/** The seam with Onboarding's step 1: read a session by id (their core `researchSession(world, id)`, ids rx_). */
interface ResearchSessionSource {
  get(id: string): ResearchSession | null;
}

/** No sessions (a bare store in tests): nobody records. */
const NO_RESEARCH_SESSIONS: ResearchSessionSource = { get: () => null };

interface RecordingMeta {
  rsId: string;
  userId: string;
  /** server clock at the start call: the time base of every event and transcript line */
  startedAt: string;
  /** the client's Date.now() when it got `startedAt` back (sent with each chunk) */
  clientStartMs: number | null;
  /** round trip of the start call as the client measured it; skew is at most half of it */
  rttMs: number | null;
  chunks: number[];
  bytes: number;
  events: number;
  lastAt: string;
}

/** A recorded event: rrweb's `{type, timestamp, data}` plus `t`, ms from the session's start. */
interface RecordedEvent { type: number; timestamp: number; t: number; data?: unknown; [k: string]: unknown }

// ---- pure core ----

/** Place client-clock events on the session's time base: t = timestamp − clientStartMs, never negative. */
export function placeEvents(events: readonly { timestamp: number }[], clientStartMs: number): RecordedEvent[] {
  return events.map((e) => ({ ...(e as RecordedEvent), t: Math.max(0, Math.round(e.timestamp - clientStartMs)) }));
}

/** Where a server-stamped line (a transcript line) sits: ms from `startedAt`, never negative. */
export function offsetOf(serverIso: string, startedAt: string): number {
  return Math.max(0, Date.parse(serverIso) - Date.parse(startedAt));
}

type ChunkVerdict = { ok: true; duplicate: boolean } | { ok: false; reason: "cap" | "seq" };

/** Whether a chunk is taken: a seq already stored is a duplicate (a retry, idempotent); past the cap it is refused. */
export function acceptChunk(meta: Pick<RecordingMeta, "chunks" | "bytes">, seq: number, size: number, cap = RESEARCH_MAX_BYTES): ChunkVerdict {
  if (!Number.isInteger(seq) || seq < 0 || seq > 1_000_000) return { ok: false, reason: "seq" };
  if (meta.chunks.includes(seq)) return { ok: true, duplicate: true };
  if (meta.bytes + size > cap) return { ok: false, reason: "cap" };
  return { ok: true, duplicate: false };
}

/** The recordings past retention: started more than `keepDays` days before `nowMs` (an unreadable start counts as expired). */
export function expiredRecordings(metas: readonly Pick<RecordingMeta, "rsId" | "startedAt">[], nowMs: number, keepDays = RESEARCH_KEEP_DAYS): string[] {
  const cutoff = nowMs - keepDays * 86_400_000;
  return metas.filter((m) => !(Date.parse(m.startedAt) >= cutoff)).map((m) => m.rsId);
}

// ---- stateful shell ----

const RS_ID = /^[a-z]{2}_[A-Za-z0-9]{4,40}$/;

export class ResearchRecordings {
  readonly dir: string;
  /** Onboarding's research sessions (the seam); none until their step 1 lands */
  sessions: ResearchSessionSource = NO_RESEARCH_SESSIONS;

  constructor(dbFile: string | undefined) {
    this.dir = !dbFile || dbFile === ":memory:" ? mkdtempSync(join(tmpdir(), "muster-research-")) : join(dbFile.replace(/[^/]*$/, ""), "research");
  }

  private folder(rsId: string): string {
    if (!RS_ID.test(rsId)) throw new AppError("bad_request", `Not a research session id: ${rsId}`);
    return join(this.dir, rsId);
  }

  /** The user's session if they may record into it now: theirs and consented. Anyone else: 403. */
  writable(rsId: string, userId: string): ResearchSession {
    const s = this.sessions.get(rsId);
    if (!s || s.userId !== userId || s.status !== "consented") throw new AppError("forbidden", "Only the friend who consented to this research session can record it.");
    return s;
  }

  meta(rsId: string): RecordingMeta | null {
    const f = join(this.folder(rsId), "meta.json");
    return existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) as RecordingMeta : null;
  }

  private save(m: RecordingMeta): void {
    const dir = this.folder(m.rsId);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "meta.json.tmp"), JSON.stringify(m));
    renameSync(join(dir, "meta.json.tmp"), join(dir, "meta.json"));
  }

  /** Start (or rejoin) the recording: the first call fixes `startedAt`; a later one keeps it. */
  start(rsId: string, userId: string, now: Date, client: { clientStartMs?: number; rttMs?: number } = {}): RecordingMeta {
    this.writable(rsId, userId);
    const had = this.meta(rsId);
    if (had) return had;
    const m: RecordingMeta = { rsId, userId, startedAt: now.toISOString(), clientStartMs: client.clientStartMs ?? null, rttMs: client.rttMs ?? null, chunks: [], bytes: 0, events: 0, lastAt: now.toISOString() };
    this.save(m);
    return m;
  }

  /** Store one chunk of events (client clock) as `<seq>.ndjson.gz`. A seq already stored is a no-op. */
  put(rsId: string, userId: string, chunk: { seq: number; clientStartMs: number; events: { timestamp: number }[] }, now: Date): { meta: RecordingMeta; duplicate: boolean } {
    this.writable(rsId, userId);
    const m = this.meta(rsId);
    if (!m) throw new AppError("conflict", "Start the recording first (POST /api/research/<id>/recording).");
    const body = gzipSync(placeEvents(chunk.events, chunk.clientStartMs).map((e) => JSON.stringify(e)).join("\n"));
    const v = acceptChunk(m, chunk.seq, body.length);
    if (!v.ok) throw new AppError(v.reason === "cap" ? "conflict" : "bad_request", v.reason === "cap" ? `This recording reached its ${RESEARCH_MAX_BYTES / 1024 / 1024} MB cap.` : `Bad chunk seq: ${chunk.seq}`);
    if (v.duplicate) return { meta: m, duplicate: true };
    writeFileSync(join(this.folder(rsId), `${chunk.seq}.ndjson.gz`), body);
    const next: RecordingMeta = { ...m, clientStartMs: m.clientStartMs ?? chunk.clientStartMs, chunks: [...m.chunks, chunk.seq].sort((a, b) => a - b), bytes: m.bytes + body.length, events: m.events + chunk.events.length, lastAt: now.toISOString() };
    this.save(next);
    return { meta: next, duplicate: false };
  }

  /** Every recording, newest first. */
  list(): RecordingMeta[] {
    if (!existsSync(this.dir)) return [];
    return readdirSync(this.dir).filter((d) => RS_ID.test(d)).map((d) => this.meta(d)).filter((m): m is RecordingMeta => !!m)
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  }

  /** Delete a recording's folder (meta and every chunk). False when there was none. */
  remove(rsId: string): boolean {
    const dir = this.folder(rsId);
    if (!existsSync(dir)) return false;
    rmSync(dir, { recursive: true, force: true });
    return true;
  }

  private lastSweepMs = Number.NEGATIVE_INFINITY;

  /** The daily retention pass: delete every recording older than RESEARCH_KEEP_DAYS; at most once a day, else []. */
  sweep(at: Date = new Date()): string[] {
    const nowMs = at.getTime();
    if (nowMs - this.lastSweepMs < SWEEP_EVERY_MS) return [];
    this.lastSweepMs = nowMs;
    const gone = expiredRecordings(this.list(), nowMs);
    for (const id of gone) this.remove(id);
    return gone;
  }

  /** Events from chunk `fromSeq` on, in seq order, at most `maxChunks` chunks; `next` is the seq to ask for next, or null. */
  events(rsId: string, fromSeq = 0, maxChunks = 20): { meta: RecordingMeta; events: RecordedEvent[]; next: number | null } {
    const m = this.meta(rsId);
    if (!m) throw new AppError("not_found", `No recording for research session ${rsId}.`);
    const seqs = m.chunks.filter((s) => s >= fromSeq);
    const take = seqs.slice(0, maxChunks);
    const events: RecordedEvent[] = [];
    for (const s of take) {
      const text = gunzipSync(readFileSync(join(this.folder(rsId), `${s}.ndjson.gz`))).toString("utf8");
      for (const l of text.split("\n")) if (l) events.push(JSON.parse(l) as RecordedEvent);
    }
    return { meta: m, events, next: seqs.length > take.length ? seqs[take.length]! : null };
  }
}
