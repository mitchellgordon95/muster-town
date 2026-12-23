import type { Event, Grant, GrantStep, StepSizeTable } from "@muster-town/schema";
import { grantPricingOf } from "@muster-town/schema";
import type { World } from "./world.ts";

/**
 * Each plan step's funded price (grant gr_ftuhi8k21i step 1): the size's table value when the grant was funded. The
 * Planner's calibration divides a step's spend by it, never by today's table, so a table change cannot reverse the next
 * week's ratio (the 2026-11-30 S raise 50,000 → 90,000 read the same steps at 0.67× a week later and proposed 60,000).
 * Pure core: `tableAt`, `stepPrice`, `priceSteps`; the shell reads the pricing-change events and writes the grants.
 */

/** One change to the step-size table, as a "Grant pricing saved" event recorded it: when, the table after and before. */
export interface TableChange { at: string; to: StepSizeTable; from: StepSizeTable }

/**
 * The table in force at `at`: the latest change at or before it; before the first change, the table that change
 * replaced; with no change on record, `today`.
 */
export function tableAt(changes: readonly TableChange[], at: string, today: StepSizeTable): StepSizeTable {
  const sorted = [...changes].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  let table: StepSizeTable | null = null;
  for (const c of sorted) {
    if (c.at > at) break;
    table = c.to;
  }
  return table ?? sorted[0]?.from ?? today;
}

/** What a step is priced at: its funded price, else (a step funded before prices were stored, or a proposal) the table's value for its size; null with no size. */
export function stepPrice(step: Pick<GrantStep, "size" | "price">, table: StepSizeTable): number | null {
  return step.size ? step.price ?? table[step.size] : null;
}

/** The steps with every sized step's price set from `table` where it has none (a price already stored stays). */
export function priceSteps(steps: readonly GrantStep[], table: StepSizeTable): GrantStep[] {
  return steps.map((s) => (s.size && s.price === undefined ? { ...s, price: table[s.size] } : s));
}

/** The table changes on record: every "Grant pricing saved" event (World.setGrantPricing) that carries both tables. */
export function tableChanges(world: Pick<World, "events">): TableChange[] {
  const out: TableChange[] = [];
  for (const e of world.events.list({ types: ["system"], textLike: "Grant pricing saved%", payloadKey: "stepSizes", limit: 5000 }) as Event[]) {
    const p = e.payload as { stepSizes?: StepSizeTable; from?: { stepSizes?: StepSizeTable } };
    if (p.stepSizes && p.from?.stepSizes) out.push({ at: e.ts, to: p.stepSizes, from: p.from.stepSizes });
  }
  return out;
}

const sameTable = (a: StepSizeTable, b: StepSizeTable) => a.S === b.S && a.M === b.M && a.L === b.L;

/** The latest change that moved a step size (a save that changed only oversell or exploration is not one); null with none on record. */
export function lastTableChange(changes: readonly TableChange[]): TableChange | null {
  return changes.filter((c) => !sameTable(c.to, c.from)).reduce<TableChange | null>((last, c) => (!last || c.at > last.at ? c : last), null);
}

/** When a grant was funded: `fundedAt`, else its first fund in the history; null when it never was. */
export function fundTime(g: Grant): string | null {
  return g.fundedAt ?? g.history.find((h) => h.action === "fund")?.at ?? null;
}

/**
 * Boot backfill, idempotent: every grant that was funded and has a sized step with no price gets the table in force at
 * its fund time (`tableAt` over the pricing-change events; no event = today's table). Proposals keep no price: theirs is
 * stamped when they are funded. Returns how many grants it priced.
 */
export function backfillStepPrices(world: World): number {
  const grants = world.grants.where("status NOT IN ('draft', 'proposed', 'countered', 'rejected') AND json_array_length(steps) > 0");
  const todo = grants.filter((g) => fundTime(g) && g.steps.some((s) => s.size && s.price === undefined));
  if (!todo.length) return 0;
  const changes = tableChanges(world);
  const today = grantPricingOf(world.town.get()).stepSizes;
  for (const g of todo) world.grants.patch(g.id, { steps: priceSteps(g.steps, tableAt(changes, fundTime(g)!, today)) });
  return todo.length;
}
