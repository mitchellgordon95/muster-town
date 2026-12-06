/** Small shared UI pieces for panels. */
import { useCallback, useEffect, useRef, useState, type InputHTMLAttributes, type ReactNode } from "react";
import { store } from "../state";
import { api } from "../api";

export function timeAgo(iso: string | null | undefined): string {
  if (!iso) return "never";
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 45) return "just now";
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
}
export function clock(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}
/** "10-29 14:02": a feed line's stamp, dated so events days apart don't read as one day (goal History). */
export function dayClock(iso: string): string {
  const d = new Date(iso);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${two(d.getMonth() + 1)}-${two(d.getDate())} ${clock(iso)}`;
}
import { ADJ, ADJ_HINT } from "../format";
export { ADJ, ADJ_HINT, breakdownTitle, fmtTokens, fromMillions,  } from "../format";
export const usd = (n: number) => `$${n.toFixed(2)}`;

export function Pill({ tone, children, title }: { tone?: string; children: ReactNode; title?: string }) {
  return <span className={`pill ${tone ?? ""}`} title={title}>{children}</span>;
}
export function StatusPill({ status }: { status: string }) {
  return <Pill tone={`st-${status}`}>{status.replace(/-/g, " ")}</Pill>;
}

export function Tabs({ tabs, active, onChange }: { tabs: { id: string; label: ReactNode }[]; active: string; onChange: (id: string) => void }) {
  return (
    <nav className="tabs" role="tablist">
      {tabs.map((t) => (
        <button key={t.id} role="tab" aria-selected={t.id === active} className={t.id === active ? "active" : ""} onClick={() => onChange(t.id)}>{t.label}</button>
      ))}
    </nav>
  );
}

/** A button that runs an async action, disables itself meanwhile, and toasts failures. */
export function Act({ run, children, tone, disabled, title, small, className }: { run: () => Promise<unknown>; children: ReactNode; tone?: "ok" | "warn" | "bad" | "primary"; disabled?: boolean; title?: string; small?: boolean; className?: string }) {
  const [busy, setBusy] = useState(false);
  return (
    <button type="button" className={`btn ${tone ?? ""} ${small ? "sm" : ""} ${className ?? ""}`} disabled={disabled || busy} title={title}
      onClick={async () => {
        setBusy(true);
        try { await run(); } catch (e) { store.toast((e as Error).message || "Request failed", "bad"); } finally { setBusy(false); }
      }}>
      {busy ? <span className="spin" /> : null}{children}
    </button>
  );
}

/** Fetch on mount and whenever deps change; `reload` refetches. */
export function useLoad<T>(fn: () => Promise<T>, deps: unknown[]): { data: T | null; error: string | null; loading: boolean; reload: () => void } {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [n, setN] = useState(0);
  const fnRef = useRef(fn);
  fnRef.current = fn;
  useEffect(() => {
    let live = true;
    setLoading(true);
    fnRef.current().then((d) => { if (live) { setData(d); setError(null); } }, (e: Error) => { if (live) setError(e.message); }).finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, n]);
  const reload = useCallback(() => setN((x) => x + 1), []);
  return { data, error, loading, reload };
}

export function Empty({ children }: { children: ReactNode }) { return <div className="empty">{children}</div>; }
export function Loading() { return <div className="empty"><span className="spin" /> Loading…</div>; }
export function ErrorLine({ error }: { error: string | null }) { return error ? <div className="error-line">{error}</div> : null; }
export function Section({ title, right, children, id }: { title: ReactNode; right?: ReactNode; children: ReactNode; id?: string }) {
  return (
    <section className="section" id={id}>
      <header><h3>{title}</h3>{right}</header>
      {children}
    </section>
  );
}
/**
 * A section's sum checks folded into one line (gr_upr4fteq0t, kr_qb03kauhh7): "✓ N checks pass" that opens to the checks
 * written out (`children`, each its own ✓ or ✗ line). `checks` are the same checks' results (null = not sent); when any
 * fails the line reads "✗ M of N checks fail" and starts open, so a gap is never hidden.
 */
export function CheckFold({ checks, className, children }: { checks: ({ ok: boolean } | null | undefined | false)[]; className?: string; children: ReactNode }) {
  const list = checks.filter((c): c is { ok: boolean } => !!c);
  if (!list.length) return null;
  const bad = list.filter((c) => !c.ok).length;
  const head = bad
    ? `✗ ${bad} of ${list.length} check${list.length === 1 ? "" : "s"} fail${bad === 1 ? "s" : ""}`
    : `✓ ${list.length === 1 ? "1 check passes" : `${list.length} checks pass`}`;
  return (
    <details className={["check-fold", className].filter(Boolean).join(" ")} open={bad > 0}>
      <summary className={bad ? "error-line" : "finance-check ok"} title="The server checked that this section's numbers add up; open for the sums">{head}</summary>
      {children}
    </details>
  );
}
export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return <label className="field"><span>{label}</span>{children}{hint ? <small>{hint}</small> : null}</label>;
}
/**
 * A token count typed in millions, the unit shown beside the box. `value` is the text as typed ("2.5"); the form keeps
 * it as a string and converts once, with fromMillions(), when it submits (NaN or 0 → not ready). The unit is adjusted output tokens (Bank step 3).
 */
export function MTokensInput({ value, onChange, placeholder, min = 0, ariaLabel }: { value: string; onChange: (text: string) => void; placeholder?: string; min?: number; ariaLabel?: string }) {
  return (
    <div className="unit-input">
      <input type="number" min={min} step="any" inputMode="decimal" value={value} placeholder={placeholder} aria-label={ariaLabel} onChange={(e) => onChange(e.target.value)} />
      <span className="unit" title={ADJ_HINT}>M {ADJ}</span>
    </div>
  );
}
/**
 * A whole-number box that can be emptied while typing: the text is a draft, `onChange` gets each valid number
 * (clamped to min..max), and leaving the box shows `value` again.
 */
export function NumberInput({ value, onChange, min, max, ...rest }: { value: number; onChange: (n: number) => void; min?: number; max?: number } & Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "onChange" | "min" | "max" | "type">) {
  const [text, setText] = useState<string | null>(null);
  return <input {...rest} type="number" min={min} max={max} value={text ?? String(value)}
    onChange={(e) => {
      setText(e.target.value);
      const n = Math.round(Number(e.target.value));
      if (e.target.value.trim() !== "" && Number.isFinite(n)) onChange(Math.min(max ?? Infinity, Math.max(min ?? -Infinity, n)));
    }}
    onBlur={(e) => { setText(null); rest.onBlur?.(e); }} />;
}
export function KV({ items }: { items: [string, ReactNode][] }) {
  return <dl className="kv">{items.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>;
}

export function nameOf(id: string | null | undefined): string {
  if (!id) return "unknown";
  const s = store.state;
  if (s.agents[id]) return s.agents[id].name;
  if (s.me?.user.id === id) return s.me.user.name;
  const known = store.names.get(id);
  if (known) return known;
  // a user id (a 1:1's human, a doc's human author): its avatar in the snapshot carries the name
  if (id.startsWith("us_")) {
    const avatar = Object.values(s.agents).find((a) => a.kind === "human" && a.ownerUserId === id);
    if (avatar) return avatar.name;
  }
  // dismissed/banned agents and retired forks aren't in the snapshot; GET /api/agents/:id still answers for them
  if (id.startsWith("ag_")) void lookUpName(id);
  return id;
}
const lookups = new Map<string, Promise<void>>();
function lookUpName(id: string): Promise<void> {
  let p = lookups.get(id);
  if (!p) {
    p = api().agent(id).then((d) => { store.names.set(id, d.agent.name); store.set({ rev: store.state.rev + 1 }); }, () => undefined);
    lookups.set(id, p);
  }
  return p;
}

/**
 * `nameOf` for a component that doesn't re-render on `rev` (a doc's byline): when the name isn't known yet it waits for
 * the lazy agent lookup and re-renders with the name, so a retired fork's doc never stays "by ag_…".
 */
export function useNameOf(id: string | null | undefined): string {
  const [, bump] = useState(0);
  const name = nameOf(id);
  useEffect(() => {
    if (!id || name !== id || !id.startsWith("ag_")) return;
    let live = true;
    void lookUpName(id).then(() => { if (live && store.names.has(id)) bump((n) => n + 1); });
    return () => { live = false; };
  }, [id, name]);
  return name;
}
