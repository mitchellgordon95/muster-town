import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { clientErrorOf, clientErrors, errorSignature, markNewSinceDeploy, MAX_NEW_KINDS_PER_DAY, normalizeMessage, recordClientError, recordServerError, reportServerError, serverErrorOf, serverErrors, serverErrorSignature, serverFrame, setServerErrorWorld, topFrame } from "../src/client-errors.ts";
import { seededWorld } from "./helpers.ts";

// Browser errors (grant gr_cyqzweu6ed step 1): one row per kind, counts and commits only.
const V8 = "Error: boom\n    at CrashTestPanel (https://muster.town/workshop/assets/index-Bx9_k2Qa.js:12:3456)\n    at renderWithHooks (https://muster.town/workshop/assets/index-Bx9_k2Qa.js:1:99)";
const FF = "CrashTestPanel@https://muster.town/workshop/assets/index-Zz81_aQk.js:1:2222\nrenderWithHooks@https://muster.town/workshop/assets/index-Zz81_aQk.js:1:9";

describe("client errors: the pure core", () => {
  it("reads the top frame from V8 and Firefox stacks, without build hash or line:col", () => {
    expect(topFrame(V8)).toBe("CrashTestPanel (index.js)");
    expect(topFrame(FF)).toBe("CrashTestPanel (index.js)");
    expect(topFrame("TypeError: x is undefined")).toBe("");
    expect(topFrame("Error\n    at https://muster.town/assets/vendor-Ab12Cd34.js:1:2")).toBe("vendor.js");
  });

  it("blanks ids, numbers, hashes, URLs and long quoted text in a message", () => {
    expect(normalizeMessage("Cannot read properties of undefined (reading 'title')")).toBe("Cannot read properties of undefined (reading 'title')");
    expect(normalizeMessage("grant gr_cyqzweu6ed not found at step 3")).toBe("grant <id> not found at step <n>");
    expect(normalizeMessage("fetch https://muster.town/api/docs/dc_x?y=1 failed  with\n500")).toBe("fetch <url> failed with <n>");
    expect(normalizeMessage("commit 0c51d5a3 is gone")).toBe("commit <hex> is gone");
    expect(normalizeMessage(`Unexpected "${"my secret draft text ".repeat(3)}"`)).toBe('Unexpected "…"');
  });

  it("property: the signature ignores which id or number an occurrence carried, and stays short", () => {
    fc.assert(fc.property(fc.stringMatching(/^[a-z]{2}_[a-z0-9]{10}$/), fc.nat(), fc.string({ maxLength: 3000 }), (id, n, junk) => {
      const a = clientErrorOf({ source: "panel", message: `no doc ${id} at ${n}`, stack: V8 })!;
      const b = clientErrorOf({ source: "panel", message: "no doc dc_aaaaaaaaaa at 1", stack: FF })!;
      expect(errorSignature(a)).toBe(errorSignature(b));
      const r = clientErrorOf({ source: "error", message: junk || "x", stack: junk });
      if (r) expect(errorSignature(r).length).toBeLessThanOrEqual(340);
    }));
  });

  it("refuses a post with no known source or no message; keeps only a panel kind and a route with ids blanked", () => {
    expect(clientErrorOf(null)).toBeNull();
    expect(clientErrorOf({ source: "nope", message: "x" })).toBeNull();
    expect(clientErrorOf({ source: "error", message: "   " })).toBeNull();
    const r = clientErrorOf({ source: "panel", message: "x", panel: "grant", route: "#/doc/dc_abc123def4/2?q=secret", userId: "us_x" })!;
    expect(r).toEqual({ source: "panel", message: "x", frame: "", panel: "grant", route: "#/doc/<id>/<n>" });
    expect(clientErrorOf({ source: "panel", message: "x", panel: "<script>" })!.panel).toBeNull();
  });
});

