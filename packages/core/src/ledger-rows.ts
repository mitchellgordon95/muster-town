import type { DB } from "./db.ts";
import { Table } from "./table.ts";

type AnyTable = Table<object, object>;

/**
 * One table's rows, parsed once and kept in step (gr_e5131n0dob step 2). Reading and parsing every session, debit and
 * usage row was 85% of a cold finance read (bench, 5,000 sessions: 1,010 of 1,158 ms). The cache reads only what
 * changed since it last looked:
 * - rows added since (rowid above the highest it holds), in rowid order;
 * - rows the table wrote or deleted through `Table.upsert`/`patch`/`delete` (`Table.onWrite` tells it their keys);
 * - then a guard, COUNT(*) and MAX(rowid): when they disagree with what it holds (a raw SQL insert or delete), it reads
 *   the whole table again.
 * A raw SQL UPDATE is not seen; nothing in the server writes these tables that way (only migrations, before boot, and tests).
 * Rows keep the table's rowid order, the order `Table.all()` returns.
 */
class RowCache {
  private byRowid = new Map<number, object>();
  private rowidOf = new Map<string, number>();
  private arr: readonly object[] | null = null;
  private maxRowid = 0;
  private dirty = new Set<string>();
  private loaded = false;
  /** full reads and incremental refreshes, for tests and the bench */
  reloads = 0;
  refreshes = 0;

  constructor(private readonly db: DB, readonly table: AnyTable) {
    table.onWrite((key) => { if (this.loaded) this.dirty.add(key); });
  }

  private sel(where: string): string { return `SELECT rowid AS "__rowid", * FROM "${this.table.name}" WHERE ${where}`; }

  private put(r: Record<string, unknown>): void {
    const rowid = r.__rowid as number;
    const v = this.table.fromRow(r);
    if (process.env.VITEST) deepFreeze(v); // a finance computation must never change a shared row: tests prove it
    this.byRowid.set(rowid, v);
    this.rowidOf.set(String((v as Record<string, unknown>)[this.table.keyColumn]), rowid);
    if (rowid > this.maxRowid) this.maxRowid = rowid;
  }

  private reload(): readonly object[] {
    this.byRowid.clear(); this.rowidOf.clear(); this.dirty.clear(); this.maxRowid = 0;
    for (const r of this.db.prepare(this.sel("1=1 ORDER BY rowid")).all() as Record<string, unknown>[]) this.put(r);
    this.loaded = true; this.reloads++;
    return (this.arr = [...this.byRowid.values()]);
  }

  /** Every row, in rowid order, up to date. Shared: never change one. */
  rows(): readonly object[] {
    if (!this.loaded) return this.reload();
    const g = this.db.prepare(`SELECT COUNT(*) AS n, IFNULL(MAX(rowid), 0) AS m FROM "${this.table.name}"`).get() as { n: number; m: number };
    if (g.m === this.maxRowid && !this.dirty.size && g.n === this.byRowid.size && this.arr) return this.arr;
    this.refreshes++;
    let rebuild = false, deleted = false;
    if (g.m > this.maxRowid) {
      for (const r of this.db.prepare(this.sel("rowid > ? ORDER BY rowid")).all(this.maxRowid) as Record<string, unknown>[]) this.put(r);
      rebuild = true;
    }
    if (this.dirty.size) {
      const keys = [...this.dirty];
      this.dirty.clear();
      for (let i = 0; i < keys.length; i += 500) {
        const chunk = keys.slice(i, i + 500);
        const seen = new Set<string>();
        for (const r of this.db.prepare(this.sel(`"${this.table.keyColumn}" IN (${chunk.map(() => "?").join(", ")})`)).all(...chunk) as Record<string, unknown>[]) {
          const known = this.rowidOf.get(String(r[this.table.keyColumn]));
          if (known !== undefined && known !== r.__rowid) return this.reload(); // its rowid moved: start again
          if (known === undefined && (r.__rowid as number) <= this.maxRowid && !this.byRowid.has(r.__rowid as number)) return this.reload();
          this.put(r);
          seen.add(String(r[this.table.keyColumn]));
        }
        for (const k of chunk) {
          if (seen.has(k)) continue;
          const rowid = this.rowidOf.get(k);
          if (rowid !== undefined) { this.byRowid.delete(rowid); this.rowidOf.delete(k); deleted = true; }
        }
      }
      rebuild = true;
    }
    if (deleted) { this.maxRowid = 0; for (const id of this.byRowid.keys()) if (id > this.maxRowid) this.maxRowid = id; }
    if (this.byRowid.size !== g.n || this.maxRowid !== g.m) return this.reload();
    if (rebuild || !this.arr) this.arr = [...this.byRowid.values()];
    return this.arr;
  }
}

function deepFreeze(o: unknown): void {
  if (!o || typeof o !== "object" || Object.isFrozen(o)) return;
  Object.freeze(o);
  for (const v of Object.values(o)) deepFreeze(v);
}

/**
 * The finance reads' row caches (FinanceReads, bank.ts): sessions, Bank debits and credits, usage and assignments.
 * `scope(f)` runs one finance computation with `Table.all()` on those tables served from the caches, so a cache miss
 * of /api/finance re-reads only the rows that changed instead of every row of five tables.
 */
export class LedgerRows {
  readonly caches: Map<AnyTable, RowCache>;
  constructor(db: DB, tables: AnyTable[]) {
    this.caches = new Map(tables.map((t) => [t, new RowCache(db, t)]));
  }
  scope<T>(f: () => T): T {
    const prev = Table.readThrough;
    if (!prev) {
      // each table's rows are brought up to date once per scope, then reused by every read inside it
      const memo = new Map<AnyTable, readonly object[]>();
      Table.readThrough = new Map([...this.caches].map(([t, c]) => [t, () => {
        let r = memo.get(t);
        if (!r) { r = c.rows(); memo.set(t, r); }
        return r;
      }]));
    }
    try { return f(); } finally { Table.readThrough = prev; }
  }
}
