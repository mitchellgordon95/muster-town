/**
 * In-process monitor (grant gr_rntk0echpi, design dc_f2hpf9u1ya): every 60 s it samples what the server already knows
 * (RSS, the Machine's available memory, event-loop lag p99, data-volume free space, session slots, backup age, the 5xx share, WebSocket errors, failed
 * Claude sessions and the steal share of finished desk sessions), raises and clears alerts with
 * hysteresis, and sends each one down one path: a town event (type `alert`) plus a Prod board FYI (a town-wide one
 * on the Town Hall board when no building is named Prod, e.g. a self-hosted town). The server sends no SMS or email
 * itself: the one outside alert path is the VPS pinger on Wright's box (deploy/pinger/muster_pinger.py), which reads
 * the open red alerts from `GET /api/health` and texts once on red, once on cleared, and once when health is down
 * (Mitchell, town hall 2026-10-30, notes dc_gf2k156np0).
 * State lives in memory plus one `meta` row (key `monitor`), so a restart keeps the open alerts and notices a gap.
 * `GET /api/health` shows `monitor` read-only; never a secret.
 */
import { createDoc, readMeminfo, TOWN_HALL_ID, updateDoc, type World } from "@muster-town/core";
import { readFileSync, statfsSync } from "node:fs";
import { monitorEventLoopDelay, type IntervalHistogram } from "node:perf_hooks";
import { FRESH_TOWN, type BackupView } from "./backup/index.ts";
import { readLastBoot, type LastBoot } from "./capacity.ts";
import type { DeployView } from "./deploy-watch.ts";
import { HOUR_MS } from "@muster-town/schema";

type Level = "yellow" | "red";

/** One sample of a metric: its value, and whether the yellow / red condition holds right now (before any "for N min"). */
interface Reading {
  value: number; yellow: boolean; red: boolean;
  /** how many clean observations a reading under yellow counts toward CLEAR_AFTER (default 1; desk-steal: its sessions) */
  clean?: number;
}

/**
 * A metric: a key, a reader (null = no data this sample: nothing changes), and how long each condition must hold
 * before it alerts. A step 2 counter (5xx, ws errors, session failures) plugs in as one more of these.
 */
interface Metric {
  key: string;
  /** shown in events and FYIs, e.g. "RSS 1700 MB" */
  describe(value: number): string;
  read(now: number): Reading | null;
  yellowForMs: number;
  redForMs: number;
  /** what one clean observation is, in the FYI's clear text (default "samples"; desk-steal: "desk sessions") */
  cleanUnit?: string;
  /** an open alert with no reading (read() null) for this long clears as stale (desk-steal: no desk session ended) */
  expireMs?: number;
}

interface AlertView { key: string; level: Level; since: string; value: number }
interface MonitorView { lastSampleAt: string | null; alerts: AlertView[] }

interface OpenAlert extends AlertView {
  docId: string | null; notifiedAt: number; okCount: number;
  /** the last sample that had a reading for this key (older persisted state lacks it: `since` stands in) */
  lastReadAt?: number;
}
/** older rows also carry `sent` and `selfTestAt` from the removed server-side SMS/email path; ignored */
interface Persisted { lastSampleAt: string | null; alerts: OpenAlert[] }

const SAMPLE_MS = 60_000;
/** an alert clears after this many consecutive samples under yellow */
export const CLEAR_AFTER = 5;
/** a key that stays red re-alerts (event + FYI update) at most this often (6 h: hourly texts about one stuck alert were spam, Mitchell 10-30) */
export const REALERT_MS = 6 * 60 * 60_000;
/** a gap between samples longer than this writes a "monitor gap" event when sampling resumes */
const GAP_MS = 5 * 60_000;
const MIN = 60_000;
const MB = 1024 * 1024;

/** What the default metrics read; tests pass fakes. */
export interface Probes {
  rssBytes(): number;
  /** the Machine's MemAvailable in MiB (/proc/meminfo); null off Linux or unreadable */
  memAvailableMb(): number | null;
  /** p99 event-loop delay since the last call (ms) */
  lagP99Ms(): number | null;
  /** free fraction of the data volume (0..1) */
  diskFree(): number | null;
  slots(): { running: number; max: number } | null;
  /** pending assignments not held by a waitFor */
  queueWaiting(): number;
  backup(): BackupView | null;
  /** HTTP responses and how many were 5xx, over the last 5 min (Counters) */
  http(now: number): { total: number; errors: number };
  /** WebSocket errors and abnormal closes over the last 5 min (Counters) */
  wsErrors(now: number): number;
  /** Claude sessions that ended in `error` in the last 15 min, and sessions that ended / of them failed in the last 30 min */
  sessions(now: number): { failed15: number; ended30: number; failed30: number };
  /** finished desk sessions (backend not `host`, wallMs >= 5 min, cpu + steal measured) that ended after `sinceMs`, oldest first */
  deskSessions(sinceMs: number): DeskSession[];
  /** today's (UTC) desk bill against the town-wide cap (World.deskBill); null = no cap */
  deskBill(now: number): { todayUsd: number; capUsd: number } | null;
  /** the host's cumulative busy (user+nice+system) and steal jiffies from /proc/stat's `cpu` line; null off Linux or unreadable */
  hostCpu(): { cpu: number; steal: number } | null;
  /** the latest redeploy event that ended its run (payload.terminal): its run state, time, failed step and requester; null = none yet */
  redeploy(): RedeployEnd | null;
  /** the live commit against the deploy branch's tip (deploy-watch.ts, read from GitHub every 5 min); null = not watched */
  deploy(): DeployView | null;
  /** when the outside pinger (user-agent muster-pinger) last read /api/health, ms; null = not since this boot (PingerWatch) */
  pingerSeenAt(): number | null;
  /** this process's boot marker (capacity.ts markBoot): its cause, and Fly's exit code and OOM flag for an unplanned one; null = none */
  lastBoot(): LastBoot | null;
}

