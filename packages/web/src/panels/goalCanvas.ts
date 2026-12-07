/**
 * The goal tree canvas's geometry (1:1 mt_cyd2t5ioob decision 4): a textbook tree, root box at the top centre, each
 * goal's children in a row beneath it joined by elbow lines. A simple recursive width-sum layout: a leaf is one box
 * wide, a parent is as wide as its children's row, centred over it, so no two subtrees overlap. Pure, so it is tested
 * without a DOM; GoalCanvas.tsx draws it and pans and zooms it.
 */
import { isJudgedKr } from "@muster-town/schema";
import type { GoalTreeNode } from "@muster-town/schema";

/** One box's size and the gaps between boxes, in canvas pixels (before zoom). */
export const BOX = { w: 210, h: 98, gapX: 26, gapY: 60, row: 21 };

/**
 * A box's height: three lines of words and one row of tags, a second tag row when it has more than three tags (desks,
 * captain, key results, due), and a row for each attached building (each shows its own desks).
 */
function boxHeight(n: Pick<GoalTreeNode, "buildings" | "ownerId" | "keyResults">): number {
  const open = n.keyResults.filter((k) => !k.archivedAt && !isJudgedKr(k.status));
  const tags = 1 + (n.ownerId ? 1 : 0) + (open.length ? 1 : 0) + (open.some((k) => k.due) ? 1 : 0);
  return BOX.h + BOX.row * ((tags > 3 ? 1 : 0) + n.buildings.length);
}

export type Placed = {
  node: GoalTreeNode;
  /** top-left corner on the canvas */
  x: number; y: number; h: number; depth: number;
  parentId: string | null;
  /** goals hidden below it while it is collapsed (0 when open) */
  hidden: number;
  /** it has goals below it that the current retired toggle shows */
  kids: boolean;
};
type TreeLayout = { boxes: Placed[]; edges: { from: string; to: string; d: string }[]; width: number; height: number };

const shown = (n: GoalTreeNode, retired: boolean) => retired || n.status !== "retired";
const count = (n: GoalTreeNode, retired: boolean): number => n.children.filter((c) => shown(c, retired)).reduce((s, c) => s + 1 + count(c, retired), 0);

/** Lays the tree out top-down; collapsed goals keep their box and hide what is below it. */
export function layoutTree(root: GoalTreeNode, retired: boolean, collapsed: ReadonlySet<string>): TreeLayout {
  const kidsOf = (n: GoalTreeNode) => collapsed.has(n.id) ? [] : n.children.filter((c) => shown(c, retired));
  const widths = new Map<string, number>();
  const measure = (n: GoalTreeNode): number => {
    const kids = kidsOf(n);
    const row = kids.reduce((s, c) => s + measure(c), 0) + Math.max(0, kids.length - 1) * BOX.gapX;
    const w = Math.max(BOX.w, row);
    widths.set(n.id, w);
    return w;
  };
  // every row is as tall as its tallest box, so a row of boxes lines up
  const rowH: number[] = [];
  const rows = (n: GoalTreeNode, d: number) => { rowH[d] = Math.max(rowH[d] ?? 0, boxHeight(n)); for (const c of kidsOf(n)) rows(c, d + 1); };
  const rowY = (d: number) => rowH.slice(0, d).reduce((s, h) => s + h + BOX.gapY, 0);
  const boxes: Placed[] = [], edges: TreeLayout["edges"] = [];
  const place = (n: GoalTreeNode, left: number, depth: number, parentId: string | null): Placed => {
    const kids = kidsOf(n), w = widths.get(n.id)!;
    const row = kids.reduce((s, c) => s + widths.get(c.id)!, 0) + Math.max(0, kids.length - 1) * BOX.gapX;
    let at = left + (w - row) / 2;
    const y = rowY(depth), h = boxHeight(n);
    const me: Placed = { node: n, x: left + (w - BOX.w) / 2, y, h, depth, parentId, hidden: collapsed.has(n.id) ? count(n, retired) : 0, kids: n.children.some((c) => shown(c, retired)) };
    boxes.push(me);
    for (const c of kids) {
      const child = place(c, at, depth + 1, n.id);
      at += widths.get(c.id)! + BOX.gapX;
      const px = me.x + BOX.w / 2, cx = child.x + BOX.w / 2, mid = child.y - BOX.gapY / 2;
      edges.push({ from: n.id, to: c.id, d: `M${px} ${y + h}V${mid}H${cx}V${child.y}` });
    }
    return me;
  };
  if (!shown(root, retired)) return { boxes: [], edges: [], width: 0, height: 0 };
  const width = measure(root);
  rows(root, 0);
  place(root, 0, 0, null);
  return { boxes, edges, width, height: rowY(rowH.length) - BOX.gapY };
}

