/**
 * The Bank's tab bodies (BankSheet.tsx is the sheet over the map that shows them; the HUD's "$", `#/bank`, the old `#/finance`): the town's tokens (1:1 mt_ew2d0mm7h9),
 * public, in tabs, each a thing in the Bank's room (BANK_FIXTURES: walk up or tap it to open its tab). Donate (the chest; the
 * tab the sheet opens on): the Donate form, then what funds the town now. Balance (the vault): the balance with one "Free for
 * exploration" line (its sum in the sidebar; per-goal free tokens are in the goal editor), Next 30 days, top contributors.
 * Inputs (ledger desk): Tokens, Bank inputs, Plans paid for (BankFees.tsx), Streams, Sources. Spending (spending board): a drill-down, buildings → grants →
 * assignments, the clicked row's detail (a building's own funding among it) in the sidebar with drift, out-of-tokens deaths and the
 * cap (BankSpending.tsx); Spend by goal (1:1 mt_n25udpflus decision 5) behind its "By goal" toggle. Hosting (server rack): the public Uptime block (Uptime.tsx), then Fly.io in dollars. The funding sections are BankFunding's, the finance ones
 * BankFinance's, each over its own endpoint.
 */
import { useState, type ReactNode } from "react";
import { api, type Bank } from "../api";
import { useTown } from "../state";
import { BankContributors, BankInputs, BankInputsAbout, BankStreamsSection, Donate, DonateAbout, FundingNow } from "./BankFunding";
import { FinanceFooter, FinanceIntro, GlanceRow, InputCredits, FinanceTerms, LedgerCutoffNote, FlyAbout, FlyView, LedgerLinks, ProjectionAbout, ProjectionView, SourcesAbout, SourcesView, SpendingAbout, TokensAbout, TokensView, type FinanceData } from "./BankFinance";
import { DailyAbout, DailyChart } from "./BankDaily";
import { FreeTokensSum } from "./FreeTokens";
import { SpokenForSection } from "./SpokenFor";
import { UptimeBlock } from "./Uptime";
import { PlansPaidFor } from "./BankFees";
import { BankSpendingTab, SPEND_PICK, SpendSelected, SpendingHealth } from "./BankSpending";
import { ADJ, Act, Loading, NumberInput, Section, breakdownTitle, fmtTokens } from "./ui";
import { claimedTokens } from "../format";

type ViewProps = { tab: string; bank: Bank | null; fin: FinanceData | null; rev: number; onChange: () => void; onReload: () => void };
/** The row picked in the centre (a Bank input's id on Inputs), shown in the sidebar's "Selected row"; null = none. */
type PickProps = { picked: string | null; onPick: (id: string | null) => void };

/**
 * One tab of the Bank sheet given its data: `bank` from GET /api/bank (null until loaded), `fin` the finance endpoints (null
 * until loaded). The centre column (`.sheet-main`) holds the tab's tables only; every explanation sits in the sidebar
 * (`.sheet-side.bank-about`): "About this tab" (`BankAbout`, the tab's prose), the Terms and where the numbers come from, then the
 * selected row: a row picked in the centre (on Inputs a Bank input: its dated credits, InputCredits; gr_567tikzitl step 3), or
 * `selected` when the caller gives one. `picked` is the row picked at first (tests). `divider` (the sheet's drag handle)
 * goes between the two columns.
 */
export function BankView(props: ViewProps & { head?: ReactNode; divider?: ReactNode; selected?: ReactNode; picked?: string | null }) {
  const { divider, head, picked: first, ...view } = props;
  const [picked, onPick] = useState<string | null>(first ?? null);
  const spendPicked = picked?.startsWith(SPEND_PICK) ? picked : null;
  const selected = props.selected
    ?? (picked && !spendPicked && view.tab === "Inputs" ? <InputCredits id={picked} sources={view.fin?.sources ?? null} bank={view.bank} /> : null)
    ?? (spendPicked && view.tab === "Spending" && view.fin?.spend ? <SpendSelected sp={view.fin.spend} picked={spendPicked} bank={view.bank} rev={view.rev} /> : null);
  return (
    <>
      <div className="sheet-main" aria-label="The tab's tables">{head}<BankTab {...view} picked={picked} onPick={onPick} /></div>
      {divider}
      <aside className="sheet-side bank-about" aria-label="About this tab">
        {selected ? <section className="bank-selected"><h4>Selected row</h4>{selected}</section> : null}
        {view.tab === "Donate" ? <><h4>About this tab</h4><BankAbout {...view} /></> : (
          <details className="bank-about-fold">
            <summary><h4>About this tab</h4><span className="muted bank-about-lead">{aboutLead(view.tab)}</span></summary>
            <BankAbout {...view} />
          </details>
        )}
        {view.tab === "Spending" ? <SpendingHealth bank={view.bank} wakes={view.fin?.spend?.managerWakes} /> : null}
        <FinanceTerms />
        {props.fin ? <FinanceFooter {...props.fin} /> : null}
      </aside>
    </>
  );
}

