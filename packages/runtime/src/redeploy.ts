/**
 * v1.3 redeploy (host-executed): pull main (or the deploy branch), reinstall when the lockfile changed, rebuild the web client,
 * optionally rebuild the desk image, drain (hold new work sessions and wait, up to `drainTimeoutMs`, for the host
 * sessions running in this process to end; desk work sessions are not waited for: they keep running through the restart
 * and the next server adopts them, docs/architecture.md "Redeploy"), pull again and rebuild if that moved HEAD, recreate idle desks,
 * hand the desk sessions to the next server (`adoptPath`), stop taking desk and MCP calls (`quiesce`), then exit 75
 * so `scripts/serve.sh` restarts the server.
 * Every step's start/end is a `system` event (output tail in the payload). Single-flight: a request while one runs joins
 * it (the post-drain pull picks up its commits); past that pull it is carried in the done-file and the restarted server
 * runs once more. Runs in the background.
 */
import { execFile, execFileSync } from "node:child_process";
import { closeSync, existsSync, openSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readMeminfo, type MemInfo, type World } from "@muster-town/core";
import { REDEPLOY_CHANGES_MAX, townEnv, type Event, type RedeployChange, type RedeployLive, type RedeployResult, type RedeployRun } from "@muster-town/schema";
import { DESK_IMAGE, DESK_LABEL_PREFIXES, OLD_DESK_IMAGE } from "./desk/backend.ts";

export interface CmdResult { code: number; stdout: string; stderr: string }
/** Runs one command (no shell). Injected in tests. */
export type CommandRunner = (cmd: string, args: string[], opts: { cwd: string; timeoutMs?: number; env?: Record<string, string> }) => Promise<CmdResult>;

export const realCommandRunner: CommandRunner = (cmd, args, opts) =>
  new Promise((resolve) => {
    execFile(cmd, args, { cwd: opts.cwd, timeout: opts.timeoutMs ?? 600_000, maxBuffer: 32 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: "0", ...opts.env } }, (err, stdout, stderr) => {
      const code = err ? (typeof (err as { code?: unknown }).code === "number" ? (err as { code: number }).code : 1) : 0;
      resolve({ code, stdout: String(stdout ?? ""), stderr: String(stderr || (err ? err.message : "")) });
    });
  });

/**
 * A repo lock (`.muster-town-redeploy.lock`) older than this is stale: its run died without unlinking it (the server was
 * killed mid-run, e.g. 2026-11-22 18:25Z during build web). withRepoLock takes it over; the prod watch stops waiting on it.
 */
export const REPO_LOCK_STALE_MS = 20 * 60_000;

/**
 * build web (vite) needs this much MemAvailable (MiB) to start: on the 2 GB town Machine with no swap a build started
 * lower froze the server and was OOM-killed (2026-11-22 18:29Z, dc_7lp8owphy8; grant gr_xgr8j2f9ao).
 */
const MEMORY_BUILD_MIN_MB = 800;

/** meta marker: the commit the desk image was last built (docker) or pushed (Fly) from; prod-watch.ts compares it with each tip */
export const DESK_IMAGE_MARKER = "deskImageCommit";

/** Exit code that asks scripts/serve.sh to restart the server. */
export const RESTART_EXIT_CODE = 75;

export interface RedeployDeps {
  /** lock tuning (tests): wait, poll, and stale thresholds in ms */
  lockWaitMs?: number;
  lockPollMs?: number;
  lockStaleMs?: number;
  world: World;
  /** Muster Town repo root (the server's REPO_ROOT) */
  repoRoot: string;
  /** desk container label value (`muster-town.collective`), already docker-safe */
  collective: string;
  /** desk image tag to build */
  image: string;
  /** whether this host can build the desk image (`docker build`); false on a sandbox-desk host (Fly), where the image is built elsewhere. Default true. */
  imageBuild?: boolean;
  /**
   * Sandbox-desk hosts (Fly): the env for pushing the desk image from here (`scripts/fly-desk-image.sh` on Fly's remote builder,
   * `FLY_ACCESS_TOKEN` = the host's desk-app deploy token), or null when this host has no token. Never logged.
   */
  imagePushEnv?: () => Record<string, string> | null;
  /** Sandbox-desk hosts: replace the idle desk sandboxes (home volumes kept) so each is recreated from the pushed image on next use. */
  recreateDesks?: () => Promise<{ removed: string[]; kept: string[] }>;
  /** extra env for the git commands (the collective's repo token as a credential helper); never logged */
  gitEnv?: () => Record<string, string>;
  /** branch to pull from origin (prod follows a CI-moved `prod` branch). Default: MUSTER_TOWN_DEPLOY_BRANCH, else `main`. */
  branch?: string;
  /** whether the agent has a live work session (its desk is left alone) */
  isWorking(agentId: string): boolean;
  /** agent ids with a live session in this process (host sessions, sessions still starting): the drain waits for this to be empty; default: none */
  working?(): string[];
  /** desk work sessions (session ids) that keep running through the restart: the next server adopts them (`adoptPath`). Default: none. */
  adoptable?(): string[];
  /** just before the exit: answer desk and MCP calls 503 restarting and let running ones finish (world.host.quiesce). Default: none. */
  quiesce?(): Promise<void>;
  /** agent ids with pending work that the drain's hold keeps from starting (badged in the UI); default: none */
  blocked?(): string[];
  /** hold (true) or release (false) the scheduler's new work sessions while draining */
  hold?(on: boolean): void;
  /** how long the drain waits for host sessions before restarting anyway (sessions still running are cut and re-queued at startup). Default 3 min; team-lead sessions get `drainManageMs`. */
  drainTimeoutMs?: number;
  /** drain poll period. Default 5000. */
  drainPollMs?: number;
  /**
   * The drain found `agentId` stuck (idle for more than STUCK_POLLS polls yet still counted as working): end its session
   * as orphaned and forget its live entry so the drain stops waiting for it. Default: the drain just stops counting it.
   */
  drop?(agentId: string): void;
  /** an agent that already filed its report (idle while its session wraps up, e.g. pushing) counts as stuck only after this long idle. Default 5 min. */
  drainWrapUpMs?: number;
  /**
   * Tell a session the drain waits on that the restart comes only after it ends (so it wraps up instead of polling for
   * the new build: the requester's own session otherwise deadlocks the drain). Called once per agent per drain. Default: none.
   */
  nudge?(agentId: string, text: string): void;
  /**
   * Whether the agent's live session is a meeting (a facilitation, or the manager's session held open by a 1:1). The drain
   * waits for those only `drainMeetingMs`, then restarts anyway: the restart notice goes into the meeting and the meeting
   * resumes after it (docs/meetings.md §6). Default: none are.
   */
  inMeeting?(agentId: string): boolean;
  /** how long the drain waits on meeting sessions. Default 2 min. */
  drainMeetingMs?: number;
  /**
   * Whether the agent's live session is a team-lead (manage) session working its in-tray. The drain waits for those up to
   * `drainManageMs` (longer than `drainTimeoutMs`: deploys aren't urgent, and a cut one is resumed, not redone) and
   * nudges them with `drainNudgeManage`. Default: none are.
   */
  isManage?(agentId: string): boolean;
  /** how long the drain waits on team-lead sessions. Default 8 min (DRAIN_MANAGE_MS). */
  drainManageMs?: number;
  /** the Machine's memory (/proc/meminfo), read at each step's start and end: its `memAvailableMb` goes on the step's events (grant gr_xgr8j2f9ao). Default: readMeminfo (null off Linux). */
  meminfo?(): MemInfo | null;
  /** build web waits until MemAvailable is at least this (MiB) before it starts. Default 800 (MEMORY_BUILD_MIN_MB). */
  memMinMb?: number;
  /** how long build web waits for memory before building anyway. Default 10 min. */
  memWaitMs?: number;
  /** the memory wait's poll period. Default 15 s. */
  memPollMs?: number;
  /** called just before the exit (with the commit going live): post the restart notice into live meetings. Default: none. */
  beforeRestart?(head: string | null): void;
  run?: CommandRunner;
  /** called with 75 after `exitDelayMs`; default process.exit (tests always inject one) */
  exit?: (code: number) => void;
  exitDelayMs?: number;
  /** delay before running a request the previous server carried over (it joined past the final pull). Default 10 s. */
  againDelayMs?: number;
}

