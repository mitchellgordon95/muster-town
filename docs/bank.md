# The Bank: token counters

Bank grant gr_iq5m7dug56 moves the Bank from one raw token number to what tokens actually cost. Plan: dc_2uqmfdittg. Step 1 (this note) records the breakdown everywhere; step 2 (`adjustedOutputTokens` in `core/src/bank.ts`) puts a price on it. Step 2 derives the adjusted figure; step 3 (below) enters, books, compares and shows every Bank figure in it.

## The five counters (step 1)

Every row the Bank books keeps five counters: `input`, `output`, `cacheRead`, `cacheWrite5m`, `cacheWrite1h` (`TOKEN_KINDS` in `packages/schema/src/tokens.ts`).

| table | counters | raw total (generated, never written) |
|---|---|---|
| `sessions` | the five | `tokens` |
| `usage` (ledger behind tokens today / all time) | the five | `tokens` |
| `bank_credits` | the five | `tokens` |
| `bank_debits` | the five | `tokens` |
| `allocations` (what each has paid for) | `spentInput` … `spentCacheWrite1h` | `spentTokens` |

The raw total is a SQLite generated column, the sum of the five (migration `034_token_counters.sql`), so it can't drift. `Table` (core) reads generated columns but never writes them and re-reads a row after each upsert. A pool's balance is still derived from credits minus debits. Bank inputs and allocation sizes stay raw numbers until step 3.

Booking: `Budget.charge` / `recordUsage` take the counters; `Bank.drawTokens` splits them across debits in proportion (`sliceTokens`, largest remainder), so each kind's debits plus the allocation's spend add up to the charge.

Events: `session.ended` carries `model`, `tokens` and the five counters, plus `byModel` when the session reported per-model usage. `bank.input` and `bank.credited` carry the five as well.

## Where the counters come from

The desk (`packages/desk/src/run.ts`) and host sessions (`packages/runtime/src/session.ts`) read each SDK `result` message through `sdkTokenCounts` (schema):

- per model, from `modelUsage[model]`: `inputTokens`, `outputTokens`, `cacheReadInputTokens`, `cacheCreationInputTokens`. These are cumulative over the query, subagents included.
- `modelUsage` doesn't split cache writes by TTL. The split comes from `usage.cache_creation` (`ephemeral_5m_input_tokens`, `ephemeral_1h_input_tokens`), applied as a ratio to each model's cache writes. When it's missing or zero, all cache writes count as 5m.
- when there's no `modelUsage`, from `usage`: `input_tokens`, `output_tokens`, `cache_read_input_tokens`, `cache_creation_input_tokens`, under the model `unknown`.

