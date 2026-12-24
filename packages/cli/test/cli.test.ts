import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = resolve(HERE, "../src/index.ts");
const TSX = resolve(HERE, "../../../node_modules/.bin/tsx");
const AGENT = "tok_agent_secret";
const USER = "tok_user_secret";

interface Seen { method: string; path: string; auth: string | undefined; body: unknown }
let seen: Seen[] = [];
let digest: unknown = null;
let forkReads = 0;

// every fork, live (gr_3dikrfbrn7 step 3): one fork whose tokens climb on each read, one not started
const forkView = (tokens: number) => ({
  fork: { id: "ag_f1", name: "Pix 1", status: "working" }, building: { id: "workshop", name: "Town Workshop" },
  assignment: { id: "as_one", title: "Every fork, live", lane: "grant", grantId: "gr_cli", sourceId: null, status: "active" },
  session: { id: "se_1", status: "running", startedAt: "2026-12-23T21:00:00.000Z", endedAt: null, minutes: 12, adjustedTokensSoFar: tokens, reportId: null },
  lastThought: { at: "2026-12-23T21:11:00.000Z", text: "Tests pass; now the report." },
  calls: [
    { at: "2026-12-23T21:10:00.000Z", tool: "Read", what: "Read", input: "file_path: /repo/a.ts", result: "no such file", isError: true },
    { at: "2026-12-23T21:11:30.000Z", tool: "Bash", what: "Bash", input: "command: npm test", result: "Tests 42 passed", isError: false },
  ],
  note: "Calls oldest first.",
});
const forkStarting = { fork: { id: "ag_f2", name: "Kelly 3", status: "idle" }, building: { id: "bl_on", name: "Onboarding" }, assignment: null, session: null, lastThought: null, calls: [], note: "Kelly 3 has no session yet (its desk is starting)." };

// the decision queue's fixtures (gr_3dikrfbrn7 step 2): ranked out of order, one deferred, one unranked, one not mine
const T0 = "2026-12-20T10:00:00.000Z";
const mkAsk = (id: string, o: Record<string, unknown> = {}) => ({
  id, type: "money", targetKind: "grant", targetId: null, buildingId: "workshop", sourceDocId: null, sourceEntryId: null, renderedSeq: null,
  title: `Title of ${id}`, body: `Body of ${id}.`, branches: [{ label: "Fund", action: "fund" }, { label: "Reject", action: "reject" }],
  recommendation: `Fund ${id}.`, claims: [], status: "open", decidedBy: null, decidedAt: null, decision: null, retiredBy: null, foldedInto: null,
  deferredUntil: null, createdAt: T0, updatedAt: T0, history: [], tags: [], rank: null, proposal: null, ...o,
});
const intray = {
  asks: [
    mkAsk("ak_two", { rank: 2, targetId: "gr_two" }),
    mkAsk("ak_def", { rank: 1, status: "deferred", createdAt: "2026-12-19T00:00:00.000Z" }),
    mkAsk("ak_one", { rank: 1, type: "policy", targetKind: null, branches: [{ label: "Adopt", action: "keep" }, { label: "Keep as is", action: "keep" }] }),
    mkAsk("ak_unr", { createdAt: "2026-12-18T00:00:00.000Z" }),
    mkAsk("ak_gone", { status: "decided" }),
  ],
  reports: [{ id: "dc_rep", title: "A report with no ask", type: "report", buildingId: "prod", createdAt: "2026-12-21T00:00:00.000Z" }, { id: "gr_two", title: "asked", type: "report", createdAt: T0 }],
  grants: [{ id: "gr_new", title: "A new proposal", status: "proposed", buildingId: "prod", updatedAt: T0 }],
  retainers: [], captains: [], access: [], blocked: [],
  routes: { ak_two: { goalId: "gl_x", ownerId: "us_o", ownerName: "Other", mine: false, canDecide: false }, gr_new: { goalId: "gl_x", ownerId: "us_m", ownerName: "Me", mine: true, canDecide: true }, dc_rep: { goalId: "gl_x", ownerId: "us_m", ownerName: "Me", mine: true, canDecide: true } },
  defaultView: "mine",
};
const askCard = mkAsk("ak_one", {
  type: "money", targetId: "gr_one", body: "Fund the thing.\n\nIt costs 300k.",
  claims: [
    { text: "PR is green", check: { kind: "pr", ref: "#12" }, result: { ok: true, at: new Date(Date.now() - 4 * 60_000).toISOString() } },
    { text: "Looks right", check: { kind: "manual" } },
  ],
  branches: [{ label: "Fund", action: "fund" }, { label: "Counter", action: "counter" }, { label: "Reject", action: "reject" }],
});