/** `restart`: a deliberate restart with nothing new (the reason, logged); without it or `image`, a run that pulls nothing past the live commit ends without restarting. */
export interface RedeployRequest { image: boolean; restart?: string; requestedBy: string }

export interface Redeployer {
  redeploy(o: RedeployRequest): RedeployResult;
  running(): boolean;
  /** resolves when the in-flight redeploy (if any) has finished */
  done(): Promise<void>;
  /**
   * The runtime is stopping (its DB closes next): the in-flight run stops at its next step, drain poll or lock wait
   * without exiting, writes no more events, and this resolves once it has unwound. Later requests are refused.
   */
  stop(): Promise<void>;
  /** live state for `GET /api/admin/redeploy` */
  status(): RedeployLive;
}

/** A drain poll that finds an agent idle more than this many times in a row drops it (stale live state). */
export const STUCK_POLLS = 3;
const TERMINAL_STATES = new Set<RedeployRun["state"]>(["restarting", "done", "failed", "aborted"]);
/** Whether a redeploy event ends its run: `terminal: true`, or (events from before that field) a run state that does. */
export function isTerminalRedeployEvent(e: Pick<Event, "payload">): boolean {
  const p = e.payload as { terminal?: boolean; run?: RedeployRun };
  return p.terminal === true || (!!p.run && TERMINAL_STATES.has(p.run.state));
}

/** What the drain tells a session it waits on. */
export function drainNudge(requester: boolean): string {
  return `${requester ? "The redeploy you requested" : "A redeploy"} is waiting for your work session to end before it restarts the server. The new build cannot go live while you are running, so do not wait or poll for it: finish the step you are on, push, say in your report which commit should be live, submit the report, and stop. Verify on your next session.`;
}

/** How long the drain waits on team-lead (manage) sessions by default. */
const DRAIN_MANAGE_MS = 8 * 60_000;

/** What the drain tells a team-lead session it waits on: wrap up (stop_fork's words); if cut anyway, it resumes after the restart. */
export function drainNudgeManage(): string {
  return `A redeploy is waiting (up to ${Math.round(DRAIN_MANAGE_MS / 60_000)} min) for this team-lead session to end before it restarts the server: finish the step you are on, write your pages, and end the session (just stop: a team-lead session files no report). Don't start on new in-tray reports: they wait for the new server. If the restart cuts you anyway, this session resumes after it from where you stopped.`;
}

/** What the drain tells a facilitator it waits on: close a meeting no human is in; otherwise carry on, it resumes after the restart. */
export function drainNudgeFacilitator(): string {
  return "A redeploy is waiting a couple of minutes for this meeting before it restarts the server. If no human is taking part, wrap up now: record the decisions agreed so far with `meeting` action \"decide\", then `meeting` action \"end\" with a one-line closing, and stop. If a human is talking, carry on: when the server restarts the town posts a notice in the meeting and a new session picks it up from the transcript.";
}

/** What the drain tells the manager answering a 1:1: keep talking; a restart cuts the session and the 1:1 resumes after it. */
export function drainNudgeOneOnOne(): string {
  return "A redeploy is pending and will restart the server in a couple of minutes, possibly mid-conversation. Keep answering the 1:1 as usual; don't submit a report or stop because of it. If you are cut off, the town posts a notice in the 1:1 and a new session picks it up after the restart with the lines you missed.";
}