The desk posts `counts` and `byModel` with `tokens` (their sum) to `POST /api/agents/me/session-end`, and its cumulative usage so far as `usage` activity once a minute while it runs (the Bank debits a session as it runs; the session row's counters are always what was debited, docs/invariants/bank.md 13). An older desk that posts only `tokens` is handled by the back-fill rule below.

## Back-fill rule (history and bare totals)

A row with only a raw total (every row from before migration 034, a credit from a raw-sized input, a caller that knows only a total) is split into output plus cache read. The split is chosen so that step 2's adjusted value, `output + cacheRead × (cache-read price / output price)`, comes out at exactly `raw / ratio`, the calibration in dc_2uqmfdittg:

| model | ratio (raw per adjusted) | cache-read weight w | output share |
|---|---|---|---|
| Opus, and any model that isn't Fable | 30 | $0.20 / $20 = 0.01 | (1/30 − 0.01) / (1 − 0.01) = 2.357% |
| Fable | 24 | $0.25 / $50 = 0.005 | (1/24 − 0.005) / (1 − 0.005) = 3.706% |

`output = round(raw × (1/ratio − w) / (1 − w))`, `cacheRead = raw − output`. Input and both cache writes are 0. Example: 30,000 raw on Opus becomes 707 output + 29,293 cache read, which is 1,000 adjusted.

Which model is used: a session uses its own `model`. A credit uses its input's model. Usage rows, debits and allocation spend have no model and count as Opus. The same rule is `splitRaw` in TypeScript and the SQL in migration 034.

Tests: `core/test/token-counters.test.ts` (back-fill math, booking by kind, `session.ended`), `core/test/budget.test.ts` (034 back-fills the ledger), `runtime/test/usage.test.ts` (SDK fields), `server/test/desk.test.ts` (session-end with counters).

## Adjusted output tokens (step 2)

`adjustedOutputTokens(model, counts)` in `packages/core/src/bank.ts` = `output + Σ weight(model, kind) × count`, rounded, where a kind's weight is its list price over the model's output price. It is derived wherever it's shown and never stored.

Prices: `TOKEN_PRICES` in `core/src/bank.ts`, the one table (step 4's drift job reads it too), from https://platform.claude.com/docs/en/about-claude/pricing, fetched 2026-10-26. USD per million tokens:

| family (model ids) | input | output | cache read | cache write 5m | cache write 1h | weights in / read / 5m / 1h |
|---|---|---|---|---|---|---|
| Fable 5.1, Mythos 5.1 (`claude-fable-5-1`) | 10 | 50 | 0.25 | 12.50 | 20 | 0.2 / 0.005 / 0.25 / 0.4 |
| Fable 5, Mythos 5 | 10 | 50 | 1 | 12.50 | 20 | 0.2 / 0.02 / 0.25 / 0.4 |
| Opus 5.5 (`claude-opus-5-5`) | 4 | 20 | 0.20 | 5 | 8 | 0.2 / 0.01 / 0.25 / 0.4 |
| Opus 5, 4.5 to 4.8 | 5 | 25 | 0.50 | 6.25 | 10 | 0.2 / 0.02 / 0.25 / 0.4 |
| Opus 4, 4.1 | 15 | 75 | 1.50 | 18.75 | 30 | 0.2 / 0.02 / 0.25 / 0.4 |
| Sonnet 5.5 (`claude-sonnet-5-5`) | 2 | 10 | 0.10 | 2.50 | 4 | 0.2 / 0.01 / 0.25 / 0.4 |
| Sonnet 5 | 2 | 10 | 0.20 | 2.50 | 4 | 0.2 / 0.02 / 0.25 / 0.4 |
| Sonnet 4, 4.5, 4.6 | 3 | 15 | 0.30 | 3.75 | 6 | 0.2 / 0.02 / 0.25 / 0.4 |
| Haiku 5.5 (`claude-haiku-5-5`), prompts ≤100k | 0.10 | 0.50 | 0.01 | 0.125 | 0.20 | 0.2 / 0.02 / 0.25 / 0.4 |
| Haiku 4.5 | 1 | 5 | 0.10 | 1.25 | 2 | 0.2 / 0.02 / 0.25 / 0.4 |
| Haiku 3.5 | 0.80 | 4 | 0.08 | 1 | 1.60 | 0.2 / 0.02 / 0.25 / 0.4 |

Haiku 5.5 over 100k-token prompts costs 5× every column, so its weights are the same. A bare alias (`opus`, `fable`, …) is the family's latest. An unknown or missing model is priced as Opus 5.5, and `session.ended` for an unknown model id posts one `system` event (`payload.warning: "unknown-model"`) per model per server process.

A session with several models (a Fable session's Haiku subagent) keeps `byModel` (migration 035); each model's counters are priced at that model's list price and the sum is expressed in the unit model's output tokens (`adjustedOfUsage(model, counts, byModel, unit)`; the Bank's unit is Opus 5.5, see step 3).

Where it shows (always next to `tokens` and the five counters):
- `GET /api/sessions?agentId=&limit=` (new; newest first); `GET /api/sessions?grantId=` every session of one grant, newest first, no cap, each row with `usd` (list price, `sessionListUsd`), `agentName`, `assignmentTitle`, plus top-level `tokens` (= the grant's `spentTokens`) and `usd` (gr_4tf9hd64d5), `GET /api/agents/:id` `currentSession`, `GET /api/agents/:id/session`.
- events: `session.ended`, `bank.input`, `bank.credited` carry `adjustedOutputTokens`.
- `GET /api/bank` (the Bank page's payload): `creditedCounts` and `adjustedCreditedTokens`, overall and per input.

Calibration (2026-10-26, the last 50 `session.ended` with a `costUsd`, 16:41 to 20:30 UTC): for the 4 sessions with a real breakdown, list cost of the counters / `costUsd` = 1.000 (all four within 0.1%). The 46 back-filled ones (desks before step 1 posted only a raw total) are priced at raw / 30 (Opus) or raw / 24 (Fable) by the back-fill rule; against their real cost that is a median 0.85 (p10 0.55, p90 1.36, n 13) for Opus and 0.69 (0.46 to 1.41, n 33) for Fable. Their real raw tokens per adjusted output token: Opus median 25.6 (p10 16.4, p90 40.7), Fable 16.5 (11.0 to 33.7), against the assumed 30 and 24.

## The Bank counts adjusted output tokens (step 3)

The unit is **adjusted output tokens** ("adj. tokens" in the web client): what the tokens cost, in **Opus 5.5 output tokens** (`BANK_MODEL` in core `bank.ts`; 1:1 mt_cyd2t5ioob decision 1, 2026-11-01). Each model's counters are priced at its own list price and converted at Opus 5.5's output price, $20/MTok: a Fable 5.1 output token books as 2.5, a Haiku 5.5 one as 0.025, an Opus 5.5 one as 1. At the step-1 calibration 1 adj. token ≈ 30 raw tokens on Opus. `GET /api/health` says `accounting: "adjusted"` (`BANK_ACCOUNTING`) and `accountingModel: "claude-opus-5-5"`.

Before 2026-11-01 a charge was booked in its session's own model's output tokens (a Haiku adj. token debited like a Fable one). Nothing stored was migrated: inputs, credits, grants, allocations, balances and every past ledger row stay as they were. Migration 076 adds `sessions.bankModel`: `claude-opus-5-5` on every session started since, NULL on older ones, which stay priced in their own model (`sessionTokens(s)`, the one figure grant, goal, finance and funder spend sum, so they keep matching the ledger). A session that was running across the deploy keeps its own model for its whole life. A credit of A adj. tokens is still entered as A, now meaning A Opus 5.5 output tokens.

Entered and booked in it: Bank inputs (`tokens`, `weeklyCapTokens`, `creditedTokens`), donations and allocations (`tokens`, `spentTokens`), grant asks, grants and their history, a grant's spend and exploration spend (their sessions' `adjustedOutputTokens`, summed), building allowances (`dailyTokensPerAgent`, read by nothing since the daily caps were deleted 2026-10-31; `explorationTokensPerDay`, on goals since migration 065), agents' `spentTokensToday` / `spentTokensTotal`, users' `donatedTokens`, the usage ledger (tokens today / all time), Bank credits and debits, pool and building balances, and a report's stamped `tokens`. Sessions keep `tokens` raw (with `adjustedOutputTokens` derived).

Booking (`booked` in core `bank.ts`): a charge's counters are priced at the session's model (per model with `byModel`) and converted to Opus 5.5 output tokens, so a session's booked tokens equal its `adjustedOutputTokens` (`sessionTokens`). A bare number is already Bank tokens; its counters are the back-fill split of the raw tokens of the same cost (`n × 30` Opus, `n × 24 / 2.5` Fable). A credit of A adj. tokens books `tokens = A` with the back-fill split of `A × ratio`. A draw takes adjusted tokens from each credit and the same share of every counter (`sliceBooked`).

The five counters stay alongside: ledger rows (`usage`, `bank_debits`, `bank_credits`) store `tokens` (adjusted) and the five counters, and `rawTokens` is their generated sum; an allocation stores `spentTokens` (adjusted) and the five `spent…` counters, `spentRawTokens` generated. `GET /api/bank` adds `rawCreditedTokens`; a grant view adds `spentCounts`. In the web client every token figure says "adj. tokens", and hovering the Bank balance, an input's credited figure, an allocation's spend, a grant's progress or a session shows the five counters and the raw total.

Conversion (migration `037_adjusted_tokens.sql`, once): every size above ÷30 (Opus and any non-Fable model) or ÷24 (an input whose model is Fable), rounded; the ledger's `tokens` recomputed from its counters at Opus 5.5 weights (a credit at its input's model). One `bank.converted` event lists every converted input, grant, building and allocation as `[before, after]`. Live figures (2026-10-26): bi_au5kt05vlj 40M/day, cap 280M → 1,333,333/day, cap 9,333,333; bi_foh0utko9b 20M/day, cap 100M → 666,667/day, cap 3,333,333; gr_iq5m7dug56 24,000,000 → 800,000. New defaults: `dailyTokensPerAgent` 350,000, the seed's house budget 1,700,000.

Tests: `core/test/bank-adjusted.test.ts` (037), `core/test/token-counters.test.ts` (booking), `server/test/live.test.ts` (`accounting`), `server/test/desk.test.ts`, `server/test/adjusted.test.ts`.

## The adjusted-token mix (1:1 mt_rbc3exb393, 2026-11-01)

One global, daily-updated estimate of what an adj. token is made of. Code: `core/src/token-mix.ts` (`computeTokenMix`, pure), `Bank.mix()` / `refreshMix()` / `mixDue()` in `core/src/bank.ts`, the `TokenMix` type and `splitByMix` in `schema/src/tokens.ts`.

- **Formula** (unchanged, exact; prices in the table above): adj. tokens = output + 0.2 × input + 0.01 × cache read + 0.25 × cache write (5 min) + 0.4 × cache write (1 h), each weight the kind's Opus 5.5 list price over its $20/MTok output price (other models: priced at their own list price, converted at $20/MTok). A session's real counters are always priced exactly; the mix never replaces the weights.
- **The mix**: the five counters summed over every ended session (`status != 'running'`, `endedAt` in the window) of the last 7 full UTC days, back-filled and empty sessions left out. It stores `counts`, `rawTokens`, `adjustedTokens` (the counts at Opus 5.5 weights), `rawPerAdjusted` (raw / adjusted), `rawShare` and `costShare` per kind (each sums to 1), `formula`, `weights`, `windowDays`, `from`, `to`, `computedAt`, `sessions`, `source` (`usage`, or `calibration` when the window has no usage: the step-1 split, 30 raw per adj. token, output + cache read).
- **Stored** in the `meta` table under key `tokenMix` (no migration). The first `mix()` read back-fills it from the existing sessions; the runtime calls `bank.mixDue()` every tick and it recomputes once per UTC day, posting one `bank.mix` event whose text reads "1 adj. token ≈ R raw tokens (x% input, y% cache read, z% cache write, w% output) from N sessions, from to to".
- **Used** wherever the Bank has only a bare adjusted number and must say what tokens stand behind it: a Bank input's credits and the `bank.input` event (`creditCounts`), a bare-number charge or usage record (`Budget.charge` / `recordUsage` pass the mix to `booked`), a bare-number `Bank.draw`. They split `tokens × rawPerAdjusted` raw tokens in the mix's proportions (`splitByMix`, largest remainder), which prices back to the same adj. tokens. The back-fill rule above (`splitRaw`, 30 / 24) stays as the fixed rule for history and for a desk that posts only a raw total, so `isBackfilled` keeps recognising those rows; nothing stored is rewritten.
- **Shown**: `GET /api/finance` and `GET /api/bank` carry `mix` (the same record). The Bank's Inputs tab, under the Tokens sum check, reads "1 adj. token ≈ R raw tokens: x% input, y% cache read, z% cache write, w% output (from the last 7 days of usage, N sessions, updated daily; last …)", with the formula and the cost shares under it (`mixLine`, web `BankFinance.tsx`). `npm run check:finance` checks Σ counts = rawTokens, Σ weight × count = adjustedTokens (±1), rawPerAdjusted = raw / adjusted, both share sets sum to 1, /api/bank and /api/finance carry the same record, and it was computed under 26 h ago.

Tests: `core/test/token-mix.test.ts`, web `test/finance.test.tsx`.

## Where the ledger starts (town meeting mt_dm14dgejml decision 4, 2026-11-16)

Migration `117_ledger_cutoff.sql` deletes the Bank's records from before correct accounting began. The cutoff is the `bank.converted` event (migration 037): before it the Bank counted raw tokens split by the back-fill rule, with no real cache reads, input or cache writes. On the Workshop Collective it is 2026-10-27 00:00:24Z. Deleted: usage rows, Bank debits and ended sessions dated before it; expired Bank credits from before it that no remaining debit draws on; cancelled inputs from before it left with no credit or debit; retired donations made before it. A debit on a credit that has not expired, and the durable credits and their debits unless the durable balance (max(0, credits − debits)) stays the same, are kept, so `left` never moves. A world with no `bank.converted` event deletes nothing.

What went is in `meta` under `ledgerCutoff` (`LedgerCutoff` in schema `tokens.ts`: `at`, `prunedAt`, `reason`, `removed` rows per table, `tokens` they held) and in one `bank.pruned` event. `GET /api/finance` and `GET /api/finance/spend` carry it as `cutoff` (null when nothing was deleted). The Bank page shows it as "Where the ledger starts" in the Balance, Inputs and Spending sidebars (`LedgerCutoffNote`, web `BankFinance.tsx`), with the reason grants funded before step sizes (migration 098) show no step rows. Grants and agents from before the cutoff keep their records but their spend counts only sessions from the cutoff on; agents' stored `spentTokensTotal` is not rewritten. Test: `core/test/ledger-cutoff.test.ts`.

## Unexpected out-of-tokens deaths (step 5)

Code: `packages/core/src/caps.ts`; GET /api/bank `deaths` and `cap`; the Bank page's "Out-of-tokens deaths and the cap".

**An unexpected out-of-tokens death** (plan dc_2uqmfdittg, KR kr_vyrhhiyotb) is either
- a **cap death**: a session that died on the subscription cap. Read from `bank.cap` (step 4), a `session.ended` whose
  `error` matches SPEND_LIMIT, or, for history before the desk reported it, an `agent.thought` whose text starts
  "You've hit your" and matches SPEND_LIMIT (the SDK's result echoed by the desk; agents' own thoughts about the limit don't
  count). Counted once per session; or
- a **`budget.exhausted`** event (an agent's daily allowance or a building's budget ran out), each event counted.

The Bank warns before neither, so every one is a death it did not predict. The counter is the number of these with a
timestamp in the 7 days before now (rolling). Baseline: 7 in the week to 2026-10-26 by hand count; the event log itself
shows 10 cap-death sessions and 12 `budget.exhausted` for 10-20..10-26. Target: 0.

**No learned cap (removed 2026-11-01).** The Bank used to learn a "daily cap" from the adjusted spend at which sessions
died on the subscription (`bank.cap`), and held every new subscription start near it. On 2026-11-01 one Fable session hit
a Fable-only plan limit ("Switch to another model to continue"); the Bank learned an 8.7M daily cap from it and held all
work, Opus included, for about 22 hours while 6.7M sat in the Bank. A limit inferred from where one session died is not a
limit, so the learned cap and its hold are gone. `bank.cap` events are still logged and counted as deaths, and
`capState().cappedAt` still marks the subscription capped until the reset in the cap message (or the next 00:00 UTC):
while set, the next sessions run on a fallback credential if the Bank owns one (`Budget.failoverFunding`); a session never
carries a second credential to switch to inside itself (1:1 mt_x40qq8poc3). The replacement is availability observed per
credential and model ("Promised and available" below).

## Funding streams and the draw order (goal tree step 7)

Decided in docs/goals.md "Streams" (1:1 mt_529jbnwvmi), go-ahead in 1:1 mt_cz11aqe81a. Migration 064 adds `bank_inputs.goalId` and `idleNotifiedAt`.

- **An earmark** is an api-key input with a `goalId` (POST /api/bank/inputs `goalId`; the Donate form's "Earmark for"). It pays only for sessions whose work sits in that goal's subtree. The general balance never sees it: `Bank.live()` and the durable debits exclude earmarked credits, and the general key picks (`liveApiKeyInput`, `fallbackInput`, `fundingFor`) skip earmarked inputs. A subscription can't be earmarked.
- **Draw order at session start** (`runtime fundingForSession` → `Budget.fundingFor`): the grant's own input (`fundedWith`), then `Streams.pick`: walking up from the work's goal (its grant's `goalId`, else an old grant's or named key result's goal, else the building's attachment, Spend by goal's attribution), the first goal with a live keyed earmark whose balance covers one expected session, oldest first; then the general balance. One credential per session: the earmark's key runs it.
- **Charging**: the session's `credentialInputId`, when it is an earmark, pays first (`Bank.drawFromStream`, debits name the input); what it can't pay goes to the general balance. Nothing is held.
- **Expected session** (`Bank.expectedSession`): the p90 of work sessions that ended in the last 7 days, the building's when it has 5 or more, else the town's, else 120,000. An earmark below it is never picked; it accrues.
- **Small-donation warning**: the Donate form (web `smallDonationWarning`) warns when an amount is below that p90, with the days a recurring one needs to accrue one session. A warning, not a gate.
- **Idle alert**: the runtime tick (`Streams.tick`) tells an earmark's donor, by an in-town message to their avatar, when no session has drawn on it for 7 days (once per 7 days; reason: below one session, or no session in scope). No email or SMS (1:1 mt_kh0zaqui0w).
- **GET /api/bank/streams** (public): every live input and every earmark with its balance, whether it covers a session, days to cover, last draw and idle reason, plus `expectedSessionTokens`. The Bank's Inputs tab shows it as Streams; the Donate tab's "Funding the town now" table reads its balance and last draw for every active input.
- **One balance** (how-work-gets-done.md §7; PR #169, migration 067): pools are deleted, every building draws the general balance. Free tokens per goal and the optional exploration cap are in docs/goals.md "Free tokens and the optional exploration cap".
- **Exploration reservations** (how-work-gets-done.md §3; PR #173, migration 068): the runtime tick's explore step opens a `bank_reservations` row (one chunk, 100,000 by default) per explorer; while open it claims its tokens less what its sessions spent, and it closes once its assignment ends (core `explore.ts`).
- **Not yet**: the desk's per-session key cap, and the key's own dailyLimitTokens (a daily key's `tokens` is its daily amount today).

## The funder filter (goal tree step 8)

Read-only: it books nothing. Core `funders.ts` (`funderWeek`, `funderWeights`) attributes each session in a window by the credential it ran on: a donated api-key input (`credentialInputId`) or a grant's own input (`fundedWith`) makes it **literal** for that donor, whole; any other session is **pooled**, and a subscription donor's share of it is their subscription credits in the window ÷ everyone's (`Bank.creditsSince`). `GET /api/funders/:userId/week` (`me`; sign-in required) and `GET /api/goals/:id/spend?funder=me` read it; the decision queue's "Funded by me" view, the deck's "Your week as a funder" slide and the goal tree's filter show it (docs/goals.md build step 8).

## Dollars at API list price (display only)

The finance endpoints carry each token figure's dollar twin at API list price (gr_gmzli3f96j): GET /api/finance `usd` (used, left, burn and inflow per day) and GET /api/finance/spend `usd` on every row plus `usdSumCheck`. A session is priced at the list output price of the model it is booked in (`bankModelOf`: Opus 5.5 at $20 per million since migration 076, a pre-076 Fable session at Fable's $50 per million), never as tokens × $20, so history is not read 2.5× low; everything with no session behind it (unattributed, weight mismatch, not funded, left, burn, inflow) is priced at BANK_MODEL's $20 per million. Nothing is stored or charged. On a subscription-funded town these are what the same usage would cost on an API key, not cash spent; the Bank page says so in one footnote. Field details: docs/architecture.md.

## What the non-grant half bought (gr_utygatbi85, display only)

GET /api/finance/spend puts a lane level under each building's "Not under a grant" row: building → no-grant → lane → assignment. A session's lane row is its own `lane` (directed, exploration, retainer); a non-work purpose (review, meeting, summary, …) on an assignment, or a grant-lane session with no grant recorded, is "Manager's assigned work"; a work session with no lane is "Before lanes" (migration 025). The assignment's lane is not read: assignments from before lanes were back-filled `directed`, which would claim a human asked. A directed assignment row carries `source {id, kind, askedById, askedBy}`: its `sourceId` (meeting, doc or tell) and the human it traces to (core `origin.ts` `sourceOrigin`, else the assignment's `origin`, else a human creator). An exploration row carries `proposal {id, title, state}` or null: a grant of its building (a fork's `propose_grant` is booked as its manager's) or proposed by one of its session agents, created inside one of its sessions (+2 min), else one whose findings cite its report; state funded (funded at any point), rejected, withdrawn or open. The top level adds `noGrant` (tokens, by lane, exploration and directed counts) and `noGrantCheck`: Σ lane rows = Σ "Not under a grant" rows. Nothing is stored or booked. The Spending sidebar says in one sentence how the non-grant half splits; `npm run check:finance` holds the lane rows to their bucket per building and to `noGrant.byLane`.

## What every step cost against its price (gr_3na7vdmd52, display only)

A grant is step-priced when every step of its plan carries a size (S, M, L; grants funded before migration 098 kept unsized steps and keep plain assignment rows). On GET /api/finance/spend such a grant row opens into step rows: building → grant → step → assignment. A step row (`kind: "step"`, `id` "step-N") holds the sessions of every assignment whose `grantStep` is that step (a parked continuation keeps its step) and carries `step {index, size, price, ratio, status}`: `price` is the size's price in today's table (`grantPricingOf(town).stepSizes`), `ratio` = spent ÷ price to 2 decimals, `status` the step's latest assignment's. Sessions on the grant whose assignment has no step (a follow-up the manager assigned under the grant) go to one `off-step` row. The top level adds `stepPrices` (the table), `steps` (core `stepCalibration`, the figures GET /api/town shows admins, now public: per size the median spent ÷ price over the steps done in the last 30 days, and how many) and `stepsCheck {ok, diff, grants, identity}`: Σ step + off-step rows = Σ step-priced grant rows. The Spending sidebar states "Steps against their price" from `steps`; a step row's muted line reads "M step · price 150,000 · spent 210,000 · 1.40× its price · done", red past 1.5×. GET /api/grants/:id `stepStates[i]` adds `spentTokens` (all the step's assignments) and `priceTokens` (null for an unsized step); the grant's step strip puts them in each box's tooltip and draws a box past 1.5× its price red. `npm run check:finance` holds each step-priced grant row to its step + off-step rows, each ratio to spent ÷ table price, and each size's calibration ratio to its sample. Nothing is stored or booked.

## Plans paid for (gr_qggxximtru step 1)

The token figures are at API list price; they don't say what the town paid in cash. A plan fee says that for a subscription: a `bank_fees` row (migration 092) {label, `usdPerMonth`, `fromDate`, `toDate` (UTC days, inclusive; null = ongoing), `paidBy`}. It is its own record, not a column on a Bank input, because one plan is split across many inputs over time (a token replaced, an input cancelled and re-added). `GET /api/bank/fees` is public and read-only (`{fees}`, newest first); an admin records one with `POST /api/bank/fees {label (1–80 chars), usdPerMonth (> 0), from, to?}` (201) and sets its last day with `POST /api/bank/fees/:id/end {to}` (to ≥ from); each writes a `bank.fee` event. A hosted collective runs on API keys only, so it has no plans (POST refused; its section says "None: a hosted collective runs on API keys" and has no form). The Bank's Inputs tab lists them under "Plans paid for" (label, $ / month, from, to or "ongoing"; "None recorded yet." when empty); an admin also sees a one-line add form and "End" on an ongoing row. A collective's own plan is spelled in its `collective.json` `plans` (`[{label, usdPerMonth, from, to?}]`, the Workshop: Mitchell's Claude Max 20x, $200/month from 2026-10-25, his word in 1:1 mt_pr3347g2w2): the seed records each on every boot unless a fee with that label and first day is there (`Bank.seedFees`, a `bank.fee` event with `seeded: true`), never on a hosted collective.

## Paid in cash (gr_qggxximtru step 2)

`GET /api/finance` carries `cash` and `cashCheck` (core `finance-cash.ts`, read-only, `Bank.cash`): what running the collective cost in US dollars over the 30 × 24 h ending now. Three parts: **plans** = each plan fee × the share of a 30-day month it was active inside the window (`usdPerMonth × activeMs / 30 days`; active from its first day 00:00 UTC to the end of its last day), listed in `planRows`; **apiKeys** = the sessions started in the window whose `credentialInputId` names an `api-key` input, each at API list price (`sessionListUsd`, the price of `usd.used`), since Anthropic bills a key per token; **hosting** = the Fly estimate of `GET /api/finance/fly` over the same window (the first UTC day by its share inside it; a hosted collective: its desks only). `total` = the rounded parts; `listUsd` = the list-price value of every session started in the window; `perDollar` = listUsd / total to 2 decimals (null at $0); `hosted` says the collective runs on API keys only, so plans $0 is its normal case. `cashCheck` {ok, diff, text}: plans + apiKeys + hosting = total within $0.01. The Balance tab shows it under "Next 30 days" as "Paid in cash, last 30 days $X", the three parts, "Each $1 paid bought ≈ $N of work at list price" (or "No plan recorded yet: add one on Inputs"; a hosted collective: the parts read "API keys · hosting (no plans: a hosted collective runs on API keys)" and nothing points at Inputs) and a ✓ line; the "Dollars are at API list price" footnote points to it. `npm run check:finance` checks cashCheck, the parts, perDollar and apiKeys ≤ listUsd. Not counted: what a subscription's sessions would have cost without the plan (that is listUsd), Fly volumes and bandwidth (see Hosting), and anything paid that no plan row records.

## Day by day (gr_epbcgb0hvs step 1)

`GET /api/finance` carries `daily` and `dailyCheck` (core `finance-daily.ts`, read-only, `Bank.finance`): the last 30 UTC days, today included, at most back to the day of the ledger's first debit or credit (2026-10-27 on the live town, the cutoff above). `daily` = {days, from, to, rows, buildings, usedBefore, undatedUsed, usageLedgerInWindow}; each row {day (YYYY-MM-DD), used, credited, byBuilding} is one UTC day, oldest first, a day with nothing a row of 0. `used` and `byBuilding` are the Bank's debits that day by the debit's `buildingId` (the drawing agent's home building), so they add up to `usedBank` exactly; `credited` is the Bank credits created that day (subscription and durable). Donation spend (`usedDonations`) has no date and is reported as `undatedUsed`, in no row. `buildings` are the window's buildings by total, largest first; `usedBefore` the debits dated before `from`; `usageLedgerInWindow` the usage ledger over the same days, for comparison. `dailyCheck` {ok, diff, rowsUsed, usedSinceStart, buildingDiff, identity}: Σ rows' used = usedBank − usedBefore (diff) and each day's buildings sum to its used (buildingDiff); a debit dated after today lands in no row and shows as a diff. Debits are used rather than sessions because a session's building and day can differ from the debit's (a session spans midnight; a fork's home building), and only the debits close on `used`. The Balance tab opens with a "Day by day" chart (`BankDaily.tsx`): bars of used per day stacked by the 4 largest buildings over the window plus "Other", a line of credited per day on the same axis, each day's numbers on hover or keyboard focus, the ✓ line from `dailyCheck`, and the rows as a table under "The numbers as a table". `npm run check:finance` checks dailyCheck, Σ rows + usedBefore = usedBank, undatedUsed = usedDonations, each day's buildings, Σ buildings = Σ rows, and 30 or fewer consecutive days ending today.

**Work versus coordination** (gr_3ougmyubdm; core `finance-split.ts`, read-only, `Bank.finance`). `GET /api/finance` carries `split` {d7, d30, groups, check} and each `daily` row carries `byLane` and `sessionsTokens`. These come from session rows, not Bank debits (debits carry no lane), each session booked as the Bank books it (`sessionTokens`, $ = `sessionListUsd`) and laned by `laneKindRow` (the Spending tab's lane × kind rule). Groups: **work** = grant + exploration + directed + retainer sessions; **coordination** = manager (purpose `manage`: managers' and the Secretary's team-lead wakes); **other** = every other purpose (review, facilitate, summary, meeting-reply, naming, estimate) and a work session with no lane. A session counts wholly on the UTC day it ended (started, while running). A window of N days = today so far + the N−1 full UTC days before it, so `d30` is the chart's 30 days and `d7` its last 7 (the lane × kind table's `7d` is 8 days: 7 full + today, so the two differ). Each window = {days, from, to, total {tokens, usd, sessions}, work, coordination, other, byLane}, each part {tokens, usd, sessions, share}; shares are of the window's session tokens. `check` {ok, diff, dailyDiff}: per window the parts sum to the straight Σ of its sessions (diff) and the total to Σ its daily rows' `sessionsTokens` (dailyDiff), within half a token per session or row. A row's `byLane` (six lanes, rounded) sums to its `sessionsTokens`; `dailyCheck.laneDiff` is Σ rows (Σ byLane − sessionsTokens), within 3 per row. Session spend is not `used`: a day's sessions can exceed its debits (usage nothing funds) or fall short (overshoot), so the chart splits each bar of `used` by the day's lane shares. `npm run check:finance` adds split check, the parts and shares of each window, each window = Σ its daily rows, and each day's lanes. **On the Balance tab** (web `BankDaily.tsx`, step 2): the Day by day bars open split into work (blue), coordination (orange) and other (gray), each part = the day's `used` × its lane share of that day's session spend (`splitSegments`, other takes the rounding; a day with no sessions is all other); a "Split by" toggle switches back to buildings, and a server without `byLane` shows the building view only. Under the chart: "Last 7 days: X adj. tokens; A% bought work (grants, requests, exploration, retainers), B% went to managers and the Secretary coordinating" (+ "; C% other (reviews, meetings, summaries)" when other > 0), the same for 30 days, and a ✓ line from `split.check` with each window's work + coordination + other = total.

**Expired per day and the used share** (gr_z13gmx54su; core `finance-daily.ts` and `finance-utilization.ts`, read-only, `Bank.finance`). Each `daily` row carries `expired`: every subscription credit past its `expiresAt`, its tokens minus its debits (floor 0, the same rule as `expired` and `/api/finance/sources` `expiredTokens`), dated by its `expiresAt` UTC day; `daily.expiredBefore` holds credits that expired before `from`. `dailyCheck.expiredDiff` = Σ rows' expired (`rowsExpired`) − (`expired` − expiredBefore), 0 for ok. `GET /api/finance` also carries `utilization` {d7, d30, check}: per window (today + the N−1 full UTC days before it, the split's and the chart's windows) the subscription credits created in it (by `createdAt` day), each split per credit into used = min(drawn, tokens), and the rest as `expired` (past `expiresAt`) or `left` (still drawable until renewal), so used + expired + left = credited exactly; `usedShare`/`expiredShare` = of credited (4 decimals); `drawnPastSize` = draws past a credit's size (in `overdrawn`, not in used); `durable` = API-key credits in the window (no expiry, no per-credit draws, outside the identity). `check` {ok, diff, dailyDiff}: the parts against credited re-added from each credit (diff) and credited + durable against Σ the daily rows' credited over the same days (dailyDiff). Used here is drawn from these credits, so it can differ from the window's daily `used` (debits on older credits, durable debits). `npm run check:finance` adds Σ daily expired + expiredBefore = expired, each day's expired = Σ sources credits expiring that day, the utilization check, and per window the parts, credited and expired against the sources' credits and credited + durable against the daily rows. **On the Balance tab** (`BankDaily.tsx`): under the chart, "Last 7 days: X subscription tokens came in; Y were used (p%), Z expired undrawn (q%) and W are still left until renewal" (+ API-key tokens when any), the same for 30 days, and a ✓ line; each day's hover and the table show Expired. The Next 30 days net row no longer says "surplus": when more comes in than is used it says unused subscription tokens expire at renewal and are not saved.

**What held spending back each day** (gr_6c24p5uy01 step 1; core `finance-limits.ts`, read-only, `Bank.finance`). Each `daily` row carries `limits` {deskHoursBusy, deskHours, desks, exploration {tokens, cap, capGoalId, reachedAt}, grantTokens, grantsQueued, held}. Desk use: `desks` = Σ building headcounts today; `deskHours` = desks × the hours of the day (today: so far); `deskHoursBusy` = wall time of desk (`backend` docker) sessions clipped to the day (a running one until now; a finished one with no `endedAt` uses startedAt + wallMs, else 0 h and counts in `limitsCheck.noEnd`). Host sessions (managers, the Secretary) use no desk. Exploration: the day's exploration-lane session tokens with the same lane and day rule as `byLane` (a session counts on the UTC day it ended), today's town cap (the smallest `exploreCapTokensPerDay` on a root goal, null = uncapped) and `reachedAt`, the end of the session whose running sum first reached the cap. `grantTokens` = the grant-lane tokens; `grantsQueued` = grant-lane assignments created that day; `held` = today's row only, pending assignments with a `heldReason` now (null on past days: holds are not recorded). Headcounts and caps are not versioned, so past days use today's, and `limitsNote` says so. `utilization.d7/.d30` each carry `limits` {deskHoursBusy, deskHours, deskShare (0..1), capDays (days the cap was reached), grantDays (days grant work spent tokens)}, summed from the rows. `limitsCheck` {ok, diff, overDays, noEnd}: diff = Σ days |exploration.tokens − byLane.exploration| + |grantTokens − byLane.grant|, overDays = days busier than available; ok when both are 0. `npm run check:finance` adds limitsCheck, Σ exploration and Σ grant against Σ byLane, no day over its desk-hours, and each window's busy hours, cap days and grant days re-added from the rows.

## The ledger as CSV (gr_igal9x7xnx step 1)

Two public, read-only files let anyone re-add the Bank in a spreadsheet (core `finance-ledger.ts`, `Bank.ledgerCsv`; served as `text/csv`, `content-disposition: attachment`, no sign-in, like `/api/finance`):
- `GET /api/finance/ledger/sessions.csv`: every session in the sessions table, one row each, oldest first. The ledger keeps nothing from before its cutoff (above), so this is every session since then, running ones included with what they have booked so far. Columns: session_id, started_at, ended_at, status, building_id, building (the assignment's building, else the agent's home), agent_id, agent, purpose, lane, grant_id, assignment_id, model, booked_in (`bankModelOf`), the five counters (input, output, cache_read, cache_write_5m, cache_write_1h), **adjusted_tokens** (`sessionTokens`: what the Bank booked, the figure grant spend and `/api/finance/spend` sum) and usd_list_price (`sessionListUsd`, rounded to cents).
- `GET /api/finance/ledger/credits.csv`: every Bank credit, oldest first: credit_id, created_at, expires_at (empty = durable API-key credit), input_id, input (its label), source, funder, raw_tokens and **tokens** (adjusted, as `credited` adds them). Direct donations are not credits (`donated`, 0 on the live town since the cutoff).

Text cells that start with `= + - @` get a leading apostrophe so a spreadsheet does not run them as formulas; numbers are plain.

`GET /api/finance` carries `ledgerCheck` {ok, identity, sessions {rows, sum, used, diff, running}, credits {rows, sum, credited, diff}, explained, paths}. Σ credits.csv tokens = `credited` exactly. Σ sessions.csv adjusted_tokens + `sessions.diff` = `used`; the diff is not forced to 0, because sessions and Bank debits are separate records: it equals `/api/finance/spend` unattributed − not funded − weight mismatch. `explained` says where it sits: Bank debits carry the agent that drew them, so `byAgent` lists the agents whose debits differ from their sessions' sum (largest 20 first, the rest in `otherAgents`), and Σ every agent's (debits − sessions) + donation spend (no debit) = diff exactly (`explained.ok`). `beforeExact` is the part on agents whose sessions all started before 2026-10-31 00:36:54Z (b44a0b8, PR #131: from then on a session's counters are exactly its debits). `ok` = credits close and the diff is explained. `npm run check:finance` downloads both files, re-adds them, and checks rows and sums against `ledgerCheck`, sum + diff = used, the diff against `/spend`, `explained.ok`, and Σ credits = credited. Test: `core/test/finance-ledger.test.ts`, server `rest.test.ts`.

**On the Balance tab (step 2, kr_wf0r2zllnm).** Under the Balance table, `LedgerLinks` (web BankFinance.tsx, `ledgerLines`) shows the two files as download links that name their rows and sum from `ledgerCheck` ("Every session, N rows, X adj. tokens (CSV)", "Every credit, N rows, Y adj. tokens (CSV)"), then one folded "✓ 2 checks pass" line. Inside: the sessions file against used (when the diff is not 0 and `explained.ok`, the sentence says where the server traced it: before exact session counts, other agents' debits with the largest named, donation spend) and the credits file against credited. A diff it could not trace or credits that miss fail (✗, opened). An older server with no `ledgerCheck` shows no links. Test: web `bankLedgerLinks.test.tsx`; the mock serves a toy `ledgerCheck` with a 3,849 diff before exact counts.

## What the tokens bought (gr_9rd03fus6j step 1)

`GET /api/finance/bought?days=30` (public, read-only, zero-token; core `finance-bought.ts`, `Bank.bought`; `days` 1-365, default 30) lists every grant **closed** in the window (`closedAt` in (now − days, now]), most recently closed first. Each row: id, title (`grantName`), building, outcome and `outcomeGroup` (done, or cut for cut, stopped and spent, as `spendOutcome` groups them), closedAt, grantTokens, **tokens** (the adjusted tokens of all its sessions, all time: Σ its grant rows of `/api/finance/spend`, across buildings), **shipped** (the titles of the `shipped` notices `close_grant` wrote for it, oldest first), `krCounts`, and `boughtBy`: `shipped`, else `key-results` (no shipped notice, so its met key results stand in, listed in `keyResultsMet` with `unverified` for "met, unverified"), else `nothing`. Grants closed done before 2026-11-20 mostly have no shipped notice and fall back to their key results. `totals` gives count and tokens overall, by done/cut and by `boughtBy`, and the number of shipped items; `requests.done` counts the "Done: …" shipped notices in the window that name no grant (human requests; their cost is `/api/finance/spend` `directedBySource`). `boughtCheck` {ok, diff, rowsSum, spendSum, outcomeDiff}: Σ rows = Σ the spend tree's grant rows of the same grants, and done + cut = Σ rows. `npm run check:finance` re-adds the rows against the grant rows of `/api/finance/spend` it fetched and compares one row's shipped titles with `/api/grants/:id`. Test: `core/test/finance-bought.test.ts`, server `rest.test.ts`.

**On the Spending tab (step 2, kr_tvhto38irw).** `WhatTheTokensBought` (web `BankSpending.tsx`) is the tab's first section, above the drill-down and above Spend by goal: one summary line (`boughtSummary`: grants closed, their adj. tokens, done vs cut or stopped, shipped items, human requests done), then a table with one row per grant (title → `#/grant/<id>`, building · closed date · outcome; adj. tokens; the shipped titles, else "No shipped list; key results met:" and those key results, else "Nothing recorded as shipped"), the latest 8 with "Show all N grants", a total, and `boughtCheck` folded into one ✓ line. It loads `/api/finance/bought` itself; the mock serves its toy spend tree's two closed grants. Test: web `bankBought.test.tsx`.

## Finance reads are cached (gr_e5131n0dob step 1)

Every public finance read (`GET /api/finance` with its `cash`, `/api/finance/spend` in both windows, `/spend/building/:id`, `/sources`, `/fly`, `/bought`, a meeting's `/cost`) goes through `world.bank.reads` (core `FinanceReads` in bank.ts, `FinanceCache` in finance-cache.ts). A value is reused while the asked `now` is within 30 s of the one it was computed for and on the same UTC day; no ledger change recomputes inside that window (as_riocm43841: keying on a ledger stamp made about 1 live load in 3 recompute with 13 sessions running). Every figure in one answer comes from one computation, so ledgerCheck, sumCheck and the spend check stay exact; the figures lag the ledger by at most 30 s. After 15 s a read still gets the cached value at once and one background refresh per key runs after the answer (stale while revalidate, single flight); only a read after a quiet 30 s computes on the request path. The all-time spend tree is cached once and shared by both spend windows, the drill-down, bought and meeting cost. The computations are synchronous, so concurrent loads compute once. The Bank's own methods (`bank.finance`, `bank.spend`, …) never cache. At 5,000 sessions a cached read takes about 1 ms against 0.2-1.1 s cold (`scripts/stress/finance-bench.mts`). Tests: core `finance-cache.test.ts`, server `rest.test.ts` "concurrent loads compute once".

## Finance reads keep their rows (gr_e5131n0dob step 2)

A cache miss no longer reads every row of the ledger. `FinanceReads` keeps one row cache per table it adds up (sessions, Bank debits, usage, Bank credits, assignments; core `ledger-rows.ts`), and runs each computation in `LedgerRows.scope`: inside it, `Table.all()` on those tables (and `Table.cachedRows()`, used by the lane x token-kind table and the manager wakes for their windowed session reads) returns a copy of the cached rows in rowid order instead of reading the table. A cache brings itself up to date by reading only rows added since (rowid above its highest) and rows written or deleted through `Table.upsert`/`patch`/`delete` (`Table.onWrite` gives it their keys); a COUNT(*)/MAX(rowid) guard reads the whole table again when they disagree (a raw SQL insert or delete). A raw SQL UPDATE is not seen: nothing in the server writes these tables that way. Rows are shared: a computation never changes one (rows are frozen under vitest, so a test would throw). Model prices and weights are memoized per model id. The server reads the caches once 30 s after boot, so the first Bank page after a deploy does not pay for it. Bench (`scripts/stress/finance-bench.mts`, a miss with warm rows): `/api/finance` 1,100 → 150 ms at 5,000 sessions, 3,600 → 250-370 ms at 20,000; the 7-day spend 790 → 90-150 ms and 2,750 → 250-360 ms. Every read's JSON is byte-identical to the step 1 code on the same database at both sizes (`DB`, `NOW`, `OUT` in the bench). Tests: core `ledger-rows.test.ts`.

## Spoken for (gr_m0gfmbtvte step 1)

`GET /api/finance/claims` (public, read-only, zero-token; core `finance-claims.ts` `townClaims`) lists what the town has promised and to whom: every claim the free-tokens walk (`free-tokens.ts` `claims()`) counts at the root goal, one row each, in the walk's order (retainers, funded grants by funding time, exploration reservations, proposals' asks). Each row: `kind` (funded, retainer, reserved, ask), id, title, building, the goal its claim is paid under, `status` (a grant's funded/checkpoint/proposed/countered; open; funded), `at` and `ageDays` (funded, proposed, opened or approved), `ceiling` (a grant's grantTokens, an ask's askTokens, a reservation's chunk, a retainer's approved total), `spent` (a grant's adj. tokens; a reservation's use of its chunk; null for asks and retainers), **`left`** (the claim the walk counts: a funded grant's ceiling left, moved toward its expected spend when the town's `oversell` is above 0), `stepsDone`/`stepsPlanned`, `pastCeiling` (spent > ceiling) and `shortTokens` (what the overdraft walk does not cover). A funded grant spent to or past its ceiling claims nothing, so the walk leaves it out; it is listed here anyway with left 0, so every live grant shows. `totals` per kind and overall; `free` is the root goal's free tokens from the same walk (the `/api/finance` `free` object). **`claimsCheck`** {ok, kinds: {funded, retainer, reserved, ask: {rowsSum, free, diff}}, retainerJobs: {rows, free}}: each kind's Σ left = its free term (funded = `fundedRemainingTokens`, ask = `openAsksTokens`, reserved = `reservedTokens`, retainer = `retainerTokens`), one `now` for both, so it closes exactly. `npm run check:finance` re-adds each kind against a separate read of `/api/finance` `free` and checks `pastCeiling`. Test: `core/test/finance-claims.test.ts`, server `rest.test.ts`.

**On the Balance tab (step 2).** Under the Balance table, `details.spoken-for` (web `panels/SpokenFor.tsx`) folds to one line: "Spoken for: N · a grants · b retainers · c reservations · d asks" (kinds with no row left out). N is `totals.all.tokens`, the same sum as the table's "Claimed" row (Σ the four free terms). Opened, it lists one row per claim: the name (a grant or ask links to `#/grant/<id>`), kind · building · step, a spend bar of spent against ceiling (red when past it), left and days since it began; a grant held at its checkpoint says "at its checkpoint", one spent past its ceiling "past ceiling by N". `claimsCheck` folds into one ✓ line. The Claimed row's long label moved into its tooltip so the folded tab reads no longer. Test: web `bankSpokenFor.test.tsx`; mock `financeClaims()` sums to its own `free("gl_town")`.

## Retainers (1:1 mt_cyd2t5ioob decision 2)

A retainer is standing money for a scheduled job, approved by a human in the decision queue and claimed in the Bank; recurring jobs never draw on grants. A schedule carries `tokensPerRun` (Bank tokens, i.e. Opus 5.5 output tokens) and asks for tokensPerRun × runs left. While funded, it is the fourth claim on free tokens (after funded grants' remaining, open asks and reservations): `retainerTokens` = Σ over funded schedules of min(tokensPerRun × runs left, approved total − drawn), with `retainerJobs` counting them (core `free-tokens.ts`, `retainers.ts`). Its runs' sessions (lane `retainer`, sourceId = the schedule) are what it has **drawn**, derived like a grant's spend. Approving is never refused for lack of tokens (2026-11-02): a run the usable balance can't cover when it comes due is missed. Ending the schedule (cancel, last run, paused past its end) releases what it still claims. Rules in full: docs/how-work-gets-done.md §7a.


**Lookahead and missed runs (2026-11-01).** Mitchell: "i think they should claim their tokens before running, but
obviously if its a recurring job we can't do the whole thing, it would be infinity. so maybe we have a setting that
defaults to 6 hours … if the retainer attempts to execute without having any available input, then we just mark it as
missed in the schedule, and the manager who owns it gets an inbox notification." So:

- **The approval is the ceiling; the claim is what is near.** A funded retainer claims tokensPerRun × the runs due within
  the town's `retainerLookaheadHours` (default 6, `PUT /api/town/retainer-lookahead`, an admin), plus what each run
  already fired may still spend, never more than its approved total less drawn. It sorts first in the overdraft walk:
  its runs are due at a time.
- **Missed, not queued.** When a funded retainer's run comes due and no credential serves its model (an observed limit)
  or the walk covers none of its claim, the run is missed: no assignment, a `schedule.skipped` event with `missed: true`,
  and the schedule's `missedRuns` counts the streak (migration 082). The building's manager gets one message on the
  first miss of a streak; the first run that can fire resets the count. The building panel shows "missed N runs".

## Promised and available (2026-11-01)

**Mitchell said** (2026-11-01): "right now i think we consider all donations as 'available' tokens. but in reality there's
a projected / predicted / promised availability, and then there's what actually happens when we try to query with the API
key." A donation's tokens are a promise: the donor's ceiling. Someone may promise 10M on a key loaded with 2M, disable the
key, or share a plan that hits its own limit. The Bank can't know which in advance, so it never predicts a limit. It
observes what the provider says.

**What is observed** (core `availability.ts`, table `credential_limits`, migration 080). Per Bank input and model class
(`fable`, `opus`, `sonnet`, `haiku`, `other`, or `*` for every model):

| The provider said | Kind | Scope | Lifts |
|---|---|---|---|
| "Switch to another model to continue", a per-model weekly window (`seven_day_opus`, …) | model-limit | that model | at the reset it names, else a probe |
| a five-hour or weekly plan limit ("You've hit your limit · resets 3pm (UTC)") | window | every model | at the reset it names, else a probe |
| "credit balance is too low", `billing_error` | billing | every model | a probe |
| `invalid x-api-key`, an expired or revoked OAuth token | auth | every model | a probe |
| overloaded, a transient 429, anything else | nothing | | |

Sources: a session's error at its end (`ops.endSession`), and the SDK's `rate_limit_event` while it runs (host sessions
directly; desks post it as a `rate-limit` activity once their image is rebuilt). `rejected` records the window with its
reset; `allowed` clears it; `allowed_warning` changes nothing. A `rejected` window the session runs past on extra usage (`overageStatus`
`allowed`/`allowed_warning`, or `isUsingOverage`) records nothing: the plan's included allowance is used up but bought
credits still serve it (1:1 mt_a64faz59yr; before, such an event held every session on the plan until the weekly reset).

**Probes.** With no reset named, the limit holds until `probeAt`, when one session may try: 1 h, doubling per failure to
24 h; 6 h doubling to 48 h for billing and auth. A session that succeeds on the input and model clears the limit (an
Opus success clears nothing for Fable). The input's owner or an admin can clear one by hand ("Try now" on the Bank's
inputs, `POST /api/bank/limits/:id/clear`). Each change is a `bank.limit` event.

**Dispatch.** `Budget.fundingFor` takes the session's model (`Budget.sessionModel`: a building-queue row's own model, else
the agent's, else the building's). A limited input is skipped for another credential that serves the same model (an API
key when the subscription is limited); with none, the work waits and its `heldReason` and map line say why ("Max plan:
Fable limited, tries again 2026-11-01 03:28 UTC"). The model is never switched: an unasked drop in quality is worse than
waiting. A member's own input that is limited holds their grant's work; it never falls back to the pool.

**Requeue.** A work session that dies on its credential didn't fail the work: its assignment goes back to the front of the
queue with no fallback report, and dispatch funds it from another credential or holds it with the limit's reason.

**The usable balance** (`Bank.unavailable`, `Bank.usableBalance`). Claims are covered by what sessions can actually draw
on, not by every credit. A credit is left out when its input can't serve any model before the credit runs out:

- a subscription credit whose input has an every-model limit lasting past the credit's expiry (today's quota sits behind a
  reset that comes too late; a five-hour window resetting tonight leaves it in);
- an API key's remaining credit while the key is broken (billing, auth) or limited with no reset named.

A limit on one model (Fable) leaves the credit in: other models can still spend it. Free tokens' `generalTokens` is the
usable balance; `promisedTokens`, `unavailableTokens` and `unavailable` (per input, with the limit's words) show the rest
when there is any.

**The overdraft walk** (`free-tokens.ts`, Mitchell 2026-11-01: "the approved grants go on a queue … once we process the
grants we can and get to the back, the queue should stop. and while this is happening, we can show like an 'overdrafted'
number"). Nothing is stored: every read walks the claims in order against the usable balance after the operating reserve.

1. retainers (their runs are due at a time),
2. funded grants, by when they were funded,
3. open exploration reservations,
4. open proposals' asks (not promises yet, so they soak up a shortfall first and are never listed as overdrafted).

The approved claims the walk doesn't fully cover are `overdrafted`, and their shortfall sums to `overdraftTokens` (the
Bank's Free tokens section shows both in red). A funded grant with nothing covered holds its grant-lane work ("held:
overdrafted, the Bank's usable balance doesn't cover grant gr_… (N tokens short)", map line to the Bank); one straddling
the line runs. It recovers by itself: a key fixed, a reset passed or a new credit, and the next read covers it again. The
walk's result is cached for 5 s, and any new event invalidates it.

## Cancelling an input (2026-11-01)

Cancelling stops an input's future credits and forgets its key (`Bank.cancelInput`). Whatever it credited but nobody
spent expires at once, and the `bank.input` event says how many tokens lapsed (`expiredTokens`). Spent tokens stay in the
history. A credit is a promise backed only by the input's own credential, so once that is forgotten nothing can pay for
the rest:

- **Subscription:** the live credit is today's plan quota (`expiresAt` = the cancel time). Before this, replacing a
  15M-a-day donation with a 2M one left the old day's 15M spendable until its renewal (the Bank read 6.7M right after
  Mitchell set 2M on 2026-11-01).
- **API key:** the credit is what its donor agreed to be billed for, not money the town holds. Before this it stayed in
  the shared balance after the key was forgotten, and other donors' keys (or the subscription) ended up paying for it.
  Draws from the general balance don't name a credit, so the unspent rest is found oldest credit first (the Bank hands
  out the oldest live key). Each affected credit is split into its spent part and a new row for the rest that expires
  at the cancel time, so the finance identity counts the rest as `expired`.