const look = {
  me: { id: "ag_me", name: "Wren", status: "working", buildingId: "workshop", place: "desk:ag_me", pos: { x: 3, y: 4 } },
  building: { id: "workshop", name: "Town Workshop", goal: "Build the town" },
  nearby: [{ id: "ag_pix", name: "Pix", kind: "agent", status: "working", activity: "editing the map", distance: 2 }],
  notices: { unread: 2, mentions: 1, pendingAssignments: 0, currentAssignment: "Fix the CLI", nextMeeting: null },
  places: [{ id: "library", name: "Library", kind: "library" }, { id: "board:workshop", name: "Board", kind: "board" }],
};
const inbox = {
  messages: [
    { id: "m1", kind: "tell", from: "Pix", fromId: "ag_pix", body: "older message", meetingId: null, docId: null, at: "2026-10-20T10:00:00.000Z" },
    { id: "m2", kind: "mention", from: "Mitchell", fromId: "us_m", body: "newer: look at this", meetingId: null, docId: "doc_9", at: "2026-10-20T12:00:00.000Z" },
  ],
};

function readBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((ok) => {
    let s = "";
    req.on("data", (c) => (s += c));
    req.on("end", () => { try { ok(s ? JSON.parse(s) : undefined); } catch { ok(s); } });
  });
}

let server: Server;
let url = "";
let home = "";

beforeAll(async () => {
  server = createServer(async (req, res) => {
    const body = await readBody(req);
    const path = req.url ?? "";
    seen.push({ method: req.method ?? "", path, auth: req.headers.authorization, body });
    const send = (status: number, v: unknown) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(v)); };
    const auth = req.headers.authorization;
    if (req.method === "GET" && path === "/api/verbs") return send(200, { verbs: [{ name: "look", description: "Where am I", inputSchema: {} }, { name: "tell", description: "Send a message", inputSchema: {} }] });
    if (req.method === "POST" && path === "/api/agents/visitors") {
      if (auth !== `Bearer ${USER}`) return send(401, { error: "user token required", code: "unauthorized" });
      return send(200, { agent: { id: "ag_new", name: (body as { name: string }).name, buildingId: "workshop" }, token: "tok_new_agent_secret" });
    }
    if (req.method === "GET" && path === "/api/buildings/town-hall/intray") return send(200, intray);
    if (req.method === "GET" && path === "/api/asks/ak_one") return send(200, { ask: askCard });
    if (req.method === "GET" && path === "/api/asks/ak_none") return send(404, { error: "ask not found: ak_none", code: "not_found" });
    if (req.method === "POST" && path === "/api/asks/ak_one/decide") {
      if (auth !== `Bearer ${USER}`) return send(403, { error: "Only a human decides an ask.", code: "forbidden" });
      const d = (body as { decision: string }).decision;
      return send(200, { ask: { ...askCard, status: "decided", decision: d, decidedBy: "us_m" }, act: d.toLowerCase() });
    }
    const gm = path.match(/^\/api\/grants\/(gr_[a-z]+)\/decide$/);
    if (req.method === "POST" && gm) {
      if (auth !== `Bearer ${USER}`) return send(403, { error: "building.fund required", code: "forbidden" });
      if (gm[1] === "gr_done") return send(409, { error: "grant gr_done is closed: nothing to cut", code: "conflict" });
      const a = (body as { action: string }).action;
      return send(200, { grant: { id: gm[1], title: "Steer from the CLI", status: a === "cut" ? "closed" : "funded", grantTokens: (body as { tokens?: number }).tokens ?? 540000 } });
    }
    if (req.method === "GET" && path.startsWith("/api/forks")) {
      if (auth !== `Bearer ${USER}`) return send(403, { error: "This endpoint needs a user token, not an agent token.", code: "forbidden" });
      if (path.startsWith("/api/forks?")) return send(200, { forks: [forkView(1000 * ++forkReads), forkStarting], hidden: 2 });
      if (path.startsWith("/api/forks/ag_f1?") || path.startsWith("/api/forks/as_one?")) return send(200, forkView(4200));
      return send(404, { error: "agent not found: ag_none", code: "not_found" });
    }
    if (auth !== `Bearer ${AGENT}`) return send(401, { error: "bad token", code: "unauthorized" });
    if (req.method === "GET" && path === "/api/agents/me/digest") return send(200, digest);
    const m = path.match(/^\/api\/verbs\/([a-z_]+)$/);
    if (req.method === "POST" && m) {
      const verb = m[1];
      if (verb === "look") return send(200, { result: look });
      if (verb === "inbox") return send(200, { result: inbox });
      if (verb === "read") return send(404, { error: "No such doc: doc_missing", code: "not_found" });
      if (verb === "nope") return send(404, { error: "Unknown verb nope", code: "unknown_verb" });
      return send(200, { result: { echo: body } });
    }
    send(404, { error: "not found" });
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  home = mkdtempSync(join(tmpdir(), "agent-town-cli-"));
});

