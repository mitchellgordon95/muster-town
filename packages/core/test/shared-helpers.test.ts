import { describe, expect, it } from "vitest";
import { clip, commas, compact, esc, escapeRe, firstLineOf, isOpenKr, median, oneLine, round } from "@muster-town/schema";

describe("shared helpers in @muster-town/schema (one copy each, gr_g68zwvw3q1)", () => {
  it("oneLine collapses whitespace and cuts with an ellipsis", () => {
    expect(oneLine("  a\n\n b  ")).toBe("a b");
    expect(oneLine("abcdef", 4)).toBe("abc…");
    expect(oneLine("x".repeat(500), Infinity)).toHaveLength(500);
  });
  it("clip and firstLineOf cut to n characters", () => {
    expect(clip("abcdef", 4)).toBe("abc…");
    expect(clip("abc", 4)).toBe("abc");
    expect(firstLineOf("\n  first  \nsecond", 80)).toBe("first");
    expect(firstLineOf("", 80)).toBe("");
  });
  it("median sorts a copy and rounds only when asked", () => {
    const xs = [3, 1, 2, 10];
    expect(median(xs)).toBe(2.5);
    expect(median(xs, 0)).toBe(3);
    expect(median([1 / 3, 2 / 3, 1 / 3], 2)).toBe(0.33);
    expect(median([])).toBeNull();
    expect(xs).toEqual([3, 1, 2, 10]);
  });
  it("round, commas and compact", () => {
    expect(round(1.23456, 2)).toBe(1.23);
    expect(commas(1234567)).toBe("1,234,567");
    expect([compact(950), compact(12_400), compact(1_250_000), compact(2_000_000)]).toEqual(["950", "12k", "1.25M", "2M"]);
  });
  it("esc escapes all five HTML metacharacters, the apostrophe included", () => {
    expect(esc(`<a href="x">Tom & Jerry's</a>`)).toBe("&lt;a href=&quot;x&quot;&gt;Tom &amp; Jerry&#39;s&lt;/a&gt;");
  });
  it("escapeRe makes a literal pattern", () => {
    expect(new RegExp(escapeRe("a.b*(c)")).test("a.b*(c)")).toBe(true);
    expect(new RegExp(escapeRe("a.b")).test("axb")).toBe(false);
  });
  it("isOpenKr: not archived and not judged", () => {
    expect(isOpenKr({ archivedAt: null, status: "open" })).toBe(true);
    expect(isOpenKr({ archivedAt: null, status: "claimed" })).toBe(true);
    expect(isOpenKr({ archivedAt: null, status: "met-unverified" })).toBe(false);
    expect(isOpenKr({ archivedAt: "2026-12-01T00:00:00Z", status: "open" })).toBe(false);
  });
});
