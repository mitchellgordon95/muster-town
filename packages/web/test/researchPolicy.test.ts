import { describe, expect, it } from "vitest";
import { isSecretField, mapEveryMs, MAX_BYTES, shouldFlush, SLOW_MAP_BYTES, snapshotSize, thumbHash } from "../src/research/policy";

describe("research recorder policy (gr_oi1nj61b6t)", () => {
  it("masks passwords, token and key fields, .rr-mask and pasted Anthropic keys; leaves chat text alone", () => {
    expect(isSecretField({ type: "password" })).toBe(true);
    expect(isSecretField({ type: "text", name: "apiKey" })).toBe(true);
    expect(isSecretField({ type: "text", placeholder: "Paste your token" })).toBe(true);
    expect(isSecretField({ type: "text", inMask: true })).toBe(true);
    expect(isSecretField({ type: "text" }, "sk-ant-oat01-abc")).toBe(true);
    expect(isSecretField({ type: "text", placeholder: "Say something" }, "hello there")).toBe(false);
  });
  it("a chunk goes at 512 KB or 10 s, never empty", () => {
    expect(shouldFlush(0, 60_000)).toBe(false);
    expect(shouldFlush(100, 9_999)).toBe(false);
    expect(shouldFlush(100, 10_000)).toBe(true);
    expect(shouldFlush(512 * 1024, 0)).toBe(true);
  });
  it("map every 2 s, every 10 s past 40 MB, none at the cap; at most 640 px wide", () => {
    expect(mapEveryMs(0)).toBe(2000);
    expect(mapEveryMs(SLOW_MAP_BYTES)).toBe(10_000);
    expect(mapEveryMs(MAX_BYTES)).toBeNull();
    expect(snapshotSize(1920, 1080)).toEqual({ w: 640, h: 360 });
    expect(snapshotSize(400, 300)).toEqual({ w: 400, h: 300 });
  });
  it("thumbHash ignores low-bit noise and sees real change", () => {
    const a = new Uint8Array(32 * 18 * 4).fill(100);
    const noisy = a.map((v, i) => (i % 4 === 3 ? v : v + (i % 3)));
    const changed = a.map((v, i) => (i < 400 ? 250 : v));
    expect(thumbHash(noisy)).toBe(thumbHash(a));
    expect(thumbHash(changed)).not.toBe(thumbHash(a));
  });
});
