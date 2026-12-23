/**
 * The research page (grant gr_oi1nj61b6t step 2, design dc_yh5nowmqhp decision 3), a sheet over the map at `#/research`.
 * Admins only: the server sends recordings to admins alone (routes/research-recordings.ts); anyone else sees one line.
 *
 * - `#/research`: the sessions, newest first: friend, date, length, size, whether a transcript exists.
 * - `#/research/<rx id>`: the replay on the left (rrweb's Replayer, the map snapshot painted over the map's box) and the
 *   transcript on the right. One timeline under the replay: play/pause, 1×/2×/4×, a marker for each step of the action
 *   trail. Playing highlights the current line; clicking a line or a marker seeks the replay there.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, type GuideLine, type ResearchEventsPage, type ResearchRecording, type ResearchSessionAdmin } from "../api";
import { store, useTown } from "../state";
import { Sheet } from "../panels/Sheet";
import { ErrorLine, Loading, timeAgo, useLoad } from "../panels/ui";
import { clock, fitScale, indexAt, mapAt, megabytes, placeLines, seekOffset, splitRecording, type RecEvent } from "./replay";
import type { Player } from "./player";

const close = () => store.open(null);

export function ResearchSheet({ id }: { id?: string }) {
  const admin = useTown((s) => !!s.me?.isAdmin);
  if (!admin) {
    return <Sheet label="Research sessions" title="Research sessions" onClose={close} maxWidth={640}>
      <div className="empty">Only an admin can see research sessions.</div>
    </Sheet>;
  }
  return id ? <ReplaySheet id={id} /> : <SessionList />;
}

interface Row { id: string; friend: string; at: string; lengthMs: number | null; bytes: number | null; lines: number | null; recorded: boolean; status: string }

/** Sessions and recordings, joined by id, newest first: a session with no recording still shows (not recorded). */
function rows(sessions: ResearchSessionAdmin[], recs: ResearchRecording[], lines: Record<string, number>): Row[] {
  const byId = new Map(recs.map((r) => [r.rsId, r]));
  const out: Row[] = sessions.filter((s) => s.consentedAt || byId.has(s.id)).map((s) => {
    const r = byId.get(s.id);
    byId.delete(s.id);
    return { id: s.id, friend: s.friendName, at: r?.startedAt ?? s.consentedAt ?? s.createdAt, lengthMs: r ? Date.parse(r.lastAt) - Date.parse(r.startedAt) : null, bytes: r?.bytes ?? null, lines: lines[s.id] ?? null, recorded: !!r, status: s.status };
  });
  for (const r of byId.values()) out.push({ id: r.rsId, friend: r.userName ?? "Unknown", at: r.startedAt, lengthMs: Date.parse(r.lastAt) - Date.parse(r.startedAt), bytes: r.bytes, lines: lines[r.rsId] ?? null, recorded: true, status: "" });
  return out.sort((a, b) => b.at.localeCompare(a.at));
}