/** `git log` format for a run's changes: short sha, subject, body; fields split by \x1f, records by \x1e. */
const CHANGES_FORMAT = "--format=%h%x1f%s%x1f%b%x1e";

/** `git log --first-parent` output in CHANGES_FORMAT → changes (newest first). A GitHub merge commit ("Merge pull request #N from …") shows its PR title (the body's first line) and (#N). */
export function parseChanges(out: string): RedeployChange[] {
  const changes: RedeployChange[] = [];
  for (const rec of out.split("\x1e")) {
    const [sha = "", subject = "", body = ""] = rec.replace(/^\s+/, "").split("\x1f");
    if (!sha.trim()) continue;
    const pr = /^Merge pull request #(\d+) from /.exec(subject);
    const title = body.split("\n").map((l) => l.trim()).find(Boolean);
    changes.push({ sha: sha.trim(), subject: pr && title ? `${title} (#${pr[1]})` : subject.trim() });
  }
  return changes.slice(0, REDEPLOY_CHANGES_MAX);
}

/** The https page of a repo from its remote URL (scp or ssh form → https; credentials and ".git" dropped), for `<it>/commit/<sha>` links; undefined when it isn't one. */
export function repoWebUrl(url: string | undefined): string | undefined {
  if (!url) return undefined;
  let u = url.trim();
  const scp = /^[\w.-]+@([\w.-]+):(.+)$/.exec(u);
  if (scp) u = `https://${scp[1]}/${scp[2].replace(/^\/+/, "")}`;
  const ssh = /^ssh:\/\/(?:[^@/]+@)?([\w.-]+)(?::\d+)?\/(.+)$/.exec(u);
  if (ssh) u = `https://${ssh[1]}/${ssh[2]}`;
  try {
    const p = new URL(u);
    if (p.protocol !== "https:") return undefined;
    return `https://${p.host}${p.pathname.replace(/\/+$/, "").replace(/\.git$/, "")}`;
  } catch { return undefined; }
}

const changesOf = (v: unknown): RedeployChange[] | undefined =>
  Array.isArray(v) ? v.filter((c): c is RedeployChange => !!c && typeof c.sha === "string" && typeof c.subject === "string").slice(0, REDEPLOY_CHANGES_MAX) : undefined;
/** the run's change list and repo link carried from an earlier run (done-file or last event), when it has them */
const carryChanges = (prev: Partial<RedeployRun> | undefined): Pick<RedeployRun, "changes" | "repoUrl"> => {
  const changes = changesOf(prev?.changes);
  return { ...(changes ? { changes } : {}), ...(typeof prev?.repoUrl === "string" ? { repoUrl: prev.repoUrl } : {}) };
};

const TAIL = 2000;
const tail = (r: CmdResult) => (r.stdout + (r.stderr ? `\n${r.stderr}` : "")).trim().slice(-TAIL);

