/**
 * Off-site backup of town.db (grants gr_jkorz4f49a, gr_ba0juhlm7n; deploy/README.md "Backups"): every hour on the hour,
 * plus once at boot when the last copy is older than 1 h, the server copies the live database with SQLite's online backup
 * API (WAL-safe), checks the copy, gzips and encrypts it (crypto.ts), PUTs it to the S3 bucket `fly storage create`
 * configured as `town/<YYYY-MM-DD>T<HH>.db.gz.enc`, then downloads it back and checks that it decrypts to the same,
 * intact database (the 04:00 UTC run also integrity_checks the download). The run itself is worker.ts in a worker thread,
 * so none of it blocks the event loop; this class only schedules it and records the outcome. Retention: the newest 48 hourly objects plus the newest object of each of the last 30 days, and the
 * last local copy. Its state is one row (migrations 039, 072) that `GET /api/health` shows read-only. Without the five env
 * vars it is inert: `backup: null`.
 *
 * Two guards (grant gr_z2v838adk9): a town that has never made a copy refuses to upload while the bucket holds copies (an
 * empty town on a new volume would otherwise become the newest copy and, 48 h later, prune every good one: restore first,
 * restore.ts), and a run never replaces an object that is already in the bucket.
 *
 * After town.db, the same run copies the hosted collectives' databases (hub.db as `hosted/hub/`, each `<slug>/data/town.db`
 * as `hosted/<slug>/`, same naming, checks, guard and retention per prefix) and uploads every town's new transcripts
 * (`transcripts/<town>/<date>/<sessionId>.jsonl.br.enc`, encrypted only, once each, deleted past retention): `backupSources`.
 * The empty-boot guard covers them too (one volume: a fresh town.db refuses the whole run).
 */
import type { DB } from "@muster-town/core";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { backupKeyFrom } from "./crypto.ts";
import { OBJECT_PREFIX, objectKey, parseObjectKey, TRANSCRIPT_PREFIX } from "./retention.ts";
import { S3, type S3Target } from "./s3.ts";
import type { TranscriptsResult, WorkerInput, WorkerMessage, WorkerResult } from "./worker.ts";

export { backupKeyFrom, decryptBackup, encryptBackup } from "./crypto.ts";
export { keysToDelete, objectKey, parseObjectKey } from "./retention.ts";
export { S3 } from "./s3.ts";
export { signV4 } from "./sigv4.ts";

/** What the last run copied besides town.db: each other database's newest key and size, and the transcript counts. */
export interface BackupDetail { copies: { prefix: string; key: string; bytes: number; copyMs?: number; restarts?: number }[]; transcripts: TranscriptsResult | null; copyMs?: number; restarts?: number }

/** What `GET /api/health` shows: never the key or the bucket credentials. `copies`/`transcripts`: the last successful run's
 * other databases and transcript upload (null before the first one). A failed hosted copy or transcript upload sets `error`. */
export interface BackupView {
  lastAt: string | null; verifiedAt: string | null; bytes: number | null; dest: string; error: string | null; mode: "hourly" | "restore-only";
  /** the last successful run's online copy of town.db: how long it took and how often it restarted on a write (0 since the one-step copy, gr_lrg7hfiyb9); null before the first such run */
  copyMs?: number | null; restarts?: number | null;
  copies?: BackupDetail["copies"] | null; transcripts?: TranscriptsResult | null;
}

/** One database or transcript dir to back up besides town.db (main.ts: `backupSources`). */
interface BackupSources { dbs: { prefix: string; path: string }[]; transcripts: { prefix: string; dir: string }[] }

/**
 * What each run copies besides the Workshop's town.db: its transcripts (`transcripts/workshop/`), and under `hostedDir`
 * (docs/hosted-collectives.md) hub.db (`hosted/hub/`), each `<slug>/data/town.db` (`hosted/<slug>/`) and its transcripts
 * (`transcripts/<slug>/`). Read from disk at every run, so a new collective is in the next one.
 */
