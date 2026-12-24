/**
 * One grant or proposal (`gr_…`), reached from any link to its id (in-tray rows, reports, meeting notes, chat; the
 * shareable `/#/grant/<id>`). The same row as the decision queue, with its decision controls when a human has to
 * decide, plus what the row leaves out: the approach, the findings it draws on and the negotiation history.
 * It opens on a summary (gr_zak30564zh, kr_obykl8yydh): the row's status, spent / granted and one line per key result;
 * the plan, the sessions and the history are each one folded line, one click away.
 */
import { grantName, historyActor, historyNote, type GrantView, commas } from "@muster-town/schema";
import { api, type GrantSessions, type Managing } from "../api";
import { store, useTown } from "../state";
import { DocText } from "./Markdown";
import { pictureSrc } from "./NoticesPanel";
import { EstimateLine, GrantRow } from "./Places";
import { StepStrip } from "./StepStrip";
import { Glyph, PanelShell } from "./PanelShell";
import { ADJ, ADJ_HINT, Empty, ErrorLine, Loading, clock, dayClock, fmtTokens, nameOf, timeAgo, useLoad } from "./ui";

export function GrantPanel({ id }: { id: string }) {
  const rev = useTown((s) => s.rev);
  const r = useLoad(() => api().grant(id), [id, rev]);
  const g = r.data;
  const building = useTown((s) => s.buildings.find((b) => b.id === g?.buildingId));
  const hall = useTown((s) => s.buildings.find((b) => b.kind === "town-hall"));
  // the short name heads the page; the objective, the record's full sentence, sits beneath it
  const title = g ? grantName(g) : "Grant";
  const subtitle = g ? <>{building ? <button className="link" onClick={() => store.open({ kind: "building", id: building.id })}>{building.name}</button> : g.buildingId} · {g.status === "proposed" || g.status === "countered" ? "proposal" : "grant"} · {id}</> : id;
  return (
    <PanelShell icon={<Glyph kind="intray" />} title={title} subtitle={subtitle}>
      <div className="grant-panel">
        <ErrorLine error={r.error} />
        {r.loading && !g ? <Loading /> : !g ? (r.error ? null : <Empty>No grant with id {id}.</Empty>) : (
          <>
            <p className="grant-objective">{g.objective}</p>
            <Shipped grant={g} />
            <GrantRow grant={g} onPage onDecided={r.reload} onOpenDoc={(docId) => store.open({ kind: "library", docId })} />
            <Plan grant={g} managing={g.managing} />
            <Sessions grant={g} />
            <History grant={g} />
            {/* the building is the header link; its board is one click inside it */}
            <div className="actions">
              {hall ? <button className="btn" onClick={() => store.open({ kind: "queue" })}>Decision queue</button> : null}
            </div>
          </>
        )}
      </div>
    </PanelShell>
  );
}

/**
 * What a closed grant shipped (gr_hwxc1lwi2e, kr_nidvt8pxfr): one item per `shipped` notice its manager filed at the
 * close, its title, where to look and its picture, above the key results. A closed grant with none says so in one muted
 * line pointing at its close report (kr_7149nmpdfj). Nothing on a grant that is not closed, or from an older server.
 */
