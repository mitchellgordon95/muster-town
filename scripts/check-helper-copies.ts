// Helper-copy check (grant gr_g68zwvw3q1): fails when packages/*/src defines a local copy of a shared helper
// (oneLine, clip, median, esc, DAY_MS, isOpenKr, utcDate ...), naming the import to use. The rule and the list of
// shared helpers are in scripts/helper-copies.ts; deliberate variants in scripts/helper-copies-allow.txt.
// `npm run check` runs it in the docs step. Run from the repo root: `npm run check:helpers`.
import { dirname, join } from "node:path";
import { helperCopyProblems, sharedHelpers } from "./helper-copies.ts";

const ROOT = join(dirname(new URL(import.meta.url).pathname), "..");
const problems = helperCopyProblems(ROOT);
for (const p of problems) console.error(p);
if (problems.length) {
  console.error(`\n${problems.length} helper copy problem(s). One copy of each shared helper, so a fix reaches every caller.`);
  process.exit(1);
}
console.log(`helper copies ok: ${sharedHelpers(ROOT).length} shared helpers, each defined once`);
