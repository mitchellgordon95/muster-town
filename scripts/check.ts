// `npm run check`: the full check CI runs (docs, css and helper copies, dead code, typecheck, tests), in order, stopping at the first failure,
// then one timing line: `check: docs 1s | deadcode 6s | typecheck 28s | tests 2m19s | total 2m54s`.
//   npm run check                 full set (what CI runs)
//   npm run check --fast          repeat run after a small change: every step, but tests are only those whose module
//                                 graph touches a file changed since the merge-base with origin/main (vitest --changed)
//                                 plus those that read a changed non-code file (scripts/fast-tests.ts: docs/manual.md,
//                                 fly.town.toml, ...); typecheck is incremental either way (tsbuildinfo in node_modules/.cache/tsc)
//   npm run check --push          what the pre-push hook (.githooks/pre-push) runs: --fast without the module-graph tests
//                                 (they can be most of the suite after a core change; CI runs them), but with the test
//                                 files the change itself edits (at most 10, scripts/fast-tests.ts), so a push waits
//                                 seconds, not minutes, and still stops the docs, knip, typecheck, file-read and
//                                 edited-test failures
//   before typecheck or tests, every mode compares node_modules with package-lock.json (scripts/stale-modules.ts) and
//   runs `npm install` when any package is missing or at another version: "node_modules out of date: N packages"
//   npm run check -- typecheck    only the named steps (docs, deadcode, typecheck, tests); `npm run typecheck` is this
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { availableParallelism } from "node:os";
import { PUSH_TESTS_CAP, TESTED, changedTests, testSources, testsReading } from "./fast-tests.ts";
import { stalePackages } from "./stale-modules.ts";

const STEPS = ["docs", "deadcode", "typecheck", "tests"] as const;
type Step = (typeof STEPS)[number];

const args = process.argv.slice(2);
// `npm run check --fast` (without `--`) reaches us as npm_config_fast
const push = args.includes("--push") || process.env.npm_config_push === "true";
const fast = push || args.includes("--fast") || process.env.CHECK_FAST === "1" || process.env.npm_config_fast === "true";
const mode = push ? " --push" : fast ? " --fast" : "";
const named = args.filter((a) => !a.startsWith("-")) as Step[];
for (const s of named) if (!STEPS.includes(s)) fail(`unknown step "${s}" (steps: ${STEPS.join(", ")})`);
const steps = STEPS.filter((s) => !named.length || named.includes(s));

// vitest defaults to cpus - 1 workers: one worker on a 2-vCPU desk, which runs the test files one after another
const workers = String(Math.max(2, availableParallelism() - 1));

function run(cmd: string, argv: string[]): boolean {
  return spawnSync(cmd, argv, { stdio: "inherit" }).status === 0;
}

