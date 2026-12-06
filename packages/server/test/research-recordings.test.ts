import { answerResearch, createUser, mintResearchLink, openResearchLink, registerVisitor } from "@muster-town/core";
import { afterEach, describe, expect, it } from "vitest";
import { seededApp } from "./helpers.ts";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()!(); });

describe("research recording routes (gr_oi1nj61b6t, kr_9yx3rdnmen)", () => {
  it("the consented friend records; nobody else writes; an admin or a resident agent reads, never cached; nothing goes to /api/media", async () => {
    const s = await seededApp();
    cleanups.push(s.close);
    // Onboarding's flow (core research.ts): a link, its first open makes the guest, Agree consents
    const now = Date.now();
    const { session, token } = mintResearchLink(s.world, s.seed.admin.id, "Friend", { now });
    const opened = openResearchLink(s.world, token, { now, viewerUserId: null });
    const friend = { user: s.world.users.get(opened.userId)!, token: s.world.tokens.create("user", opened.userId) };
    const other = createUser(s.world, "Someone");
    const rx = session.id;
    const as = (t: string) => ({ authorization: `Bearer ${t}` });
    // invited, not yet consented: no recording
    expect((await s.app.inject({ method: "POST", url: `/api/research/${rx}/recording`, headers: as(friend.token), payload: {} })).statusCode).toBe(403);
    answerResearch(s.world, opened.userId, "agree", { now });
    const mediaBefore = s.world.db.prepare("SELECT COUNT(*) AS n FROM media").get() as { n: number };

    // a friend let in or not: the write gate lets the route decide
    const start = await s.app.inject({ method: "POST", url: `/api/research/${rx}/recording`, headers: as(friend.token), payload: { clientStartMs: 1000, rttMs: 80 } });
    expect(start.statusCode).toBe(200);
    expect(Date.parse(start.json().startedAt)).toBeGreaterThan(0);
    expect(start.headers["cache-control"]).toBe("private, no-store");

    const chunk = { seq: 0, clientStartMs: 1000, events: [{ type: 4, timestamp: 1000, data: { href: "x" } }, { type: 5, timestamp: 3000, data: { tag: "map" } }] };
    expect((await s.app.inject({ method: "POST", url: `/api/research/${rx}/chunks`, headers: as(friend.token), payload: chunk })).statusCode).toBe(201);
    expect((await s.app.inject({ method: "POST", url: `/api/research/${rx}/chunks`, headers: as(friend.token), payload: chunk })).json().duplicate).toBe(true);
    expect((await s.app.inject({ method: "POST", url: `/api/research/${rx}/chunks`, headers: as(other.token), payload: chunk })).statusCode).toBe(403);
    expect((await s.app.inject({ method: "POST", url: `/api/research/${rx}/chunks`, payload: chunk })).statusCode).toBe(401);
    expect((await s.app.inject({ method: "POST", url: "/api/research/rx_nobody01/recording", headers: as(friend.token), payload: {} })).statusCode).toBe(403);

    for (const url of ["/api/research/recordings", `/api/research/${rx}/events`]) {
      expect((await s.app.inject({ method: "GET", url })).statusCode).toBe(401);
      expect((await s.app.inject({ method: "GET", url, headers: as(other.token) })).statusCode).toBe(403);
      expect((await s.app.inject({ method: "GET", url, headers: as(friend.token) })).statusCode).toBe(403);
    }
    const list = await s.app.inject({ method: "GET", url: "/api/research/recordings", headers: s.auth });
    expect(list.statusCode).toBe(200);
    expect(list.json().recordings).toMatchObject([{ rsId: rx, userName: "Friend", chunks: [0], events: 2 }]);
    const ev = await s.app.inject({ method: "GET", url: `/api/research/${rx}/events`, headers: s.auth });
    expect(ev.headers["cache-control"]).toBe("private, no-store");
    expect(ev.json().events.map((e: { t: number }) => e.t)).toEqual([0, 2000]);
    // the collective's own agents read it too (a manager or its fork writes the report; ak_7fug8o7bqd); a stranger's agent cannot
    const resident = s.world.tokens.create("agent", s.seed.manager!.id);
    const visitor = registerVisitor(s.world, other.user.id, { name: "Stranger's agent" }).token;
    for (const url of ["/api/research/recordings", `/api/research/${rx}/events`]) {
      const r = await s.app.inject({ method: "GET", url, headers: as(resident) });
      expect(r.statusCode).toBe(200);
      expect(r.headers["cache-control"]).toBe("private, no-store");
      expect((await s.app.inject({ method: "GET", url, headers: as(visitor) })).statusCode).toBe(403);
    }
    expect((await s.app.inject({ method: "GET", url: `/api/research/${rx}/events`, headers: as(resident) })).json().events).toHaveLength(2);
    // reading opens no write: the resident still cannot add a chunk
    expect((await s.app.inject({ method: "POST", url: `/api/research/${rx}/chunks`, headers: as(resident), payload: { ...chunk, seq: 9 } })).statusCode).toBe(403);

    // Stop ends the session: no more chunks
    answerResearch(s.world, opened.userId, "end", { now });
    expect((await s.app.inject({ method: "POST", url: `/api/research/${rx}/chunks`, headers: as(friend.token), payload: { ...chunk, seq: 1 } })).statusCode).toBe(403);

    const mediaAfter = s.world.db.prepare("SELECT COUNT(*) AS n FROM media").get() as { n: number };
    expect(mediaAfter.n).toBe(mediaBefore.n);

    // Delete: an admin only; the friend, another human and a resident agent are refused; then it is gone
    const del = `/api/research/${rx}/recording`;
    for (const h of [as(friend.token), as(other.token), as(resident)]) expect((await s.app.inject({ method: "DELETE", url: del, headers: h })).statusCode).toBe(403);
    expect((await s.app.inject({ method: "DELETE", url: del, headers: s.auth })).json()).toEqual({ deleted: rx });
    expect((await s.app.inject({ method: "GET", url: `/api/research/${rx}/events`, headers: s.auth })).statusCode).toBe(404);
    expect((await s.app.inject({ method: "DELETE", url: del, headers: s.auth })).statusCode).toBe(404);
  });
});
