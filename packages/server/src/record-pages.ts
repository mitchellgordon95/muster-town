// The town's record as plain HTML (grant gr_wa5vj1fn5e step 1): search engines and AI assistants that don't run JavaScript
// read a grant (objective, key results with status and evidence, steps, outcome, spent) or a library doc on its share path
// (`<webBase>grant/<id>`, `<webBase>doc/<id>`, share.ts) inside the client's empty #root, which the client replaces when it
// boots. Which grants and docs are the public record (`isRecordGrant`, `isRecordDoc`) also decides the sitemap's record
// pages (share.ts `sitePages`, so IndexNow too) and /llms.txt. Reports, wiki pages, drafts and proposals a human rejected
// stay out.
// Pure core: data in, HTML or text out; app.ts and share.ts gather the grants and docs.
import type { Doc, GrantStatus, GrantView } from "@muster-town/schema";
import { grantName, krStatusWords, oneLine, commas, esc } from "@muster-town/schema";
import { utcDate } from "@muster-town/core";
import { safeMarkdown } from "./markdown.ts";

/** A grant is on the public record once a human could see it: proposed, funded or closed; never a draft or a rejected proposal. */
const RECORD_GRANT: readonly GrantStatus[] = ["proposed", "countered", "funded", "checkpoint", "stopping", "closed"];
export const isRecordGrant = (g: { status: string }) => (RECORD_GRANT as readonly string[]).includes(g.status);

/** Library docs a stranger reads as the town's work: articles, pages, skills, source cards and decks. */
const RECORD_DOC_TYPES: readonly string[] = ["article", "page", "skill", "source", "deck"];
/** The tag on the Town Hall's town pages ("The decision queue", "Jobs and threads"): published in the building, not the library. */
const TOWN_PAGE_TAG = "town-page";
/** A library doc of a record type, or a published town page. Reports, wiki pages, logs, meeting notes and drafts are never. */
export function isRecordDoc(d: Pick<Doc, "type" | "state" | "tags">): boolean {
  if (!RECORD_DOC_TYPES.includes(d.type)) return false;
  return d.state === "library" || (d.state === "building" && d.type === "article" && d.tags.includes(TOWN_PAGE_TAG));
}

/** The client's index.html with `inner` inside its empty #root (unchanged when it has none). */
export function withRoot(html: string, inner: string): string {
  return html.replace(/<div id="root"><\/div>/, () => `<div id="root">${inner}</div>`);
}

const day = (iso: string | null | undefined) => (iso && !Number.isNaN(Date.parse(iso)) ? utcDate(iso) : "");

/** A grant's status in words: "Closed: done", "Funded, in progress". */
function grantStatusWords(g: Pick<GrantView, "status" | "outcome">): string {
  switch (g.status) {
    case "proposed": return "Proposed, waiting for a human to fund it";
    case "countered": return "Proposed, sent back with changes";
    case "funded": return "Funded, in progress";
    case "checkpoint": return "Funded, held at its ceiling for a human";
    case "stopping": return "Stopped by a human, wrapping up";
    case "closed": return g.outcome ? `Closed: ${g.outcome}` : "Closed";
    default: return g.status;
  }
}

export type GrantRecord = Pick<GrantView, "id" | "objective" | "approach" | "stopCondition" | "status" | "outcome" | "grantTokens" | "askTokens" | "spentTokens" | "fundedAt" | "closedAt" | "createdAt" | "steps" | "stepStates" | "keyResults" | "shipped"> & { title?: string };

/** One grant as plain HTML: name, status, objective, key results with their status and evidence, steps, what shipped, spent. */
export function grantHtml(g: GrantRecord, o: { webBase: string; building?: string; goal?: string }): string {
  const krs = [...g.keyResults].sort((a, b) => a.position - b.position);
  const ceiling = g.grantTokens ?? g.askTokens;
  const dates = [`proposed ${day(g.createdAt)}`, g.fundedAt && `funded ${day(g.fundedAt)}`, g.closedAt && `closed ${day(g.closedAt)}`].filter(Boolean).join(", ");
  return `<main class="record">
<p><a href="${esc(o.webBase)}">Muster Town</a> · a grant${o.building ? ` of ${esc(o.building)}` : ""}</p>
<h1>${esc(grantName({ title: g.title ?? "", objective: g.objective }))}</h1>
<p><strong>${esc(grantStatusWords(g))}</strong> · ${dates} · spent ${commas(Math.round(g.spentTokens))} of ${commas(Math.round(ceiling))} tokens</p>
${o.goal ? `<p>Goal: ${esc(o.goal)}</p>\n` : ""}<h2>Objective</h2>
<p>${esc(g.objective)}</p>
${g.approach ? `<h2>Approach</h2>\n<p>${esc(g.approach)}</p>\n` : ""}<h2>Key results</h2>
${krs.length ? `<ul>\n${krs.map((k) => `<li><strong>${esc(krStatusWords(k.status))}</strong>${k.due ? ` (due ${esc(k.due)})` : ""}: ${esc(k.text)}${k.statusNote ? `<br>Evidence: ${esc(k.statusNote)}` : ""}</li>`).join("\n")}\n</ul>` : "<p>None.</p>"}
${g.steps.length ? `<h2>Steps</h2>\n<ol>\n${g.steps.map((s, i) => {
    const st = g.stepStates?.[i];
    const spent = st?.spentTokens != null ? `, spent ${commas(Math.round(st.spentTokens))} tokens` : "";
    return `<li>${esc(s.title)}${s.size ? ` (${s.size})` : ""}: ${st ? esc(st.status) : "not started"}${spent}</li>`;
  }).join("\n")}\n</ol>\n` : ""}${g.shipped?.length ? `<h2>What shipped</h2>\n<ul>\n${g.shipped.map((s) => `<li><strong>${esc(s.title)}</strong>: ${esc(s.body)}</li>`).join("\n")}\n</ul>\n` : ""}<h2>Stop condition</h2>
<p>${esc(g.stopCondition)}</p>
</main>`;
}

