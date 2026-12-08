// @vitest-environment happy-dom
/**
 * Two goal-tree nits from Mitchell (1:1 mt_8vinx8akae, as_qmnt9znkxu): unfolding a goal on the canvas keeps the box
 * where it was and brings its children's row into view (no dragging to find them), and a goal proposal presented in a
 * 1:1 links "N more proposals waiting" to the whole town's list.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { GoalTreeNode } from "@muster-town/schema";
import { api, getApi } from "../src/api";
import { MockApi } from "../src/mock/server";
import { buildings } from "../src/mock/fixture";
import { store } from "../src/state";
import { BOX, layoutTree, revealFamily, type View } from "../src/panels/goalCanvas";
import { GoalCanvas } from "../src/panels/GoalCanvas";
import { PresentedProposal, moreProposals } from "../src/panels/MeetingPanel";
import { PROPOSALS_VIEW } from "../src/panels/goalTree";

vi.mock("../src/map/sprites", async (orig) => ({ ...(await orig<object>()), portraitUrl: () => "", iconUrl: () => "" }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const owner = { goalId: "gl_town", userId: "us_mitchell", name: "Mitchell" };
const goal = (id: string, parentId: string | null, children: GoalTreeNode[] = []): GoalTreeNode =>
  ({ id, parentId, text: id, status: "active", ownerId: null, owner, buildings: [], keyResults: [], children });
/** root › four goals; the last (gl_d) has six goals under it, each with two more: a deep, wide corner */
function deep(): GoalTreeNode {
  const kids = Array.from({ length: 6 }, (_, i) => goal(`gl_d${i}`, "gl_d", [goal(`gl_d${i}a`, `gl_d${i}`), goal(`gl_d${i}b`, `gl_d${i}`)]));
  return goal("gl_town", null, ["gl_a", "gl_b", "gl_c"].map((id) => goal(id, "gl_town")).concat(goal("gl_d", "gl_town", kids)));
}
const inside = (v: View, b: { x: number; y: number; h: number }, w: number, h: number) =>
  v.x + b.x * v.k >= -0.5 && v.y + b.y * v.k >= -0.5 && v.x + (b.x + BOX.w) * v.k <= w + 0.5 && v.y + (b.y + b.h) * v.k <= h + 0.5;

describe("revealFamily: an unfolded goal's children come into view", () => {
  const root = deep();
  for (const [w, h] of [[760, 700], [390, 420]] as const) {
    it(`at a ${w}×${h} canvas the box and every child end up on screen`, () => {
      const folded = layoutTree(root, false, new Set(["gl_d"]));
      const open = layoutTree(root, false, new Set(["gl_d0", "gl_d1", "gl_d2", "gl_d3", "gl_d4", "gl_d5"]));
      const before = folded.boxes.find((b) => b.node.id === "gl_d")!, after = open.boxes.find((b) => b.node.id === "gl_d")!;
      // the box sits low on the right of the screen at 1:1 (its children's row would land below the fold)
      const v0: View = { k: 1, x: w - before.x - BOX.w - 10, y: h - before.y - before.h - 10 };
      const kept = { ...v0, x: v0.x + (before.x - after.x), y: v0.y + (before.y - after.y) };
      const kids = open.boxes.filter((b) => b.parentId === "gl_d");
      expect(kids.length).toBe(6);
      const v = revealFamily(kept, after, kids, w, h)!;
      expect(v).toBeTruthy();
      expect(v.k).toBeLessThanOrEqual(1);
      expect(v.k).toBeGreaterThanOrEqual(0.25);
      if (w > 600) for (const b of [after, ...kids]) expect(inside(v, b, w, h), b.node.id).toBe(true);
      else expect(inside(v, after, w, h)).toBe(true); // a phone: the box stays, the row is centred under it
    });
  }

  it("leaves the view alone when the family is already in view; never zooms in", () => {
    const open = layoutTree(deep(), false, new Set(["gl_d0", "gl_d1", "gl_d2", "gl_d3", "gl_d4", "gl_d5"]));
    const d = open.boxes.find((b) => b.node.id === "gl_d")!, kids = open.boxes.filter((b) => b.parentId === "gl_d");
    expect(revealFamily({ k: 0.3, x: 10, y: 10 }, d, kids, 2000, 2000)).toBeNull();
    expect(revealFamily({ k: 0.5, x: 0, y: 0 }, d, [], 800, 600)).toBeNull();
  });

  it("a small step down only pans: the zoom stays and the box moves no further than needed", () => {
    const p = { x: 100, y: 0, h: BOX.h }, kids = [{ x: 100, y: 200, h: BOX.h }];
    const v = revealFamily({ k: 1, x: 0, y: 400 }, p, kids, 800, 600)!;
    expect(v.k).toBe(1);
    expect(v.x).toBe(0);
    expect(v.y + (200 + BOX.h)).toBe(600 - 28); // the row's bottom sits on the margin
  });
});

