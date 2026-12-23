// The Bank as plain HTML at <webBase>bank, in the sitemap and llms.txt (grant gr_8wozhlzxma step 1; src/bank-page.ts).
import { World } from "@muster-town/core";
import { commas } from "@muster-town/schema";
import fc from "fast-check";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.ts";
import { BANK_PAGE_TTL_MS, bankHtml, bankPageCache, bankSnapshot, type BankPageSnapshot, type BankReads } from "../src/bank-page.ts";
import { sitePages } from "../src/share.ts";
import { REPO_ROOT } from "./helpers.ts";

const AT = "2026-12-23T20:58:49.334Z";
const IDENTITY = "used + expired + left = total + overdrawn";

const reads = (over: { grants?: number; credits?: number } = {}): BankReads => ({
  finance: () => ({
    total: 1_000, credited: 900, donated: 100, used: 300, expired: 600, left: 150, overdrawn: 50,
    sumCheck: { ok: true, diff: 0, identity: IDENTITY }, at: AT,
    daily: {
      days: 2, from: "2026-12-22", to: "2026-12-23",
      rows: [{ day: "2026-12-22", byBuilding: { workshop: 100, bl_a: 20 } }, { day: "2026-12-23", byBuilding: { workshop: 50, bl_a: 80, bl_zero: 0 } }],
      buildings: [{ id: "workshop", name: "Town Workshop", tokens: 150 }, { id: "bl_a", name: "Bank <Transparency>", tokens: 100 }],
    },
  }) as never,
  cash: () => ({ cash: { windowDays: 30, plans: 200, apiKeys: 0, hosting: 33.95, total: 233.95, listUsd: 470.77, perDollar: 2.01, hosted: false }, cashCheck: { ok: true, diff: 0, text: "plans + API keys + hosting = total: $233.95" } }) as never,
  sources: () => ({
    inputs: [{ label: "Max plan", source: "subscription", credits: Array.from({ length: over.credits ?? 12 }, (_, i) => ({ createdAt: `2026-12-${String(i + 1).padStart(2, "0")}T00:00:00.000Z`, tokens: 1_000 + i, expiresAt: `2026-12-${String(i + 2).padStart(2, "0")}T00:00:00.000Z` })) }],
  }) as never,
  bought: () => ({
    rows: Array.from({ length: over.grants ?? 12 }, (_, i) => ({ id: `gr_${i}`, title: `Grant ${i}`, building: "Bank Transparency", outcome: "done", closedAt: AT, tokens: 10_000 + i, grantTokens: 20_000, shipped: [{ title: `Thing ${i}`, at: AT }] })),
  }) as never,
  free: () => ({ freeTokens: 17_448_307 }),
});
const OPTS = { webBase: "/workshop/", apiBase: "/api/", townName: "Muster Town" };
/** Every tag in the page is one the renderer writes itself: nothing from the input became markup. */
const OWN_TAGS = /<(?!\/?(main|p|a|h1|h2|strong|ul|li|br|time|table|thead|tbody|tr|th|td)[\s>])/;

