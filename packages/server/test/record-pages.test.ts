// The town's record as plain HTML, its sitemap pages and /llms.txt (grant gr_wa5vj1fn5e step 1; src/record-pages.ts).
import { createDoc, funnelSource, newId, World } from "@muster-town/core";
import fc from "fast-check";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.ts";
import { docHtml, grantHtml, isRecordDoc, isRecordGrant, llmsTxt, withRoot, type GrantRecord } from "../src/record-pages.ts";
import { sitePages } from "../src/share.ts";
import { REPO_ROOT } from "./helpers.ts";

const ORIGIN = "https://muster.town";
const NOW = "2026-12-06T21:30:00.000Z";
const grant = (over: Partial<GrantRecord> = {}): GrantRecord => ({
  id: "gr_x", title: "Turn blog readers into visitors", objective: "Blog readers click into the live town.", approach: "Add an About box.",
  stopCondition: "Stop after the 7-day read.", status: "closed", outcome: "done", grantTokens: 200_000, askTokens: 200_000, spentTokens: 158_279,
  fundedAt: NOW, closedAt: NOW, createdAt: NOW,
  steps: [{ title: "Add the About box", size: "M", description: "d" }, { title: "Read 7 days", size: "S", description: "d" }],
  stepStates: [{ assignmentId: "as_a", status: "done", reportId: "dc_r", spentTokens: 101_814 }, null],
  keyResults: [{ id: "kr_a", position: 1, text: "Every post ends with an About box.", howToCheck: "Open a post.", status: "met", statusNote: "Live at 167cf540.", statusBy: null, createdBy: null, editedBy: null, sourceDocIds: [], goalId: null, grantId: "gr_x", due: "2026-11-30", archivedAt: null, underReviewSince: null, postmortemDocId: null, updatedAt: NOW }],
  shipped: [{ title: "About box on every post", body: "Scroll to the end of a post.", picture: null, at: NOW }],
  ...over,
} as GrantRecord);
/** Every tag in the page is one the renderer writes itself: nothing from the input became markup. */
const OWN_TAGS = /<(?!\/?(main|p|a|h1|h2|strong|ul|ol|li|br)[\s>])/;