export function backupSources(dataDir: string, hostedDir: string | null): BackupSources {
  const out: BackupSources = { dbs: [], transcripts: [{ prefix: `${TRANSCRIPT_PREFIX}workshop/`, dir: join(dataDir, "transcripts") }] };
  if (!hostedDir || !existsSync(hostedDir)) return out;
  if (existsSync(join(hostedDir, "hub.db"))) out.dbs.push({ prefix: "hosted/hub/", path: join(hostedDir, "hub.db") });
  for (const slug of readdirSync(hostedDir).sort()) {
    // a slug is lowercase letters, digits and dashes; "hub" and "workshop" are never hosted slugs
    if (!/^[a-z0-9][a-z0-9-]*$/.test(slug) || slug === "hub" || slug === "workshop") continue;
    const db = join(hostedDir, slug, "data", "town.db");
    if (!existsSync(db)) continue;
    out.dbs.push({ prefix: `hosted/${slug}/`, path: db });
    out.transcripts.push({ prefix: `${TRANSCRIPT_PREFIX}${slug}/`, dir: join(hostedDir, slug, "data", "transcripts") });
  }
  return out;
}

const BACKUP_ENV = ["BUCKET_NAME", "AWS_ENDPOINT_URL_S3", "AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "MUSTER_TOWN_BACKUP_KEY"] as const;
/** the error a fresh town's run stores (health backup.error; the monitor's backup metric is red on it) */
export const FRESH_TOWN = "fresh town; restore first";
/** the boot catch-up runs only when the last copy is older than this (or there is none): a copy under 1 h old is skipped */
const STALE_MS = 60 * 60 * 1000;
/** the boot catch-up waits this long so startup (seed, runtime) is done first */
const BOOT_DELAY_MS = 30_000;
/** the run at this UTC hour also integrity_checks the downloaded copy (the others match its sha256 against the checked copy) */
const DEEP_CHECK_HOUR = 4;
/** the worker file: the source under tsx, dist/backup/worker.js in the prebuilt server (server/build.mjs, which bundles this module into dist/) */
const WORKER_FILE = import.meta.url.endsWith(".ts") ? new URL("./worker.ts", import.meta.url) : new URL("./backup/worker.js", import.meta.url);

interface BackupJobOptions {
  db: DB;
  /** where the local copies go (e.g. /data/workshop/backups) */
  dir: string;
  env?: Record<string, string | undefined>;
  now?: () => Date;
  log?: Pick<Console, "log" | "warn">;
  /** a throwaway drill town (MUSTER_TOWN_RUNTIME=off, throwaway.ts): never runs, uploads or prunes; the first-boot restore is separate */
  restoreOnly?: boolean;
  /** the hosted collectives' databases and every town's transcripts, read at each run (main.ts: backupSources); none when unset */
  sources?: () => BackupSources;
  /** transcript objects older than this many days (+1) are deleted (the Workshop's desks.transcriptDays; default 90) */
  transcriptDays?: () => number;
}

interface StateRow { lastAt: string | null; verifiedAt: string | null; bytes: number | null; key: string | null; error: string | null; errorAt: string | null; detail: string | null }

type BackupRunResult = WorkerResult & { deepCheck: boolean };

/** ms until the next top of the hour (UTC) after `from` */
export function msUntilNextRun(from: Date): number {
  const next = new Date(from.getTime());
  next.setUTCMinutes(0, 0, 0);
  next.setUTCHours(next.getUTCHours() + 1);
  return next.getTime() - from.getTime();
}

/** The bucket and the file key from the five env vars, or the names of those missing or malformed (then s3 and key are null). */
export function backupTargetFromEnv(env: Record<string, string | undefined>, fetchFn?: typeof fetch): { s3: S3 | null; target: S3Target | null; key: Buffer | null; missing: string[] } {
  const missing: string[] = BACKUP_ENV.filter((k) => !env[k]?.trim());
  let key: Buffer | null = null;
  try { key = backupKeyFrom(env.MUSTER_TOWN_BACKUP_KEY); } catch (e) { missing.push(`MUSTER_TOWN_BACKUP_KEY (${(e as Error).message})`); }
  const target: S3Target | null = missing.length ? null : {
    endpoint: env.AWS_ENDPOINT_URL_S3!.trim(),
    bucket: env.BUCKET_NAME!.trim(),
    creds: { accessKeyId: env.AWS_ACCESS_KEY_ID!.trim(), secretAccessKey: env.AWS_SECRET_ACCESS_KEY!.trim(), region: env.AWS_REGION?.trim() || "auto" },
  };
  const s3 = target ? new S3(target, fetchFn) : null;
  return { s3, target, key: s3 ? key : null, missing };
}

export class BackupJob {
  private readonly s3: S3 | null;
  private readonly target: S3Target | null;
  private readonly key: Buffer | null;
  /** the env var names that are missing (or malformed): the job is inert while any is */
  readonly missing: string[];
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<BackupRunResult | null> | null = null;
  private readonly now: () => Date;
  private readonly log: Pick<Console, "log" | "warn">;

  constructor(private opts: BackupJobOptions) {
    this.now = opts.now ?? (() => new Date());
    this.log = opts.log ?? console;
    ({ s3: this.s3, target: this.target, key: this.key, missing: this.missing } = backupTargetFromEnv(opts.env ?? process.env));
  }

  /** false without the five env vars: nothing runs and health shows `backup: null` */
  get configured(): boolean { return !!this.s3 && !!this.key; }

  private state(): StateRow {
    return this.opts.db.prepare("SELECT lastAt, verifiedAt, bytes, key, error, errorAt, detail FROM backup_state WHERE id = 1").get() as StateRow;
  }

  /** `GET /api/health` `backup` (null when not configured) */
  snapshot(): BackupView | null {
    if (!this.s3) return null;
    const s = this.state();
    let detail: BackupDetail | null = null;
    try { detail = s.detail ? JSON.parse(s.detail) as BackupDetail : null; } catch { /* a malformed row reads as none */ }
    return { lastAt: s.lastAt, verifiedAt: s.verifiedAt, bytes: s.bytes, dest: this.s3.dest + OBJECT_PREFIX, error: s.error, mode: this.opts.restoreOnly ? "restore-only" : "hourly", copyMs: detail?.copyMs ?? null, restarts: detail?.restarts ?? null, copies: detail?.copies ?? null, transcripts: detail?.transcripts ?? null };
  }

  /**
   * Arm the timers: the hourly run, and one boot catch-up when the last copy is older than 1 h. One boot warning when
   * inert. The timers are unref'd so they never keep the process alive.
   */
  start(): void {
    if (!this.configured) {
      this.log.warn(`[backup] off: no off-site backup until ${this.missing.join(", ")} ${this.missing.length === 1 ? "is" : "are"} set in the server's env (deploy/README.md "Backups")`);
      return;
    }
    if (this.opts.restoreOnly) {
      this.log.log(`[backup] restore-only (throwaway): no copies are written to ${this.s3!.dest}${OBJECT_PREFIX}, none are deleted`);
      return;
    }
    const s = this.state();
    const stale = this.stale();
    this.log.log(`[backup] on: hourly on the hour to ${this.s3!.dest}${OBJECT_PREFIX} (last copy ${s.lastAt ?? "never"}${stale ? "; catch-up run in 30 s" : ""})`);
    if (stale) { const t = setTimeout(() => void this.run(), BOOT_DELAY_MS); t.unref(); }
    this.scheduleHourly();
  }

  /** true when the boot catch-up would run now: no copy yet, or the last one is older than 1 h */
  stale(): boolean {
    const s = this.state();
    return !s.lastAt || this.now().getTime() - Date.parse(s.lastAt) > STALE_MS;
  }

  private scheduleHourly(): void {
    this.timer = setTimeout(() => { void this.run().finally(() => this.scheduleHourly()); }, msUntilNextRun(this.now()));
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /** One run now (no-op when not configured or restore-only; a run already in flight is returned instead of starting a second). Never throws. */
  run(): Promise<BackupRunResult | null> {
    if (!this.configured || this.opts.restoreOnly) return Promise.resolve(null);
    if (this.running) return this.running;
    this.running = this.runOnce().then((r) => {
      const at = this.now().toISOString();
      const detail: BackupDetail = { copies: (r.copies ?? []).map((c) => ({ prefix: c.prefix, key: c.key, bytes: c.bytes, copyMs: c.copyMs, restarts: c.restarts })), transcripts: r.transcripts ?? null, copyMs: r.copyMs, restarts: r.restarts };
      // town.db's copy is verified (lastAt == verifiedAt); a failed hosted copy or transcript upload still shows as the error
      const problem = r.problems?.length ? r.problems.join("; ").slice(0, 500) : null;
      this.opts.db.prepare("UPDATE backup_state SET lastAt = ?, verifiedAt = ?, bytes = ?, key = ?, error = ?, errorAt = ?, detail = ? WHERE id = 1")
        .run(at, at, r.bytes, r.key, problem, problem ? at : null, JSON.stringify(detail));
      this.log.log(`[backup] ${r.key}: ${r.bytes} bytes uploaded and verified${r.deepCheck ? " (download integrity_checked)" : ""} (${r.rawBytes} raw; copy ${r.copyMs} ms, ${r.restarts} restart(s))${r.deleted.length ? `, ${r.deleted.length} old object(s) deleted` : ""}`);
      for (const c of r.copies ?? []) this.log.log(`[backup] ${c.key}: ${c.bytes} bytes uploaded and verified (${c.rawBytes} raw)${c.deleted.length ? `, ${c.deleted.length} old object(s) deleted` : ""}`);
      if (r.transcripts && (r.transcripts.uploaded || r.transcripts.deleted)) this.log.log(`[backup] transcripts: ${r.transcripts.uploaded} uploaded (${r.transcripts.uploadedBytes} bytes), ${r.transcripts.deleted} past retention deleted, ${r.transcripts.files} on disk`);
      if (problem) this.log.warn(`[backup] partly failed: ${problem}`);
      return r;
    }, (e: unknown) => {
      const message = (e instanceof Error ? e.message : String(e)).slice(0, 500);
      this.opts.db.prepare("UPDATE backup_state SET error = ?, errorAt = ? WHERE id = 1").run(message, this.now().toISOString());
      this.log.warn(`[backup] failed: ${message}`);
      return null;
    }).finally(() => { this.running = null; });
    return this.running;
  }

  /**
   * The run itself, in a worker thread (worker.ts): copy, checks, gzip, encrypt, upload, verify-by-download and prune never
   * block the event loop that serves HTTP. Resolves with its result, rejects with its error (or the worker's crash).
   */
  private async runOnce(): Promise<BackupRunResult> {
    const at = this.now();
    const key = objectKey(at);
    // the guards, before the worker starts: a refused run copies, uploads and prunes nothing
    const copies = (await this.s3!.list(OBJECT_PREFIX)).filter((k) => parseObjectKey(k)).sort();
    if (!this.state().lastAt && copies.length) throw new Error(`${FRESH_TOWN}: this town has never made a copy but the bucket holds ${copies.length} (newest ${copies.at(-1)}); deploy/README.md "Recover"`);
    if (copies.includes(key)) throw new Error(`${key} is already in the bucket; a run never replaces an object`);
    const deepCheck = at.getUTCHours() === DEEP_CHECK_HOUR;
    const input: WorkerInput = {
      dbPath: this.opts.db.name, dir: this.opts.dir, key, stamp: at.toISOString().slice(0, 13),
      cipherKey: new Uint8Array(this.key!), s3: this.target!, deepCheck,
      ...this.opts.sources?.(), transcriptDays: this.opts.transcriptDays?.() ?? 90,
    };
    return new Promise<BackupRunResult>((resolve, reject) => {
      let settled = false;
      const worker = new Worker(WORKER_FILE, { workerData: { backupRun: input } });
      worker.once("message", (m: WorkerMessage) => {
        settled = true;
        if (m.ok) resolve({ ...m.result, deepCheck }); else reject(new Error(m.error));
        void worker.terminate();
      });
      worker.once("error", (e) => { if (!settled) { settled = true; reject(e); } });
      worker.once("exit", (code) => { if (!settled) { settled = true; reject(new Error(`the backup worker exited with code ${code} before reporting`)); } });
    });
  }
}