/** The last redeploy run's end: state `failed` / `aborted` (red), or `restarting` / `done` (clean). */
export interface RedeployEnd { state: string; at: string; step: string | null; requestedBy: string }

/** A finished desk session's steal share: stealMs / (cpuMs + stealMs), 0..1 (desk perf step 1, migration 056). */
export interface DeskSession { id: string; endedAt: number; share: number }
/** desk sessions shorter than this are ignored by `desk-steal` */
const DESK_MIN_WALL_MS = 5 * MIN;
/** desk-steal thresholds (kr_4pf0n8q9jl step 2): red on one session at RED, or two within an hour at RED2; yellow at YELLOW */
const DESK_STEAL = { red: 0.5, red2: 0.35, yellow: 0.25 } as const;

/** Bucket width of `Counters`; the windows below are whole buckets. */
const BUCKET_MS = 60_000;
const COUNT_WINDOW_MS = 5 * MIN;

/**
 * Event counters the HTTP and WebSocket layers bump (app.ts onResponse, ws.ts error / abnormal close): per-minute buckets,
 * the last 5 min kept, so a burst of traffic costs no memory.
 */
export class Counters {
  private buckets = new Map<number, { total: number; errors: number; ws: number }>();
  constructor(private readonly now: () => number = Date.now) {}

  /** one HTTP response with this status code */
  response(status: number) { const b = this.bucket(); b.total++; if (status >= 500) b.errors++; }
  /** one WebSocket `error`, or a close with a code other than normal / going away / no status */
  wsError() { this.bucket().ws++; }

  http(now: number) { let total = 0, errors = 0; for (const b of this.window(now)) { total += b.total; errors += b.errors; } return { total, errors }; }
  wsErrors(now: number) { let n = 0; for (const b of this.window(now)) n += b.ws; return n; }

  private bucket() {
    const k = Math.floor(this.now() / BUCKET_MS);
    let b = this.buckets.get(k);
    if (!b) {
      b = { total: 0, errors: 0, ws: 0 };
      this.buckets.set(k, b);
      for (const old of this.buckets.keys()) if (old <= k - COUNT_WINDOW_MS / BUCKET_MS) this.buckets.delete(old);
    }
    return b;
  }

  private *window(now: number) {
    const k = Math.floor(now / BUCKET_MS);
    for (const [key, b] of this.buckets) if (key > k - COUNT_WINDOW_MS / BUCKET_MS && key <= k) yield b;
  }
}

/** WebSocket close codes that are not errors: normal, going away (tab closed), no status sent */
export const WS_NORMAL_CLOSE = new Set([1000, 1001, 1005]);

