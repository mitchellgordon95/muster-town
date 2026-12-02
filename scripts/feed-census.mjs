#!/usr/bin/env node
/**
 * Feed census (grant gr_p875127exg: kr_ryu9sizwu0, kr_r37vp7ituy, kr_4bdboaw1xr): of a live town's newest notices
 * (GET /api/notices, the feed with no filter), how many
 *   - carry no ref the feed can open (every ref is a muted id: a message, a thread entry, a person…),
 *   - are gates whose title does not start with their grant's name,
 *   - are shipped notices titled "Done: <task>" (a request's close, read as its task instead of its outcome),
 *   - are shipped notices of a grant whose closed-loop card is in the same feed (they repeat it).
 *
 *   node scripts/feed-census.mjs [https://muster.town] [--limit=100] [--examples=3]
 *
 * Exit code 0 always: it measures, it doesn't gate.
 */
import { grantName } from "../packages/schema/src/grant-title.ts";

const args = process.argv.slice(2);
const flag = (name, dflt) => { const a = args.find((x) => x.startsWith(`--${name}`)); return a === undefined ? dflt : a.includes("=") ? a.split("=")[1] : true; };
const base = (args.find((a) => !a.startsWith("--")) ?? "https://muster.town").replace(/\/+$/, "");
const limit = Math.min(200, Number(flag("limit", 100)));
const examples = Number(flag("examples", 3));

/** Ids the feed draws muted (packages/web/src/panels/Markdown.tsx MUTED_WHAT, less the owned sc_ and gp_ that open their owner). */
const MUTED = new Set(["en", "ms", "us", "ob", "rs", "nt", "cr"]);
const opens = (id) => !MUTED.has(id.slice(0, 2));
const grantOf = (n) => n.refs.find((r) => r.startsWith("gr_"));

const get = async (path) => { const r = await fetch(`${base}${path}`); if (!r.ok) throw new Error(`${path}: HTTP ${r.status}`); return r.json(); };
const { notices } = await get(`/api/notices?limit=${limit}`);

const names = new Map();
for (const id of new Set(notices.filter((n) => n.kind === "gate").map(grantOf).filter(Boolean))) {
  try { names.set(id, grantName((await get(`/api/grants/${id}`)).grant)); } catch { /* unknown grant: counts as unnamed */ }
}
const looped = new Set(notices.filter((n) => n.kind === "closed-loop").map(grantOf).filter(Boolean));

const rows = [
  ["notices without a link", notices.filter((n) => !n.refs.some(opens))],
  ["gate titles without a grant name", notices.filter((n) => n.kind === "gate" && !(names.has(grantOf(n)) && n.title.startsWith(`${names.get(grantOf(n))}:`)))],
  ["'Done:' task titles", notices.filter((n) => n.kind === "shipped" && n.title.startsWith("Done: "))],
  ["shipped notices repeated outside their closed-loop", notices.filter((n) => n.kind === "shipped" && looped.has(grantOf(n)))],
];
const kinds = {};
for (const n of notices) kinds[n.kind] = (kinds[n.kind] ?? 0) + 1;
console.log(`${base}: ${notices.length} notices (${Object.entries(kinds).map(([k, c]) => `${k} ${c}`).join(", ")})`);
for (const [what, list] of rows) {
  console.log(`${String(list.length).padStart(4)}  ${what}`);
  for (const n of list.slice(0, examples)) console.log(`        ${n.id} ${n.kind}: ${n.title.slice(0, 100)}`);
}
