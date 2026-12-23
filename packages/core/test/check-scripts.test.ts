// The repo's own check scripts (grant gr_baf19xtg7p): the frozen town log (scripts/log-rule.ts) and the tests
// `npm run check --fast` adds for a changed non-code file (scripts/fast-tests.ts). And the doc-drift rules
// (scripts/doc-refs.ts, grant gr_8k0nn380tp): every doc in docs/ cites only files and names that exist.
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { LOG, LOG_DIR, LOG_LINES, logProblems } from "../../../scripts/log-rule.ts";
import { PUSH_TESTS_CAP, TESTED, changedTests, testSources, testsReading } from "../../../scripts/fast-tests.ts";
import { docRefProblems, docsIn } from "../../../scripts/doc-refs.ts";
import { stalePackages } from "../../../scripts/stale-modules.ts";
import { ALLOW, helperCopyProblems, sharedHelpers } from "../../../scripts/helper-copies.ts";
import { REPO_ROOT } from "./helpers.ts";

function logRepo(): string {
  const root = mkdtempSync(join(tmpdir(), "log-rule-"));
  mkdirSync(join(root, LOG_DIR), { recursive: true });
  writeFileSync(join(root, LOG), Array.from({ length: LOG_LINES }, (_, i) => `- line ${i}`).join("\n") + "\n");
  writeFileSync(join(root, LOG_DIR, "README.md"), "# how\n");
  writeFileSync(join(root, LOG_DIR, "2026-11-10-mara-1-log-d.md"), "- 2026-11-10: the log is one file per change.\n");
  return root;
}

describe("town log", () => {
  it("check:docs refuses a new line in docs/log.md", () => {
    const root = logRepo();
    expect(logProblems(root)).toEqual([]);
    appendFileSync(join(root, LOG), "- 2026-11-11: appended the old way\n");
    expect(logProblems(root)).toEqual([expect.stringMatching(/^docs\/log\.md: 1 new line\(s\) appended\. It is frozen/)]);
  });

  it("entries under docs/log.d are dated, slugged files of bullets", () => {
    const root = logRepo();
    writeFileSync(join(root, LOG_DIR, "My Change.md"), "- x\n");
    writeFileSync(join(root, LOG_DIR, "2026-11-10-empty.md"), "\n");
    writeFileSync(join(root, LOG_DIR, "2026-11-10-prose.md"), "Did a thing.\n");
    expect(logProblems(root)).toEqual([
      "docs/log.d/2026-11-10-empty.md: empty",
      expect.stringContaining("docs/log.d/2026-11-10-prose.md: each entry is a \"- \" bullet"),
      expect.stringContaining("docs/log.d/My Change.md: name it"),
    ]);
  });

  it("the repo's own log passes", () => expect(logProblems(REPO_ROOT)).toEqual([]));
});

describe("pre-push hook", () => {
  it("is tracked as executable, or git ignores it", () => {
    // PR #417 committed it as 100644: git skipped it on every desk ("hook was ignored because it's not set as
    // executable") and 12 of 14 first-run PR failures in the week after were knip or check:docs, which it runs
    const mode = execFileSync("git", ["ls-files", "-s", ".githooks/pre-push"], { cwd: REPO_ROOT, encoding: "utf8" }).split(" ")[0];
    expect(mode).toBe("100755");
  });

  it("runs check:css with the docs step, so a stray CSS value is caught before the push", () => {
    // check:css was a CI-only step: 2 of the 8 first-run PR failures of 2026-11-17..24 (PRs #535 and Nell 1's balance tab)
    const check = readFileSync(join(REPO_ROOT, "scripts/check.ts"), "utf8");
    expect(check).toMatch(/docs: \(\) => .*"check:docs".*"check:css"/);
  });
});

