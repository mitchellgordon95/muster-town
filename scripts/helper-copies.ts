// The helper-copy ratchet (grant gr_g68zwvw3q1 step 2). Step 1 moved the small helpers that had been copied across
// packages (oneLine 8 copies, clip 7, median 5, HTML esc 5, DAY_MS 26 ...) into one shared module each, mostly
// packages/schema/src/helpers.ts. This rule keeps it that way: a top-level function or const in packages/*/src with
// the name of a shared helper, anywhere but its home module, is a new copy, and `npm run check:helpers` (the docs step
// of `npm run check`, so the pre-push hook and CI) fails naming the import to use. A deliberate variant goes in
// scripts/helper-copies-allow.txt with its reason.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

const HELPERS = "packages/schema/src/helpers.ts";
export const ALLOW = "scripts/helper-copies-allow.txt";

/** A shared helper: its name, the file that defines it, and the import a caller writes instead of a copy. */
interface Shared { name: string; home: string; use: string }

/** Shared helpers that live outside helpers.ts (step 1 kept them beside their subsystem). */
const ELSEWHERE: Shared[] = [
  { name: "isOpenKr", home: "packages/schema/src/index.ts", use: `import { isOpenKr } from "@muster-town/schema"` },
  { name: "utcDate", home: "packages/core/src/time.ts", use: `import { utcDate } from "@muster-town/core" (core's time.ts)` },
  // the four utcDay copies became utcDate: a new utcDay is the same helper under its old name
  { name: "utcDay", home: "packages/core/src/time.ts", use: `import { utcDate } from "@muster-town/core" (core's time.ts)` },
  { name: "emitTownHall", home: "packages/core/src/domain.ts", use: `emitTownHall from core's domain.ts` },
  { name: "csvCell", home: "packages/core/src/finance-ledger.ts", use: `import { csvCell } from "@muster-town/core" (core's finance-ledger.ts)` },
];

/** A top-level definition: `function x`, `async function x`, `const x`, `let x`, exported or not, at column 0. */
const DEF = /^(?:export\s+)?(?:(?:async\s+)?function\s*\*?\s*|(?:const|let|var)\s+)([A-Za-z_$][\w$]*)\b/;

/** Every shared helper: the exports of helpers.ts (read from the file, so a new helper is guarded at once) and ELSEWHERE. */
export function sharedHelpers(root: string): Shared[] {
  const names = readFileSync(join(root, HELPERS), "utf8").split("\n")
    .map((l) => (l.startsWith("export ") ? DEF.exec(l)?.[1] : undefined))
    .filter((n): n is string => !!n);
  return [...names.map((name) => ({ name, home: HELPERS, use: `import { ${name} } from "@muster-town/schema"` })), ...ELSEWHERE];
}

/** The allowlist: `<file> <name> <reason>` per line, `#` comments. A line with no reason is itself a problem. */
function allowed(root: string): { keys: Set<string>; problems: string[] } {
  const keys = new Set<string>();
  const problems: string[] = [];
  const path = join(root, ALLOW);
  if (!existsSync(path)) return { keys, problems };
  readFileSync(path, "utf8").split("\n").forEach((raw, i) => {
    const line = raw.replace(/#.*/, "").trim();
    if (!line) return;
    const [file, name, ...reason] = line.split(/\s+/);
    if (!name || !reason.join(" ").trim()) problems.push(`${ALLOW}:${i + 1}: each line is "<file> <name> <reason>": say why this copy is a deliberate variant`);
    else keys.add(`${file} ${name}`);
  });
  return { keys, problems };
}

function sourceFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return e.name === "node_modules" || e.name === "dist" ? [] : sourceFiles(p);
    return /\.(ts|tsx|mts|js|mjs)$/.test(e.name) && !e.name.endsWith(".d.ts") ? [p] : [];
  });
}

/** Every new local copy of a shared helper under packages/*\/src: `file:line: ...` lines, empty when there is none. */
export function helperCopyProblems(root: string): string[] {
  const shared = new Map(sharedHelpers(root).map((s) => [s.name, s]));
  const { keys, problems } = allowed(root);
  const pkgs = join(root, "packages");
  const files = existsSync(pkgs) ? readdirSync(pkgs).flatMap((p) => sourceFiles(join(pkgs, p, "src"))) : [];
  for (const abs of files.sort()) {
    const file = relative(root, abs);
    readFileSync(abs, "utf8").split("\n").forEach((line, i) => {
      const name = DEF.exec(line)?.[1];
      const s = name ? shared.get(name) : undefined;
      if (!s || s.home === file || keys.has(`${file} ${name}`)) return;
      problems.push(`${file}:${i + 1}: \`${name}\` is a copy of the shared helper in ${s.home}. Use it instead: ${s.use}. A deliberate variant goes in ${ALLOW} with its reason.`);
    });
  }
  return problems;
}
