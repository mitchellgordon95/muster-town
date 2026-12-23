import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { GrantSteps, allStepsDone, grantSettledLine, runningFor } from "../src/panels/Places";
import type { GrantView } from "@muster-town/schema";

// grant B gr_b5fyqibfx2 step 2 (kr_snardl39qh): the grant card lists the plan's steps, numbered, with each step's state once funded
const steps = [{ title: "Build it", description: "the PR" }, { title: "Check it live", description: "as a guest" }, { title: "Close it", description: "close" }];

describe("the grant card's steps", () => {
  it("a proposal lists its steps numbered, with no state", () => {
    const html = renderToStaticMarkup(<GrantSteps grant={{ steps, stepStates: [null, null, null] }} />);
    expect(html).toContain("<ol class=\"grant-steps\">");
    expect(html.match(/<li/g)).toHaveLength(3);
    expect(html).toContain("Build it");
    expect(html).toContain("funding queues step 1");
    expect(html).not.toContain("grant-step-state");
  });

  it("a funded grant marks each step done, running or queued from its latest assignment", () => {
    const html = renderToStaticMarkup(<GrantSteps grant={{ steps, stepStates: [
      { assignmentId: "as_1", status: "done", reportId: "dc_1" }, { assignmentId: "as_2", status: "active", reportId: null }, null,
    ] }} />);
    expect(html).toContain("grant-step-state done");
    expect(html).toContain("· running");
    expect(html.match(/grant-step-state/g)).toHaveLength(2);
  });

  it("a running step names its agent, how long it has run and what it spent of its size (gr_3puhm1vleo, kr_tf088fjzd9)", () => {
    const startedAt = new Date(Date.now() - 40 * 60_000).toISOString();
    const html = renderToStaticMarkup(<GrantSteps grant={{ steps, stepStates: [
      { assignmentId: "as_1", status: "done", reportId: "dc_1" },
      { assignmentId: "as_2", status: "active", reportId: null, agentId: "ag_teo1", agentName: "Teo 1", startedAt, spentTokens: 73_000, priceTokens: 150_000 }, null,
    ] }} />);
    expect(html).toContain("grant-step-now");
    expect(html).toContain("Step 2 of 3");
    expect(html).toMatch(/<button[^>]*class="link"[^>]*>Teo 1<\/button>/);
    expect(html).toContain("40 min");
    expect(html).toContain("73k of 150k");
  });

  it("running time reads in plain words", () => {
    const now = Date.parse("2026-12-23T12:00:00Z");
    const ago = (m: number) => new Date(now - m * 60_000).toISOString();
    expect(runningFor(ago(0), now)).toBe("just started");
    expect(runningFor(ago(40), now)).toBe("40 min");
    expect(runningFor(ago(125), now)).toBe("2 h 5 min");
    expect(runningFor(ago(120), now)).toBe("2 h");
    expect(runningFor(ago(3 * 24 * 60), now)).toBe("3 days");
  });

  it("a funded grant with every step done waits on its manager to close it", () => {
    const done = [0, 1, 2].map((i) => ({ assignmentId: `as_${i}`, status: "done" as const, reportId: null }));
    expect(allStepsDone({ steps, stepStates: done })).toBe(true);
    expect(allStepsDone({ steps, stepStates: [done[0]!, done[1]!, null] })).toBe(false);
    const g = { status: "funded", grantTokens: 390_000, fundedAt: null, steps, stepStates: done } as unknown as GrantView;
    expect(grantSettledLine(g, "Teo")).toMatch(/^All steps done · waits on ★ Teo to close it\./);
    expect(grantSettledLine(g, "Teo")).not.toContain("sessions draw on it");
    expect(grantSettledLine({ ...g, stepStates: [done[0]!, null, null] } as GrantView)).toContain("sessions draw on it");
  });

  it("a grant from before steps shows nothing", () => {
    expect(renderToStaticMarkup(<GrantSteps grant={{ steps: [], stepStates: [] }} />)).toBe("");
  });
});