/** The thresholds of dc_f2hpf9u1ya, over `probes`. */
export function defaultMetrics(p: Probes): Metric[] {
  return [
    { key: "rss", describe: (v) => `RSS ${v} MB`, yellowForMs: 5 * MIN, redForMs: 3 * MIN,
      read: () => { const v = Math.round(p.rssBytes() / MB); return { value: v, yellow: v > 1.2 * 1024, red: v > 1.6 * 1024 }; } },
    memoryMetric(p),
    { key: "lag", describe: (v) => `event-loop lag p99 ${v} ms`, yellowForMs: 5 * MIN, redForMs: 3 * MIN,
      read: () => { const v = p.lagP99Ms(); return v == null ? null : { value: v, yellow: v > 200, red: v > 1000 }; } },
    { key: "disk", describe: (v) => `data volume ${v}% free`, yellowForMs: 0, redForMs: 0,
      read: () => { const f = p.diskFree(); if (f == null) return null; const v = Math.round(f * 1000) / 10; return { value: v, yellow: v < 25, red: v < 10 }; } },
    { key: "slots", describe: (v) => `session slots ${v}% in use`, yellowForMs: 15 * MIN, redForMs: 15 * MIN,
      read: () => {
        const s = p.slots();
        if (!s || s.max <= 0) return null;
        const v = Math.round((s.running / s.max) * 100);
        return { value: v, yellow: v >= 80, red: s.running >= s.max && p.queueWaiting() > 0 };
      } },
    { key: "backup", describe: (v) => `last off-site backup ${v} h ago`, yellowForMs: 0, redForMs: 0,
      read: (now) => {
        const b = p.backup();
        if (!b) return null;
        const ageH = b.lastAt ? Math.round(((now - Date.parse(b.lastAt)) / HOUR_MS) * 10) / 10 : -1;
        // hourly copies (grant gr_ba0juhlm7n): two missed hours is yellow, six is red; a failed run or verification is yellow at once
        // a fresh town refusing to upload over the copies (gr_z2v838adk9) is red at once: someone must restore it
        return { value: ageH, yellow: b.error != null || ageH > 2, red: ageH > 6 || !!b.error?.startsWith(FRESH_TOWN) };
      } },
    // the windows are in the counters / the query, so these alert on the sample that crosses
    { key: "5xx", describe: (v) => `${v}% of HTTP responses were 5xx over 5 min`, yellowForMs: 0, redForMs: 0,
      read: (now) => {
        const h = p.http(now);
        if (h.total < 50) return { value: 0, yellow: false, red: false };
        const v = Math.round((h.errors / h.total) * 1000) / 10;
        return { value: v, yellow: v > 2, red: v > 10 };
      } },
    { key: "ws", describe: (v) => `${v} WebSocket errors in 5 min`, yellowForMs: 0, redForMs: 0,
      read: (now) => { const v = p.wsErrors(now); return { value: v, yellow: v > 20, red: v > 100 }; } },
    { key: "sessions", describe: (v) => `${v} Claude sessions failed in 15 min`, yellowForMs: 0, redForMs: 0,
      read: (now) => {
        const s = p.sessions(now);
        return { value: s.failed15, yellow: s.failed15 >= 3, red: s.ended30 >= 4 && s.failed30 * 2 >= s.ended30 };
      } },
    deskStealMetric(p),
    deskBillMetric(p),
    hostStealMetric(p),
    redeployMetric(p),
    deployMetric(p),
    pingerMetric(p),
    crashMetric(p),
  ];
}

/** `memory`: yellow under this many MiB available on the Machine */
export const MEMORY_YELLOW_MB = 300;

/**
 * `memory` (grant gr_xgr8j2f9ao): the Machine's MemAvailable. Yellow (in town only, no text) when it stays under
 * MEMORY_YELLOW_MB for 2 samples in a row (the second sample, a minute after the first): the 2026-11-22 18:25Z redeploy
 * froze the 2 GB Machine in `build web` with no evidence left behind (dc_7lp8owphy8). No red: step 2 makes the redeploy
 * wait for memory, and this key shows whether it still runs short. Null off Linux: nothing changes.
 */
function memoryMetric(p: Pick<Probes, "memAvailableMb">): Metric {
  return {
    key: "memory", describe: (v) => `only ${v} MB of memory available on the Machine`, yellowForMs: SAMPLE_MS, redForMs: 0,
    read: () => { const v = p.memAvailableMb(); return v == null ? null : { value: v, yellow: v < MEMORY_YELLOW_MB, red: false }; },
  };
}

/** the pinger is stale (health state `stale`, monitor key `pinger` red, /api/health/pinger 503) after this long unseen */
export const PINGER_STALE_MS = 15 * MIN;
/** the user-agent deploy/pinger/muster_pinger.py sends */
export const PINGER_UA = /^muster-pinger\b/i;

/** /api/health `pinger`: the outside pinger's last probe. `none` = not seen since this boot (a restart forgets it). */
interface PingerView { lastSeenAt: string | null; state: "ok" | "stale" | "none"; staleAfterMin: number }

/**
 * Who watches the watcher (grant gr_7tl5as3s0a): the VPS pinger on Wright's box is the only path that texts or emails
 * Mitchell, so the server notes when it last read /api/health (app.ts, by user-agent) and goes red when it falls quiet.
 * In memory only: after a restart the state is `none` until the next probe (about a minute), and `none` raises nothing.
 */
export class PingerWatch {
  private last: number | null = null;
  constructor(private readonly now: () => number = Date.now) {}
  /** one /api/health hit from the pinger */
  seen(at = this.now()) { this.last = at; }
  lastSeenAt(): number | null { return this.last; }
  view(now = this.now()): PingerView {
    const at = this.last;
    return { lastSeenAt: at == null ? null : new Date(at).toISOString(), state: at == null ? "none" : now - at >= PINGER_STALE_MS ? "stale" : "ok", staleAfterMin: PINGER_STALE_MS / MIN };
  }
}

