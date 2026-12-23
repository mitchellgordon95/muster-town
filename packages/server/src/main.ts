/**
 * Process entry: open the world, seed if empty, start the tick, the HTTP/WS/MCP server, and the runtime.
 * Env (MUSTER_TOWN_<X>, or the old AGENT_TOWN_<X>): COLLECTIVE (collectives/workshop), DATA (<collective>/data),
 * EXPORT (<collective>/export), DEV, ADMIN_NAME, RUNTIME (off = a throwaway drill town: throwaway.ts). Plain PORT (collective.json port or 4321) and HOST (0.0.0.0).
 */
import { markBoot, markStop } from "./capacity.ts";
import { REPO_TOKEN_SECRET, World, ensureCalibrationSchedule, ensureDictionary, reportServerError, setServerErrorWorld } from "@muster-town/core";
import { assertNoEnvCredentials } from "@muster-town/runtime";
import { townEnv } from "@muster-town/schema";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildApp } from "./app.ts";
import { BackupJob, backupSources } from "./backup/index.ts";
import { restoreOnFirstBoot } from "./backup/restore.ts";
import { loadAuthSettings } from "./auth/index.ts";
import { Hub } from "./hub.ts";
import { Directory, directoryEnabled } from "./directory/index.ts";
import { Counters, defaultMetrics, Monitor, PingerWatch, processProbes } from "./monitor.ts";
import { DeployWatch } from "./deploy-watch.ts";
import { hostedTickCap, TickRotation } from "./ticks.ts";
import { desksFromEnv, loadEnvFile } from "./env.ts";
import { runtimeOff, startRuntimeUnlessOff } from "./throwaway.ts";
import type { RuntimeHooks } from "./context.ts";
import type { FastifyInstance } from "fastify";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
/** A collective = one instance of the town: <dir>/collective.json + <dir>/data + <dir>/export. */
const COLLECTIVE_DIR = resolve(REPO_ROOT, townEnv("COLLECTIVE") ?? "collectives/workshop");
const COLLECTIVE_JSON = join(COLLECTIVE_DIR, "collective.json");

const envKeys = loadEnvFile(join(COLLECTIVE_DIR, ".env"));
if (envKeys.length) console.log(`[server] loaded ${envKeys.length} key(s) from ${join(COLLECTIVE_DIR, ".env")}: ${envKeys.join(", ")}`);
// no model credential in the host env, or no boot: the Bank is the only auth source (a token and a key in the env let Claude Code bill the key while the town recorded the subscription: post-mortem 2026-10-30)
assertNoEnvCredentials();
const collectiveCfg = existsSync(COLLECTIVE_JSON) ? (JSON.parse(readFileSync(COLLECTIVE_JSON, "utf8")) as { port?: number; name?: string }) : {};
const PORT = Number(process.env.PORT ?? collectiveCfg.port ?? 4321);
const HOST = process.env.HOST ?? "0.0.0.0";
/** `GET /api/health` recomputes its database-backed figures this often and serves the cached copy (503 post-mortem follow-up A) */
const HEALTH_REFRESH_MS = 5_000;
const DATA_DIR = resolve(REPO_ROOT, townEnv("DATA") ?? join(COLLECTIVE_DIR, "data"));
// world.export() and the export route read it back through townEnv; set both names so either spelling sees it
process.env.MUSTER_TOWN_EXPORT = process.env.AGENT_TOWN_EXPORT = resolve(REPO_ROOT, townEnv("EXPORT") ?? join(COLLECTIVE_DIR, "export"));
// opt-in only: dev mode hands the admin token to any local browser that asks (`npm run dev` sets it)
/** the hosted collectives (docs/hosted-collectives.md): hub.db and one dir per collective, beside the Workshop's dir (/data/hosted on Fly) */
const HOSTED_DIR = resolve(DATA_DIR, "../..", "hosted");
/** MUSTER_TOWN_RUNTIME=off: a drill town restored from a copy runs no sessions and never writes to the bucket (throwaway.ts) */
const RUNTIME_OFF = runtimeOff(townEnv("RUNTIME"));
const DEV = ["1", "true", "yes"].includes((townEnv("DEV") ?? "").trim().toLowerCase());