function SessionList() {
  const data = useLoad(async () => {
    const [sessions, recs] = await Promise.all([api().researchSessions(), api().researchRecordings()]);
    const ids = [...new Set([...sessions.filter((s) => s.consentedAt).map((s) => s.id), ...recs.map((r) => r.rsId)])];
    const counts = await Promise.all(ids.map((id) => api().researchTranscript(id).then((t) => [id, t.length] as const, () => [id, 0] as const)));
    return rows(sessions, recs, Object.fromEntries(counts));
  }, []);
  const [delErr, setDelErr] = useState<string | null>(null);
  const remove = async (r: Row) => {
    if (!confirm(`Delete ${r.friend}'s recording? The replay is gone for good. The transcript stays.`)) return;
    setDelErr(null);
    try { await api().deleteResearchRecording(r.id); data.reload(); } catch (e) { setDelErr(e instanceof Error ? e.message : String(e)); }
  };
  return (
    <Sheet label="Research sessions" title="Research sessions" sub="Friends who tried the town while it was recorded. Only admins see this page. Recordings are deleted 30 days after they start." onClose={close} maxWidth={900}
      status={<ErrorLine error={data.error ?? delErr} />}>
      {data.loading && !data.data ? <Loading /> : !data.data?.length ? <div className="empty">No research sessions yet. Make a friend link on the Town Hall stats stand.</div> : (
        <table className="table research-list">
          <thead><tr><th>Friend</th><th>Date</th><th>Length</th><th>Size</th><th>Transcript</th><th /></tr></thead>
          <tbody>{data.data.map((r) => (
            <tr key={r.id}>
              <td>{r.friend}</td>
              <td title={r.at}>{new Date(r.at).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })} <span className="muted">({timeAgo(r.at)})</span></td>
              <td>{r.lengthMs !== null ? clock(r.lengthMs) : "–"}</td>
              <td>{r.bytes !== null ? megabytes(r.bytes) : "–"}</td>
              <td>{r.lines ? `yes, ${r.lines} lines` : "no"}</td>
              <td>{r.recorded ? <span className="research-acts">
                <button type="button" className="btn sm primary" onClick={() => store.open({ kind: "research", id: r.id })}>Replay</button>
                <button type="button" className="btn sm bad" aria-label={`Delete ${r.friend}'s recording`} onClick={() => void remove(r)}>Delete</button>
              </span> : <span className="muted">not recorded</span>}</td>
            </tr>
          ))}</tbody>
        </table>
      )}
    </Sheet>
  );
}

/** Every page of a recording's events (20 chunks a call). */
async function allEvents(id: string): Promise<{ meta: ResearchRecording; events: RecEvent[] }> {
  let page: ResearchEventsPage = await api().researchEvents(id, 0);
  const events: RecEvent[] = [...page.events];
  while (page.next !== null) {
    page = await api().researchEvents(id, page.next);
    events.push(...page.events);
  }
  return { meta: page.meta, events };
}

const SPEEDS = [1, 2, 4];
const WHO: Record<GuideLine["speaker"], string> = { friend: "Friend", guide: "Guide", note: "Note", task: "Task", answer: "Closing answer" };

