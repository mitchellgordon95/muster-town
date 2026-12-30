# Invariants: browser and server errors

What must always hold for browser errors and the server's own errors (`packages/core/src/client-errors.ts`, the browser-errors table from `packages/core/migrations/131_client_errors.sql`, routes in `packages/server/src/client-errors.ts`, capture in `packages/web/src/clientErrors.ts` and `packages/web/src/panels/PanelBoundary.tsx`). Grant gr_cyqzweu6ed; server errors (migration 136, `reportServerError`, `GET /api/server-errors`) grant gr_v3vnp2goqj. The map row is in [docs/architecture.md](../architecture.md#map-the-system-in-10-minutes).

**Citation format** (checked by `npm run check:docs`, see `scripts/check-doc-refs.ts`): each invariant has one or more `- Test:` lines, the test file then the `it` text, copied exactly.

## Invariants

1. **One bug is one kind, deduped by signature.** The signature is the source, the message with ids, numbers, hex and URLs blanked, and the top stack frame without its build hash or line:col. The same bug on another build, doc or id adds one to its kind's count and takes the live commit as its last commit; only a new kind gets a row and a `client.error.new` event, at most 100 new kinds a UTC day.
   - Test: `packages/core/test/client-errors.test.ts` › `property: the signature ignores which id or number an occurrence carried, and stays short`
   - Test: `packages/core/test/client-errors.test.ts` › `counts a known kind, takes the live commit as its last, and appends client.error.new only for a new kind`
   - Test: `packages/core/test/client-errors.test.ts` › `keeps at most MAX_NEW_KINDS_PER_DAY new kinds a UTC day; a known kind still counts`
2. **No user text or identity is stored.** A post keeps only its source, normalized message, top frame, a panel kind from a fixed pattern and the route with ids blanked and its query dropped; quoted text over 40 characters becomes "…"; extra fields (a user id) are dropped; the client IP is used only for the rate limit and never stored or listed.
   - Test: `packages/core/test/client-errors.test.ts` › `blanks ids, numbers, hashes, URLs and long quoted text in a message`
   - Test: `packages/core/test/client-errors.test.ts` › `refuses a post with no known source or no message; keeps only a panel kind and a route with ids blanked`
   - Test: `packages/server/test/client-errors.test.ts` › `records a guest's sendBeacon post (text/plain) with the live commit; a repeat counts, no new kind; GET is public`
3. **`newSinceDeploy` counts the kinds first seen since the running server started.** `GET /api/client-errors` marks each listed kind `newSinceDeploy` when its `firstSeen` is at or after `world.host.startedAt` and gives their number; an unknown start marks none. A parked step checks `GET /api/client-errors /newSinceDeploy 0` after its deploy.
   - Test: `packages/core/test/client-errors.test.ts` › `marks kinds first seen since the running server started, and counts them as newSinceDeploy`
4. **A server error is one kind by where it was caught.** Every server catch site (the 500 branch of the error handler, the runtime's tick phases and background jobs, the GitHub poller, MCP and WS handlers, event listeners, live and claim checks, an uncaught error or unhandled rejection) calls `reportServerError(where, err)`: it prints the line to stdout as before, then counts it in the same table with side `server`. The signature is `where` (a 500's route pattern, never its URL; the runtime's label, ids and numbers blanked), the normalized message and the town's own top frame (Node internals and dependencies skipped). A new kind appends `server.error.new`; the cap of 100 new kinds a UTC day is per side, so a server flood never hides a browser kind. `GET /api/server-errors` (public) lists the last 24 h with `newSinceDeploy` (`?hours=` 1 to 720 widens it: a seven-day read is `?hours=168`); a 4xx is never counted. Reporting never throws.
   - Test: `packages/core/test/client-errors.test.ts` › `signs a server stack by where, the message and the town's own top frame (dependencies and node internals skipped)`
   - Test: `packages/core/test/client-errors.test.ts` › `counts server kinds apart from browser kinds, appends server.error.new on a new one, and caps new kinds a day per side`
   - Test: `packages/core/test/client-errors.test.ts` › `reportServerError prints the line, counts it in the default world, and never throws (a closed database is dropped)`
   - Test: `packages/server/test/client-errors.test.ts` › `a 500 is counted as a server error kind under its route pattern, not its URL; GET /api/server-errors is public (gr_v3vnp2goqj)`
   - Test: `packages/runtime/test/presence.test.ts` › `a failed tick phase is printed as before and counted as a server error kind under its label`