export function makeRedeployer(deps: RedeployDeps): Redeployer {
  const run = deps.run ?? realCommandRunner;
  const exit = deps.exit ?? ((code: number) => process.exit(code));
  const cwd = deps.repoRoot;
  const buildImage = deps.imageBuild !== false;
  const gitEnv = () => deps.gitEnv?.() ?? {};
  const branch = deps.branch ?? townEnv("DEPLOY_BRANCH")?.trim() ?? "main";
  let flight: Promise<void> | null = null;
  /** set by stop(): nothing touches the world (its DB is closing) and the run unwinds */
  let stopped = false;
  let carriedTimer: ReturnType<typeof setTimeout> | null = null;
  let held = false;
  let run_: RedeployRun = { state: "running", requestedBy: "", commits: null, working: [], blocked: [] };
  /** the in-flight request (a joining request may turn on its image) */
  let cur: RedeployRequest | null = null;
  /** set once the run is past its final pull: a request then needs another run after the restart */
  let finalPulled = false;
  let again: RedeployRequest | null = null;
  /** a request the previous server carried over in its done-file: started shortly after this one is up */
  let carried: RedeployRequest | null = null;

  /** every event carries the run; the last one of a run (restarting, failed, done, aborted) also says `terminal: true` */
  const say = (text: string, payload: Record<string, unknown> = {}) => {
    if (stopped) return;
    deps.world.events.append({ type: "system", text, payload: { redeploy: true, run: { ...run_ }, ...(TERMINAL_STATES.has(run_.state) ? { terminal: true } : {}), ...payload } });
  };
  /** thrown out of the run once stop() is called: the catch below says nothing (say is off) */
  const halt = () => { if (stopped) throw new Error("redeploy stopped: the runtime is shutting down"); };
  let phase = "idle";
  let since: string | null = null;
  const setPhase = (p: string) => { phase = p; since = p === "idle" ? null : new Date().toISOString(); };
  const fail = () => { run_ = { ...run_, state: "failed", working: [], blocked: [] }; };

  // The restart's marker (written just before exit 75): the new server announces the redeploy finished.
  // Per collective, since several share one checkout.
  const donePath = join(cwd, `.muster-town-redeploy-done-${deps.collective}.json`);
  // the first restart after the rename was written by the old code under the old name (drop in rename P6)
  const oldDonePath = join(cwd, `.agent-town-redeploy-done-${deps.collective}.json`);
  try {
    const path = existsSync(donePath) ? donePath : oldDonePath;
    const prev = JSON.parse(readFileSync(path, "utf8")) as Partial<RedeployRun> & { again?: RedeployRequest };
    unlinkSync(path);
    const head = typeof prev.head === "string" ? prev.head : undefined;
    run_ = { state: "done", requestedBy: String(prev.requestedBy ?? ""), commits: typeof prev.commits === "number" ? prev.commits : null, working: [], blocked: [], ...(head ? { head } : {}), ...carryChanges(prev) };
    const n = run_.commits;
    say(`Redeploy finished: the server is back up${n === null ? "" : ` with ${n} new change${n === 1 ? "" : "s"}`}${head ? ` at ${head.slice(0, 7)}` : ""}`, { phase: "done", head: head ?? null });
    if (prev.again) carried = { image: !!prev.again.image, ...(prev.again.restart ? { restart: String(prev.again.restart) } : {}), requestedBy: String(prev.again.requestedBy ?? "") };
  } catch { /* no restart pending */ }

  // A server restarted directly (not by the redeploy's exit 75) mid-run leaves its last event non-terminal, so the
  // event-derived banner would wait forever: close the run.
  try {
    const last = deps.world.events.latestWith("system", "redeploy");
    if (last && !isTerminalRedeployEvent(last)) {
      const prevRun = (last.payload as { run?: RedeployRun }).run;
      run_ = { state: "aborted", requestedBy: prevRun?.requestedBy ?? "", commits: prevRun?.commits ?? null, working: [], blocked: [], ...carryChanges(prevRun) };
      say("Redeploy: ended by a server restart (the run was interrupted)", { phase: "end", terminal: true, ok: false, aborted: true });
    }
  } catch (e) { console.log("[runtime] redeploy startup check:", e instanceof Error ? e.message : e); }

  /** the Machine's MemAvailable in MiB now, or null (off Linux, unreadable): every step event carries it */
  const memMb = (): number | null => { try { return (deps.meminfo ?? readMeminfo)()?.memAvailableMb ?? null; } catch { return null; } };

  /**
   * Before build web: while MemAvailable is under `memMinMb`, say so and poll until it is back or `memWaitMs` has passed,
   * then build anyway (with an event). No reading (off Linux) means no wait.
   */
  async function waitForMemory(label: string): Promise<void> {
    const min = deps.memMinMb ?? MEMORY_BUILD_MIN_MB;
    let mb = memMb();
    if (mb === null || mb >= min) return;
    const waitMs = deps.memWaitMs ?? 10 * 60_000;
    const pollMs = deps.memPollMs ?? 15_000;
    const t0 = Date.now();
    setPhase(`waiting for memory${label}`);
    say(`Redeploy: waiting for memory (${mb} MB available, build web needs ${min} MB)`, { step: "waiting for memory", phase: "start", memAvailableMb: mb, memMinMb: min });
    while (mb !== null && mb < min && Date.now() - t0 < waitMs) {
      await new Promise<void>((r) => setTimeout(r, Math.min(pollMs, Math.max(1, waitMs - (Date.now() - t0)))));
      halt();
      mb = memMb();
    }
    const waitedS = Math.round((Date.now() - t0) / 1000);
    if (mb === null || mb >= min) say(`Redeploy: memory back after ${waitedS} s (${mb ?? "?"} MB available)`, { step: "waiting for memory", phase: "end", ok: true, memAvailableMb: mb, waitedS });
    else say(`Redeploy: still ${mb} MB available after ${waitedS} s; building web anyway`, { step: "waiting for memory", phase: "end", ok: false, timedOut: true, memAvailableMb: mb, waitedS });
  }

  /** One step: start event, run, end event. Returns the result, or null (after a failure event) on a non-zero exit. */
  async function step(label: string, cmd: string, args: string[], timeoutMs: number, okNote?: () => Promise<string>): Promise<CmdResult | null> {
    halt();
    setPhase(label);
    say(`Redeploy: ${label} …`, { step: label, phase: "start", memAvailableMb: memMb() });
    const r = await run(cmd, args, { cwd, timeoutMs, ...(cmd === "git" ? { env: gitEnv() } : {}) });
    if (r.code !== 0) {
      fail();
      say(`Redeploy: ${label} … failed (exit ${r.code})`, { step: label, phase: "end", ok: false, code: r.code, output: tail(r), memAvailableMb: memMb() });
      return null;
    }
    const note = okNote ? await okNote() : "";
    say(`Redeploy: ${label} … ok${note ? ` (${note})` : ""}`, { step: label, phase: "end", ok: true, code: 0, output: tail(r), memAvailableMb: memMb() });
    return r;
  }

  async function go(o: RedeployRequest): Promise<void> {
    say(`Redeploy requested by ${o.requestedBy}${o.image ? " (with the desk image)" : ""}${o.restart ? ` (restart: ${o.restart})` : ""}`,
      { phase: "requested", requestedBy: o.requestedBy, image: o.image, ...(o.restart ? { restart: o.restart } : {}) });

    // (a) pull the deploy branch; a dirty tree aborts
    setPhase("git status");
    const status = await run("git", ["status", "--porcelain"], { cwd, timeoutMs: 30_000 });
    if (status.code !== 0 || status.stdout.trim()) {
      fail();
      say(status.code !== 0 ? `Redeploy: aborted, git status failed (exit ${status.code})` : "Redeploy: aborted, the working tree is dirty",
        { step: "git status", phase: "end", ok: false, code: status.code, output: tail(status) });
      return;
    }
    const head = async () => (await run("git", ["rev-parse", "HEAD"], { cwd, timeoutMs: 30_000 })).stdout.trim();
    const before = await head();
    /** commits since `from`, whether package-lock.json changed, and the deploy branch's own commits (the HUD card's lines) */
    const since = async (from: string) => {
      const count = Number((await run("git", ["rev-list", "--count", `${from}..HEAD`], { cwd, timeoutMs: 30_000 })).stdout.trim()) || 0;
      const lock = !!(await run("git", ["diff", "--name-only", from, "HEAD", "--", "package-lock.json"], { cwd, timeoutMs: 30_000 })).stdout.trim();
      if (!count) return { count, lock, changes: [] as RedeployChange[] };
      const log = await run("git", ["log", "--first-parent", `-n${REDEPLOY_CHANGES_MAX}`, CHANGES_FORMAT, `${from}..HEAD`], { cwd, timeoutMs: 30_000 });
      return { count, lock, changes: log.code === 0 ? parseChanges(log.stdout) : [] };
    };
    const repoUrl = repoWebUrl(deps.world.host.repoUrl ?? deps.world.town.get().workspace?.repoUrl);
    let lockChanged = false;
    const pulled = await step(`git pull --rebase origin ${branch}`, "git", ["pull", "--rebase", "origin", branch], 300_000, async () => {
      if (!before) return "";
      const d = await since(before);
      run_ = { ...run_, commits: d.count, changes: d.changes, ...(repoUrl ? { repoUrl } : {}) };
      lockChanged = d.lock;
      return `${d.count} commit${d.count === 1 ? "" : "s"}`;
    });
    if (!pulled) return;

    // (a2) nothing new: the checkout is at the commit this server runs (CI moves the deploy branch; a redeploy right after a
    // merge, before CI has, found nothing and only restarted). End without a restart unless an image or a reason asks for one.
    // Compared with the running commit, not the pre-pull HEAD: a checkout pulled ahead of the server earlier still restarts.
    const liveCommit = deps.world.host.commit ?? null;
    const now = liveCommit && !o.image && !o.restart ? await head() : null;
    // re-read the request after the await: a request that joined meanwhile may have asked for the image or a restart
    if (liveCommit && !o.image && !o.restart) {
      if (now && now === liveCommit) {
        run_ = { ...run_, state: "done", commits: 0, changes: [], working: [], blocked: [], head: now };
        say(`Redeploy: nothing new on ${branch} (live ${now.slice(0, 7)}); no restart. CI promotes a green main to ${branch} and the server pulls it by itself. Give restart: "<reason>" for a deliberate restart.`,
          { step: "nothing new", phase: "end", ok: true, noop: true, head: now });
        return;
      }
    }

    /** (b) reinstall only when the lockfile changed, (c) the web client, (d) the desk image when asked (and not built yet) */
    let imageBuilt = false;
    /** sandbox-desk hosts: the env to push the desk image with (null: no token here) */
    const pushEnv = buildImage ? null : deps.imagePushEnv?.() ?? null;
    /** records the commit the desk image now holds (the checkout's HEAD, which the build context was) */
    async function markImage(): Promise<void> {
      const at = await head();
      try { if (at) deps.world.town.setMarker(DESK_IMAGE_MARKER, at); } catch (e) { console.log("[runtime] desk image marker:", e instanceof Error ? e.message : e); }
    }
        async function rebuild(lock: boolean, label = ""): Promise<boolean> {
      if (lock) {
        // --include=dev: the server (tsx) and the web build (vite) run on devDependencies, whatever NODE_ENV says
        if (!(await step(`npm install${label}`, "npm", ["install", "--include=dev", "--no-audit", "--no-fund"], 900_000))) return false;
      } else {
        say(`Redeploy: npm install${label} … skipped (package-lock.json unchanged)`, { step: "npm install", phase: "end", ok: true, skipped: true });
      }
      // waits for memory first, and runs at low CPU priority so the live server keeps answering (gr_xgr8j2f9ao)
      await waitForMemory(label);
      if (!(await step(`build web${label}`, "nice", ["-n", "10", "npm", "run", "build", "--workspace", "packages/web"], 600_000))) return false;
      // the prebuilt server the Fly entrypoint starts (server/build.mjs, about a second): built before the drain, so a failure stops here
      if (!(await step(`build server${label}`, "npm", ["run", "build", "--workspace", "packages/server"], 300_000))) return false;
      if (o.image && buildImage) {
        if (!(await step(`docker build desk image${label}`, "docker", ["build", ...imageTags(deps.image).flatMap((t) => ["-t", t]), "-f", "packages/desk/Dockerfile", "."], 3_600_000))) return false;
        imageBuilt = true;
        await markImage();
      }
      if (o.image && !buildImage && pushEnv) {
        // Fly's remote builder; a failed push doesn't hold the code deploy: the desks just keep their image
        const label2 = `push desk image${label}`;
        setPhase(label2);
        say(`Redeploy: ${label2} …`, { step: label2, phase: "start" });
        const r = await run("bash", ["scripts/fly-desk-image.sh"], { cwd, timeoutMs: 3_600_000, env: pushEnv });
        if (r.code === 0) { imageBuilt = true; await markImage(); }
        say(`Redeploy: ${label2} … ${r.code === 0 ? "ok" : `failed (exit ${r.code}); the desks keep their image`}`, { step: label2, phase: "end", ok: r.code === 0, code: r.code, output: tail(r) });
      }
      return true;
    }
    if (o.image && !buildImage && !pushEnv) {
      say("Redeploy: desk image … skipped (this host runs sandbox desks and has no desk-app deploy token, FLY_DESKS_ACCESS_TOKEN, in its env or Town Hall → Secrets; push it from outside, see fly.desk.toml)", { step: "push desk image", phase: "end", ok: true, skipped: true });
    }
    if (!(await rebuild(lockChanged))) return;

    // (e) drain: no new work sessions; wait for the host sessions running in this process to end (a restart would orphan
    // them). Desk work sessions are not in `working`: they run in their desks and the next server adopts them.
    setPhase("drain");
    deps.hold?.(true);
    held = true;
    const working = () => deps.working?.() ?? [];
    const names = (ids: string[]) => ids.map((id) => deps.world.agents.get(id)?.name ?? id).join(", ");
    const timeoutMs = deps.drainTimeoutMs ?? 3 * 60_000;
    const manageMs = Math.max(timeoutMs, deps.drainManageMs ?? DRAIN_MANAGE_MS);
    const isManage = (id: string) => { try { return !!deps.isManage?.(id); } catch { return false; } };
    const blocked = () => deps.blocked?.() ?? [];
    let left = working();
    if (left.length) {
      run_ = { ...run_, state: "scheduled", working: left, blocked: blocked() };
      const requester = left.find((id) => deps.world.agents.get(id)?.name === o.requestedBy);
      say(`Redeploy: draining, waiting for ${left.length} session(s) to end: ${names(left)} (up to ${Math.round((left.some(isManage) ? manageMs : timeoutMs) / 60_000)} min)${requester ? `; ${o.requestedBy} requested it and is still running, so it waits for them too` : ""}`, { step: "drain", phase: "start", working: left, ...(requester ? { requester } : {}) });
      // each session waited on is told once, so nobody sits polling for a restart that waits on them
      const nudged = new Set<string>();
      const nudge = (ids: string[]) => {
        for (const id of ids) {
          if (nudged.has(id)) continue;
          nudged.add(id);
          try { deps.nudge?.(id, isManage(id) ? drainNudgeManage() : drainNudge(id === requester)); } catch (e) { console.log("[runtime] drain nudge:", e instanceof Error ? e.message : e); }
        }
      };
      nudge(left);
      const start = Date.now();
      const until = start + timeoutMs;
      /** team-lead sessions are waited on longer; the others only until `until` */
      const manageUntil = start + manageMs;
      const deadline = () => (left.some(isManage) ? manageUntil : until);
      /** sessions past `until` the drain stopped waiting for while it waits on team-lead sessions: cut by the restart */
      const overdue = new Set<string>();
      const meetingsUntil = Date.now() + (deps.drainMeetingMs ?? 2 * 60_000);
      /** meeting sessions the drain stopped waiting for: they are cut by the restart and resume after it */
      const cut = new Set<string>();
      /** consecutive polls each agent was seen not `working`, and since when */
      const idle = new Map<string, { polls: number; since: number }>();
      const dropped = new Set<string>();
      while (left.length && Date.now() < deadline()) {
        await new Promise<void>((r) => setTimeout(r, Math.min(deps.drainPollMs ?? 5000, Math.max(1, deadline() - Date.now()))));
        halt();
        left = working().filter((id) => !dropped.has(id) && !cut.has(id) && !overdue.has(id));
        // past the usual wait only team-lead sessions hold the restart (up to drainManageMs)
        if (Date.now() >= until) {
          const other = left.filter((id) => !isManage(id));
          if (other.length && left.some(isManage)) {
            for (const id of other) overdue.add(id);
            left = left.filter((id) => !overdue.has(id));
            say(`Redeploy: not waiting longer for ${names(other)}; still waiting for team-lead session(s): ${names(left)}`, { step: "drain", phase: "drain", overdue: other });
          }
        }
        // a meeting doesn't hold the deploy: past its grace, post the notice, restart, resume (a human may talk for an hour)
        if (Date.now() >= meetingsUntil) {
          const meeting = left.filter((id) => { try { return !!deps.inMeeting?.(id); } catch { return false; } });
          if (meeting.length) {
            for (const id of meeting) cut.add(id);
            left = left.filter((id) => !cut.has(id));
            say(`Redeploy: not waiting longer for meeting session(s): ${names(meeting)}; their meetings get a notice and resume after the restart`, { step: "drain", phase: "drain", meetings: meeting });
          }
        }
        // stale live state: an agent that is idle poll after poll isn't really working (its desk died, its session
        // was orphaned). One that filed its report may still be wrapping up (pushing), so it gets a grace period.
        for (const id of left) {
          const a = deps.world.agents.get(id);
          // a facilitator is `in-meeting` or idle while it runs the meeting, never `working`: its running facilitate row says it is busy
          const facilitating = !!deps.world.sessions.first("agentId = ? AND status = 'running' AND purpose = 'facilitate'", [id]);
          if (!a || a.status === "working" || facilitating) { idle.delete(id); continue; }
          const seen = idle.get(id) ?? { polls: 0, since: Date.now() };
          seen.polls++;
          idle.set(id, seen);
          const reported = !!deps.world.sessions.first("agentId = ? AND status = 'running' AND purpose = 'work'", [id], "ORDER BY startedAt DESC")?.reportId;
          if (seen.polls <= STUCK_POLLS || (reported && Date.now() - seen.since < (deps.drainWrapUpMs ?? 5 * 60_000))) continue;
          dropped.add(id);
          say(`Redeploy: drain stuck on ${a.name} (idle but still counted); dropping`, { step: "drain", phase: "drain", stuck: true, agentId: id });
          try { deps.drop?.(id); } catch (e) { console.log("[runtime] drain drop:", e instanceof Error ? e.message : e); }
        }
        left = left.filter((id) => !dropped.has(id));
        nudge(left);
        // tell the UI when the set of sessions waited on, or of agents held, changes
        const now = blocked();
        if (left.length && (left.join() !== run_.working.join() || now.join() !== run_.blocked.join())) {
          run_ = { ...run_, working: left, blocked: now };
          say(`Redeploy: still waiting for ${left.length} session(s): ${names(left)}${now.length ? `; holding work for ${names(now)}` : ""}`, { step: "drain", phase: "wait" });
        }
      }
      const late = [...overdue, ...left];
      say(late.length ? `Redeploy: drain timed out, restarting anyway; still running (stopped and re-queued at startup): ${names(late)}` : "Redeploy: drain … ok (no sessions running)",
        { step: "drain", phase: "end", ok: !late.length, working: late });
    }

    // (e2) pull again: the sessions just drained usually pushed on their way out. A failed pull keeps the preflight's
    // build; a failed rebuild of what it pulled fails the run (the tree is past the build).
    setPhase("git pull again");
    const mid = await head();
    finalPulled = true;
    const again2 = await run("git", ["pull", "--rebase", "origin", branch], { cwd, timeoutMs: 300_000, env: gitEnv() });
    if (again2.code !== 0) {
      say(`Redeploy: pull again after the drain … failed (exit ${again2.code}); restarting with what was pulled before`, { step: "git pull again", phase: "end", ok: false, code: again2.code, output: tail(again2) });
    } else {
      const d = mid ? await since(mid) : { count: 0, lock: false, changes: [] as RedeployChange[] };
      if (d.count) {
        run_ = { ...run_, commits: (run_.commits ?? 0) + d.count, changes: [...d.changes, ...(run_.changes ?? [])].slice(0, REDEPLOY_CHANGES_MAX), ...(repoUrl ? { repoUrl } : {}) };
        say(`Redeploy: pull again after the drain … ok (${d.count} more commit${d.count === 1 ? "" : "s"})`, { step: "git pull again", phase: "end", ok: true, code: 0, output: tail(again2) });
        if (!(await rebuild(d.lock, " (again)"))) return;
      } else {
        say("Redeploy: pull again after the drain … ok (no new commits)", { step: "git pull again", phase: "end", ok: true, code: 0 });
        // a request that joined during the drain may have asked for the image
        if (o.image && (buildImage || pushEnv) && !imageBuilt && !(await rebuild(false, " (again)"))) return;
      }
    }

    // (f) recreate idle desks (home volumes kept; a desk is recreated from the new image on next use)
    if (o.image && buildImage) {
      setPhase("recreate desks");
      // desks made before the rename carry agent-town.* labels, newer ones muster-town.*: list both (drop the old in P6)
      const lines: string[] = [];
      for (const args of deskListArgs(deps.collective)) lines.push(...(await run("docker", args, { cwd, timeoutMs: 60_000 })).stdout.split("\n"));
      const removed: string[] = [], kept: string[] = [], seen = new Set<string>();
      for (const line of lines.map((l) => l.trim()).filter(Boolean)) {
        const [name, agentId] = line.split("\t");
        if (!name || seen.has(name)) continue;
        seen.add(name);
        if (agentId && deps.isWorking(agentId)) { kept.push(name); continue; }
        const rm = await run("docker", ["rm", "-f", name], { cwd, timeoutMs: 60_000 });
        (rm.code === 0 ? removed : kept).push(name);
      }
      say(`Redeploy: removed ${removed.length} idle desk container(s)${kept.length ? `, kept ${kept.length}` : ""}`, { step: "recreate desks", phase: "end", ok: true, removed, kept });
    }
    if (o.image && !buildImage && imageBuilt && deps.recreateDesks) {
      setPhase("recreate desks");
      try {
        const { removed, kept } = await deps.recreateDesks();
        say(`Redeploy: removed the desk Machines of ${removed.length} idle resident(s), home volumes kept; each is recreated from the new image on next use${kept.length ? `; kept ${kept.length} working` : ""}`, { step: "recreate desks", phase: "end", ok: true, removed, kept });
      } catch (e) {
        say(`Redeploy: recreate desks … failed (${e instanceof Error ? e.message : String(e)})`, { step: "recreate desks", phase: "end", ok: false });
      }
    }

    // (g) restart: give the HTTP response and the events a moment to flush
    setPhase("restarting");
    const live = await head();
    run_ = { ...run_, state: "restarting", working: [], blocked: [], ...(live ? { head: live } : {}) };
    try { writeFileSync(donePath, JSON.stringify({ ...run_, ...(again ? { again } : {}) })); } catch { /* no repo dir (tests): the UI just won't hear "done" */ }
    const adopt = deps.adoptable?.() ?? [];
    if (adopt.length) {
      try { writeFileSync(adoptPath(cwd, deps.collective), JSON.stringify({ sessions: adopt, at: new Date().toISOString() })); } catch { /* no repo dir (tests) */ }
    }
    try { deps.beforeRestart?.(live); } catch (e) { console.log("[runtime] restart notice:", e instanceof Error ? e.message : e); }
    say(`Redeploy: restarting server${adopt.length ? `; ${adopt.length} desk session(s) keep running and are adopted after it` : ""}`, { step: "restart", phase: "end", ok: true, adopt });
    await new Promise<void>((r) => setTimeout(r, deps.exitDelayMs ?? 500));
    halt();
    try { await deps.quiesce?.(); } catch (e) { console.log("[runtime] quiesce:", e instanceof Error ? e.message : e); }
    try { unlinkSync(lockPath); } catch { /* already gone */ }
    exit(RESTART_EXIT_CODE);
  }

  /**
   * Several collectives share one checkout; two redeploys at once corrupt each other's git state
   * ("Cannot rebase onto multiple branches"). A lock file in the repo root serialises them across processes.
   */
  const lockPath = join(cwd, ".muster-town-redeploy.lock");
  /** a collective still on pre-rename code locks under the old name: wait for it too (drop in rename P6) */
  const oldLockPath = join(cwd, ".agent-town-redeploy.lock");
  async function withRepoLock<T>(fn: () => Promise<T>): Promise<T> {
    const started = Date.now();
    let locked = false;
    const isStale = (p: string) => { try { return Date.now() - statSync(p).mtimeMs > (deps.lockStaleMs ?? REPO_LOCK_STALE_MS); } catch { return true; } };
    for (;;) {
      if (!existsSync(oldLockPath) || isStale(oldLockPath)) {
        try { closeSync(openSync(lockPath, "wx")); locked = true; break; } catch (e) {
          const code = (e as NodeJS.ErrnoException).code;
          if (code === "ENOENT") break; // no such repo dir (tests with a fake root): nothing to lock
          if (code !== "EEXIST") throw e;
          if (isStale(lockPath)) { try { unlinkSync(lockPath); } catch { /* raced */ } continue; }
        }
      }
      if (Date.now() - started > (deps.lockWaitMs ?? 10 * 60_000)) throw new Error(`another redeploy holds ${lockPath}`);
      if (Date.now() - started < 1000) say("Redeploy: waiting for another collective's redeploy to finish", { step: "lock", phase: "wait" });
      await new Promise((r) => setTimeout(r, deps.lockPollMs ?? 3000));
      halt();
    }
    try { return await fn(); } finally { if (locked) { try { unlinkSync(lockPath); } catch { /* already gone */ } } }
  }

  const self: Redeployer = {
    redeploy(o) {
      if (stopped) return { started: false };
      if (flight && cur) {
        // join the running one: its post-drain pull picks up anything pushed by now. Past that pull, run again after the restart.
        if (!finalPulled) {
          if (o.image) cur.image = true;
          if (o.restart && !cur.restart) cur.restart = o.restart;
          say(`Redeploy: ${o.requestedBy}'s request joins the running one`, { phase: "joined", requestedBy: o.requestedBy, image: o.image, ...(o.restart ? { restart: o.restart } : {}) });
        } else {
          const restart = o.restart ?? again?.restart;
          again = { image: !!(again?.image || o.image), ...(restart ? { restart } : {}), requestedBy: o.requestedBy };
          say(`Redeploy: ${o.requestedBy}'s request will run again after this restart`, { phase: "joined", requestedBy: o.requestedBy, image: o.image, ...(o.restart ? { restart: o.restart } : {}), again: true });
        }
        return { queued: true };
      }
      cur = { ...o };
      finalPulled = false;
      setPhase("requested");
      run_ = { state: "running", requestedBy: o.requestedBy, commits: null, working: [], blocked: [] };
      const req = cur;
      flight = withRepoLock(() => go(req))
        .catch((e) => { fail(); say(`Redeploy: failed (${e instanceof Error ? e.message : String(e)})`, { ok: false }); })
        .finally(() => {
          flight = null;
          cur = null;
          setPhase("idle");
          // a failed run drops the requests that joined it (they saw the failure event)
          again = null;
          // only reached without a real exit (failure, stop, or tests): let the scheduler start sessions again
          if (held) { held = false; if (!stopped) deps.hold?.(false); }
        });
      return { started: true };
    },
    running: () => !!flight,
    done: () => flight ?? Promise.resolve(),
    async stop() {
      stopped = true;
      if (carriedTimer) clearTimeout(carriedTimer);
      await (flight ?? Promise.resolve());
    },
    status: () => ({
      running: !!flight, phase: flight ? phase : "idle", since: flight ? since : null,
      waitingFor: flight && phase === "drain" ? run_.working.map((id) => deps.world.agents.get(id)?.name ?? id) : [],
    }),
  };
  if (carried) {
    const o = carried;
    carriedTimer = setTimeout(() => { if (!flight) self.redeploy(o); }, deps.againDelayMs ?? 10_000);
    carriedTimer.unref?.();
  }
  return self;
}

