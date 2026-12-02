# How work gets done in a Muster Town

Status: **vision, for Mitchell's read; nothing below §10 is built yet.** Asked for in 1:1 mt_wql34b8gkl (2026-10-31): "if we don't have one already, i think a vision doc for how work gets done in a muster town is probably a good idea", then "you don't need to wait on me, go ahead and do all the things". Written by Pix 2 (as_5pkqisma36) from that 1:1 and the three that shaped the goal tree: mt_a3nvwfawer (the tree, 2026-10-30), mt_529jbnwvmi (finance) and mt_kh0zaqui0w (open questions, the map).

This is the one narrative of the loop. The per-feature docs it draws on (`docs/goals.md`, `docs/waterfall.md`, `docs/goal-directed-budgets.md`, `docs/bank.md`, `docs/wakes.md`) stay the references for how each piece works; where they disagree with this doc, a line at the top of the conflicting section points here.

Three voices, kept apart:

- **Mitchell said** — his words, quoted, with the meeting.
- **Proposed** — what this doc says the town should do.
- **Open** — what nobody has decided yet. The five that need Mitchell are in §12.

## 1. The loop in one picture

```
 humans own and edit the goal tree  ──────────────────────────────┐
        │  (captains, the Planner at hand, "Change this goal")       │
        ▼                                                          │
 the tick sees free tokens + an idle desk under a goal             │
        │  reserves one chunk (100k), starts one exploration       │
        ▼                                                          │
 the explorer picks a direction, investigates, files ONE grant     │
        │  proposal against a goal, carrying its own key results   │
        ▼                                                          │
 morning / evening review: the human funds, counters or rejects    │
        │                                                          │
        ▼                                                          │
 forks work the funded grant; checkpoints; the manager files asks  │
        │                                                          │
        ▼                                                          │
 closing it as done marks its key results met (its close names what shipped) ┘
```

Two things run the loop: **humans** at its top and bottom (what matters, what to fund, what was achieved), and **the runtime tick** in its middle (when there is money and a free desk, someone goes looking). Managers sit in between: they decide their forks' reports, roll up, and answer 1:1s. What they no longer do is decide whether to explore.

**Mitchell said** (mt_a3nvwfawer): "i naturally find myself doing a morning and evening review, and just letting the collective work in between." And (mt_529jbnwvmi): "the whole goal of this project is to create an organizational structure that is fairly autonomous, given CEO-level or VP-level direction."

**Why this doc exists.** That design was meant to keep the town moving between reviews. In practice it doesn't: on 2026-10-31 the Workshop spent 4.9M tokens on directed work (a human asked) and 0.36M on exploration, and by Pix's reading in that 1:1 the explorations, too, were queued because a human asked. In the 1:1 Mitchell said: "we have goals now, but nobody's doing any exploration work or proposing key results and grants. I don't know why." The reason is in the code. A manager wakes only on a fresh in-tray report or an open 1:1 (`packages/runtime/src/manage.ts`). A building is "blocked" only when it has no open key result at all (`packages/core/src/grants.ts` `blocked`). And waterfall §3.1 says "an idle building is silent". A quiet building stays quiet forever. This doc moves exploration out of anyone's judgment and into a rule.

## 2. Humans own the goal tree

This is mostly built (goal tree steps 1–8, `docs/goals.md`) and does not change.

- **One tree**, rooted at the town goal, edited at the Town Hall's Goal tree. Depth is unbounded, and every building is attached to exactly one node.
- **Humans edit it; managers propose.** **Mitchell said** (mt_a3nvwfawer): "tree edits i think are definitely intended for humans, although (similar to any other org) managers can propose goals and KRs to bring to a meeting".
- **Captains.** A human can captain a node, and everything below rolls up to them: they decide and fund grants in their subtree, and the Town Hall items there go to their in-tray ("Mine"). **Mitchell said**: "maybe humans get assigned to nodes in the goal tree? and everything below rolls up to them? then we get an implicit org structure". Captains are humans only for now (mt_kh0zaqui0w).
- **The Planner at hand.** "Plan with an agent" opens a 1:1 with the Planner, which has the tree, the event digest and the rollups loaded and drafts proposals for the human to accept or cut. **Mitchell said**: "a thing we need to solve is having agents at hand to get information, help articulate and plan the goals". Since mt_wql34b8gkl decision 1, the Planner is the Town Hall's manager.
- **Reorgs.** "Change this goal" (X → Y) sends every manager under the node a prep assignment and opens a planning meeting when the prep reports are in, or after 24 h. It is the one scheduled meeting kind. **Mitchell said**: "come to the meeting having reviewed your work and have proposals for what should happen underneath".

**Proposed (one change).** Goals are **standing**: a goal is a direction, never "met". A human retires it or changes it. **Mitchell said**: "some of those should really be standing goals. like we don't retire them until our priorities change? otherwise they stay on and keep generating grants?" In this doc, the thing that "keeps generating grants" is §3. Goals no longer carry key results of their own (§4).

## 3. Exploration is declarative

**Mitchell said** (mt_wql34b8gkl): "i think maybe it should be declarative or something? but basically if a manager has free budget (either earmarked to the goal or from the bank pool it's connected to) and an empty desk, it should carve out exploratory chunks of tokens (maybe 100k? idk), reserve them for a session, and have the desk go investigate a direction and write a key result + grant".

**Proposed.**

**The rule lives on the goal and is inherited down the tree**, like the goal's funding settings today (fundingAt, migration 065). Each goal may set:

| setting | default (at the root) | meaning |
|---|---|---|
| `explore` | on | whether the tick starts explorations for buildings attached at or below this goal |
| `exploreChunkTokens` | 100,000 | the tokens one exploration session reserves. **Now a town default** (gr_bre43gflz9 step 1), not a goal setting: the goal column is read by nothing |
| `exploreCapTokensPerDay` | none | **Replaced** (gr_bre43gflz9 step 1): the cap derives from the goal's desks (§8); the goal column is read by nothing |

