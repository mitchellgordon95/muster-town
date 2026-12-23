// The Bank as plain HTML (grant gr_8wozhlzxma step 1): `<webBase>bank` serves the client's index.html with the Bank's
// numbers inside its empty #root, so a search engine or an AI assistant that runs no JavaScript reads a collective's
// finances in one fetch: credited, used, expired, left and overdrawn with the sum identity and its check, the 30-day
// cash cost, the latest credits, spend by building over 30 days, the latest closed grants with what they shipped, the
// free tokens, and links to the CSV ledgers and the interactive Bank (`#/bank`, which the client opens when it boots).
// One snapshot of the finance reads (the same ones GET /api/finance, /sources and /bought answer from) is kept for at
// most 10 minutes (`bankPageCache`), so a crawler's fetches never recompute the ledger.
// Pure core (bankSnapshot from the reads, bankHtml, bankPageCache), app.ts and share.ts wire it.
import type { FinanceBought, FinanceCash, FinanceSources, FinanceSummary, CashCheck, FinanceDaily } from "@muster-town/core";
import { commas, esc } from "@muster-town/schema";

/** How long one snapshot answers the page: at most 10 minutes old (kr_eij9i3zv0r). */
export const BANK_PAGE_TTL_MS = 10 * 60_000;
/** How many credits and closed grants the page lists. */
export const BANK_PAGE_ROWS = 10;
/** How far back the closed grants are read (/api/finance/bought?days=365), so a quiet month still lists ten. */
const BOUGHT_DAYS = 365;

export interface BankPageSnapshot {
  /** when the finance reads were taken (/api/finance `at`) */
  at: string;
  headline: Pick<FinanceSummary, "total" | "credited" | "donated" | "used" | "expired" | "left" | "overdrawn" | "sumCheck">;
  cash: Pick<FinanceCash, "windowDays" | "plans" | "apiKeys" | "hosting" | "total" | "listUsd" | "perDollar" | "hosted"> & { check: CashCheck };
  /** the newest credits first, at most BANK_PAGE_ROWS */
  credits: { at: string; label: string; source: string | null; tokens: number; expiresAt: string | null }[];
  /** Bank used by building over the 30 UTC days of /api/finance `daily`, largest first */
  buildings: { from: string; to: string; rows: { id: string; name: string; tokens: number }[]; total: number };
  /** the latest closed grants, most recently closed first, at most BANK_PAGE_ROWS */
  grants: { id: string; title: string; building: string | null; outcome: string | null; closedAt: string; tokens: number; grantTokens: number | null; shipped: string[] }[];
  /** the town-wide free tokens (/api/finance `free.freeTokens`); null when the town has none to say */
  free: number | null;
}

/** What the snapshot is read from: the shared finance reads (core finance-cache.ts), as the /api/finance routes call them. */
export interface BankReads {
  finance: () => FinanceSummary & { daily: FinanceDaily };
  cash: () => { cash: FinanceCash; cashCheck: CashCheck };
  sources: () => FinanceSources;
  bought: (days: number) => FinanceBought;
  /** world.bank.freeTokens (core free-tokens.ts); null when the town has none */
  free: () => { freeTokens: number } | null;
}

/** One snapshot of the Bank's finance reads, cut down to what the page shows. */
export function bankSnapshot(r: BankReads): BankPageSnapshot {
  const f = r.finance(), { cash, cashCheck } = r.cash(), sources = r.sources(), bought = r.bought(BOUGHT_DAYS), free = r.free();
  const credits = sources.inputs
    .flatMap((i) => i.credits.map((c) => ({ at: c.createdAt, label: i.label, source: i.source, tokens: c.tokens, expiresAt: c.expiresAt })))
    .sort((a, b) => b.at.localeCompare(a.at)).slice(0, BANK_PAGE_ROWS);
  const byBuilding = new Map<string, number>();
  for (const day of f.daily.rows) for (const [id, t] of Object.entries(day.byBuilding)) byBuilding.set(id, (byBuilding.get(id) ?? 0) + t);
  const names = new Map(f.daily.buildings.map((b) => [b.id, b.name]));
  const rows = [...byBuilding].filter(([, t]) => t > 0).map(([id, tokens]) => ({ id, name: names.get(id) ?? id, tokens })).sort((a, b) => b.tokens - a.tokens || a.name.localeCompare(b.name));
  return {
    at: f.at,
    headline: { total: f.total, credited: f.credited, donated: f.donated, used: f.used, expired: f.expired, left: f.left, overdrawn: f.overdrawn, sumCheck: f.sumCheck },
    cash: { windowDays: cash.windowDays, plans: cash.plans, apiKeys: cash.apiKeys, hosting: cash.hosting, total: cash.total, listUsd: cash.listUsd, perDollar: cash.perDollar, hosted: cash.hosted, check: cashCheck },
    credits,
    buildings: { from: f.daily.from, to: f.daily.to, rows, total: rows.reduce((s, b) => s + b.tokens, 0) },
    grants: bought.rows.slice(0, BANK_PAGE_ROWS).map((g) => ({ id: g.id, title: g.title, building: g.building, outcome: g.outcome, closedAt: g.closedAt, tokens: g.tokens, grantTokens: g.grantTokens, shipped: g.shipped.map((s) => s.title) })),
    free: free?.freeTokens ?? null,
  };
}

/**
 * The snapshot behind the page, built at most once per `ttlMs` (default 10 minutes): the first fetch after it goes stale
 * rebuilds it, every other fetch answers from it. `now` is the clock (tests move it).
 */
export function bankPageCache(build: () => BankPageSnapshot, ttlMs = BANK_PAGE_TTL_MS, now: () => number = Date.now): () => BankPageSnapshot {
  let held: { at: number; snap: BankPageSnapshot } | null = null;
  return () => {
    const t = now();
    if (!held || t - held.at >= ttlMs || t < held.at) held = { at: t, snap: build() };
    return held.snap;
  };
}

