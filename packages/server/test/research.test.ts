/** UX research mode, the friend link (gr_00h0bqmpiv step 1): mint, open once, consent, guest rights, refusals. */
import { randomBytes } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { registerVisitor, townRoleId } from "@muster-town/core";
import { json as rawJson, seededApp } from "./helpers.ts";
import type { FastifyInstance } from "fastify";

/** a person's browser: link previewers and scripts never use up a link (research.ts isLinkPreview) */
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15";
const json = (app: FastifyInstance, method: string, url: string, opts: { headers?: Record<string, string>; body?: unknown } = {}) => rawJson(app, method, url, { ...opts, headers: { "user-agent": UA, ...opts.headers } });

const cookieOf = (setCookie: string | string[] | undefined) => String(Array.isArray(setCookie) ? setCookie[0] : setCookie).split(";")[0]!;
const tokenOf = (url: string) => url.slice(url.lastIndexOf("/") + 1);

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("research links", () => {
  it("an admin mints a link; the first open shows the consent screen as a guest with visitor only; a second open is refused", async () => {
    const t = await seededApp();
    try {
      const mint = await json(t.app, "POST", "/api/research/links", { headers: t.auth, body: { friendName: "Sam" } });
      expect(mint.status).toBe(201);
      expect(mint.body.url).toMatch(/\/research\/[A-Za-z0-9_-]{32}$/);
      expect(mint.body.session).toMatchObject({ friendName: "Sam", status: "invited", openedAt: null });
      const path = `/research/${tokenOf(mint.body.url)}`;

      // a chat app's link preview, a HEAD or a script: a neutral page, the link is not used up
      for (const ua of ["WhatsApp/2.23.20.0", "facebookexternalhit/1.1 Facebot Twitterbot/1.0", "Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)", "TelegramBot (like TwitterBot)", "curl/8.0"]) {
        const p = await t.app.inject({ method: "GET", url: path, headers: { "user-agent": ua } });
        expect(p.statusCode).toBe(200);
        expect(p.body).toContain("Open this link in your web browser");
        expect(p.headers["set-cookie"]).toBeUndefined();
      }
      expect((await t.app.inject({ method: "HEAD", url: path, headers: { "user-agent": UA } })).headers["set-cookie"]).toBeUndefined();

      const first = await t.app.inject({ method: "GET", url: path, headers: { "user-agent": UA } });
      expect(first.statusCode).toBe(200);
      expect(first.headers["content-type"]).toMatch(/text\/html/);
      expect(first.body).toContain("Hi Sam, before you start");
      expect(first.body).toContain("What is recorded");
      expect(first.body).toContain('action="/research/decline"');
      // who sees it (ak_7fug8o7bqd): the admins and the collective's AI agents; quotes without the name; the recording not public
      expect(first.body).toContain("The admins of this collective, and its AI agents.");
      expect(first.body).toContain("Short quotes, without your name, may appear in a report inside the town.");
      expect(first.body).toContain("The recording itself is not public.");
      expect(first.body).not.toContain("Only the admins");
      const guest = cookieOf(first.headers["set-cookie"]);

      // the guest: no GitHub, the town visitor role only, no admin, no interact
      const me = await json(t.app, "GET", "/api/me", { headers: { "user-agent": UA, cookie: guest } });
      expect(me.status).toBe(200);
      expect(me.body.user.githubId ?? null).toBeNull();
      expect(me.body.roles.map((r: { name: string }) => r.name)).toEqual(["visitor"]);
      expect(me.body.isAdmin).toBe(false);
      expect(me.body.canInteract).toBe(false);
      expect(me.body.researchSession).toMatchObject({ id: mint.body.session.id, status: "invited", consentedAt: null });
      // a guest cannot mint, list or write
      expect((await json(t.app, "POST", "/api/research/links", { headers: { "user-agent": UA, cookie: guest }, body: { friendName: "X" } })).status).toBe(403);
      expect((await json(t.app, "GET", "/api/research", { headers: { "user-agent": UA, cookie: guest } })).status).toBe(403);
      expect((await json(t.app, "POST", "/api/access-requests/x/decide", { headers: { "user-agent": UA, cookie: guest }, body: { grant: true } })).status).toBe(403);

      // the same browser may reload the consent screen until it answers; any other browser is refused
      expect((await t.app.inject({ method: "GET", url: path, headers: { "user-agent": UA, cookie: guest } })).statusCode).toBe(200);
      const other = await t.app.inject({ method: "GET", url: path, headers: { "user-agent": UA } });
      expect(other.statusCode).toBe(403);
      expect(other.body).toContain("already opened");
      expect(other.headers["set-cookie"]).toBeUndefined();
      // the admin's own browser too
      expect((await t.app.inject({ method: "GET", url: path, headers: { "user-agent": UA, ...t.auth } })).statusCode).toBe(403);

      // Agree: the session starts and the browser goes to the Workshop
      const agree = await t.app.inject({ method: "POST", url: "/research/agree", headers: { "user-agent": UA, cookie: guest, "content-type": "application/x-www-form-urlencoded" }, payload: "" });
      expect(agree.statusCode).toBe(303);
      expect(agree.headers.location).toBe("/workshop/");
      const after = (await json(t.app, "GET", "/api/me", { headers: { "user-agent": UA, cookie: guest } })).body.researchSession;
      expect(after.status).toBe("consented");
      expect(Date.parse(after.consentedAt)).toBeGreaterThan(0);
      // answered: the link is refused even in its own browser, and a second Agree is a conflict
      expect((await t.app.inject({ method: "GET", url: path, headers: { "user-agent": UA, cookie: guest } })).statusCode).toBe(403);
      expect((await t.app.inject({ method: "POST", url: "/research/agree", headers: { "user-agent": UA, cookie: guest, "content-type": "application/x-www-form-urlencoded" }, payload: "" })).statusCode).toBe(409);
      // Stop ends it
      const end = await json(t.app, "POST", "/api/research/end", { headers: { "user-agent": UA, cookie: guest }, body: {} });
      expect(end.status).toBe(200);
      expect(end.body.researchSession.status).toBe("ended");

      // the admin's list and one session: never the token
      const list = await json(t.app, "GET", "/api/research", { headers: t.auth });
      expect(list.body.sessions).toHaveLength(1);
      expect(JSON.stringify(list.body)).not.toContain(tokenOf(mint.body.url));
      expect((await json(t.app, "GET", `/api/research/${mint.body.session.id}`, { headers: t.auth })).body.session.status).toBe("ended");
      // signed in but not an admin: refused; a non-admin user's /api/me has no research session
      const member = t.world.ops.createUser("Member").token;
      expect((await json(t.app, "GET", "/api/research", { headers: { authorization: `Bearer ${member}` } })).status).toBe(403);
      expect((await json(t.app, "GET", "/api/me", { headers: { authorization: `Bearer ${member}` } })).body.researchSession).toBeNull();
    } finally { await t.close(); }
  });

  it("Decline leaves the friend on the homepage, signed out", async () => {
    const t = await seededApp();
    try {
      const mint = await json(t.app, "POST", "/api/research/links", { headers: t.auth, body: { friendName: "Ada" } });
      const first = await t.app.inject({ method: "GET", url: `/research/${tokenOf(mint.body.url)}`, headers: { "user-agent": UA } });
      const guest = cookieOf(first.headers["set-cookie"]);
      const decline = await t.app.inject({ method: "POST", url: "/research/decline", headers: { "user-agent": UA, cookie: guest, "content-type": "application/x-www-form-urlencoded" }, payload: "" });
      expect(decline.statusCode).toBe(303);
      expect(decline.headers.location).toBe("/");
      expect(String(decline.headers["set-cookie"])).toMatch(/Max-Age=0/);
      expect((await json(t.app, "GET", "/api/research", { headers: t.auth })).body.sessions[0]).toMatchObject({ status: "declined", consentedAt: null });
    } finally { await t.close(); }
  });

  it("Decline never answers JSON: no session, or an answered one, still lands on the homepage signed out (dc_rezri99ptw)", async () => {
    const t = await seededApp();
    try {
      const mint = await json(t.app, "POST", "/api/research/links", { headers: t.auth, body: { friendName: "Bo" } });
      const first = await t.app.inject({ method: "GET", url: `/research/${tokenOf(mint.body.url)}`, headers: { "user-agent": UA } });
      // the cause: under no-referrer the browser posts the form with Origin: null and the cookie is dropped as cross-origin
      expect(first.headers["referrer-policy"]).toBe("same-origin");
      const guest = cookieOf(first.headers["set-cookie"]);
      const form = { "user-agent": UA, "content-type": "application/x-www-form-urlencoded" };
      // what Mitchell's browser sent: Origin null, so no guest is found; before the fix this was a 401 JSON body
      for (const headers of [{ ...form, cookie: guest, origin: "null" }, form]) {
        const d = await t.app.inject({ method: "POST", url: "/research/decline", headers, payload: "" });
        expect(d.statusCode).toBe(303);
        expect(d.headers.location).toBe("/");
        expect(String(d.headers["set-cookie"])).toMatch(/Max-Age=0/);
      }
      // an Agree from that browser: a page, not JSON
      const a = await t.app.inject({ method: "POST", url: "/research/agree", headers: { ...form, cookie: guest, origin: "null" }, payload: "" });
      expect(a.statusCode).toBe(409);
      expect(a.headers["content-type"]).toMatch(/text\/html/);
      // a same-origin Agree, then a Decline after it: still the homepage
      expect((await t.app.inject({ method: "POST", url: "/research/agree", headers: { ...form, cookie: guest, origin: "http://localhost" }, payload: "" })).statusCode).toBe(303);
      const late = await t.app.inject({ method: "POST", url: "/research/decline", headers: { ...form, cookie: guest }, payload: "" });
      expect(late.statusCode).toBe(303);
      expect(late.headers.location).toBe("/");
    } finally { await t.close(); }
  });

  it("a signed-in browser opening an unopened link is told to use a private window; the link stays unused", async () => {
    const t = await seededApp();
    try {
      const mint = await json(t.app, "POST", "/api/research/links", { headers: t.auth, body: { friendName: "Kim" } });
      const path = `/research/${tokenOf(mint.body.url)}`;
      const users = t.world.users.all().length;
      const admin = await t.app.inject({ method: "GET", url: path, headers: { "user-agent": UA, ...t.auth } });
      expect(admin.statusCode).toBe(409);
      expect(admin.body).toContain("private window");
      expect(admin.headers["set-cookie"]).toBeUndefined();
      expect(t.world.users.all().length).toBe(users);
      // the private window still gets the consent screen
      const priv = await t.app.inject({ method: "GET", url: path, headers: { "user-agent": UA } });
      expect(priv.statusCode).toBe(200);
      expect(priv.body).toContain("Hi Kim");
    } finally { await t.close(); }
  });

  it("the town's test account may mint links until RESEARCH_TEST_MINTER.until; another member may not", async () => {
    const t = await seededApp();
    try {
      const { RESEARCH_TEST_MINTER } = await import("@muster-town/core");
      const tester = t.world.ops.createUser("Test account");
      t.world.users.upsert({ ...t.world.users.get(tester.user.id)!, githubId: RESEARCH_TEST_MINTER.githubId, githubLogin: RESEARCH_TEST_MINTER.login });
      const other = t.world.ops.createUser("Stranger");
      // the live test account is a visitor, never let in: the write gate leaves the mint to the route's own check
      for (const u of [tester, other]) t.world.permissions.grant({ kind: "user", id: u.user.id }, townRoleId("visitor"));
      t.world.users.upsert({ ...t.world.users.get(other.user.id)!, githubId: 1, githubLogin: RESEARCH_TEST_MINTER.login });
      const mint = (token: string) => json(t.app, "POST", "/api/research/links", { headers: { authorization: `Bearer ${token}` }, body: { friendName: "Dry run" } });
      expect((await mint(tester.token)).status).toBe(201);
      // the login alone is not enough: matched on the GitHub id
      expect((await mint(other.token)).status).toBe(403);
      // the reads stay admin or resident agent only
      expect((await json(t.app, "GET", "/api/research", { headers: { authorization: `Bearer ${tester.token}` } })).status).toBe(403);
    } finally { await t.close(); }
  });

  it("an unknown or expired link is refused with a page; no guest is made", async () => {
    const t = await seededApp();
    try {
      const users = t.world.users.all().length;
      const unknown = await t.app.inject({ method: "GET", url: "/research/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", headers: { "user-agent": UA } });
      expect(unknown.statusCode).toBe(404);
      expect(unknown.body).toContain("not valid");
      const mint = await json(t.app, "POST", "/api/research/links", { headers: t.auth, body: { friendName: "Lee" } });
      t.world.db.prepare("UPDATE research_sessions SET expiresAt = ? WHERE id = ?").run(new Date(Date.now() - 1000).toISOString(), mint.body.session.id);
      const expired = await t.app.inject({ method: "GET", url: `/research/${tokenOf(mint.body.url)}`, headers: { "user-agent": UA } });
      expect(expired.statusCode).toBe(403);
      expect(expired.body).toContain("expired");
      expect(t.world.users.all().length).toBe(users);
      // a POST with no guest session is refused with a page, never the JSON error body
      const noGuest = await t.app.inject({ method: "POST", url: "/research/agree", headers: { "content-type": "application/x-www-form-urlencoded" }, payload: "" });
      expect(noGuest.statusCode).toBe(409);
      expect(noGuest.headers["content-type"]).toMatch(/text\/html/);
      expect(noGuest.body).toContain("homepage");
    } finally { await t.close(); }
  });

  it("the guide (step 2): the guest asks, the runtime answers, both lines land in the admin's transcript with times", async () => {
    const calls: { system: string; prompt: string }[] = [];
    let fail = false;
    const runtime = { askGuide: async (call: { system: string; prompt: string }) => { calls.push(call); return fail ? { text: "", error: "rate limited" } : { text: "Guide: The hydrant is the decision queue in the Town Hall.", error: null }; } };
    const t = await seededApp({ runtime: runtime as never });
    try {
      const mint = await json(t.app, "POST", "/api/research/links", { headers: t.auth, body: { friendName: "Sam" } });
      const first = await t.app.inject({ method: "GET", url: `/research/${tokenOf(mint.body.url)}`, headers: { "user-agent": UA } });
      const guest = { "user-agent": UA, cookie: cookieOf(first.headers["set-cookie"]) };
      // before Agree the guide is off
      const early = await json(t.app, "POST", "/api/research/guide", { headers: guest, body: { text: "hi" } });
      expect(early.status).toBe(409);
      await t.app.inject({ method: "POST", url: "/research/agree", headers: { ...guest, "content-type": "application/x-www-form-urlencoded" }, payload: "" });

      const asked = await json(t.app, "POST", "/api/research/guide", { headers: guest, body: { text: "  what is the hydrant?  ", screen: "Where they stand: inside Town Hall." } });
      expect(asked.status).toBe(200);
      expect(asked.body.lines.map((l: { speaker: string; text: string }) => [l.speaker, l.text])).toEqual([["friend", "what is the hydrant?"], ["guide", "The hydrant is the decision queue in the Town Hall."]]);
      expect(asked.body.lines[0].screen).toBeUndefined();
      // the call: the manual in the stable system prompt, the screen and the question in the prompt
      expect(calls[0]!.system).toContain("operating manual");
      expect(calls[0]!.system).toContain("hydrant");
      expect(calls[0]!.prompt).toContain("inside Town Hall");
      expect(calls[0]!.prompt).toContain("Sam asks: what is the hydrant?");
      // empty is refused and saves nothing
      expect((await json(t.app, "POST", "/api/research/guide", { headers: guest, body: { text: "   " } })).status).toBe(400);
      // a failed call: a note, not an error
      fail = true;
      const failed = await json(t.app, "POST", "/api/research/guide", { headers: guest, body: { text: "and the goal tree?" } });
      expect(failed.status).toBe(200);
      expect(failed.body.lines[1]).toMatchObject({ speaker: "note" });
      expect(failed.body.lines[1].text).not.toContain("rate limited");
      // the second question saw the first exchange
      expect(calls[1]!.prompt).toContain("Guide: The hydrant is the decision queue");

      // the guest reads their own chat; the admin reads the transcript with screens and times; a member cannot
      expect((await json(t.app, "GET", "/api/research/guide", { headers: guest })).body.lines).toHaveLength(4);
      const one = await json(t.app, "GET", `/api/research/${mint.body.session.id}`, { headers: t.auth });
      expect(one.body.transcript.map((l: { speaker: string }) => l.speaker)).toEqual(["friend", "guide", "friend", "note"]);
      expect(one.body.transcript[0].screen).toBe("Where they stand: inside Town Hall.");
      expect(Date.parse(one.body.transcript[1].at)).toBeGreaterThanOrEqual(Date.parse(one.body.transcript[0].at));
      const member = t.world.ops.createUser("Member").token;
      expect((await json(t.app, "GET", `/api/research/${mint.body.session.id}`, { headers: { authorization: `Bearer ${member}` } })).status).toBe(403);
      // a resident agent (a manager or its fork) reads the same transcript without a human click; a visitor's agent cannot
      const resident = t.world.tokens.create("agent", t.seed.manager!.id);
      const asAgent = await json(t.app, "GET", `/api/research/${mint.body.session.id}`, { headers: { authorization: `Bearer ${resident}` } });
      expect(asAgent.status).toBe(200);
      expect(asAgent.body.transcript.map((l: { speaker: string }) => l.speaker)).toEqual(["friend", "guide", "friend", "note"]);
      expect((await json(t.app, "GET", "/api/research", { headers: { authorization: `Bearer ${resident}` } })).status).toBe(200);
      const memberId = t.world.tokens.resolve(member)!.id;
      const visitor = registerVisitor(t.world, memberId, { name: "Member's agent" }).token;
      expect((await json(t.app, "GET", `/api/research/${mint.body.session.id}`, { headers: { authorization: `Bearer ${visitor}` } })).status).toBe(403);
      expect((await json(t.app, "GET", "/api/research", { headers: { authorization: `Bearer ${visitor}` } })).status).toBe(403);
      // a member with no research session cannot ask
      expect((await json(t.app, "POST", "/api/research/guide", { headers: { authorization: `Bearer ${member}` }, body: { text: "hi" } })).status).toBe(404);
      // after Stop the guide is off
      await json(t.app, "POST", "/api/research/end", { headers: guest, body: {} });
      expect((await json(t.app, "POST", "/api/research/guide", { headers: guest, body: { text: "still there?" } })).status).toBe(409);
    } finally { await t.close(); }
  });

  it("first session (gr_7u3lm88fqt): the guest ticks tasks; Stop saves the two closing answers and ends; all in the transcript with times", async () => {
    const t = await seededApp();
    try {
      const mint = await json(t.app, "POST", "/api/research/links", { headers: t.auth, body: { friendName: "Sam" } });
      const first = await t.app.inject({ method: "GET", url: `/research/${tokenOf(mint.body.url)}`, headers: { "user-agent": UA } });
      const guest = { "user-agent": UA, cookie: cookieOf(first.headers["set-cookie"]) };
      // before Agree there are no tasks to tick
      expect((await json(t.app, "POST", "/api/research/tasks", { headers: guest, body: { task: 0, done: true } })).status).toBe(409);
      await t.app.inject({ method: "POST", url: "/research/agree", headers: { ...guest, "content-type": "application/x-www-form-urlencoded" }, payload: "" });
      expect((await json(t.app, "GET", "/api/research/guide", { headers: guest })).body.tasks).toEqual([false, false, false]);

      const ticked = await json(t.app, "POST", "/api/research/tasks", { headers: guest, body: { task: 0, done: true } });
      expect(ticked.status).toBe(200);
      expect(ticked.body.tasks).toEqual([true, false, false]);
      expect((await json(t.app, "POST", "/api/research/tasks", { headers: guest, body: { task: 0, done: true } })).status).toBe(409);
      expect((await json(t.app, "POST", "/api/research/tasks", { headers: guest, body: { task: 7, done: true } })).status).toBe(400);
      await json(t.app, "POST", "/api/research/tasks", { headers: guest, body: { task: 2, done: true } });
      // the guest's chat and tasks: ticks are not chat lines
      const chat = await json(t.app, "GET", "/api/research/guide", { headers: guest });
      expect(chat.body.tasks).toEqual([true, false, true]);
      expect(chat.body.lines).toEqual([]);

      const end = await json(t.app, "POST", "/api/research/end", { headers: guest, body: { answers: ["A town where agents work on goals.", ""] } });
      expect(end.status).toBe(200);
      expect(end.body.researchSession.status).toBe("ended");
      expect((await json(t.app, "POST", "/api/research/tasks", { headers: guest, body: { task: 1, done: true } })).status).toBe(409);

      const one = await json(t.app, "GET", `/api/research/${mint.body.session.id}`, { headers: t.auth });
      const lines = one.body.transcript as { speaker: string; text: string; at: string }[];
      expect(lines.map((l) => [l.speaker, l.text])).toEqual([
        ["task", "Ticked task 1: Find what this collective works on."],
        ["task", "Ticked task 3: Find where you would fund it or ask to join."],
        ["answer", "What is this, in your own words? A town where agents work on goals."],
        ["answer", "Would you use it or fund it? Why or why not? (skipped)"],
      ]);
      expect(lines.every((l) => !Number.isNaN(Date.parse(l.at)))).toBe(true);
      // a second Stop is refused and adds nothing
      expect((await json(t.app, "POST", "/api/research/end", { headers: guest, body: { answers: ["again"] } })).status).toBe(409);
      expect((await json(t.app, "GET", `/api/research/${mint.body.session.id}`, { headers: t.auth })).body.transcript).toHaveLength(4);
    } finally { await t.close(); }
  });

  it("voice (step 3): browser speech through the guide; with the key, a minted client key and both sides in the transcript", async () => {
    vi.stubEnv("MUSTER_TOWN_DATA_KEY", randomBytes(32).toString("hex"));
    const runtime = { askGuide: async () => ({ text: "The hydrant is the decision queue.", error: null }) };
    const t = await seededApp({ runtime: runtime as never });
    try {
      const mint = await json(t.app, "POST", "/api/research/links", { headers: t.auth, body: { friendName: "Sam" } });
      const first = await t.app.inject({ method: "GET", url: `/research/${tokenOf(mint.body.url)}`, headers: { "user-agent": UA } });
      const guest = { "user-agent": UA, cookie: cookieOf(first.headers["set-cookie"]) };
      // before Agree voice is off, even with the key
      await json(t.app, "PUT", `/api/secrets/RESEARCH_VOICE_KEY`, { headers: t.auth, body: { value: "sk-test-secret" } });
      const calls: { url: string; auth: string; body: { expires_after: { seconds: number }; session: { model: string; instructions: string } } }[] = [];
      let fail = false;
      vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
        calls.push({ url, auth: String((init.headers as Record<string, string>).authorization), body: JSON.parse(String(init.body)) });
        return fail ? new Response(JSON.stringify({ error: { message: "quota" } }), { status: 429 }) : new Response(JSON.stringify({ value: "ek_client", expires_at: 123 }), { status: 200 });
      });
      expect((await json(t.app, "POST", "/api/research/voice", { headers: guest, body: {} })).status).toBe(409);
      await t.app.inject({ method: "POST", url: "/research/agree", headers: { ...guest, "content-type": "application/x-www-form-urlencoded" }, payload: "" });
      expect((await json(t.app, "GET", "/api/research/guide", { headers: guest })).body.voice).toBe("live");

      // live: the server mints a client key with the guide's instructions; the secret key never reaches the browser
      const on = await json(t.app, "POST", "/api/research/voice", { headers: guest, body: { screen: "Where they stand: inside Town Hall." } });
      expect(on.status).toBe(200);
      expect(on.body).toMatchObject({ clientKey: "ek_client", model: "gpt-realtime-2.1-mini" });
      expect(JSON.stringify(on.body)).not.toContain("sk-test-secret");
      expect(calls[0]!.url).toBe("https://api.openai.com/v1/realtime/client_secrets");
      expect(calls[0]!.auth).toBe("Bearer sk-test-secret");
      expect(calls[0]!.body.expires_after.seconds).toBeLessThanOrEqual(60);
      expect(calls[0]!.body.session.instructions).toContain("operating manual");
      expect(calls[0]!.body.session.instructions).toContain("inside Town Hall");
      expect(calls[0]!.body.session.instructions).toContain("The friend's name: Sam.");
      // both sides of the call, as written down
      expect((await json(t.app, "POST", "/api/research/voice/lines", { headers: guest, body: { speaker: "friend", text: " what is the hydrant ", screen: "inside Town Hall" } })).body.line).toMatchObject({ speaker: "friend", text: "what is the hydrant", voice: true });
      expect((await json(t.app, "POST", "/api/research/voice/lines", { headers: guest, body: { speaker: "guide", text: "It is the decision queue." } })).status).toBe(200);
      expect((await json(t.app, "POST", "/api/research/voice/lines", { headers: guest, body: { speaker: "note", text: "forged" } })).status).toBe(400);
      // the provider refuses: a note, and a 502 the friend can read
      fail = true;
      const down = await json(t.app, "POST", "/api/research/voice", { headers: guest, body: {} });
      expect(down.status).toBe(502);
      expect(down.body.error).not.toContain("quota");

      // the browser's speech: a spoken question through the text guide
      const spoken = await json(t.app, "POST", "/api/research/guide", { headers: guest, body: { text: "and the goal tree?", voice: true } });
      expect(spoken.body.lines.map((l: { voice: boolean }) => l.voice)).toEqual([true, true]);

      const tr = (await json(t.app, "GET", `/api/research/${mint.body.session.id}`, { headers: t.auth })).body.transcript;
      expect(tr.map((l: { speaker: string; voice: boolean; text: string }) => [l.speaker, l.voice, l.text])).toEqual([
        ["note", true, "Voice on."], ["friend", true, "what is the hydrant"], ["guide", true, "It is the decision queue."],
        ["note", true, "Voice on."], ["note", true, "Voice could not start this time."],
        ["friend", true, "and the goal tree?"], ["guide", true, "The hydrant is the decision queue."],
      ]);
      expect(tr[1].screen).toBe("inside Town Hall");
      expect(tr[2].screen).toBeNull();

      // without the key: browser speech only; after Stop nothing more is saved
      await json(t.app, "DELETE", "/api/secrets/RESEARCH_VOICE_KEY", { headers: t.auth });
      expect((await json(t.app, "GET", "/api/research/guide", { headers: guest })).body.voice).toBe("browser");
      expect((await json(t.app, "POST", "/api/research/voice", { headers: guest, body: {} })).status).toBe(409);
      await json(t.app, "POST", "/api/research/end", { headers: guest, body: {} });
      expect((await json(t.app, "POST", "/api/research/voice/lines", { headers: guest, body: { speaker: "friend", text: "hi" } })).status).toBe(409);
      // a member with no research session cannot post lines
      const member = t.world.ops.createUser("Member").token;
      expect((await json(t.app, "POST", "/api/research/voice/lines", { headers: { authorization: `Bearer ${member}` }, body: { speaker: "friend", text: "hi" } })).status).toBe(404);
    } finally { await t.close(); }
  });
});
