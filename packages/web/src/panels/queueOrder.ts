/**
 * The decision queue at the hydrant: its order is @muster-town/schema's (queue-order.ts), the one `muster-town queue`
 * prints too, so the town and the CLI show one queue (gr_3dikrfbrn7 step 2). This file keeps the hydrant's own steps
 * (the item on screen, J / K, the 1:1 focus). Hook-free so the tests call it.
 */
import type { MeetingFocusKind, QueueItem } from "@muster-town/schema";

export {
  askedIds, askRoute, buildingOf, cardsBeingWritten, hydrantQueue, kindWord, mineAsks, queueItems, waitingSince, type QueueItem,
} from "@muster-town/schema";

/**
 * The item on screen: the one the human picked (from the list, or J / K) while it is still waiting, else the front.
 * Null when the queue is empty.
 */
export function currentItem(items: QueueItem[], picked: string | null): QueueItem | null {
  return (picked ? items.find((x) => x.id === picked) : undefined) ?? items[0] ?? null;
}

/** The id one step from `id` (J: +1, K: -1), clamped to the queue; peeking only, never deciding. */
export function stepFrom(items: QueueItem[], id: string | null, by: 1 | -1): string | null {
  if (!items.length) return null;
  const i = Math.max(0, items.findIndex((x) => x.id === id));
  return items[Math.min(items.length - 1, Math.max(0, i + by))]!.id;
}

/** The item on screen as the Secretary's 1:1 hears it (PUT /api/meetings/:id/focus): the queue's kinds in the town's words. */
export function focusOf(x: QueueItem | null): { kind: MeetingFocusKind; id: string } | null {
  if (!x) return null;
  const kind: MeetingFocusKind = x.kind === "report" ? "doc" : x.kind;
  return { kind, id: x.id };
}