describe("client errors: the store", () => {
  it("counts a known kind, takes the live commit as its last, and appends client.error.new only for a new kind", () => {
    const { world } = seededWorld();
    const t0 = Date.parse("2026-11-24T12:00:00Z");
    const crash = clientErrorOf({ source: "panel", message: "crash test: this panel throws on purpose", stack: V8, panel: "crash-test", route: "#/crash-test" })!;
    expect(recordClientError(world, crash, { commit: "aaaa1111", now: t0 })).toMatchObject({ recorded: true, isNew: true });
    expect(recordClientError(world, clientErrorOf({ source: "panel", message: "crash test: this panel throws on purpose", stack: FF, panel: "crash-test" })!, { commit: "bbbb2222", now: t0 + 60_000 }).isNew).toBe(false);
    recordClientError(world, clientErrorOf({ source: "rejection", message: "Failed to fetch" })!, { commit: "bbbb2222", now: t0 + 120_000 });
    const v = clientErrors(world, { now: t0 + 180_000 });
    expect(v.total).toBe(3);
    expect(v.kinds.map((k) => [k.panel, k.count, k.firstCommit, k.lastCommit])).toEqual([["crash-test", 2, "aaaa1111", "bbbb2222"], [null, 1, "bbbb2222", "bbbb2222"]]);
    expect(world.events.list({ types: ["client.error.new"] }).map((e) => e.payload.source)).toEqual(["panel", "rejection"]);
    // a day later, unseen kinds leave the 24-hour list
    expect(clientErrors(world, { now: t0 + 25 * 3_600_000 }).kinds).toEqual([]);
  });

  it("keeps at most MAX_NEW_KINDS_PER_DAY new kinds a UTC day; a known kind still counts", () => {
    const { world } = seededWorld();
    const t0 = Date.parse("2026-11-24T01:00:00Z");
    for (let i = 0; i < MAX_NEW_KINDS_PER_DAY; i++) recordClientError(world, clientErrorOf({ source: "error", message: `kind ${"abcdefghij"[i % 10]}${"abcdefghij"[Math.floor(i / 10)]}` })!, { commit: null, now: t0 });
    expect(recordClientError(world, clientErrorOf({ source: "error", message: "one too many" })!, { commit: null, now: t0 }).recorded).toBe(false);
    expect(recordClientError(world, clientErrorOf({ source: "error", message: "kind aa" })!, { commit: null, now: t0 }).recorded).toBe(true);
    expect(recordClientError(world, clientErrorOf({ source: "error", message: "next day" })!, { commit: null, now: t0 + 86_400_000 }).isNew).toBe(true);
  });

  it("marks kinds first seen since the running server started, and counts them as newSinceDeploy", () => {
    const { world } = seededWorld();
    const t0 = Date.parse("2026-11-24T12:00:00Z");
    recordClientError(world, clientErrorOf({ source: "error", message: "old bug" })!, { commit: "aaaa1111", now: t0 });
    recordClientError(world, clientErrorOf({ source: "error", message: "new bug" })!, { commit: "bbbb2222", now: t0 + 3_600_000 });
    recordClientError(world, clientErrorOf({ source: "error", message: "old bug" })!, { commit: "bbbb2222", now: t0 + 3_700_000 });
    const deployedAt = new Date(t0 + 1_800_000).toISOString();
    const v = clientErrors(world, { now: t0 + 4_000_000, deployedAt });
    expect(v.deployedAt).toBe(deployedAt);
    expect(v.newSinceDeploy).toBe(1);
    expect(v.kinds.map((k) => [k.message, k.newSinceDeploy])).toEqual([["old bug", false], ["new bug", true]]);
    // an unknown start marks nothing new
    expect(clientErrors(world, { now: t0 + 4_000_000 }).newSinceDeploy).toBe(0);
    expect(markNewSinceDeploy([{ firstSeen: "2026-11-24T00:00:00Z" }], "not a time").newSinceDeploy).toBe(0);
  });
});

// Server errors (grant gr_v3vnp2goqj step 1): the same table, side server, kept by where it was caught.
const NODE = "TypeError: Cannot read properties of undefined (reading 'id')\n    at Statement.run (/data/repo/node_modules/better-sqlite3/lib/methods/wrappers.js:5:3)\n    at fundGrant (file:///data/repo/packages/core/src/grants.ts:812:14)\n    at process.processTicksAndRejections (node:internal/process/task_queues:95:5)";

