/**
 * The building panel's Goals tab (gr_2ph41ceshe, in place of the old Goals and Grants pair): the building's plan, read
 * off its subtree of the one goal tree. Top: the goal's words (opening the goal tree) and one progress line. Then three
 * groups: Waits on you (open proposals and grants at their gate, one Decide button to the decision queue), Running now
 * (one row per funded grant: its name, a dot strip of its key results, the spend bar) and Done (closed grants folded to
 * a count). Each grant is one row whose fold holds its key results (Met / Missed for fund-right humans), the link to the
 * grant and the key-result editor. Goals under the building's goal repeat the shape, folded when there are two or more.
 */
import { useDraft } from "../draft";
import { clipText } from "./showMore";
import { useState, type ReactNode } from "react";
import { ROOT_GOAL_ID, grantName, type GoalTreeNode, type GrantView, type KeyResultStatus, type SnapshotBuilding } from "@muster-town/schema";
import { api, type GoalKeyResult } from "../api";
import { store, useTown } from "../state";
import { Act, Empty, ErrorLine, Loading, Pill, timeAgo, useLoad } from "./ui";
import { UNBLOCK_LINE, blockedLabel, grantKrLate, grantKrLine, grantNowLine, grantSpendLine, grantStatusLine, krAuthorLine, krStatusLabel, krTone, onTree, planGroups, planProgress, settableStatuses, spentShare, subtreeGoals } from "./keyResults";
import { openDocLink } from "./Markdown";
import { KrLines } from "./GoalTreePanel";
import { findGoal, isArchived } from "./goalTree";

/** The building's key results and grants, reloaded on every town change (the plan side bar reads them too). */
export function useGoalData(buildingId: string) {
  const rev = useTown((s) => s.rev);
  const tree = useLoad(() => api().keyResults(buildingId), [buildingId, rev]);
  const grants = useLoad(() => api().grants(buildingId), [buildingId, rev]);
  return { tree, grants };
}

/** The building's subtree of the one goal tree (its attachment and every goal under it) and every grant filed on it, any building's. */
function useSubtree(b: SnapshotBuilding) {
  const rev = useTown((s) => s.rev);
  const goals = useLoad(() => api().goalTree(), [rev]);
  const grants = useLoad(() => api().subtreeGrants(b.id), [b.id, rev]);
  const node = goals.data ? findGoal(goals.data, b.goalId ?? ROOT_GOAL_ID) : null;
  return { goals, grants, node };
}

/** The grants of a goal and every goal under it. */
const grantsUnder = (node: GoalTreeNode, grants: GrantView[]) => {
  const ids = new Set(subtreeGoals(node).map((n) => n.id));
  return grants.filter((g) => g.goalId && ids.has(g.goalId));
};

/** The Overview's one line, opening the Goals tab: the plan's progress line. */
export function GoalTabsSummary({ b }: { b: SnapshotBuilding }) {
  const sub = useSubtree(b);
  const line = sub.grants.data ? planProgress(sub.grants.data.filter(onTree)) : "…";
  return (
    <div className="goal-tabs-summary">
      <button className="link" onClick={() => store.open({ kind: "building", id: b.id, tab: "Goals" })}><b>Goals:</b> {line} →</button>
    </div>
  );
}

type KrActions = ((k: GoalKeyResult) => ReactNode) | undefined;
/** `lifted`: the building's own waiting and running grants anywhere in its subtree, shown at the top (so a sub-goal's fold never hides what runs or waits); a goal under it lists only the rest. */
interface PlanCtx { actions: KrActions; canManage: boolean; b: SnapshotBuilding; lifted?: Set<string> }