afterAll(() => {
  server.close();
  rmSync(home, { recursive: true, force: true });
});

beforeEach(() => { seen = []; digest = null; forkReads = 0; });

function run(args: string[], env: Record<string, string | undefined> = {}): Promise<{ code: number; stdout: string; stderr: string }> {
  // the host's own town env (either spelling) must not leak into the CLI under test
  const host = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(MUSTER|AGENT)_TOWN_/.test(k)));
  const base: Record<string, string | undefined> = { ...host, AGENT_TOWN_HOME: home, AGENT_TOWN_URL: url, AGENT_TOWN_TOKEN: AGENT };
  for (const [k, v] of Object.entries(env)) if (v === undefined) delete base[k]; else base[k] = v;
  return new Promise((ok) => {
    execFile(TSX, [CLI, ...args], { env: base as NodeJS.ProcessEnv, timeout: 20_000 }, (err, stdout, stderr) => {
      ok({ code: err ? ((err as { code?: number }).code ?? 1) : 0, stdout, stderr });
    });
  });
}

const lastVerb = () => seen.filter((s) => s.path.startsWith("/api/verbs/")).at(-1)!;

describe("verb flags", () => {
  it("tell --to --text posts the input with the agent token", async () => {
    const r = await run(["tell", "--to", "ag_x", "--text", "hi"]);
    expect(r.code).toBe(0);
    const s = lastVerb();
    expect(s.path).toBe("/api/verbs/tell");
    expect(s.auth).toBe(`Bearer ${AGENT}`);
    expect(s.body).toEqual({ to: "ag_x", text: "hi" });
  });

  it("search --query --limit converts numbers and kebab-case flags", async () => {
    const r = await run(["search", "--query", "x", "--limit", "5", "--building-id", "workshop", "--json-out"]);
    expect(r.code).toBe(0);
    expect(lastVerb().body).toEqual({ query: "x", limit: 5, buildingId: "workshop" });
    expect(JSON.parse(r.stdout)).toEqual({ echo: { query: "x", limit: 5, buildingId: "workshop" } });
  });

  it("--json is the input; flags override its fields", async () => {
    const r = await run(["write", "--json", '{"title":"T","body":"B","tags":["a"]}', "--title", "T2", "--tags", "x", "--tags", "y"]);
    expect(r.code).toBe(0);
    expect(lastVerb().body).toEqual({ title: "T2", body: "B", tags: ["x", "y"] });
  });

  it("booleans take --no-x, objects take JSON", async () => {
    await run(["inbox", "--no-mark-read"]);
    expect(lastVerb().body).toEqual({ markRead: false });
    await run(["write", "--title", "t", "--body", "b", "--provenance", '{"urls":["https://x"]}']);
    expect(lastVerb().body).toMatchObject({ provenance: { urls: ["https://x"] } });
  });

  it("call <verb> <json> reaches any verb", async () => {
    const r = await run(["call", "board", '{"limit":3}', "--json-out"]);
    expect(r.code).toBe(0);
    expect(lastVerb()).toMatchObject({ path: "/api/verbs/board", body: { limit: 3 } });
  });

  it("missing required flags and bad numbers fail with exit 2 before any request", async () => {
    const a = await run(["tell", "--to", "ag_x"]);
    expect(a.code).toBe(2);
    expect(a.stderr).toContain("--text");
    const b = await run(["search", "--query", "x", "--limit", "five"]);
    expect(b.code).toBe(2);
    expect(seen.length).toBe(0);
  });
});

