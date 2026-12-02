/**
 * UX research mode (grant gr_00h0bqmpiv step 1). `ResearchBar`: the research guest's bar at the top of the HUD while their
 * session runs, with Stop (the consent screen promises it). `ResearchLinks`: the Town Hall stats stand's section where an
 * admin makes a one-use friend link and sees each session's state. The server is the gate (packages/server/src/research.ts).
 */
import { useState } from "react";
import type { AuthMe } from "@muster-town/schema";
import { api } from "./api";
import { store } from "./state";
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

const STATE: Record<string, string> = { invited: "not answered", consented: "agreed, running", declined: "declined", ended: "stopped" };

export function ResearchLinks() {
  const list = useLoad(() => api().researchSessions(), []);
  const [name, setName] = useState("");
  const [made, setMade] = useState<{ url: string; friendName: string } | null>(null);
  return (
    <Section title="Research links" right={list.data ? <span className="muted">{list.data.length}</span> : null}>
      <div className="muted">A link for one friend to try the town as a guest while it is recorded. It opens once, in one browser, within 48 hours. The friend sees a consent screen first.</div>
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
          <thead><tr><th>Friend</th><th>Made</th><th>State</th><th>Opened</th></tr></thead>
          <tbody>{list.data.map((s) => (
            <tr key={s.id}><td>{s.friendName}</td><td>{timeAgo(s.createdAt)}</td><td>{STATE[s.status] ?? s.status}</td><td>{s.openedAt ? timeAgo(s.openedAt) : Date.parse(s.expiresAt) < Date.now() ? "expired" : "not yet"}</td></tr>
          ))}</tbody>
        </table></div>
      ) : null}
    </Section>
  );
}
