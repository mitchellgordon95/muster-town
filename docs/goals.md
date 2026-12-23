# Goals: one town-level goal tree

Status: **built**. This page describes the goal tree as it runs now. Decided in 1:1 mt_a3nvwfawer (2026-10-30, decision 1) and 1:1 mt_kh0zaqui0w; key results moved onto grants in [how-work-gets-done.md](how-work-gets-done.md) §4, and grant gr_h4m0lyhb1f (2026-11-19) made goals, grants and key results three things with one shape each. The design passes, the migration plan and the build order are in git history.

## Why

Each building used to own its own goal, objectives and key results, joined only by a KPI label (fund, join or trust) on each objective. To learn what a building was doing, or to steer it, Mitchell had to visit it and talk to its manager, and goal editing sat on the planning map.

Goals came out of buildings, as the Bank's money had. There is **one goal tree for the town**, edited at the Town Hall, and **each building attaches to one node** of it. The map is drawn from the tree.

A note on scope. Mitchell observed that this is turning into an org/corporation sim. It borrows only what the town needs: a captain per node, one reorg action, and a board view of the queue. It takes no lean, agile or waterfall ceremony. There are no sprints, standups, retros or scheduled planning. **The iteration is Mitchell's morning and evening review, plus small assignments in between.** The one scheduled meeting the tree needs is the reorg meeting (§ "Change this goal").

## The model in one picture

Three things, one shape each:
- A **goal** is a standing direction in one town tree. It is never met. The root is the town goal; any goal may have child goals.
- A **grant** is a funded plan filed on one goal (`goalId`). Its building does the work.
- A **key result** belongs to one grant (`grantId`), is dated, and has one status: open, claimed, met, met, unverified, or missed. Goals keep no open key results; a met or missed one stays under its goal as history.

Each building is attached to one goal; its **subtree** is that goal and everything under it.

## Data model

Ids are stable: every `kr_…` kept its id, status and grant, and every former `ob_…` objective is a goal with the same id (migration 124 dropped the objectives table).

