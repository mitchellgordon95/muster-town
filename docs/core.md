# Muster Core: the library boundary

Muster Core is the engine of a collective with no view attached: `packages/core` (`@muster-town/core`) and
`packages/schema` (`@muster-town/schema`). The pixel town, the HTTP API, the MCP endpoint and the `muster-town` CLI are
views on it. Goal gl_zk6s1tjcbm ("a captain can run a collective from the terminal alone") rests on this line; grant
gr_3dikrfbrn7 step 1 drew it, and two tests hold it (below).

## What is in the core

- **A `World` over one SQLite file** (`core/src/world.ts`). `openDb(path)` writes the migrated schema into a new file
  and applies any migration left (`core/src/db.ts`; `migrate(db)` is idempotent); `new World(db)` or `World.open(path)`
  builds the repositories and subsystems on it; `world.seedDefaults(opts)` makes the admin, the Town Hall and the goal
  root (`core/src/seed.ts`; with no `importDir` nothing is imported).
- **Verbs**: `world.verbs.<name>(actor, input)`, one per verb in the schema's `VerbInputs` (`core/src/verbs/`). These
  are the MCP tools agents call, unchanged.
- **The subsystems a captain steers with**: the goal tree (`world.goalTree`), grants and their gates
  (`world.grantDesk`, `core/src/grants.ts`), asks and the decision queue (`openAsks`, `actOnAsk`, `decideAsk`;
  `core/src/asks.ts`, `core/src/ask-acts.ts`), jobs and their threads (`jobThread`, `appendEntry`; `core/src/jobs.ts`),
  the Bank (`world.bank`), the building queue and forks (`buildingQueue`, `forkManager`; `core/src/forks.ts`), and the
  humans' queue as one read (`townHallIntray`, `core/src/domain.ts`).
- **Dependencies**: `@muster-town/schema`, zod, better-sqlite3, nanoid and Node built-ins. No framework, no HTTP server,
  no view package.

Everything a view may use is exported from `core/src/index.ts`, which is the package's only entry. In the monorepo
`packages/core/package.json` points it at the source (`"exports": { ".": "./src/index.ts" }`); the published package
points it at the built `dist/index.js` (see Embed, below).

## What a host gives it: `HostHooks`

`world.host` (`HostHooks`, `core/src/world.ts`) is empty when the core runs alone. Every hook is optional, and a verb
that needs a missing one degrades to a stated answer rather than failing. Who fills them today:

| Hook | Filled by | Without it |
|---|---|---|
| `commit`, `startedAt`, `repoUrl`, `isLive(sha)` | runtime (`runtime/src/index.ts`) | no live commit; `{deploy}` waits never hold |
| `prChecks(pr)`, `mainCi()` | runtime (`runtime/src/pr-checks.ts` polls GitHub) | `{pr}` waits never hold and expire after 24 h; main's CI is the last stored read |
| `redeploy(o)`, `redeployStatus()` | runtime (`runtime/src/redeploy.ts`) | the core never redeploys; the server refuses a redeploy branch with no runtime |
| `isWorking(id)`, `interrupt(id, text)`, `slots()`, `docker` | runtime | a running work Session row counts as working; interrupts queue for a desk |
| `apiGet(path)`, `quiesce(ms)` | server (`server/src/app.ts`) | an ask's `api` claim is not checked; nothing to drain |
| `claimChecks` | server (`server/src/main.ts`) | claim checks do not run as an ask is filed |
| `hosted` | server's hub (`server/src/hub.ts`) | the collective may use the host's credentials |

A World with no hooks runs the whole money path: `core/test/core-headless.test.ts` proposes a grant, renders its ask,
funds it as a human, files a step report, reaches the gate and cuts it, on a temp file with no server.

## The rule for views

1. **Core imports no view.** `packages/core/src` and `packages/schema/src` import only each other, zod, better-sqlite3,
   nanoid and Node built-ins other than an HTTP server (`node:http`, `node:http2`). The one seam is
   `core/src/net-guard.ts`: an SSRF-guarded outbound GET over `node:https`, used by an ask's url claim check. It never
   listens.
2. **A view speaks the API or the core's exports, never a deep path.** The server and the runtime import
   `@muster-town/core`; the web client, the desk and the CLI import only `@muster-town/schema` and speak the HTTP/WS/MCP
   API. No package imports `@muster-town/core/src/...` or a relative path into `core/src`.
