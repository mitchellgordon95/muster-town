/**
 * Muster Core's library boundary (docs/core.md, grant gr_3dikrfbrn7 step 1, kr_82w5z2h3ho). Two rules, read from the
 * source text so they hold without building anything:
 * 1. packages/core/src and packages/schema/src import no framework and no view: only each other, zod, better-sqlite3,
 *    nanoid and Node built-ins other than an HTTP server. The one seam is net-guard.ts, the SSRF-guarded outbound GET
 *    (node:https `get`) that an ask's url claim check uses; it never listens.
 * 2. No other package reaches inside the core: server, runtime, desk, web and cli import `@muster-town/core` (its
 *    index, packages/core/src/index.ts) and never `@muster-town/core/src/...` or a relative path into core/src.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const PACKAGES = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const REPO = resolve(PACKAGES, "..");

function sources(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "dist" || name.startsWith(".")) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...sources(p));
    else if (/\.(ts|tsx|mts|js|mjs)$/.test(name) && !name.endsWith(".d.ts")) out.push(p);
  }
  return out;
}

/** Every module specifier a file imports or re-exports (static, bare, `export … from` and dynamic `import()`), as the TypeScript compiler reads it. */
function specifiers(text: string): string[] {
  return ts.preProcessFile(text, true, true).importedFiles.map((f) => f.fileName);
}

/** What core and schema may import besides their own relative paths. */
const ALLOWED_PACKAGES = new Set(["@muster-town/schema", "zod", "better-sqlite3", "nanoid"]);
/** Node built-ins that serve HTTP: a view's, never the core's. */
const SERVER_BUILTINS = new Set(["node:http", "node:http2", "http", "http2"]);
/** The one seam: an outbound, SSRF-guarded GET for claim checks (it never listens). */
const SEAMS: Record<string, string[]> = { "core/src/net-guard.ts": ["node:https"] };

function violation(file: string, spec: string): string | null {
  if (spec.startsWith(".")) return null;
  const rel = relative(PACKAGES, file);
  if (SEAMS[rel]?.includes(spec)) return null;
  if (spec === "https" || spec === "node:https") return `${rel} imports ${spec}: only the seam ${Object.keys(SEAMS).join(", ")} may`;
  if (SERVER_BUILTINS.has(spec)) return `${rel} imports ${spec}: an HTTP server belongs to a view (packages/server)`;
  if (spec.startsWith("node:")) return null;
  if (ALLOWED_PACKAGES.has(spec)) return null;
  return `${rel} imports ${spec}: core and schema import only ${[...ALLOWED_PACKAGES].join(", ")} and Node built-ins`;
}

describe("Muster Core's library boundary (docs/core.md)", () => {
  it("the specifier reader sees static, re-export, bare and dynamic imports, and skips comments", () => {
    expect(specifiers(`import { a } from "./a.ts";\nexport { b } from "fastify";\nimport "node:http";\nconst c = await import("@muster-town/web");\n// import x from "react"\n/* import y from "ws" */`))
      .toEqual(["./a.ts", "fastify", "node:http", "@muster-town/web"]);
  });

  it("core and schema import no framework, no HTTP server and no view package; the only seam is net-guard.ts", () => {
    const files = [...sources(join(PACKAGES, "core/src")), ...sources(join(PACKAGES, "schema/src"))];
    expect(files.length).toBeGreaterThan(100);
    const bad = files.flatMap((f) => specifiers(readFileSync(f, "utf8")).map((s) => violation(f, s)).filter((v): v is string => !!v));
    expect(bad).toEqual([]);
    // the rule bites: what a view would import is refused
    for (const spec of ["fastify", "@fastify/websocket", "node:http", "@muster-town/server", "@muster-town/runtime", "@muster-town/desk", "@muster-town/web", "@muster-town/cli", "react", "ws"]) {
      expect(violation(join(PACKAGES, "core/src/grants.ts"), spec), spec).not.toBeNull();
    }
    expect(violation(join(PACKAGES, "core/src/grants.ts"), "node:https")).not.toBeNull();
    expect(violation(join(PACKAGES, "core/src/net-guard.ts"), "node:https")).toBeNull();
  });

  it("no other package imports core by a deep path: only @muster-town/core (its index)", () => {
    const dirs = readdirSync(PACKAGES).filter((p) => p !== "core" && statSync(join(PACKAGES, p)).isDirectory());
    expect(dirs).toEqual(expect.arrayContaining(["server", "runtime", "desk", "web", "cli"]));
    const files = [...dirs.flatMap((p) => sources(join(PACKAGES, p))), ...sources(join(REPO, "scripts"))];
    const coreSrc = join(PACKAGES, "core/src");
    const bad = files.flatMap((f) => specifiers(readFileSync(f, "utf8")).flatMap((s) => {
      const deep = s.startsWith("@muster-town/core/") || (s.startsWith(".") && resolve(dirname(f), s).startsWith(coreSrc));
      return deep ? [`${relative(REPO, f)} imports ${s}: import from "@muster-town/core" instead`] : [];
    }));
    expect(bad).toEqual([]);
  });
});
