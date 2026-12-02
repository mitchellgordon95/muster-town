/**
 * The feed and closed loops (docs/legible-delegation.md §8, UI / UX D). The feed: every notice, newest first, filtered
 * by building, goal and kind, pictures inline; nothing to decide. Closed loops: the human's past decisions paying off,
 * shown beside the asks in the decision queue.
 */
import { useState } from "react";
import { NoticeKind, type FeedNotice, type NoticeItem as Item } from "@muster-town/schema";
import { api, API_BASE } from "../api";
import { useTown } from "../state";
import { linkTarget, Markdown, RefLink } from "./Markdown";
import { Empty, ErrorLine, Loading, Pill, timeAgo, useLoad } from "./ui";

const KIND_WORD: Record<NoticeKind, string> = { shipped: "shipped", "closed-loop": "closed loop", verified: "verified", slate: "slate", pattern: "pattern", gate: "on budget" };

/** A notice's picture as an img src: an mf_ media id is served at /api/media/<id>; anything else is a src already. */
export function pictureSrc(p: string | null): string | null {
  if (!p) return null;
  return /^mf_[a-z0-9]{10}$/.test(p) ? `${API_BASE}/api/media/${p}` : p;
}

/** How many of a notice's refs the link line names; the rest are counted (a pattern note cites thirty). */
const MAX_REFS = 4;
/** A request closed: the report's title is the notice's title, the task its body (core readableNotice). */
const TASK = /^Task: /;

/** The line under a notice that opens what it is about: each ref that opens something, by name, with what it is. */
function NoticeRefs({ refs }: { refs: string[] }) {
  const open = refs.filter((id) => linkTarget(id));
  if (!open.length) return null;
  const more = open.length - MAX_REFS;
  return (
    <div className="notice-refs">
      {open.slice(0, MAX_REFS).map((id) => <RefLink key={id} id={id} />)}
      {more > 0 ? <span className="muted">and {more} more</span> : null}
    </div>
  );
}

/** What a closed grant shipped, inside its closed-loop card (gr_p875127exg step 2): each item's title, what you'd see and its picture. */
function ShippedItems({ items }: { items: Item[] }) {
  return (
    <ul className="notice-items">
      {items.map((it) => {
        const src = pictureSrc(it.picture);
        return (
          <li key={it.id} className="notice-item">
            <div className="notice-item-title">{it.title}</div>
            {it.body ? <div className="notice-item-body muted">{it.body}</div> : null}
            {src ? <img className="notice-picture" src={src} alt={it.title} loading="lazy" /> : null}
          </li>
        );
      })}
    </ul>
  );
}

function NoticeItem({ n }: { n: FeedNotice }) {
  const building = useTown((s) => s.buildings.find((b) => b.id === n.buildingId)?.name ?? null);
  const items = n.items?.length ? n.items : null;
  // a closed loop with its items: the card's own text up to its list (the items draw the list, each with its picture)
  const body = items ? n.body.split("\n\n")[0]! : n.body;
  const src = items ? null : pictureSrc(n.picture);
  const task = n.kind === "shipped" && TASK.test(n.body);
  return (
    <article className={`notice notice-${n.kind}`}>
      <div className="notice-head"><Pill tone={n.kind === "closed-loop" || n.kind === "verified" ? "ok" : ""}>{KIND_WORD[n.kind]}</Pill>{building ? <span className="notice-building">{building}</span> : null}<span className="muted">{timeAgo(n.createdAt)}</span></div>
      <div className="notice-title">{n.title}</div>
      {task ? <div className="notice-task muted">{n.body}</div> : body ? <Markdown text={body} className="notice-body" /> : null}
      {src ? <img className="notice-picture" src={src} alt={n.title} loading="lazy" /> : null}
      {items ? <ShippedItems items={items} /> : null}
      <NoticeRefs refs={n.refs} />
    </article>
  );
}

/** The closed loops beside the asks: the newest few, or nothing. */
export function ClosedLoops({ notices, max = 3 }: { notices: FeedNotice[]; max?: number }) {
  const loops = notices.filter((n) => n.kind === "closed-loop").sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, max);
  if (!loops.length) return null;
  return (
    <section className="closed-loops" aria-label="Closed loops">
      <div className="closed-loops-head">Your decisions paying off</div>
      {loops.map((n) => <NoticeItem key={n.id} n={n} />)}
    </section>
  );
}

/** The feed with its filters; the server filters (GET /api/notices). `goal` opens it filtered to that goal's subtree (a goal's "See all"; `goalName` names it when the map has no plaza for it). */
export function NoticesFeed({ goal: startGoal = "", goalName }: { goal?: string; goalName?: string } = {}) {
  const buildings = useTown((s) => s.buildings);
  const places = useTown((s) => s.places);
  const [building, setBuilding] = useState("");
  const [goal, setGoal] = useState(startGoal);
  const [kind, setKind] = useState<NoticeKind | "">("");
  const feed = useLoad(() => api().notices({ building: building || undefined, goal: goal || undefined, kind: kind || undefined, limit: 100 }), [building, goal, kind]);
  // the goals the map draws (a plaza per goal) name the goal filter's options
  const plazas = places.filter((p) => p.id.startsWith("plaza:")).map((p) => ({ id: p.id.slice("plaza:".length), name: p.name }));
  const goals = startGoal && !plazas.some((g) => g.id === startGoal) ? [...plazas, { id: startGoal, name: goalName ?? startGoal }] : plazas;
  return (
    <div className="notices-feed">
      <div className="notices-filters actions">
        <select aria-label="Building" value={building} onChange={(e) => setBuilding(e.target.value)}>
          <option value="">Every building</option>
          {buildings.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
        </select>
        <select aria-label="Goal" value={goal} onChange={(e) => setGoal(e.target.value)}>
          <option value="">Every goal</option>
          {goals.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
        </select>
        <select aria-label="Kind" value={kind} onChange={(e) => setKind(e.target.value as NoticeKind | "")}>
          <option value="">Every kind</option>
          {NoticeKind.options.map((k) => <option key={k} value={k}>{KIND_WORD[k]}</option>)}
        </select>
      </div>
      <ErrorLine error={feed.error} />
      {feed.loading && !feed.data ? <Loading /> : !feed.data?.length ? <Empty>Nothing in the feed{building || goal || kind ? " for this filter" : " yet"}. What shipped, closed or was verified flows here.</Empty> : (
        <div className="notices-list">{feed.data.map((n) => <NoticeItem key={n.id} n={n} />)}</div>
      )}
    </div>
  );
}