/**
 * Arrow keys on the canvas: up goes to the parent, down to the first child shown, left and right to the next box in
 * the same row (its sibling, or a cousin at a subtree's edge). Stays put at an edge.
 */
export function stepTree(layout: TreeLayout, id: string, key: "ArrowUp" | "ArrowDown" | "ArrowLeft" | "ArrowRight"): string {
  const me = layout.boxes.find((b) => b.node.id === id);
  if (!me) return layout.boxes[0]?.node.id ?? id;
  if (key === "ArrowUp") return me.parentId ?? id;
  if (key === "ArrowDown") return layout.boxes.find((b) => b.parentId === id)?.node.id ?? id;
  const row = layout.boxes.filter((b) => b.depth === me.depth).sort((a, b) => a.x - b.x);
  const i = row.indexOf(me) + (key === "ArrowLeft" ? -1 : 1);
  return row[i]?.node.id ?? id;
}

/**
 * The goals folded when the tree opens (grant gr_nhayb7s9bd): every goal below the root that has goals under it, so
 * the canvas opens on the root and its children only, each with a +N chip that unfolds one level in place. `open` (a
 * deep link, the viewer's captained goal) stays unfolded, with every goal above it.
 */
export function defaultFolds(root: GoalTreeNode, retired: boolean, open?: string | null): Set<string> {
  const keep = new Set<string>(), out = new Set<string>();
  const path = (n: GoalTreeNode, trail: string[]): boolean => {
    if (n.id === open) { for (const id of [...trail, n.id]) keep.add(id); return true; }
    return n.children.some((c) => path(c, [...trail, n.id]));
  };
  if (open) path(root, []);
  const walk = (n: GoalTreeNode) => {
    const kids = n.children.filter((c) => shown(c, retired));
    if (n.id !== root.id && kids.length && !keep.has(n.id)) out.add(n.id);
    kids.forEach(walk);
  };
  walk(root);
  return out;
}

export type View = { x: number; y: number; k: number };
const ZOOM = { min: 0.25, max: 2 };

/** The view that frames the whole tree in a viewport (never zoomed past 1:1), with a margin. Fit is not floored by
 * the minimum zoom: a wide tree in a narrow pane gets whatever scale shows every box. */
export function fitView(layout: Pick<TreeLayout, "width" | "height">, vw: number, vh: number, pad = 28): View {
  if (!layout.width || vw <= 0 || vh <= 0) return { x: pad, y: pad, k: 1 };
  const m = Math.min(pad, vw / 8, vh / 8);
  const k = Math.min(1, (vw - 2 * m) / layout.width, (vh - 2 * m) / layout.height);
  return { x: (vw - layout.width * k) / 2, y: Math.max(m, (vh - layout.height * k) / 2), k };
}

/** The lowest zoom the canvas opens at: a box's 15 px title (styles.css .gc-text, --fs-lg) shows at 11 px or more
 * (kr_iuq0p3xsmm). At 1280×800 the root's four children (a 918 px row) fit the canvas pane at about 0.75. */
export const READABLE = 0.74;

/** The view the canvas opens on: Fit when it frames the whole tree at a readable zoom; else the readable zoom with the
 * root box centred at the top (its children's row is centred under it). */