- **`goals`**: `id` (`gl_…`, or the old `ob_…`), `parentId` (null only for the root), `position`, `text` (≤300 chars), `ownerId` (nullable; see Owners), `status` (`active` | `retired`), `retiredAt/By/Note`, `createdBy`, `editedBy`, `sourceDocIds`, `createdAt`, `updatedAt`.
- **`key_results`**: `grantId` (its one parent), `goalId` (a copy of the grant's goal, written only with the grant), `due`, `status` (`open` | `claimed` | `met` | `met-unverified` | `missed`), `statusNote`, `statusBy`, `archivedAt`, `underReviewSince` (set by a reorg), `postmortemDocId`. No `buildingId`, `objectiveId` or evidence column (migration 125): its building is its grant's.
- **`buildings.goalId`**: the one goal the building is **attached** to. **Every building has exactly one attachment** (1:1 mt_kh0zaqui0w): it is set at creation (default: the root), editable in building settings, and never unset; the service refuses a null. A building's **subtree** is its goal and everything under it. Several buildings may share a goal. One attachment is also what the map needs: a building stands in one place (§ "The map is the tree"). Attach changes are events (`goal.attached`), so no history table.
- **`goal_proposals`**: `id` (`gp_…`), `action` (`add-goal` | `add-kr` | `edit` | `move` | `retire` | `promote`; promote turns a KR into a goal), `targetId`, `parentId`, `fields` (JSON), `why`, `proposedBy`, `buildingId`, `reorgId` (nullable), `sourceDocIds`, `status` (`open` | `accepted` | `cut` | `superseded`), `decidedBy/At`, `note`.
- **`goal_changes`** (the reorg): see "Change this goal".
- **The public tree is counts, not rows** (gr_nomgfeu5md). `GET /api/goals` (core `Goals.publicTree`) sends each goal's archived key results as `archivedKrs {total, met, unverified, missed}` and `keyResults: []`, so its body stays flat as grants close (it was 610 KB, 94% archived key result rows). The Goal tree panel loads a goal's rows from `GET /api/goals/:id` when it opens; `GET /api/key-results/:id` gives one row (a deep link's goal, a kr_ link's label). The funding blocks are cached while the goals, buildings, grants, reservations and town settings they read are unchanged, for at most 15 s (`TREE_FUNDING_TTL_MS`) and the same UTC day. In-process readers (`Goals.tree`: the review deck, the Planner's `plan`) still get every row.
- **History is the event log.** Every change appends an event with the actor and a before/after payload: `goal.created / edited / moved / retired / owned / changed`, `kr.created / updated / archived / under-review`, `goal.attached`, `goal.proposal`. Agents read these events (`GET /api/goals/:id/history`, the Planner's event digest); the web shows no history, not even a "last changed" line (1:1 mt_n25udpflus decision 5: agents care about the changelog, humans don't). There is no audit table.

**Grants** sit in the tree by `goalId` alone (grant gr_h4m0lyhb1f step 3, migration 126 dropped `grants.keyResultId` and its copies on assignments and schedules). Routing (`Goals.route`), the funder line, spend by goal (`goal-spend.ts`, now by grant: `GoalSpend.byGrant`), the Bank's earmark pick (`Streams.nodeOf`) and `Grants.canFund` all read grant → goalId; a grant's key results are read by their own `grantId`. The grant's building still does the work, and the Bank pays by draw order (see Finance).

## Who can change the tree

Humans with `goals.edit` (town admins, and a node's captain on their subtree) edit the tree. Managers and their forks propose goals (`propose_goal`) and grants with their key results (`propose_grant`); a human decides each.

## The Town Hall goal editor

There is a new place in the Town Hall, the **Goal tree** (a wall chart by the in-tray). It opens a large sheet over the map (not the side panel; UX pass dc_yn8gl1rmyt) with two columns:

1. **Tree** (left): a grab-able canvas drawn like a textbook tree (1:1 mt_cyd2t5ioob decisions 4-6; `GoalCanvas.tsx`, layout in `goalCanvas.ts`). The root box sits at the top, each goal's children in a row beneath it, joined by elbow lines; a parent is centred over its children's row so subtrees never overlap. Drag empty canvas to pan, wheel or pinch (or − / +) to zoom, Fit or a double-click on empty canvas frames the tree; a ?goal= link centres its box. It opens readable (grant gr_nhayb7s9bd): every goal below the root's children starts folded, and the canvas opens on Fit when that frames the tree at 74% zoom or more (a 15 px title at 11 px or more on screen), else at 74% with the root centred at the top; a ?goal= link, or the goal a non-admin viewer captains, opens unfolded down to it. Each box: the goal's words (three lines), its subtree's desks, a 👤 captain badge when the goal has its own captain, "n KR · m funded", "n late" (or the nearest due), "n proposals", then one row per attached building with its desks (a long name ends in … and its tooltip has it whole; the count and − / + keep their place); an admin (town.manage_buildings) gets − / + beside each to change that building's desks in place (a lower count only stops new forks; running ones keep their desks and the lab shrinks as they free). A goal with no building attached shows a + beside its desks tag instead (mt_n25udpflus decision 3: a building is a thin layer on a goal): one press makes a lab attached there, named by one short call on the Bank's cheap model (Haiku, booked on the new manager as a `naming` session; runtime `naming.ts`) to a place-like name such as "Outreach", or the goal's short text when the call fails or the Bank can't run it, with 1 desk and its manager (the same `POST /api/buildings` as the Planning desk's New building), and the − / + for it follow. ▾ under a box collapses its subtree; a folded box shows a "+N goals" chip that unfolds one level in place (the box keeps its place on screen). Dragging a box onto another moves it there after a confirm (the Move rules). Arrows walk the tree (up parent, down first child, left/right along the row), Enter jumps to the detail. The toolbar has a building filter (and Funded by me) and Retired. Key results are in the detail, not on the canvas.
2. **Node detail** (right). The path, the goal's words, captain and attached buildings, then a toolbar for admins and the node's captain: Edit words, + Goal under it, + Key result, Move, Captain, Change this goal, Retire. Each opens its form in place. Then the **Proposals** waiting at this goal or below (all of them at the root), each with the change in context (the parent path, old → new, who proposed it and why) and **Accept**, **Edit and accept**, **Cut** (its note goes back to the proposer as a mention). In the decision queue and the review deck a proposal shows only as its ask (see **Proposals on the thread** below), never as a raw row. Then the key results as cards (status, funded / open, due, the words, how to check; Met / Missed, or Keep / Move / Archive when under review). Everyone else gets the same detail read-only. The detail has no tabs (1:1 mt_n25udpflus decision 5 dropped History, Subtree, Spend and Queue): a goal's spend is the Bank's **Spend by goal** (Spending tab, see Finance), the queue is each building panel's **Queue** tab, and the goal's history is for agents through the API, not the UI.
3. **Divider** (flag dc_bc67e2sw7z): drag the line between the tree and the detail to resize them (the detail keeps 320 px, the canvas 360 px); the width is remembered in this browser (localStorage `musterTown.goalEditor.detailWidth`), arrows nudge it, double-click or Home resets it. A tree last framed by Fit fits again when its pane changes width.

**Talk to the Planner** (top right) opens the human's 1:1 with Planner (below) in the side panel, beside the sheet: the sheet stays open while the side panel shows a 1:1, a grant or a building opened from it. Its × closes it, and so does Esc when no side panel is open. Guests and members see the whole tree read-only. It is the town's public answer to "what is this place trying to do".

## The map is the tree (1:1 mt_kh0zaqui0w)

**What.** Building organization on the map is **generated from the goal tree, roads and all**. Nobody places buildings by hand.

- **The Town Hall sits at the root**, above the main street; the Bank stands below it, at the street's west end.
- **Only goals with a building under them draw** (Mitchell, 1:1 mt_wql34b8gkl: "we don't need an empty lot for every unassigned goal"). The goal tree at the Town Hall still lists every goal. A goal with no building of its own and one drawn child folds into that child, so a chain of goals is one step, not a long walk.
- **No plaza per building**: a building stands right on its parent goal's street, its door on it, one tile of grass between neighbours ("pack the buildings together so that it actually feels like a town").
- **A goal with drawn children gets a street** one row below its parent's, joined by a one-tile drop, with a signpost carrying the goal's text beside the drop. Its children's buildings and blocks hang off that street. The goal is a place (`plaza:<goalId>`, on its street below the signpost; for a goal without drawn children, its first building's doorstep), so agents can `go` there.
- **Walking from the Town Hall to a building walks down the tree**: main street → the drop to a goal's street → the door.
- **Archived KRs and retired goals don't draw.** KRs are not on the map at all.
- **Three shapes, one town-wide setting** (`town.mapLayout`, 1:1 mt_q10xf3bkoq; mocks dc_fvgi5nq36j): **fountain** (each first-level goal's street is a three-row plaza with a fountain, its children's buildings and streets on the plaza's rim), **tree** (the packed layout above) and **radial** (the Town Hall and the Bank in a ring road in the middle, each first-level goal a spoke: a hub with its signpost, its buildings on an arc beyond; core `world/radial.ts`). An admin or a goal captain picks it on the town map (`PUT /api/town/map-layout`); everyone sees it, the map redraws at once and the pick is logged. A new collective starts as fountain; the Workshop was kept on tree by migration 070 until Mitchell picks.

**What goes.** Human drag placement on the planning side bar goes: no dragging buildings, no drawing new ones on grass, no drag-resize. Today's free placement plus derived roads (PR #83, `road.ts` `deriveRoads`, `layout.ts` `computeLayout`, plan.ts validatePlan) becomes **the renderer for the tree layout**: a new `treeLayout(goals, buildings)` computes every lot and plaza, and the existing code draws the grid and checks it. `deriveRoads` changes from "each door to the nearest road" to "each plaza to its parent's plaza, each door to its own plaza", with the same Dijkstra and turn cost.

**What changes with it.**

- **Size comes from desks.** Today desks follow floor space and a human resizes the lot on the map table. With no drag, the building's **Desks** setting becomes the editable number, and the lot size follows it (`sizeFor`, `labSize`).
- **Creating a building** happens at the planning desk's Buildings form, which gains a **Goal** picker (default: the root). The layout places it.
- **Any tree change redraws the map**: add, move or retire a goal, attach a building, or a reorg's accepted proposals. The server recomputes the layout and pushes the new grid. Bodies inside a moved building move with it; bodies outdoors re-path along the new roads (the walk-home fix of PR #120 already re-paths a body whose walk was cut off).

**Consequences.**

- **Exactly one attachment per building.** A building can stand in only one place. This replaces "a building attaches to one or more subtrees" everywhere in this doc, and it fits the rule that a building is never unattached.
- **A stable, packed layout.** Children are laid out in a fixed order (`position`, then `createdAt`), never re-sorted. Blocks sit side by side with one tile of grass between them (no slack bands since 1:1 mt_wql34b8gkl), so adding a building shifts only the blocks after it, right and in order; bodies inside follow their desks. The same tree always gives the same map (no randomness).
- **Map bounds.** A wide or deep tree can outgrow today's limits (`MAX_TOWN_X` 240, `MAX_TOWN_Y`). The layout grows the map rather than refusing; those constants become derived.

**Open (for Mitchell).**

1. ~~What an empty goal node looks like~~: answered in 1:1 mt_wql34b8gkl, nothing draws until a building attaches.
2. ~~Long walks on deep trees~~: answered in 1:1 mt_wql34b8gkl by packing; a chain of goals with no buildings folds into one step. The overall shape (tree, radial, plazas grouping related buildings) is for the vision doc.

## Captains on nodes

**Captain** is what the town calls a goal's owner wherever a human reads it (Mitchell, 1:1 mt_3jtclcoxl2, 2026-10-31: "owners are captains"). Code and API keep the old word: the column `goals.ownerId`, the tree's `owner` field, the `goal.owned` event.

**What.** Any goal may have an `ownerId`: a human user, and only humans for now (1:1 mt_kh0zaqui0w; managers propose). The field is an agent-or-user id, so an agent can own a node later without a migration. Ownership inherits: a node with no owner belongs to its nearest owned ancestor. **The root always has a captain** (1:1 mt_cyd2t5ioob decision 7): it is seeded with the collective's first admin user (the earliest admin with a GitHub account, else the earliest admin: Mitchell on muster.town, the founder on a hosted collective; migration 078 back-filled it), `Goals.ensure()` repairs a root with none at every boot, and it can be handed to another user but never cleared. So every goal has a captain and `Goals.ownerOf` always returns a user. **The org chart is derived, not declared:** an owner's reports are the managers of the buildings attached in their subtree, and their own manager is the owner of the nearest owned ancestor. The UI draws it as the tree, filtered to owned nodes.

**Chain of command** (1:1 mt_msnjkpgwdb decisions 13, 15). One pure function turns the goal tree into the chain of command: `chainOfCommand` in `packages/core/src/chain-of-command.ts` (goals with parent and captain, buildings with their goal, the root id in; building id → `{answererGoalId, userId}` out; `answererOf` for one goal). Each building answers to the nearest captained goal at or above its own, else the root. Buildings never answer to buildings: UI / UX, on a goal under the Workshop's, answers past the Workshop to the root ("a direct connection to the root that bypasses Workshop"). `Goals.ownerOf`, `route` and the tree's owners call it; its invariants are property tests in `packages/core/test/chain-of-command.test.ts`.

**One building per goal** (decision 13). `createBuilding` (so `POST /api/buildings`, adopt and import), `attach` and retire's move refuse a goal that already has a lab directly on it (409). Nesting is legal on purpose: a building on a goal under another building's goal (UI / UX under Steer); the nearest building up the chain owns a goal and what is under it, and a parent building has no authority over a child building. The root is exempt (where a building with no goal picked lands), and so is the Town Hall. `Goals.nearestBuilding` is the one shared lookup; adopt also refuses a goal with a lab above it (the visitor registers there instead). Moving a goal never puts two buildings on one goal, so it is not checked. No boot audit.

**Routing.** Every Town Hall item routes to the captain of the node it belongs to:

- a **grant proposal or checkpoint** belongs to its goal (`grant.goalId`; its building's attachment if that goal is gone);
- a **goal proposal** belongs to its target or parent node;
- a **report for the humans** (an unhomed visitor's; before 2026-11-12 a manager's rollup) or a retainer belongs to the building's attachment. Since 2026-11-12 rollups are retired: what a manager needs from a human is an ask, shown under Mine with the item it is about;
- a **captain request** belongs to the goal asked about (the root too).

There is no "town admins" fallback: the root's captain is a user like any other, so an item that ends at the root routes to that person. The decision queue stays one queue: each human sees **"Mine"** (items routed to them, nothing else: an admin who captains nothing has an empty Mine) and **"All"**. Admin is permission, not routing: admins still decide and fund anywhere (`building.fund`, `goals.edit`). The first human to decide an item clears it for everyone, as the per-user review marker already does. With one human, every route ends at Mitchell and nothing changes. With several, the in-trays split by subtree, which answers the multi-human review question without a meeting.

**Proposals on the thread** (1:1 mt_dwsxo7oms8 decision 4). A goal proposal (`propose_goal`) is an entry on the proposing building's job thread (the Town Hall's for the Planner and for a human), and the town files a need right after it by code: "Needs a human's decision on <the goal or key result>", a policy ask with the branches Accept, Edit and accept, Cut. The building's manager writes the ask from the thread under the card rules (the Secretary after an hour); no card is written by code. The card's buttons call the proposal's own decide, which edits the tree, retires the ask and answers the need on the thread with the card the human saw. The proposer still hears the decision in its inbox. Two proposals on one thing from two buildings are the Secretary's to fold.

**Permissions** (1:1 mt_kh0zaqui0w). An owner holds `goals.edit` scoped to their subtree: they can edit, accept proposals, mark met/missed, attach, and set owners below them. An owner also **decides and funds grants** whose KR sits in their subtree: `building.fund` scoped to the subtree, so funding is no longer admins-only. Funding by a plain member from their own input (kr_6f9c200vsx, gr_tvt32g9xly) is unchanged. Admins keep both powers everywhere. A captain sets the Desks on goals in their subtree (the exploration cap derives from them), but totals combine as the minimum on the path to the root (docs/how-work-gets-done.md §8): a captain can tighten a total set above them but never loosen it.

**Steering the buildings under their goal** (gr_zsm1piyqyx). A captain steers each building attached to their goal or a goal below it like that building's reviewer does (core `Goals.captainsBuilding`, used beside the role checks, never instead of them):
- **Rollups and reports**: they decide (review, archive) the building's rollups routed into their subtree (since 2026-11-12 rollups are retired: they decide the asks its manager files instead); the decision queue shows them on Mine with `canDecide` true.
- **1:1s and meetings**: they direct work there (core `canDirect`): they open 1:1s with the building's manager (or any of its agents), the 1:1 is a human source for directed work, and they call, start and end meetings there.
- **Flags**: they plant flags in those buildings.
- **In the web**: `GET /api/me` lists those buildings as `captainOf`; `store.can` honours it for `building.review` and `meeting.facilitate` (so the building panel shows "Talk to ★ <manager>" as staff and a report's decide box), and `store.canFlag` for flags (the building panel's "⚑ Plant a flag" and F on the map). Not `building.assign`: a captain doesn't cancel queued work or stop agents there.

Outside their subtree a captain is a plain member: no decisions, flags or 1:1s there (403) unless an admin or that goal's captain grants them "direct work under" it. The Town Hall is never a captain's building: its captain is the root captain, and admins keep every power there.

**UI** (as designed; the Subtree tab was built in step 3 and dropped in 1:1 mt_n25udpflus decision 5, so today the tree itself is the captain's view). The node page's **Subtree** tab was the captain's rollup of rollups:

- every attached building's last rollup line and stoplight;
- open KRs by due date;
- grants with spend against their ceilings;
- what is waiting on the captain.

The building panel's Overview names the captain once ("Captain: <captain>", linking to the goal in the tree) under the goal card, since the attached goal is the building's purpose.

**Asking to captain a goal** (built: grant gr_bwm0iz7rwl, kr_j1w17nw178; "captain" is the word humans see for the owner). A signed-in member (`town.interact`) who can't edit a goal presses **Ask to captain this goal** in its detail in the goal tree, with an optional line on why. The ask (`goal_captain_requests`, ids `cr_`, migration 071) is a decision queue item, counted in the badge, with its own section ("Asking to captain a goal") and a review-deck slide. It routes like everything else here: to the goal's current captain (its own or inherited; the root always has one). Whoever holds `goals.edit` at the goal (that captain, a captain above, an admin) presses **Accept**, which sets `ownerId` through the same path as the Captain tool and posts `goal.owned`, or **Decline**, which changes nothing; the member may ask again. One pending ask per goal and member; the root can be asked for like any node (accepting hands the root over). API: `POST/GET /api/goals/:id/captain-requests`, `POST /api/captain-requests/:id/decide` (`accept` | `decline`).

**Lanes, grants, Bank.** No Bank change. Captaincy routes review and scopes `goals.edit` and grant funding; a grant a captain funds draws from the Bank as any funded grant does.

## "Change this goal" (the reorg)

**What.** On a goal, an admin or the node's captain writes **X → Y** (the new text and a paragraph of why). That creates:

- **A `goal_changes` row**: `id` (`gc_…`), `goalId`, `fromText`, `toText`, `why`, `createdAt`, `meetingDeadline` (`createdAt` + 24 h), `meetingId`, `sourceDocId`, `status` (`prep` | `meeting` | `decided`), `createdBy`, `decidedAt`.
- **A note doc** authored by the human ("Change this goal: X → Y", filed at the Town Hall). This is the human source for all the directed work below, so `lanes.ts` `humanSource` needs no change.
- **A planning meeting** (`kind: planning`, at the Town Hall). **It opens when every attached building's prep report (the report on its directed assignment, below) is in, or 24 h after the change was filed, whichever comes first** (1:1 mt_kh0zaqui0w). A node with no attached buildings has no prep to wait for, so its meeting opens at once. Its invitees are the owner(s) in the subtree and the manager of every building attached under the node. Planner facilitates: it is the Town Hall's manager (1:1 mt_wql34b8gkl).
- **One directed assignment per building** under the node, on its building queue, with source = the note: "Review your work against Y. Bring proposals for what goes underneath (`propose_goal` / `propose_key_result` with `reorgId`), and say which of your KRs and grants still serve Y."
- **"Under review" on every open KR under the node** (`underReviewSince`). The KR keeps its status, and its **grants keep running until a human cuts them**, through the prep window and the meeting. The tree, desk briefs and in-tray show a "under review" pill. A new grant proposal on an under-review KR is allowed but flagged.

**At the meeting.** The goal text becomes Y when the meeting starts. Each manager presents its proposals, and the human accepts or cuts them on the spot (Planner records each acceptance as a meeting decision). **The accepted proposals become the node's new children.** For each under-review KR, the human decides: **Keep** (clears the flag), **Move** (to another goal), or **Archive** (as missed). Grants on archived KRs go to the in-tray as Cut candidates. When the meeting ends, the change becomes `decided` and the map redraws from the new tree (new plazas, buildings moved to their new goals). KRs left undecided stay under review and get a deck slide each until they are decided.

**Why a meeting here, and nowhere else.** A reorg changes many buildings' work at once. Proposals from several managers have to be weighed against each other, and the in-tray handles one item at a time. Every other tree change is a single proposal.

**Lanes, grants, Bank.** The assignments are directed (human source = the note). Grants are untouched until a human cuts them. No money moves: the tree holds none. Effort moves with the buildings' desks, and an earmark stays on its node.

## Finance: one balance, streams, desks (decided in 1:1 mt_529jbnwvmi, decision 1)

**The tree says what matters; the Bank says how much there is.** The tree carries no money: no allocation by goal node, no budget tree, no `pct` on a goal. There is one Bank balance; **Bank pools are deleted** (built: as_1nuoiauxlw, migration 067; see "Free tokens" below). Nothing in the Bank needs to know about goals except an earmark's scope (below).

**Human review of grants stays.** Buildings scout and propose; a human funds or cuts; funded grants run. No grant starts itself. Autonomy lives in the scouting, not in the spending.

**Effort steering is desks.** One number per goal steers priority and effort: its **Desks** (`goals.desksTotal`; gr_bre43gflz9 step 2). It is the one field in a goal's Exploration and money settings in the Goal tree, with a derived line "N desks: up to X exploration a day, Y per explorer, grants in flight O of L (or no limit), N forks at once". What desks buy comes through town defaults: the daily exploration cap is desks × `exploreTokensPerDeskPerDay`, the explorer chunk is `exploreChunkTokens`, and exploration on/off is one town switch `exploreOn` (the planning desk's Step sizes tab, `PUT /api/town/defaults`; it replaced the goal editor's on/off, and no live goal had exploration off when it moved). **A goal's desks bound its forks:** a fork starts in a building only while the live forks in the buildings under each goal on its path that sets desks are fewer than those desks (core forks.ts `goalDeskBound`, pure `bindingDesks`, inside `freeDesks`, which the runtime's fork spawn and the explore tick read). The Queue tab shows building-queue work it holds as "held: desks full under goal "X" (gl_…): N desks, M forks running", and the explore block says the same. A building's `headcount` stays its seats on the map (`requireDesksFit`): a goal with no desks set counts its buildings' headcounts, and no goal total gives a building more forks than its seats. Goal ask buttons set it as `desks:<n>` or `desks:none`; old cards' `cap:` and `explore:` still parse and write columns kept for them (`exploreCapTokensPerDay` is read by nothing). Since a building has exactly one attachment, its desks steer exactly one subtree. **Grants in flight per desk** (gr_bre43gflz9 step 3): a third town default, `grantsInFlightPerDesk` (null = no limit, the seed; Step sizes tab, `PUT /api/town/defaults`, blank saves null). When set, each goal on a building's path allows floor(desks × the factor) grants in flight filed at or under it (proposed, countered, funded, checkpoint; a grant sits at `grantGoalOf`), and the one with the least room binds (core free-tokens.ts `grantsInFlightAt`, pure `bindingGrantsInFlight`). At the limit the explore tick starts no explorer there and the explore block says "grants in flight full under goal "X" (gl_…): N open, limit L (D desks × the town's grants in flight per desk)". A manager may still propose at the limit; the proposal's history note says the goal is at its limit. `GET /api/goals/:id` `funding.grantsInFlight {perDesk, open, limit}` carries it, and the goal's derived line shows "grants in flight O of L" (or "no limit (O open)").

**A desk total per subtree** (`goals.desksTotal`, migration 086; 1:1 mt_a6wb51enia, gr_yu6qw3j9x5). A captain is throttled by desks, never by a token budget of their own (the Bank funds every approved grant). An admin or a goal's captain (or a captain above) sets the most desks the buildings attached at or under that goal may have. Totals combine as the minimum on the path to the root (core `desksTotalAt`, shown on GET /api/goals as `funding.desksTotal {total, goalId, desks}`), so a captain can tighten a total set above them but never exceed it. Raising a building's headcount, creating a building, attaching one into the subtree, or a named resident joining a full lab (core `claimDesk` with `grow`, via `WorldMap.beforeGrow`) past any total on its path is a 409 that names the goal and its total; admins are held too. Setting a total below the desks there now is allowed and only blocks further raises. The goal's detail in the Goal tree shows the Desks field and what they buy (above). Known gap: moving or retiring a goal re-parents the buildings attached under it without checking the desk totals of its new ancestors, so a move can carry a subtree past another goal's total.

### Streams

- **A donation is a stream**: a lump sum, or N tokens a day; cash (a subscription or money) or an API key with a daily limit. Today's `BankInput` is nearly this already (`tokens`, `recurrence`, `weeklyCapTokens`, `hasApiKey`); a stream adds a nullable `goalId` and, for keys, dailyLimitTokens.
- **An earmark is a stream scoped to a goal node**: it only pays for sessions whose work sits in that node's subtree. A member funding one grant from their own input (gr_tvt32g9xly, `fundedWith`) is the narrowest case, a stream scoped to one grant.
- **Draw order, not a split.** The Bank pays each session from the **narrowest matching stream** (grant, then the nearest earmarked goal above the session's KR or goal, walking up), **then the general balance**. A session matches through its lane, the same attribution Spend by goal uses. When an earmark runs dry, the work continues on the general balance; nothing is held.

### Free tokens and the exploration cap (built: how-work-gets-done.md build step 1, as_1nuoiauxlw)

> The design is [how-work-gets-done.md](how-work-gets-done.md) §7 and §8 (1:1 mt_wql34b8gkl, the Bank sign-off). It replaced "free funds" (no week horizon: only what is in the Bank now, §12 q4) and the interim "pool and exploration budget on the goal" (migration 065).

**Pools are deleted.** One general balance (every credit not earmarked) that every building draws first come, first served (`Bank.available`, `drawTokens`); earmarks are the only per-subtree funding. Migration 067 is additive: `bank_pools`, `bank_debits.poolId`, `goals.poolId`, `goals.explorationTokensPerDay` and the buildings' copies stay, read by nothing. Gone from the code: `BankPool`, `DEFAULT_POOL_ID`, `Bank.listPools / poolOf / goalsIn / buildingsIn / shares / createPool / updatePool / deletePool / setGoalPool / poolAvailable / poolDailyInflow / pools`, core finance-pools.ts, `/api/bank/pools`, `/api/finance/pools`, the Bank's Pools tab, `goals.ts fundingAt / fundingOf`.

**Free tokens** (core `free-tokens.ts`: `freeTokens(world, goalId)`, `freeTokensAll(world)`), as coded:

```
claims  = funded/checkpoint grants' max(0, grantTokens − spent)   (goal: its key result's goal, else its building's attachment)
        + proposed/countered grants' askTokens                     (same goal)
        + open bank_reservations' tokens                           (their goalId)
each claim is paid like its sessions would draw: the nearest earmark at or above its goal first (walking up), the rest by the general balance
free(goal) = max(0, general balance − what the claims took from it) + what the claims left of the earmarks at or above goal
```

A funded grant's unspent tokens are its reservation (derived, as before). `bank_reservations` (goal, building, assignment, tokens, openedAt, closedAt, spentTokens) is empty until the declarative explore step (§3) opens them. Shown: `GET /api/goals` and `GET /api/goals/:id` `funding.free`, `GET /api/bank` `free` (the root's), the goal tree's Funding block, the Bank's Balance tab (one line, "Free for exploration", its sum in the sidebar).

**Exploration has no allowance.** `explorationTokensPerDay`, `EXPLORATION_SHARE` and the "exploration allowance spent today" hold are gone. Exploration is held only when the free tokens under the building's goal are 0 ("held: no free tokens under its goal") or its goal's cap is reached. **The cap derives from desks** (gr_bre43gflz9 step 1): every goal's daily cap is its desks × the town default `exploreTokensPerDeskPerDay` (seed 22,727: on 2026-11-24 the live town had 22 desks under the root and a flat 500,000 cap there, so the root's derived cap is 499,994), where a goal's desks are the desk total in force there (`desksTotalAt`) when one is set, else the headcounts of the buildings at or under it (`desksUnder`). Caps still combine as the smallest on the path; one smaller than a chunk still lets one explorer a day start there, a cap of 0 none. The chunk one explorer reserves is the town default `exploreChunkTokens` (seed 100,000). Both defaults sit beside the step-size table: `PUT /api/town/defaults` (an admin), the planning desk's Step sizes tab. `Goal.exploreCapTokensPerDay` and `Goal.exploreChunkTokens` stay in the DB and `PATCH /api/goals/:id` still accepts them, but nothing reads them (additive, as migration 067 was); the goal editor dropped them in step 2. The cap counts today's (UTC) lane-exploration sessions of the buildings at or under the capping goal, plus reservations opened there today. Directed work is never held for money. The board's `exploration` is `{spentTodayTokens, freeTokens, cap}`.

### Sessions and keys

- **A session runs on one desk with one auth.** No key swap mid-session: the prompt cache is per key, so a swap throws the cache away and re-bills the whole context.
- **A key stream is picked at session start only if it covers a whole session's expected cost.** The expected cost comes from real session sizes in the Bank: the last 89 finished work sessions (2026-10-29 20:50Z to 2026-10-30 19:30Z) were p50 43k, p90 120k, max 337k adjusted output tokens. A first rule: the building's p90 over the last 7 days. **A smaller stream accrues** (its unspent income stays on its ledger) until it covers one.
- **One key per session stays** (confirmed in 1:1 mt_kh0zaqui0w). A donated key whose daily limit is below one session's expected cost (the building's p90 over 7 days) **never runs a session alone; it accrues.**
- **Warning at donation time.** When a key's daily limit, or a lump or daily amount, is below one session's expected cost, the Donate form says so before the donor confirms: "your key covers no whole session yet" (with the current p90 and how many days it takes to accrue one).
- **Alert for chronically unused donations.** A stream with no draw for N days (7 to start) raises an alert: an **in-town notice to the donor** and a line on the funder's deck slide ("no session has run on this for 7 days", with the reason: below one session, or out of scope). The server sends no email or SMS itself (c45eaeb: Wright's VPS pinger is the single outside alert path), so an email or text to the donor goes **via the pinger, not the server**, if wanted. Emails to donors via Resend come eventually, not now (Mitchell, 1:1 mt_kh0zaqui0w).
- **The desk gets a cap with the key**, so the fork stops cleanly (reports or parks) before the API cuts it off mid-call. Sessions are already metered per session; the cap is the stream's remaining limit, in adjusted output tokens.

