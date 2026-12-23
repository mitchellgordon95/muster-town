/**
 * The Bank's finance reads, cached (gr_e5131n0dob step 1). GET /api/finance, /api/finance/spend (both windows and the
 * building drill-down), /sources, /fly, /bought and /api/finance cash each rebuilt everything from full-table reads on
 * every call: 0.4-1.3 s of synchronous work on the one event loop at the live size (4,804 sessions, 2026-12-03), so one
 * Bank page open held every other request for about 3 s (findings dc_qdwomqvh1n).
 *
 * Keyed on time alone (as_riocm43841): an entry is reused while the `now` it is asked for is within
 * FINANCE_CACHE_TTL_MS of the one it was computed for, on the same UTC day, for the same key (the read and its
 * arguments). Step 1 also keyed it on a ledger stamp (sessions started or ended, credits, inputs, fees), but with 13
 * sessions running live that stamp moved every few seconds and about 1 load in 3 recomputed (dc_f0y2ijmd25). Now no
 * ledger change recomputes inside the window: every figure in one answer comes from one computation, so ledgerCheck,
 * sumCheck and the spend check stay exact; the figures lag the ledger by at most the TTL, never differ from it.
 *
 * Stale while revalidate: once an entry is older than half the TTL, a read still gets it at once and one recompute is
 * scheduled after the answer goes out (setImmediate). Single flight: one pending recompute per key, and it is dropped
 * when a fresher entry landed first. Under steady traffic no load computes on the request path; only a read after a
 * quiet window (entry missing, past the TTL or from yesterday) computes, synchronously, as before.
 *
 * A cached value is shared by every caller: callers copy before they change anything (the routes spread or map it).
 */
export const FINANCE_CACHE_TTL_MS = 30_000;
/** at most this many keys (fly ?days= and bought ?days= take any number); the oldest goes first */
const MAX_ENTRIES = 32;

interface Entry { at: number; day: number; v: unknown }
const dayOf = (t: number) => Math.floor(t / 86_400_000);

export class FinanceCache {
  private entries = new Map<string, Entry>();
  private pending = new Set<string>();
  /** computations run (sync misses and background refreshes), for tests and the bench */
  computed = 0;
  /** background refreshes run (a subset of `computed`) */
  refreshed = 0;

  /**
   * `scope` wraps every computation (FinanceReads passes LedgerRows.scope: the tables' rows from its row caches);
   * `defer` runs a background refresh after the current answer (default setImmediate; tests pass their own).
   */
  constructor(
    private readonly ttlMs = FINANCE_CACHE_TTL_MS,
    private readonly scope: <T>(f: () => T) => T = (f) => f(),
    public defer: (f: () => void) => void = (f) => { setImmediate(f).unref?.(); },
  ) {}

  /** `compute()`'s value for `key` at `now`: cached for the TTL on the same UTC day, refreshed in the background after half of it. */
  get<T>(key: string, now: Date, compute: () => T): T {
    const t = now.getTime(), day = dayOf(t);
    const hit = this.entries.get(key);
    if (hit && hit.day === day && Math.abs(t - hit.at) < this.ttlMs) {
      if (t - hit.at >= this.ttlMs / 2) this.revalidate(key, hit, t, compute);
      return hit.v as T;
    }
    return this.store(key, t, this.run(compute));
  }

  private run<T>(compute: () => T): T {
    const v = this.scope(compute);
    this.computed++;
    return v;
  }

  private store<T>(key: string, t: number, v: T): T {
    this.entries.delete(key);
    this.entries.set(key, { at: t, day: dayOf(t), v });
    if (this.entries.size > MAX_ENTRIES) this.entries.delete(this.entries.keys().next().value!);
    return v;
  }

  /** one background recompute per key; dropped when a fresher entry landed meanwhile, or on an error (the old entry stands) */
  private revalidate(key: string, stale: Entry, t: number, compute: () => unknown): void {
    if (this.pending.has(key)) return;
    this.pending.add(key);
    this.defer(() => {
      try {
        const cur = this.entries.get(key);
        if (cur && cur !== stale && cur.at >= t) return;
        const v = this.run(compute);
        this.refreshed++;
        this.store(key, t, v);
      } catch (e) {
        console.error(`finance cache: background refresh of ${key} failed:`, e);
      } finally {
        this.pending.delete(key);
      }
    });
  }

  clear(): void { this.entries.clear(); }
}
