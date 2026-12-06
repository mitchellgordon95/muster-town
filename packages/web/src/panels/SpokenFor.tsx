/**
 * "Spoken for" on the Balance tab (gr_m0gfmbtvte step 2, kr_ns4m8j87co): what the town has promised and to whom. One
 * folded line (the total and the count of each kind) that opens to one row per claim from GET /api/finance/claims: a
 * funded grant (its name links to the grant, its building, a spend bar of spent against its ceiling, left, days in
 * flight, a marker when it is held at its checkpoint or past its ceiling), then the retainers, reservations and open
 * asks. The server's claimsCheck folds into one ✓ line. The total equals the Balance table's "Claimed" row.
 */
import { api, type ClaimRow, type FinanceClaims } from "../api";
import { ADJ, CheckFold, useLoad } from "./ui";

const n = (x: number) => Math.round(x).toLocaleString("en-US");
const plural = (k: number, one: string, many = `${one}s`) => `${k} ${k === 1 ? one : many}`;
const KIND_WORDS: Record<ClaimRow["kind"], [string, string]> = {
  funded: ["funded grant", "funded grants"], retainer: ["retainer", "retainers"], reserved: ["reservation", "reservations"], ask: ["open ask", "open asks"],
};
const ORDER: ClaimRow["kind"][] = ["funded", "retainer", "reserved", "ask"];
/** the folded line's short words (it is read on the Balance tab, kept to a few words: dc_6lo0jqtkze) */
const SHORT: Record<ClaimRow["kind"], [string, string]> = { funded: ["grant", "grants"], retainer: ["retainer", "retainers"], reserved: ["reservation", "reservations"], ask: ["ask", "asks"] };

/** "Spoken for: 2,787,811 · 12 grants · 2 retainers · 3 asks" (kinds with no row left out; the unit is the table's). */
export function spokenForLine(c: Pick<FinanceClaims, "totals">): string {
  const kinds = ORDER.filter((k) => c.totals[k].count > 0).map((k) => plural(c.totals[k].count, ...SHORT[k]));
  return [`Spoken for: ${n(c.totals.all.tokens)}`, ...kinds].join(" · ");
}

/** The marker beside a grant held at its checkpoint or spent past its ceiling. */
function marker(r: ClaimRow): string | null {
  if (r.pastCeiling && r.ceiling != null && r.spent != null) return `past ceiling by ${n(r.spent - r.ceiling)}`;
  if (r.status === "checkpoint") return "at its checkpoint";
  return null;
}

/** spent against its ceiling as a bar, with the two numbers; a row with no spent (an ask, a retainer) shows its ceiling only. */
function SpendBar({ r }: { r: ClaimRow }) {
  if (r.spent == null || !r.ceiling) return <span className="muted">{r.ceiling != null ? `of ${n(r.ceiling)}` : ""}</span>;
  const pct = Math.min(100, (r.spent / r.ceiling) * 100);
  return (
    <span className="spoken-spend" title={`${n(r.spent)} spent of ${n(r.ceiling)} (${Math.round((r.spent / r.ceiling) * 100)}%)`}>
      <span className={r.pastCeiling ? "spoken-bar over" : "spoken-bar"} aria-hidden="true"><span style={{ width: `${pct}%` }} /></span>
      <small>{n(r.spent)} of {n(r.ceiling)}</small>
    </span>
  );
}

const linked = (r: ClaimRow) => r.kind === "funded" || r.kind === "ask";

export function SpokenFor({ c, initialOpen = false }: { c: FinanceClaims; initialOpen?: boolean }) {
  const k = c.claimsCheck;
  return (
    <details className="spoken-for" id="bank-spoken-for" open={initialOpen}>
      <summary title={`Every claim behind the Claimed row, in ${ADJ}: funded grants' remaining, retainers, reservations and open proposals' asks. Open it for one row per claim.`}>{spokenForLine(c)}</summary>
      <table className="table spend-table spoken-table">
        <thead><tr><th>Claim</th><th>Spent of ceiling</th><th>Left</th><th>Days</th></tr></thead>
        <tbody>
          {c.rows.map((r) => {
            const m = marker(r);
            const steps = !r.stepsPlanned ? null : r.kind === "ask" ? plural(r.stepsPlanned, "step") : `step ${Math.min(r.stepsPlanned, (r.stepsDone ?? 0) + 1)} of ${r.stepsPlanned}`;
            return (
              <tr key={`${r.kind}:${r.id}`} className={`spoken-row spoken-${r.kind}`}>
                <td className="spend-name">
                  {linked(r) ? <a href={`#/grant/${r.id}`}>{r.title}</a> : r.title}
                  <span className="spend-grant-line muted">{[KIND_WORDS[r.kind][0], r.building, steps].filter(Boolean).join(" · ")}{m ? <> · <span className="spend-over spoken-marker">{m}</span></> : null}</span>
                </td>
                <td><SpendBar r={r} /></td>
                <td className="spend-tokens">{n(r.left)}</td>
                <td className="spend-tokens" title={`since ${r.at.slice(0, 10)}`}>{r.ageDays}</td>
              </tr>
            );
          })}
        </tbody>
        <tfoot><tr><td>Total, {plural(c.totals.all.count, "claim")}</td><td /><td className="spend-tokens"><b>{n(c.totals.all.tokens)}</b></td><td /></tr></tfoot>
      </table>
      <CheckFold checks={[k]}>
        <div className={k.ok ? "finance-check ok" : "error-line"} role="status">
          {ORDER.map((kind) => `${k.ok || !k.kinds[kind].diff ? "✓" : "✗"} ${KIND_WORDS[kind][1]} ${n(k.kinds[kind].rowsSum)} = free-tokens term ${n(k.kinds[kind].free)}`).join("; ")} ({k.identity})
        </div>
      </CheckFold>
    </details>
  );
}

/** Loads GET /api/finance/claims for the Balance tab; nothing shows until it answers (or if it fails). */
export function SpokenForSection({ rev }: { rev: number }) {
  const c = useLoad(() => api().financeClaims(), [rev]);
  return c.data ? <SpokenFor c={c.data} /> : null;
}
