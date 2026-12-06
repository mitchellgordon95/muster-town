import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { acceptChunk, expiredRecordings, offsetOf, placeEvents, RESEARCH_KEEP_DAYS, RESEARCH_MAX_BYTES, ResearchRecordings, type ResearchSession } from "../src/research-recordings.ts";

const NOW = new Date("2026-12-02T20:40:00.000Z");
const friend: ResearchSession = { id: "rx_friend01", userId: "us_friend", status: "consented", consentedAt: NOW.toISOString() };

function store(sessions: ResearchSession[] = [friend]) {
  const r = new ResearchRecordings(":memory:");
  r.sessions = { get: (id) => sessions.find((s) => s.id === id) ?? null };
  return r;
}

describe("research recordings: pure core (gr_oi1nj61b6t)", () => {
  it("placeEvents: t is ms from the client's start, never negative, and the rest of the event is kept", () => {
    fc.assert(fc.property(fc.integer({ min: 0, max: 2e12 }), fc.array(fc.integer({ min: -5000, max: 3_600_000 })), (start, offs) => {
      const out = placeEvents(offs.map((o) => ({ timestamp: start + o, type: 5 })), start);
      expect(out.map((e) => e.t)).toEqual(offs.map((o) => Math.max(0, o)));
      expect(out.every((e) => e.type === 5)).toBe(true);
    }));
  });

  it("offsetOf: a server-stamped line sits at its ms from startedAt (the transcript's time base)", () => {
    fc.assert(fc.property(fc.integer({ min: 0, max: 7_200_000 }), (ms) => {
      expect(offsetOf(new Date(NOW.getTime() + ms).toISOString(), NOW.toISOString())).toBe(ms);
    }));
    expect(offsetOf("2026-12-02T20:39:00.000Z", NOW.toISOString())).toBe(0);
  });

  it("acceptChunk: a stored seq is a duplicate whatever its size; a new one is refused only past the cap", () => {
    fc.assert(fc.property(fc.uniqueArray(fc.nat(500)), fc.nat(RESEARCH_MAX_BYTES), fc.nat(500), fc.nat(2 * 1024 * 1024), (chunks, bytes, seq, size) => {
      const v = acceptChunk({ chunks, bytes }, seq, size);
      if (chunks.includes(seq)) expect(v).toEqual({ ok: true, duplicate: true });
      else if (bytes + size > RESEARCH_MAX_BYTES) expect(v).toEqual({ ok: false, reason: "cap" });
      else expect(v).toEqual({ ok: true, duplicate: false });
    }));
    expect(acceptChunk({ chunks: [], bytes: 0 }, -1, 1)).toEqual({ ok: false, reason: "seq" });
  });
});

describe("research recordings: the private store", () => {
  it("only the consented friend writes; the start fixes startedAt; chunks are idempotent and read back in order", () => {
    const r = store([friend, { ...friend, id: "rx_ended0001", status: "ended" }]);
    expect(() => r.start(friend.id, "us_someone", NOW)).toThrow(/Only the friend/);
    expect(() => r.start("rx_ended0001", friend.userId, NOW)).toThrow(/Only the friend/);
    expect(() => r.start("rx_unknown01", friend.userId, NOW)).toThrow(/Only the friend/);
    expect(() => r.put(friend.id, friend.userId, { seq: 0, clientStartMs: 0, events: [] }, NOW)).toThrow(/Start the recording/);

    const m = r.start(friend.id, friend.userId, NOW, { clientStartMs: 1000 });
    expect(m.startedAt).toBe(NOW.toISOString());
    expect(r.start(friend.id, friend.userId, new Date(NOW.getTime() + 60_000)).startedAt).toBe(NOW.toISOString());

    const ev = (ts: number) => ({ type: 3, timestamp: ts, data: { source: 1 } });
    expect(r.put(friend.id, friend.userId, { seq: 1, clientStartMs: 1000, events: [ev(12_000)] }, NOW).duplicate).toBe(false);
    expect(r.put(friend.id, friend.userId, { seq: 0, clientStartMs: 1000, events: [ev(1000), ev(2500)] }, NOW).duplicate).toBe(false);
    const again = r.put(friend.id, friend.userId, { seq: 0, clientStartMs: 1000, events: [ev(1000), ev(2500)] }, NOW);
    expect(again).toMatchObject({ duplicate: true, meta: { chunks: [0, 1], events: 3 } });

    const read = r.events(friend.id);
    expect(read.events.map((e) => e.t)).toEqual([0, 1500, 11_000]);
    expect(read.next).toBeNull();
    expect(r.events(friend.id, 1, 1).events).toHaveLength(1);
    expect(r.events(friend.id, 0, 1).next).toBe(1);
    expect(r.list().map((x) => x.rsId)).toEqual([friend.id]);
    expect(() => r.events("../../etc")).toThrow(/Not a research session id/);
  });
});

describe("research recordings: retention (gr_oi1nj61b6t step 3)", () => {
  const DAY = 86_400_000;
  it("expiredRecordings: exactly those started more than 30 days ago (an unreadable start counts as expired)", () => {
    fc.assert(fc.property(fc.array(fc.integer({ min: 0, max: 60 * DAY })), (ages) => {
      const metas = ages.map((a, i) => ({ rsId: `rx_age${i}xx`, startedAt: new Date(NOW.getTime() - a).toISOString() }));
      expect(expiredRecordings(metas, NOW.getTime())).toEqual(metas.filter((_, i) => ages[i]! > RESEARCH_KEEP_DAYS * DAY).map((m) => m.rsId));
    }));
    expect(expiredRecordings([{ rsId: "rx_badxx", startedAt: "nope" }], NOW.getTime())).toEqual(["rx_badxx"]);
  });

  it("sweep deletes old recordings once a day; remove deletes one; nothing else is touched", () => {
    const old: ResearchSession = { ...friend, id: "rx_old0001" };
    const r = store([friend, old]);
    r.start(old.id, friend.userId, new Date(NOW.getTime() - 31 * DAY));
    r.put(old.id, friend.userId, { seq: 0, clientStartMs: 0, events: [{ timestamp: 1 }] }, NOW);
    r.start(friend.id, friend.userId, NOW);
    expect(r.sweep(NOW)).toEqual([old.id]);
    expect(r.meta(old.id)).toBeNull();
    expect(r.list().map((m) => m.rsId)).toEqual([friend.id]);
    expect(r.remove(friend.id)).toBe(true);
    expect(r.remove(friend.id)).toBe(false);
    expect(r.list()).toEqual([]);
  });

  it("sweep runs at most once a day: a recording that expires between passes goes at the next pass", () => {
    const r = store();
    r.start(friend.id, friend.userId, new Date(NOW.getTime() - 30 * DAY + 6 * 3_600_000));
    expect(r.sweep(NOW)).toEqual([]);
    expect(r.sweep(new Date(NOW.getTime() + 12 * 3_600_000))).toEqual([]);
    expect(r.meta(friend.id)).not.toBeNull();
    expect(r.sweep(new Date(NOW.getTime() + 25 * 3_600_000))).toEqual([friend.id]);
  });
});