function git(argv: string[]): string | null {
  const r = spawnSync("git", argv, { encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim() : null;
}

// the tracked pre-push hook: `npm install` sets it (root `prepare`), and so does any check, which reaches desks whose
// node_modules predate the hook (setupWorkspace runs npm install only on a fresh checkout)
if (existsSync(".githooks/pre-push") && !process.env.CI && git(["config", "core.hooksPath"]) === null) {
  if (git(["config", "core.hooksPath", ".githooks"]) !== null) console.log("check: installed the pre-push hook (git config core.hooksPath .githooks)");
}

/** Files changed since the merge-base with origin/main: committed, staged, unstaged and untracked. */
function changedFiles(base: string): string[] {
  const diff = git(["diff", "--name-only", base]) ?? "";
  const untracked = git(["ls-files", "--others", "--exclude-standard"]) ?? "";
  return [...new Set([...diff.split("\n"), ...untracked.split("\n")].filter(Boolean))];
}

function vitest(ws: string, extra: string[]): boolean {
  return run("npm", ["run", "--silent", "test", "--workspace", `packages/${ws}`, "--", "--maxWorkers", workers, ...extra]);
}

const RUN: Record<Step, () => boolean> = {
  // docs is check:docs and check:css (the CSS type scale and palette): check:css was a CI-only step, and 2 of the 8
  // first-run PR failures of 2026-11-17..24 were it (gr_baf19xtg7p), so the pre-push hook runs it too; and
  // check:helpers, which refuses a local copy of a shared helper (gr_g68zwvw3q1)
  docs: () => run("npm", ["run", "--silent", "check:docs"]) && run("npm", ["run", "--silent", "check:css"]) && run("npm", ["run", "--silent", "check:helpers"]),
  deadcode: () => run("npm", ["run", "--silent", "check:deadcode"]),
  typecheck: () => run("node_modules/.bin/tsc", ["-p", "."]) && run("node_modules/.bin/tsc", ["-p", "packages/web"]),
  tests: () => {
    if (!fast) return TESTED.every((ws) => vitest(ws, []));
    const base = git(["merge-base", "HEAD", "origin/main"]) ?? "HEAD";
    const changed = changedFiles(base);
    const reading = testsReading(changed, testSources(".", TESTED));
    console.log(`check:${mode} runs ${push ? "" : "the tests whose module graph changed since " + base.slice(0, 7) + " and "}${reading.length} test file(s) reading a changed non-code file${reading.length ? `: ${reading.join(", ")}` : ""}`);
    // --fast's module-graph run already holds the edited test files; --push runs them itself, up to a cap
    let edited = push ? changedTests(changed, TESTED, existsSync) : [];
    if (edited.length > PUSH_TESTS_CAP) {
      console.log(`check:${mode} skips the ${edited.length} test files changed since ${base.slice(0, 7)} (over ${PUSH_TESTS_CAP}; CI runs them)`);
      edited = [];
    } else if (push) {
      console.log(`check:${mode} runs ${edited.length} test file(s) changed since ${base.slice(0, 7)}${edited.length ? `: ${edited.join(", ")}` : ""}`);
    }
    const files = [...new Set([...reading, ...edited])];
    return TESTED.every((ws) => {
      const own = files.filter((t) => t.startsWith(`packages/${ws}/`)).map((t) => t.slice(`packages/${ws}/`.length));
      return (push || vitest(ws, ["--changed", base])) && (!own.length || vitest(ws, own));
    });
  },
};

function fmt(ms: number): string {
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m${String(s % 60).padStart(2, "0")}s`;
}

function fail(msg: string): never {
  console.error(`check: ${msg}`);
  process.exit(2);
}

const timings: string[] = [];
const t0 = Date.now();
// never typecheck or test against packages the lockfile no longer names (gr_hi2xh8kvv3: a desk ran vitest 3 while CI ran 5)
if (steps.includes("typecheck") || steps.includes("tests")) {
  const stale = stalePackages(".");
  if (stale.length) {
    console.log(`check: node_modules out of date: ${stale.length} package${stale.length === 1 ? "" : "s"} (${stale.slice(0, 3).map((p) => p.replace(/^.*node_modules\//, "")).join(", ")}${stale.length > 3 ? ", ..." : ""}); npm install`);
    const t = Date.now();
    if (!run("npm", ["install", "--no-audit", "--no-fund"])) fail("npm install failed");
    timings.push(`install ${fmt(Date.now() - t)}`);
  }
}
let failed: Step | null = null;
for (const step of steps) {
  console.log(`\ncheck: ${step}${fast ? ` (${mode.trim().slice(2)})` : ""}`);
  const t = Date.now();
  const ok = RUN[step]();
  timings.push(`${step} ${fmt(Date.now() - t)}`);
  if (!ok) {
    failed = step;
    break;
  }
}
timings.push(`total ${fmt(Date.now() - t0)}`);
console.log(`\ncheck${mode}: ${timings.join(" | ")}${failed ? ` | FAILED at ${failed}` : ""}`);
process.exit(failed ? 1 : 0);
