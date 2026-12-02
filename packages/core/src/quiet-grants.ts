import { grantName, type Grant } from "@muster-town/schema";
import { appendEntry } from "./jobs.ts";
import type { World } from "./world.ts";

/**
 * The quiet-grant backstop (gr_ko4k7e5i4o step 2): every funded grant either has work in flight, waits on a named
 * person, or closes. A live grant (funded or held at its checkpoint) is quiet when
 * - no assignment on it is queued, running or parked (status pending or active), and no schedule in its lane is still due to fire,
 * - no ask on it or on its thread is live and no need on its thread is unanswered (nobody named owes a decision), and
 * - its thread has had no entry for QUIET_MS (its quiet entries aside), nor was it funded within QUIET_MS.
 * A quiet grant gets one manager-level `quiet` entry per quiet spell (`quietTick`): steps not run, key results past due,
 * tokens still held, and the moves (close_grant, assign the next step, ask to cut). Town health counts them (`quietGrants`).
 */
export const QUIET_MS = 72 * 3_600_000;

export interface QuietGrant {
  grantId: string;
  buildingId: string;
  title: string;
  /** the last sign of life: the thread's last entry that is not a quiet entry, else when it was funded */
  quietSince: string;
  /** 1-based plan steps no work finished */
  stepsNotRun: number[];
  /** key results still open or claimed whose due date has passed */
  overdueKeyResults: string[];
  /** grantTokens minus what its sessions spent, never below 0 */
  tokensHeld: number;
  /** whether its thread already ends with this spell's quiet entry */
  told: boolean;
}

const LIVE = ["funded", "checkpoint"] as const;

/** Every live grant that is quiet now, oldest quiet first. */
export function quietGrants(world: World, now = new Date()): QuietGrant[] {
  const out: QuietGrant[] = [];
  const grants = world.grants.where(`status IN (${LIVE.map(() => "?").join(", ")})`, [...LIVE]);
  for (const g of grants) {
    const q = quietOf(world, g, now);
    if (q) out.push(q);
  }
  return out.sort((a, b) => a.quietSince.localeCompare(b.quietSince));
}

function quietOf(world: World, g: Grant, now: Date): QuietGrant | null {
  const db = world.db;
  const jobId = `jb_${g.id}`;
  if (db.prepare("SELECT 1 FROM assignments WHERE grantId = ? AND status IN ('pending', 'active') LIMIT 1").get(g.id)) return null;
  // a scheduled run in its lane still to fire (a retainer's weekly sweep, a one-shot 7-day read) is work in flight too
  if (db.prepare("SELECT 1 FROM schedules WHERE grantId = ? AND status = 'active' AND nextRunAt IS NOT NULL LIMIT 1").get(g.id)) return null;
  if (db.prepare("SELECT 1 FROM asks WHERE status IN ('open', 'deferred') AND ((targetKind = 'grant' AND targetId = ?) OR sourceEntryId IN (SELECT id FROM entries WHERE jobId = ?)) LIMIT 1").get(g.id, jobId)) return null;
  // a need (level human) nobody answered yet: the thread waits on a named person even before its card is written
  if (db.prepare("SELECT 1 FROM entries e WHERE e.jobId = ? AND e.level = 'human' AND NOT EXISTS (SELECT 1 FROM entries x WHERE x.answers = e.id) LIMIT 1").get(jobId)) return null;
  const last = db.prepare("SELECT createdAt FROM entries WHERE jobId = ? AND COALESCE(json_extract(moved, '$.kind'), '') <> 'quiet' ORDER BY createdAt DESC, rowid DESC LIMIT 1").get(jobId) as { createdAt: string } | undefined;
  const since = [last?.createdAt, g.fundedAt].filter((x): x is string => !!x).sort().at(-1) ?? g.updatedAt;
  if (now.getTime() - Date.parse(since) < QUIET_MS) return null;
  const told = !!db.prepare("SELECT 1 FROM entries WHERE jobId = ? AND json_extract(moved, '$.kind') = 'quiet' AND createdAt >= ? LIMIT 1").get(jobId, since);
  const today = now.toISOString().slice(0, 10);
  const overdue = world.grantDesk.keyResultsOf(g.id).filter((k) => (k.status === "open" || k.status === "claimed") && !!k.due && k.due < today).map((k) => k.id);
  const total = g.grantTokens ?? 0;
  return {
    grantId: g.id, buildingId: g.buildingId, title: grantName(g), quietSince: since,
    stepsNotRun: world.grantDesk.stepsNotDone(g).map((i) => i + 1), overdueKeyResults: overdue,
    tokensHeld: Math.max(0, total - world.grantDesk.spent(g.id)), told,
  };
}

const fmt = (n: number) => n.toLocaleString("en-US");

/** One manager-level quiet entry on each quiet grant's thread not yet told this spell. Returns the grants it told. */
export function quietTick(world: World, now = new Date()): QuietGrant[] {
  const told: QuietGrant[] = [];
  for (const q of quietGrants(world, now)) {
    if (q.told) continue;
    const g = world.grants.get(q.grantId)!;
    const days = Math.floor((now.getTime() - Date.parse(q.quietSince)) / 86_400_000);
    const lines = [
      `Nothing has moved on this grant for ${days} days: no work is queued, running or parked on it, and no ask waits on a human.`,
      q.stepsNotRun.length ? `Steps no work finished: ${q.stepsNotRun.map((i) => `${i}. ${g.steps[i - 1]?.title ?? "?"}`).join("; ")}.` : g.steps.length ? `All ${g.steps.length} steps of the plan are done.` : "The grant has no plan steps.",
      q.overdueKeyResults.length ? `Key results past due and not met: ${q.overdueKeyResults.join(", ")}.` : "No key result is past due.",
      `The grant still holds ${fmt(q.tokensHeld)} of ${fmt(g.grantTokens ?? 0)} tokens.`,
      "Move it: close it with close_grant if the work is done, assign the next step if it is not, or file an ask to cut it.",
    ];
    const e = appendEntry(world, {
      id: `en_${g.id}_quiet_${q.quietSince.replace(/[^0-9]/g, "").slice(0, 14)}`, jobId: `jb_${g.id}`, authorKind: "code", authorId: "system", level: "manager",
      note: `${q.title} has been quiet for ${days} days: close it, assign its next step, or ask to cut it`,
      body: lines.join("\n\n"),
      moved: { kind: "quiet", grantId: g.id, quietSince: q.quietSince, stepsNotRun: q.stepsNotRun, overdueKeyResults: q.overdueKeyResults, tokensHeld: q.tokensHeld },
    });
    if (e) told.push({ ...q, told: true });
  }
  return told;
}