let roots: Root[] = [];
async function mount(el: React.ReactElement) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  roots.push(root);
  await act(async () => { root.render(el); });
}
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 300)); });
beforeAll(async () => { await getApi(); });
afterEach(async () => { for (const r of roots) await act(async () => r.unmount()); roots = []; document.body.innerHTML = ""; vi.restoreAllMocks(); });

function Tree({ root }: { root: GoalTreeNode }) {
  const [c, setC] = useState<ReadonlySet<string>>(new Set(["gl_d", ...Array.from({ length: 6 }, (_, i) => `gl_d${i}`)]));
  return <GoalCanvas root={root} retired={false} collapsed={c} selected="gl_town" scope={null} proposals={new Map()} canMove={() => false}
    onSelect={() => undefined} onOpen={() => undefined} onChanged={() => undefined}
    onToggle={(id) => setC((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; })} />;
}
const stage = () => { const m = /translate\(([-\d.]+)px, ([-\d.]+)px\) scale\(([-\d.]+)\)/.exec((document.querySelector(".gc-stage") as HTMLElement).style.transform)!; return { x: +m[1], y: +m[2], k: +m[3] }; };

describe("the canvas: pressing a goal's +N chip", () => {
  it("keeps the box on screen and brings its children's row into view; folding again keeps the box put", async () => {
    const W = 760, H = 700;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ x: 0, y: 0, left: 0, top: 0, width: W, height: H, right: W, bottom: H, toJSON: () => ({}) } as DOMRect);
    const root = deep();
    await mount(<Tree root={root} />);
    const chip = () => document.querySelector('[data-goal="gl_d"] .gc-chev') as HTMLButtonElement;
    expect(chip().textContent).toContain("+18");
    await act(async () => { chip().click(); });
    const v = stage();
    const open = layoutTree(root, false, new Set(Array.from({ length: 6 }, (_, i) => `gl_d${i}`)));
    for (const b of open.boxes.filter((x) => x.node.id === "gl_d" || x.parentId === "gl_d")) expect(inside(v, b, W, H), b.node.id).toBe(true);
    const d = open.boxes.find((b) => b.node.id === "gl_d")!, at = { x: v.x + d.x * v.k, y: v.y + d.y * v.k };
    await act(async () => { chip().click(); });
    const w = stage(), folded = layoutTree(root, false, new Set(["gl_d"])).boxes.find((b) => b.node.id === "gl_d")!;
    expect(w.x + folded.x * w.k).toBeCloseTo(at.x);
    expect(w.y + folded.y * w.k).toBeCloseTo(at.y);
  });
});

describe("a goal proposal presented in a 1:1", () => {
  it("counts the other open proposals", () => {
    expect(moreProposals([{ id: "a", status: "open" }, { id: "b", status: "open" }, { id: "c", status: "cut" }], "a")).toBe(1);
    expect(moreProposals([{ id: "a", status: "open" }], "a")).toBe(0);
  });

  it("links N more proposals waiting to the whole list, and the count drops when one is decided", async () => {
    store.state = { ...store.state, panel: null, buildings: buildings as never, me: { isAdmin: true, roles: [], user: { id: "us_mitchell", name: "Mitchell" } } as never };
    vi.spyOn(store, "can").mockReturnValue(true);
    const m = new MockApi();
    vi.spyOn(api(), "goalTree").mockImplementation(() => m.goalTree());
    vi.spyOn(api(), "goalProposals").mockImplementation((s) => m.goalProposals(s));
    vi.spyOn(api(), "decideGoalProposal").mockImplementation((id, i) => m.decideGoalProposal(id, i as never));
    const open = await m.goalProposals("open");
    expect(open.length).toBe(2);
    await mount(<PresentedProposal id={open[0].id} title="proposal" />);
    await flush();
    const more = () => [...document.querySelectorAll("button")].find((b) => /more proposals? waiting/.test(b.textContent ?? "")) as HTMLButtonElement | undefined;
    expect(more()?.textContent).toContain("1 more proposal waiting");
    const go = vi.spyOn(store, "open").mockImplementation(() => undefined);
    await act(async () => { more()!.click(); });
    expect(go).toHaveBeenCalledWith({ kind: "goals", id: PROPOSALS_VIEW });
    // deciding the other one (elsewhere) then this one from the chat card: the line goes when none wait
    await m.decideGoalProposal(open[1].id, { action: "cut", note: "" });
    const accept = () => [...document.querySelectorAll("button")].find((b) => b.textContent === "Accept") as HTMLButtonElement | undefined;
    for (let i = 0; i < 20 && !accept(); i++) await flush(); // the card's buttons can land a tick late under CI load
    await act(async () => { accept()!.click(); });
    await flush(); await flush();
    expect(more()).toBeUndefined();
    expect(document.body.textContent).toContain("Goal proposal · ");
  });
});
