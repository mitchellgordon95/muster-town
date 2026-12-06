/**
 * The research page's replay model (grant gr_oi1nj61b6t step 2, design dc_yh5nowmqhp decision 3). Pure: events and
 * transcript lines in, the timeline out; no DOM, no clock. The sheet (ResearchSheet.tsx) feeds rrweb's Replayer the
 * events and asks this file which map snapshot, transcript line and marker belong to a moment.
 *
 * One time base: `t`, ms from the recording's server `startedAt`. The server stamps `t` on every recorded event (core
 * research-recordings.ts `placeEvents`); a transcript line sits at `at − startedAt` (core `offsetOf`, mirrored here as
 * `lineOffset` because the web client does not load core). The Replayer counts from its first event, so a replayer
 * offset is `t − t0`.
 */

/** A recorded event as GET /api/research/:id/events returns it: rrweb's `{type, timestamp, data}` plus `t`. */
export interface RecEvent { type: number; timestamp: number; t: number; data?: unknown }

/** rrweb EventType.Custom: our map snapshots, action trail and start marker. */
const CUSTOM = 5;

interface MapFrame { t: number; w: number; h: number; box: { x: number; y: number; w: number; h: number }; webp: string }
interface Marker { t: number; kind: string; label: string }
interface Placed<L> { t: number; line: L }

interface Custom { tag?: string; payload?: Record<string, unknown> }
const custom = (e: RecEvent): Custom | null => e.type === CUSTOM && e.data && typeof e.data === "object" ? e.data as Custom : null;

/** The part of the stream the Replayer plays, sorted by time; map frames and the action trail taken out of it. */
export function splitRecording(events: readonly RecEvent[]): { dom: RecEvent[]; maps: MapFrame[]; markers: Marker[]; t0: number; end: number } {
  const sorted = [...events].sort((a, b) => a.t - b.t || a.timestamp - b.timestamp);
  const dom: RecEvent[] = [];
  const maps: MapFrame[] = [];
  const markers: Marker[] = [];
  for (const e of sorted) {
    const c = custom(e);
    const p = c?.payload;
    if (c?.tag === "map" && p && typeof p.webp === "string") {
      maps.push({ t: e.t, w: Number(p.w) || 0, h: Number(p.h) || 0, box: p.box as MapFrame["box"], webp: p.webp });
      continue;
    }
    if (c?.tag === "action" && p) markers.push({ t: e.t, kind: String(p.kind ?? ""), label: actionLabel(p) });
    dom.push(e);
  }
  const t0 = dom[0]?.t ?? 0;
  const end = Math.max(dom.at(-1)?.t ?? 0, maps.at(-1)?.t ?? 0, markers.at(-1)?.t ?? 0);
  return { dom, maps, markers, t0, end };
}

/** A marker's words: where the friend went or what they pressed. */
function actionLabel(p: Record<string, unknown>): string {
  switch (p.kind) {
    case "route": return `Opened ${String(p.hash || "#/").replace(/^#\/?/, "") || "the map"}`;
    case "press": return `Pressed ${String(p.label || "a button")}`;
    case "map": return "Clicked the map";
    case "send": return "Sent a message";
    default: return String(p.kind ?? "Action");
  }
}

/** The last item at or before `t` in a list sorted by `t` (binary search), or -1. */
export function indexAt(items: readonly { t: number }[], t: number): number {
  let lo = 0, hi = items.length - 1, found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (items[mid]!.t <= t) { found = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return found;
}

/** The map snapshot showing at `t`: the newest one taken at or before it. */
export const mapAt = (maps: readonly MapFrame[], t: number): MapFrame | null => maps[indexAt(maps, t)] ?? null;

/** Where a server-stamped line sits: ms from `startedAt`, never negative (core research-recordings.ts `offsetOf`). */
const lineOffset = (at: string, startedAt: string): number => Math.max(0, Date.parse(at) - Date.parse(startedAt));

/** Transcript lines on the replay's time base, in time order (equal times keep their order). */
export function placeLines<L extends { at: string }>(lines: readonly L[], startedAt: string): Placed<L>[] {
  return lines.map((line, i) => ({ t: lineOffset(line.at, startedAt), line, i }))
    .sort((a, b) => a.t - b.t || a.i - b.i).map(({ t, line }) => ({ t, line }));
}

/** A replayer offset for a moment on the time base, kept inside the recording. */
export const seekOffset = (t: number, t0: number, end: number): number => Math.max(0, Math.min(t, end) - t0);

/** m:ss (h:mm:ss past an hour) from the start. */
export function clock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}` : `${m}:${String(r).padStart(2, "0")}`;
}

/** A size for the list: "4.0 MB", "820 KB". */
export const megabytes = (bytes: number): string => bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;

/** How the replay fits its box: the recorded viewport scaled down (never up) to fit, centred. */
export function fitScale(view: { w: number; h: number }, box: { w: number; h: number }): number {
  if (!view.w || !view.h || !box.w || !box.h) return 1;
  return Math.min(1, box.w / view.w, box.h / view.h);
}
