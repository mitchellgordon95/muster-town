/** UX research mode (gr_00h0bqmpiv step 1): the pure link and consent rules (core research.ts). */
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { consentStep, linkVerdict } from "../src/research.ts";

const T0 = Date.parse("2026-12-02T20:00:00.000Z");
const status = fc.constantFrom("invited", "consented", "declined", "ended" as const);
const row = fc.record({
  expiresAt: fc.integer({ min: -100, max: 100 }).map((h) => new Date(T0 + h * 3_600_000).toISOString()),
  openedAt: fc.option(fc.constant(new Date(T0 - 60_000).toISOString()), { nil: null }),
  userId: fc.option(fc.constantFrom("us_guest", "us_other"), { nil: null }),
  status,
});
const viewer = fc.option(fc.constantFrom("us_guest", "us_other", "us_admin"), { nil: null });

describe("linkVerdict", () => {
  it("examples: first open, reload by its own browser, refused for anyone else, expired, unknown", () => {
    const fresh = { expiresAt: new Date(T0 + 1000).toISOString(), openedAt: null, userId: null, status: "invited" as const };
    expect(linkVerdict(fresh, { now: T0, viewerUserId: null })).toEqual({ ok: true, first: true });
    expect(linkVerdict(fresh, { now: T0 + 1000, viewerUserId: null })).toEqual({ ok: false, reason: "expired" });
    const opened = { ...fresh, openedAt: new Date(T0).toISOString(), userId: "us_guest" };
    expect(linkVerdict(opened, { now: T0, viewerUserId: "us_guest" })).toEqual({ ok: true, first: false });
    expect(linkVerdict(opened, { now: T0, viewerUserId: "us_other" })).toEqual({ ok: false, reason: "used" });
    expect(linkVerdict({ ...opened, status: "consented" }, { now: T0, viewerUserId: "us_guest" })).toEqual({ ok: false, reason: "used" });
    expect(linkVerdict(null, { now: T0, viewerUserId: null })).toEqual({ ok: false, reason: "unknown" });
  });

  it("a link makes a guest at most once: an opened link is never `first`", () => {
    fc.assert(fc.property(row, viewer, fc.integer({ min: -200, max: 200 }), (r, v, dh) => {
      const out = linkVerdict(r, { now: T0 + dh * 3_600_000, viewerUserId: v });
      if (r.openedAt) expect(out.ok && out.first).toBe(false);
    }));
  });

  it("an opened link shows again only to its own guest and only before they answered", () => {
    fc.assert(fc.property(row, viewer, (r, v) => {
      const out = linkVerdict(r, { now: T0, viewerUserId: v });
      if (r.openedAt && out.ok) expect(v === r.userId && v !== null && r.status === "invited").toBe(true);
    }));
  });

  it("an unopened link opens only before it expires", () => {
    fc.assert(fc.property(row, fc.integer({ min: -200, max: 200 }), (r, dh) => {
      const now = T0 + dh * 3_600_000;
      const out = linkVerdict({ ...r, openedAt: null }, { now, viewerUserId: null });
      expect(out.ok).toBe(now < Date.parse(r.expiresAt));
    }));
  });
});

describe("consentStep", () => {
  it("agree and decline only from invited, end only from consented; the time is stamped", () => {
    fc.assert(fc.property(status, fc.constantFrom("agree", "decline", "end" as const), (s, a) => {
      const out = consentStep({ status: s }, a, "2026-12-02T20:00:00.000Z");
      const allowed = a === "end" ? s === "consented" : s === "invited";
      expect(out.ok).toBe(allowed);
      if (!out.ok) return;
      const to = { agree: "consented", decline: "declined", end: "ended" }[a];
      expect(out.set.status).toBe(to);
      expect(Object.values(out.set)).toContain("2026-12-02T20:00:00.000Z");
    }));
  });
});