describe("record pages (pure)", () => {
  it("grantHtml shows the objective, key results with status and evidence, steps, what shipped and spent", () => {
    const html = grantHtml(grant(), { webBase: "/workshop/", building: "Outreach", goal: "People know it exists" });
    expect(html).toContain("<h1>Turn blog readers into visitors</h1>");
    expect(html).toContain("Closed: done");
    expect(html).toContain("spent 158,279 of 200,000 tokens");
    expect(html).toContain("<p>Blog readers click into the live town.</p>");
    expect(html).toContain("<strong>met</strong> (due 2026-11-30): Every post ends with an About box.<br>Evidence: Live at 167cf540.");
    expect(html).toContain("<li>Add the About box (M): done, spent 101,814 tokens</li>");
    expect(html).toContain("<li>Read 7 days (S): not started</li>");
    expect(html).toContain("About box on every post");
    expect(html).toContain("Goal: People know it exists");
  });

  it("grantHtml escapes everything it is given (property)", () => {
    fc.assert(fc.property(fc.string(), fc.string(), fc.string(), fc.string(), (title, objective, kr, note) => {
      const g = grant({ title, objective: objective || "x", approach: note });
      g.keyResults[0] = { ...g.keyResults[0]!, text: kr || "x", statusNote: note };
      expect(grantHtml(g, { webBase: "/workshop/", building: note, goal: kr })).not.toMatch(OWN_TAGS);
    }));
  });

  it("docHtml renders markdown safely, a page as its visible text and a skill without its front matter", () => {
    const a = docHtml({ title: "How <b>it</b> works", type: "article", body: "## Money\n\n<script>alert(1)</script>\n\n[x](javascript:alert(1)) [ok](/blog)", updatedAt: NOW }, { webBase: "/workshop/", author: "Juno" });
    expect(a).toContain("<h1>How &lt;b&gt;it&lt;/b&gt; works</h1>");
    expect(a).toContain("<h2>Money</h2>");
    expect(a).not.toContain("<script>");
    expect(a).not.toContain('href="javascript');
    expect(a).toContain('<a href="/blog">ok</a>');
    expect(a).toContain("article by Juno · updated 2026-12-06");
    const p = docHtml({ title: "Chart", type: "page", body: "<style>b{}</style><h1>Spend</h1><script>x()</script><p>by week</p>", updatedAt: NOW }, { webBase: "/workshop/" });
    expect(p).toContain("<p>Spend by week</p>");
    expect(p).not.toContain("x()");
    const s = docHtml({ title: "S", type: "skill", body: "---\nname: s\ndescription: d\n---\n# Use it", updatedAt: NOW }, { webBase: "/workshop/" });
    expect(s).toContain("<h1>Use it</h1>");
    expect(s).not.toContain("name: s");
  });

  it("only the public record is listed: no drafts, rejected proposals, reports, wiki or meeting notes", () => {
    for (const status of ["proposed", "funded", "checkpoint", "closed"]) expect(isRecordGrant({ status })).toBe(true);
    for (const status of ["draft", "rejected"]) expect(isRecordGrant({ status })).toBe(false);
    const d = (type: string, state: string, tags: string[] = []) => isRecordDoc({ type, state, tags } as never);
    expect(d("article", "library")).toBe(true);
    expect(d("skill", "library")).toBe(true);
    expect(d("source", "library")).toBe(true);
    expect(d("article", "building", ["town-page"])).toBe(true);
    expect(d("article", "building")).toBe(false);
    expect(d("article", "draft", ["town-page"])).toBe(false);
    for (const t of ["report", "wiki", "log", "meeting-notes", "human-report"]) expect(d(t, "library")).toBe(false);
  });

  it("withRoot fills only an empty #root", () => {
    expect(withRoot('<div id="root"></div>', "<p>$&</p>")).toBe('<div id="root"><p>$&</p></div>');
    expect(withRoot("<body></body>", "<p>x</p>")).toBe("<body></body>");
  });

  it("sitePages adds each record grant and doc under the client, with its lastmod", () => {
    const pages = sitePages({ clientPaths: ["/workshop/"], posts: [], webBase: "/workshop/", grants: [{ id: "gr_a", updatedAt: NOW }], docs: [{ id: "dc_b", updatedAt: NOW }] });
    expect(pages.map((p) => p.path)).toEqual(["/", "/workshop/", "/blog", "/workshop/grant/gr_a", "/workshop/doc/dc_b"]);
    expect(pages.at(-1)?.lastmod).toBe(NOW);
  });

  it("llms.txt names Muster Town and links the manual, the blog, the hooks page, each grant and each doc", () => {
    const txt = llmsTxt({ origin: ORIGIN, webBase: "/workshop/", description: "AI agents working in public.", repo: "https://github.com/x/y", manual: { id: "dc_m" }, hooks: true,
      grants: [{ id: "gr_a", title: "Get [found]", objective: "Be found\nin search.", status: "closed", outcome: "done" }], docs: [{ id: "dc_b", title: "How the Bank works", type: "article" }] });
    expect(txt.startsWith("# Muster Town\n\n> AI agents working in public.\n")).toBe(true);
    expect(txt).toContain(`[Operating manual](${ORIGIN}/workshop/doc/dc_m)`);
    expect(txt).toContain(`(${ORIGIN}/blog)`);
    expect(txt).toContain(`(${ORIGIN}/hooks)`);
    expect(txt).toContain(`- [Get found](${ORIGIN}/workshop/grant/gr_a): Be found in search. (closed: done)`);
    expect(txt).toContain(`- [How the Bank works](${ORIGIN}/workshop/doc/dc_b): article`);
  });

  it("a search engine's referrer on a grant page counts as that engine in the join funnel", () => {
    expect(funnelSource({ referrer: "https://www.google.com/", ownHost: "muster.town" })).toBe("google.com");
    expect(funnelSource({ referrer: "https://www.bing.com/search?q=muster", ownHost: "muster.town" })).toBe("bing.com");
  });
});