/** Goals tab: the building's plan, goal by goal. */
export function GoalsTab({ b }: { b: SnapshotBuilding }) {
  useTown((s) => s.me);
  const canManage = store.can("building.manage", b.id);
  const canFund = store.can("building.fund", b.id);
  const sub = useSubtree(b);
  const grants = (sub.grants.data ?? []).filter(onTree);
  const mark = (k: GoalKeyResult, status: KeyResultStatus) => async () => {
    // missed asks why: the line is filed as the human's note and queues one postmortem (docs/goals.md "Postmortems on missed KRs")
    const why = status === "missed" ? window.prompt(`Why was "${clipText(k.text, 60).head}" missed? One line: it queues a postmortem on the building.`)?.trim() : "";
    if (status === "missed" ? !why : !window.confirm(`Mark "${clipText(k.text, 60).head}" ${status}?`)) return;
    await api().updateKeyResult(k.id, { status, note: why ?? "" });
    store.toast(`Key result ${status}`, "ok");
    sub.grants.reload();
  };
  const actions: KrActions = canFund ? (k) => isArchived(k) ? null : (
    <span className="goal-kr-acts">
      <Act small tone="ok" run={mark(k, "met")} title="A human marks it met: it archives under its goal">Met</Act>
      <Act small tone="warn" run={mark(k, "missed")} title="A human marks it missed: it archives under its goal and a postmortem is queued">Missed</Act>
    </span>
  ) : undefined;
  const loading = (!sub.node && !sub.goals.error) || (!sub.grants.data && !sub.grants.error);
  return (
    <div className="plan">
      {blockedLabel(b) ? <div className="kr-blocked"><Pill tone="bad">{blockedLabel(b)}</Pill> {UNBLOCK_LINE}</div> : null}
      {loading ? <Loading /> : null}
      <ErrorLine error={sub.goals.error ?? sub.grants.error} />
      {!loading && sub.node ? <PlanGoal node={sub.node} grants={grants} ctx={{ actions, canManage, b }} top /> : null}
    </div>
  );
}

/** One goal's plan: its words, its progress line, its three groups, then the goals under it (folded when two or more). */
function PlanGoal({ node, grants, ctx, top }: { node: GoalTreeNode; grants: GrantView[]; ctx: PlanCtx; top?: boolean }) {
  const all = grantsUnder(node, grants);
  const here = grants.filter((g) => g.goalId === node.id);
  // the top lifts the building's own waiting and running grants from the whole subtree; the goals under it skip them
  const live = planGroups(top ? all.filter((g) => g.buildingId === ctx.b.id || g.goalId === node.id) : here.filter((g) => !ctx.lifted?.has(g.id)));
  const { waits, running } = live;
  const { done } = planGroups(here);
  if (top) ctx = { ...ctx, lifted: new Set([...waits, ...running].map((g) => g.id)) };
  const kids = node.children;
  return (
    <div className={`plan-goal ${top ? "top" : ""}`}>
      {top ? <>
        <button className="link plan-goal-text" title="Open it in the town goal tree" onClick={() => store.open({ kind: "goals", id: node.id })}>{node.text}</button>
        <div className="muted plan-progress">{planProgress(all)}</div>
      </> : null}
      {waits.length ? (
        <PlanGroup title="Waits on you" n={waits.length} right={<button className="link" onClick={() => store.open({ kind: "queue" })}>Decide →</button>}>
          {waits.map((g) => <WaitRow key={g.id} g={g} />)}
        </PlanGroup>
      ) : null}
      {running.length ? <PlanGroup title="Running now" n={running.length}>{running.map((g) => <PlanGrant key={g.id} g={g} ctx={ctx} />)}</PlanGroup> : null}
      {done.length ? (
        <details className="grant-fold plan-done"><summary><b>Done</b>{done.length} grant{done.length === 1 ? "" : "s"}</summary>
          {done.map((g) => <PlanGrant key={g.id} g={g} ctx={ctx} />)}
        </details>
      ) : null}
      {top && !here.length && !kids.length ? <div className="muted bt-none">No grant under it yet</div> : null}
      {kids.length === 1 ? <div className="plan-children"><SubGoal node={kids[0]!} grants={grants} ctx={ctx} /></div> : null}
      {kids.length > 1 ? (
        <details className="plan-subs"><summary><b>Goals under it</b>{kids.length} goals · {(() => { const under = kids.flatMap((c) => grantsUnder(c, grants)); return under.length ? planProgress(under) : "no grant under them yet"; })()}</summary>
          <div className="plan-children">{kids.map((c) => <SubGoal key={c.id} node={c} grants={grants} ctx={ctx} />)}</div>
        </details>
      ) : null}
    </div>
  );
}

/** A goal under the building's: its words (opening the goal tree there) and progress, then the same plan. */
function SubGoal({ node, grants, ctx }: { node: GoalTreeNode; grants: GrantView[]; ctx: PlanCtx }) {
  const all = grantsUnder(node, grants);
  return (
    <div className="plan-sub">
      <button className="link plan-sub-head" title="Open it in the town goal tree" onClick={() => store.open({ kind: "goals", id: node.id })}>{node.text}</button>
      <div className="muted plan-progress">{all.length ? planProgress(all) : "No grant under it yet"}</div>
      {all.length ? <PlanGoal node={node} grants={grants} ctx={ctx} /> : null}
    </div>
  );
}