/**
 * `pinger`: minutes since the outside pinger last read /api/health. Red at once when it is 15 min or more (no yellow: a
 * quiet pinger means reds no longer reach Mitchell). Never seen since boot is no reading, so nothing is raised; an alert
 * already open (persisted) stays open through a restart until the pinger is back for CLEAR_AFTER samples.
 */
function pingerMetric(p: Pick<Probes, "pingerSeenAt">): Metric {
  return {
    key: "pinger", yellowForMs: 0, redForMs: 0,
    describe: (v) => `outside pinger silent for ${v} min: red alerts no longer reach Mitchell by SMS or email; see deploy/README.md "Pinger quiet"`,
    read: (now) => {
      const at = p.pingerSeenAt();
      if (at == null) return null;
      const quiet = Math.max(0, now - at);
      return { value: Math.floor(quiet / MIN), yellow: false, red: quiet >= PINGER_STALE_MS };
    },
  };
}

/**
 * `redeploy-failed`: red at once when the latest redeploy run ended `failed` (a step exited non-zero, a dirty tree) or
 * `aborted` (a server restart cut it), so main sits undeployed until someone looks (11-02: CI's run failed at
 * `git pull`, nothing alerted, main stayed undeployed ~14 h). It clears CLEAR_AFTER samples after a later run reaches
 * `restarting` / `done`. The value is the minutes since the failed run ended; the FYI names the step and who asked.
 */
function redeployMetric(p: Pick<Probes, "redeploy">): Metric {
  let last = "";
  return {
    key: "redeploy-failed", yellowForMs: 0, redForMs: 0,
    describe: (v) => `redeploy failed ${v} min ago${last ? ` (${last})` : ""}: main is not live: re-run the redeploy, read the failed step's event output`,
    read: (now) => {
      const r = p.redeploy();
      if (!r) return null;
      const bad = r.state === "failed" || r.state === "aborted";
      if (bad) last = `${r.state === "aborted" ? "interrupted by a server restart" : `step "${r.step ?? "?"}"`}, requested by ${r.requestedBy || "?"}`;
      return { value: Math.max(0, Math.round((now - Date.parse(r.at)) / MIN)), yellow: bad, red: bad };
    },
  };
}

/** `crash` stays red this long after an unplanned boot, then clears CLEAR_AFTER samples later */
export const CRASH_RED_MS = 30 * MIN;

/**
 * `crash` (grant gr_zsglqgxpew, kr_wej5axu3iu): red at once when this process booted with no redeploy restart and no stop
 * marker before it (capacity.ts bootCause `unplanned`: a crash, an OOM kill, a host failure), while that boot is under
 * CRASH_RED_MS old; then it clears. The value is Fly's exit code (-1 when not known: off Fly, no FLY_LOGS_TOKEN, a failed
 * read), so the pinger's text reads `crash = 137`; the FYI names the code and the OOM flag. A redeploy, a stop or an
 * older marker with no cause is clean. The alert is persisted, so a second crash within the window keeps it open.
 */
function crashMetric(p: Pick<Probes, "lastBoot">): Metric {
  let last = "";
  return {
    key: "crash", yellowForMs: 0, redForMs: 0,
    describe: (v) => `server restarted unplanned (${last || `exit code ${v < 0 ? "unknown" : v}`}): see deploy/README.md "Slow or 503"`,
    read: (now) => {
      const b = p.lastBoot();
      if (!b) return null;
      const red = b.cause === "unplanned" && now - Date.parse(b.at) < CRASH_RED_MS;
      if (b.cause === "unplanned") {
        last = `boot ${b.at}, exit code ${b.exitCode ?? "unknown"}, ${b.oomKilled == null ? "OOM flag unknown" : b.oomKilled ? "OOM killed" : "not OOM killed"}`;
      }
      return { value: b.cause === "unplanned" ? b.exitCode ?? -1 : -1, yellow: red, red };
    },
  };
}

/** `deploy` thresholds (grant gr_h2iocyzfjm): minutes a deployable commit on the deploy branch has not been live */
const DEPLOY_BEHIND_MIN = { yellow: 30, red: 90 } as const;

/**
 * `deploy`: the live server is behind the branch it deploys from (prod) with a change CI would redeploy for. The value
 * is the minutes since the server first saw it waiting (DeployView.behindSince); yellow past 30 min, red past 90 (CI's
 * check, its 15 min restart spacing and a drain take well under that). Docs-only commits never raise it (CI skips their
 * redeploy on purpose); an unknown state (a GitHub error, never read) is no reading, so nothing changes.
 */
