// @vitest-environment happy-dom
/**
 * Goal proposals waiting (as_c5go4lb1co, Mitchell's 1:1 mt_8vinx8akae): the Goal tree's header count opens the whole
 * town's list, `#/goals/proposals` deep-links it, and the decision queue says how many wait there with no ask.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { api, getApi } from "../src/api";
import { MockApi } from "../src/mock/server";
import { buildings } from "../src/mock/fixture";
import { store } from "../src/state";
import { routeOf, shownHash } from "../src/route";
import { DecisionQueueView, proposalsWithoutAsk } from "../src/panels/DecisionQueue";
import { GoalTreePanel, waitingLine } from "../src/panels/GoalTreePanel";
import { PROPOSALS_VIEW } from "../src/panels/goalTree";

vi.mock("../src/map/sprites", async (orig) => ({ ...(await orig<object>()), portraitUrl: () => "", iconUrl: () => "" }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let roots: Root[] = [];
async function mount(el: React.ReactElement) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  roots.push(root);
  await act(async () => { root.render(el); });
}
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 300)); });
const button = (start: string) => [...document.body.querySelectorAll("button")].find((b) => b.textContent?.trim().startsWith(start)) as HTMLButtonElement | undefined;
beforeAll(async () => { await getApi(); });
afterEach(async () => { for (const r of roots) await act(async () => r.unmount()); roots = []; document.body.innerHTML = ""; vi.restoreAllMocks(); });
/** the goal tree's reads from a fresh mock town (two open proposals the Planner drafted) */
function mockTree() {
  const m = new MockApi();
  vi.spyOn(api(), "goalTree").mockImplementation(() => m.goalTree());
  vi.spyOn(api(), "goalProposals").mockImplementation((s) => m.goalProposals(s));
  vi.spyOn(api(), "decideGoalProposal").mockImplementation((id, i) => m.decideGoalProposal(id, i as never));
  vi.spyOn(api(), "funderWeek").mockResolvedValue(null as never);
}
const signIn = () => { store.state = { ...store.state, panel: null, buildings: buildings as never, me: { isAdmin: true, roles: [], user: { id: "us_mitchell", name: "Mitchell" } } as never }; };

describe("goal proposals waiting", () => {
  it("#/goals/proposals opens the goal tree on the list, and the list's panel ref shares that hash", () => {
    expect(routeOf("#/goals/proposals")).toEqual({ panel: { kind: "goals", id: PROPOSALS_VIEW } });
    expect(shownHash(null, { kind: "goals", id: PROPOSALS_VIEW })).toBe("#/goals/proposals");
    expect(routeOf("#/goals")).toEqual({ panel: { kind: "goals" } });
  });

  it("counts open proposals no live ask is about", () => {
    const ps = [{ id: "gp_a", status: "open" }, { id: "gp_b", status: "open" }, { id: "gp_c", status: "cut" }];
    expect(proposalsWithoutAsk(ps, [])).toBe(2);
    expect(proposalsWithoutAsk(ps, [{ targetId: "gp_a", status: "open" }])).toBe(1);
    expect(proposalsWithoutAsk(ps, [{ targetId: "gp_a", status: "decided" }])).toBe(2);
    expect(waitingLine(1)).toBe("1 proposal waiting");
    expect(waitingLine(3)).toBe("3 proposals waiting");
  });

  it("the queue shows one line that opens the Goal tree on the list; none when zero wait", async () => {
    signIn();
    const open = vi.spyOn(store, "open").mockImplementation(() => undefined);
    await mount(<DecisionQueueView data={{ reports: [], grants: [] }} proposalsWaiting={2} onReload={() => undefined} onClose={() => undefined} />);
    const line = button("2 goal proposals wait in the Goal tree");
    expect(line).toBeTruthy();
    await act(async () => { line!.click(); });
    expect(open).toHaveBeenCalledWith({ kind: "goals", id: PROPOSALS_VIEW });
    open.mockRestore();
    for (const r of roots) await act(async () => r.unmount()); roots = []; document.body.innerHTML = "";
    await mount(<DecisionQueueView data={{ reports: [], grants: [] }} proposalsWaiting={0} onReload={() => undefined} onClose={() => undefined} />);
    expect(document.body.textContent).not.toContain("goal proposal");
  });

  it("the Goal tree's header count opens every open proposal with its buttons; deciding one drops the count", async () => {
    signIn();
    vi.spyOn(store, "can").mockReturnValue(true);
    mockTree();
    await mount(<GoalTreePanel onClose={() => undefined} />);
    await flush();
    const count = button("2 proposals waiting");
    expect(count).toBeTruthy();
    expect(document.body.querySelector(".ge-all-proposals")).toBeNull();
    await act(async () => { count!.click(); });
    expect(document.body.querySelector(".ge-all-proposals")).toBeTruthy();
    expect(document.body.textContent).toContain("A new member knows what to do in their first minute");
    expect(document.body.textContent).toContain("The town stays up and fast as it grows");
    expect([...document.body.querySelectorAll(".ge-all-proposals .goal-proposal")].length).toBe(2);
    expect([...document.body.querySelectorAll(".goal-proposal button")].filter((b) => b.textContent === "Accept").length).toBe(2);
    await act(async () => { button("Accept")!.click(); });
    await flush();
    await flush();
    expect(button("1 proposal waiting"), document.body.textContent ?? "").toBeTruthy();
    expect([...document.body.querySelectorAll(".ge-all-proposals .goal-proposal")].length).toBe(1);
  });

  it("opens straight on the list from the deep link", async () => {
    signIn();
    vi.spyOn(store, "can").mockReturnValue(true);
    mockTree();
    await mount(<GoalTreePanel goalId={PROPOSALS_VIEW} onClose={() => undefined} />);
    await flush();
    expect(document.body.querySelector(".ge-all-proposals")).toBeTruthy();
    expect(button("2 proposals waiting")?.getAttribute("aria-pressed")).toBe("true");
  });
});