describe("check --push runs changed test files", () => {
  // 2 of the 8 failed first CI runs of 2026-11-17..24 were a test file the PR itself edited (#506, #555; dc_54su8371pq)
  const all = (_: string) => true;

  it("picks the edited and added test files of the tested workspaces, not deleted ones or other files", () => {
    const changed = [
      "packages/web/test/keyResults.test.ts",
      "packages/server/test/redeploy.test.ts",
      "packages/core/test/nested/deep.test.tsx",
      "packages/core/test/helpers.ts",
      "packages/core/src/grants.ts",
      "packages/schema/test/x.test.ts",
      "packages/core/test/gone.test.ts",
      "docs/manual.md",
    ];
    expect(changedTests(changed, TESTED, (f) => f !== "packages/core/test/gone.test.ts")).toEqual([
      "packages/core/test/nested/deep.test.tsx",
      "packages/server/test/redeploy.test.ts",
      "packages/web/test/keyResults.test.ts",
    ]);
    expect(changedTests(["packages/core/src/grants.ts", "README.md"], TESTED, all)).toEqual([]);
  });

  it("check.ts runs them in push mode, up to the cap", () => {
    const check = readFileSync(join(REPO_ROOT, "scripts/check.ts"), "utf8");
    expect(check).toMatch(/push \? changedTests\(changed, TESTED, existsSync\)/);
    expect(check).toMatch(/edited\.length > PUSH_TESTS_CAP/);
    expect(PUSH_TESTS_CAP).toBe(10);
  });
});

describe("check: node_modules against package-lock.json", () => {
  it("names each package missing or at another version than the lockfile, and skips links and other platforms' optionals", () => {
    const root = mkdtempSync(join(tmpdir(), "stale-modules-"));
    const install = (path: string, version: string) => {
      mkdirSync(join(root, path), { recursive: true });
      writeFileSync(join(root, path, "package.json"), JSON.stringify({ version }));
    };
    writeFileSync(join(root, "package-lock.json"), JSON.stringify({ lockfileVersion: 3, packages: {
      "": { name: "root" },
      "node_modules/vitest": { version: "5.1.1" },
      "node_modules/zod": { version: "4.0.0" },
      "node_modules/gone": { version: "1.0.0" },
      "packages/core/node_modules/nested": { version: "2.0.0" },
      "node_modules/@x/sdk-darwin-arm64": { version: "1.0.0", optional: true },
      "node_modules/@muster-town/core": { resolved: "packages/core", link: true },
    } }));
    install("node_modules/vitest", "3.2.7");
    install("node_modules/zod", "4.0.0");
    install("packages/core/node_modules/nested", "2.0.0");
    expect(stalePackages(root)).toEqual(["node_modules/vitest", "node_modules/gone"]);
    install("node_modules/vitest", "5.1.1");
    install("node_modules/gone", "1.0.0");
    expect(stalePackages(root)).toEqual([]);
  });

  it("check.ts runs it before typecheck and tests in every mode, then npm install", () => {
    const src = readFileSync(join(REPO_ROOT, "scripts/check.ts"), "utf8");
    expect(src).toMatch(/stalePackages\("\."\)/);
    expect(src).toContain("node_modules out of date: ${stale.length} package");
    expect(src).toContain(`run("npm", ["install", "--no-audit", "--no-fund"])`);
  });
});

