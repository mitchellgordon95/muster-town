import type { DB } from "./db.ts";

/**
 * The Bank's finance reads, cached (gr_e5131n0dob step 1). GET /api/finance, /api/finance/spend (both windows and the
 * building drill-down), /sources, /fly, /bought and /api/finance cash each rebuilt everything from full-table reads on
 * every call: 0.4-1.3 s of synchronous work on the one event loop at the live size (4,804 sessions, 2026-12-03), so one
 * Bank page open held every other request for about 3 s (findings dc_qdwomqvh1n).
 *
 * An entry is reused while all three hold:
 * - the ledger stamp is unchanged: one cheap query over the rows the figures add up (a session started or ended, a
 *   Bank credit added, split or cut short, a Bank input added, credited or cancelled, a plan fee recorded or ended);
 * - the `now` it is asked for is within FINANCE_CACHE_TTL_MS of the one it was computed for, and on the same UTC day;
 * - the key is the same (the read and its arguments).
 * A running session's bookings (a debit and a usage row every 60 s per session, runtime USAGE_BOOK_MS) are not in the
 * stamp on purpose: with several sessions running they land every few seconds, so keying on them would recompute on
 * nearly every load. They show within the TTL instead, the way they already show within a minute of being used.
 *
 * Single flight: the computations are synchronous on the one event loop, so two loads that arrive together run one
 * after the other and the second reads what the first stored. The stamp read is about 1 ms at the live size.
 *
 * A cached value is shared by every caller: callers copy before they change anything (the routes spread or map it).
 */
export const FINANCE_CACHE_TTL_MS = 30_000;
/** at most this many keys (fly ?days= and bought ?days= take any number); the oldest goes first */
const MAX_ENTRIES = 32;

const STAMP_SQL = `SELECT
  (SELECT COUNT(*) || ':' || COUNT(endedAt) || ':' || IFNULL(MAX(endedAt), '') FROM sessions) AS sessions,
  (SELECT COUNT(*) || ':' || IFNULL(MAX(rowid), 0) || ':' || TOTAL(tokens) || ':' || TOTAL(julianday(expiresAt)) FROM bank_credits) AS credits,
  (SELECT COUNT(*) || ':' || TOTAL(creditedTokens) || ':' || COUNT(cancelledAt) FROM bank_inputs) AS inputs,
  (SELECT COUNT(*) || ':' || COUNT(toDate) || ':' || IFNULL(MAX(toDate), '') FROM bank_fees) AS fees`;

interface Entry { stamp: string; at: number; day: number; v: unknown }

export class FinanceCache {
  private entries = new Map<string, Entry>();
  /** computations run (misses), for tests and the bench */
  computed = 0;
  private stmt: { get(): unknown } | null = null;

  /** `scope` wraps every computation (FinanceReads passes LedgerRows.scope: the tables' rows from its row caches) */
  constructor(private readonly db: DB, private readonly ttlMs = FINANCE_CACHE_TTL_MS, private readonly scope: <T>(f: () => T) => T = (f) => f()) {}

  /** The ledger stamp: changes when a session starts or ends, or a Bank credit, input or plan fee changes. */
  stamp(): string {
    this.stmt ??= this.db.prepare(STAMP_SQL);
    const r = this.stmt.get() as Record<string, string>;
    return `${r.sessions}|${r.credits}|${r.inputs}|${r.fees}`;
  }

  /** `compute()`'s value for `key` at `now`, from the cache while the stamp holds and `now` is within the TTL. */
  get<T>(key: string, now: Date, compute: () => T): T {
    const stamp = this.stamp(), t = now.getTime(), day = Math.floor(t / 86_400_000);
    const hit = this.entries.get(key);
    if (hit && hit.stamp === stamp && hit.day === day && Math.abs(t - hit.at) < this.ttlMs) return hit.v as T;
    const v = this.scope(compute);
    this.computed++;
    this.entries.delete(key);
    // the stamp read before computing: a compute that wrote (none should) is recomputed next time
    this.entries.set(key, { stamp, at: t, day, v });
    if (this.entries.size > MAX_ENTRIES) this.entries.delete(this.entries.keys().next().value!);
    return v;
  }

  clear(): void { this.entries.clear(); }
}
