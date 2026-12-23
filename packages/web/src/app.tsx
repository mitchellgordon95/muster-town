/** Boot (auth, WS, snapshot), layout, global keys, dev hooks. */
import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError, getApi, isMock, tokenStore, WEB_ROOT, type Socket } from "./api";
import { accessDecisionToast, store, useTown, type PanelKind, type PanelRef } from "./state";
import { layoutEdit } from "./map/layoutEdit";
import { LayoutToolbar } from "./panels/LayoutToolbar";
import { townPlan, useTownPlan } from "./map/townPlan";
import { PlanToolbar } from "./panels/PlanToolbar";
import { PlanSideBar } from "./panels/PlanSideBar";
import { MapCanvas, mapRenderer, typing } from "./map/MapCanvas";
import { Minimap } from "./map/Minimap";
import type { Target } from "./map/renderer";
import { Hint, Hud, SayBox, Toasts } from "./hud";
import { redeployStatus } from "./redeploy";
import { authStore, forceGuest, loadAuthConfig, takeAuthError, useAuth } from "./auth/auth";
import { AgentPanel } from "./panels/AgentPanel";
import { ConnectAgentPanel } from "./panels/ConnectAgent";
import { BuildingPanel } from "./panels/BuildingPanel";
import { LibraryPanel } from "./panels/LibraryPanel";
import { StatsPanel } from "./panels/StatsPanel";
import { HelpSignCard } from "./panels/HelpSign";
import { PluginSheet } from "./panels/PluginSheet";
import { ResearchSheet } from "./research/ResearchSheet";
import { MeetingPanel } from "./panels/MeetingPanel";
import { PlanningPanel } from "./panels/PlanningPanel";
import { BoardPanel, BulletinPanel, CabinetPanel, IntrayPanel, ModStationPanel, PlantFlag, SchedulePanel } from "./panels/Places";
import { flagTargets } from "./panels/flag";
import { GoalTreePanel } from "./panels/GoalTreePanel";
import { BankSheet } from "./panels/BankSheet";
import { DecisionQueue } from "./panels/DecisionQueue";
import { GrantPanel } from "./panels/GrantPanel";
import { LinkSheet } from "./panels/LinkSheet";
import { AssignmentPanel, SessionPanel } from "./panels/WorkPanels";
import { HowItWorks, howItWorksSeen } from "./panels/HowItWorks";
import { ManualSheet } from "./panels/Manual";
import { isDocHash, startDocRoutes } from "./route";
import { installErrorHandlers } from "./clientErrors";
import { CrashTestPanel, PanelBoundary } from "./panels/PanelBoundary";
import { PanelResizer, usePanelWidth } from "./panels/panelResize";

type TownHooks = { teleportTo(agentId: string): boolean; walkTo(placeId: string): boolean; openPanel(kind: PanelKind, id?: string): void; townMap(): void; store: typeof store };

declare global {
  /** dev/test hooks; `agentTown` is the pre-rename alias of `musterTown` (drop in P6) */
  interface Window { musterTown?: TownHooks; agentTown?: TownHooks }
}

type Phase = { k: "booting" } | { k: "login"; error?: string } | { k: "ready" };
let socket: Socket | null = null;
/** set after the first open: a later open is a reconnect (e.g. a redeploy's restart) and refetches the events missed meanwhile */
let wasOpen = false;
/** the server commit this bundle was served with; a reconnect to a server on another commit means this bundle is stale */
let loadedCommit: string | null = null;
let booting: Promise<Phase> | null = null;
/** StrictMode runs effects twice in dev; boot (and the WS) must happen once. */
const bootOnce = () => (booting ??= boot());

/**
 * Who am I: a pasted/dev bearer token, else the GitHub session cookie, else a read-only guest (no token prompt).
 * Guests load the town, open the WS without `auth`, and walk a local-only ghost.
 */