describe("check --fast: tests that read a changed non-code file", () => {
  const sources = testSources(REPO_ROOT, TESTED);

  it("finds the tests behind the most-failed CI runs", () => {
    expect(testsReading(["docs/manual.md"], sources)).toEqual(expect.arrayContaining(["packages/core/test/manual-seed.test.ts", "packages/web/test/manual.test.ts"]));
    expect(testsReading(["fly.town.toml"], sources)).toContain("packages/core/test/finance-fly.test.ts");
    expect(testsReading(["collectives/workshop/collective.json"], sources)).toContain("packages/core/test/fresh-seed.test.ts");
    expect(testsReading(["packages/core/src/grants.ts", "docs/log.d/2026-11-10-x.md"], sources)).toEqual([]);
  });

  it("every test reading a repo file is in the fast map", () => {
    // each string literal in a test that names an existing non-code file of the repo (from the root or relative to the
    // test) must make that test run when the file changes
    const missed: string[] = [];
    let named = 0;
    for (const t of sources) {
      for (const m of t.text.matchAll(/["'`]([\w./-]+\.(?:md|toml|json|ya?ml|txt|sh|sql|html|css))["'`]/g)) {
        const lit = m[1]!;
        const abs = lit.startsWith(".") ? resolve(REPO_ROOT, dirname(t.path), lit) : join(REPO_ROOT, lit);
        const rel = relative(REPO_ROOT, abs);
        if (rel.startsWith("..") || !existsSync(abs)) continue;
        named++;
        if (!testsReading([rel], sources).includes(t.path)) missed.push(`${t.path} → ${rel}`);
      }
    }
    expect(named).toBeGreaterThan(0);
    expect(missed).toEqual([]);
  });
});

/** A tiny repo (git init, nothing committed) with one package, a script and one doc in docs/ holding `doc`. */
function docRepo(doc: string): string {
  const root = mkdtempSync(join(tmpdir(), "doc-refs-"));
  const put = (rel: string, text: string) => { mkdirSync(dirname(join(root, rel)), { recursive: true }); writeFileSync(join(root, rel), text); };
  put("package.json", JSON.stringify({ scripts: { check: "x" } }));
  put("packages/core/src/grants.ts", "export function queueStep(n: number) { return { stepCount: n }; }\n// oldHelper was here\n");
  put("packages/web/src/panels/DecisionQueue.tsx", "export const DecisionQueue = () => null;\n");
  put("packages/core/migrations/001_init.sql", "CREATE TABLE goals (id TEXT, poolId TEXT); -- legacyColumn\n");
  put("docs/log.md", "- `missing/file.ts` in the frozen log is not checked\n");
  put("docs/note.md", doc);
  execFileSync("git", ["init", "-q"], { cwd: root });
  return root;
}
const refs = (doc: string) => docRefProblems(docRepo(doc)).map((p) => `${p.kind} ${p.ref}`);

describe("check:docs: every doc in docs/", () => {
  it("reads every docs/*.md but the frozen log, with the verb rule only where it was", () => {
    const docs = docsIn(docRepo("# x\n"));
    expect(docs.map((d) => d.file)).toEqual(["docs/note.md"]);
    expect(docsIn(REPO_ROOT).map((d) => d.file)).toEqual(expect.arrayContaining(["docs/architecture.md", "docs/wakes.md", "docs/invariants/asks.md"]));
    expect(docsIn(REPO_ROOT).map((d) => d.file)).not.toContain("docs/log.md");
    expect(refs("Table `bank_reservations` and column `key_results`.\n")).toEqual([]);
  });

  it("fails a doc in docs/ that cites a deleted path", () => {
    expect(refs("Grants live in `packages/core/src/grants.ts`; rollups in `packages/schema/src/rollup.ts`.\n")).toEqual(["path packages/schema/src/rollup.ts"]);
  });

  it("resolves package-relative and suffix paths, placeholders and the example files", () => {
    expect(refs("`core/grants.ts`, `core/src/grants.ts`, `panels/DecisionQueue.tsx`, `grants.ts`, `packages/core/src/grants.ts:12`, `packages/<pkg>/src/grants.ts`, `town.json`, `packages/web/dist`, `buildings/<id>/README.md`, [a doc](dc_abc123).\n")).toEqual([]);
    expect(refs("`core/kpis.ts` and `kpis.ts`\n")).toEqual(["path core/kpis.ts", "path kpis.ts"]);
  });

  it("holds a quoted block to the file it quotes, byte for byte", () => {
    const quoted = (body: string, file = "examples/run.mjs") => {
      const root = docRepo(`# x\n\n<!-- quote: ${file} -->\n\n\`\`\`js\n${body}\`\`\`\n`);
      mkdirSync(join(root, "examples"), { recursive: true });
      writeFileSync(join(root, "examples/run.mjs"), 'import { x } from "missing/thing.ts";\nx();\n');
      return docRefProblems(root).map((p) => `${p.kind} ${p.line} ${p.ref}`);
    };
    // the same file: no problem, and its words are not read as references
    expect(quoted('import { x } from "missing/thing.ts";\nx();\n')).toEqual([]);
    expect(quoted('import { x } from "missing/thing.ts";\ny();\n')).toEqual(["quote 7 examples/run.mjs (differs from line 2: copy the file into the block again)"]);
    expect(quoted('import { x } from "missing/thing.ts";\nx();\nz();\n')).toEqual(["quote 8 examples/run.mjs (differs from line 3: copy the file into the block again)"]);
    expect(quoted("x();\n", "examples/gone.mjs")).toEqual(["quote 5 examples/gone.mjs (no such file)"]);
  });

  it("fails a doc in docs/ that cites an unknown camelCase name", () => {
    expect(refs("`queueStep` returns `stepCount`; column `poolId`; `Grants.queueStep()`.\n")).toEqual([]);
    expect(refs("The cap is `familyCap`, from `Grants.oldHelper()`; `legacyColumn` too.\n")).toEqual(["name familyCap", "name Grants.oldHelper()", "name legacyColumn"]);
    expect(refs("The cap was familyCap (removed): plain text is not a reference.\n")).toEqual([]);
  });

  it("skips a doc marked Status: history", () => {
    const old = "Gone: `packages/schema/src/rollup.ts`, `parseRollup`.\n";
    expect(refs(`# Old design\n\n${old}`)).toHaveLength(2);
    expect(refs(`# Old design\n\nStatus: history. Then: built.\n\n${old}`)).toEqual([]);
    expect(refs(`# Old design\n\nStatus: **history**\n\n${old}`)).toEqual([]);
  });

  it("the repo's own docs pass", () => expect(docRefProblems(REPO_ROOT)).toEqual([]));
});

describe("helper copies (gr_g68zwvw3q1 step 2)", () => {
  function helperRepo(): string {
    const root = mkdtempSync(join(tmpdir(), "helper-copies-"));
    const schema = join(root, "packages/schema/src");
    mkdirSync(schema, { recursive: true });
    writeFileSync(join(schema, "helpers.ts"), readFileSync(join(REPO_ROOT, "packages/schema/src/helpers.ts"), "utf8"));
    mkdirSync(join(root, "packages/core/src"), { recursive: true });
    writeFileSync(join(root, "packages/core/src/a.ts"), `import { oneLine } from "@muster-town/schema";\nexport const says = (s: string) => oneLine(s);\n`);
    return root;
  }

  it("guards every export of schema helpers.ts and the helpers kept elsewhere", () => {
    const names = sharedHelpers(REPO_ROOT).map((s) => s.name);
    for (const n of ["oneLine", "clip", "median", "esc", "DAY_MS", "isOpenKr", "utcDate", "utcDay"]) expect(names).toContain(n);
  });

  it("refuses a planted oneLine copy, naming the file, the line and the import to use", () => {
    const root = helperRepo();
    expect(helperCopyProblems(root)).toEqual([]);
    appendFileSync(join(root, "packages/core/src/a.ts"), "\nconst oneLine = (s: string) => s;\nexport async function median() {}\n");
    expect(helperCopyProblems(root)).toEqual([
      expect.stringMatching(/^packages\/core\/src\/a\.ts:4: `oneLine` is a copy of the shared helper in packages\/schema\/src\/helpers\.ts\. Use it instead: import \{ oneLine \} from "@muster-town\/schema"/),
      expect.stringMatching(/^packages\/core\/src\/a\.ts:5: `median`/),
    ]);
  });

  it("an allowlisted variant passes only with a reason", () => {
    const root = helperRepo();
    appendFileSync(join(root, "packages/core/src/a.ts"), "const clip = (s: string) => s;\n");
    mkdirSync(join(root, "scripts"));
    writeFileSync(join(root, ALLOW), "# variants\npackages/core/src/a.ts clip\n");
    expect(helperCopyProblems(root)).toEqual([expect.stringContaining("say why"), expect.stringContaining("`clip` is a copy")]);
    writeFileSync(join(root, ALLOW), "packages/core/src/a.ts clip keeps the whole string for the ledger\n");
    expect(helperCopyProblems(root)).toEqual([]);
  });

  it("the repo has no copy of a shared helper", () => expect(helperCopyProblems(REPO_ROOT)).toEqual([]));
});