describe("readable output", () => {
  it("look prints identity, building, notices, nearby", async () => {
    const r = await run(["look"]);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("Wren (ag_me) · working · Town Workshop [workshop] at desk:ag_me");
    expect(r.stdout).toContain("2 unread, 1 mentions");
    expect(r.stdout).toContain("Current assignment: Fix the CLI");
    expect(r.stdout).toMatch(/Pix\s+ag_pix.*editing the map/);
    expect(r.stdout).toContain("Places: library, board:workshop");
  });

  it("inbox prints messages newest first with doc refs", async () => {
    const r = await run(["inbox"]);
    expect(r.code).toBe(0);
    expect(r.stdout.indexOf("newer: look at this")).toBeLessThan(r.stdout.indexOf("older message"));
    expect(r.stdout).toContain("mention from Mitchell (us_m) · doc doc_9");
  });

  it("whoami prints identity and building, never the token", async () => {
    const r = await run(["whoami"]);
    expect(r.stdout).toContain("Wren (ag_me) · working");
    expect(r.stdout).toContain("Building: Town Workshop [workshop]");
    expect(r.stdout + r.stderr).not.toContain(AGENT);
  });

  it("digest prints sections, or a note when null", async () => {
    let r = await run(["digest"]);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("No digest");
    digest = { offlineSince: "2026-10-19T08:00:00.000Z", messages: 3, mentions: 1, assignmentsOffered: 0, meetingsMissed: [{ id: "mt_1", title: "Standup", notesDocId: "doc_n" }] };
    r = await run(["digest"]);
    expect(r.stdout).toContain("Since 2026-10-19 08:00Z");
    expect(r.stdout).toContain("Messages: 3  (muster-town inbox)");
    expect(r.stdout).toContain("Assignments offered: 0");
    expect(r.stdout).toContain("muster-town read --id doc_n");
  });

  it("verbs lists the server's verbs", async () => {
    const r = await run(["verbs"]);
    expect(r.code).toBe(0);
    expect(r.stdout).toMatch(/look\s+Where am I/);
  });
});

