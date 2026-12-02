/**
 * Bench (grant gr_lrg7hfiyb9): the worst main-thread insert while the backup worker copies a large WAL database.
 * Builds a ~200 MB WAL database, then the main thread inserts one small row every `--every` ms while a worker thread does what
 * a backup run does locally: the online copy (packages/server/src/backup/worker.ts copyDatabase), the seal and integrity_check,
 * and a gzip of the copy. Prints the copy time, its restarts and the worst insert.
 *
 *   npx tsx packages/server/scripts/bench-backup-under-writes.ts [--mb 200] [--every 250] [--pages all|100] [--dir /tmp/bench]
 *
 * `--pages 100` is the old copy (better-sqlite3's default 100 pages per step); `all` is today's one-step copy.
 */
import Database from "better-sqlite3";
import { randomBytes } from "node:crypto";
import { createReadStream, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
import { createGzip } from "node:zlib";
import { copyDatabase } from "../src/backup/worker.ts";

const arg = (name: string, dflt: string) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1]! : dflt; };

if (!isMainThread) {
  const { src, dest, pages } = workerData as { src: string; dest: string; pages: number | undefined };
  const stats = await copyDatabase(src, dest, pages);
  const t0 = performance.now();
  const c = new Database(dest);
  c.pragma("journal_mode = DELETE");
  const ok = (c.pragma("integrity_check") as { integrity_check: string }[])[0]!.integrity_check;
  c.close();
  const checkMs = performance.now() - t0;
  const t1 = performance.now();
  await pipeline(createReadStream(dest), createGzip({ level: 6 }), new Writable({ write(_c, _e, done) { done(); } }));
  parentPort!.postMessage({ ...stats, integrity: ok, checkMs: Math.round(checkMs), gzipMs: Math.round(performance.now() - t1) });
} else {
  const mb = Number(arg("mb", "200"));
  const every = Number(arg("every", "250"));
  const pagesArg = arg("pages", "all");
  const dir = arg("dir", "/tmp/backup-bench");
  mkdirSync(dir, { recursive: true });
  const src = join(dir, `live-${mb}.db`);
  const dest = join(dir, "copy.db");
  rmSync(dest, { force: true });
  const db = new Database(src);
  db.pragma("journal_mode = WAL");
  db.pragma("synchronous = NORMAL");
  db.exec("CREATE TABLE IF NOT EXISTS blobs (id INTEGER PRIMARY KEY, b BLOB)");
  const have = (db.prepare("SELECT COUNT(*) AS n FROM blobs").get() as { n: number }).n;
  const want = mb * 100; // 10 kB rows
  if (have < want) {
    const ins = db.prepare("INSERT INTO blobs (b) VALUES (?)");
    for (let i = have; i < want; i += 1000) db.transaction(() => { for (let j = 0; j < 1000; j++) ins.run(randomBytes(10_000)); })();
    db.pragma("wal_checkpoint(TRUNCATE)");
  }
  const pages = db.pragma("page_count", { simple: true }) as number;
  const small = db.prepare("INSERT INTO blobs (b) VALUES (?)");
  let worst = 0, over100 = 0, writes = 0;
  const timer = setInterval(() => {
    const a = performance.now();
    small.run(randomBytes(200));
    const d = performance.now() - a;
    worst = Math.max(worst, d); if (d > 100) over100++; writes++;
  }, every);
  const started = performance.now();
  const result = await new Promise<Record<string, unknown>>((resolve, reject) => {
    const w = new Worker(new URL(import.meta.url), { workerData: { src, dest, pages: pagesArg === "all" ? undefined : Number(pagesArg) } });
    w.once("message", resolve);
    w.once("error", reject);
  });
  clearInterval(timer);
  console.log(JSON.stringify({ mb, pages, every, pagesPerStep: pagesArg, ...result, runMs: Math.round(performance.now() - started), writes, worstInsertMs: Math.round(worst * 10) / 10, insertsOver100ms: over100 }));
  db.close();
  rmSync(dest, { force: true });
}