### Funder attribution: one deck, two filters

- **Key donors get the literal story**: these sessions ran on your key, and here is what they did (each session's assignment, report and KR).
- **Money donors get the pro rata story**: your share of the week's general-balance draws, and what the week bought. An earmark donor's story is literal within their node.
- **Same review deck** (kr_2qg0ayfs1j), different filter: "for funder X, this week".
- **A held key is a stored secret** (`docs/secrets.md`): encrypted at rest, its usage shown to its donor, and revocable at any time; revocation stops new sessions on it, and a running session finishes under its cap.

### Spend by goal (read-only, no Bank change)

The Bank's **Spend by goal** section (Spending tab; a tab on every node until 1:1 mt_n25udpflus decision 5 moved it to the Bank) shows a goal's subtree spend, read from session bookings (`sessions.adjustedOutputTokens`, with lane, grant and KR), by week and by lane, next to the results: KRs met or missed over the same weeks. A session belongs to a node by its lane: `grant` → the grant's goal (`GoalSpend.byGrant` lists the grants); anything else (exploration, directed work, a manager's session) → the building's attachment. The lanes (`byLane`) are grant, exploration, directed, retainer, `managing` (a manager's own manage session: reading reports, deciding, filing asks) and `oneOnOnes` (a manager's session held open by a 1:1 with a human, and any meeting session: facilitate, summary, meeting-reply); a coordination session with no lane and no meeting (naming, review) is `managing`; since gr_064fmkq31s only a work session with no lane lands in `none`, and the lanes sum to the total. The UI labels them "managing" and "1:1s" and explains each lane in a "What the lanes mean" fold. What managing one job cost is not a lane here: it is `managing {tokens, wakes, decisions}` on `GET /api/grants/:id` and `GET /api/jobs/:id`, shown on the grant page as "Managing it: N adj. tokens over M decisions", never added to the grant's spend or ceiling (docs/architecture.md, Finance). A **visitor's** spend is not in it and is not tracked anywhere: a visitor runs on its own client, so the section only counts the visitors at desks under the goal (`visitors`) and says their tokens are unknown (Mitchell, 1:1 mt_i50xwu4z2t: better to say we don't know than to guess or have them self-report).