const tok = (n: number) => commas(Math.round(n));
const usd = (n: number) => `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const day = (iso: string | null) => (iso && !Number.isNaN(Date.parse(iso)) ? iso.slice(0, 10) : "");
/** "2026-12-23 20:58 UTC" */
const minute = (iso: string) => (Number.isNaN(Date.parse(iso)) ? iso : `${new Date(iso).toISOString().slice(0, 16).replace("T", " ")} UTC`);
const SOURCE_WORDS: Record<string, string> = { subscription: "subscription", "api-key": "API key" };

/** The description a link to the page unfurls with. */
export const BANK_PAGE_DESCRIPTION = "Where this collective's AI tokens came from, how many were used, expired and are left, what the work cost in dollars, and what it bought.";

/** The Bank as plain HTML for #root: every number from one snapshot, everything given escaped. */
export function bankHtml(s: BankPageSnapshot, o: { webBase: string; apiBase: string; townName: string }): string {
  const h = s.headline, c = s.cash, web = esc(o.webBase), api = esc(o.apiBase);
  const check = h.sumCheck.ok ? "The check passes: both sides are equal." : `The check fails: the sides differ by ${tok(h.sumCheck.diff)} tokens.`;
  const plans = c.hosted ? "" : `plans ${usd(c.plans)}, `;
  const perDollar = c.perDollar != null ? ` (${c.perDollar.toFixed(2)} dollars of work for each dollar paid)` : "";
  return `<main class="record">
<p><a href="${web}">${esc(o.townName)}</a> · the Bank</p>
<h1>The Bank: where the tokens came from and where they went</h1>
<p>As of <time datetime="${esc(s.at)}">${esc(minute(s.at))}</time>. Every figure is in adjusted tokens (output-token equivalents at Opus list price) unless it says dollars. This page is refreshed at most every 10 minutes.</p>
<h2>Tokens at a glance</h2>
<ul>
<li>Credited: ${tok(h.credited)} tokens</li>
<li>Donated to buildings: ${tok(h.donated)} tokens</li>
<li>Received in total: ${tok(h.total)} tokens</li>
<li>Used: ${tok(h.used)} tokens</li>
<li>Expired unused: ${tok(h.expired)} tokens</li>
<li>Left: ${tok(h.left)} tokens</li>
<li>Overdrawn: ${tok(h.overdrawn)} tokens</li>
</ul>
<p>Sum check: ${esc(h.sumCheck.identity)}. ${tok(h.used)} + ${tok(h.expired)} + ${tok(h.left)} = ${tok(h.total)} + ${tok(h.overdrawn)}. <strong>${check}</strong></p>
<h2>Cash cost, last ${c.windowDays} days</h2>
<p>${usd(c.total)} paid: ${plans}API keys ${usd(c.apiKeys)}, hosting ${usd(c.hosting)}. The same work at API list price: ${usd(c.listUsd)}${perDollar}. Check: ${esc(c.check.text)}${c.check.ok ? "" : " (fails)"}.</p>
${s.free != null ? `<h2>Free tokens</h2>\n<p>${tok(s.free)} tokens are free: left, less what is already promised to funded grants, retainers, exploration and open asks, and the reserve.</p>\n` : ""}<h2>Latest credits</h2>
${s.credits.length ? `<ul>\n${s.credits.map((k) => `<li>${day(k.at)}: ${tok(k.tokens)} tokens from ${esc(k.label || "a deleted input")}${k.source ? ` (${esc(SOURCE_WORDS[k.source] ?? k.source)})` : ""}${k.expiresAt ? `, expires ${day(k.expiresAt)}` : ""}</li>`).join("\n")}\n</ul>` : "<p>No credits yet.</p>"}
<h2>Spend by building, ${esc(s.buildings.from)} to ${esc(s.buildings.to)}</h2>
${s.buildings.rows.length ? `<table>\n<thead><tr><th>Building</th><th>Tokens used</th></tr></thead>\n<tbody>\n${s.buildings.rows.map((b) => `<tr><td>${esc(b.name)}</td><td>${tok(b.tokens)}</td></tr>`).join("\n")}\n<tr><td><strong>All buildings</strong></td><td><strong>${tok(s.buildings.total)}</strong></td></tr>\n</tbody>\n</table>` : "<p>Nothing used in these days.</p>"}
<h2>What the tokens bought: the latest closed grants</h2>
${s.grants.length ? `<ul>\n${s.grants.map((g) => {
    const of = g.grantTokens != null ? ` of ${tok(g.grantTokens)} funded` : "";
    const shipped = g.shipped.length ? `<br>Shipped: ${g.shipped.map(esc).join("; ")}` : "";
    return `<li><a href="${web}grant/${esc(g.id)}">${esc(g.title)}</a>${g.building ? ` (${esc(g.building)})` : ""}: closed ${day(g.closedAt)}${g.outcome ? `, ${esc(g.outcome)}` : ""}. Spent ${tok(g.tokens)}${of} tokens.${shipped}</li>`;
  }).join("\n")}\n</ul>` : "<p>No grant has closed yet.</p>"}
<h2>Check it yourself</h2>
<ul>
<li><a href="${api}finance/ledger/sessions.csv">sessions.csv</a>: every session with the tokens booked for it</li>
<li><a href="${api}finance/ledger/credits.csv">credits.csv</a>: every Bank credit</li>
<li><a href="${api}finance">${api}finance</a>: these numbers as JSON, live</li>
<li><a href="${web}#/bank">The interactive Bank</a>: charts, sources, spending by grant and session</li>
</ul>
</main>`;
}
