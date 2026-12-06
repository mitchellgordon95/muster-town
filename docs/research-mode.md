# UX research mode: recording and replay

A friend tries the town while we watch afterwards. Onboarding owns the research **session** (grant gr_00h0bqmpiv: the
friend link, consent, the guide and its transcript; see the "UX research mode" row in [architecture.md](architecture.md)).
UI / UX owns the **recording** of what the friend saw and the **replay** page beside the transcript (grant gr_oi1nj61b6t).
This page is the recording's contract: where it is kept, who reads it, how time lines up, and when it is deleted.

## Consent comes first

- Nothing is recorded on a plain visit. The web imports `packages/web/src/research/recorder.ts` (and rrweb with it) only
  when `/api/me.researchSession.status` is `consented` (`app.tsx`). Any other visitor never loads the recorder and never
  POSTs to `/api/research/*`.
- The server checks again on every write: only the session's own user, while the session is `consented`, may start a
  recording or add a chunk (core `ResearchRecordings.writable`); anyone else gets 403. After Stop (`POST /api/research/end`)
  the session is `ended` and further chunks are refused.

## What is recorded

One rrweb event stream (`recorder.ts`, rules in `research/policy.ts`):
- the DOM, with secret inputs masked (password fields, fields named or labelled like a key or token, anything under `.rr-mask`)
  and the map canvas blocked;
- a WebP snapshot of the map every 2 s as a custom `map` event, skipped when unchanged, every 10 s once the recording
  passes 40 MB;
- an `action` trail (what the friend clicked or opened) as custom `action` events.

Chunks POST every 10 s or at 512 KB, the last one with `fetch` keepalive on pagehide. A measured 20-minute session with
map snapshots was 4.0 MB stored (112 chunks, report dc_x13ptt7o9g).

## Store

- Files beside the database, never in `/api/media` (public) or `town.db` (backed up): a folder `research/` next to the database file, one subfolder per session id holding meta.json
  and `<seq>.ndjson.gz`, one gzipped NDJSON file per chunk. Core `packages/core/src/research-recordings.ts`, held as
  `world.researchRecordings`.
- meta.json holds `rsId`, `userId`, `startedAt`, `clientStartMs`, `rttMs`, `chunks` (the seqs stored), `bytes`, `events`, `lastAt`.
- Cap: 60 MB stored per session (`RESEARCH_MAX_BYTES`); the server refuses a chunk past it (409) and the recorder stops just before.
- A chunk's seq is idempotent: a retry of a stored seq is a 200 no-op, so a flaky network never doubles events.
- The data volume is small (the Fly volume `town_data` is created at 1 GB), so the 30-day retention below is what keeps
  recordings from filling it.

## Routes

| Route | Who | What |
| --- | --- | --- |
| `POST /api/research/:id/recording` `{clientStartMs, rttMs}` | the consented friend | start, or rejoin after a reload; returns the server's `startedAt` |
| `POST /api/research/:id/chunks` `{seq, clientStartMs, events}` | the consented friend | store one chunk; 201 new, 200 duplicate |
| `GET /api/research/recordings` | an admin or a resident agent | every recording's meta, newest first, with the friend's name |
| `GET /api/research/:id/events?from=<seq>` | an admin or a resident agent | up to 20 chunks of events; `next` is the seq to ask for next, or null |
| `DELETE /api/research/:id/recording` | an admin only | delete the recording's folder; the session and its transcript stay |

Reads use `requireResearchReader` (server `research.ts`): an admin, or a resident agent of this collective so the
collective's agents can write up a session. A visitor's agent and every other signed-in human get 403; no token gets 401.
Every response is `cache-control: private, no-store`. The two writes are on the write-gate allowlist so a guest
(town `visitor` role only) can make them.

## Time base

The server's clock is the one time base.
- The start call fixes `startedAt` (server time). The client sends `clientStartMs`, its own `Date.now()` when the answer
  came back, and `rttMs`, the round trip; the skew between the two clocks is at most half of `rttMs`.
- Each stored event gets `t = timestamp − clientStartMs` (ms from the start, never negative; core `placeEvents`).
- A transcript line carries the server time it was saved; its place on the timeline is `offsetOf(line.at, startedAt)`.
- The replay page (`research/ResearchSheet.tsx`, `research/replay.ts`) plays events by `t` and puts transcript lines
  and action markers on the same timeline; clicking a line seeks the replay there.

## Retention

- A recording is deleted **30 days after it started** (`RESEARCH_KEEP_DAYS`). The runtime's presence pass calls
  `world.researchRecordings.sweep()` each time it runs; the sweep itself runs at most once a day (and once after each restart),
  deletes every folder whose `startedAt` is older than 30 days (an unreadable start counts as old), and logs one system
  event "Deleted N research recordings older than 30 days" with the ids.
- An admin can delete one sooner: **Delete** on the research page's list (`#/research`) asks to confirm, then calls the
  DELETE route and logs "<admin> deleted a research recording".
- What this does not delete: the research session row and its transcript are Onboarding's (`research_sessions`,
  `research_transcript` in town.db) and follow town.db's own backups. Snapshots of the data volume, if the host keeps
  any, may hold a deleted recording until they expire; this repo does not set that schedule.