async function boot(): Promise<Phase> {
  const a = await getApi();
  installErrorHandlers(); // uncaught errors and rejections go to the town (gr_cyqzweu6ed); boot runs once a page load
  a.health().then((h) => { loadedCommit = h.commit ?? null; }, () => undefined);
  const cfg = await loadAuthConfig();
  authStore.set({ github: !!cfg?.githubClientId });
  const authError = takeAuthError();
  if (authError) store.toast(`GitHub sign-in failed: ${authError}`, "bad");
  const guestOnly = forceGuest();
  let token = guestOnly ? null : tokenStore.get();
  // only ask when the server says it hands one out (an older server sends no `dev`): a guest's console stays free of 404s
  if (!token && !guestOnly && (cfg?.dev ?? true)) { token = await a.devAdminToken(); if (token) tokenStore.set(token); }
  let tokenRejected = false;
  if (token) {
    try {
      store.set({ me: await a.me() });
    } catch (e) {
      if (!(e instanceof ApiError && (e.status === 401 || e.status === 403))) return { k: "login", error: `Can't reach the server: ${(e as Error).message}` };
      tokenStore.set(null); token = null; tokenRejected = true;
    }
  }
  // no (valid) token: a GitHub session cookie, if any, rides on the same-origin request (skipped when the config says there is none: no 401)
  if (!token && !guestOnly && !a.mock && (cfg?.session ?? true)) {
    try { store.set({ me: await a.me() }); authStore.set({ session: true }); } catch { /* not signed in */ }
  }
  // a consented research friend (gr_oi1nj61b6t): only then is the recorder (and rrweb) loaded; a plain visit posts nothing
  const rs = store.state.me?.researchSession;
  if (rs?.status === "consented") void import("./research/recorder").then((m) => m.startResearchRecording(a, rs.id), () => undefined);
  if (!store.state.me) {
    authStore.set({ guest: true });
    if (tokenRejected) store.toast("That token wasn't accepted. You're browsing as a guest.", "bad");
    a.town().then((snap) => store.applySnapshot(snap), () => undefined);
  }
  connect(token);
  store.onLayoutChanged = () => { a.town().then((s) => store.applySnapshot(s), () => undefined); };
  a.events({ limit: 300 }).then((ev) => store.mergeEvents(ev), () => undefined);
  loadCacheAlerts();
  // the Bank's sign: refetch on bank events and spends (at most every 5 s), and each minute as daily tokens expire
  let bankTimer: ReturnType<typeof setTimeout> | null = null;
  const loadBank = () => { a.bank().then((bank) => store.set({ bank }), () => undefined); };
  store.onBankChanged = () => { bankTimer ??= setTimeout(() => { bankTimer = null; loadBank(); }, 5000); };
  // the runtime's live redeploy view: the HUD checks its event-derived banner against it (a run killed by a restart)
  const loadRedeployLive = () => {
    const after = redeployStatus(store.state.events)?.eventId ?? 0;
    a.redeployLive().then((live) => {
      if ((store.state.redeployLive?.afterEventId ?? -1) <= after) store.set({ redeployLive: { live, afterEventId: after } });
    }, () => undefined);
  };
  store.onRedeployEvent = loadRedeployLive;
  // a hosted collective: a key added, an exploration started, a proposal filed or funded moves the founder's HUD notice
  // (health figures are recomputed every 5 s on the server, so wait a little longer than that before refetching)
  let founderTimer: ReturnType<typeof setTimeout> | null = null;
  store.onFounderChanged = () => {
    founderTimer ??= setTimeout(() => {
      founderTimer = null;
      a.health().then(({ funding, founder }) => {
        const h = store.state.health;
        if (h && funding) store.set({ health: { ...h, funding, ...(founder ? { founder } : {}) } });
      }, () => undefined);
    }, 6000);
  };
  loadRedeployLive();
  loadBank();
  setInterval(loadBank, 60_000);
  // what blocks each queued assignment, and the buildings' active schedules: on connect, after assignment changes (at most every 2 s), and every 30 s (deploys, decisions, time)
  let blockedTimer: ReturnType<typeof setTimeout> | null = null;
  const loadBlocked = () => {
    a.blocked().then((blocked) => store.set({ blocked }), () => undefined);
    a.scheduled().then((scheduled) => store.set({ scheduled }), () => undefined);
  };
  store.onAssignmentChanged = () => { blockedTimer ??= setTimeout(() => { blockedTimer = null; loadBlocked(); }, 2000); };
  // an admin decided this person's request to join: refetch `me` so the guest card turns into the member HUD without a reload
  store.onAccessDecided = () => {
    a.me().then((me) => {
      const t = accessDecisionToast(store.state.me, me);
      store.set({ me });
      if (t) store.toast(t.text, t.tone);
    }, () => undefined);
  };
  loadBlocked();
  setInterval(loadBlocked, 30_000);
  // the bulletin board's unread count for a signed-in human (flag dc_04q4h8s229): on connect, when a note is pinned or taken down, and when `me` changes
  const loadBulletinUnread = () => {
    if (!store.state.me) { if (store.state.bulletinUnread) store.set({ bulletinUnread: 0 }); return; }
    a.bulletinBoard(200).then((b) => store.set({ bulletinUnread: b.unread ?? 0 }), () => undefined);
  };
  store.onBulletinChanged = loadBulletinUnread;
  let bulletinFor = store.state.me?.user.id;
  store.subscribe(() => { const id = store.state.me?.user.id; if (id !== bulletinFor) { bulletinFor = id; loadBulletinUnread(); } });
  loadBulletinUnread();
  return { k: "ready" };
}

