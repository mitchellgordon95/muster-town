/** HUD (top-left town card: name, goal, status counts, notices), interaction hint, say box, toasts. */
import { useDraft } from "./draft";
import { goToQueue } from "./panels/DecisionQueue";
import { isGone } from "@muster-town/schema";
import { useEffect, useMemo, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import type { AccessRequestView, AgentStatus, AuthMe } from "@muster-town/schema";
import { store, useTown, type PanelRef } from "./state";
import { STATUS_COLOR } from "./map/overlay";
import { iconUrl, type IconKind } from "./map/sprites";
import type { Target } from "./map/renderer";
import { api, isMock } from "./api";
import { cacheMissAlert, dockerDown, effectiveRedeploy, fundingAlert, redeployChanges, redeployLine, redeployTone, slotsFull } from "./redeploy";
import { joinMeeting } from "./panels/Places";
import { decideJoin, letInGoal } from "./panels/letIn";
import { Act, timeAgo } from "./panels/ui";
import { SignInButtons, signOut, useAuth } from "./auth/auth";
import { mapRenderer } from "./map/MapCanvas";
import { whoIsHere } from "./whoIsHere";
import { ThreeDoors } from "./threeDoors";
import { firstManagerBuilding, youreInCanLine, youreInDue, youreInLine } from "./youreIn";
import { canTalkToManager } from "./panels/oneOnOne";
import { founderStep } from "./founder";
import { notStarted, notStartedWhy, useWorkingCollective } from "./notStarted";
import { WATCH_FIRST_EVENT } from "./panels/HowItWorks";
import { GuideChat, ResearchBar } from "./research";
import "./panels/hiw.css";

/** The Workshop lives under /workshop/ beside the collectives homepage at /; served at / there is nothing above it. */
const HOMEPAGE = import.meta.env.BASE_URL !== "/" ? "/" : null;
/** Touch screens have no WASD, E or Enter: the hint says what a tap does instead. */
const TOUCH = typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;
/** At phone width the expanded card covers about half the map, so a signed-in member starts with it collapsed. */
const PHONE = typeof matchMedia === "function" && matchMedia("(max-width: 760px)").matches;

const ORDER: AgentStatus[] = ["working", "in-meeting", "walking", "idle", "out-of-budget", "offline", "stopped", "banned"];

interface Notice {
  key: string; icon: IconKind; text: ReactNode; cta: string; tone: "warn" | "meet" | "ok" | "bad"; go: () => void; hint?: string; actions?: { label: string; primary?: boolean; run: () => Promise<unknown> }[];
  /** lines under the notice, each a link (a redeploy's changes, to their commits) */
  links?: { key: string; label: string; title?: string; href?: string }[];
}

function walkOrOpen(placeId: string, panel: PanelRef) { if (!store.walkTo(placeId, panel)) store.open(panel); }

let guestCardCounted = false;

/**
 * A guest's card on a phone (kr_c3c7651d18: the town is what a stranger sees): "compact" on landing (title, the goal on
 * one line, who is working, Sign in), "strip" after Watch first (title and Sign in on one line), "full" behind "more ▾".
 * Sign in is on the card in every view: it is the join funnel (gr_fibsfwr4tz).
 */
type GuestView = "compact" | "strip" | "full";

/** An admin's pending join requests, refetched when the decision queue count moves (an ask or a decision). */
function usePendingAccess(admin: boolean, townHallCount: number | undefined): { rows: AccessRequestView[]; reload: () => void } {
  const [rows, setRows] = useState<AccessRequestView[]>([]);
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!admin) { setRows([]); return; }
    let live = true;
    api().accessRequests().then((r) => { if (live) setRows(r); }, () => {});
    return () => { live = false; };
  }, [admin, townHallCount, n]);
  return useMemo(() => ({ rows, reload: () => setN((x) => x + 1) }), [rows]);
}