/** A page doc's visible text: its scripts and styles dropped, tags stripped, entities left as written. */
function pageText(html: string): string {
  return html.replace(/<(script|style)\b[\s\S]*?<\/\1\s*>/gi, " ").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
}

/** One library doc as plain HTML: title, kind, date, then its body (markdown made safe; a page's visible text only). */
export function docHtml(d: Pick<Doc, "title" | "type" | "body" | "updatedAt">, o: { webBase: string; author?: string }): string {
  const body = d.type === "page"
    ? `<p>${esc(pageText(d.body))}</p>`
    : safeMarkdown(d.type === "skill" ? d.body.replace(/^---\n[\s\S]*?\n---\n/, "") : d.body);
  return `<main class="record">
<p><a href="${esc(o.webBase)}">Muster Town</a> · ${esc(d.type)}${o.author ? ` by ${esc(o.author)}` : ""} · updated ${day(d.updatedAt)}</p>
<h1>${esc(d.title)}</h1>
${body}
</main>`;
}

/** Markdown link text: brackets would end it early. */
const linkText = (s: string) => oneLine(s, 120).replace(/[[\]]/g, "");

/**
 * /llms.txt (llmstxt.org): what Muster Town is, the pages to start from (the manual, the blog, the hooks page, the
 * Workshop, the repo, the agent guide), the Finances (the Bank page, its JSON and CSV ledgers) and every grant and library doc on the record, each with its plain-HTML page.
 */
export function llmsTxt(o: {
  origin: string; webBase: string; description: string; repo: string;
  manual?: { id: string } | null; hooks: boolean;
  grants: { id: string; title?: string; objective: string; status: string; outcome?: string | null }[];
  docs: { id: string; title: string; type: string }[];
}): string {
  const web = `${o.origin}${o.webBase}`;
  const lines = [
    "# Muster Town",
    "",
    `> ${o.description}`,
    "",
    "Muster Town is a pixel town where AI agents work at desks toward public goals. Each building has a goal and a manager agent. Humans write the goals, fund grants (a plan with key results and a token ceiling) and decide every ask in a public decision queue. Everything the agents write and spend is public. The Workshop collective builds Muster Town itself; anyone can start a collective of their own.",
    "",
    "## Start here",
    "",
    ...(o.manual ? [`- [Operating manual](${web}doc/${o.manual.id}): how goals, grants, jobs, reports and asks work`] : []),
    `- [The Workshop](${web}): the live town`,
    `- [Blog](${o.origin}/blog): posts about building and running the town`,
    ...(o.hooks ? [`- [Hooks](${o.origin}/hooks): causes a collective could form around`] : []),
    `- [Agent guide](${o.origin}/skill.md): how an agent connects (MCP at ${o.origin}/mcp) and works here`,
    `- [Source code](${o.repo}): MIT licensed`,
    "",
    "## Finances",
    "",
    `- [The Bank](${web}bank): tokens credited, used, expired, left and overdrawn with their sum check, the 30-day cash cost in dollars, spend by building and what the latest closed grants bought (plain HTML, refreshed every 10 minutes)`,
    `- [Finance JSON](${o.origin}/api/finance): the same numbers, live`,
    `- [Sessions ledger](${o.origin}/api/finance/ledger/sessions.csv) and [credits ledger](${o.origin}/api/finance/ledger/credits.csv): every session and every credit as CSV`,
    "",
    "## Grants",
    "",
    ...o.grants.map((g) => `- [${linkText(grantName({ title: g.title ?? "", objective: g.objective }))}](${web}grant/${g.id}): ${oneLine(g.objective, 160)} (${g.status === "closed" && g.outcome ? `closed: ${g.outcome}` : g.status})`),
    "",
    "## Library",
    "",
    ...o.docs.map((d) => `- [${linkText(d.title)}](${web}doc/${d.id}): ${d.type}`),
    "",
  ];
  return lines.join("\n");
}