/**
 * The one line left showing when "About this tab" is closed (as_mqk9n79me0): the unit the tab's amounts are in. The rest of the
 * prose opens on click, so the Balance tab reads at a glance (under 605 words, findings dc_6lo0jqtkze). Donate keeps its prose open.
 */
const aboutLead = (tab: string) => tab === "Hosting"
  ? "Amounts here are in US dollars."
  : "Amounts are in adj. tokens; ≈ $ is at API list price.";

/** The tab's prose (the sidebar's "About this tab"), in the order its sections sit in the centre. */
function BankAbout({ tab, bank, fin }: ViewProps) {
  if (tab === "Donate") return <DonateAbout />;
  if (tab === "Inputs") return <>{bank || fin?.sources ? <InputsAbout /> : null}{fin ? <TokensAbout f={fin.f} /> : null}{bank ? <BankInputsAbout /> : null}{fin?.sources ? <SourcesAbout /> : null}</>;
  if (tab === "Spending") return (
    <>
      {fin?.spend ? <SpendingAbout sp={fin.spend} /> : null}
      <p className="muted">Each building&apos;s own funding (donations straight to it) shows here when you click the building.</p>
      {bank?.drift && bank.drift.models.length ? <p className="muted">Drift (under Health): adjusted output tokens × output list price vs what the SDK says the sessions cost. Target 0.90–1.10.</p> : null}
    </>
  );
  if (tab === "Hosting") return fin?.fly ? <FlyAbout fly={fin.fly} /> : <p className="muted">No hosting figures yet.</p>;
  return <><FinanceIntro hosting={!!fin?.fly} />{fin?.f.daily ? <DailyAbout f={fin.f} /> : null}{bank?.free ? <FreeTokensSum free={bank.free} /> : null}{fin ? <ProjectionAbout f={fin.f} /> : null}{fin ? <LedgerCutoffNote c={fin.f.cutoff} /> : null}</>;
}

/** How to read the Inputs tab's lists (gr_567tikzitl step 3, kr_y7derda40x). */
const InputsAbout = () => <p className="muted">Each list shows the active inputs only; &ldquo;Show N cancelled&rdquo; beside its title brings back the cancelled ones (and on Sources, &ldquo;Show N retired&rdquo; the retired donations). The totals count them all. Click an input for its dated credits here. &ldquo;Plans paid for&rdquo; is what the town pays in cash for its subscription plans ($ per month, from, to), as an admin recorded it; the token figures elsewhere are at API list price.</p>;