/** With a token: `auth` first. Without one, the server signs the socket in from the session cookie, or keeps it a read-only guest. */
function connect(token: string | null, attempt = 0) {
  store.set({ conn: "connecting" });
  let opened = false;
  socket = api().connect({
    onOpen: () => {
      opened = true; if (token) socket?.send({ type: "auth", token }); store.set({ conn: "open" });
      if (wasOpen) { api().events({ limit: 100 }).then((ev) => store.mergeEvents(ev), () => undefined); loadCacheAlerts(); checkBuild(); store.onAssignmentChanged?.(); }
      wasOpen = true;
    },
    onMessage: (m) => store.receive(m),
    onClose: () => {
      store.set({ conn: "closed" });
      const next = opened ? 0 : attempt + 1;
      setTimeout(() => connect(token, next), Math.min(15000, 1000 * 2 ** next));
    },
  });
}

/**
 * After a reconnect (a redeploy restarted the server): when the server runs a commit other than the one this bundle
 * came from, the tab is stale and would keep showing old UI (and old bugs) until someone reloads by hand. Reload it,
 * unless a person is mid-sentence in a text box: then tell them and leave the text alone.
 */
/** The last day's cache-miss alerts from the server (gr_lwgus14rd2 step 2): kept apart from `events`, which holds only the latest few hundred. */
function loadCacheAlerts() {
  const from = new Date(Date.now() - 24 * 3600_000).toISOString();
  api().events({ alert: "cache-miss", from, limit: 50 }).then((cacheAlerts) => store.set({ cacheAlerts }), () => undefined);
}

function checkBuild() {
  api().health().then(({ commit }) => {
    if (!commit || !loadedCommit || commit === loadedCommit) return;
    const el = document.activeElement as HTMLTextAreaElement | HTMLInputElement | null;
    const typing = !!el && (el.tagName === "TEXTAREA" || el.tagName === "INPUT") && !!el.value;
    if (typing) { store.toast("A new version of the town is live. Reload the page to get it.", "info"); return; }
    location.reload();
  }, () => undefined);
}

/** One number per store.open call (each open makes a new PanelRef), so a tab deep-link re-lands on its tab even when that same ref is already open and the user has since switched tabs. */
const openSeqs = new WeakMap<PanelRef, number>();
let openSeqNext = 0;
function openSeq(panel: PanelRef): number {
  let n = openSeqs.get(panel);
  if (n === undefined) { n = ++openSeqNext; openSeqs.set(panel, n); }
  return n;
}