function PlanGroup({ title, n, right, children }: { title: string; n: number; right?: ReactNode; children: ReactNode }) {
  return (
    <div className="plan-group">
      <div className="plan-group-head"><b>{title}</b><Pill>{n}</Pill>{right ? <span className="plan-group-right">{right}</span> : null}</div>
      {children}
    </div>
  );
}

/** A grant's row lines: what it is doing now and its key results (plain words); the exact status rides in the title and the fold. */
function RowLines({ g, bar }: { g: GrantView; bar?: boolean }) {
  const now = grantNowLine(g, timeAgo);
  const kr = grantKrLine(g);
  const live = bar && (g.status === "funded" || g.status === "checkpoint" || g.status === "stopping") && g.grantTokens;
  return <>
    <span className="plan-grant-line plan-grant-now" title={now}>{now}</span>
    {kr || live ? (
      <span className={`plan-grant-line muted ${grantKrLate(g) ? "late" : ""}`}>
        {live ? <span className={`kr-bar ${g.status === "checkpoint" ? "warn" : ""}`} title={grantSpendLine(g)}><i style={{ width: `${spentShare(g.spentTokens, g.grantTokens!) * 100}%` }} /></span> : null}
        {kr ? <span>{kr}</span> : null}
      </span>
    ) : null}
  </>;
}

/** The row's hover: the exact status, then the objective. */
const rowTitle = (g: GrantView) => `${grantStatusLine(g)}\n\n${g.objective}`;

/** Its key results as dots, one per key result, coloured by status (a hover names each). */
function KrDots({ g }: { g: GrantView }) {
  if (!g.keyResults.length) return null;
  const met = g.keyResults.filter((k) => k.status === "met" || k.status === "met-unverified").length;
  return (
    <span className="kr-dots" role="img" aria-label={`${met} of ${g.keyResults.length} key results met`}>
      {g.keyResults.map((k) => <i key={k.id} className={`kr-dot ${krTone(k.status)}`} title={`${krStatusLabel(k.status)}: ${k.text}`} />)}
    </span>
  );
}

/** A grant waiting on a human: its name, dots and state as plain words; the group's one Decide button opens the decision queue, whose card shows its key results whole. */
function WaitRow({ g }: { g: GrantView }) {
  return (
    <div className="plan-grant plain" title={rowTitle(g)}>
      <span className="plan-grant-head"><span className="plan-grant-name">{clipText(grantName(g), GRANT_ROW).head}</span><KrDots g={g} /></span>
      <RowLines g={g} />
    </div>
  );
}

/** Characters of a grant's name on its row (about one line; the grant's page has it whole). */
const GRANT_ROW = 72;

/** One grant: a fold whose summary is the row (name, dots, its state and spend bar); open, its key results, the link to the grant and the editor. */
function PlanGrant({ g, ctx }: { g: GrantView; ctx: PlanCtx }) {
  const [editing, setEditing] = useState(false);
  const krs = g.keyResults as GoalKeyResult[];
  return (
    <details className="plan-grant">
      <summary title={rowTitle(g)}>
        <span className="plan-grant-head"><span className="plan-grant-name">{clipText(grantName(g), GRANT_ROW).head}</span><KrDots g={g} /></span>
        <RowLines g={g} bar />
      </summary>
      <div className="plan-grant-body">
        <div className="muted plan-grant-status">{grantStatusLine(g)}</div>
        <span className="goal-actions">
          <button className="link" onClick={() => store.open({ kind: "grant", id: g.id })}>Open the grant →</button>
          {ctx.canManage && g.buildingId === ctx.b.id ? <button className="link" onClick={() => setEditing(!editing)}>{editing ? "Done editing" : "Edit key results"}</button> : null}
        </span>
        {editing ? <KeyResultsEditor b={ctx.b} grantId={g.id} />
          : krs.length ? <KrLines krs={krs} actions={ctx.actions} underGrant /> : <div className="muted bt-none">No key results</div>}
      </div>
    </details>
  );
}

/**
 * The key results in the building's subtree, the edit path (Goals → Edit; read on the Goals tab). Each belongs to a grant
 * (docs/how-work-gets-done.md §4). A human with building.manage edits the words, and so does the manager; status up to
 * claimed is the manager's, met / missed need building.fund. A key result a live grant names can't be deleted (the
 * server says why).
 */