export function openView(layout: Pick<TreeLayout, "width" | "height" | "boxes">, vw: number, vh: number, pad = 28): View {
  const f = fitView(layout, vw, vh, pad), root = layout.boxes[0];
  if (f.k >= READABLE || !root) return f;
  return { k: READABLE, x: vw / 2 - (root.x + BOX.w / 2) * READABLE, y: Math.min(pad, vw / 8, vh / 8) };
}

/** Zooms by `factor` keeping the canvas point under (px, py) in the viewport where it is. Below the minimum zoom
 * (only Fit gets there) zooming out stays put rather than jumping back up to the minimum. */
export function zoomAt(v: View, factor: number, px: number, py: number): View {
  const k = Math.min(ZOOM.max, Math.max(Math.min(ZOOM.min, v.k), v.k * factor));
  const f = k / v.k;
  return { k, x: px - (px - v.x) * f, y: py - (py - v.y) * f };
}

/** The view that centres a box (keeping the zoom); null when it is already wholly in view. */
export function revealBox(v: View, b: Pick<Placed, "x" | "y" | "h">, vw: number, vh: number, force = false): View | null {
  const left = v.x + b.x * v.k, top = v.y + b.y * v.k, right = left + BOX.w * v.k, bottom = top + b.h * v.k;
  if (!force && left >= 0 && top >= 0 && right <= vw && bottom <= vh) return null;
  return { k: v.k, x: vw / 2 - (b.x + BOX.w / 2) * v.k, y: vh / 2 - (b.y + b.h / 2) * v.k };
}

/**
 * After a goal unfolds (Mitchell, 1:1 mt_8vinx8akae): the view that shows the unfolded box and its children's row, or
 * null when they are already wholly in view. The box stays where it was on screen when it can: the view zooms out
 * (never in, not below the minimum zoom unless already there) about the box's centre until the family fits with a
 * margin, then pans only as far as it must. A row still too wide at that zoom is centred under the box; one too tall
 * keeps the box at the top.
 */
export function revealFamily(v: View, p: Pick<Placed, "x" | "y" | "h">, kids: Pick<Placed, "x" | "y" | "h">[], vw: number, vh: number, pad = 28): View | null {
  if (!kids.length || vw <= 0 || vh <= 0) return null;
  const all = [p, ...kids];
  const x0 = Math.min(...all.map((b) => b.x)), x1 = Math.max(...all.map((b) => b.x + BOX.w));
  const y0 = Math.min(...all.map((b) => b.y)), y1 = Math.max(...all.map((b) => b.y + b.h));
  if (v.x + x0 * v.k >= 0 && v.y + y0 * v.k >= 0 && v.x + x1 * v.k <= vw && v.y + y1 * v.k <= vh) return null;
  const m = Math.min(pad, vw / 8, vh / 8);
  const k = Math.max(Math.min(ZOOM.min, v.k), Math.min(v.k, (vw - 2 * m) / (x1 - x0), (vh - 2 * m) / (y1 - y0)));
  const cx = p.x + BOX.w / 2, cy = p.y + p.h / 2;
  // zoom about the box's centre, then the smallest pan that brings the family inside the margins
  const fit = (at: number, lo: number, hi: number, size: number, centre: number) => {
    const a = at + lo * k, b = at + hi * k;
    if (b - a > size - 2 * m) return centre;
    return a < m ? at + m - a : b > size - m ? at - (b - (size - m)) : at;
  };
  const x = fit(v.x + cx * v.k - cx * k, x0, x1, vw, vw / 2 - cx * k);
  const y = fit(v.y + cy * v.k - cy * k, y0, y1, vh, m - p.y * k);
  return { k, x, y };
}

/** A subtree's desks with headcounts changed in place on the canvas (`over`: building id → headcount) applied. */
export function deskTotal(node: Pick<GoalTreeNode, "buildings" | "children">, over: ReadonlyMap<string, number>): number {
  return node.buildings.reduce((n, b) => n + (over.get(b.id) ?? b.headcount), 0) + node.children.reduce((n, c) => n + deskTotal(c, over), 0);
}