describe("bank page (pure)", () => {
  it("bankSnapshot takes the headline, the 10 newest credits, spend by building over the days and the 10 latest grants", () => {
    const s = bankSnapshot(reads());
    expect(s.at).toBe(AT);
    expect(s.headline).toMatchObject({ used: 300, left: 150, overdrawn: 50 });
    expect(s.credits).toHaveLength(10);
    expect(s.credits[0]).toMatchObject({ at: "2026-12-12T00:00:00.000Z", tokens: 1_011, label: "Max plan" });
    expect(s.buildings.rows).toEqual([{ id: "workshop", name: "Town Workshop", tokens: 150 }, { id: "bl_a", name: "Bank <Transparency>", tokens: 100 }]);
    expect(s.buildings.total).toBe(250);
    expect(s.grants.map((g) => g.id)).toEqual(Array.from({ length: 10 }, (_, i) => `gr_${i}`));
    expect(s.free).toBe(17_448_307);
  });

  it("bankHtml states the five numbers, the identity with its check, the cash cost, buildings, grants and the ledger links", () => {
    const html = bankHtml(bankSnapshot(reads()), OPTS);
    for (const line of ["Credited: 900 tokens", "Used: 300 tokens", "Expired unused: 600 tokens", "Left: 150 tokens", "Overdrawn: 50 tokens"]) expect(html).toContain(line);
    expect(html).toContain(`Sum check: ${IDENTITY}. 300 + 600 + 150 = 1,000 + 50. <strong>The check passes`);
    expect(html).toContain(`<time datetime="${AT}">2026-12-23 20:58 UTC</time>`);
    expect(html).toContain("$233.95 paid: plans $200.00, API keys $0.00, hosting $33.95");
    expect(html).toContain("<tr><td>Bank &lt;Transparency&gt;</td><td>100</td></tr>");
    expect(html).toContain('<a href="/workshop/grant/gr_0">Grant 0</a> (Bank Transparency): closed 2026-12-23, done. Spent 10,000 of 20,000 funded tokens.<br>Shipped: Thing 0');
    expect(html).toContain("17,448,307 tokens are free");
    expect(html).toContain('<a href="/api/finance/ledger/sessions.csv">');
    expect(html).toContain('<a href="/workshop/#/bank">');
  });

  it("a failing sum check says so; an empty Bank says there is nothing yet", () => {
    const s = bankSnapshot(reads({ grants: 0, credits: 0 }));
    const html = bankHtml({ ...s, headline: { ...s.headline, sumCheck: { ok: false, diff: 7, identity: IDENTITY } } }, OPTS);
    expect(html).toContain("The check fails: the sides differ by 7 tokens.");
    expect(html).toContain("No credits yet.");
    expect(html).toContain("No grant has closed yet.");
  });

  it("bankHtml escapes everything it is given (property)", () => {
    fc.assert(fc.property(fc.string(), fc.string(), fc.string(), (a, b, c) => {
      const s: BankPageSnapshot = bankSnapshot(reads({ grants: 1, credits: 1 }));
      s.credits[0]!.label = a;
      s.buildings.rows[0]!.name = b;
      s.grants[0] = { ...s.grants[0]!, title: c, building: a, outcome: b, shipped: [c] };
      s.headline = { ...s.headline, sumCheck: { ...s.headline.sumCheck, identity: a } };
      s.cash = { ...s.cash, check: { ...s.cash.check, text: b } };
      expect(bankHtml(s, { ...OPTS, townName: c })).not.toMatch(OWN_TAGS);
    }));
  });

  it("bankPageCache builds once per 10 minutes and again after", () => {
    let t = 0, built = 0;
    const get = bankPageCache(() => { built++; return bankSnapshot(reads()); }, BANK_PAGE_TTL_MS, () => t);
    get(); t += 60_000; get(); t = BANK_PAGE_TTL_MS - 1; get();
    expect(built).toBe(1);
    t = BANK_PAGE_TTL_MS; get();
    expect(built).toBe(2);
  });

  it("sitePages lists <webBase>bank after the clients when asked", () => {
    expect(sitePages({ clientPaths: ["/workshop/"], posts: [], webBase: "/workshop/", bank: true }).map((p) => p.path)).toEqual(["/", "/workshop/", "/workshop/bank", "/blog"]);
  });
});

describe("bank page on the live routes", () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let world: World;
  let adminId: string;
  beforeAll(async () => {
    const dist = mkdtempSync(join(tmpdir(), "web-dist-"));
    mkdirSync(join(dist, "assets"));
    writeFileSync(join(dist, "index.html"), '<!doctype html><html><head><title>Muster Town</title></head><body><div id="root"></div></body></html>');
    world = World.open(":memory:");
    adminId = world.seedDefaults({ importDir: join(REPO_ROOT, "buildings/carbon-cycle"), townJsonPath: join(REPO_ROOT, "town.json") }).admin.id;
    app = await buildApp({ world, webDist: dist });
  });
  afterAll(async () => { await app.close(); world.close(); });
  const get = (url: string) => app.inject({ method: "GET", url });

  it("/workshop/bank carries the identity and the same used and left as /api/finance, and rewrites to #/bank", async () => {
    const res = await get("/workshop/bank");
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toMatch(/^text\/html/);
    const f = (await get("/api/finance")).json() as { used: number; left: number };
    expect(res.body).toMatch(/<div id="root"><main class="record">/);
    expect(res.body).toContain(IDENTITY);
    expect(res.body).toContain(`Used: ${commas(Math.round(f.used))} tokens`);
    expect(res.body).toContain(`Left: ${commas(Math.round(f.left))} tokens`);
    expect(res.body).toContain("<title>The Bank · ");
    expect(res.body).toContain('history.replaceState(null, "", "/workshop/#/bank")');
  });

  it("a second fetch answers from the snapshot: a new credit shows only after the cache goes stale", async () => {
    const before = (await get("/workshop/bank")).body;
    world.bank.addInput(adminId, { label: "Late key", source: "api-key", model: "m", tokens: 5_000, apiKey: "sk" });
    expect((await get("/api/finance")).body).toContain("5000");
    expect((await get("/workshop/bank")).body).toBe(before);
  });

  it("the sitemap lists /workshop/bank and llms.txt has a Finances section linking it", async () => {
    expect((await get("/sitemap.xml")).body).toContain("<loc>https://muster.town/workshop/bank</loc>");
    const llms = (await get("/llms.txt")).body;
    expect(llms).toContain("## Finances");
    expect(llms).toContain("(https://muster.town/workshop/bank)");
  });
});