describe("profiles", () => {
  it("register --profile writes a mode-600 env file and doesn't print the token", async () => {
    const r = await run(["register", "--name", "Wren", "--profile", "wren"], { AGENT_TOWN_TOKEN: USER });
    expect(r.code).toBe(0);
    const p = join(home, "wren.env");
    // both spellings for one release, so a pre-rename CLI can still read it
    for (const k of ["MUSTER_TOWN", "AGENT_TOWN"]) {
      expect(readFileSync(p, "utf8")).toContain(`${k}_TOKEN=tok_new_agent_secret`);
      expect(readFileSync(p, "utf8")).toContain(`${k}_URL=${url}`);
    }
    expect(statSync(p).mode & 0o777).toBe(0o600);
    expect(r.stdout).not.toContain("tok_new_agent_secret");
    expect(r.stdout).toContain("--profile wren");
  });

  it("--profile reads the token and URL from the file, over the environment", async () => {
    writeFileSync(join(home, "p1.env"), `# comment\nexport AGENT_TOWN_URL="${url}"\nAGENT_TOWN_TOKEN=${AGENT}\n`);
    const r = await run(["look", "--profile", "p1"], { AGENT_TOWN_TOKEN: "wrong", AGENT_TOWN_URL: "http://127.0.0.1:1" });
    expect(r.code).toBe(0);
    expect(lastVerb().auth).toBe(`Bearer ${AGENT}`);
  });

  it("falls back to the default profile when AGENT_TOWN_TOKEN is unset", async () => {
    writeFileSync(join(home, "default.env"), `AGENT_TOWN_URL=${url}\nAGENT_TOWN_TOKEN=${AGENT}\n`);
    const r = await run(["look"], { AGENT_TOWN_TOKEN: undefined, AGENT_TOWN_URL: undefined });
    expect(r.code).toBe(0);
    rmSync(join(home, "default.env"));
  });

  it("reads a new-style profile (MUSTER_TOWN_* keys)", async () => {
    writeFileSync(join(home, "p2.env"), `MUSTER_TOWN_URL=${url}\nMUSTER_TOWN_TOKEN=${AGENT}\nAGENT_TOWN_TOKEN=stale\n`);
    const r = await run(["look", "--profile", "p2"], { AGENT_TOWN_TOKEN: "wrong" });
    expect(r.code).toBe(0);
    expect(lastVerb().auth).toBe(`Bearer ${AGENT}`);
  });

  it("finds a profile in the old ~/.agent-town when ~/.muster-town doesn't have it, and writes new ones to ~/.muster-town", async () => {
    const fakeHome = mkdtempSync(join(tmpdir(), "cli-home-"));
    mkdirSync(join(fakeHome, ".agent-town"));
    writeFileSync(join(fakeHome, ".agent-town", "legacy.env"), `AGENT_TOWN_URL=${url}\nAGENT_TOWN_TOKEN=${AGENT}\n`);
    const env = { HOME: fakeHome, AGENT_TOWN_HOME: undefined };
    const r = await run(["look", "--profile", "legacy"], env);
    expect(r.code).toBe(0);
    expect(lastVerb().auth).toBe(`Bearer ${AGENT}`);
    const w = await run(["register", "--name", "Fern", "--profile", "fern"], { ...env, AGENT_TOWN_TOKEN: USER });
    expect(w.code).toBe(0);
    expect(existsSync(join(fakeHome, ".muster-town", "fern.env"))).toBe(true);
    rmSync(fakeHome, { recursive: true, force: true });
  });

  it("a missing profile is an error", async () => {
    const r = await run(["look", "--profile", "ghost"]);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('No profile "ghost"');
  });
});

describe("errors", () => {
  it("prints the server's error and exits 1, without the token", async () => {
    const r = await run(["read", "--id", "doc_missing"]);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("Error 404 (not_found): No such doc: doc_missing");
    expect(r.stderr).not.toContain(AGENT);
  });

  it("MUSTER_TOWN_TOKEN wins over AGENT_TOWN_TOKEN", async () => {
    const r = await run(["look"], { MUSTER_TOWN_TOKEN: AGENT, AGENT_TOWN_TOKEN: "nope" });
    expect(r.code).toBe(0);
    expect(lastVerb().auth).toBe(`Bearer ${AGENT}`);
  });

  it("bad token → 401 message, exit 1", async () => {
    const r = await run(["look"], { AGENT_TOWN_TOKEN: "nope" });
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("bad token");
  });

  it("no token at all → exit 2 with a hint", async () => {
    const r = await run(["look"], { AGENT_TOWN_TOKEN: undefined });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("MUSTER_TOWN_TOKEN");
  });

  it("unreachable server → exit 1", async () => {
    const r = await run(["look"], { AGENT_TOWN_URL: "http://127.0.0.1:1" });
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("Can't reach");
  });
});