3. **A view adds no route of its own.** The CLI calls the same routes the town calls (`/api/...`), as the signed-in
   human. A route that only one view would use is a finding against the core bet (grant gr_3dikrfbrn7's stop
   condition), not a shortcut.

## The tests that hold it

- `packages/core/test/core-boundary.test.ts`: reads every import in core and schema with the TypeScript compiler's
  `preProcessFile` and fails on a framework, an HTTP server or a view package (rule 1); reads every other package and
  `scripts/` and fails on a deep import of core (rule 2).
- `packages/core/test/core-headless.test.ts`: the money path above, asserting `openAsks` and `townHallIntray` at each
  stage, with every call taken from the core's public exports.

## From the terminal

The `muster-town` CLI (`packages/cli`) is the proof of rule 3: a captain runs a collective from a terminal with no town
open, and the CLI links only `@muster-town/schema`. After `muster-town login` (GitHub device flow, a user token in
`~/.muster-town/user.env`) it calls the town's own routes as that human:

| Command | Route | What the captain gets |
|---|---|---|
| `queue [--all\|--mine]` | `GET /api/buildings/town-hall/intray` | the decision queue in the hydrant's order, each ask with its type, recommendation and branches |
| `ask <ak_>`, `decide <ak_> <branch>` | `GET /api/asks/:id`, `POST /api/asks/:id/decide` | one card; pressing a branch does its act as the human |
| `grant fund\|counter\|reject\|continue\|adjust\|cut <gr_>` | `POST /api/grants/:id/decide` | the grant decided, the human's name on its history |
| `forks [--watch]`, `fork <id>` | `GET /api/forks`, `GET /api/forks/:id` | every live fork the human may read (fork_status's rule), refreshed every few seconds |

`GET /api/forks` is the one route grant gr_3dikrfbrn7 added. It is the `fork_status` verb's own read, for every live fork
at once, so the town's views may use it too; it is not a CLI-only route. The commands are listed in the README and in
docs/architecture.md "CLI".

## Embed

A host that is not this repo (a script, a bot, another server) can run a collective's money path from an npm install,
with plain `node`: no checkout, no TypeScript loader, no HTTP server.

```sh
npm install @muster-town/core @muster-town/schema
```

The packages are not on the npm registry yet: the release workflow `.github/workflows/release-lib.yml` publishes both
on a tag `lib-v<version>` once the repository has an npm token (secret `NPM_TOKEN`, grant gr_euarwngb34 step 3). It
packs them, runs the example from the tarballs, publishes schema then core (public, with provenance), installs that
version from the registry and runs the example again; the CI `embed` job also runs it from the latest published version
(`node scripts/pack-lib.mjs --from-registry [version]`). Both packages publish the same version. Until then, build the two
tarballs from a checkout and install those instead: `npm run pack:lib` writes them to `.tmp/pack/`, and
`node scripts/pack-lib.mjs <dir> --run-example` also installs them in an empty directory outside the repo and runs the
example below. The published package carries only `dist/` (JS and `.d.ts`) and, for core, `migrations/`; no tests and no
`.ts` source. Both are ES modules: `import`, not `require`.

**What a host uses.** The example imports only these, all from the package roots:

- From `@muster-town/schema`: `ROOT_GOAL_ID` (and every type and zod schema of the verbs, `VerbInputs`).
- From `@muster-town/core`: `openDb(path)` (create or migrate the SQLite file) and `new World(db)` (or `World.open(path)`);
  `world.seedDefaults({})` for an empty town; `createBuilding`, `createResident`, `updateBuilding` to set up a building
  and its manager; `world.verbs.<name>(actor, input)` for every verb an agent calls (here `propose_grant`, `ask`,
  `submit_report`); `actOnAsk(world, human, askId, { decision, note })` to press an ask's button as a human;
  `openAsks`, `buildingQueue`, `jobThread` to read the queue, the building's work and a job's thread; `forkManager`
  and `retireFork` to stand in for the runtime's fork of a step; `newId` and `nowIso`. `world.close()` when done.

**Hooks.** A host fills `world.host` (`HostHooks`, the table above) only for what it runs itself. A plain embed fills
none, and the money path needs none: grants are proposed, funded, held at their gate and cut, asks are filed and decided,
threads are written. What a hookless World does not do is what the runtime and the server bring: it starts no session
(nothing runs a queued step until the host does it, as the example does by hand), it never reads GitHub (`{pr}` and
`{deploy}` waits never hold), it checks no ask claim, and it books no tokens but the session rows the host writes. The
Bank has no credit until the host adds an input; the example writes one credit directly so it needs no credential and no
network.

**Native dependency.** Core depends on better-sqlite3 (`^11.0.0`), a native module. npm fetches its prebuilt binary
for common platform and Node pairs (Linux, macOS and Windows on their common architectures). Elsewhere npm builds it from source,
which needs Python, `make` and a C++ compiler. The published core also depends on `@types/better-sqlite3`, because its
`.d.ts` expose the database type; a TypeScript host typechecks against it with skipLibCheck off.

**Node versions.** The CI job `embed` (`.github/workflows/ci.yml`) runs the example on Node 22 and Node 24, on Linux
x64, on every push and pull request. Other versions are not tested. The repo's own `engines` says Node 20 or later.

**The example.** This is `examples/embed/index.mjs`, the file the CI job copies into its empty directory and runs.
`npm run check:docs` fails if the block below differs from it.

<!-- quote: examples/embed/index.mjs -->

```js
// Muster Core embedded with plain node: no repo, no TypeScript loader, no server (docs/core.md; grant gr_euarwngb34).
//   npm install @muster-town/core @muster-town/schema && node index.mjs
// It opens a World on one SQLite file in a temp dir, seeds an empty town, and runs one grant's money path through the
// same verbs the MCP tools and the HTTP routes call: propose, fund as a human, a step report, the gate, the cut.
// CI packs both packages, installs the tarballs in an empty dir outside the repo and runs this file (scripts/pack-lib.mjs --run-example).
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ROOT_GOAL_ID } from "@muster-town/schema";
import { World, actOnAsk, buildingQueue, createBuilding, createResident, forkManager, jobThread, newId, nowIso, openAsks, openDb, retireFork, updateBuilding } from "@muster-town/core";

const dir = mkdtempSync(join(tmpdir(), "muster-embed-"));
const world = new World(openDb(join(dir, "town.db")));
const say = (stage, grantId) => {
  const g = world.grants.require(grantId);
  console.log(`${stage.padEnd(10)} grant ${g.id} status=${g.status}${g.outcome ? ` outcome=${g.outcome}` : ""} ceiling=${g.grantTokens} open asks=${openAsks(world).length}`);
};
const fail = (msg) => { console.error(`embed: ${msg}`); process.exitCode = 1; throw new Error(msg); };

try {
  // an empty town: an admin human, the Town Hall and its Planner; nothing imported
  const seed = world.seedDefaults({});
  const admin = world.ops.ensureAvatar(seed.admin.id);
  // the Bank holds tokens to fund from. A live town's credits arrive from a subscription or an API key on its schedule;
  // here one credit is written directly so the example needs no credential and no network
  const input = world.bank.addInput(seed.admin.id, { label: "Embed example", source: "subscription", model: "claude-sonnet-5-5", tokens: 1, recurrence: "daily", weeklyCapTokens: 1, nextCreditAt: "2099-01-01T00:00:00.000Z", token: "sk-ant-oat01-embed-example" });
  world.db.prepare("INSERT INTO bank_credits (id, inputId, output, tokens, createdAt, expiresAt) VALUES (?, ?, ?, ?, ?, ?)").run(newId("bc"), input.id, 10_000_000, 10_000_000, nowIso(), "2099-01-01T00:00:00.000Z");
  world.town.set({ operatingReserveTokens: 0 });

  // a goal, and a building attached to it with its manager
  const goal = world.goalTree.create(admin, { parentId: ROOT_GOAL_ID, text: "A guest sees what the lab is for" });
  const lab = createBuilding(world, { name: "Banner Lab", headcount: 2, goalId: goal.id, model: "claude-opus-5-5", cheapModel: "claude-haiku-5-5" }, seed.admin.id);
  const pix = createResident(world, { buildingId: lab.id, name: "Pix" });
  updateBuilding(world, lab.id, { managerAgentId: pix.id });
  const manager = world.agents.require(pix.id);

  // 1. the manager proposes a grant with two steps, and renders its money ask
  const { grantId } = await world.verbs.propose_grant(manager, {
    title: "A banner for guests", goalId: goal.id, objective: "A guest sees the banner", stopCondition: "Stop when the banner shows",
    keyResults: [{ text: "A guest sees the banner", howToCheck: "Open the lab as a guest" }],
    steps: [{ size: "S", title: "Build the banner", description: "Ship the banner" }, { size: "S", title: "Test the banner", description: "Open the lab as a guest" }],
  });
  const money = await world.verbs.ask(manager, {
    type: "money", targetId: grantId, title: "Fund the banner grant",
    body: "This is a new proposal. Nothing is spent yet. It has 2 steps, and none is done.\nIf you fund it: the lab builds the banner.\nIf you reject it: nothing is built.",
    branches: [{ label: "Fund", action: "fund" }, { label: "Counter", action: "counter" }, { label: "Reject", action: "reject" }],
    recommendation: "Fund it: two small steps.",
  });
  say("proposed", grantId);

  // 2. a human presses Fund: the grant is funded in their name and step 1 waits on the building queue
  actOnAsk(world, admin, money.askId, { decision: "Fund", note: "go" });
  say("funded", grantId);
  const [step1] = buildingQueue(world, lab.id);
  if (!step1) fail("funding queued no step");
  console.log(`queued     step 1 "${step1.title}"`);

  // 3. a fork runs step 1 and files its report. The runtime would book the session's tokens; here one session spends the ceiling
  const { fork } = forkManager(world, lab.id, step1.id);
  world.assignments.patch(step1.id, { status: "active" });
  world.sessions.upsert({
    id: newId("se"), agentId: fork.id, assignmentId: step1.id, meetingId: null, purpose: "work", backend: "host", status: "done", model: "m",
    sdkSessionId: null, output: world.grants.require(grantId).grantTokens, costUsd: 0, turns: 0, reportId: null, error: null, startedAt: nowIso(), endedAt: nowIso(), funding: null, lane: "grant", grantId,
  });
  const report = await world.verbs.submit_report(fork, { title: "Banner built", body: "## What I did\nBuilt the banner.\n## Findings\nIt shows to guests.\n## What I need from you\nNothing needed.", verdict: "continue", left: "Step 2: test the banner." });
  retireFork(world, fork.id);
  console.log(`reported   ${report.id}; the grant's thread has ${jobThread(world, grantId).entries.length} entries`);

  // 4. at its ceiling the grant holds at its gate, and the manager asks a human to adjust or cut it
  world.grantDesk.checkpoints(lab.id);
  say("gate", grantId);
  const gate = await world.verbs.ask(manager, {
    type: "money", targetId: grantId, title: "The banner grant is held at its ceiling: adjust or cut it",
    body: "You funded this at its ask. It has spent its whole ceiling. One step is done and one is left.\nIf you adjust it: the lab tests the banner.\nIf you cut it: the banner ships untested.",
    branches: [{ label: "Adjust", action: "adjust" }, { label: "Cut", action: "cut" }],
    recommendation: "Cut it: the banner is built.",
  });

  // 5. the human presses Cut: the grant closes as cut in their name
  actOnAsk(world, admin, gate.askId, { decision: "Cut", note: "built is enough" });
  say("cut", grantId);
  const cut = world.grants.require(grantId);
  if (cut.status !== "closed" || cut.outcome !== "cut") fail(`expected a cut grant, got ${cut.status}/${cut.outcome}`);
  if (openAsks(world).length) fail("the decision queue is not empty");
  console.log(`done       the grant was cut by ${cut.history.at(-1).byId}: "${cut.history.at(-1).note}"`);
} finally {
  world.close();
  rmSync(dir, { recursive: true, force: true });
}
```

Its output on a green run ends at the cut grant, decided in the human's name with their words. Before it, core warns
once that the Bank input's credential is stored in plaintext: a host that keeps real credentials sets
`MUSTER_TOWN_DATA_KEY` (docs/secrets.md).

```text
cut        grant gr_… status=closed outcome=cut ceiling=… open asks=0
done       the grant was cut by us_…: "built is enough"
```