A null value inherits from the nearest ancestor that sets one. The root sets the defaults. The Town Hall never explores: its manager, the Planner, is 1:1-only.

**The runtime tick does it, not a manager.** On each tick, for every building (Town Hall excluded):

1. **Is there a desk?** The building has a free desk slot (`freeDesks > 0`), and its queue has nothing forkable waiting. Grant and directed work always go first: exploration only fills desks the queue doesn't need.
2. **Is there money?** Read the free tokens for the building's goal (§7). Free tokens ≥ the chunk.
3. **Is the rule on?** `explore` is on at the building's goal, no other exploration of this building is still starting, and the optional cap isn't reached.
4. **Then:** write a **reservation** (a Bank row: goal, building, assignment, tokens = chunk, the same kind of claim a funded grant's remaining makes on the balance). Queue one assignment on the building queue (lane `exploration`, `goalId` = the building's goal, `reservationId`, title "Explore under <goal short name>"). The fork launcher starts it like any other work.

At most one exploration starts per building per tick. Over successive ticks a building fills its idle desks. That is the concurrency **Mitchell asked for**: "capped only by desk capacity and the free tokens".

**The explorer's brief** (a fork of the manager, like any building-queue work):

> Pick one direction under goal X. Read the goal tree around X (its words, siblings, children, archived results), the last rollups of the buildings on this subtree, the event log since the last exploration here, and the open grants and proposals (don't duplicate one). Investigate the direction: use the live town, the code and the web. End with **one grant proposal** against a goal in your subtree, carrying its key results (§4). If the direction isn't worth a grant, say why in the report and propose nothing.

**The chunk is the session's ceiling.** The desk gets the chunk as its cap (the same per-session cap mechanism the key streams need, `docs/goals.md` "Sessions and keys"), so the fork stops cleanly and files before the chunk runs out. **When the session ends, the reservation closes**: what was spent is booked as exploration on the goal (Spend by goal already attributes by `goalId`), and **what is unspent returns** to free tokens. A session that dies without a report closes its reservation the same way.

**Where the output goes.** The proposal goes straight to the decision queue and the review deck, routed to the goal's captain as proposals already are. The fork's report goes to its manager's in-tray as any report does, and the code or the manager answers it on its job's thread (since 2026-11-12 there is no rollup to fold it into). **The manager isn't woken to start anything.** The "quiet-building wake" Pix floated in mt_wql34b8gkl is not needed.

**What stays.** Directed work (a human asked) is unchanged and never waits for free tokens. Managers can still `assign` exploration with a goal or gap; that assignment draws a reservation like the tick's does.

**Open.** How big the default chunk should be against real session sizes (§12 q1). Whether the explorer may propose against a goal outside its own subtree (proposed: no; it names the gap in its report instead).

## 4. Grants carry their key results

**Mitchell said** (mt_wql34b8gkl): "i'm also kind of thinking that key results and grants should just merge? like you only file grants against goals, and the grants have key results to check (which are currently like, test expectations or something?)". And in mt_a3nvwfawer: "now that i'm talking about it it feels like KRs and KPIs are really just tools to help make goals more concrete and understood?"

**Proposed.** **A grant is filed against a goal and carries its own key results.**

- **A grant** = `goalId` + objective + approach + stop condition + ask + **key results**. Each key result has text, how to check, and a due date. A grant has 1–5 of them.
- **A key result belongs to exactly one grant.** It is dated and checkable, as today ("a concrete thing in the live town by a date"). Its status is one of open, claimed, met, met-unverified, missed (grant gr_h4m0lyhb1f step 2, migration 125): open → claimed is set by the grant's forks when they file their report (`submit_report` `keyResults: [{id, status, evidence}]`, own grant only, open or claimed, with how far along open work is in the report's words; the note names the report and the checkpoint card shows it on the key result's line with who filed it; see §6) or by the manager (PATCH /api/key-results/:id). **Closing the grant as done marks it met** (`close_grant` or the Close grant button; town hall mt_v09cn7a8yr decision 2: no human met/missed step, what shipped goes in the rollup); a stop marks it missed with the reason. A human can still flip a met one to missed (why required, a postmortem is queued) and undo it, on the grant. Today's `testingPlan` folds into these key results: a testing plan line *is* a key result without a date.
- **Met, or met, unverified** (Mitchell, 1:1 mt_msnjkpgwdb decision 9: "(c) is good"). Closing a grant as done marks each open key result **met** when its evidence names a live check (a live URL that is not a code host, a notice or event id, or the words that someone saw it on the live town), in the close note or in the key result's own claimed evidence; otherwise **met, unverified**: met on code and tests, nobody saw it run (`namesLiveCheck`, a pure function in core `kr-evidence.ts`). The grant page, the close entry on the job's thread and Bank Spending show it as such. Nobody is asked about it: an ask that targets a met, unverified key result is refused. A human can still flip it to met (it is then verified) or to missed from the grant page, and only missed wakes the manager. Not built yet (Mitchell: "a stretch for now"): one town-wide list of unverified key results, for a fork to check first when something breaks.
- **A goal keeps no key results of its own.** It holds standing direction, grants (live and archived), and the archived key results of its closed grants. A goal's "results" are what its grants achieved.
- **A grant closes** as today: done (all key results claimed, then a human marks each), stopped, cut at a checkpoint, or rejected. A missed key result still triggers the postmortem (`docs/goals.md` "Postmortems"), now on the grant.

**What goes:**

- the `key_results` rows that hang on goals with no grant, and the "KR with no funded grant" state ("open for exploration");
- `set_key_result` and `propose_key_result` (managers propose grants now; `propose_goal` stays for tree edits);
- **the key-result stoplight** (today: red = no key results or no funded grant, yellow = a key result without a grant or a grant at its checkpoint, green = every key result funded). After: green = a funded grant of the building is running, yellow = a grant is held at its checkpoint (waiting on a human), grey = no funded grant (the building explores or idles). "Blocked: no key results" goes too: with exploration declarative, a building with free tokens and a desk is never stuck, and one without them is waiting on money or desks, which the Town blockers page shows;
- exploration naming a key result (it names a goal);
- the rule "directed work naming a KR stops once a grant proposal names it" (it names a goal or a grant).

**Standing duties.** Some of today's KRs are duties, not results. The live "Town blockers" page (kr_hj8wwx0q0w) is one example: "keeps a live page ... no older than the latest rollup". **Proposed:** a duty becomes a **goal with a recurring grant**: a grant with a schedule (e.g. daily), a per-period ask, and key results checked per period ("today's edition exists and is fresher than the latest rollup"). A human funds it once. It runs each period on the building's schedule. It reaches a checkpoint when its total is spent, as any grant does. **Open:** the exact shape (§12 q2).

**Migration (proposed).**

- Every **open key result with no grant** (on 2026-10-31, 8 of them under gl_join alone, e.g. kr_2qg0ayfs1j, kr_4li00ad46e, kr_pxisdsocdp) is **dropped**: archived with the note "dropped when key results merged into grants (docs/how-work-gets-done.md §4)". Its text is kept and listed in the explorer's brief for its goal as "ideas left from the old key results", so nothing is lost; an explorer can turn one into a grant.
- **Met and missed key results stay archived on their goal**, as history.
- A **live grant** (none in the Workshop today) keeps its key result, which becomes the grant's first key result, with its `testingPlan` lines added after it.
- This rewrites live data (open KRs become archived), so the rollup that ships it says so in its "Your call" (merge rules dc_vzqoh7ppen).

**What a grant is likely to cost.** **Mitchell said** (1:1 mt_c9u1kr15jp, 2026-11-02): "right now they seem kind of randomly guessed? ... look at previous grants and what they closed at". Every ask now carries an estimate read from the grants already closed as done or cut (core `grant-estimate.ts`, `Grants.estimateFor`): how many there are, the median spent ÷ funded collective-wide and in the building, and the 3 nearest (by key-result count, then by funded tokens against the ask) with the least and most they spent as the range. It is one line, e.g. "ask 200,000 · 3 similar grants spent 180,000–610,000 (median spent/funded 1.21 across 39 closed grants; this building 0.95 across 12)", in the `propose_grant` answer, on the Town Hall proposal card and the grant page (`GET /api/grants/:id` `estimate`, signed out too) and on the review deck's proposal slide. It is advisory: the manager still names the ask and nothing is refused. It is pure arithmetic over existing rows, so it spends no tokens. Each propose records it on the grant (`grants.estimate`, migration 083) and the `grant.closed` event carries its `estimateLow`/`estimateHigh`, so estimate and actual can be compared; a grant proposed before that is estimated fresh when shown.

**The model's estimate beside it** (step 2, same 1:1). Right after each propose the runtime makes one call on the building's `cheapModel` (runtime `estimate.ts`, on the `grant.proposed` wake rule): the prompt (core `modelEstimatePrompt`) lists the collective's closed grants (objective, key results and their count, funded, spent, outcome, sessions) and the new plan (objective, key results, approach, ask), and the answer is a low–high range in adjusted tokens with one sentence of reasoning, saved as `estimate.model` (`low`, `high`, `note`, `modelId`, `sessionId`). The call is funded through the Bank (`fundingFor`) and booked like any host call: a `purpose: estimate` session on the building's manager, in the directed lane. The card and grant page then read "estimate 150k–400k (model) · similar grants spent 180k–610k". If the call fails, the answer is not a range, or the Bank can't run it, the proposal keeps the history range only; a proposal never waits on the model. **At close** the range the grant is held to is the model's when it answered, else the similar grants': the `grant.closed` payload carries `modelLow`/`modelHigh`, `insideEstimate` and `estimateLine` ("estimated 150,000–400,000 (model), spent 604,146: outside the range"), the grant page shows that line, and the Bank's Spending sentence ends "N of M closed grants landed inside their estimate" once any closed grant carries one (`/api/finance/spend` `grants.estimates`; `npm run check:finance` holds every range low ≤ high, in adjusted tokens).

## 5. The review: fund, counter or reject

Since legible delegation step 5 the deck reads the open asks in the Secretary's rank order and opens on its money slate (fund, hold, skip); the Secretary ranks and never funds: see [docs/legible-delegation.md](legible-delegation.md) §6.

Built (the deck, kr_2qg0ayfs1j; captains' "Mine"; the funder filter) and unchanged, except that proposals now arrive from the tick's explorers and not only when a human asked.

**Mitchell said** (mt_529jbnwvmi): "i actually really like reviewing the grants, i think that's one part i would keep: human review of grants." **No grant starts itself.**

**Proposed.** The morning and evening review is where a human:

- **funds, counters or rejects** each grant proposal, judging it on the slide: the goal path, the key results with dates, the ask against the free tokens left under that goal;
- **decides checkpoints** (continue, adjust, cut);
- **flips a key result to missed** (with why) on a grant closed as done when it did not ship; closing a grant as done marks its key results met (town hall mt_v09cn7a8yr decision 2), so there is no met/missed step in the in-tray;
- **accepts or cuts** goal proposals (tree edits).

**Counting open proposals' asks in free tokens** (§7) is what keeps the review from flooding: once the town has proposed as much as it can afford, exploration stops until the human decides. **Mitchell said** (mt_529jbnwvmi): "i think one change from #2 is that we count both funded and pending grants in that number". A rejected or countered proposal frees its ask.

**Withdrawing a proposal** (Mitchell, 1:1 mt_a6wb51enia): a manager takes back its own proposed or countered grant with `withdraw_grant` (grantId, a required note saying why). It closes as `stopped` (history action `withdraw`, the note kept on the grant and sent to the humans who could fund it), leaves the decision queue and the deck, frees its ask, and its key results archive like a rejected proposal's. To change a plan: withdraw, then `propose_grant` fresh. A funded grant is not withdrawn (`close_grant` or a human's cut).

**Open.** Whether one goal needs a limit on open proposals, so twenty explorers don't file twenty variants of one idea (§12 q5).

## 6. Funded work, checkpoints and rollups

Built and unchanged (`docs/waterfall.md`, `docs/invariants/grants.md`):

- **Since 2026-11-12:** rollups are retired. A manager names what shipped when it closes a grant (`close_grant` with `shipped`, one notice per item), files what only a human can settle as an ask when the need appears (`ask`, or `review` with `ask`), and writes nothing for the rest: it is the record on the job threads. A team-lead session ends by stopping, with no report. The two bullets below on rolling up and on a rollup's ask are the old rule. Also since then the outbox is retired. `request_human` files a do ask in the decision queue: Done (the note is the report back, and it wakes the author) or Decline (with a note). There is no Claim and no Outbox panel.

- A funded grant's work runs on the building queue. Forks (copies of the manager, one per assignment, one per free desk) take it, in lane `grant`. The proposal carries its plan as 1-5 steps: funding queues step 1 there by itself, and each step's report (verdict not pivot) queues the next; there is no manager kickoff session (grant B gr_b5fyqibfx2).
- **Effort is desks.** **Mitchell said** (mt_529jbnwvmi): "i think effort steering should basically be how many desks you assign to a goal subtree". More desks under a goal means more sessions at once, both for grants and for exploration.
- **Superseded:** a funded grant now holds only at its ceiling (its tokens), each step's report files a forecast on the grant, and steps are sized S/M/L by a table ([docs/legible-delegation.md](legible-delegation.md) §7). The hold described next is the old one.
- A funded grant **holds at its checkpoint** when its spend reaches its tokens minus a reserve of min(150k, a third) (computed; the reserve covers the sessions already running, which finish and book). After a human continues it, it holds again at 100%; an adjust recomputes the hold point. `GET /api/grants/<id>` returns `holdAtTokens` and the grant's spend line shows "holds at N". No manager session writes the checkpoint (grant C gr_95svkzi4l6): the card assembles itself from the grant's reports and the key-result evidence its forks file with `submit_report`. **How evidence reaches the card:** a fork whose session runs in the grant lane passes `keyResults: [{id, status, evidence}]` (its own grant's open key results only; status not-started / on-track / at-risk / claimed; evidence = where a human checks it) and optionally `topUp: {tokens, buys}`; core checks them before the report is filed (another grant's key result, an exploration or directed session, or a status above claimed is refused with the reason) and then sets each key result's status, a note ending "(report dc_…)" and `statusBy` = the fork, and replaces the grant's top-up line (the latest wins; a continue or adjust clears it, a hold keeps it). A grant-lane report with neither gets a warning, not a refusal. The checkpoint card (in-tray row and deck slide) leads with that evidence: "No evidence filed by the forks" when no agent set a key result, one line per key result "✓ shipped / ✗ not shipped / ~ partly: <note> (who)" (claimed or met = shipped, not-started or missed = not, on-track or at-risk = partly), the grant's own reports (title, author, verdict), spent vs granted, "A top-up of N tokens buys: …" (only when a fork filed one) and the Shipped titles of a linked close report, then Continue / Adjust / Cut; the key results and stop condition sit below a fold. A proposal that names the earlier grant of its building it continues (`propose_grant` `continues`, 1:1 mt_z1b38bwg98) shows that grant's evidence first; a proposal that names none shows no other grant's evidence. A grant whose work is done early closes as done (`close_grant`), and its unspent tokens return.
- **Stopping a funded grant** (Mitchell, 1:1 mt_a6wb51enia; grant gr_8i952perny) is a human's: `POST /api/grants/:id/stop {reason}` (core `Grants.stop`), for whoever can fund it (`building.fund`, or the captain of its goal). A manager can't: its `close` with outcome `stopped` works only on its own proposal (that is `withdraw_grant`), and on a funded or checkpoint grant it gets 403. The stop winds the grant down in one go. The grant goes to `stopping`, which is not live: nothing new starts on it and its unspent rest stops being claimed. Every fork running work on it is asked to wrap up (as `stop_fork`, with the reason, and the 5-min hard stop). Its queued work is cancelled, each row saying "Grant stopped: <reason>". Its open key results archive as missed with that reason (no postmortem: the reason is the why). The manager is told. Once no session runs on it (at once when none did; the runtime tick checks), it closes as `stopped`. Spend stays as booked. `grant.closed` records the reason, spent, granted and returned. Pool-funded, the rest is free tokens again; member-funded, nothing moves and it stays on the member's input. In the web, a funded or checkpoint grant's row (decision queue, grant panel) has **Stop grant…** with a required reason for whoever can fund it; the stop then sits in the in-tray's "Stopped: for the record" section and on a review-deck slide (who stopped it, why, spent of granted, where the unspent rest went) until 3 days after it closes. Nothing to decide, so it is not counted in the badge.
- **Work goes to the building, never to a forking manager as a worker** (Mitchell, 1:1 mt_lsyqj98z0w; design note dc_vxsq9g008a). Any job that names a forking manager (`assign` with its own id, a meeting decision, a retry, a park) goes on the building queue and a fork runs it; the manager never runs a work session: it decides in its team-lead session and talks in 1:1s. What it must decide reaches it as an entry on a job's thread (ids en_…, answered with `review`): a human-origin `tell` or @mention, an outbox answer, a human's counter, reject or cut of its grant, a session that ended without a report (core `wakes.ts`, `jobs.ts`). Reports that need nobody never reach it: the code answers them (core `answer.ts`), so its in-tray holds only what needs judgment, and what only a human can settle it passes up as an ask (`review` with `ask`). Only a manager with no forks (the Town Hall's Secretary) or a visitor keeps its own queue.
- The manager decides each fork's report (approve, continue, redirect, stop) and **rolls up** to the Town Hall whenever something new is live and decided, at least ~4 h apart (mt_7mhv73quu3).
- Directed work (a human's 1:1, flag or meeting decision) bypasses all of this and is never held by exploration rules.
- **A rollup's ask lives on the item's own row** (Mitchell, 1:1 mt_7b4zc7yja3: "it's irritating to have reports that basically say 'go look at your grants and fund gr_xxxx'"). A rollup that names a decision that already has its own decision queue row (a grant proposal, a checkpoint, a grant closed as done, a retainer ask) shows on that row and on its deck slide as "<building> asks you to fund (continue, mark, approve) this: <the rollup's line about it>", with a link to the rollup (core rollup-asks.ts, `asks` on the in-tray's grants and retainers). A rollup that asks nothing else (no Shipped items, and a Needs section that says nothing) is acknowledged when it is filed (decision approve by the system, tag `folded`) and is no card of its own; one with Shipped items keeps its card, which says its ask is on that row. A checkpoint or close rollup is its grant's report and always stays.

## 7. The Bank: one balance, earmarks, free tokens

**Mitchell said** (mt_529jbnwvmi): "Right now, there's only one pole, and every building pulls from the same pole ... I don't know that I really want to split the pot right now." Then: "so we drop bank pools? but we leave earmarks for users who want to fund specific goals?" And in mt_wql34b8gkl: "are bank pools obsolete now that we changed the bank structure?"

**Proposed (decided in mt_529jbnwvmi decision 1; the code is still to do):**

- **One balance.** Every input (a subscription, a donated key, a lump) pays into it. **Pools are deleted** (`BankPool`, `Goal.poolId`, `Building.poolId`, the Pools tab). Migration 065 already put every goal on General, so prod loses nothing.
- **Earmarks** stay. An earmark is a credit scoped to a goal: it pays only for work in that goal's subtree (built, migration 064).
- **Draw order** (built): the grant's own input, then the nearest earmark walking up from the work's goal, then the general balance. One key per session.
- **Free tokens** is the one number exploration reads, computed per goal:

```
free(goal) = general balance
           − the operating reserve             (town setting, default 500,000)
           + earmarks at or above goal (balances)
           − funded grants' remaining tokens   (whole town; under goal for earmarks)
           − open proposals' asks              (likewise)
           − open exploration reservations     (likewise)
           − funded retainers (tokens per run × runs left; §7a)
```

**The operating reserve.** **Mitchell said** (mt_lb7tm75jgb): "i urgently need an operational budget reserve of like 500k. so that way even if grants and exploration burn through the rest, i can still do 1:1s and stuff". The town setting `operatingReserveTokens` (default 500,000; an admin edits it on the Bank's Overview or `PUT /api/town/operating-reserve`) comes off the general balance before any claim, never below 0; earmarks are untouched. So exploration never reserves it. Funding a grant is never refused for lack of tokens (Mitchell, 1:1 mt_fgsticyyhr, 2026-11-02: "i should be able to adjust or approve grants regardless of the state of the bank. they should just increase the overdrawn number and go on the queue to be done"): what the usable balance can't cover is overdrawn, and the grant's work waits its turn (docs/bank.md, the overdraft walk). Since 2026-11-02 the reserve is kept for manager sessions: work of every lane waits at the lane gate while the general balance is within it, and only a session with no assignment (deciding the in-tray, a 1:1, a meeting) draws it down to 0; directed work, which had eaten the reserve ahead of the managers, now waits for free tokens like exploration (invariants bank.md 7c, assignments-lanes.md 5 and 6).

Since 2026-11-01 the general balance here is the **usable** balance: credit no session can draw on (a broken key, a limit
lasting past its credit's expiry) is left out, and the claims are walked in order (retainers, funded grants by funding
time, reservations, asks) so funded work past the line waits as overdrafted (docs/bank.md "Promised and available").

Funded grants, proposals and reservations under *other* goals still claim the general balance, because it is shared. An earmark only counts toward the goals under it, and only the claims under it reduce it. Free tokens can't go below zero. At zero, the tick starts nothing under that goal.

- **Reservations** are Bank rows (`bank_reservations`: goal, building, assignment, tokens, opened, closed, spent). They are the only new Bank object. A funded grant's claim stays derived (`grantTokens − spent`), as it is today.

**Open.** Whether free tokens should also count stream income over a horizon (a week), as `docs/goals.md` "Exploration: free funds" proposed, or only what is in the Bank now (§12 q4). This doc's formula uses only what is there now: a reservation must be backed by tokens that exist.

## 7a. Retainers: standing money for scheduled jobs

**Mitchell said** (1:1 mt_cyd2t5ioob decision 2): recurring scheduled jobs must not draw on grants (grants are one-time); every recurring job needs a human's approval, kept apart from grants, under the name "retainer".

**Built** (core `retainers.ts`, migration 077):

- A schedule carries `tokensPerRun` (Bank tokens: Opus 5.5 output tokens) and a retainer state: `none | asked | funded | countered | rejected | ended`. Its **ask** is tokensPerRun × runs left (a repeat counts its occurrences from the next run to `endsAt`, capped by `times`; a one-shot is 1).
- **Lane.** A repeating schedule is never lane grant (refused on create; migration 077 turned live repeating ones into retainers waiting on their manager to set tokensPerRun, which asks; a one-shot may still run on a grant). An agent's repeating job must be a retainer. Each fire's assignment runs in lane **retainer** with `sourceId` = the schedule; its sessions book against the schedule (**drawn**, derived from sessions like a grant's spend). Nobody assigns lane retainer by hand.
- **Holds.** A run is held ("retainer not approved") until the retainer is funded, and when drawn + tokensPerRun would pass the approved total. A run that reaches tokensPerRun is asked once to wrap up (the explorer's ceiling mechanism).
- **Approval.** A schedule with tokensPerRun > 0 asks on creation: a decision queue row in its own section ("Retainers for scheduled jobs": "Workshop asks for a retainer: <title>, N tokens × M runs to <date> = T") and a deck slide (kind `retainer`). A human with `building.fund` (or the goal's captain) presses **Approve** (never refused for lack of tokens, the grants' rule since 2026-11-02: a run the usable balance can't cover is missed), **Counter** (a note, a per-run amount and/or an end date; the manager answers with a `schedule` edit, which asks again) or **Reject**. The manager hears in their inbox. `POST /api/schedules/:id/retainer {action, note, tokensPerRun?, until?}`.
- **The Bank's fourth claim.** A funded retainer claims tokensPerRun × the runs due within the town's lookahead (default 6 h) plus what a run under way may still spend, never more than its approved total less drawn (since 2026-11-01; before, every run left). A run due with nothing usable to run on is missed, not queued (docs/bank.md). GET /api/bank `free.retainerTokens` / `retainerJobs`; the free-tokens sum in the Bank's Balance sidebar shows "Retainers: N tokens across M jobs"; each Schedule card shows per run, runs left, drawn and the state.
- **Re-ask and release.** Raising tokensPerRun or adding runs (a later end, more times) moves a funded retainer back to asked; lowering or shortening keeps it funded. Cancelling, the last run, or a paused schedule passing its end ends it and releases the unspent claim (`retainer.released` event).

## 8. Exploration is capped by desks

**Mitchell said** (mt_wql34b8gkl): "exploration budget should probably be unlimited for now (capped only by desk capacity and the free tokens), with the option to add a cap if you want it either town wide or per subtree".

**Proposed.**

- **No allowance.** The per-building daily exploration allowance goes (`explorationTokensPerDay`, `EXPLORATION_SHARE`, `grantDesk.exploration`, "held: exploration allowance spent today"). So does the separate directed bucket's role as a counterweight to it (directed spend is still metered and shown).
- **Concurrency = desks; money = free tokens.** Nothing else limits exploration.
- **The cap derives from desks** (gr_bre43gflz9 step 1, replacing the optional `exploreCapTokensPerDay` below): every goal's daily cap is its desks × the town default `exploreTokensPerDeskPerDay` (seed 22,727 tokens per desk per day: the live town's 22 desks under the root then gave 499,994, today's 500,000). A goal's desks are the desk total in force there when one is set, else the headcounts of the buildings at or under it. A cap smaller than one chunk still lets one explorer a day start under that goal (a 2-desk goal would otherwise never explore); a cap of 0 lets none. The chunk is the town default `exploreChunkTokens` (seed 100,000). An admin sets both on the planning desk's Step sizes tab (`PUT /api/town/defaults`), beside the town's exploration switch `exploreOn` (step 2; off wins over every goal). Step 2 cut the goal editor to one Desks field with a derived line, and made a goal's desks bound the live forks under it (core forks.ts `goalDeskBound`; docs/goals.md "Effort steering is desks"). Step 3 added the town default `grantsInFlightPerDesk` (null = no limit): when set, a goal whose grants in flight (proposed, countered, funded, checkpoint, at or under it) reach floor(desks × it) starts no new explorer under it, with that reason in the explore block (core free-tokens.ts `grantsInFlightAt`); a manager may still propose there, and the proposal's note says the goal is at its limit.
- **Formerly an optional cap** (`exploreCapTokensPerDay`) on any goal, inherited down: the sum of reservations opened today under that goal can't pass it. On the root it is the town-wide cap. **Caps combine as the minimum on the path to the root** (1:1 mt_a6wb51enia, gr_yu6qw3j9x5): every cap on the path holds, so the binding one is the smallest (core `exploreCapAt` returns it with the goal that sets it; the goal tree's cap line names that goal). A captain can tighten a cap set above them but never loosen it: a child's 5,000,000 under a root's 500,000 still explores at most 500,000 a day. Only a human with `goals.edit` and funding rights there (an admin or the goal's captain) sets it, as with today's exploration setting.
- **Desks per subtree** (`desksTotal`, 1:1 mt_a6wb51enia, gr_yu6qw3j9x5): the other throttle on a captained subtree, never a per-captain token budget. Any goal may set the most desks (the sum of the `headcount` of the buildings attached at or under it) its subtree may have. Totals combine like the cap, as the **minimum on the path to the root** (core `desksTotalAt`), and every total on the path holds. An admin or the goal's captain (or a captain above) sets it; a captain can't set more than the total in force above them. Raising a building's desks, building one, or attaching one into the subtree past a total is a 409 naming the goal and its total, for admins too (a rule of the tree, not a permission). A total set below the desks there now is allowed and only blocks further raises. The goal tree shows it as the one Desks field; since gr_bre43gflz9 step 2 the total also bounds the live forks under the goal (the Queue tab names the goal when it holds work).
- **Switching off** is the same setting: `explore: off` on a goal stops new explorations under it. Running ones finish.
- **The daily caps are gone** (1:1 mt_q10xf3bkoq, 2026-10-31): the per-agent cap (`dailyTokensPerAgent`) and the fork-family cap (× headcount) no longer hold any work; desks, free tokens, the optional exploration cap and grant totals are the only gates. The column stays, read by nothing.

## 9. The map is drawn from the tree

Built as goal tree step 2 (`packages/core/src/world/tree.ts` `treeLayout`): the Town Hall at the root, a plaza per goal, roads as the tree's edges, a building hanging under its goal's plaza.

**Mitchell said** (mt_wql34b8gkl): "the town organization does not look very good. I get that it's a first pass on auto-generating town structure from the gold tree, but that doesn't mean it should be ugly." The obvious fixes: "We don't need an empty lot for every unassigned goal. Buildings don't need a plaza. We should try to pack the buildings together so that it actually feels like a town." The shapes he floated: "A tree with the Town Hall at the root. More radial, kind of like the spokes of a wheel. More like a town, where you have big plazas with fountains and stuff, and the buildings are connected that way, like related buildings go in related plazas."

**Proposed: the obvious fixes, whatever the shape.**

- **No lot or plaza for a goal with no building under it** (built, PR #168: nothing draws for it; a goal with no building of its own and one drawn child folds into that child). This closes the "empty-goal look" question from mt_kh0zaqui0w.
- **No plaza per building** (built, PR #168): a building's door opens on its parent goal's street; a goal with drawn children gets its own street one row down, with a signpost. Buildings sit one tile apart.
- **Pack.** Lots sit on both sides of a road, two tiles apart. A chain of single-child goals folds into one road with its signposts in a row, which closes "long walks".

**Proposed shape: a tree from the Town Hall whose first level is plazas.** It is a hybrid of his first and third shapes:

- The Town Hall square at the top, with the Bank.
- One **big plaza with a fountain per child of the root** (today Fund, Join, Trust, and the attached goals under them).
- **Streets** running out of each plaza, one per goal below it, with buildings packed along both sides.

Related buildings share a plaza because they share a top-level goal. Walking from the Town Hall to a building still walks down the tree, and a reorg still redraws it.

**Not radial.** A tile map is rectangular, so spokes waste the corners and give diagonal roads in a grid world. Adding a sibling also changes every spoke's angle, which breaks the stable-layout rule (adding a building must not move the others).

**Open.** The pick is Mitchell's (§12 q3). Proposed: the obvious fixes ship first as their own PR; then three mock layouts of the live tree, one per shape, as pictures; then build the one he picks.

## 10. What changes from today

| | today | after this doc |
|---|---|---|
| Who starts exploration | a manager, only when a report or a 1:1 wakes it; in practice only when a human asks | the runtime tick, by a rule on the goal, whenever there are free tokens and an idle desk |
| Exploration budget | per building per day: 10% of the pool's inflow, or `Goal.explorationTokensPerDay` | none by default; an optional per-goal cap, inherited (root = town-wide) |
| Exploration's unit | a session that spends against today's allowance | a reserved chunk (100k default), returned unspent at session end |
| Exploration names | an open KR with no funded grant, or a gap | a goal |
| Key results | live on goals; a grant names one KR, plus an undated testing plan | live on grants (1–5, dated, checkable); goals keep none; testing plan folded in |
| `set_key_result`, `propose_key_result` | managers write and propose goal KRs | gone; managers propose grants and goals |
| Stoplight | red (no KRs, or no funded grant) / yellow (a KR without a grant, or a checkpoint) / green | green (a funded grant runs) / yellow (a checkpoint waits on a human) / grey (none); no "blocked: no KRs" |
| Standing duties (Town blockers) | a KR that never closes | a goal with a recurring grant |
| Bank structure | pools (all on General since 065), earmarks, draw order | one balance, earmarks, draw order; pools deleted |
| What exploration reads | the allowance and the pool's remaining | free tokens = balance + earmarks − funded remaining − open asks − open reservations |
| Human review | fund / counter / reject grants; edit KRs | the same for grants; marks key results met / missed on the grant |
| Map (steps 7–8, PR #168, #179) | a plaza per goal (an empty plaza for a goal with no building), every building on a goal plaza | no lot for empty goals, doors on the goal's road, packed lots; first level as fountain plazas (pending his pick) |

**Landed** (2026-10-31): every row but "Standing duties" is the code on main (PRs #169, #173, #171, #168, #179; see §11 Status). Standing duties wait on step 6.

## 11. Build order

**Status (2026-10-31, step 9's docs sweep).** Landed on main: steps 1 and 3 (PR #169 = 8d18dbc, migration 067, with step 2's `bank_reservations` table and the cap column); step 2, the explore tick (PR #173 = 49afcdd, migration 068; core `explore.ts`); steps 4–5, key results merge into grants (PR #171 = 5bead7f, migration 069); step 7, the obvious map fixes (PR #168 = b4c2dc1); step 8 as a picker of all three shapes rather than one pick (PR #179 = 343c5c5, `town.mapLayout`, migration 070); step 9, this sweep. Not built: step 6 (recurring grants), waiting on §12 q2.

Each step is one PR, with tests and docs, merged green and redeployed by the Workshop under the merge rules (dc_vzqoh7ppen). Migrations are additive (new tables, new nullable columns, back-fills); their numbers are checked against main's highest right before merging (066 on 2026-10-31). Steps 1–3 touch the Bank, and Mitchell's go-ahead in mt_wql34b8gkl ("go ahead and do all the things") is the sign-off for them.

1. **Free tokens (read-only).** Core `Bank.freeTokens(goalId)` per §7, from the balance, earmarks, funded grants' remaining and open proposals' asks. It is shown in the goal tree's Funding block and in `GET /api/goals/:id`. No migration, no behaviour change.
2. **Reservations and the explore rule.** A migration adds `bank_reservations` and nullable `goals.explore`, `goals.exploreChunkTokens`, `goals.exploreCapTokensPerDay`, inherited through fundingAt. The root back-fills on / 100,000 / none. The runtime tick's explore step (§3) does its work; the desk cap is the chunk; the reservation closes at session end. Exploration assignments name a `goalId`. Free tokens subtract open reservations. **Built** (PR #173): `exploreTick` runs every runtime tick. Per building (Town Hall excluded) it starts an explorer when the rule is on, the manager can fork, a desk is free, nothing else startable is on the building queue, no reservation of the building is open, none opened in the last 30 min (`EXPLORE_MIN_GAP_MS`; since gr_6id9g7u9cj, 30 min × 2^n after n explorations in a row found nothing, at most 24 h, reset by a proposal, non-exploration work or a human's decision, tell, flag or meeting line), no proposal of the building is open, free tokens ≥ the chunk and the cap isn't passed. The explorer is an exploration assignment (gap "Explore under: <goal>", `reservationId`) on the building queue; the lane gate lets it run on its reservation. An open reservation claims its tokens less what its sessions spent; it closes (unspent returns) once its assignment is no longer pending or active. There is no hard desk cap: at 90% of the chunk the explorer is interrupted once and asked to file. Forks may `propose_grant` as their manager (since step 4, with `goalId` and the grant's own key results). Events `exploration.reserved`, `.started`, `.proposed`, `.closed`. **Exploration journal** (gr_6id9g7u9cj step 2, `exploration-journal.ts`): every goal-directed building with a manager has a town-kept topic page "Exploration journal" (seeded from the last 7 days); once a closed reservation's sessions have all ended (so its tokens are booked; event `exploration.journaled` marks it) the tick adds one line on top (closed at, the report title and id, "proposed gr_x" or "nothing: <first sentence of its Findings>", adjusted tokens), keeping the last 60 and any text above the lines. Every new explorer gets the page attached (`pages`, so it opens in full in its first message) and is told to read it first, not to re-explore a direction it rules out unless what that waited on has moved, and to name the lines it built on. The on/off is the town switch on the planning desk's Step sizes tab (gr_bre43gflz9 step 2; old goal ask cards' `explore:` still set a goal's own).
3. **The allowance and pools go.** Remove `explorationTokensPerDay`, `EXPLORATION_SHARE`, `grantDesk.exploration` and the "exploration allowance spent" hold. Remove `BankPool` and `poolId` (goal, building) from code, API and the Bank panel (the Pools tab, "Pool: X" lines); the columns stay, read by nothing. Update the manual's Bank section.
4. **Grants carry key results.** A migration adds nullable `grants.goalId` and `key_results.grantId`, and back-fills the goal and the KR of each existing grant. `propose_grant` takes `goalId` + `keyResults: [{text, howToCheck, due}]` (1–5), and `testingPlan` folds in. Met / missed are marked on the grant's panel and deck slide, and the manager's checkpoint verb set each key result's status (removed by grant C: the forks file it with `submit_report`). `keyResultId` stays readable for old grants. **Built with step 5** (PR #171, migration 069, as_6vdqloo3yi): checkpoints and close act on all of a grant's open key results; a rejected proposal's key results archive with it.
5. **Goal key results go.** Archive open key results with no grant (rewrites live data: its rollup says so), keeping their text as "ideas" in the explorer's brief. Remove `set_key_result`, `propose_key_result` and `add-kr` goal proposals, and "blocked: no key results"; the stoplight becomes the grant-based one of §4; remove KR naming in exploration and directed lanes. Remove the KR cards from the goal tree; the archived ones stay on their goal. **Built** (PR #171): the dropped key results are listed as ideas in the desk brief's "Goals and grants" block; the building's Goals tab still shows its grants' key results under their objectives; the Town Hall and building "add key result" forms are gone.
6. **Recurring grants for standing duties.** A grant gains an optional schedule and per-period ask, and its key results are checked per period. Town blockers moves to a goal with a recurring grant.
7. **Map: the obvious fixes.** No lot for empty goals (a signpost), doors on the goal's road, packed lots, single-child chains folded. This is independent of steps 1–6 and may land first. **Built** (PR #168).
8. **Map: the shape.** Three mock layouts of the live tree as pictures for Mitchell, then the one he picks (proposed: fountain plazas at the first level, streets below). **Built as a picker** (PR #179, migration 070): fountain plazas, plain tree or radial, picked on the town map.
9. **Docs sweep.** `docs/manual.md`, `docs/architecture.md`, the invariants docs (grants, bank, assignments-lanes) and `AGENTS.md` true to the code; the superseded sections of the older docs are trimmed to pointers. **Built** (this PR).

## 12. Open questions for Mitchell

1. **Chunk size.** You said "maybe 100k". The town's real work sessions run p50 ≈ 43k and p90 ≈ 120k adjusted tokens (`Bank.expectedSession`, 2026-10-30), so a 100k chunk ends a long investigation early. Keep 100k as the root default, or default the chunk to the expected session (today ~120k)?
2. **Recurring grants.** For a standing duty like Town blockers: fund once with a per-period ask that runs until its total is spent (proposed), or re-fund each period from the deck?
3. **Map shape.** Fountain plazas at the first level with streets below (proposed), a plain tree, or radial? Or should I just build the obvious fixes and show you the three mocks before you pick? **Answered** (1:1 mt_q10xf3bkoq): all three, as a town-wide picker on the town map (PR #179).
4. **Horizon in free tokens.** Only what is in the Bank now (proposed: a reservation must be backed), or also a week of stream income, as `docs/goals.md` had it?
5. **Proposal flood.** With exploration uncapped, a goal with many desks could fill your deck. Leave it to free tokens (open asks count, so it stops itself), or add a default limit of open proposals per goal (say 3)?