export function Shipped({ grant: g }: { grant: Pick<GrantView, "status" | "shipped" | "checkpointDocId"> }) {
  if (g.status !== "closed" || !g.shipped) return null;
  const report = g.checkpointDocId;
  const openReport = report ? () => store.open({ kind: "library", docId: report }) : null;
  if (!g.shipped.length) {
    return (
      <p className="grant-shipped-none muted">
        No shipped notes were filed when it closed.{" "}
        {openReport ? <>Its <button className="link" onClick={openReport}>close report</button> says what it did.</> : "Its steps' reports, under Sessions, say what it did."}
      </p>
    );
  }
  return (
    <section className="grant-shipped" aria-label="What it shipped">
      <h3 className="grant-shipped-head">What it shipped</h3>
      <ul>
        {g.shipped.map((it, i) => {
          const src = pictureSrc(it.picture);
          return (
            <li key={i}>
              <div className="grant-shipped-title">{it.title}</div>
              {it.body ? <div className="grant-shipped-body"><DocText text={it.body} /></div> : null}
              {src ? <a href={src} target="_blank" rel="noreferrer"><img className="grant-shipped-picture" src={src} alt={it.title} loading="lazy" /></a> : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/**
 * "Managing it: N tokens over M decisions" (gr_064fmkq31s, kr_rh6jwxae9r): the manager wakes' share on this grant's job,
 * one muted line under its spend. It is its own number: never added to the spend against the ceiling or to the gate's
 * figures (the manager's own sessions are not paid from the grant). Null at 0 or from an older server.
 */
export function managingLine(m: Managing | undefined): string | null {
  if (!m || m.tokens <= 0) return null;
  const d = m.decisions || m.wakes;
  return `Managing it: ${fmtTokens(m.tokens)} ${ADJ} over ${d} decision${d === 1 ? "" : "s"}`;
}
export function ManagingLine({ m }: { m: Managing | undefined }) {
  const text = managingLine(m);
  if (!text) return null;
  return <div className="muted grant-managing" title={`The manager's reviews, decisions and thread entries on this grant, ${m!.wakes} wake${m!.wakes === 1 ? "" : "s"}. Not paid from the grant: not part of its spend against the ceiling.`}>{text}</div>;
}

/** A findings doc by title once the store has it, else by id; opens it in the library. */
function FindingLink({ id }: { id: string }) {
  const title = useTown((s) => s.docs[id]?.title);
  return <button className="link" onClick={() => store.open({ kind: "library", docId: id })}>{title ?? id}</button>;
}

/**
 * The approach, stop condition, findings and (old grants) testing plan, folded to one line. Since gr_3puhm1vleo step 2
 * (kr_5xm2s5yz94) it also holds the money detail the page's first screen leaves to its one spend line: the ask, the
 * estimate, the steps' sizes with the projection, and what managing it cost.
 */
function Plan({ grant: g, managing }: { grant: GrantView; managing?: Managing }) {
  const parts = ["money", g.approach ? "approach" : null, "stop condition", g.findingsDocIds.length ? `${g.findingsDocIds.length} finding${g.findingsDocIds.length === 1 ? "" : "s"}` : null, g.testingPlan.length ? "testing plan" : null].filter(Boolean);
  return (
    <details className="grant-fold grant-plan-fold">
      <summary><b>Plan</b>{parts.join(", ")}</summary>
      <div className="grant-plan-money muted">
        <div title={ADJ_HINT}>asks {fmtTokens(g.askTokens)} {ADJ}{g.grantTokens != null && g.grantTokens !== g.askTokens ? ` · granted ${fmtTokens(g.grantTokens)}` : ""} <EstimateLine g={g} /></div>
        <ManagingLine m={managing} />
        <StepStrip grant={g} />
      </div>
      {g.approach ? <div className="asg-desc"><DocText text={g.approach} /></div> : null}
      <div className="intray-proposal">Stop when: {g.stopCondition}</div>
      {g.findingsDocIds.length ? <><div className="muted">Findings it draws on:</div><ul className="kr-list">{g.findingsDocIds.map((d) => <li key={d}><FindingLink id={d} /></li>)}</ul></> : null}
      {g.testingPlan.length ? <><div className="muted">Testing plan (from before key results moved onto grants):</div><ul className="kr-list">{g.testingPlan.map((t, i) => <li key={i}>{t.text}<div className="muted kr-check">How to check: {t.howToCheck}</div></li>)}</ul></> : null}
    </details>
  );
}

/** One propose / counter / fund / checkpoint decision / close, as the grant records it, with its note whole. */
function HistoryEntry({ h }: { h: GrantView["history"][number] }) {
  // the town's own edit at funding (due dates moved by the days the proposal waited): its note is the line
  if (h.byId === "system" && h.action === "edit") return (
    <li>
      <time title={h.at}>{clock(h.at)}</time>
      <span><b>The town</b> <DocText text={h.note} /> <span className="muted">· {timeAgo(h.at)}</span></span>
    </li>
  );
  return (
    <li>
      <time title={h.at}>{clock(h.at)}</time>
      <span>
        <b>{historyActor(h, nameOf)}</b> {h.action === "close" && h.tokens != null ? `closed, returned ${fmtTokens(h.tokens)} ${ADJ} unspent to the Bank` : `${h.action === "withdraw" ? "withdrew the proposal" : h.action}${h.tokens != null ? ` ${fmtTokens(h.tokens)} ${ADJ}` : ""}`} <span className="muted">· {timeAgo(h.at)}</span>
        {historyNote(h) ? <div className="muted"><DocText text={historyNote(h)} /></div> : null}
      </span>
    </li>
  );
}

/** Folded to one line (how many entries, the latest one's actor, action and age); open: every entry, oldest first, each note whole. */
function History({ grant: g }: { grant: GrantView }) {
  if (!g.history.length) return null;
  const latest = g.history[g.history.length - 1]!;
  const verb = latest.action === "close" ? "closed" : latest.action === "withdraw" ? "withdrew" : latest.action;
  return (
    <details className="grant-fold grant-history-fold">
      <summary><b>History</b>{g.history.length} entr{g.history.length === 1 ? "y" : "ies"} · latest: {historyActor(latest, nameOf)} {verb} · {timeAgo(latest.at)}</summary>
      <ul className="grant-history">{g.history.map((h, i) => <HistoryEntry key={i} h={h} />)}</ul>
    </details>
  );
}


/** The sessions the grant paid for (GET /api/sessions?grantId=, gr_4tf9hd64d5); loads once the grant has spent anything. */
function Sessions({ grant: g }: { grant: GrantView }) {
  const rev = useTown((s) => s.rev);
  const r = useLoad(() => (g.spentTokens > 0 || g.status === "funded" ? api().grantSessions(g.id) : Promise.resolve(null)), [g.id, g.spentTokens, rev]);
  if (!r.data && !r.error) return null;
  return <><ErrorLine error={r.error} />{r.data ? <GrantSessionList data={r.data} spentTokens={g.spentTokens} /> : null}</>;
}

/**
 * Folded to its footer line (count, sum, = spent ✓, ≈ $); open: one row per session, newest first: when, who, which assignment, the model, its adj. tokens and ≈ $ at list price, and
 * the report it filed (or "error, no report" / "running"); a row opens the session panel. The footer sums the rows and
 * says whether they equal the grant's spentTokens (a visible ✗ with both numbers when they don't).
 */
export function GrantSessionList({ data, spentTokens }: { data: GrantSessions; spentTokens: number }) {
  if (!data.sessions.length) return <Empty>No sessions yet.</Empty>;
  const total = data.sessions.reduce((t, s) => t + s.adjustedOutputTokens, 0);
  const usd = data.sessions.reduce((t, s) => t + s.usd, 0);
  return (
    <details className="grant-fold grant-sessions-fold">
      <summary className={`grant-sessions-total${total === spentTokens ? "" : " bad"}`}>
        <b>Sessions</b>{data.sessions.length} session{data.sessions.length === 1 ? "" : "s"} · {commas(total)} {ADJ} {total === spentTokens ? "= spent ✓" : `✗ ≠ spent ${commas(spentTokens)}`} · ≈ ${usd.toFixed(2)} at API list price
      </summary>
      <ul className="grant-sessions">
        {data.sessions.map((s) => (
          <li key={s.id}>
            <time title={s.startedAt}>{dayClock(s.startedAt)}</time>
            <span>
              <button className="link" onClick={() => store.open({ kind: "session", id: s.id })} title={`Open session ${s.id}`}>{s.agentName}{s.assignmentTitle ? `: ${s.assignmentTitle}` : ""}</button>
              <div className="muted">
                {s.model} · {commas(s.adjustedOutputTokens)} {ADJ} · ≈ ${s.usd.toFixed(2)} · {s.reportId
                  ? <button className="link" onClick={() => store.open({ kind: "library", docId: s.reportId! })}>report</button>
                  : s.status === "running" ? "running" : s.error || s.status === "error" ? "error, no report" : "no report"}
              </div>
            </span>
          </li>
        ))}
      </ul>
    </details>
  );
}