describe("server errors", () => {
  it("signs a server stack by where, the message and the town's own top frame (dependencies and node internals skipped)", () => {
    expect(serverFrame(NODE)).toBe("fundGrant (grants.ts)");
    expect(serverFrame("Error: x\n    at node:internal/a:1:2")).toBe("a");
    const err = new TypeError("Cannot read properties of undefined (reading 'id')"); err.stack = NODE;
    const r = serverErrorOf("POST /api/grants/:id/fund", err);
    expect(r).toEqual({ where: "POST /api/grants/:id/fund", message: "TypeError: Cannot read properties of undefined (reading 'id')", frame: "fundGrant (grants.ts)" });
    expect(serverErrorSignature(r)).toBe("server: POST /api/grants/:id/fund: TypeError: Cannot read properties of undefined (reading 'id') @ fundGrant (grants.ts)");
    // a thrown string or value, and ids in the label, are one kind
    expect(serverErrorOf(`live checks of as_abcdefghij`, "PR #12 is gone")).toEqual({ where: "live checks of <id>", message: "PR #<n> is gone", frame: "" });
    expect(serverErrorOf("x", { code: 5 }).message).toBe("{\"code\":<n>}");
    expect(serverErrorOf("", new Error("")).message).toBe("(no message)");
  });

  it("counts server kinds apart from browser kinds, appends server.error.new on a new one, and caps new kinds a day per side", () => {
    const { world } = seededWorld();
    const t0 = Date.parse("2026-12-23T01:00:00Z");
    const main = serverErrorOf("main checks", new Error("the collective's repoUrl is not a GitHub repo"));
    expect(recordServerError(world, main, { commit: "aaaa1111", now: t0 }).isNew).toBe(true);
    expect(recordServerError(world, main, { commit: "bbbb2222", now: t0 + 300_000 }).isNew).toBe(false);
    recordClientError(world, clientErrorOf({ source: "error", message: "the collective's repoUrl is not a GitHub repo" })!, { commit: null, now: t0 });
    const v = serverErrors(world, { now: t0 + 600_000, deployedAt: new Date(t0 - 1).toISOString() });
    expect(v.kinds.map((k) => [k.where, k.message, k.count, k.firstCommit, k.lastCommit, k.newSinceDeploy])).toEqual([["main checks", "the collective's repoUrl is not a GitHub repo", 2, "aaaa1111", "bbbb2222", true]]);
    expect(v.newSinceDeploy).toBe(1);
    expect(clientErrors(world, { now: t0 + 600_000 }).kinds.map((k) => k.source)).toEqual(["error"]);
    expect(world.events.list({ types: ["server.error.new"] }).map((e) => e.payload.where)).toEqual(["main checks"]);
    // the cap: 100 new server kinds a UTC day (the browser kind above does not count against it); a known kind still counts
    for (let i = 1; i < MAX_NEW_KINDS_PER_DAY; i++) recordServerError(world, serverErrorOf(`job ${"abcdefghij"[i % 10]}${"abcdefghij"[Math.floor(i / 10)]}`, "boom"), { commit: null, now: t0 });
    expect(recordServerError(world, serverErrorOf("one too many", "boom"), { commit: null, now: t0 }).recorded).toBe(false);
    expect(recordServerError(world, main, { commit: null, now: t0 }).recorded).toBe(true);
    expect(recordClientError(world, clientErrorOf({ source: "error", message: "a browser kind still fits" })!, { commit: null, now: t0 }).isNew).toBe(true);
  });

  it("reportServerError prints the line, counts it in the default world, and never throws (a closed database is dropped)", () => {
    const { world } = seededWorld();
    const logs: unknown[][] = [];
    const orig = console.log;
    console.log = (...a: unknown[]) => { logs.push(a); };
    try {
      reportServerError("reconcile", new Error("no row 7"), { world, tag: "runtime" });
      expect(logs[0]).toEqual(["[runtime] reconcile:", "no row 7"]);
      setServerErrorWorld(world);
      reportServerError("event listener", new Error("listener broke"));
      expect(serverErrors(world, { now: Date.now() + 1000 }).kinds.map((k) => k.where).sort()).toEqual(["event listener", "reconcile"]);
      setServerErrorWorld(null);
      world.close();
      expect(() => reportServerError("reconcile", new Error("after close"), { world })).not.toThrow();
    } finally { console.log = orig; setServerErrorWorld(null); }
  });
});