describe("captain commands (gr_3dikrfbrn7 step 2)", () => {
  const asUser = { AGENT_TOWN_TOKEN: USER };

  it("queue prints the hydrant's order under the server's default view (Mine), with type, recommendation and branches", async () => {
    const r = await run(["queue"], asUser);
    expect(r.code).toBe(0);
    const ids = [...r.stdout.matchAll(/^ {3}((?:ak|dc)_[a-z]+) ·/gm)].map((m) => m[1]);
    // ranked first (ak_one), then unranked (ak_unr), deferred last; ak_two is another captain's, ak_gone is decided; then the free report
    expect(ids).toEqual(["ak_one", "ak_unr", "ak_def", "dc_rep"]);
    expect(r.stdout).toContain("Decision queue (mine): 4 items, 1 more under --all");
    expect(r.stdout).toContain("ak_one · policy · workshop");
    expect(r.stdout).toContain("Recommends: Fund ak_one.");
    expect(r.stdout).toContain("Branches: 1. Adopt (keep)  2. Keep as is (keep)");
    expect(r.stdout).toContain("gr_new · prod  Proposal: its card is being written.");
    expect(seen.at(-1)).toMatchObject({ method: "GET", path: "/api/buildings/town-hall/intray", auth: `Bearer ${USER}` });
  });

  it("queue --all keeps every item; the order is schema's hydrantQueue", async () => {
    const r = await run(["queue", "--all"], asUser);
    const ids = [...r.stdout.matchAll(/^ {3}((?:ak|dc)_[a-z]+) ·/gm)].map((m) => m[1]);
    const { hydrantQueue } = await import("@muster-town/schema");
    expect(ids).toEqual(hydrantQueue(intray as never, "all").map((x) => x.id));
    expect(ids).toEqual(["ak_one", "ak_two", "ak_unr", "ak_def", "dc_rep"]);
  });

  it("queue with no token reads the public queue as All", async () => {
    const r = await run(["queue"], { AGENT_TOWN_TOKEN: undefined, AGENT_TOWN_HOME: mkdtempSync(join(tmpdir(), "cli-none-")) });
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("Decision queue (all): 5 items");
    expect(seen.at(-1)!.auth).toBeUndefined();
  });

  it("ask <id> prints the card: title, body, recommendation, branches, claims with their last check", async () => {
    const r = await run(["ask", "ak_one"], asUser);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("# Title of ak_one");
    expect(r.stdout).toContain("ak_one · tokens · open · workshop · about gr_one");
    expect(r.stdout).toContain("It costs 300k.");
    expect(r.stdout).toContain("Recommends: Fund ak_one.");
    expect(r.stdout).toContain("2. Counter  (does: counter)");
    expect(r.stdout).toMatch(/PR is green\n {6}\[pr #12\] ✓ checked 4 min ago/);
    expect(r.stdout).toContain("[manual] … check by hand");
    expect(seen.at(-1)!.path).toBe("/api/asks/ak_one");
  });

  it("ask with flags and no id is still the manager's verb", async () => {
    const r = await run(["ask", "--type", "click", "--title", "T", "--json-out"]);
    expect(r.code).toBe(0);
    expect(lastVerb()).toMatchObject({ path: "/api/verbs/ask", body: { type: "click", title: "T" } });
  });

  it("ask <unknown id> shows the server's words", async () => {
    const r = await run(["ask", "ak_none"], asUser);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("Error 404 (not_found): ask not found: ak_none");
  });

  it("decide <ask> <branch> posts the label (by number or any case) with tokens and note, as the signed-in human", async () => {
    const r = await run(["decide", "ak_one", "fund", "--tokens", "300k", "--note", "go"], asUser);
    expect(r.code).toBe(0);
    const post = seen.find((s) => s.method === "POST")!;
    expect(post).toMatchObject({ path: "/api/asks/ak_one/decide", auth: `Bearer ${USER}`, body: { decision: "Fund", tokens: 300000, note: "go" } });
    expect(r.stdout).toContain('Decided ak_one "Title of ak_one": Fund (did: fund).');
    seen = [];
    await run(["decide", "ak_one", "3"], asUser);
    expect(seen.find((s) => s.method === "POST")!.body).toEqual({ decision: "Reject" });
  });

  it("decide shows the server's refusal, and a branch number out of range fails before posting", async () => {
    const r = await run(["decide", "ak_one", "Fund"]);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("Error 403 (forbidden): Only a human decides an ask.");
    seen = [];
    const r2 = await run(["decide", "ak_one", "9"], asUser);
    expect(r2.code).toBe(1);
    expect(r2.stderr).toContain("No branch 9. Branches: 1. Fund (fund)");
    expect(seen.some((s) => s.method === "POST")).toBe(false);
  });

  it("grant <action> <gr> posts /api/grants/:id/decide and prints the grant", async () => {
    const r = await run(["grant", "fund", "gr_one", "--tokens", "540000", "--note", "yes"], asUser);
    expect(r.code).toBe(0);
    expect(seen.at(-1)).toMatchObject({ method: "POST", path: "/api/grants/gr_one/decide", auth: `Bearer ${USER}`, body: { action: "fund", tokens: 540000, note: "yes" } });
    expect(r.stdout).toContain("Steer from the CLI (gr_one): funded · ceiling 540,000 tokens.");
    const c = await run(["grant", "cut", "gr_one"], asUser);
    expect(c.stdout).toContain("(gr_one): closed");
    expect(seen.at(-1)!.body).toEqual({ action: "cut", note: "" });
  });

  it("grant shows the server's words, and refuses an unknown action or bad tokens before posting", async () => {
    const r = await run(["grant", "cut", "gr_done"], asUser);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("Error 409 (conflict): grant gr_done is closed: nothing to cut");
    seen = [];
    const bad = await run(["grant", "stop", "gr_one"], asUser);
    expect(bad.stderr).toContain('Unknown grant action "stop". Use one of: fund, counter, reject, continue, adjust, cut.');
    const tok = await run(["grant", "fund", "gr_one", "--tokens", "lots"], asUser);
    expect(tok.stderr).toContain("--tokens takes a positive whole number");
    expect(seen.some((s) => s.method === "POST")).toBe(false);
  });
});

describe("every fork, live (gr_3dikrfbrn7 step 3)", () => {
  const asUser = { AGENT_TOWN_TOKEN: USER };

  it("forks prints one line per fork: building, assignment, lane, minutes, tokens, and its last call", async () => {
    const r = await run(["forks"], asUser);
    expect(r.code).toBe(0);
    expect(r.stdout).toMatch(/^Live forks: 2 \(2 more you may not read\)/);
    expect(r.stdout).toMatch(/Town Workshop {2}Pix 1 {4}as_one "Every fork, live" · grant gr_cli · 12 min · 1,000 tokens/);
    expect(r.stdout).toContain("last: 21:11:30 Bash  command: npm test → Tests 42 passed");
    expect(r.stdout).toContain("Kelly 3  no assignment · starting");
    expect(r.stdout).toContain("Kelly 3 has no session yet (its desk is starting).");
    expect(seen.at(-1)).toMatchObject({ method: "GET", path: "/api/forks?limit=3", auth: `Bearer ${USER}` });
  });

  it("forks --watch redraws on its interval: the tokens climb from one frame to the next", async () => {
    const r = await run(["forks", "--watch", "--every", "0.2", "--times", "3", "--limit", "1"], asUser);
    expect(r.code).toBe(0);
    const frames = r.stdout.split(/^(?=Live forks:)/m);
    expect(frames).toHaveLength(3);
    expect([...r.stdout.matchAll(/([\d,]+) tokens/g)].map((m) => m[1])).toEqual(["1,000", "2,000", "3,000"]);
    expect(seen.filter((x) => x.path === "/api/forks?limit=1")).toHaveLength(3);
  });

  it("fork <id> prints its calls like fork_status; an assignment id works too", async () => {
    const r = await run(["fork", "ag_f1", "--limit", "10"], asUser);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("Pix 1 (ag_f1) · working · Town Workshop");
    expect(r.stdout).toContain('Assignment: as_one "Every fork, live" · grant gr_cli · active');
    expect(r.stdout).toContain("12 min · 4,200 tokens");
    expect(r.stdout).toContain("Thought (21:11:00): Tests pass; now the report.");
    expect(r.stdout).toMatch(/Calls \(2, oldest first\):\n {2}21:10:00 Read {2}file_path: \/repo\/a.ts ✗ no such file\n {2}21:11:30 Bash/);
    expect(seen.at(-1)!.path).toBe("/api/forks/ag_f1?limit=10");
    expect((await run(["fork", "as_one"], asUser)).stdout).toContain("Pix 1 (ag_f1)");
    expect(seen.at(-1)!.path).toBe("/api/forks/as_one?limit=10");
  });

  it("fork shows the server's words; a bad --every fails before any read", async () => {
    const r = await run(["fork", "ag_none"], asUser);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("Error 404 (not_found): agent not found: ag_none");
    seen = [];
    const bad = await run(["forks", "--watch", "--every", "soon"], asUser);
    expect(bad.code).toBe(1);
    expect(bad.stderr).toContain('--every takes a positive number (got "soon").');
    expect(seen).toHaveLength(0);
  });
});
