/**
 * Browser errors (grant gr_cyqzweu6ed step 1): a panel crash (React error boundary), an uncaught error or an unhandled
 * promise rejection in a browser on the live town, posted by the page (POST /api/client-errors) and kept one row per kind.
 * A kind is its signature: the normalized message (ids, numbers, hashes and URLs blanked) and the top stack frame (function
 * and file, the build hash and line:col dropped), so the same bug on two builds or two docs is one kind with a count.
 * Counts and commits only: no user id, IP, URL query or typed text is stored. A new kind appends `client.error.new`.
 *
 * Server errors (grant gr_v3vnp2goqj step 1) share the table (`side` server, migration 136): a 500, a failed tick phase or
 * background job, a failed listener or an uncaught error in the server process, kept by kind with `where` (the route pattern
 * of a 500, the runtime's label of a tick phase or job) and `server.error.new` on a new kind. `reportServerError` is the one
 * call every catch site makes: it prints the line to stdout as before, then counts it.
 *
 * Pure core (AGENTS.md rule 8): `clientErrorOf` (the page's raw post in, a clean report or null out), `serverErrorOf`,
 * `normalizeMessage`, `topFrame`, `serverFrame` and `errorSignature` take data and return data; `recordClientError`,
 * `recordServerError`, `clientErrors` and `serverErrors` are the shell on `world.db` with the clock and the live commit
 * passed in; `reportServerError` is the shell over them with the process's clock, stdout and default world.
 */
import type { World } from "./world.ts";
import { utcDate } from "./time.ts";
import { DAY_MS } from "@muster-town/schema";

/** Where in the page it was caught: a panel's error boundary, window `error`, window `unhandledrejection`. */
const CLIENT_ERROR_SOURCES = ["panel", "error", "rejection"] as const;
type ClientErrorSource = (typeof CLIENT_ERROR_SOURCES)[number];

/** One error the page reported, cleaned: what is stored for it. */
interface ClientErrorReport { source: ClientErrorSource; message: string; frame: string; panel: string | null; route: string | null }
/** One kind as GET /api/client-errors lists it. */
interface ClientErrorKind extends ClientErrorReport {
  signature: string;
  firstCommit: string | null;
  lastCommit: string | null;
  count: number;
  firstSeen: string;
  lastSeen: string;
  /** first seen after the running server started (the latest deploy); false when the server's start is unknown */
  newSinceDeploy: boolean;
}
/**
 * `newSinceDeploy`: how many of the listed kinds were first seen after `deployedAt`, the running server's startedAt (0 when
 * unknown), so a parked step can check `GET /api/client-errors /newSinceDeploy 0` after its deploy (grant gr_cyqzweu6ed step 2).
 */
interface ClientErrorsView { from: string; to: string; deployedAt: string | null; kinds: ClientErrorKind[]; total: number; newSinceDeploy: number }

const MESSAGE_MAX = 200;
const FRAME_MAX = 120;
/** At most this many new kinds a UTC day; past it a new kind is dropped (a known kind still counts), so the table stays small. */
export const MAX_NEW_KINDS_PER_DAY = 100;
/** Kinds unseen this long are dropped as new ones arrive. */
const KEEP_DAYS = 30;

const str = (v: unknown, max: number): string => (typeof v === "string" ? v : "").slice(0, max * 4);

/**
 * A message with what varies between occurrences blanked: URLs, town ids, long hex, numbers; long quoted text (which could
 * be what someone typed) becomes "…". Whitespace collapsed, at most 200 chars.
 */