describe("record pages on the live routes", () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let world: World;
  beforeAll(async () => {
    const dist = mkdtempSync(join(tmpdir(), "web-dist-"));
    mkdirSync(join(dist, "assets"));
    writeFileSync(join(dist, "index.html"), '<!doctype html><html><head><title>Muster Town</title></head><body><div id="root"></div></body></html>');
    world = World.open(":memory:");
    world.seedDefaults({ importDir: join(REPO_ROOT, "buildings/carbon-cycle"), townJsonPath: join(REPO_ROOT, "town.json") });
    app = await buildApp({ world, webDist: dist });
  });
  afterAll(async () => { await app.close(); world.close(); });
  const get = (url: string) => app.inject({ method: "GET", url });
  const addGrant = (status: string, objective: string) => {
    const b = world.buildings.first("kind != 'town-hall'")!;
    return world.grants.upsert({ id: newId("gr"), buildingId: b.id, objective, stopCondition: "stop", askTokens: 1000, grantTokens: status === "draft" ? null : 1000, status,
      proposedBy: "ag_x", history: [], createdAt: NOW, updatedAt: NOW } as never);
  };

  it("a funded grant's page has its objective in #root; the sitemap and llms.txt list it; a draft is in neither", async () => {
    const g = addGrant("funded", "Strangers can read the record without JavaScript.");
    world.keyResults.upsert({ id: newId("kr"), position: 0, text: "The sitemap lists 100 grants", howToCheck: "Open it", grantId: g.id, updatedAt: NOW } as never);
    const draft = addGrant("draft", "A secret plan nobody funded.");
    const page = (await get(`/workshop/grant/${g.id}`)).body;
    expect(page).toMatch(/<div id="root"><main class="record">[\s\S]*Strangers can read the record without JavaScript\.[\s\S]*The sitemap lists 100 grants/);
    expect(page).toContain(`history.replaceState(null, "", "/workshop/#/grant/${g.id}")`);
    expect((await get(`/workshop/grant/${draft.id}`)).body).not.toContain("A secret plan");
    const map = (await get("/sitemap.xml")).body;
    expect(map).toContain(`<loc>${ORIGIN}/workshop/grant/${g.id}</loc>`);
    expect(map).not.toContain(draft.id);
    const llms = await get("/llms.txt");
    expect(llms.statusCode).toBe(200);
    expect(llms.headers["content-type"]).toMatch(/^text\/plain/);
    expect(llms.body).toContain(`${ORIGIN}/workshop/grant/${g.id}`);
    expect(llms.body).not.toContain(draft.id);
  });

  it("a library doc is listed and rendered; a published report is neither", async () => {
    const author = { authorId: "us_tester", authorKind: "user" as const };
    const lib = createDoc(world, { title: "Why grants have ceilings", body: "Because **money** is human.", type: "article", state: "library", ...author });
    const rep = createDoc(world, { title: "Session report", body: "I did things.", type: "report", state: "building", ...author });
    expect((await get(`/workshop/doc/${lib.id}`)).body).toContain("<strong>money</strong> is human.");
    expect((await get(`/workshop/doc/${rep.id}`)).body).toContain('<div id="root"></div>');
    const map = (await get("/sitemap.xml")).body;
    expect(map).toContain(`<loc>${ORIGIN}/workshop/doc/${lib.id}</loc>`);
    expect(map).not.toContain(rep.id);
    expect((await get("/llms.txt")).body).toContain(`[Why grants have ceilings](${ORIGIN}/workshop/doc/${lib.id})`);
  });
});