function deployMetric(p: Pick<Probes, "deploy">): Metric {
  let last = "";
  return {
    key: "deploy", yellowForMs: 0, redForMs: 0,
    describe: (v) => `live server ${v} min behind ${last}: CI's redeploy did not land; see deploy/README.md "Live behind prod"`,
    read: (now) => {
      const d = p.deploy();
      if (!d || d.state === "unknown") return null;
      if (d.state !== "behind" || !d.behindSince) return { value: 0, yellow: false, red: false };
      last = `${d.branch} (${d.behindCommits} commit${d.behindCommits === 1 ? "" : "s"}, live ${d.live?.slice(0, 7) ?? "?"}, ${d.branch} ${d.prodTip?.slice(0, 7) ?? "?"})`;
      const min = Math.max(0, Math.round((now - Date.parse(d.behindSince)) / MIN));
      return { value: min, yellow: min > DEPLOY_BEHIND_MIN.yellow, red: min > DEPLOY_BEHIND_MIN.red };
    },
  };
}

/** host steal thresholds (503 post-mortem 2026-10-31, follow-up A): share of busy + steal between two samples */
const HOST_STEAL = { yellow: 0.25, red: 0.5 } as const;
/** below this many busy + steal jiffies between samples (3 s of CPU a minute) the share is noise: the reading counts as clean */
const HOST_STEAL_MIN_JIFFIES = 300;

/**
 * `steal`: the host Machine's CPU steal (docs/postmortem-2026-10-31-cpu-throttle-503.md) as a % of busy + steal between
 * this sample and the last one, from /proc/stat. Yellow above 25 % for 5 min, red above 50 % for 3 min (the `lag` durations).
 * Null on the first sample, off Linux, or when /proc/stat can't be read. An idle minute (under HOST_STEAL_MIN_JIFFIES) is clean.
 */
function hostStealMetric(p: Pick<Probes, "hostCpu">): Metric {
  let prev: { cpu: number; steal: number } | null = null;
  return {
    key: "steal", describe: (v) => `host CPU throttled (steal ${v}%): see deploy/README.md "Slow or 503"`, yellowForMs: 5 * MIN, redForMs: 3 * MIN,
    read: () => {
      const cur = p.hostCpu();
      const last = prev;
      prev = cur;
      if (!cur || !last) return null;
      const cpu = Math.max(0, cur.cpu - last.cpu), steal = Math.max(0, cur.steal - last.steal);
      const total = cpu + steal;
      if (total <= 0) return { value: 0, yellow: false, red: false };
      const share = steal / total;
      const counts = total >= HOST_STEAL_MIN_JIFFIES;
      return { value: Math.round(share * 100), yellow: counts && share > HOST_STEAL.yellow, red: counts && share > HOST_STEAL.red };
    },
  };
}

/** desk-bill thresholds (gr_uhh6u39vv9 step 3): yellow (in town) at half the daily cap, red at the cap */
const DESK_BILL = { yellow: 0.5, red: 1 } as const;

/**
 * `desk-bill`: today's (UTC) desk bill as a % of `desks.billCapUsd` ($10/day, Mitchell in mt_s6f8mvjw9h). Yellow at 50 %;
 * red at 100 %, when new desk sessions already start on shared-cpu-2x (runtime, never refused). A red one re-alerts every
 * REALERT_MS while it holds; at the next UTC day the bill starts again from 0, so it clears CLEAR_AFTER samples later.
 */
function deskBillMetric(p: Pick<Probes, "deskBill">): Metric {
  return {
    key: "desk-bill", describe: (v) => `desk bill today ${v}% of the daily cap (new desk sessions run on shared-cpu-2x at 100%)`, yellowForMs: 0, redForMs: 0,
    read: (now) => {
      const b = p.deskBill(now);
      if (!b || b.capUsd <= 0) return null;
      const share = b.todayUsd / b.capUsd;
      return { value: Math.round(share * 1000) / 10, yellow: share >= DESK_BILL.yellow, red: share >= DESK_BILL.red };
    },
  };
}

/**
 * `desk-steal`: on each sample, the desk sessions that ended since the last one (null when none: nothing changes, so an
 * open alert waits for the next session). Red when one has a steal share >= 50 %, or one >= 35 % with another >= 35 %
 * in the hour before it; yellow at 25 % (in town only). The value is the worst new share in %. Each clean session
 * counts one toward CLEAR_AFTER, so the alert clears after 5 clean sessions. cpu and steal are the whole desk
 * Machine's (2 vCPUs summed), not just the agent's process.
 */
/** an open desk-steal alert clears after this long with no desk session ending (a stale reading must not stay red for days) */
export const DESK_STEAL_EXPIRE_MS = 3 * HOUR_MS;