## How lanes map onto subtrees

A grant session works on its grant, filed on a goal in the building's subtree. An exploration session names a gap under the building's goal. See [how-work-gets-done.md](how-work-gets-done.md) §3 and §4.

## Postmortems on missed KRs

**What.** When a human marks a KR **missed**, the dialog asks for a line on why. That line is filed as a note by the human, and the note is the human source. Marking it missed then queues **one directed assignment** on the building queue of the building whose grant named the KR (or, failing that, the building that proposed the KR): "Postmortem on kr_…: what we planned, what happened, what we'd do differently, and whether the goal needs a new KR. One screen. No new work." The assignment is capped small (stop condition: one report). Its report is filed with `postmortemOf = kr_…`, and the KR's `postmortemDocId` points to it. Two postmortems are never queued for one KR. A KR archived by a reorg as missed gets one too.

**UI.** In the editor, the archived "✗ missed" row opens its postmortem. The report also reaches the manager's in-tray, as any report does. If it ends with a KR proposal, that proposal lands in the Proposals strip.

**Lanes, grants, Bank.** The work is directed (a human marked it missed). Its spend shows in the Bank's Spend by goal under the KR's goal. Nothing is queued for met KRs.

## Kanban: the queue as a board

**What.** The building queue drawn as four columns:

- **Queued**: `pending`, not held, in queue order.
- **Held**: `pending` with a `heldReason` or an unmet `waitFor`, showing the reason ("grant at checkpoint", "waits for deploy 02f1bbe").
- **Running**: `active`, with the fork or resident and its live adjusted tokens.
- **Done**: `done` and `cancelled` in the last 24 h, each linking to its report.

Cards show the title, lane chip, grant or KR, and age. The **WIP limit is the building's desks** (`headcount`; forks take free desks, `forks.ts` `freeDesks`). The Running column header reads "3 / 6 desks". Nothing is enforced that isn't already enforced.

**Where.** A **Queue** tab on the building panel (beside Schedule). The goal node's Queue tab (every building attached in the subtree as a swimlane) was dropped in 1:1 mt_n25udpflus decision 5; `GET /api/goals/:id/queue` still answers it for agents. Read-only: there is no drag to reorder, since the queue order is the manager's.

**Lanes, grants, Bank.** It is a view over `assignments`, with no schema change. Mitchell's caution applies: the board is a picture of the queue, not a ceremony. It has no sprints, no WIP policies beyond desks, and no standups. The morning and evening review with small assignments is the iteration.

## The planning agent

**Plan with an agent** opens a 1:1 between the human and **Planner**, a Town Hall resident and the Town Hall's manager (`managerAgentId`, set by `ensurePlanner`; migration 066 back-filled it; 1:1 mt_wql34b8gkl). It manages in name only: `managerAgentOf` leaves the Town Hall out, so the decision queue stays the humans', the Planner gets no Town Hall manager role, no forks and no manager brief, and its agent panel's Talk to ★ Planner opens this same 1:1. Planner belongs to no building's subtree. Its sessions are `directed` and paid by draw order like any session (mt_529jbnwvmi decision 1).

