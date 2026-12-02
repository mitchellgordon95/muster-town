/**
 * UX research mode (grant gr_00h0bqmpiv step 1). `ResearchBar`: the research guest's bar at the top of the HUD while their
 * session runs, with Stop (the consent screen promises it). `ResearchLinks`: the Town Hall stats stand's section where an
 * admin makes a one-use friend link and sees each session's state. The server is the gate (packages/server/src/research.ts).
 * Step 2: `GuideChat`, the guide the friend types to under the research bar (each question goes with a short description of
 * what is on their screen, `screenText`, and the help sign of the building they are in); the admin's list opens each
 * session's transcript with times.
 */
import { useEffect, useRef, useState } from "react";
import type { AuthMe } from "@muster-town/schema";
import { api, type GuideLine } from "./api";
import { store } from "./state";
import { helpCard } from "./panels/helpCard";
import { Act, ErrorLine, Loading, Section, timeAgo, useLoad } from "./panels/ui";

export function ResearchBar({ me }: { me: AuthMe }) {
  const rs = me.researchSession;
  if (!rs || (rs.status !== "consented" && rs.status !== "ended")) return null;
  if (rs.status === "ended") return <div className="hud-block research-bar ended" role="status">Research session stopped. Nothing more is recorded. Thank you.</div>;
  return (
    <div className="hud-block research-bar" role="status">
      <span><b>Research session</b> · recording this tab</span>
      <Act small tone="warn" run={async () => { await api().endResearch(); store.set({ me: await api().me() }); }}>Stop</Act>
    </div>
  );
}

/**
 * What the friend has on screen, in words for the guide: where their body is, the panel and sheet open, the help sign of
 * the building they are in (helpCard.ts, as a guest who is not let in sees it) and the town's buildings.
 */
function screenText(): string {
  const s = store.state;
  const avatar = s.me?.avatarAgentId ? s.agents[s.me.avatarAgentId] : undefined;
  const name = (kind: string, id?: string) => !id ? "" : kind === "agent" ? s.agents[id]?.name ?? id
    : s.buildings.find((b) => b.id === id)?.name ?? s.docs[id]?.title ?? id;
  const here = s.buildings.find((b) => b.id === avatar?.buildingId);
  const out = [`Where they stand: ${here ? `inside ${here.name}${here.kind === "town-hall" ? " (the Town Hall)" : ""}` : "outside, in the town square"}.`];
  out.push(`Side panel open: ${s.panel ? `${s.panel.kind}${s.panel.id || s.panel.docId ? ` "${name(s.panel.kind, s.panel.docId ?? s.panel.id)}"` : ""}${s.panel.tab ? `, tab ${s.panel.tab}` : ""}` : "none, they see the map"}.`);
  if (s.sheet) out.push(`Sheet open over the map: ${s.sheet.kind} "${name(s.sheet.kind, s.sheet.id)}".`);
  if (here) {
    const card = helpCard(here, s.places, s.agents, "pending", { talk: false, flag: false, touch: false });
    out.push(`The help sign of ${card.title}: its goal is "${card.goal}".`, ...card.things.map((t) => `- ${t.name}: ${t.line}`), ...card.todo.map((t) => `- To do: ${t}`));
  }
  out.push(`Buildings in town: ${s.buildings.map((b) => b.name).join(", ")}.`);
  return out.join("\n").slice(0, 2400);
}

const WHO: Record<GuideLine["speaker"], string> = { friend: "You", guide: "Guide", note: "Note" };

/** The guide the friend types to while the session runs: their chat so far, a box and Ask. Every line is in the transcript. */
export function GuideChat({ me }: { me: AuthMe }) {
  const running = me.researchSession?.status === "consented";
  const [lines, setLines] = useState<GuideLine[]>([]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => { if (running) void api().guideChat().then(setLines).catch(() => undefined); }, [running]);
  useEffect(() => { end.current?.scrollIntoView({ block: "nearest" }); }, [lines.length, busy]);
  if (!running) return null;
  const ask = async () => {
    const q = text.trim();
    if (!q || busy) return;
    setBusy(true);
    setLines((l) => [...l, { at: new Date().toISOString(), speaker: "friend", text: q }]);
    setText("");
    try {
      const got = await api().askGuide(q, screenText());
      setLines((l) => [...l.slice(0, -1), ...got]);
    } catch (e) {
      setLines((l) => [...l, { at: new Date().toISOString(), speaker: "note", text: (e as Error).message || "The guide could not answer." }]);
    } finally { setBusy(false); }
  };
  return (
    <div className="hud-block guide-chat" aria-label="Guide">
      <div className="guide-head"><b>Guide</b> <span className="muted">Ask anything, or say what is confusing.</span></div>
      <div className="guide-lines" role="log" aria-live="polite">
        {lines.length ? lines.map((l, i) => <div key={i} className={`guide-line ${l.speaker}`}><b>{WHO[l.speaker]}</b> {l.text}</div>)
          : <div className="muted">For example: "What is the hydrant?"</div>}
        {busy ? <div className="guide-line guide muted">Guide is thinking…</div> : null}
        <div ref={end} />
      </div>
      <form className="guide-form" onSubmit={(e) => { e.preventDefault(); void ask(); }}>
        <input value={text} maxLength={1000} placeholder="Type to the guide" aria-label="Type to the guide" onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.stopPropagation()} />
        <button type="submit" className="btn primary sm" disabled={busy || !text.trim()}>Ask</button>
      </form>
    </div>
  );
}