function deskStealMetric(p: Pick<Probes, "deskSessions">): Metric {
  let cursor: number | null = null;
  return {
    key: "desk-steal", describe: (v) => `desk session steal ${v}% of cpu + steal`, yellowForMs: 0, redForMs: 0, cleanUnit: "desk sessions", expireMs: DESK_STEAL_EXPIRE_MS,
    read: (now) => {
      const since = cursor ?? now - SAMPLE_MS;
      const recent = p.deskSessions(Math.min(since, now - HOUR_MS));
      const fresh = recent.filter((s) => s.endedAt > since);
      cursor = Math.max(since, ...recent.map((s) => s.endedAt));
      if (fresh.length === 0) return null;
      const worst = Math.max(...fresh.map((s) => s.share));
      const pair = fresh.some((s) => s.share >= DESK_STEAL.red2 && recent.some((o) => o !== s && o.share >= DESK_STEAL.red2 && Math.abs(o.endedAt - s.endedAt) <= HOUR_MS));
      const yellow = worst >= DESK_STEAL.yellow;
      return { value: Math.round(worst * 100), yellow, red: worst >= DESK_STEAL.red || pair, clean: yellow ? 0 : fresh.length };
    },
  };
}

/** The real probes: process memory, an event-loop histogram reset each sample, statfs on the data dir, the runtime's slots. */
export function processProbes(world: World, dataDir: string, backup: () => BackupView | null, counters: Counters, deploy: () => DeployView | null = () => null, pinger: PingerWatch | null = null): Probes & { close(): void } {
  const h: IntervalHistogram = monitorEventLoopDelay({ resolution: 20 });
  h.enable();
  return {
    rssBytes: () => process.memoryUsage().rss,
    memAvailableMb: () => readMeminfo()?.memAvailableMb ?? null,
    // percentile() is in ns and includes the 20 ms resolution (load.ts does the same)
    lagP99Ms: () => { const v = h.count > 0 ? Math.max(0, Math.round(h.percentile(99) / 1e6) - 20) : null; h.reset(); return v; },
    diskFree: () => { try { const s = statfsSync(dataDir); return s.blocks > 0 ? s.bavail / s.blocks : null; } catch { return null; } },
    slots: () => world.host.slots?.() ?? null,
    queueWaiting: () => (world.db.prepare("SELECT COUNT(*) AS n FROM assignments WHERE status = 'pending' AND waitFor IS NULL").get() as { n: number }).n,
    backup,
    http: (now) => counters.http(now),
    wsErrors: (now) => counters.wsErrors(now),
    sessions: (now) => {
      const since = (ms: number) => new Date(now - ms).toISOString();
      const r = world.db.prepare(`SELECT
          COALESCE(SUM(status = 'error' AND endedAt >= ?), 0) AS failed15,
          COUNT(*) AS ended30, COALESCE(SUM(status = 'error'), 0) AS failed30
        FROM sessions WHERE endedAt IS NOT NULL AND endedAt >= ?`).get(since(15 * MIN), since(30 * MIN)) as { failed15: number; ended30: number; failed30: number };
      return r;
    },
    deskSessions: (sinceMs) => (world.db.prepare(`SELECT id, endedAt, cpuMs, stealMs FROM sessions
        WHERE endedAt IS NOT NULL AND endedAt > ? AND backend != 'host' AND wallMs >= ? AND cpuMs IS NOT NULL AND stealMs IS NOT NULL AND cpuMs + stealMs > 0
        ORDER BY endedAt`).all(new Date(sinceMs).toISOString(), DESK_MIN_WALL_MS) as { id: string; endedAt: string; cpuMs: number; stealMs: number }[])
      .map((r) => ({ id: r.id, endedAt: Date.parse(r.endedAt), share: r.stealMs / (r.cpuMs + r.stealMs) })),
    deskBill: (now) => { const b = world.deskBill(new Date(now)); return { todayUsd: b.todayUsd, capUsd: b.capUsd }; },
    hostCpu: () => (process.platform === "linux" ? readHostCpu() : null),
    redeploy: () => {
      const e = world.events.latestWith("system", "terminal");
      if (!e) return null;
      const pl = e.payload as { run?: { state?: string; requestedBy?: string }; step?: unknown };
      return { state: String(pl.run?.state ?? ""), at: e.ts, step: typeof pl.step === "string" ? pl.step : null, requestedBy: String(pl.run?.requestedBy ?? "") };
    },
    deploy,
    pingerSeenAt: () => pinger?.lastSeenAt() ?? null,
    // the marker is written once, before the monitor starts: read it on the first call only
    lastBoot: (() => { let b: LastBoot | null | undefined; return () => (b === undefined ? (b = readLastBoot(world)) : b); })(),
    close: () => h.disable(),
  };
}

/** /proc/stat's aggregate `cpu` line (`cpu user nice system idle iowait irq softirq steal …`, jiffies) → busy and steal; the desk's perf.ts reads it the same way. */
export function parseHostCpu(text: string): { cpu: number; steal: number } | null {
  const f = (text.split("\n", 1)[0] ?? "").trim().split(/\s+/);
  if (f[0] !== "cpu" || f.length < 9) return null;
  const n = f.slice(1, 9).map(Number);
  if (n.some((x) => !Number.isFinite(x))) return null;
  return { cpu: n[0]! + n[1]! + n[2]!, steal: n[7]! };
}