- **Its first prompt.** The whole tree (statuses, due dates, captains, attachments, grant spend), an event digest since the human's last review, each building's latest rollup, and the open proposals. Started from a goal row, it is scoped to that subtree.
- **Its live read, `plan`** (Planner only, like the Secretary's `rank`; 1:1 mt_8vinx8akae). The brief is built once when the session starts and stamped "as of" that time, so it goes stale as the human decides. `plan` with no arguments reads now: the tree with captains, attachments and open key results; every open goal proposal; the decided ones newest first (`limit`, default 20), each with its state (accepted, edited and accepted, cut, superseded), who decided it, when, their note and the accepted words when the human edited them; and the open reorgs. `goalId` scopes the tree and the proposals to a subtree. One module writes these lines for both the brief and the verb (`packages/core/src/plan-read.ts`). "Edited and accepted" is read from the decision's `goal.proposal` event (`edited`, `acceptedFields`), written since this verb; older edits read as accepted.
- **Its write side, `plan` with `withdraw`, `rewrite` or `fold`** (1:1 mt_8vinx8akae, item 2). The Planner manages its own goal proposals the way the Secretary manages asks; it never accepts, edits-and-accepts or cuts (the input schema is strict, so a key that would is refused). `withdraw: [{proposalId, note}]` takes back its own open proposal: status `withdrawn` with the note, its ask retired and its need answered with the note. `rewrite: [{proposalId, text?, why}]` writes its own open proposal's words and why again whole: the card leaves the queue, a new entry (`en_<gp>_r<n>`, the old words quoted under "Was") and a new need (`en_<gp>_need_r<n>`) go on the thread, and the Secretary renders the new card from that need. `fold: [{proposalId, into, note}]` folds a duplicate open proposal (any proposer's) into another on the same target or under the same parent: status `folded` with `foldedInto`, its ask retired, a line on the survivor's thread, and the human's later decision on the survivor (or its withdrawal) is written on the folded one's thread too. A manager's proposal is refused, naming its building. Withdrawn and folded proposals are not open, so the Goal tree's Proposals strip (which loads `status=open`) does not show them. Code: goals.ts `withdrawProposal`, `rewriteProposal`, `foldProposal`; plan-read.ts `applyPlan`.
- **What it does.** It drafts nodes as `goal_proposals`. They show inline in the 1:1 as cards with Accept / Edit / Cut, and anything undecided stays in the Proposals strip. When a human decides one of its proposals while the 1:1 is discussing, the decision (who, the proposal's words, Accept / Edit and accept / Cut, the note, the resulting goal id) is posted in the 1:1 at once as a town line its live session is fed like a human's line (`decideProposal` → `noticeAgentMeetings`, mt_8vinx8akae), so it never quotes stale counts; the inbox message is still sent. It never edits the tree. It also facilitates reorg meetings.

## Review cadence and the deck

**No scheduled meetings except the reorg meeting.** Mitchell's morning and evening review is the cadence.

- **The deck** (kr_2qg0ayfs1j):
  - **Slide 1, the state of the town**: past-due KRs, KRs due this week, and tree changes since your last review. No dials and no per-dial slides while KPIs are parked (1:1 mt_kh0zaqui0w).
  - **Decision slides**: checkpoints, grant proposals, reorg items (under-review KRs). A goal proposal has no slide of its own: its ask is a slide like any ask. Within that order, items that block the most come first.
  - The deck shows only "Mine" items when more than one human captains nodes.
  - **A funder filter** (see Finance): the same deck for one funder's week. A key donor sees the sessions that ran on their key; a money donor sees their pro rata share of the week.
- **More than one human.** Owners route items (see Owners). Each human has their own lastReviewedAt. An item decided by another human disappears from your in-tray, and the next deck notes "decided by Lena".
- **Meetings, three uses only:**
  1. the **reorg meeting** (the only scheduled kind);
  2. a **1:1** with a manager or an agent, as today;
  3. **Plan with an agent**.

  Today's building cadence meetings (standup, retro, planning) go. Everything routine stays asynchronous in the in-tray.

## The building panel reads the tree

- **Overview.** One Goals line, opening the Goals tab: the plan's progress line over the building's subtree (`planProgress` in `panels/keyResults.ts`). There is no Grants tab (gr_2ph41ceshe).
- **Goals tab** (`GoalsTab.tsx`), shaped as the building's plan. Top: the attached goal's words (a link to it in the goal tree) and one progress line, "N grants running · N of N key results met · N wait on you", over every grant filed on a goal in the subtree, from any building, leaving out drafts and rejected proposals (met counts met and met, unverified). Then three groups (`planGroups`): **Waits on you** (open proposals, countered ones and grants held at their gate; plain rows, one Decide button opening the decision queue), **Running now** (funded and stopping: one row per grant, its name, a dot per key result coloured by status and the spend bar; the row is a fold holding the link to the grant, its key results drawn by the goal tree's own `KrLines`, Met or Missed for a `building.fund` human, Missed asking why and queuing a postmortem, and for `building.manage` the key-result editor for its words) and **Done** (closed grants, folded to a count). Goals under the attached goal repeat the shape below it; two or more fold under "Goals under it". The data: `GET /api/goals` and `GET /api/buildings/:id/grants?subtree=1`.
- **Planning map**: no goal display or editing, and no drag placement: the map is drawn from the tree (§ "The map is the tree").
- **`buildings.goal`** stays as the building's one-line **Purpose** (door, prompts).
- **Gone**: objectives and their routes and verb (migration 124), the KPI label, the per-building exploration allowance and Bank pools (how-work-gets-done.md build step 1), and `grants.keyResultId` with its copies on assignments and schedules (migration 126).