function PanelHost({ panel }: { panel: PanelRef }) {
  switch (panel.kind) {
    case "agent": return <AgentPanel key={panel.id} id={panel.id!} tab={panel.tab} />;
    case "building": return <BuildingPanel key={panel.tab ? `${panel.id}:${panel.tab}:${openSeq(panel)}` : `${panel.id}:`} id={panel.id!} tab={panel.tab} />;
    case "connect": return <ConnectAgentPanel />;
    case "library": return <LibraryPanel />;
    case "stats": return <StatsPanel />;
    case "meeting": return <MeetingPanel key={panel.id} id={panel.id} />;
    case "intray": return <IntrayPanel key={panel.id} buildingId={panel.id!} />;
    case "board": return <BoardPanel key={panel.id} buildingId={panel.id!} />;
    case "bulletin": return <BulletinPanel />;
    case "cabinet": return <CabinetPanel key={panel.id} buildingId={panel.id!} />;
    case "admin":
    case "planning": return <PlanningPanel tab={panel.tab} />;
    // the Bank's tabs are things in its room (BANK_FIXTURES.stations); a tab deep-link re-lands per open
    case "bank": return null; // a sheet over the map like the goal editor (App, BankSheet)
    case "goals": return null; // a sheet over the map that stays open beside the side panel (App)
    case "grant": return <GrantPanel key={panel.id} id={panel.id!} />;
    case "assignment": return <AssignmentPanel key={panel.id} id={panel.id!} />;
    case "session": return <SessionPanel key={panel.id} id={panel.id!} />;
    case "schedule": return <SchedulePanel />;
    case "mod": return <ModStationPanel />;
    case "queue": return null; // the decision queue: a sheet over the map, the Secretary's 1:1 beside it (App)
    case "manual": return null; // a paper sheet over the town, not a side panel (App)
    case "help": return null; // a building's help sign: a paper card over the town (App)
    case "crash-test": return <CrashTestPanel />; // throws on purpose (gr_cyqzweu6ed): a crash is recorded
    case "plugin": return null; // a resident-made plugin's widget: a sheet over the map (App, PluginSheet)
    case "research": return null; // the research page: a sheet over the map, admins only (App, ResearchSheet)
  }
}