function readHostCpu(): { cpu: number; steal: number } | null {
  try { return parseHostCpu(readFileSync("/proc/stat", "utf8")); } catch { return null; }
}

interface MonitorOptions {
  world: World;
  metrics: Metric[];
  now?: () => number;
  log?: Pick<Console, "log" | "warn">;
  /** what app.ts / ws.ts bump (default: a fresh one on this monitor's clock) */
  counters?: Counters;
  /** what app.ts marks on each /api/health hit from the outside pinger (default: a fresh one on this monitor's clock) */
  pinger?: PingerWatch;
  /** the board FYIs go to (default: the building named "Prod", else the Town Hall; null = events only) */
  buildingId?: string | null;
}

export class Monitor {
  /** the HTTP / WebSocket error counters the 5xx and ws metrics read (when built over the same Counters) */
  readonly counters: Counters;
  /** the outside pinger's last probe, which the `pinger` metric reads (when built over the same PingerWatch) */
  readonly pinger: PingerWatch;
  private readonly now: () => number;
  private readonly log: Pick<Console, "log" | "warn">;
  private readonly world: World;
  private alerts = new Map<string, OpenAlert>();
  /** per key: when the yellow / red condition started holding (null = not holding) */
  private holding = new Map<string, { yellow: number | null; red: number | null }>();
  private lastSampleAt: number | null = null;
  private timer: NodeJS.Timeout | null = null;

  constructor(private opts: MonitorOptions) {
    this.world = opts.world;
    this.now = opts.now ?? Date.now;
    this.log = opts.log ?? console;
    this.counters = opts.counters ?? new Counters(this.now);
    this.pinger = opts.pinger ?? new PingerWatch(this.now);
    const p = this.load();
    this.lastSampleAt = p.lastSampleAt ? Date.parse(p.lastSampleAt) : null;
    for (const a of p.alerts) this.alerts.set(a.key, a);
  }

  start(intervalMs = SAMPLE_MS) {
    this.timer = setInterval(() => { this.sample().catch((e) => this.log.warn(`[monitor] sample failed: ${e instanceof Error ? e.message : String(e)}`)); }, intervalMs);
    this.timer.unref();
  }

  stop() { if (this.timer) clearInterval(this.timer); this.timer = null; }

  /** the metric keys this monitor samples */
  keys(): string[] { return this.opts.metrics.map((m) => m.key); }

  view(): MonitorView {
    return {
      lastSampleAt: this.lastSampleAt ? new Date(this.lastSampleAt).toISOString() : null,
      alerts: [...this.alerts.values()].map(({ key, level, since, value }) => ({ key, level, since, value })),
    };
  }

  /** One pass over every metric. Exposed for tests (fake clock); the timer calls it every 60 s. */
  async sample(): Promise<void> {
    const now = this.now();
    if (this.lastSampleAt != null && now - this.lastSampleAt > GAP_MS) {
      const min = Math.round((now - this.lastSampleAt) / MIN);
      this.event(`Monitor gap: no samples for ${min} min (server down or restarting)`, { phase: "gap", gapMin: min, from: new Date(this.lastSampleAt).toISOString() });
    }
    this.lastSampleAt = now;
    const jobs: Promise<unknown>[] = [];
    for (const m of this.opts.metrics) {
      let r: Reading | null;
      try { r = m.read(now); } catch (e) { this.log.warn(`[monitor] ${m.key}: ${e instanceof Error ? e.message : String(e)}`); continue; }
      const open = this.alerts.get(m.key);
      if (!r) {
        if (open && m.expireMs != null && now - (open.lastReadAt ?? Date.parse(open.since)) >= m.expireMs) jobs.push(this.clear(m, open, now, true));
        continue;
      }
      if (open) open.lastReadAt = now;
      const h = this.holding.get(m.key) ?? { yellow: null, red: null };
      h.yellow = r.yellow || r.red ? h.yellow ?? now : null;
      h.red = r.red ? h.red ?? now : null;
      this.holding.set(m.key, h);
      const level: Level | null = h.red != null && now - h.red >= m.redForMs ? "red" : h.yellow != null && now - h.yellow >= m.yellowForMs ? "yellow" : null;
      if (!open) {
        if (level) jobs.push(this.raise(m, level, r.value, now));
        continue;
      }
      open.value = r.value;
      if (r.yellow || r.red) open.okCount = 0;
      else if ((open.okCount += r.clean ?? 1) >= CLEAR_AFTER) { jobs.push(this.clear(m, open, now)); continue; }
      if (level === "red" && open.level === "yellow") jobs.push(this.raise(m, "red", r.value, now, open));
      else if (level === "red" && now - open.notifiedAt >= REALERT_MS) jobs.push(this.raise(m, "red", r.value, now, open, true));
    }
    this.save();
    await Promise.all(jobs);
    this.save();
  }

