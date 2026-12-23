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

Everything a view may use is exported from `core/src/index.ts`, which is the package's only entry
(`"exports": { ".": "./src/index.ts" }`).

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