/** The file a restarting server lists its running desk sessions in, for the next server to adopt (per collective). */
export function adoptPath(repoRoot: string, collective: string): string {
  return join(repoRoot, `.muster-town-adopt-${collective}.json`);
}

/** A file this old was left by a crash or an aborted exit, not the restart just now: its sessions aren't adopted. */
export const ADOPT_MAX_AGE_MS = 10 * 60_000;

/**
 * The desk sessions the previous server handed over (and the file removed), or null when there was no hand-over: no file, a stale
 * one or an unreadable one. null means the previous server stopped uncleanly (a crash, an OOM kill, a redeploy that died mid-build)
 * and the caller adopts every running desk work session on probation instead.
 */
export function takeAdoptable(repoRoot: string, collective: string, now = Date.now()): string[] | null {
  const path = adoptPath(repoRoot, collective);
  let v: { sessions?: unknown; at?: unknown };
  try {
    v = JSON.parse(readFileSync(path, "utf8")) as typeof v;
  } catch {
    return null;
  }
  try { unlinkSync(path); } catch { /* gone already */ }
  if (typeof v.at !== "string" || now - Date.parse(v.at) > ADOPT_MAX_AGE_MS || !Array.isArray(v.sessions)) return null;
  return v.sessions.filter((s): s is string => typeof s === "string");
}