  /** POST /api/admin/monitor/test: one red test alert (key `test`) as an event plus an FYI; it is not kept open. */
  async test(by: string, metric?: string): Promise<{ eventId: number; fyiDocId: string | null }> {
    const now = this.now();
    const key = metric ?? "test";
    const what = metric ? ` for ${metric}` : "";
    const text = `Test alert (red)${what} from the muster.town monitor, requested by ${by}. Nothing is wrong.`;
    const fyiDocId = this.fyi(`[RED] Monitor test alert${what}`, `${text}\n\n${new Date(now).toISOString()}`);
    const eventId = this.event(text, { key, level: "red", phase: "test", docId: fyiDocId });
    this.save();
    return { eventId, fyiDocId };
  }

  private async raise(m: Metric, level: Level, value: number, now: number, open?: OpenAlert, again = false) {
    const what = m.describe(value);
    const verb = again ? "still" : open ? "escalated to" : "raised";
    const text = `Alert ${verb} ${level.toUpperCase()}: ${what} (${m.key})`;
    const alert: OpenAlert = open ?? { key: m.key, level, since: new Date(now).toISOString(), value, docId: null, notifiedAt: now, okCount: 0 };
    alert.level = level;
    alert.value = value;
    alert.notifiedAt = now;
    this.alerts.set(m.key, alert);
    const body = `**${level.toUpperCase()}** ${what}\n\n- key: ${m.key}\n- since: ${alert.since}\n- ${verb} at ${new Date(now).toISOString()}\n\nThe monitor clears this after ${CLEAR_AFTER} ${m.cleanUnit ?? "samples"} in a row under yellow and updates this FYI.`;
    if (alert.docId) this.updateFyi(alert.docId, `[${level.toUpperCase()}] ${what}`, body);
    else alert.docId = this.fyi(`[${level.toUpperCase()}] ${what}`, body);
    this.event(text, { key: m.key, level, phase: again ? "realert" : "raise", value, docId: alert.docId });
  }

  private async clear(m: Metric, a: OpenAlert, now: number, stale = false) {
    this.alerts.delete(m.key);
    const what = m.describe(a.value);
    const text = `Alert cleared${stale ? " as stale" : ""} (was ${a.level.toUpperCase()}): ${what} (${m.key})`;
    const why = stale ? `as stale: no new reading for ${Math.round((m.expireMs ?? 0) / MIN)} min (last ${what})` : `after ${CLEAR_AFTER} ${m.cleanUnit ?? "samples"} under yellow (now ${what})`;
    if (a.docId) this.updateFyi(a.docId, `[CLEARED] ${a.level.toUpperCase()} ${m.key}: ${what}`, `**Cleared** at ${new Date(now).toISOString()} ${why}.\n\n- key: ${m.key}\n- was ${a.level.toUpperCase()} since ${a.since}`);
    this.event(text, { key: m.key, level: a.level, phase: "clear", value: a.value, docId: a.docId, ...(stale ? { stale: true } : {}) });
  }

  private event(text: string, payload: Record<string, unknown>): number {
    return this.world.events.append({ type: "alert", buildingId: this.buildingId(), text, payload }).id;
  }

  private buildingId(): string | null {
    if (this.opts.buildingId !== undefined) return this.opts.buildingId;
    const all = this.world.buildings.all();
    return (all.find((b) => b.name.trim().toLowerCase() === "prod") ?? all.find((b) => b.id === TOWN_HALL_ID || b.kind === "town-hall"))?.id ?? null;
  }

  private fyi(title: string, body: string): string | null {
    const buildingId = this.buildingId();
    if (!buildingId) return null;
    try {
      return createDoc(this.world, { type: "fyi", state: "building", title, body, authorId: "system", authorKind: "user", buildingId, tags: ["alert", "monitor"] }, `Monitor: ${title}`).id;
    } catch (e) { this.log.warn(`[monitor] FYI not written: ${e instanceof Error ? e.message : String(e)}`); return null; }
  }

  private updateFyi(id: string, title: string, body: string) {
    try { if (this.world.docs.get(id)) updateDoc(this.world, id, { title, body }); } catch (e) { this.log.warn(`[monitor] FYI not updated: ${e instanceof Error ? e.message : String(e)}`); }
  }

  private load(): Persisted {
    const r = this.world.db.prepare("SELECT value FROM meta WHERE key = 'monitor'").get() as { value: string } | undefined;
    try { const p = r ? JSON.parse(r.value) as Partial<Persisted> : {}; return { lastSampleAt: p.lastSampleAt ?? null, alerts: p.alerts ?? [] }; }
    catch { return { lastSampleAt: null, alerts: [] }; }
  }

  private save() {
    const p: Persisted = { lastSampleAt: this.view().lastSampleAt, alerts: [...this.alerts.values()] };
    this.world.db.prepare("INSERT INTO meta (key, value) VALUES ('monitor', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(JSON.stringify(p));
  }
}