function KeyResultsEditor({ b, grantId }: { b: SnapshotBuilding; grantId: string }) {
  const rev = useTown((s) => s.rev);
  useTown((s) => s.me);
  const tree = useLoad(() => api().keyResults(b.id), [b.id, rev]);
  const canFund = store.can("building.fund", b.id);
  const human = store.can("building.manage", b.id); // the web is the humans' client: a manage holder here is a human
  const all = (tree.data?.keyResults ?? []).filter((k) => k.grantId === grantId);
  return (
    <div className="plan-kr-editor">
      <p className="direction">Each key result says how you'll know the grant's work is done, in terms a human can check in the live town. The manager writes them in the grant proposal, and you edit the words here.</p>
      {tree.loading && !tree.data ? <Loading /> : null}
      <ErrorLine error={tree.error} />
      {tree.data && !all.length ? <Empty>No key results of this grant to edit here.</Empty> : null}
      {all.length ? <ol className="kr-editor">{all.map((k, i) => <KeyResultRow key={k.id} n={i + 1} kr={k} canWrite={human} statuses={settableStatuses(canFund)} onChanged={tree.reload} />)}</ol> : null}
    </div>
  );
}

/** Who wrote the key result (a human, or the building's manager from a meeting), who last edited it, and its sources. */
function KeyResultAuthor({ kr }: { kr: GoalKeyResult }) {
  const by = krAuthorLine(kr);
  if (!by && !kr.sourceDocIds.length) return null;
  return (
    <div className="muted kr-author">
      {by}
      {kr.sourceDocIds.length ? <>{by ? " · " : ""}from {kr.sourceDocIds.map((id, i) => <span key={id}>{i ? ", " : ""}<button className="link" onClick={() => void openDocLink(id)}>{store.state.docs[id]?.title ?? id}</button></span>)}</> : null}
    </div>
  );
}

/** One key result in the editor: words (humans), status (per `statuses`), delete. Dirty rows save explicitly. */
function KeyResultRow({ n, kr, canWrite, statuses, onChanged }: { n: number; kr: GoalKeyResult; canWrite: boolean; statuses: KeyResultStatus[]; onChanged: () => void }) {
  const [f, setF] = useDraft(`kr-edit:${kr.id}:${kr.text}|${kr.howToCheck}`, { text: kr.text, howToCheck: kr.howToCheck });
  const dirty = f.text !== kr.text || f.howToCheck !== kr.howToCheck;
  const canStatus = statuses.includes(kr.status);
  const setStatus = async (status: KeyResultStatus) => {
    if (status === kr.status) return;
    await api().updateKeyResult(kr.id, { status });
    store.toast(`Key result ${n} is ${krStatusLabel(status)}`, "ok");
    onChanged();
  };
  return (
    <li className="kr-editor-row">
      <div className="kr-row-head">
        <span className="kr-n">{n}</span>
        {canStatus ? (
          <select className={`kr-status ${krTone(kr.status)}`} value={kr.status} title={kr.statusNote || "Status"} onChange={(e) => setStatus(e.target.value as KeyResultStatus).catch((err) => store.toast((err as Error).message, "bad"))}>
            {statuses.map((s) => <option key={s} value={s}>{krStatusLabel(s)}</option>)}
          </select>
        ) : <Pill tone={krTone(kr.status)} title={kr.statusNote || undefined}>{krStatusLabel(kr.status)}</Pill>}
        {canWrite ? null : <b>{kr.text}</b>}
      </div>
      {canWrite ? (
        <form className="form" onSubmit={(e) => e.preventDefault()}>
          <input value={f.text} maxLength={300} aria-label={`Key result ${n}`} onChange={(e) => setF({ ...f, text: e.target.value })} />
          <input value={f.howToCheck} maxLength={300} aria-label={`How to check ${n}`} placeholder="How to check" onChange={(e) => setF({ ...f, howToCheck: e.target.value })} />
          <div className="actions">
            <Act small tone="primary" disabled={!dirty || !f.text.trim() || !f.howToCheck.trim()} run={async () => {
              await api().updateKeyResult(kr.id, { text: f.text.trim(), howToCheck: f.howToCheck.trim() });
              store.toast(`Key result ${n} saved`, "ok");
              onChanged();
            }}>Save</Act>
            {dirty ? <button className="link" onClick={() => setF({ text: kr.text, howToCheck: kr.howToCheck })}>Undo</button> : null}
            <Act small tone="bad" title="Refused while a grant names it" run={async () => {
              if (!window.confirm(`Delete key result ${n} ("${kr.text}")?`)) return;
              await api().deleteKeyResult(kr.id);
              store.toast(`Key result ${n} deleted`, "ok");
              onChanged();
            }}>Delete</Act>
          </div>
        </form>
      ) : <div className="muted kr-check">How to check: {kr.howToCheck}</div>}
      <KeyResultAuthor kr={kr} />
    </li>
  );
}