export function Hud({ onPasteToken, onHelp }: { onPasteToken?: () => void; onHelp?: () => void }) {
  const town = useTown((s) => s.town);
  const agents = useTown((s) => s.agents);
  const buildings = useTown((s) => s.buildings);
  const meetings = useTown((s) => s.meetings);
  const conn = useTown((s) => s.conn);
  const me = useTown((s) => s.me);
  const events = useTown((s) => s.events);
  const cacheAlerts = useTown((s) => s.cacheAlerts);
  const health = useTown((s) => s.health);
  const redeployLive = useTown((s) => s.redeployLive);
  const auth = useAuth();
  const access = usePendingAccess(!!me?.isAdmin, buildings.find((b) => b.kind === "town-hall")?.intray);
  // a never-run collective (gr_a6512x0je1): the guest card says so and names one that is working instead
  const neverRan = notStarted(health);
  const working = useWorkingCollective(neverRan && (auth.guest || me?.canInteract === false));
  // a guest keeps the card open: it holds Sign in (on a phone it is compact, then one line after Watch first: GuestView)
  // (null until toggled: sign-in state can settle after the first render)
  const [toggled, setCollapsed] = useState<boolean | null>(null);
  const phoneGuest = PHONE && auth.guest;
  const [guestView, setGuestView] = useState<GuestView>("compact");
  useEffect(() => {
    if (!phoneGuest) return;
    const fold = () => setGuestView("strip");
    addEventListener(WATCH_FIRST_EVENT, fold);
    return () => removeEventListener(WATCH_FIRST_EVENT, fold);
  }, [phoneGuest]);
  // a phone guest's card never collapses away: its views (compact, strip, full) all keep Sign in
  const collapsed = phoneGuest ? false : toggled ?? (PHONE && !auth.guest);
  const view: GuestView | null = phoneGuest ? guestView : null;
  // the join funnel (gr_fibsfwr4tz step 3): count the guest card once per page load, the first time it is on screen
  const cardShown = !!town && !collapsed && (auth.guest || me?.canInteract === false);
  useEffect(() => { if (cardShown && !guestCardCounted) { guestCardCounted = true; api().countGuestCardView().catch(() => {}); } }, [cardShown]);
  const counts = useMemo(() => {
    const c = new Map<AgentStatus, number>();
    for (const a of Object.values(agents)) if (a.kind === "resident" || a.kind === "visitor") c.set(a.status, (c.get(a.status) ?? 0) + 1);
    return ORDER.filter((s) => c.get(s)).map((s) => [s, c.get(s)!] as const);
  }, [agents]);
  // a guest's view of the same data: who is working now, in plain words (KR 2)
  const here = useMemo(() => whoIsHere(agents), [agents]);
  const notices = useMemo(() => {
    const out: Notice[] = [];
    // a redeploy in flight (or just finished): everyone sees it, so nobody is surprised by the restart
    // a hosted collective without an API key of its own: its agents are held (docs/hosted-collectives.md, own-key block)
    // its admin (the founder) sees it as the one next step: the first building is already there, only the key is missing
    // a guest (signed out, or not let in) can't act on it: their guest card already says "hasn't started" (as_g2nyuydifs)
    if (health?.funding === "none" && !auth.guest && me?.canInteract !== false) {
      out.push({
        key: "no-key", icon: "bank", tone: "warn", cta: "Bank →",
        text: me?.isAdmin
          ? <><b>Add your API key to start</b>: your agents wait until the Bank has one</>
          : <><b>No key yet</b>: agents wait until an admin adds an Anthropic API key at the Bank</>,
        go: () => walkOrOpen("bank", { kind: "bank" }),
      });
    }
    // the founder after the key (gr_ngg1z160a8 step 3): their agents are exploring, then their first proposal waits; gone once funded
    const step = founderStep(health, !!me?.isAdmin, events);
    if (step?.kind === "exploring") {
      const who = step.agentId;
      out.push({
        key: "founder-exploring", icon: "planning", tone: "ok", cta: who ? "Watch →" : "",
        text: <><b>Your agents are exploring</b> {town?.goal} (started {timeAgo(step.since)})</>,
        go: () => { if (who) { mapRenderer()?.teleportTo(who); store.open({ kind: "agent", id: who }); } },
      });
    } else if (step?.kind === "proposal") {
      out.push({
        key: "founder-proposal", icon: "intray", tone: "warn", cta: "Fund or reject →",
        text: <><b>Your first proposal is waiting</b>{step.count > 1 ? ` (${step.count} open)` : ""}</>,
        go: goToQueue,
      });
    }
    // docker down (OrbStack stopped): code desks can't start, so workshop sessions are paused until it's back
    if (dockerDown(events, health)) {
      const paused = buildings.filter((b) => b.codeAccess).map((b) => b.name);
      out.push({
        key: "docker-down", icon: "planning", tone: "bad", cta: "Log →",
        text: <><b>Docker is not running</b>: code desks can't start; {paused.length ? `${paused.join(", ")} session${paused.length === 1 ? " is" : "s are"}` : "workshop sessions are"} paused</>,
        go: () => walkOrOpen("planning-desk", { kind: "planning", tab: "System" }),
      });
    }
    // every session slot on the host is taken: queued work waits (the cap is the admin's, in Planning → System)
    if (slotsFull(events, health)) {
      out.push({
        key: "slots-full", icon: "planning", tone: "warn", cta: "System →",
        text: <><b>All {health?.slots?.max ?? ""} session slots in use</b>: queued work waits for a free slot</>,
        go: () => walkOrOpen("planning-desk", { kind: "planning", tab: "System" }),
      });
    }
    // the Bank's credential alerts are never silent (post-mortem 2026-10-30): a desk's funding claim that doesn't match
    // what it was handed, or an api-key session on a key the Bank doesn't list (the Bank checks only itself)
    const fo = fundingAlert(events);
    if (fo) {
      out.push({
        key: `funding:${fo.id}`, icon: "planning", tone: "warn", cta: "Bank →",
        text: <><b>Funding alert</b>: {fo.text}</>,
        go: () => walkOrOpen("bank", { kind: "bank" }),
      });
    }
    // too many of a purpose's sessions re-wrote their prompt prefix turn after turn today (gr_lwgus14rd2 step 2)
    const cm = cacheMissAlert(events, Date.now(), cacheAlerts);
    if (cm) {
      out.push({
        key: `cache-miss:${cm.id}`, icon: "planning", tone: "warn", cta: "Bank →",
        text: <><b>Cache alert</b>: {cm.text.replace(/^Cache miss: /, "")}</>,
        go: () => walkOrOpen("bank:spending", { kind: "bank", tab: "Spending" }),
      });
    }
    // checked against the runtime's live view: a run killed by a restart shows as interrupted, not waiting forever
    const rd = effectiveRedeploy(events, redeployLive);
    if (rd) {
      const live = redeployLive && redeployLive.afterEventId >= rd.eventId && redeployLive.live.phase === "drain" ? redeployLive.live.waitingFor : undefined;
      out.push({
        key: `redeploy:${rd.eventId}`, icon: "planning", tone: redeployTone(rd), cta: "Log →",
        text: redeployLine(rd, (id) => agents[id]?.name ?? id, live),
        go: () => walkOrOpen("planning-desk", { kind: "planning", tab: "System" }),
        // what went live, each to its commit; a failed or interrupted run lists none (its steps, "Log →", come first)
        links: redeployChanges(rd).map((c) => ({ key: c.sha, label: c.subject, title: c.sha, href: c.href })),
      });
    }
    // someone asked to join (gr_fibsfwr4tz step 2): one line each for an admin, so a request never waits unseen behind the badge
    const goal = access.rows.length ? letInGoal() : null;
    for (const r of access.rows) {
      const who = r.githubLogin ? `@${r.githubLogin}` : r.name;
      const decide = (grant: boolean, g?: typeof goal) => async () => { await decideJoin(r, grant, g); access.reload(); };
      out.push({
        key: `access:${r.id}`, icon: "intray", tone: "warn", cta: "",
        text: <><b>{who}</b> asked to join ({timeAgo(r.createdAt)})</>, hint: r.message ? `"${r.message}"` : undefined,
        go: goToQueue,
        actions: [
          { label: "Let in", primary: true, run: decide(true) },
          ...(goal ? [{ label: `Let in + direct work under ${goal.short}`, run: decide(true, goal) }] : []),
          { label: "Decline", run: decide(false) },
        ],
      });
    }
    // in-trays I work: buildings without a manager agent, and the Town Hall's decision queue (at the hydrant).
    // A building whose manager agent works its in-tray doesn't notify humans (town hall 2026-10-24, decision 1d).
    for (const b of buildings) {
      if (!b.intray || !store.can("building.review", b.id)) continue;
      const manager = b.managerAgentId ? agents[b.managerAgentId] : undefined;
      if (b.kind !== "town-hall" && manager && manager.status !== "stopped" && !isGone(manager)) continue;
      if (b.kind === "town-hall" && step?.kind === "proposal" && b.intray <= step.count) continue;
      out.push({
        key: `intray:${b.id}`, icon: "intray", tone: "warn", cta: "Go →",
        text: b.kind === "town-hall"
          ? <><b>{b.intray}</b> item{b.intray === 1 ? "" : "s"} in the decision queue</>
          : <><b>{b.intray}</b> item{b.intray === 1 ? "" : "s"} in the {b.name} in-tray (reports, flags)</>,
        go: () => b.kind === "town-hall" ? goToQueue() : walkOrOpen(`intray:${b.id}`, { kind: "intray", id: b.id }),
      });
    }
    // meetings happening now
    for (const m of Object.values(meetings)) {
      if (m.phase !== "collecting" && m.phase !== "discussing") continue;
      if (m.kind === "one-on-one") {
        // only the human in it sees their open 1:1
        if (m.withUserId && m.withUserId === me?.user.id) out.push({ key: `meeting:${m.id}`, icon: "meeting", tone: "meet", cta: "Open →", text: <>Your 1:1 with <b>{buildings.find((b) => b.id === m.buildingId)?.kind === "town-hall" ? "" : "★ "}{agents[m.facilitatorId ?? ""]?.name ?? "the manager"}</b> is open</>, go: () => store.open({ kind: "meeting", id: m.id }) });
        continue;
      }
      const where = m.buildingId ? buildings.find((b) => b.id === m.buildingId)?.name ?? "" : "Town Hall";
      out.push({
        key: `meeting:${m.id}`, icon: "meeting", tone: "meet", cta: "Join →",
        text: <><b>{m.title}</b> {m.phase === "collecting" ? "is collecting summaries" : "is in discussion"}{where && !m.title.includes(where.split(" ")[0]) ? ` · ${where}` : ""}</>,
        go: () => joinMeeting(m),
      });
    }
    return out;
    // `me` changes permissions
  }, [buildings, meetings, me, events, cacheAlerts, agents, health, redeployLive, access, town, auth.guest]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!town) return null;
  return (
    <div className={`hud ${collapsed ? "collapsed" : ""} ${auth.guest ? "guest" : ""} ${view ? `g-${view}` : ""}`}>
      <div className="hud-top">
        <div>
          {HOMEPAGE && view !== "strip" && view !== "compact" ? <a className="hud-town" href={HOMEPAGE} title="All collectives">Muster Town</a> : null}
          <h1>{town.name}</h1>
        </div>
        {view === "strip" ? <SignInButtons onPasteToken={onPasteToken} compact /> : null}
        {collapsed && notices.length ? <span className="notice-dot" title={`${notices.length} notice${notices.length === 1 ? "" : "s"}`}>{notices.length}</span> : null}
        <button className="icon-btn dash-btn" onClick={() => store.open({ kind: "bank" })} title="The Bank: tokens received, used and left, where they came from and went, and hosting in dollars" aria-label="The Bank">$</button>
        {onHelp ? <button className="icon-btn help-btn" onClick={onHelp} title="Operating manual" aria-label="Operating manual">?</button> : null}
        <span className={`conn ${conn}`} title={`Server: ${conn}${isMock ? " (mock)" : ""}`} />
        {view
          ? <button className="icon-btn" onClick={() => setGuestView(view === "strip" ? "compact" : "strip")} title={view === "strip" ? "Expand" : "Fold to one line"} aria-label={view === "strip" ? "Expand" : "Fold to one line"}>{view === "strip" ? "▾" : "▴"}</button>
          : <button className="icon-btn" onClick={() => setCollapsed(!collapsed)} title={collapsed ? "Expand" : "Collapse"}>{collapsed ? "▾" : "▴"}</button>}
      </div>
      {!auth.guest && me ? <ResearchBar me={me} /> : null}
      {!auth.guest && me ? <GuideChat me={me} /> : null}
      {!auth.guest && me ? <YoureIn me={me} collective={town.name} /> : null}
      {collapsed || view === "strip" ? null : (
        <>
          <div className="goal" title={town.goalNote}><span>Goal</span>{town.goal}</div>
          {auth.guest || me?.canInteract === false ? (
            <div className="hud-block guest-card">
              <div className="hud-label">Who is here now</div>
              <div className="here-line">
                {here.working.length ? <><b>{here.working.length} AI agent{here.working.length === 1 ? "" : "s"}</b> working</> : <>No AI agent working right now</>}
                {here.resting && view !== "compact" ? <> · {here.resting} resting</> : null}
                {here.humans && view !== "compact" ? <> · <b>{here.humans} human{here.humans === 1 ? "" : "s"}</b> around</> : null}
                {view ? <button className="link guest-more" onClick={() => setGuestView(view === "full" ? "compact" : "full")} aria-expanded={view === "full"}>{view === "full" ? "less ▴" : "more ▾"}</button> : null}
              </div>
              {here.working.length && view !== "compact" ? (
                <div className="here-list">
                  {here.working.slice(0, 3).map((a) => (
                    <button key={a.id} className="here-row" title={a.activity || `What ${a.name} is doing`} onClick={() => { mapRenderer()?.teleportTo(a.id); store.open({ kind: "agent", id: a.id }); }}>
                      <i style={{ background: STATUS_COLOR[a.status] }} /><b>{a.name}</b>{a.buildingId ? <span> · {buildings.find((b) => b.id === a.buildingId)?.name ?? ""}</span> : null}
                    </button>
                  ))}
                  {here.working.length > 3 ? <div className="here-more">and {here.working.length - 3} more</div> : null}
                </div>
              ) : null}
              {auth.guest || !me ? <>
                {view === "compact" || !neverRan ? null
                  : <div className="guest-text"><b>This collective hasn't started:</b> {notStartedWhy(health)}{working ? <> Watch <a className="link" href={working.url}>{working.name}</a>, which is working.</> : null}</div>}
                <ThreeDoors small />
                <SignInButtons onPasteToken={onPasteToken} compact />
              </> : <><ThreeDoors small /><AskToJoin me={me} /></>}
            </div>
          ) : null}
          {!auth.guest && me ? (
            <div className="hud-me">
              {me.user.avatarUrl ? <img src={me.user.avatarUrl} alt="" /> : null}
              <span>{me.user.githubLogin ? `@${me.user.githubLogin}` : me.user.name}{me.isAdmin ? " · admin" : ""}</span>
              {me.canInteract !== false ? <button className="link" onClick={() => store.open({ kind: "connect" })} title="Bring your own Claude Code">Connect your agent</button> : null}
              <button className="link" onClick={() => void signOut()}>Sign out</button>
            </div>
          ) : null}
          {auth.guest ? null : <div className="counts">
            {counts.map(([s, n]) => <span key={s} className="count-chip"><i style={{ background: STATUS_COLOR[s] }} />{n} {s.replace(/-/g, " ")}</span>)}
          </div>}
          {notices.length ? (
            <div className="hud-block hud-notices">
              <div className="hud-label">Notices</div>
              {notices.map((n) => n.actions ? (
                <div key={n.key} className={`hud-row ${n.tone} with-actions`} title={n.hint}>
                  <img className="px" src={iconUrl(n.icon)} alt="" /><span className="notice-text">{n.text}</span>
                  {n.actions.map((a) => <Act key={a.label} small tone={a.primary ? "primary" : undefined} run={a.run}>{a.label}</Act>)}
                </div>
              ) : n.links?.length ? (
                <div key={n.key}>
                  <button className={`hud-row ${n.tone}`} onClick={n.go}>
                    <img className="px" src={iconUrl(n.icon)} alt="" /><span className="notice-text">{n.text}</span><em>{n.cta}</em>
                  </button>
                  <ul style={{ margin: "-2px 0 6px", padding: "0 8px 0 34px", fontSize: "var(--fs-sm)", lineHeight: 1.35, color: "var(--muted)" }}>
                    {n.links.map((l) => <li key={l.key}>{l.href
                      ? <a href={l.href} target="_blank" rel="noreferrer" title={l.title}>{l.label}</a>
                      : <span title={l.title}>{l.label}</span>}</li>)}
                  </ul>
                </div>
              ) : (
                <button key={n.key} className={`hud-row ${n.tone}`} onClick={n.go}>
                  <img className="px" src={iconUrl(n.icon)} alt="" /><span className="notice-text">{n.text}</span><em>{n.cta}</em>
                </button>
              ))}
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}

function localStore(): Storage | null { try { return typeof localStorage === "undefined" ? null : localStorage; } catch { return null; } }

/**
 * The one-time "You're in" card (gr_58n37j410s step 2): shown on the first visit after an admin let this person in,
 * whether that happened while they were away or live (the decision refetches `me`). Two first steps; × hides it for
 * good in this browser (youreIn.ts). It shows even on a collapsed HUD: a phone starts collapsed for members.
 */
function YoureIn({ me, collective }: { me: AuthMe; collective: string }) {
  const buildings = useTown((s) => s.buildings);
  const agents = useTown((s) => s.agents);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const key = youreInDue(me, localStore());
  if (!key || dismissed === key) return null;
  const home = firstManagerBuilding(buildings, canTalkToManager);
  const manager = home?.managerAgentId ? agents[home.managerAgentId] : undefined;
  const dismiss = () => { try { localStore()?.setItem(key, new Date().toISOString()); } catch { /* private mode: hidden for this page only */ } setDismissed(key); };
  return (
    <div className="paper youre-in" role="status">
      <button className="youre-in-x" onClick={dismiss} title="Dismiss" aria-label="Dismiss">×</button>
      <h2>You're in</h2>
      <p>{youreInLine(me, collective)} {youreInCanLine(!!manager)}</p>
      {manager ? <div className="youre-in-steps">
        <button className="btn primary" onClick={() => store.open({ kind: "agent", id: manager.id, tab: "Talk" })}>Talk to ★ {manager.name}</button>
      </div> : null}
      <ThreeDoors />
    </div>
  );
}

/** A day after a decline, the button comes back (core ASK_AGAIN_MS). */
const ASK_AGAIN_MS = 24 * 3600_000;

/**
 * Signed in but not let in yet (dc_f0cumcfubk): the guest card's one next step is Ask to join, with an optional line
 * on what they'd like to do. An admin decides in the decision queue; the answer shows here as soon as it lands (the
 * decision event refetches `me`, app.tsx onAccessDecided).
 */
function AskToJoin({ me }: { me: AuthMe }) {
  const [text, setText] = useDraft("join", "");
  const [busy, setBusy] = useState(false);
  const req = me.accessRequest;
  const declined = req?.status === "declined" && !!req.decidedAt && Date.now() - Date.parse(req.decidedAt) < ASK_AGAIN_MS;
  if (req?.status === "pending") return <div className="guest-text"><b>Asked.</b> {decidersLine(req.deciders)} The answer shows on this card, now or next time you open the town. {waitLine(req.typicalWaitMs)}</div>;
  if (declined) return <div className="guest-text"><b>Not this time.</b> You can keep watching, and ask again tomorrow.</div>;
  const ask = async () => {
    setBusy(true);
    try {
      await api().requestAccess(text.trim());
      setText("");
      store.set({ me: await api().me() });
    } catch (e) { store.toast((e as Error).message, "bad"); } finally { setBusy(false); }
  };
  return (
    <form className="ask-join" onSubmit={(e) => { e.preventDefault(); void ask(); }}>
      <div className="guest-text"><b>You can watch and read.</b> To talk with agents and join in, ask to join.</div>
      <input value={text} maxLength={140} placeholder="What would you like to do here? (optional)" onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.stopPropagation()} />
      <button className="btn primary" type="submit" disabled={busy}>Ask to join</button>
    </form>
  );
}

/** "Mitchell (the admin) decides." from /api/me; more than two admins, or none named, reads "An admin decides." */
function decidersLine(names: string[] = []): string {
  if (names.length === 1) return `${names[0]} (the admin) decides.`;
  if (names.length === 2) return `${names[0]} or ${names[1]} (an admin) decides.`;
  return "An admin decides.";
}

/** The median wait over every decided request (core accessContext); before the first decision there is no typical wait to promise. */
function waitLine(ms: number | null = null): string {
  if (ms == null) return "No request has been decided yet, so there's no typical wait.";
  const h = ms / 3600_000;
  if (h < 1) return "Requests are usually decided within an hour.";
  if (h < 36) return `Requests usually take about ${Math.round(h)} hour${Math.round(h) === 1 ? "" : "s"}.`;
  return `Requests usually take about ${Math.round(h / 24)} days.`;
}

export function Hint({ target, saying, canFlag }: { target: Target | null; saying: boolean; canFlag?: boolean }) {
  if (saying) return null;
  // on a phone the E prompt is a button: tap it to do what E does
  if (TOUCH) return target
    ? <button className="hint hint-tap" onClick={() => mapRenderer()?.interact(target)}>Tap: {target.label}</button>
    : <div className="hint">Tap the ground to walk · tap a person, sign or object to use it</div>;
  return (
    <div className="hint">
      {target ? <><kbd>E</kbd> {target.label}{target.count && target.count > 1 ? <><span className="sep" /><kbd>Tab</kbd> next {target.index}/{target.count}</> : null}</> : <><kbd>WASD</kbd> or click to walk <span className="sep" /> <kbd>E</kbd> interact <span className="sep" /> <kbd>Enter</kbd> say <span className="sep" />{canFlag ? <><kbd>F</kbd> flag <span className="sep" /></> : null} <kbd>Esc</kbd> close</>}
    </div>
  );
}

export function SayBox({ inputRef, onSend, onCancel }: { inputRef: RefObject<HTMLInputElement>; onSend: (t: string) => void; onCancel: () => void }) {
  const [text, setText] = useDraft("say", ""); // a click away keeps the line; Esc or sending drops it
  return (
    <form className="saybox" onSubmit={(e) => { e.preventDefault(); const t = text.trim(); if (t) onSend(t); setText(""); onCancel(); }}>
      <span>Say</span>
      <input ref={inputRef} value={text} maxLength={2000} placeholder="Heard by everyone within 3 tiles…" onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setText(""); onCancel(); } }} onBlur={onCancel} />
    </form>
  );
}

/** Portalled to <body>: .app is position:fixed (its own stacking context), so a z-index inside it can never
 *  beat the centred sheets, which portal to <body> too (flag dc_2ya4gawacy; PR #385's z-index alone did not show live). */
export function Toasts() {
  const toasts = useTown((s) => s.toasts);
  return createPortal(
    <div className="toasts">
      {toasts.map((t) => (
        <div key={t.id} className={`toast ${t.tone} ${t.panel ? "clickable" : ""}`} onClick={() => t.panel && store.open(t.panel)}>{t.text}</div>
      ))}
    </div>,
    document.body,
  );
}