export function normalizeMessage(raw: string): string {
  return raw
    .replace(/\s+/g, " ")
    .replace(/(["'`])([^"'`]{41,})\1/g, "$1…$1")
    .replace(/\b(?:https?|wss?|blob|data):\S+/gi, "<url>")
    .replace(/\b[a-z]{2}_[a-z0-9]{10}\b/g, "<id>")
    .replace(/\b(?=[0-9a-f]*[a-f])(?=[0-9a-f]*\d)[0-9a-f]{7,}\b/gi, "<hex>")
    .replace(/\d+/g, "<n>")
    .trim()
    .slice(0, MESSAGE_MAX);
}

/** A file part with its directories, query, line:col and build hash dropped: `assets/index-Bx9_k2Qa.js:1:2345` → `index.js`. */
function fileOf(loc: string): string {
  const path = loc.replace(/[?#].*$/, "").replace(/(?::\d+)+$/, "");
  const base = path.slice(path.lastIndexOf("/") + 1);
  return base.replace(/-[A-Za-z0-9_-]{8}(?=\.[a-z]+$)/, "");
}

/**
 * The first frame of a stack, as `function (file)`: V8's `at fn (url:1:2)` / `at url:1:2` and Firefox/Safari's `fn@url:1:2`.
 * "" when the stack has no frame.
 */
export function topFrame(stack: string): string {
  for (const line of stack.split("\n")) {
    const t = line.trim();
    const v8 = /^at (?:(.+?) \()?(.+?)\)?$/.exec(t);
    const ff = !v8 && /^([^@\s]*)@(.+)$/.exec(t);
    const m = v8 || ff;
    if (!m || !/:\d+/.test(m[2])) continue;
    const fn = (m[1] ?? "").replace(/^async /, "").trim();
    const file = fileOf(m[2]);
    return (fn ? `${fn} (${file})` : file).slice(0, FRAME_MAX);
  }
  return "";
}

/** The kind's key: the normalized message and the top frame. */
export const errorSignature = (r: { source: ClientErrorSource; message: string; frame: string }): string =>
  `${r.source}: ${r.message}${r.frame ? ` @ ${r.frame}` : ""}`;

/** A panel kind or a hash route, ids blanked, at most 60 chars: `#/doc/dc_x1/2` → `#/doc/<id>/<n>`. */
function routeOf(raw: unknown): string | null {
  const s = str(raw, 60).replace(/[?].*$/, "");
  if (!s) return null;
  return s.replace(/[A-Za-z]{2}_[A-Za-z0-9_]{6,}/g, "<id>").replace(/\d+/g, "<n>").replace(/[^A-Za-z0-9#/<>:_-]/g, "").slice(0, 60) || null;
}

/** The page's raw post, cleaned; null when it names no source or no message. */
export function clientErrorOf(raw: unknown): ClientErrorReport | null {
  if (!raw || typeof raw !== "object") return null;
  const b = raw as Record<string, unknown>;
  const source = CLIENT_ERROR_SOURCES.find((s) => s === b.source);
  const message = normalizeMessage(str(b.message, MESSAGE_MAX));
  if (!source || !message) return null;
  const panel = typeof b.panel === "string" && /^[a-z][a-z-]{0,23}$/.test(b.panel) ? b.panel : null;
  return { source, message, frame: topFrame(str(b.stack, 1000)), panel, route: routeOf(b.route) };
}


/** Count one kind's occurrence on its side; a new kind gets a row and the event `ev`, within the side's daily cap. */
function recordKind(world: World, side: "browser" | "server", signature: string, row: { source: string; message: string; frame: string; panel: string | null; route: string | null; site: string | null }, o: { commit: string | null; now: number }, ev: () => { type: "client.error.new" | "server.error.new"; text: string; payload: Record<string, unknown> }): { recorded: boolean; isNew: boolean; signature: string } {
  const ts = new Date(o.now).toISOString();
  const known = world.db.prepare("UPDATE client_errors SET count = count + 1, lastSeen = ?, lastCommit = COALESCE(?, lastCommit) WHERE signature = ?").run(ts, o.commit, signature);
  if (known.changes > 0) return { recorded: true, isNew: false, signature };
  const today = (world.db.prepare("SELECT COUNT(*) AS n FROM client_errors WHERE side = ? AND firstSeen >= ?").get(side, utcDate(o.now)) as { n: number }).n;
  if (today >= MAX_NEW_KINDS_PER_DAY) return { recorded: false, isNew: false, signature };
  world.db.prepare("DELETE FROM client_errors WHERE lastSeen < ?").run(new Date(o.now - KEEP_DAYS * DAY_MS).toISOString());
  world.db.prepare("INSERT INTO client_errors (signature, side, site, source, message, frame, panel, route, firstCommit, lastCommit, count, firstSeen, lastSeen) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)")
    .run(signature, side, row.site, row.source, row.message, row.frame, row.panel, row.route, o.commit, o.commit, ts, ts);
  world.events.append(ev());
  return { recorded: true, isNew: true, signature };
}

/**
 * Count one report: a known kind adds one and takes the live commit as its last; a new kind gets a row (first and last
 * commit the live one) and a `client.error.new` event, unless today already has MAX_NEW_KINDS_PER_DAY new kinds.
 */
export function recordClientError(world: World, r: ClientErrorReport, o: { commit: string | null; now: number }): { recorded: boolean; isNew: boolean; signature: string } {
  const signature = errorSignature(r);
  return recordKind(world, "browser", signature, { ...r, site: null }, o, () => ({ type: "client.error.new", text: `A new browser error: ${signature.slice(0, 160)}${o.commit ? ` (commit ${o.commit.slice(0, 8)})` : ""}`, payload: { signature, source: r.source, panel: r.panel, commit: o.commit } }));
}

/** Mark each kind first seen after `deployedAt` (an ISO time; null = unknown, nothing is new) and count them. Pure. */
export function markNewSinceDeploy<K extends { firstSeen: string }>(kinds: K[], deployedAt: string | null): { kinds: (K & { newSinceDeploy: boolean })[]; newSinceDeploy: number } {
  const at = deployedAt ? Date.parse(deployedAt) : NaN;
  const marked = kinds.map((k) => ({ ...k, newSinceDeploy: Number.isFinite(at) && Date.parse(k.firstSeen) >= at }));
  return { kinds: marked, newSinceDeploy: marked.filter((k) => k.newSinceDeploy).length };
}

/**
 * The kinds seen in the last `hours` (default 24), most counted first; `count` is each kind's count since it was first seen.
 * `deployedAt` is the running server's startedAt: kinds first seen since then are marked new.
 */
export function clientErrors(world: World, o: { now: number; hours?: number; deployedAt?: string | null }): ClientErrorsView {
  const from = new Date(o.now - (o.hours ?? 24) * 3_600_000).toISOString();
  const rows = world.db.prepare("SELECT signature, source, message, frame, panel, route, firstCommit, lastCommit, count, firstSeen, lastSeen FROM client_errors WHERE side = 'browser' AND lastSeen >= ? ORDER BY count DESC, lastSeen DESC LIMIT 200").all(from) as Omit<ClientErrorKind, "newSinceDeploy">[];
  const deployedAt = o.deployedAt ?? null;
  const { kinds, newSinceDeploy } = markNewSinceDeploy(rows, deployedAt);
  return { from, to: new Date(o.now).toISOString(), deployedAt, kinds, total: kinds.reduce((n, k) => n + k.count, 0), newSinceDeploy };
}

// ---- server errors (grant gr_v3vnp2goqj step 1) ----

/** One error the server caught, cleaned: where it was caught and what it said. */
interface ServerErrorReport { where: string; message: string; frame: string }
/** One server kind as GET /api/server-errors lists it. */
interface ServerErrorKind extends ServerErrorReport {
  signature: string;
  firstCommit: string | null;
  lastCommit: string | null;
  count: number;
  firstSeen: string;
  lastSeen: string;
  newSinceDeploy: boolean;
}
interface ServerErrorsView { from: string; to: string; deployedAt: string | null; kinds: ServerErrorKind[]; total: number; newSinceDeploy: number }

const WHERE_MAX = 80;

/**
 * The first frame of a server stack that is the town's own code: Node's internals (`node:`) and dependencies
 * (`node_modules`) are skipped, so a throw inside a driver is named by the town's line that called it. Falls back to the
 * stack's first frame, "" when it has none.
 */
export function serverFrame(stack: string): string {
  const own = stack.split("\n").filter((l) => !/\(?node:|node_modules\//.test(l)).join("\n");
  return topFrame(own) || topFrame(stack);
}

/** What the server caught at `where`, cleaned: an Error's name (when not plain "Error") and message, or the value as text. */
export function serverErrorOf(where: string, err: unknown): ServerErrorReport {
  const e = err instanceof Error ? err : null;
  const raw = e ? `${e.name && e.name !== "Error" ? `${e.name}: ` : ""}${e.message}` : typeof err === "string" ? err : (() => { try { return JSON.stringify(err) ?? String(err); } catch { return String(err); } })();
  return {
    where: normalizeMessage(where).slice(0, WHERE_MAX) || "server",
    message: normalizeMessage(raw.slice(0, MESSAGE_MAX * 4)) || "(no message)",
    frame: e?.stack ? serverFrame(e.stack.slice(0, 4000)) : "",
  };
}

/** A server kind's key: `server: where: message @ frame`. */
export const serverErrorSignature = (r: ServerErrorReport): string => `server: ${r.where}: ${r.message}${r.frame ? ` @ ${r.frame}` : ""}`;

/** Count one server error: as recordClientError, with `server.error.new` on a new kind and the same daily cap (per side). */
export function recordServerError(world: World, r: ServerErrorReport, o: { commit: string | null; now: number }): { recorded: boolean; isNew: boolean; signature: string } {
  const signature = serverErrorSignature(r);
  return recordKind(world, "server", signature, { source: "server", message: r.message, frame: r.frame, panel: null, route: null, site: r.where }, o, () => ({
    type: "server.error.new",
    text: `A new server error at ${r.where}: ${r.message.slice(0, 140)}${o.commit ? ` (commit ${o.commit.slice(0, 8)})` : ""}`,
    payload: { signature, where: r.where, commit: o.commit },
  }));
}

/** The server kinds seen in the last `hours` (default 24), most counted first, marked new since `deployedAt`. */
export function serverErrors(world: World, o: { now: number; hours?: number; deployedAt?: string | null }): ServerErrorsView {
  const from = new Date(o.now - (o.hours ?? 24) * 3_600_000).toISOString();
  const rows = world.db.prepare(`SELECT signature, site AS "where", message, frame, firstCommit, lastCommit, count, firstSeen, lastSeen FROM client_errors WHERE side = 'server' AND lastSeen >= ? ORDER BY count DESC, lastSeen DESC LIMIT 200`).all(from) as Omit<ServerErrorKind, "newSinceDeploy">[];
  const deployedAt = o.deployedAt ?? null;
  const { kinds, newSinceDeploy } = markNewSinceDeploy(rows, deployedAt);
  return { from, to: new Date(o.now).toISOString(), deployedAt, kinds, total: kinds.reduce((n, k) => n + k.count, 0), newSinceDeploy };
}

/** The world `reportServerError` counts into when the caller names none: the server's own (set at boot), null in tests and scripts. */
let defaultWorld: World | null = null;
export function setServerErrorWorld(world: World | null): void { defaultWorld = world; }
/** true while a report is being counted: an error raised by the counting itself (a listener of its event) is only printed */
let reporting = false;

/**
 * The one call a server catch site makes: print the line to stdout as the site did before (`[tag] where: message`, or the
 * whole error with its stack when `stack`), then count it as a server kind in `o.world` (else the server's own world) with
 * the live commit. Never throws: a closed database or a failing count is printed and dropped.
 */
export function reportServerError(where: string, err: unknown, o: { world?: World | null; tag?: string; stack?: boolean; level?: "log" | "warn" | "error"; now?: number } = {}): void {
  const tag = o.tag ?? "server";
  const print = console[o.level ?? (o.stack ? "error" : "log")];
  if (o.stack) print(`[${tag}] ${where}:`, err);
  else print(`[${tag}] ${where}:`, err instanceof Error ? err.message : err);
  const world = o.world ?? defaultWorld;
  if (!world || reporting) return;
  reporting = true;
  try {
    recordServerError(world, serverErrorOf(where, err), { commit: world.host.commit ?? null, now: o.now ?? Date.now() });
  } catch (e) {
    console.log(`[${tag}] server error not counted: ${e instanceof Error ? e.message : String(e)}`);
  } finally { reporting = false; }
}