/** HEAD of the checkout at `repoRoot` (the code this server started from), or null when it isn't a git checkout. */
export function gitHead(repoRoot: string): string | null {
  try { return execFileSync("git", ["rev-parse", "HEAD"], { cwd: repoRoot, timeout: 10_000, stdio: ["ignore", "pipe", "ignore"] }).toString().trim() || null; } catch { return null; }
}

/** Whether `sha` is in the history of `head` (`git merge-base --is-ancestor`); false when unknown here (not pulled yet). The checkout only changes on a pull, which precedes a restart, so a result holds for this server's life. */
export function isAncestor(repoRoot: string, sha: string, head: string): boolean {
  try { execFileSync("git", ["merge-base", "--is-ancestor", sha, head], { cwd: repoRoot, timeout: 10_000, stdio: "ignore" }); return true; } catch { return false; }
}

/** `docker build` tags: the default desk image is also tagged with its pre-rename name, so either name in desks.image works (drop in P6). */
export function imageTags(image: string): string[] {
  return image === DESK_IMAGE || image === OLD_DESK_IMAGE ? [image, image === DESK_IMAGE ? OLD_DESK_IMAGE : DESK_IMAGE] : [image];
}

/** `docker ps` argv listing a collective's desks as `<name>\t<agentId>`, once per label prefix (docker ANDs label filters, so one query can't OR them). */
function deskListArgs(collective: string): string[][] {
  return DESK_LABEL_PREFIXES.map((p) => ["ps", "-a", "--filter", `label=${p}.collective=${collective}`, "--filter", `label=${p}.desk=1`,
    "--format", `{{.Names}}\t{{.Label "${p}.agent"}}`]);
}