export function App() {
  const [phase, setPhase] = useState<Phase>({ k: "booting" });
  const open = useTown((s) => s.panel);
  const linkSheet = useTown((s) => s.sheet);
  // the manual is a paper sheet over the town; the side panel and the map's inset ignore it
  const manual = open?.kind === "manual" ? open : null;
  const helpSign = open?.kind === "help" && open.id ? open.id : null;
  const pluginId = open?.kind === "plugin" && open.id ? open.id : null;
  const research = open?.kind === "research" ? open : null;
  // the goal tree editor is a sheet over the map too; it stays open while a link from it fills the side panel
  // (a grant, a building, the Planner's 1:1) and closes when its own panel ref is closed or with its ×
  const [goals, setGoals] = useState<PanelRef | null>(null);
  const prevOpen = useRef(open);
  useEffect(() => {
    if (open?.kind === "goals") setGoals(open);
    else if (!open && prevOpen.current?.kind === "goals") setGoals(null);
    prevOpen.current = open;
  }, [open]);
  const closeGoals = useCallback(() => { setGoals(null); if (store.state.panel?.kind === "goals") store.open(null); }, []);
  // the Bank is a sheet over the map too (gr_567tikzitl step 1); every opener still opens PanelRef kind "bank" with its tab
  const [bankSheet, setBankSheet] = useState<PanelRef | null>(null);
  const prevBank = useRef(open);
  useEffect(() => {
    if (open?.kind === "bank") setBankSheet(open);
    else if (!open && prevBank.current?.kind === "bank") setBankSheet(null);
    prevBank.current = open;
  }, [open]);
  const closeBank = useCallback(() => { setBankSheet(null); if (store.state.panel?.kind === "bank") store.open(null); }, []);
  // the decision queue at the hydrant is a sheet over the map too; the Secretary's 1:1 opens in the side panel beside it
  const [queue, setQueue] = useState(false);
  const prevQueue = useRef(open);
  useEffect(() => {
    if (open?.kind === "queue") setQueue(true);
    // the goal editor takes the queue's place (an ask card's Steer, a goal link in an item): it would open under the queue
    else if (open?.kind === "goals" || (!open && prevQueue.current?.kind === "queue")) setQueue(false);
    prevQueue.current = open;
  }, [open]);
  const closeQueue = useCallback(() => { setQueue(false); if (store.state.panel?.kind === "queue") store.open(null); }, []);
  const panel = manual || helpSign || pluginId || research || open?.kind === "goals" || open?.kind === "bank" || open?.kind === "queue" ? null : open;
  // town planning: the selected building's side bar (goals, budget, stats) takes the panel's place
  const plan = useTownPlan();
  const planSel = plan?.selected ?? null;
  const buildings = useTown((s) => s.buildings);
  const planSide = !panel && planSel && planSel !== "new" && buildings.some((b) => b.id === planSel) ? planSel : null;
  const inset = panel || planSide ? 1 : 0;
  const ready = useTown((s) => !!s.grid);
  const [target, setTarget] = useState<Target | null>(null);
  const [saying, setSaying] = useState(false);
  // plant a flag (F): the building I stood in when I pressed it, null outside; undefined = closed
  const [flagHere, setFlagHere] = useState<string | null | undefined>(undefined);
  useTown((s) => s.me);
  // human-only: a guest has no roles, and agents don't use the web client
  const canAssign = (id: string) => store.canFlag(id);
  const canFlag = flagTargets(buildings, canAssign).length > 0;
  const [pw, setPw] = usePanelWidth();
  // first visit in this browser: explain the town once it has loaded; the HUD's "?" reopens it.
  // Not over a shared doc link (/#/doc/<id>): the reader came for that doc, and the intro stays unseen for next time.
  // Not over a running research session either (dc_5d1chk5itq): it covered the research bar and guide and told the friend to
  // sign in with GitHub, which ends their session; the bar's three tasks are their first minute.
  const researching = useTown((s) => s.me?.researchSession?.status === "consented");
  const [help, setHelp] = useState(() => !howItWorksSeen() && !isDocHash());
  useEffect(() => { if (researching) setHelp(false); }, [researching]);
  const sayRef = useRef<HTMLInputElement>(null);

  // the presented slide's modal (MeetingSlide) centres itself on the map, left of the side panel
  useEffect(() => { document.documentElement.style.setProperty("--panel-w", `${inset ? pw : 0}px`); }, [inset, pw]);
  useEffect(() => { bootOnce().then(setPhase, (e) => setPhase({ k: "login", error: String(e) })); }, []);
  useEffect(() => {
    window.musterTown = window.agentTown = {
      teleportTo: (id) => mapRenderer()?.teleportTo(id) ?? false,
      walkTo: (placeId) => store.walkTo(placeId),
      openPanel: (kind, id) => store.open(kind === "library" && id ? { kind, docId: id } : { kind, id }),
      townMap: () => mapRenderer()?.openFlow(),
      store,
    };
  }, []);
  useEffect(() => (ready ? startDocRoutes() : undefined), [ready]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (layoutEdit.draft || townPlan.draft) return; // the map handles keys while editing a layout or planning
      if (e.key === "Escape") {
        if (typing()) (document.activeElement as HTMLElement).blur();
        else if (store.state.panel) store.open(null);
      } else if (e.key === "Enter" && !typing() && !e.repeat) {
        e.preventDefault(); setSaying(true); setTimeout(() => sayRef.current?.focus(), 0);
      } else if (e.key.toLowerCase() === "f" && !typing() && !e.repeat && !e.metaKey && !e.ctrlKey && !e.altKey && !authStore.get().guest
        && flagTargets(store.state.buildings, (id) => store.can("building.assign", id)).length) {
        e.preventDefault(); setFlagHere(mapRenderer()?.buildingHere ?? null);
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);
  const { guest } = useAuth();
  // a guest's ghost is local-only: nothing is sent
  // so is a signed-in visitor's until an admin lets them in (dc_f0cumcfubk)
  const onMove = useCallback((x: number, y: number) => { if (!authStore.get().guest && store.state.me?.canInteract !== false) socket?.send({ type: "human.move", x, y }); }, []);
  const say = useCallback((text: string) => {
    if (authStore.get().guest) { store.toast("Sign in to talk.", "bad"); return; }
    if (store.state.me?.canInteract === false) { store.toast("Ask to join first: an admin lets you in.", "bad"); return; }
    socket?.send({ type: "human.say", text });
    store.said.set(store.avatarId ?? "__me", { text, at: performance.now() });
  }, []);

  if (phase.k === "login") return <Login error={phase.error} onDone={() => { location.href = WEB_ROOT; }} onCancel={authStore.get().guest ? () => setPhase({ k: "ready" }) : undefined} />;
  return (
    <div className="app">
      <MapCanvas panelInset={inset ? pw : 0} onTarget={setTarget} onMove={onMove} />
      {!ready ? <div className="loading-screen"><div className="spin big" /><div>Entering town…</div></div> : null}
      <Hud onPasteToken={() => setPhase({ k: "login" })} onHelp={() => store.open({ kind: "manual" })} />
      <Minimap />
      <div className="bottom" style={{ right: inset ? pw : 0 }}>
        {plan ? null : <Hint target={target} saying={saying || flagHere !== undefined} canFlag={canFlag && !guest} />}
        {flagHere !== undefined && canFlag && !guest ? <div className="flag-box"><PlantFlag targets={flagTargets(buildings, canAssign, flagHere)} onClose={() => setFlagHere(undefined)} /></div> : null}
        {saying && !guest ? <SayBox inputRef={sayRef} onSend={say} onCancel={() => setSaying(false)} /> : null}
      </div>
      {panel ? <aside className="panel" style={{ width: pw }}><PanelResizer width={pw} onResize={setPw} /><PanelBoundary panel={panel.kind} key={`${panel.kind}:${panel.id ?? ""}:${panel.docId ?? ""}`}><PanelHost panel={panel} /></PanelBoundary></aside> : null}
      {planSide ? <aside className="panel plan-side" style={{ width: pw }} aria-label="Selected building"><PanelResizer width={pw} onResize={setPw} /><PanelBoundary panel="plan" key={`plan:${planSide}`}><PlanSideBar id={planSide} /></PanelBoundary></aside> : null}
      <LayoutToolbar />
      <PlanToolbar inset={inset ? pw : 0} />
      {help && ready ? <HowItWorks onClose={() => setHelp(false)} /> : null}
      {manual && ready ? <ManualSheet section={manual.id} /> : null}
      {helpSign && ready ? <HelpSignCard key={helpSign} buildingId={helpSign} /> : null}
      {pluginId && ready ? <PluginSheet key={pluginId} id={pluginId} /> : null}
      {research && ready ? <PanelBoundary panel="research" key={`research:${research.id ?? ""}`}><ResearchSheet id={research.id} /></PanelBoundary> : null}
      {goals && ready ? <PanelBoundary panel="goals" key={`goals:${goals.id ?? ""}:${goals.tab ?? ""}`}><GoalTreePanel goalId={goals.id} building={goals.tab} onClose={closeGoals} /></PanelBoundary> : null}
      {queue && ready ? <PanelBoundary panel="queue" key="queue"><DecisionQueue onClose={closeQueue} /></PanelBoundary> : null}
      {bankSheet && ready ? <PanelBoundary panel="bank" key={`bank:${bankSheet.tab ?? ""}:${openSeq(bankSheet)}`}><BankSheet tab={bankSheet.tab} onClose={closeBank} /></PanelBoundary> : null}
      {/* last, so it sits over the goal editor, the Bank and a side panel's own sheet (an in-tray item) */}
      {linkSheet && ready ? <PanelBoundary panel={`sheet-${linkSheet.kind}`} key={`sheet:${linkSheet.kind}:${linkSheet.id}`}><LinkSheet sheet={linkSheet} /></PanelBoundary> : null}
      {/* toasts last, over every sheet and overlay (z-index 50 in styles.css) */}
      <Toasts />
      {isMock ? <div className="mock-badge" title="VITE_MOCK=1: in-memory fake server">mock</div> : null}
    </div>
  );
}

function Login({ error, onDone, onCancel }: { error?: string; onDone: () => void; onCancel?: () => void }) {
  const [t, setT] = useState("");
  return (
    <div className="login">
      <form onSubmit={(e) => { e.preventDefault(); if (t.trim()) { tokenStore.set(t.trim()); onDone(); } }}>
        <h1>Muster Town</h1>
        <p>Paste your access token. The server prints the admin token at startup and writes it to <code>data/admin-token</code>.</p>
        {error ? <div className="error-line">{error}</div> : null}
        <input autoFocus type="password" value={t} onChange={(e) => setT(e.target.value)} placeholder="Token" />
        <button className="btn primary" disabled={!t.trim()}>Enter town</button>
        {onCancel ? <button type="button" className="btn" onClick={onCancel}>Back to town (guest)</button> : null}
      </form>
    </div>
  );
}
