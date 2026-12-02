// gr_igal9x7xnx step 2 (kr_wf0r2zllnm): the Balance tab's two ledger CSV links, each naming its rows and its sum, and their folded checks
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { Finance, FinanceLedgerCheck } from "../src/api";
import { LedgerLinks, ledgerLines } from "../src/panels/BankFinance";
import { BankView } from "../src/panels/BankPanel";

const EXACT = "2026-10-31T00:36:54.000Z";
const lc = (over: Partial<FinanceLedgerCheck> = {}, sessionsDiff = 0, explained: Partial<FinanceLedgerCheck["explained"]> = {}): FinanceLedgerCheck => ({
  ok: true, identity: "x",
  sessions: { rows: 12_345, sum: 194_728_119 - sessionsDiff, used: 194_728_119, diff: sessionsDiff, running: 1 },
  credits: { rows: 301, sum: 726_833_333, credited: 726_833_333, diff: 0 },
  explained: { ok: true, identity: "y", byAgent: [], otherAgents: { agents: 0, diff: 0 }, donations: 0, beforeExact: 0, exactFrom: EXACT, ...explained },
  paths: { sessions: "/api/finance/ledger/sessions.csv", credits: "/api/finance/ledger/credits.csv" },
  ...over,
});
const agent = (name: string, diff: number, lastAt: string) => ({ agentId: `ag_${name}`, name, debits: 100 + diff, sessions: 100, diff, firstAt: lastAt, lastAt });

describe("ledger links", () => {
  it("names each file's rows and sum", () => {
    const x = ledgerLines(lc());
    expect(x.sessions).toEqual({ href: "/api/finance/ledger/sessions.csv", text: "Every session, 12,345 rows, 194,728,119 adj. tokens (CSV)" });
    expect(x.credits).toEqual({ href: "/api/finance/ledger/credits.csv", text: "Every credit, 301 rows, 726,833,333 adj. tokens (CSV)" });
    expect(x.checks.map((c) => c.ok)).toEqual([true, true]);
    expect(x.checks[0]!.text).toBe("The server checked that the 12,345 session rows add up to used (194,728,119).");
    expect(x.checks[1]!.text).toBe("The server checked that the 301 credit rows add up to credited (726,833,333).");
  });
  it("states a traced sessions diff with its cause", () => {
    const x = ledgerLines(lc({}, 3_849, { byAgent: [agent("Early", 3_000, "2026-10-30T00:00:00.000Z"), agent("Late", 900, "2026-11-20T00:00:00.000Z")], beforeExact: 3_000, donations: -51 }));
    expect(x.sessions.text).toBe("Every session, 12,345 rows, 194,724,270 adj. tokens (CSV)");
    expect(x.checks[0]).toEqual({ ok: true, text: "The session rows add up to 194,724,270; used is 194,728,119, 3,849 more. The server traced all of it: +3,000 on agents whose sessions all ran before 31 Oct 2026, when a session's count was not yet its Bank debit; +900 on other agents' debits that no session row matches (most: Late, +900); −51 spent from donations to buildings, which the Bank books outside its debits." });
  });
  it("fails a diff the server could not trace, and a credits mismatch", () => {
    const x = ledgerLines(lc({ credits: { rows: 3, sum: 90, credited: 100, diff: 10 } }, 5, { ok: false }));
    expect(x.checks.map((c) => c.ok)).toEqual([false, false]);
    expect(x.checks[0]!.text).toContain("could not trace");
    expect(x.checks[1]!.text).toBe("The credit rows add up to 90, but credited is 100 (off by 10).");
    const html = renderToStaticMarkup(<LedgerLinks l={lc({ credits: { rows: 3, sum: 90, credited: 100, diff: 10 } })} />);
    expect(html).toContain("✗ 1 of 2 checks fails</summary>");
  });
  it("sits in the Balance section as two download links with one folded ✓ line", () => {
    const f = {
      left: 1, used: 194_728_119, total: 2, projection: { days: 30, trailingDailyBurn: 0, burnDays: 7, projectedUse30d: 0, dailyInflow: 0, netDailyBurn: 0, projectedInflow30d: 0, runwayDays: null, runway: "no-usage" },
      sumCheck: { ok: true, diff: 0, identity: "" }, ledgerCheck: lc(), at: "2026-12-02T21:00:00.000Z",
    } as unknown as Finance;
    const html = renderToStaticMarkup(<BankView tab="Balance" bank={null} fin={{ f, spend: null, sources: null, fly: null }} rev={0} onChange={() => undefined} onReload={() => undefined} />);
    expect(html.match(/<a href="\/api\/finance\/ledger\/(sessions|credits)\.csv" download="">/g)).toHaveLength(2);
    expect(html).toContain("✓ 2 checks pass</summary>");
    expect(html.indexOf("ledger-links")).toBeLessThan(html.indexOf("Next 30 days"));
    // an older server sends no ledgerCheck: no links
    const old = renderToStaticMarkup(<BankView tab="Balance" bank={null} fin={{ f: { ...f, ledgerCheck: undefined }, spend: null, sources: null, fly: null }} rev={0} onChange={() => undefined} onReload={() => undefined} />);
    expect(old).not.toContain("ledger-links");
  });
});
