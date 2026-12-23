#!/usr/bin/env node
// Pack Muster Core as a library anyone can embed (docs/core.md; grant gr_euarwngb34): build @muster-town/schema and
// @muster-town/core to JS + .d.ts (each package's tsconfig.build.json) and `npm pack` each from a staging dir whose
// package.json points main, types and exports at dist/. The packages' own package.json keep pointing at src/, so the
// monorepo (tsx, vitest, vite, the server bundle) runs the sources with no build step and no export condition.
//
//   node scripts/pack-lib.mjs [outDir]                 build and pack both tarballs into outDir (default .tmp/pack)
//   node scripts/pack-lib.mjs [outDir] --run-example   then install them in an empty dir outside the repo and run
//                                                      examples/embed/index.mjs with plain node (the CI embed job)
//   node scripts/pack-lib.mjs [outDir] --publish       pack, then `npm publish` each tarball, public (the release workflow,
//                                                      .github/workflows/release-lib.yml, with NODE_AUTH_TOKEN set)
//   node scripts/pack-lib.mjs --from-registry [ver]    build nothing: install @muster-town/core@ver (default latest) from
//                                                      the npm registry in an empty dir and run the example; with no
//                                                      version and nothing published yet it says so and exits 0
// Plain node on purpose: it must run where nothing but node and npm are installed.
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const runExample = args.includes("--run-example");
const publish = args.includes("--publish");
const fromRegistry = args.includes("--from-registry");
const OUT = resolve(args.find((a) => !a.startsWith("--")) ?? join(ROOT, ".tmp", "pack"));
const PACKAGES = ["schema", "core"]; // schema first: core's tarball depends on its version
const run = (cmd, argv, cwd) => execFileSync(cmd, argv, { cwd, stdio: ["ignore", "pipe", "inherit"], encoding: "utf8" });

function packAll() {
  mkdirSync(OUT, { recursive: true });
  const versions = {};
  const tarballs = [];
  for (const name of PACKAGES) {
    const pkgDir = join(ROOT, "packages", name);
    const pkg = JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8"));
    versions[pkg.name] = pkg.version;
    rmSync(join(pkgDir, "dist"), { recursive: true, force: true });
    run(join(ROOT, "node_modules", ".bin", "tsc"), ["-p", "tsconfig.build.json"], pkgDir);

    // the published package.json: dist/ for main, types and exports; only `files` packed; workspace "*" pinned to the version
    // (and the @types/* of a runtime dependency, since the .d.ts expose its types: core's DB is a better-sqlite3 Database)
    const deps = Object.fromEntries(Object.entries(pkg.dependencies ?? {}).map(([d, v]) => [d, versions[d] ?? v]));
    for (const [d, v] of Object.entries(pkg.devDependencies ?? {})) if (d.startsWith("@types/") && d.slice(7) in deps) deps[d] = v;
    const { private: _p, scripts: _s, devDependencies: _d, main: _m, types: _t, exports: _e, ...rest } = pkg;
    const published = { ...rest, main: "./dist/index.js", types: "./dist/index.d.ts", exports: { ".": { types: "./dist/index.d.ts", default: "./dist/index.js" } }, dependencies: deps };
    if (!published.files?.length) throw new Error(`packages/${name}/package.json has no "files" list`);
    const stage = mkdtempSync(join(tmpdir(), `muster-pack-${name}-`));
    for (const f of published.files) cpSync(join(pkgDir, f), join(stage, f), { recursive: true });
    cpSync(join(ROOT, "LICENSE"), join(stage, "LICENSE"));
    writeFileSync(join(stage, "package.json"), JSON.stringify(published, null, 2) + "\n");
    const [packed] = JSON.parse(run("npm", ["pack", "--json", "--pack-destination", OUT], stage));
    rmSync(stage, { recursive: true, force: true });

    // a tarball ships no tests and no TypeScript source, only JS and its .d.ts
    const bad = packed.files.map((f) => f.path).filter((p) => /(^|\/)test\/|\.test\.|(?<!\.d)\.ts$/.test(p));
    if (bad.length) throw new Error(`${packed.filename} packs ${bad.length} file(s) it must not: ${bad.slice(0, 5).join(", ")}`);
    console.log(`packed ${packed.filename}: ${packed.entryCount} files, ${packed.size} B (no test or .ts source files)`);
    tarballs.push(join(OUT, packed.filename));
  }
  return tarballs;
}

// an empty project outside the repo (nothing resolves from the monorepo's node_modules): `npm install <specs>`
// (tarball paths or registry names), then the example with plain node
function runExampleWith(specs) {
  const app = mkdtempSync(join(tmpdir(), "muster-embed-app-"));
  if (app.startsWith(ROOT)) throw new Error(`the example dir ${app} is inside the repo`);
  writeFileSync(join(app, "package.json"), JSON.stringify({ name: "embed-example", private: true, type: "module" }, null, 2) + "\n");
  console.log(`installing ${specs.map((t) => t.split("/").pop()).join(" ")} in ${app}`);
  execFileSync("npm", ["install", "--no-audit", "--no-fund", ...specs], { cwd: app, stdio: "inherit" });
  cpSync(join(ROOT, "examples", "embed", "index.mjs"), join(app, "index.mjs"));
  console.log(`node ${process.version} index.mjs`);
  execFileSync(process.execPath, ["index.mjs"], { cwd: app, stdio: "inherit", env: { ...process.env, NODE_OPTIONS: "" } });
  if (!existsSync(join(app, "node_modules", "@muster-town", "core", "dist", "index.js"))) throw new Error(`core resolved from somewhere other than ${specs.join(" ")}`);
  rmSync(app, { recursive: true, force: true });
}

// publish what was just packed and checked: schema first, since core's tarball depends on its version
function publishTarballs(tarballs) {
  for (const t of tarballs) {
    const argv = ["publish", t, "--access", "public"];
    if (process.env.GITHUB_ACTIONS === "true") argv.push("--provenance"); // signed by the workflow's OIDC token
    console.log(`npm ${argv.join(" ")}`);
    execFileSync("npm", argv, { stdio: "inherit" });
  }
}

// the registry route a stranger takes: the install line docs/core.md "Embed" gives (core and schema publish in lockstep)
function registryVersion(spec) {
  try {
    const out = execFileSync("npm", ["view", spec, "version"], { stdio: ["ignore", "pipe", "ignore"], encoding: "utf8" });
    return out.trim().split("\n").pop().replace(/^.*'(.*)'$/, "$1");
  } catch {
    return null; // E404: not on the registry
  }
}

if (fromRegistry) {
  const asked = args[args.indexOf("--from-registry") + 1];
  const want = asked && !asked.startsWith("--") ? asked : null;
  const version = registryVersion(`@muster-town/core@${want ?? "latest"}`);
  if (!version) {
    if (want) throw new Error(`@muster-town/core@${want} is not on the npm registry`);
    console.log("@muster-town/core is not on the npm registry yet: nothing to install (grant gr_euarwngb34 step 3 publishes it)");
    process.exit(0);
  }
  console.log(`@muster-town/core@${version} is on the registry`);
  runExampleWith([`@muster-town/core@${version}`, `@muster-town/schema@${version}`]);
  process.exit(0);
}

const tarballs = packAll();
if (runExample) runExampleWith(tarballs);
if (publish) publishTarballs(tarballs);