/** An admin opens one session's transcript: each line with its time (UTC, the server's clock) and what the friend had open. */
function Transcript({ id }: { id: string }) {
  const t = useLoad(() => api().researchTranscript(id), [id]);
  if (t.loading && !t.data) return <Loading />;
  if (t.error) return <ErrorLine error={t.error} />;
  if (!t.data?.length) return <div className="muted">No lines yet.</div>;
  return (
    <div className="guide-lines transcript">
      {t.data.map((l, i) => (
        <div key={i} className={`guide-line ${l.speaker}`} title={l.screen ?? undefined}>
          <span className="muted" title={l.at}>{new Date(l.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}</span> <b>{l.speaker === "friend" ? "Friend" : WHO[l.speaker]}</b> {l.text}
        </div>
      ))}
    </div>
  );
}

const STATE: Record<string, string> = { invited: "not answered", consented: "agreed, running", declined: "declined", ended: "stopped" };

export function ResearchLinks() {
  const list = useLoad(() => api().researchSessions(), []);
  const [name, setName] = useState("");
  const [made, setMade] = useState<{ url: string; friendName: string } | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  return (
    <Section title="Research links" right={list.data ? <span className="muted">{list.data.length}</span> : null}>
      <div className="muted">A link for one friend to try the town as a guest while it is recorded. It opens once, in one browser, within 48 hours. The friend sees a consent screen first.</div>
      <div><button type="button" className="btn sm" onClick={() => store.open({ kind: "research" })}>Open the research page</button> <span className="muted">to replay a session beside its transcript.</span></div>
      <div className="research-form">
        <input value={name} maxLength={60} placeholder="Friend's first name (shown in the town)" aria-label="Friend's first name" onChange={(e) => setName(e.target.value)} />
        <Act tone="primary" disabled={!name.trim()} run={async () => {
          const r = await api().makeResearchLink(name.trim());
          setMade({ url: r.url, friendName: r.session.friendName });
          setName("");
          list.reload();
        }}>Make link</Act>
      </div>
      {made ? (
        <div className="research-form">
          <div>Send this link to {made.friendName}. It is shown only now.</div>
          <input readOnly value={made.url} aria-label="Research link" onFocus={(e) => e.currentTarget.select()} />
          <Act small run={async () => { await navigator.clipboard.writeText(made.url); }}>Copy</Act>
        </div>
      ) : null}
      <ErrorLine error={list.error} />
      {list.loading && !list.data ? <Loading /> : list.data?.length ? (
        <div className="stats-scroll"><table className="table stats-table">
          <thead><tr><th>Friend</th><th>Made</th><th>State</th><th>Opened</th><th /></tr></thead>
          <tbody>{list.data.map((s) => (
            <tr key={s.id}><td>{s.friendName}</td><td>{timeAgo(s.createdAt)}</td><td>{STATE[s.status] ?? s.status}</td><td>{s.openedAt ? timeAgo(s.openedAt) : Date.parse(s.expiresAt) < Date.now() ? "expired" : "not yet"}</td>
              <td>{s.consentedAt ? <button type="button" className="btn sm" onClick={() => setOpen(open === s.id ? null : s.id)}>{open === s.id ? "Hide" : "Transcript"}</button> : null}</td></tr>
          ))}</tbody>
        </table></div>
      ) : null}
      {open ? (
        <div>
          <div className="muted">Transcript of {list.data?.find((s) => s.id === open)?.friendName ?? open}, times in your clock (hover a time for UTC). Hover a line to see what was on their screen.</div>
          <Transcript id={open} />
        </div>
      ) : null}
    </Section>
  );
}