async function main() {
  mkdirSync(DATA_DIR, { recursive: true });
  // a new volume with the backup env is a dead town's, not a new one: town.db from the newest good off-site copy before seeding
  await restoreOnFirstBoot({ dbPath: join(DATA_DIR, "town.db") });
  const world = World.open(join(DATA_DIR, "town.db"));
  // server errors with no world of their own (an event listener's throw) count in the Workshop's (gr_v3vnp2goqj); an
  // uncaught error or unhandled rejection is counted as it happens, and still ends the process as before (a monitor, not a handler)
  setServerErrorWorld(world);
  process.on("uncaughtExceptionMonitor", (err, origin) => reportServerError(origin, err, { world, stack: true }));
  const hasDataKey = world.secrets.requireWellFormedKey(); // a malformed MUSTER_TOWN_DATA_KEY stops boot here (decision-5 audit rank 9)
  const seed = world.seedDefaults({
    adminName: townEnv("ADMIN_NAME"),
    townJsonPath: COLLECTIVE_JSON,
    collectivePath: COLLECTIVE_JSON,
    dataDir: DATA_DIR,
    manualPath: join(REPO_ROOT, "docs", "manual.md"),
  });
  console.log(seed.created ? `[server] seeded collective "${collectiveCfg.name ?? "?"}" in ${DATA_DIR}` : `[server] opened collective "${collectiveCfg.name ?? "?"}" from ${DATA_DIR}`);
  // the Town Hall's Secretary, its daily ranking and weekly pattern schedules (docs/legible-delegation.md §6) and the policy
  // ledger: made once; each schedule asks for its retainer in the in-tray
  try {
    const sec = world.secretary.ensure();
    const sched = world.secretary.ensureRankSchedule();
    const weekly = world.secretary.ensurePatternSchedule();
    world.secretary.ensurePolicyLedger();
    // legible delegation steps 9-10: the town dictionary and the Planner's weekly calibration run (asks its retainer once)
    ensureDictionary(world);
    ensureCalibrationSchedule(world);
    if (sec) console.log(`[server] Secretary ${sec.id}${sched ? `, ranking schedule ${sched.id} (retainer ${sched.retainer})` : ""}${weekly ? `, pattern schedule ${weekly.id} (retainer ${weekly.retainer})` : ""}`);
  } catch (e) { console.warn(`[server] Secretary not set up: ${(e as Error).message}`); }
  const desksOverride = desksFromEnv(townEnv("DESKS"));
  if (desksOverride) {
    world.town.setDesks({ ...world.town.desks(), ...desksOverride });
    console.log(`[server] desk settings from MUSTER_TOWN_DESKS: ${Object.keys(desksOverride).join(", ")}`);
  }
  world.start(10);
  // one marker per start, before buildApp reads the last day's: GET /api/health capacity.restarts24h and lastBoot (capacity.ts);
  // its cause comes from the events since the last one, plus Fly's exit event for an unplanned boot (at most a 5 s wait)
  await markBoot(world);

  const auth = loadAuthSettings({ dataDir: DATA_DIR, port: PORT });
  // off-site backup (deploy/README.md "Backups"): local copies beside the data dir (/data/workshop/backups on Fly); inert without the env
  // each run also copies the hosted collectives' databases and uploads every town's new transcripts (backupSources)
  const backup = new BackupJob({
    db: world.db, dir: resolve(DATA_DIR, "..", "backups"), restoreOnly: RUNTIME_OFF,
    sources: () => backupSources(DATA_DIR, HOSTED_DIR), transcriptDays: () => world.desksConfig().transcriptDays ?? 90,
  });
  // in-process monitor (dc_f2hpf9u1ya): town events + Prod FYIs; outside alerts come from the VPS pinger reading /api/health (deploy/pinger)
  const counters = new Counters();
  // live vs the deploy branch's tip on GitHub (grant gr_h2iocyzfjm): only where the redeploy pulls a named branch (prod on muster.town)
  const deployBranch = townEnv("DEPLOY_BRANCH")?.trim();
  const deployWatch = deployBranch ? new DeployWatch({
    world, branch: deployBranch, live: () => world.host.commit ?? null,
    repo: () => { const m = /github\.com[/:]+([\w.-]+)\/([\w.-]+?)(?:\.git)?\/*$/.exec(world.host.repoUrl ?? world.town.get().workspace?.repoUrl ?? ""); return m ? { owner: m[1]!, repo: m[2]! } : null; },
    token: () => world.secrets.value(REPO_TOKEN_SECRET) ?? process.env.GH_TOKEN ?? null, log: (m) => console.warn(m),
  }) : null;
  // the outside pinger's last /api/health hit (gr_7tl5as3s0a): app.ts marks it, the `pinger` key and /api/health/pinger read it
  const pinger = new PingerWatch();
  const probes = processProbes(world, DATA_DIR, () => backup.snapshot(), counters, () => deployWatch?.view() ?? null, pinger);
  const monitor = new Monitor({ world, metrics: defaultMetrics(probes), counters, pinger });
  // the self-hosted towns directory (design dc_d6chojzl2a): muster.town only; behind Fly's proxy the client IP is Fly-Client-IP.
  // MUSTER_TOWN_DIRECTORY=on|off decides; unset, it is on where MUSTER_TOWN_PUBLIC_URL is muster.town (an [env] change in
  // fly.town.toml reaches the Machine only with an image deploy, the town's redeploy is code only)
  const directory = directoryEnabled(townEnv("DIRECTORY"), townEnv("PUBLIC_URL")) ? new Directory({ world, clientIpHeader: process.env.FLY_APP_NAME ? "fly-client-ip" : null }) : null;
  const runtimeMod = await loadRuntime();
  /** the server's own URL, once it listens: hosted runtimes call their MCP endpoint at <url>/<slug>/mcp */
  let url: string | null = null;
  /**
   * A hosted collective's runtime (step 5, docs/hosted-collectives.md): its own scrubbed env and claude dir, its own key only
   * (held "No key yet" without one), in-process sessions only, one at a time, its own export dir, no redeploy.
   */
  /** post-mortem 2026-10-31 item 8: one timer ticks the hosted worlds round-robin, at most MUSTER_TOWN_HOSTED_TICK_CAP per 5 s */
  const hostedTicks = new TickRotation({ cap: hostedTickCap(townEnv("HOSTED_TICK_CAP")) });
  const startHosted = async (app: FastifyInstance, w: World, slug: string, dir: string): Promise<void> => {
    if (RUNTIME_OFF || !runtimeMod || !url || app.runtime) return;
    try {
      // no timer of its own: the host's rotation ticks the hosted worlds one at a time, staggered and capped (ticks.ts)
      const rt = await runtimeMod.startRuntime({ world: w, mcpUrl: `${url}/${slug}/mcp`, repoRoot: REPO_ROOT, collective: slug, exportDir: join(dir, "export"), hosted: { dir }, intervalMs: 0 });
      app.runtime = rt;
      if (rt.tickOnce) hostedTicks.add(slug, () => rt.tickOnce!());
    } catch (e) {
      console.warn(`[server] /${slug}/ runtime not started (${e instanceof Error ? e.message : String(e)})`);
    }
  };
  // each hosted collective: its own World and app under /<slug>, its own runtime (started once the server listens), its own export
  // dir; the root's session cookie and secret (one sign-in for the whole host, step 2), its owner as its admin
  const hub: Hub = new Hub(HOSTED_DIR, async (w, row, dir) => {
    const app = await buildApp({
      world: w, dev: DEV, runtime: null, prefix: `/${row.slug}`, exportDir: join(dir, "export"),
      auth: { ...auth, admins: [], hosted: { slug: row.slug, ownerGithubId: row.ownerGithubId } },
      retire: (): unknown => hub.retire(row.slug), rename: (i) => hub.rename(row.slug, i), healthRefreshMs: HEALTH_REFRESH_MS,
    });
    // retire and shutdown close the app before its World: stop the runtime first
    app.addHook("onClose", async () => { hostedTicks.remove(row.slug); await (app.runtime?.close?.() ?? app.runtime?.stop?.()); });
    w.host.claimChecks = true; // an ask's claim checks run as it is filed (core ask-checks.ts); tests leave them off
    await startHosted(app, w, row.slug, dir);
    return app;
  });
  await hub.openAll();
  console.log(`[server] hub ${HOSTED_DIR}: ${hub.count} hosted collective(s)${hub.count ? ": " + hub.list("active").map((r) => "/" + r.slug + "/").join(", ") : ""}`);
  const app = await buildApp({ world, dev: DEV, auth, collective: basename(COLLECTIVE_DIR), backup, monitor, deployWatch, hub, directory, healthRefreshMs: HEALTH_REFRESH_MS, throwaway: RUNTIME_OFF });
  world.host.claimChecks = true; // an ask's claim checks run as it is filed (core ask-checks.ts); tests leave them off
  await app.listen({ port: PORT, host: HOST });
  url = `http://localhost:${PORT}`;
  console.log(`[server] Muster Town at ${url} (dev=${DEV})`);
  // the token itself never goes to stdout (it would land in journald): seedDefaults wrote it to <data>/admin-token (0600)
  console.log(`[server] admin (${seed.admin.name}) token: in ${join(DATA_DIR, "admin-token")}`);
  console.log(hasDataKey ? "[server] MUSTER_TOWN_DATA_KEY set: collective secrets can be stored" : "[server] no MUSTER_TOWN_DATA_KEY: collective secrets can't be stored (they are never kept in plaintext)");
  if (hasDataKey) {
    const enc = world.secrets.encryptBankSecrets();
    console.log(`[secrets] encrypted ${enc.inputs} bank inputs, ${enc.donors} donor keys`);
  } else console.log("[secrets] no MUSTER_TOWN_DATA_KEY: Bank input secrets and donor keys stay in plaintext");
  console.log(auth.githubClientId ? `[server] GitHub login on (callback ${auth.publicUrl}/auth/github/callback; ${auth.admins.length} admin login(s))` : "[server] GitHub login off (no GITHUB_CLIENT_ID/GITHUB_CLIENT_SECRET); guests are read-only");
  console.log(`[server] MCP endpoint: ${url}/mcp (agent tokens only)`);
  backup.start();
  monitor.start();
  directory?.start();
  // read the ledger tables into the finance reads' row caches once, 30 s after boot (core ledger-rows.ts, gr_e5131n0dob):
  // about 1 s on the event loop at the live size, paid here rather than by the first Bank page load after a deploy
  setTimeout(() => {
    const t0 = performance.now();
    try { world.bank.reads.finance(); console.log(`[finance] row caches warm in ${Math.round(performance.now() - t0)} ms`); } catch (e) { console.warn(`[finance] warm-up failed: ${e instanceof Error ? e.message : String(e)}`); }
  }, 30_000).unref();

  try {
    // the manager reads the live code (Read, Grep, Glob) from a snapshot under .tmp/ (gitignored)
    const rt = await startRuntimeUnlessOff(RUNTIME_OFF, async () => {
      if (!runtimeMod) throw new Error(runtimeError);
      return runtimeMod.startRuntime({ world, mcpUrl: `${url}/mcp`, repoRoot: REPO_ROOT, collective: basename(COLLECTIVE_DIR), codeDir: join(REPO_ROOT, ".tmp", "code-main") });
    });
    if (rt) { app.runtime = rt; console.log("[server] runtime started"); }
    // after the runtime: it sets world.host.commit, the live side of the compare
    deployWatch?.start();
  } catch (e) {
    console.warn(`[server] runtime not started (${e instanceof Error ? e.message : String(e)}); interrupts queue for the desk`);
  }
  // the hosted collectives opened at boot mounted before the URL was known
  for (const r of hub.list("active")) {
    const hApp = hub.match(`/${r.slug}/`), hWorld = hub.world(r.slug);
    if (hApp && hWorld) await startHosted(hApp, hWorld, r.slug, hub.dirOf(r.slug));
  }

  const shutdown = async (sig: string) => {
    console.log(`[server] ${sig}, shutting down`);
    // the stop marker: the next boot reads it as "stopped", not "unplanned" (gr_zsglqgxpew)
    try { markStop(world, sig); } catch (e) { console.warn(`[server] stop marker not written: ${(e as Error).message}`); }
    try { await app.close(); } finally { world.close(); process.exit(0); }
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

type RuntimeModule = { startRuntime: (o: { world: World; mcpUrl: string; repoRoot: string; collective: string; exportDir?: string; codeDir?: string; hosted?: { dir: string }; intervalMs?: number }) => RuntimeHooks | Promise<RuntimeHooks> };
let runtimeError = "";
async function loadRuntime(): Promise<RuntimeModule | null> {
  try {
    // variable specifier: the server typechecks and runs without it. The prebuilt server (build.mjs) ships it as dist/runtime.js.
    const runtimePkg = import.meta.url.endsWith(".ts") ? "@muster-town/runtime" : "./runtime.js";
    const mod = (await import(runtimePkg)) as Partial<RuntimeModule>;
    if (typeof mod.startRuntime !== "function") throw new Error("@muster-town/runtime does not export startRuntime");
    return mod as RuntimeModule;
  } catch (e) {
    runtimeError = e instanceof Error ? e.message : String(e);
    return null;
  }
}

main().catch((e) => {
  console.error("[server] failed to start", e);
  process.exit(1);
});
