/**
 * Small pure helpers every package shares (grant gr_g68zwvw3q1): one copy each, so a fix reaches every caller.
 * Import them from "@muster-town/schema" instead of writing a local copy. No clock, no world, no randomness.
 */

export const MIN_MS = 60_000;
export const HOUR_MS = 3_600_000;
export const DAY_MS = 86_400_000;

/** Whitespace collapsed to single spaces and trimmed, cut to `max` characters with an ellipsis. */
export const oneLine = (s: string, max = 140): string => {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};

/** `s` cut to `n` characters with an ellipsis (whitespace kept as it is; see `oneLine` to collapse it). */
export const clip = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** `x` rounded to `places` decimals. */
export const round = (x: number, places: number): number => { const f = 10 ** places; return Math.round(x * f) / f; };

/** The median of `xs` (null when empty), rounded to `places` decimals when given. `xs` is not changed. */
export function median(xs: readonly number[], places?: number): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b), m = s.length >> 1;
  const v = s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
  return places === undefined ? v : round(v, places);
}

/** "12,345": a count with thousands separators (en-US). */
export const commas = (n: number): string => n.toLocaleString("en-US");

/** "1.25M", "12k", "950": a token count in short form. */
export const compact = (n: number): string =>
  n >= 1_000_000 ? `${(n / 1_000_000).toFixed(2).replace(/\.?0+$/, "")}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n);

/** Text made safe for HTML text and attribute values (& < > " ' escaped). */
export const esc = (s: string): string =>
  s.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!);

/** `s` with every regular-expression metacharacter escaped, for `new RegExp`. */
export const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** A promise that resolves after `ms` milliseconds. */
export const sleep = (ms: number): Promise<void> => new Promise<void>((r) => setTimeout(r, ms));

/** The first non-empty line of `s`, trimmed and cut to `n` characters (see core `firstLine` for markdown). */
export const firstLineOf = (s: string, n: number): string => clip(s.split("\n").map((l) => l.trim()).find(Boolean) ?? "", n);