function BankTab({ tab, bank, fin, rev, onChange, onReload, picked, onPick }: ViewProps & PickProps) {
  if (tab === "Donate") return (
    <>
      <Donate onChange={onChange} />
      <FundingNow bank={bank} rev={rev} />
    </>
  );
  if (tab === "Inputs") return (
    <>
      {fin ? <TokensView f={fin.f} /> : null}
      {bank ? <BankInputs bank={bank} onChange={onReload} selected={picked} onSelect={onPick} /> : null}
      <PlansPaidFor />
      {bank ? <BankStreamsSection rev={bank.inputs.length} /> : null}
      {fin?.sources ? <SourcesView s={fin.sources} selected={picked} onSelect={onPick} /> : null}
    </>
  );
  if (tab === "Spending") return <BankSpendingTab sp={fin?.spend ?? null} picked={picked} onPick={onPick} />;
  if (tab === "Hosting") return <><Section title="Uptime"><UptimeBlock /></Section>{fin?.fly ? <FlyView fly={fin.fly} /> : null}</>;
  return (
    <>
      {fin ? <GlanceRow f={fin.f} /> : null}
      {fin?.f.daily ? <Section title="Day by day"><DailyChart f={fin.f} /></Section> : null}
      <Section title="Balance">
        {!bank ? <Loading /> : (
          <table className="table" title={breakdownTitle(bank.creditedCounts)}>
            <thead><tr><th /><th>{ADJ}</th></tr></thead>
            <tbody>
              <tr><td>Town total (Bank + held by buildings)</td><td><b>{bank.townTokens.toLocaleString("en-US")}</b></td></tr>
              <tr><td>In the Bank (one balance every building draws on)</td><td>{bank.balanceTokens.toLocaleString("en-US")}</td></tr>
              <tr title="Open reservations + open proposals' asks + funded grants' remaining + retainers: each claim is listed under Spoken for"><td>Claimed</td><td>{bank.free ? claimedTokens(bank.free).toLocaleString("en-US") : "…"}</td></tr>
              {bank.reserveTokens !== undefined ? <OperatingReserveRow bank={bank} onChange={onReload} /> : null}
              <tr title="What exploration (work no grant covers and no human asked for) or a new grant may still claim; the sum is in the sidebar"><td>Free for exploration</td><td><b>{bank.free ? bank.free.freeTokens.toLocaleString("en-US") : "…"}</b></td></tr>
              {bank.free?.overdraftTokens ? <tr title="Approved claims the usable balance doesn't cover; the sidebar lists them"><td style={{ color: "#c0392b" }}>Overdraft: claimed, not backed by anything usable</td><td style={{ color: "#c0392b" }}>{bank.free.overdraftTokens.toLocaleString("en-US")}</td></tr> : null}
              <tr><td>Expected inflow per day</td><td>{fmtTokens(bank.dailyInflowTokens)}</td></tr>
              <tr className="sub-row" title={breakdownTitle(bank.creditedCounts)}><td>Credited so far: input · output · cache read · cache write 5m · 1h (raw)</td><td>{[bank.creditedCounts.input, bank.creditedCounts.output, bank.creditedCounts.cacheRead, bank.creditedCounts.cacheWrite5m, bank.creditedCounts.cacheWrite1h].map(fmtTokens).join(" · ")}</td></tr>
            </tbody>
          </table>
        )}
        <SpokenForSection rev={rev} />
        {fin?.f.ledgerCheck ? <LedgerLinks l={fin.f.ledgerCheck} /> : null}
      </Section>
      {fin ? <ProjectionView f={fin.f} /> : null}
      {bank ? <BankContributors bank={bank} /> : null}
    </>
  );
}

/**
 * "Operating reserve: 500,000 (left above it: N)" (1:1 mt_lb7tm75jgb): the part of the balance exploration and grant
 * funding can't claim and work sessions of every lane wait at, so manager sessions (deciding reports, 1:1s, meetings) keep running (2026-11-02). An admin edits it here (PUT /api/town/operating-reserve).
 */
function OperatingReserveRow({ bank, onChange }: { bank: Bank; onChange: () => void }) {
  const admin = useTown((s) => !!s.me?.isAdmin);
  const reserve = bank.reserveTokens ?? 0;
  const [editing, setEditing] = useState<number | null>(null);
  const above = bank.balanceTokens - reserve;
  return (
    <tr title="Kept for manager sessions (deciding reports, 1:1s, meetings), which run on it down to 0; work sessions of every lane wait while the balance is within it, and exploration and grant funding can't claim it">
      <td>Operating reserve (kept for manager sessions: deciding reports, 1:1s, meetings)</td>
      <td>
        {editing === null ? <>
          <b>{reserve.toLocaleString("en-US")}</b> <span className="muted">(left above it: {above.toLocaleString("en-US")})</span>
          {admin ? <> <button type="button" className="btn sm" onClick={() => setEditing(reserve)}>Edit</button></> : null}
        </> : <>
          <NumberInput aria-label="Operating reserve in tokens" min={0} step={50_000} value={editing} onChange={setEditing} style={{ width: 120 }} />
          {" "}<Act small tone="primary" run={async () => { await api().setOperatingReserve(editing); setEditing(null); onChange(); }}>Save</Act>
          {" "}<button type="button" className="btn sm" onClick={() => setEditing(null)}>Cancel</button>
        </>}
      </td>
    </tr>
  );
}