function ReplaySheet({ id }: { id: string }) {
  const data = useLoad(async () => {
    const [rec, transcript] = await Promise.all([allEvents(id), api().researchTranscript(id).catch(() => [] as GuideLine[])]);
    return { ...rec, transcript };
  }, [id]);
  const split = useMemo(() => data.data ? splitRecording(data.data.events) : null, [data.data]);
  const placed = useMemo(() => data.data ? placeLines(data.data.transcript, data.data.meta.startedAt) : [], [data.data]);
  const stage = useRef<HTMLDivElement>(null);
  const player = useRef<Player | null>(null);
  const [now, setNow] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [err, setErr] = useState<string | null>(null);
  const t0 = split?.t0 ?? 0;
  const end = split?.end ?? 0;

  const fit = useCallback(() => {
    const p = player.current, el = stage.current;
    if (!p || !el) return;
    const stageBox = { w: el.clientWidth, h: el.clientHeight };
    p.fit(fitScale(p.view(), stageBox), stageBox);
  }, []);

  // the Replayer, built once the events are in
  useEffect(() => {
    if (!split || !stage.current || !split.dom.length) return;
    let live = true;
    const root = stage.current;
    import("./player").then(({ createPlayer }) => {
      if (!live) return;
      player.current = createPlayer(root, split.dom, () => setPlaying(false), fit);
      player.current.map(mapAt(split.maps, t0));
      fit();
    }, (e: Error) => setErr(`The replayer did not load: ${e.message}`));
    const ro = new ResizeObserver(fit);
    ro.observe(root);
    return () => { live = false; ro.disconnect(); player.current?.destroy(); player.current = null; root.replaceChildren(); };
  }, [split, t0, fit]);

  // while playing: follow the replay's clock, the map snapshot with it
  useEffect(() => {
    if (!playing || !split) return;
    const tick = setInterval(() => {
      const p = player.current;
      if (!p) return;
      const t = t0 + p.time();
      setNow(t);
      p.map(mapAt(split.maps, t));
    }, 100);
    return () => clearInterval(tick);
  }, [playing, split, t0]);

  const seek = useCallback((t: number) => {
    const p = player.current;
    if (!p || !split) return;
    const off = seekOffset(t, t0, end);
    if (playing) p.play(off); else p.pause(off);
    setNow(t0 + off);
    p.map(mapAt(split.maps, t0 + off));
  }, [playing, split, t0, end]);
  const toggle = () => {
    const p = player.current;
    if (!p) return;
    if (playing) { p.pause(); setPlaying(false); return; }
    p.play(seekOffset(now >= end ? t0 : now, t0, end));
    setPlaying(true);
  };

  const current = indexAt(placed, now);
  const lineRefs = useRef<(HTMLButtonElement | null)[]>([]);
  useEffect(() => { if (playing && current >= 0) lineRefs.current[current]?.scrollIntoView({ block: "nearest" }); }, [current, playing]);

  const friend = data.data?.meta.userName ?? "the friend";
  const span = Math.max(1, end);
  return (
    <Sheet label="Research replay" title={`Research session: ${friend}`} className="research-sheet" maxWidth={1600}
      sub={data.data ? `${new Date(data.data.meta.startedAt).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })} · ${clock(end)} · ${megabytes(data.data.meta.bytes)}` : "Loading the recording…"}
      actions={<button type="button" className="btn sm" onClick={() => store.open({ kind: "research" })}>All sessions</button>}
      onClose={close} status={<ErrorLine error={data.error ?? err} />}
      sideKey="research-transcript" sideShare={30} sideLabel="Transcript" dividerLabel="Resize the transcript"
      mainClass="research-main" mainLabel="Replay"
      side={
        <div className="research-transcript" role="list" aria-label="Transcript">
          {!data.data ? null : placed.length ? placed.map((p, i) => (
            <button type="button" role="listitem" key={i} ref={(el) => { lineRefs.current[i] = el; }} className={`research-line ${p.line.speaker}${i === current ? " current" : ""}`}
              aria-current={i === current ? "true" : undefined} title={p.line.screen ?? undefined} onClick={() => seek(p.t)}>
              <span className="research-time">{clock(p.t)}</span> <b>{WHO[p.line.speaker]}</b> {p.line.text}
            </button>
          )) : <div className="muted">No transcript for this session.</div>}
        </div>
      }>
      {data.loading && !data.data ? <Loading /> : null}
      {split && !split.dom.length ? <div className="empty">This recording has no page events.</div> : null}
      <div className="research-stage" ref={stage} />
      {split ? (
        <div className="research-timeline">
          <button type="button" className="btn sm primary" onClick={toggle} aria-label={playing ? "Pause" : "Play"}>{playing ? "Pause" : "Play"}</button>
          <span className="research-time" aria-label="Time">{clock(now)} / {clock(end)}</span>
          <div className="research-track">
            <input type="range" min={0} max={span} step={100} value={Math.min(now, span)} aria-label="Seek" onChange={(e) => seek(Number(e.target.value))} />
            {split.markers.map((m, i) => (
              <button type="button" key={i} className={`research-marker ${m.kind}`} style={{ left: `${(m.t / span) * 100}%` }} title={`${clock(m.t)} ${m.label}`} aria-label={`${clock(m.t)} ${m.label}`} onClick={() => seek(m.t)} />
            ))}
          </div>
          <span className="research-speeds" role="group" aria-label="Speed">
            {SPEEDS.map((s) => <button type="button" key={s} className={`btn sm${s === speed ? " on" : ""}`} aria-pressed={s === speed} onClick={() => { setSpeed(s); player.current?.speed(s); }}>{s}×</button>)}
          </span>
        </div>
      ) : null}
      {split?.markers.length ? <div className="muted research-legend"><i className="route" /> opened a page <i className="press" /> pressed a button <i className="send" /> sent a message. Click a marker or a transcript line to jump there.</div> : null}
    </Sheet>
  );
}
