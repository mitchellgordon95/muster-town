import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { clock, fitScale, indexAt, mapAt, megabytes, placeLines, seekOffset, splitRecording, type RecEvent } from "../src/research/replay";
import { routeOf } from "../src/route";
import { demoEvents, demoTranscript, demoRecording } from "../src/mock/researchFixture";

const ev = (t: number, type: number, data?: unknown): RecEvent => ({ type, timestamp: 1000 + t, t, data });
const map = (t: number) => ev(t, 5, { tag: "map", payload: { w: 10, h: 10, box: { x: 0, y: 0, w: 10, h: 10 }, webp: `img${t}` } });

describe("research replay model (gr_oi1nj61b6t step 2)", () => {
  it("takes map snapshots out of the replayed stream and the action trail into markers", () => {
    const s = splitRecording([map(2000), ev(0, 4, { width: 800, height: 600 }), ev(5, 2, {}), ev(3000, 5, { tag: "action", payload: { kind: "press", label: "Fund" } }), ev(4000, 3, {})]);
    expect(s.dom.map((e) => e.type)).toEqual([4, 2, 5, 3]);
    expect(s.maps.map((m) => m.webp)).toEqual(["img2000"]);
    expect(s.markers).toEqual([{ t: 3000, kind: "press", label: "Pressed Fund" }]);
    expect(s.t0).toBe(0);
    expect(s.end).toBe(4000);
  });

  it("indexAt is the last item at or before t", () => {
    fc.assert(fc.property(fc.array(fc.nat(100_000)), fc.integer({ min: -10, max: 110_000 }), (ts, t) => {
      const items = [...ts].sort((a, b) => a - b).map((x) => ({ t: x }));
      const i = indexAt(items, t);
      const want = items.reduce((k, it, j) => (it.t <= t ? j : k), -1);
      expect(i).toBe(want);
    }));
  });

  it("the map shown at a moment is the newest snapshot not after it", () => {
    const { maps } = splitRecording([map(0), map(2000), map(4000)]);
    expect(mapAt(maps, 3999)?.webp).toBe("img2000");
    expect(mapAt(maps, 4000)?.webp).toBe("img4000");
    expect(mapAt([], 10)).toBeNull();
  });

  it("transcript lines sit at at − startedAt, in time order, never before the start", () => {
    const placed = placeLines([{ at: "2026-12-01T15:00:05.000Z", n: 1 }, { at: "2026-12-01T14:59:00.000Z", n: 2 }, { at: "2026-12-01T15:00:02.500Z", n: 3 }], "2026-12-01T15:00:00.000Z");
    expect(placed.map((p) => [p.t, p.line.n])).toEqual([[0, 2], [2500, 3], [5000, 1]]);
    fc.assert(fc.property(fc.array(fc.integer({ min: -60_000, max: 3_600_000 })), (offs) => {
      const start = Date.parse("2026-12-01T15:00:00.000Z");
      const p = placeLines(offs.map((o) => ({ at: new Date(start + o).toISOString() })), new Date(start).toISOString());
      expect(p).toHaveLength(offs.length);
      for (let i = 1; i < p.length; i++) expect(p[i]!.t).toBeGreaterThanOrEqual(p[i - 1]!.t);
      for (const x of p) expect(x.t).toBeGreaterThanOrEqual(0);
    }));
  });

  it("a seek stays inside the recording", () => {
    fc.assert(fc.property(fc.integer({ min: -1e6, max: 1e7 }), fc.nat(10_000), fc.nat(1e6), (t, t0, len) => {
      const off = seekOffset(t, t0, t0 + len);
      expect(off).toBeGreaterThanOrEqual(0);
      expect(off).toBeLessThanOrEqual(len);
    }));
  });

  it("formats time, size and the fit", () => {
    expect(clock(0)).toBe("0:00");
    expect(clock(65_400)).toBe("1:05");
    expect(clock(3_725_000)).toBe("1:02:05");
    expect(megabytes(4.04 * 1024 * 1024)).toBe("4.0 MB");
    expect(megabytes(2048)).toBe("2 KB");
    expect(fitScale({ w: 1280, h: 720 }, { w: 640, h: 720 })).toBe(0.5);
    expect(fitScale({ w: 800, h: 600 }, { w: 2000, h: 2000 })).toBe(1);
  });

  it("the mock's demo session replays: a meta and full snapshot first, map frames, markers, its transcript inside it", () => {
    const s = splitRecording(demoEvents());
    expect(s.dom[0]?.type).toBe(4);
    expect(s.dom[1]?.type).toBe(2);
    expect(s.maps.length).toBeGreaterThan(10);
    expect(s.markers.some((m) => m.kind === "route")).toBe(true);
    const lines = placeLines(demoTranscript(), demoRecording.startedAt);
    expect(lines.every((l) => l.t > 0 && l.t <= s.end)).toBe(true);
  });

  it("#/research and #/research/<rx id> open the research page", () => {
    expect(routeOf("#/research")).toEqual({ panel: { kind: "research" } });
    expect(routeOf("#/research/rx_ab12cd34ef")).toEqual({ panel: { kind: "research", id: "rx_ab12cd34ef" } });
    expect(routeOf("#/research/gr_ab12cd34ef")).toBeNull();
  });
});
