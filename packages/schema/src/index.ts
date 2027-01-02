/**
 * @muster-town/schema — the single source of truth for world state, documents,
 * events, verbs, and API payloads. Server, runtime, web client, CLI and MCP
 * tools all import from here. If it isn't in this file, it isn't in the contract.
 */
import { z } from "zod";
import { TOKEN_COUNTS_SHAPE, TokenCounts } from "./tokens.ts";
import { GrantTitle, grantName } from "./grant-title.ts";

// ---------- primitives ----------
export const Id = z.string().min(1);
export const Iso = z.string().datetime({ offset: true }).or(z.string().datetime());
export const Tile = z.object({ x: z.number().int(), y: z.number().int() });
export type Tile = z.infer<typeof Tile>;
/**
 * `o.partial()` for patches: a field left out stays out. zod 4's own `.partial()` keeps each field's `.default()`, so
 * parsing `{}` would fill every defaulted field and a patch would reset them; this drops the defaults first.
 */
export function patchOf<S extends z.ZodRawShape>(o: z.ZodObject<S>): ReturnType<z.ZodObject<S>["partial"]> {
  const shape: Record<string, z.ZodType> = {};
  for (const [k, v] of Object.entries(o.shape) as [string, z.ZodType][]) {
    let t = v;
    while (t instanceof z.ZodDefault || t instanceof z.ZodPrefault) t = t.unwrap() as z.ZodType;
    shape[k] = t.optional();
  }
  return o.extend(shape) as never;
}

// ---------- town ----------
/** The collective's code repo: residents of buildings with code access edit it on a per-agent branch, with scoped tools. */
export const Workspace = z.object({
  /** repo root; relative paths resolve from the Muster Town repo root */
  path: z.string(),
  /** Claude Code tool permission patterns added to allowedTools for work sessions */
  tools: z.array(z.string()).default([
    "Read", "Write", "Edit", "Glob", "Grep",
    "Bash(git:*)", "Bash(gh:*)", "Bash(npm:*)", "Bash(npx:*)", "Bash(node:*)",
    "Bash(ls:*)", "Bash(cat:*)", "Bash(mkdir:*)", "Bash(sed:*)", "Bash(grep:*)", "Bash(find:*)", "Bash(wc:*)", "Bash(head:*)", "Bash(tail:*)",
  ]),
  /** branches are named <branchPrefix>/<agent>/<slug> */
  branchPrefix: z.string().default("agent"),
  /** base branch to fork worktrees from */
  base: z.string().default("main"),
  /** clone URL desks use (set at seed from `git remote get-url origin` of `path`, or given directly) */
  repoUrl: z.string().optional(),
});
export type Workspace = z.infer<typeof Workspace>;

/**
 * Collective defaults (1:1 mt_n25udpflus decision 3): the model, cheap model, max turns, daily budget per agent and code
 * access are one collective setting, not building settings. `PUT /api/town/defaults` (admin) saves them and writes them
 * through to every lab, so the Building columns hold the effective values its readers use; desks stay per building.
 */
export const BuildingDefaults = z.object({
  /** model for resident work sessions; cheapModel for summaries/proxy chat */
  model: z.string().trim().min(1).default("claude-opus-5-5"),
  cheapModel: z.string().trim().min(1).default("claude-haiku-5-5"),
  /** safety rail per work session, not a design parameter */
  maxTurnsPerSession: z.number().int().positive().max(1000).default(80),
  /** tokens each resident may spend per day (a manager's family: this × desks) */
  dailyTokensPerAgent: z.number().int().positive().default(350_000),
  /** residents get code tools on the collective's repo (`Town.workspace`); default: on when the collective has one */
  codeAccess: z.boolean().default(false),
});
export type BuildingDefaults = z.infer<typeof BuildingDefaults>;
/**
 * A step's size (docs/legible-delegation.md §7.3): S, M or L, priced by the collective's table (`Town.stepSizes`). No XL:
 * a step that does not fit L is split into two steps.
 */
export const StepSize = z.enum(["S", "M", "L"], { error: () => "a step's size is S, M or L: a step larger than L must be split into two steps" });
export type StepSize = z.infer<typeof StepSize>;
export const StepSizeTable = z.object({ S: z.number().int().positive(), M: z.number().int().positive(), L: z.number().int().positive() });
export type StepSizeTable = z.infer<typeof StepSizeTable>;
/** The size table a collective starts with, in adjusted tokens (a roughly doubling scale). */
const STEP_SIZES_SEED: StepSizeTable = { S: 50_000, M: 150_000, L: 400_000 };
/**
 * Exploration a desk buys per day (gr_bre43gflz9 step 1): the daily exploration cap under a goal is its desks × this. The
 * seed is 500,000 / 22: on 2026-11-24 the live town had 22 desks under its root and a flat 500,000-token cap there.
 */
export const EXPLORE_TOKENS_PER_DESK_SEED = 22_727;
/** The tokens one explorer reserves (its chunk), the town default (gr_bre43gflz9 step 1; it was the root goal's inherited 100,000). */
export const EXPLORE_CHUNK_SEED = 100_000;
/** A town's grant pricing with the seeds filled in: the step-size table, oversell (0 = earmark at the ceiling), and the two exploration defaults. */
export function grantPricingOf(t: { stepSizes?: StepSizeTable; oversell?: number; exploreTokensPerDeskPerDay?: number; exploreChunkTokens?: number; exploreOn?: boolean; grantsInFlightPerDesk?: number | null }): GrantPricingDefaults {
  return {
    stepSizes: t.stepSizes ?? STEP_SIZES_SEED, oversell: t.oversell ?? 0,
    exploreTokensPerDeskPerDay: t.exploreTokensPerDeskPerDay ?? EXPLORE_TOKENS_PER_DESK_SEED, exploreChunkTokens: t.exploreChunkTokens ?? EXPLORE_CHUNK_SEED,
    exploreOn: t.exploreOn ?? true, grantsInFlightPerDesk: t.grantsInFlightPerDesk ?? null,
  };
}
/** What `grantPricingOf` returns and PUT /api/town/defaults answers with. */
export interface GrantPricingDefaults {
  stepSizes: StepSizeTable; oversell: number; exploreTokensPerDeskPerDay: number; exploreChunkTokens: number; exploreOn: boolean;
  /** grants in flight a desk allows (gr_bre43gflz9 step 3): null = no limit */
  grantsInFlightPerDesk: number | null;
}
/** `PUT /api/town/defaults` (admin): the keys to change. */
export const TownDefaultsPatch = patchOf(BuildingDefaults).extend({
  /** the step-size table (all three sizes) */
  stepSizes: StepSizeTable.optional(),
  /** 0-1: how far free tokens oversell funded grants */
  oversell: z.number().min(0).max(1).optional(),
  /** exploration tokens a desk buys per day: a goal's daily exploration cap = its desks × this */
  exploreTokensPerDeskPerDay: z.number().int().nonnegative().max(10_000_000).optional(),
  /** the tokens one explorer reserves */
  exploreChunkTokens: z.number().int().min(10_000).max(2_000_000).optional(),
  /** the town's exploration switch (gr_bre43gflz9 step 2): off = the explore tick starts no explorer anywhere */
  exploreOn: z.boolean().optional(),
  /** grants in flight a desk allows (gr_bre43gflz9 step 3): a goal holds new explorers at its desks × this; null = no limit */
  grantsInFlightPerDesk: z.number().positive().max(100).nullable().optional(),
}).refine((p) => Object.values(p).some((v) => v !== undefined), "give at least one default");
export type TownDefaultsPatch = z.infer<typeof TownDefaultsPatch>;

/**
 * The shape the map draws the goal tree in (core world/tree.ts; 1:1 mt_q10xf3bkoq): "fountain" is a planned town (a square
 * with the Town Hall and a fountain, a main street, each first-level goal a district on its own cross street; 1:1
 * mt_3ldf9p5av1), "tree" the plain packed tree, "radial" spokes round the Town Hall. Town-wide: admins and goal captains pick it
 * on the town map; a new collective starts with "fountain".
 */
export const MapLayout = z.enum(["fountain", "tree", "radial"]);
export type MapLayout = z.infer<typeof MapLayout>;

/** The operating reserve a town starts with (1:1 mt_lb7tm75jgb). */
export const OPERATING_RESERVE_TOKENS = 500_000;

/**
 * Publish to GitHub (gr_30f8obzab8): the collective's own GitHub repo the hourly export pushes its mirror to, per World.
 * The token is never here: it is the runtime-owned secret MUSTER_TOWN_PUBLISH_TOKEN (docs/secrets.md); `tokenSet` says
 * whether one is stored; without one the push uses the collective's GH_TOKEN secret (`tokenSource`). `lastPushAt`/`lastPushCommit`: the last push that landed; `lastPushError`: the last push's failure
 * (null once a push lands). PUT /api/town/publish sets it, DELETE clears it (an admin).
 */
export const TownPublish = z.object({
  repoUrl: z.string(),
  tokenSet: z.boolean().default(false),
  lastPushAt: z.string().nullable().default(null),
  lastPushCommit: z.string().nullable().default(null),
  lastPushError: z.string().nullable().default(null),
  /** which token the next push uses, read live (never stored): "own" (MUSTER_TOWN_PUBLISH_TOKEN), "collective" (the GH_TOKEN secret, the fallback) or "none" */
  tokenSource: z.enum(["own", "collective", "none"]).optional(),
});
export type TownPublish = z.infer<typeof TownPublish>;
export type PublishTokenSource = NonNullable<TownPublish["tokenSource"]>;
/** A GitHub repo over https: `https://github.com/<owner>/<repo>` with an optional `.git`. */
export const PublishRepoUrl = z.string().trim().regex(/^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/, "must be https://github.com/<owner>/<repo>");
/** PUT /api/town/publish: the repo, and a token (a fine-grained token with Contents read/write); leave `token` out to keep the stored one. */
export const PutPublishInput = z.object({ repoUrl: PublishRepoUrl, token: z.string().trim().min(1).max(1000).optional() });

export const Town = z.object({
  name: z.string(),
  goal: z.string(),
  tagline: z.string().default(""),
  goalNote: z.string().optional(),
  /** the collective's repo; every building with `codeAccess` works on it (there are no per-building repos) */
  workspace: Workspace.optional(),
  /** the collective's defaults for every building (stored; `TownMeta.defaults()` fills the gaps); PUT /api/town/defaults sets them */
  defaults: patchOf(BuildingDefaults).optional(),
  /** how the map draws the goal tree; PUT /api/town/map-layout (an admin or a goal captain) sets it */
  mapLayout: MapLayout.default("fountain"),
  /**
   * The operating reserve (1:1 mt_lb7tm75jgb): tokens of the general balance that free tokens leave out, so exploration and
   * grant funding can't claim them; 1:1s, meetings, manage and directed sessions still draw on the whole balance.
   * PUT /api/town/operating-reserve (an admin) sets it.
   */
  operatingReserveTokens: z.number().int().nonnegative().default(OPERATING_RESERVE_TOKENS),
  /**
   * Retainers claim only their runs due within this many hours, plus what a run under way may still spend (Mitchell
   * 2026-11-01: a recurring job can't claim forever ahead). The approved total stays the ceiling. PUT
   * /api/town/retainer-lookahead (an admin) sets it.
   */
  retainerLookaheadHours: z.number().int().min(1).max(168).default(6),
  /** the step-size table (docs/legible-delegation.md §7.3): a proposal's ask is the sum of its steps' sizes. Unset = the seed (`grantPricingOf`); PUT /api/town/defaults (an admin) sets it */
  stepSizes: StepSizeTable.optional(),
  /**
   * How far free tokens oversell funded grants (§7.3 "earmarks at expected"): a funded grant's claim is ceilingRemaining ×
   * (1 − oversell) + expectedRemaining × oversell. 0 = the ceiling (today's figure); 1 = the expected spend. PUT /api/town/defaults sets it.
   */
  oversell: z.number().min(0).max(1).optional(),
  /**
   * Exploration tokens a desk buys per day (gr_bre43gflz9): the daily exploration cap under a goal is its desks × this
   * (core free-tokens.ts `exploreCapsOnPath`). Unset = EXPLORE_TOKENS_PER_DESK_SEED; PUT /api/town/defaults sets it.
   */
  exploreTokensPerDeskPerDay: z.number().int().nonnegative().optional(),
  /** The tokens one explorer reserves (core free-tokens.ts `exploreRuleAt`). Unset = EXPLORE_CHUNK_SEED; PUT /api/town/defaults sets it. */
  exploreChunkTokens: z.number().int().positive().optional(),
  /** The town's exploration switch (gr_bre43gflz9 step 2; it was the goal editor's on/off). Unset = on; PUT /api/town/defaults sets it. */
  exploreOn: z.boolean().optional(),
  /**
   * Grants in flight a desk allows (gr_bre43gflz9 step 3): proposed, countered, funded and checkpoint grants filed at or
   * under a goal may number its desks × this before the explore tick holds new explorers there (core free-tokens.ts
   * `grantsInFlightAt`). Unset or null = no limit; PUT /api/town/defaults sets it.
   */
  grantsInFlightPerDesk: z.number().positive().nullable().optional(),
  /** Publish to GitHub (TownPublish): unset until an admin saves a repo */
  publish: TownPublish.optional(),
  /** search engines' site-verification tokens shown as meta tags on the root homepage (gr_92sfjss7w3); PUT /api/town/site-verification (an admin) sets them */
  siteVerification: z.object({ google: z.string().optional(), bing: z.string().optional() }).optional(),
});
/** PUT /api/town/site-verification: Google's google-site-verification and Bing's msvalidate.01 tokens; "" clears one, left out keeps it. */
export const SiteVerificationInput = z.object({
  google: z.string().trim().max(200).regex(/^[A-Za-z0-9_-]*$/, "letters, digits, - and _ only").optional(),
  bing: z.string().trim().max(200).regex(/^[A-Za-z0-9_-]*$/, "letters, digits, - and _ only").optional(),
});
export type Town = z.infer<typeof Town>;

/** One entry of the collectives homepage (`GET /api/collectives`): the Workshop, the hub's hosted collectives, or the placeholder. */
export const Collective = z.object({
  slug: z.string().regex(/^[a-z0-9-]+$/),
  name: z.string().min(1),
  /** shown under the name: a collective's goal is its tagline */
  goal: z.string().default(""),
  /** where its town opens (e.g. `/workshop/`); empty for a placeholder */
  url: z.string().default(""),
  /** not open yet: listed as "coming soon", with no Open link */
  placeholder: z.boolean().optional(),
  /** whether an agent session ever ran there (false: a never-run collective, listed after the others as "Not started yet"); absent for a placeholder */
  started: z.boolean().optional(),
});
export type Collective = z.infer<typeof Collective>;

/**
 * One self-hosted town listed by muster.town's directory (`GET /api/directory` → `{towns: DirectoryTown[]}`, design dc_d6chojzl2a):
 * a host that proved control and answered within the last 24 h. name and goal come from its own `/api/collectives`.
 */
export const DirectoryTown = z.object({
  host: z.string(),
  /** always `https://<host>/` */
  url: z.string(),
  name: z.string(),
  goal: z.string(),
  verifiedAt: z.string(),
  lastSeenAt: z.string(),
});
export type DirectoryTown = z.infer<typeof DirectoryTown>;
/** `GET /api/directory` (muster.town only). */
export const DirectoryList = z.object({ towns: z.array(DirectoryTown) });
export type DirectoryList = z.infer<typeof DirectoryList>;

/** Path segments a hosted collective can't take: the Workshop's own routes and the homepage's (docs/hosted-collectives.md). */
export const RESERVED_SLUGS: readonly string[] = ["workshop", "api", "auth", "ws", "mcp", "media", "next", "skill.md", "hosted", "assets", "home", "blog", "hooks", "research"];
/** A hosted collective's address segment: lowercase letters, digits and dashes, 2 to 40, no dash at either end. */
export const COLLECTIVE_SLUG = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])$/;
/** The address a name gets (`Garden Club!` → `garden-club`): what the Start form shows and `POST /api/collectives` uses. */
export function slugify(name: string): string {
  return name.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+/, "").slice(0, 40).replace(/-+$/, "");
}
/** Why a slug can't be used (null: it can, unless taken). */
export function slugProblem(slug: string): string | null {
  if (!COLLECTIVE_SLUG.test(slug)) return "The address needs 2 to 40 letters or digits (dashes between them).";
  if (RESERVED_SLUGS.includes(slug)) return `muster.town/${slug} is reserved: pick another name.`;
  return null;
}
/**
 * Why a hosted collective's key is refused (null: fine, or empty). An Anthropic Console API key only: Anthropic does
 * not let a third party collect or store Claude.ai credentials, so subscription tokens (`sk-ant-oat…`) are refused.
 */
/** Why `token` can't be a subscription input's token (a Claude Code OAuth token from `claude setup-token`, `sk-ant-oat…`), or null. */
export function oauthTokenProblem(token: string): string | null {
  const t = token.trim();
  if (!t) return null;
  if (t.startsWith("sk-ant-api")) return "That is an Anthropic API key: add it as an api-key input instead.";
  if (!/^sk-ant-oat\S{8,}$/.test(t)) return "A Claude subscription token starts with sk-ant-oat (run `claude setup-token`).";
  return null;
}

export function apiKeyProblem(key: string): string | null {
  const k = key.trim();
  if (!k) return null;
  if (k.startsWith("sk-ant-oat")) return "That is a Claude subscription token: Anthropic does not let a third party store those. Paste an API key from the Claude Console (sk-ant-api…), or host your own Muster Town from the open-source repository to run on your subscription.";
  if (!/^sk-ant-api\S{8,}$/.test(k)) return "An Anthropic API key starts with sk-ant-api (create one in the Claude Console).";
  return null;
}

// ---------- users (humans: donors, managers, visitors' owners) ----------
export const User = z.object({
  id: Id,
  name: z.string(),
  createdAt: Iso,
  /** tokens this user has donated in total (sum of allocations) */
  donatedTokens: z.number().int().nonnegative().default(0),
  /** whether an Anthropic API key is stored for this user (never expose the key) */
  hasApiKey: z.boolean().default(false),
  /** GitHub login (set when the user signed in with GitHub) */
  githubLogin: z.string().optional(),
  /** GitHub numeric user id: the stable key for GitHub sign-in */
  githubId: z.number().int().optional(),
  avatarUrl: z.string().optional(),
});
export type User = z.infer<typeof User>;

// ---------- roles & permissions (Discord-style) ----------
export const Permission = z.enum([
  "town.manage_buildings",   // create/resize/delete buildings, set headcount
  "town.manage_roles",       // create roles, assign roles at town scope
  "town.allocate_budget",    // move donated tokens between buildings
  "town.approve_request",    // delete an outbox request (misuse); requests need no approval to be visible
  "town.ban",                // ban an agent (town-wide; misuse prevention)
  "town.moderate",           // mod station: outbox requests, bans
  "town.redeploy",           // pull main on the host, rebuild, restart the collective's server
  "building.manage",         // edit goal/description/policies, assign building roles
  "building.assign",         // create assignments for agents in the building
  "building.review",         // acknowledge/continue/redirect/stop reports (the in-tray)
  "building.dismiss",        // dismiss (retire) a resident of the building
  "building.promote",        // promote a doc from building -> library
  "building.fund",           // fund / counter / reject grant proposals, decide checkpoints, mark key results met/missed (never effective for agents)
  "doc.write_building",      // publish own docs to the building board
  "doc.request_human",
  "meeting.facilitate",
  "meeting.attend",
  "town.interact",           // act in the town at all (move, talk, message, write): members; signed-in visitors only read
  "goals.edit",              // edit the town goal tree anywhere (admins); a goal's owner holds it within their subtree (docs/goals.md)
]);
export type Permission = z.infer<typeof Permission>;

export const RoleScope = z.enum(["town", "building"]);
export const Role = z.object({
  id: Id,
  name: z.string(),
  scope: RoleScope,
  buildingId: Id.optional(),  // required when scope === "building"
  permissions: z.array(Permission),
  /** built-in roles can't be deleted */
  builtin: z.boolean().default(false),
});
export type Role = z.infer<typeof Role>;

/** Built-in role names. Instances are created per building for building-scoped ones. */
export const BUILTIN_ROLES = {
  town: {
    admin: Permission.options, // everything
    /** signed in, read-only until an admin lets them in (`member`) */
    visitor: ["meeting.attend"] as Permission[],
    /** a human who may restart the server or rebuild the desk image (POST /api/admin/redeploy); agents never hold town.redeploy (1:1 mt_vdu3iqhasi) */
    deployer: ["town.redeploy", "town.interact"] as Permission[],
    /** let in by an admin (an access request granted): may move, talk, message agents and write */
    member: ["town.interact", "meeting.attend", "doc.request_human"] as Permission[],
  },
  building: {
    manager: [
      "building.manage", "building.assign", "building.review", "building.promote", "building.dismiss", "building.fund",
      "doc.write_building", "doc.request_human", "meeting.facilitate", "meeting.attend",
    ] as Permission[],
    member: ["doc.write_building", "doc.request_human", "meeting.attend"] as Permission[],
  },
} as const;

/** Who holds a role: an agent or a user. */
export const Membership = z.object({
  roleId: Id,
  holderKind: z.enum(["agent", "user"]),
  holderId: Id,
});
export type Membership = z.infer<typeof Membership>;

// ---------- buildings ----------
// Who works a building's in-tray is not a setting (town hall 2026-10-24, decision 1a): if the building has a manager
// agent (`managerAgentId`, not stopped/banned/retired) the manager works it, else the humans holding `building.review` do.
export const MeetingCadence = z.object({
  kind: z.enum(["standup", "retro", "planning"]),
  /** minutes between meetings; 0 = manual only */
  everyMinutes: z.number().int().nonnegative(),
});
export const Lot = z.object({ x: z.number().int(), y: z.number().int(), w: z.number().int(), h: z.number().int() });
export type Lot = z.infer<typeof Lot>;


export const Building = z.object({
  id: Id,
  name: z.string(),
  kind: z.enum(["lab", "town-hall"]).default("lab"),
  goal: z.string().default(""),
  description: z.string().default(""),
  /** max resident agents (desks) */
  headcount: z.number().int().positive().default(6),
  /** model for resident work sessions; cheapModel for summaries/proxy chat */
  model: z.string().default("claude-opus-5-5"),
  cheapModel: z.string().default("claude-haiku-5-5"),
  /** safety rail per work session, not a design parameter */
  maxTurnsPerSession: z.number().int().positive().default(80),
  /** tokens each resident may spend per day */
  dailyTokensPerAgent: z.number().int().positive().default(350_000),
  meetings: z.array(MeetingCadence).default([]),
  /** standing rules (markdown) from the building's manager; every session in this building starts with them */
  rules: z.string().max(8000).default(""),
  /** the resident a human set as this building's manager: it works the in-tray (its residents' reports), facilitates meetings and wears a manager badge; null = none set, humans work the in-tray */
  managerAgentId: Id.nullable().default(null),
  /** residents get code tools on the collective's repo (`Town.workspace`) during work sessions */
  codeAccess: z.boolean().default(false),
  /** Unused: nothing reads it since the `open` mode was removed (every lab is lane-gated, the Town Hall never is; core/src/lanes.ts `laneGated`). Kept with `open` in the enum because migration 025 wrote `open` on old rows; dropping the column is a later migration. */
  budgetMode: z.enum(["open", "goal-directed"]).default("goal-directed"),
  /** goal-directed: since when the building is blocked (its goal has no key results and it has no funded grant); null = not blocked. The manager is woken once per blocked transition. */
  blockedAt: Iso.nullable().default(null),
  /** the one goal of the town goal tree the building is attached to (docs/goals.md): set at creation (default the root), never unset; null only on rows not yet repaired */
  goalId: Id.nullable().default(null),
  /** tile rectangle on the town grid; assigned by the server if absent */
  lot: Lot.optional(),
  /** moved furniture: piece key (`board`, `desk:3`, `meeting`, …) -> anchor tile relative to the lot; absent = default spot */
  furniture: z.record(z.string(), z.object({ x: z.number().int(), y: z.number().int() })).default({}),
  createdAt: Iso,
  createdBy: Id.optional(),
});
export type Building = z.infer<typeof Building>;

/**
 * How an allocation's sessions authenticate: `subscription` runs on the owner's Claude subscription
 * (CLAUDE_CODE_OAUTH_TOKEN), `api-key` on the collective's ANTHROPIC_API_KEY (paid per use), `donor-key`
 * on the donor's own stored key. Sessions draw subscription first, then donor-key, then api-key.
 */
export const AllocationAuth = z.enum(["subscription", "api-key", "donor-key"]);
export type AllocationAuth = z.infer<typeof AllocationAuth>;

/** Donated tokens allocated to a building from a user's donation. */
export const Allocation = z.object({
  id: Id,
  userId: Id,
  buildingId: Id,
  tokens: z.number().int().positive(),
  /** what it has paid for, by kind (Bank grant step 1); `spentRawTokens` is their sum, derived by the database; `spentTokens` is the booked adjusted output tokens (step 3) */
  spentInput: z.number().int().nonnegative().default(0),
  spentOutput: z.number().int().nonnegative().default(0),
  spentCacheRead: z.number().int().nonnegative().default(0),
  spentCacheWrite5m: z.number().int().nonnegative().default(0),
  spentCacheWrite1h: z.number().int().nonnegative().default(0),
  spentRawTokens: z.number().int().nonnegative().default(0),
  spentTokens: z.number().int().nonnegative().default(0),
  spentUsd: z.number().nonnegative().default(0),
  createdAt: Iso,
  auth: AllocationAuth.default("api-key"),
  /** what it is, in the donor's words (e.g. "Mitchell's Claude subscription, October") */
  label: z.string().default(""),
  /** retired: kept for its spend history, but never drawn from and left out of the building's budget */
  retired: z.boolean().default(false),
});
export type Allocation = z.infer<typeof Allocation>;

/** Where a Bank input's tokens come from: someone's API key, or the owner's own subscription. */
export const BankSource = z.enum(["api-key", "subscription"]);
export type BankSource = z.infer<typeof BankSource>;
/** How often an input credits the Bank: once when added, or on each renewal. */
export const BankRecurrence = z.enum(["once", "daily", "weekly", "monthly"]);
export type BankRecurrence = z.infer<typeof BankRecurrence>;
/**
 * An input to the town Bank. A one-time input credits once when added; a recurring one credits
 * `tokens` on each renewal (`nextCreditAt`). A subscription credits daily, at most `weeklyCapTokens`
 * per 7 days. The API key is a secret column, never part of this object.
 */
export const BankInput = z.object({
  id: Id,
  userId: Id,
  label: z.string(),
  source: BankSource,
  model: z.string(),
  tokens: z.number().int().positive(),
  recurrence: BankRecurrence,
  weeklyCapTokens: z.number().int().positive().nullable().default(null),
  /** next renewal; null once a one-time input has credited or the input is cancelled */
  nextCreditAt: Iso.nullable().default(null),
  creditedTokens: z.number().int().nonnegative().default(0),
  /** the input holds its credential: an api-key input's API key, a subscription input's OAuth token (the secret column; never returned) */
  hasApiKey: z.boolean().default(false),
  cancelledAt: Iso.nullable().default(null),
  createdAt: Iso,
  /**
   * Goal tree step 7 (docs/goals.md "Streams", migration 064): the goal node this stream is earmarked for. It pays only
   * for sessions whose work sits in that node's subtree, and the general balance never draws on it. null = general.
   */
  goalId: Id.nullable().default(null),
  /** when the donor was last told no session has drawn on this earmark for 7 days (in-town notice; null = never) */
  idleNotifiedAt: Iso.nullable().default(null),
  /** a recurring api-key input limited to N credits (migration 074): N, the credit made when it was added counting as 1; null = until cancelled */
  creditsTotal: z.number().int().positive().nullable().default(null),
  /** credits still due of creditsTotal; at 0 it stops renewing (nextCreditAt null) and stays listed; null = until cancelled */
  creditsLeft: z.number().int().nonnegative().nullable().default(null),
});
export type BankInput = z.infer<typeof BankInput>;
/** One credit from an input into the Bank. A subscription's credit expires a day later (no rollover); an API key's is durable (`expiresAt` null). */
export const BankCredit = z.object({ id: Id, inputId: Id, ...TOKEN_COUNTS_SHAPE, rawTokens: z.number().int().nonnegative().default(0), tokens: z.number().int().nonnegative().default(0), createdAt: Iso, expiresAt: Iso.nullable().default(null) });
export type BankCredit = z.infer<typeof BankCredit>;
/** A UTC day, 'YYYY-MM-DD', that is a real calendar date. */
const DayDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "a date YYYY-MM-DD").refine((d) => { const t = new Date(`${d}T00:00:00Z`); return !Number.isNaN(t.getTime()) && t.toISOString().slice(0, 10) === d; }, "not a calendar date");
/**
 * What the town pays in cash for a subscription plan (gr_qggxximtru, migration 092; docs/bank.md "Plans paid for"):
 * $ per month from `fromDate` to `toDate` (UTC days, inclusive; null = ongoing). Its own record because one plan is
 * split across many bank inputs over time. An admin records it; anyone may read it (GET /api/bank/fees).
 */
export const BankFee = z.object({ id: Id, label: z.string(), paidBy: Id, usdPerMonth: z.number().positive(), fromDate: DayDate, toDate: DayDate.nullable().default(null), createdAt: Iso });
export type BankFee = z.infer<typeof BankFee>;
/** POST /api/bank/fees (admin): a plan's label, $ per month, first day and optional last day. */
export const AddBankFee = z.object({ label: z.string().trim().min(1).max(80), usdPerMonth: z.number().positive().max(1_000_000), from: DayDate, to: DayDate.nullable().optional() });
export type AddBankFee = z.input<typeof AddBankFee>;
/** POST /api/bank/fees/:id/end (admin): the plan's last paid day. */
export const EndBankFee = z.object({ to: DayDate });
/**
 * Tokens a building's session drew from the Bank: from an expiring credit (`creditId`), else from the durable credits.
 * `buildingId` is who spent it. `inputId` / `grantId`: set when a stream paid by name (a grant's own input, an earmark),
 * not for draws on the general balance. (The `poolId` column of the pools era stays in the table, read by nothing:
 * pools were deleted, docs/how-work-gets-done.md §7.)
 */
export const BankDebit = z.object({ id: Id, buildingId: Id, agentId: Id, creditId: Id.nullable().default(null), inputId: Id.nullable().default(null), grantId: Id.nullable().default(null), ...TOKEN_COUNTS_SHAPE, rawTokens: z.number().int().nonnegative().default(0), tokens: z.number().int().nonnegative().default(0), createdAt: Iso });
export type BankDebit = z.infer<typeof BankDebit>;
/**
 * A claim on free tokens for one exploration session (docs/how-work-gets-done.md §3, §7): open while `closedAt` is null,
 * then `spentTokens` is what the session spent and the rest went back. Empty until the declarative explore step uses it.
 */
export const BankReservation = z.object({
  id: Id, goalId: Id, buildingId: Id, assignmentId: Id.nullable().default(null), tokens: z.number().int().nonnegative(),
  openedAt: Iso, closedAt: Iso.nullable().default(null), spentTokens: z.number().int().nonnegative().nullable().default(null),
});
export type BankReservation = z.infer<typeof BankReservation>;

/**
 * Model classes availability is tracked by (core availability.ts): a plan can limit one model (Fable's weekly allowance)
 * while others still run. `other` is any model none of these match.
 */
export const ModelClass = z.enum(["fable", "opus", "sonnet", "haiku", "other"]);
export type ModelClass = z.infer<typeof ModelClass>;
export function modelClass(model: string | null | undefined): ModelClass {
  const m = (model ?? "").toLowerCase();
  if (/fable|mythos/.test(m)) return "fable";
  if (/opus/.test(m)) return "opus";
  if (/sonnet/.test(m)) return "sonnet";
  if (/haiku/.test(m)) return "haiku";
  return "other";
}
/** What the provider said, by what it means for the credential (core availability.ts `classifyFailure`). */
export const CredentialFailureKind = z.enum(["model-limit", "window", "billing", "auth"]);
export type CredentialFailureKind = z.infer<typeof CredentialFailureKind>;
/**
 * An observed limit on one Bank input (migration 080; docs/bank.md "Promised and available"): the provider refused it,
 * for one model class (`scope`) or for every model (`*`). In force until `until` (a reset the provider named) or, with
 * no reset known, until `probeAt`, when one session may try again. A session that succeeds on the input and model
 * clears it (`clearedAt`); one that fails again pushes `probeAt` out (`failures`). The Bank never predicts these.
 */
export const CredentialLimit = z.object({
  id: Id, inputId: Id, scope: z.union([ModelClass, z.literal("*")]), kind: CredentialFailureKind,
  reason: z.string(), until: Iso.nullable().default(null), probeAt: Iso.nullable().default(null),
  failures: z.number().int().positive().default(1), sessionId: Id.nullable().default(null),
  since: Iso, lastAt: Iso, clearedAt: Iso.nullable().default(null),
});
export type CredentialLimit = z.infer<typeof CredentialLimit>;
/**
 * Free tokens under a goal (core free-tokens.ts; docs/how-work-gets-done.md §7): what exploration may still claim. Claims
 * (funded grants' remaining, open proposals' asks, open reservations) are paid by the nearest earmark above their goal
 * first, then the general balance, so `free` = what is left of the general balance + of the earmarks at or above the goal.
 */
export interface FreeTokens {
  goalId: string;
  /** the general balance (every credit not earmarked) */
  generalTokens: number;
  /** the town's operating reserve, kept out of the general balance before any claim (never claimable; sessions still draw on it) */
  reserveTokens: number;
  /** balances of the live earmarks at or above the goal */
  earmarkTokens: number;
  /** town-wide claims (on the general balance and on the earmarks above the goal) */
  fundedRemainingTokens: number;
  openAsksTokens: number;
  reservedTokens: number;
  /** retainers (1:1 mt_cyd2t5ioob decision 2): Σ over funded schedules of tokensPerRun × runs left, and how many jobs */
  retainerTokens: number;
  retainerJobs: number;
  /** what the claims leave of (general − reserve) + those earmarks, never below 0 */
  freeTokens: number;
  /**
   * Promised and available (docs/bank.md, 2026-11-01): `generalTokens` is what sessions can draw on now. `promisedTokens`
   * is every live credit; `unavailableTokens` the part no session can draw on (a broken input, or a limit lasting past its
   * credit's expiry), by input. Present only when something is unavailable (and left out by older servers).
   */
  promisedTokens?: number;
  unavailableTokens?: number;
  unavailable?: { inputId: string; label: string; tokens: number; text: string }[];
  /**
   * The overdraft walk: claims in order (retainers, funded grants by funding time, reservations, then asks) against the
   * usable balance after the reserve. `overdrafted` lists the approved claims it doesn't fully cover; their sum is
   * `overdraftTokens` (claimed, but not backed by anything usable). Asks are left out: they aren't promises yet. Present
   * only when something is overdrafted.
   */
  overdraftTokens?: number;
  overdrafted?: { kind: "funded" | "retainer" | "reserved"; id: string; title: string; tokens: number; shortTokens: number }[];
}
/** One charge of model usage: who spent it and which building it counts for (the agent's home). The usage ledger behind tokensToday / tokensAllTime. */
export const UsageEntry = z.object({ id: Id, agentId: Id, buildingId: Id.nullable().default(null), ...TOKEN_COUNTS_SHAPE, rawTokens: z.number().int().nonnegative().default(0), tokens: z.number().int().nonnegative().default(0), usd: z.number().nonnegative().default(0), createdAt: Iso });
export type UsageEntry = z.infer<typeof UsageEntry>;

// ---------- agents (bodies in the world) ----------
export const AgentKind = z.enum(["resident", "visitor", "human"]);
export const AgentStatus = z.enum([
  "idle", "walking", "working", "in-meeting", "out-of-budget", "stopped", "banned",
  /** v1.4: a visitor with no authenticated call in the last 90 s (residents are never offline) */
  "offline",
  /** dismissed: row kept so documents keep their author; hidden from the snapshot */
  "retired",
]);
export type AgentStatus = z.infer<typeof AgentStatus>;

/** Gone: retired (dismissed, or a fork whose session ended) or banned. Terminal: no transition leaves a gone status. */
export const isGone = (a: { status: AgentStatus } | AgentStatus | null | undefined): boolean => {
  const s = typeof a === "string" ? a : a?.status;
  return s === "retired" || s === "banned";
};

const LIVE_STATUSES: readonly AgentStatus[] = ["idle", "walking", "working", "in-meeting", "out-of-budget", "offline"];
/**
 * Agent status transitions (from → allowed to): World.setStatus refuses any other change (docs/invariants/agent-lifecycle.md).
 * retired is terminal; banned only goes to retired (dismissing a banned agent); stopped leaves only by resume (→ idle),
 * a visitor going offline, or going away. Unchanged status is always a no-op, never a transition.
 */
export const STATUS_TRANSITIONS: Readonly<Record<AgentStatus, readonly AgentStatus[]>> = {
  idle: [...LIVE_STATUSES, "stopped", "banned", "retired"],
  walking: [...LIVE_STATUSES, "stopped", "banned", "retired"],
  working: [...LIVE_STATUSES, "stopped", "banned", "retired"],
  "in-meeting": [...LIVE_STATUSES, "stopped", "banned", "retired"],
  "out-of-budget": [...LIVE_STATUSES, "stopped", "banned", "retired"],
  offline: [...LIVE_STATUSES, "stopped", "banned", "retired"],
  stopped: ["idle", "offline", "banned", "retired"],
  banned: ["retired"],
  retired: [],
};

/** The SQL twin of `!isGone(agent)` for `agents.where(...)`. */
export const NOT_GONE = "status NOT IN ('retired','banned')";

/** May an agent go from `from` to `to`? (same status: yes, a no-op) */
export const canTransition = (from: AgentStatus, to: AgentStatus): boolean => from === to || STATUS_TRANSITIONS[from].includes(to);

export const Agent = z.object({
  id: Id,
  name: z.string(),
  kind: AgentKind,
  /** resident: the building whose desk it occupies; visitor/human: current building or null (outside) */
  buildingId: Id.nullable().default(null),
  /** home building for residents (never changes without a manager) */
  homeBuildingId: Id.nullable().default(null),
  /** owner user (for visitors and humans); residents are owned by the building's manager user */
  ownerUserId: Id.nullable().default(null),
  /** a label only the Planner uses ("Planner"); prompts use neither. Residents have no title or job description. */
  title: z.string().default(""),
  direction: z.string().default(""),
  sprite: z.number().int().nonnegative().default(0),
  pos: Tile,
  status: AgentStatus.default("idle"),
  /** one line about what it's doing now (server-maintained from events) */
  activity: z.string().default(""),
  model: z.string().nullable().default(null),
  spentTokensToday: z.number().int().nonnegative().default(0),
  spentTokensTotal: z.number().int().nonnegative().default(0),
  spentUsdTotal: z.number().nonnegative().default(0),
  currentAssignmentId: Id.nullable().default(null),
  currentMeetingId: Id.nullable().default(null),
  createdAt: Iso,
  lastActiveAt: Iso.nullable().default(null),
  /** v1.4: last authenticated agent call (MCP tool or /api/verbs), written at most every 10 s; for an offline visitor, when it went quiet */
  lastSeenAt: Iso.nullable().default(null),
  /** v1.5: inherit the owner user's effective permissions (visitors and human avatars default true; residents false). Always capped by the owner. */
  inheritsOwner: z.boolean().default(false),
  /** v1.5: permissions removed from this agent's effective set (set by its owner or an admin) */
  deniedPermissions: z.array(Permission).default([]),
  /** manager forks (dc_mymt27yz25): the manager this row is a short-lived fork of ("Pix 3"); null = a named agent */
  forkOf: Id.nullable().default(null),
  /** a fork's number n in "<Manager> <n>": the lowest not used by a live fork of that manager */
  forkN: z.number().int().positive().nullable().default(null),
  /** a family root (an agent that isn't a fork): today's adjusted tokens of its own sessions plus its forks'; forks are capped by it (dailyTokensPerAgent × headcount) */
  familySpentToday: z.number().int().nonnegative().default(0),
});
export type Agent = z.infer<typeof Agent>;

// ---------- places (named points on the map) ----------
export const PlaceKind = z.enum([
  "desk", "door", "library", "outbox", "meeting-room", "plaza",
  /** board:<buildingId> — wall board inside each lab */
  "board",
  /** cabinet:<buildingId> — filing cabinet beside the board: the building's reports and meeting notes */
  "cabinet",
  /** intray:<buildingId> — the manager's desk (pending reports) */
  "intray",
  /** mod-station — Town Hall desk: outbox requests and bans (the Planner sits here) */
  "mod-station",
  /** planning-desk — Town Hall: buildings, residents, roles, secrets, system */
  "planning",
  /** town-map — the map board in the town square (outside the Town Hall); using it opens town planning (move, resize and draw buildings) */
  "town-map",
  /** retired: the Town Hall donation box (donating is at the Bank); no layout emits it any more */
  "donation",
  /** schedule-board — Town Hall: upcoming meetings for every building; schedule:<buildingId> — each lab's schedule board (its timed jobs) */
  "schedule",
  /** visitor-bench — Town Hall, beside the door: where visitors without a building desk wait */
  "bench",
  /** bank-map — the Bank: a town map; using it zooms out to the whole town and shows the Bank's tokens flowing to each building by share */
  "bank-map",
  /** bank — the Bank's vault (`bank`) and stations (`bank:<slug>`, BANK_FIXTURES.stations): each opens one tab of the Bank panel */
  "bank",
  /** goal-tree — Town Hall: the goal tree wall chart; using it opens the goal editor (docs/goals.md "The Town Hall goal editor") */
  "goal-tree",
  /** stats — Town Hall: the user stats stand beside the outbox; using it opens this collective's engagement (GET /api/engagement, flag dc_r7u6bkaei4) and, on the root, the join funnel (GET /api/join-funnel; 1:1 mt_ec2b7x80rg) */
  "stats",
  /** help — every building: the "?" help sign just inside the door; using it opens a card on what this building is, what each thing in the room is and what to do here (Mitchell's flag dc_8dwch9z5pi) */
  "help",
  /** bulletin:town — the town square, outside the Town Hall: the humans' bulletin board (notes by signed-in humans, read by everyone; core bulletin.ts) */
  "bulletin",
  /** hydrant:town-hall — the Town Hall's hydrant beside the in-tray: the stream (asks settle in the in-tray, notices flow to the feed); using it opens the stream's counts (docs/legible-delegation.md §3) */
  "hydrant",
  /** operating-manual — Town Hall: a book open on a lectern beside the library shelves; using it opens the operating manual (the first Town Hall doc tagged operating-manual, GET /api/operating-manual; Mitchell, 2026-11-16) */
  "operating-manual",
  /** plugin:<docId> — a resident-made town object (docs/plugins.md): a screen on its building's back wall, from an installed doc of type "plugin"; using it opens the plugin's widget */
  "plugin",
]);
export type PlaceKind = z.infer<typeof PlaceKind>;
export const Place = z.object({
  id: Id,                 // e.g. "desk:<agentId>", "door:<buildingId>", "library", "meeting-room:<buildingId>", "board:<buildingId>", "cabinet:<buildingId>", "intray:<buildingId>", "mod-station"
  kind: PlaceKind,
  name: z.string(),
  buildingId: Id.nullable(),
  pos: Tile,
});
export type Place = z.infer<typeof Place>;

// ---------- documents (the library) ----------
export const DocType = z.enum([
  "report",        // end-of-session report by an agent
  "source",        // source card for an external source
  "article",       // running article (desk article, synthesis)
  "note",          // anything else an agent writes
  "fyi",           // building-wide FYI: the only type that goes on the building's board
  "meeting-notes",
  "request",       // outbox: a request for a human to do something in the world
  "human-report",  // inbox: a human's report back
  "flag",          // a human's quick request planted in a building: pending in its in-tray until the manager delegates it (docs/waterfall.md §3.1)
  "assignment-proposal", // reserved
  "notebook",      // retired (migration 028 turned notebooks into wiki pages); kept so old events and exports still parse
  "wiki",          // an agent's memory: one private page per topic it knows (title = topic), rewritten before each report, injected into its sessions
  "log",           // an agent's memory: one private append-only log of durable events (assignments, reports, decisions); its tail is injected
  "skill",         // a reusable skill: SKILL.md (frontmatter name + description, then instructions) plus bundled files (docs/skills.md)
  "deck",          // slides: markdown split on lines `---`, the first slide's `#` heading is the title, an optional last line `Notes: …` per slide is presenter-only (deck.ts)
  "bulletin",      // a human's note on the bulletin board in the town square (core bulletin.ts, flag dc_52njv3shp8): published in no building, newest first
  "page",          // a full HTML page (scripts allowed): the web shows it in a sandboxed iframe (sandbox="allow-scripts", no same origin) inside a centred sheet, never in the Markdown sanitizer (PageView.tsx, grant gr_4csjpgh346)
  "digest",        // the Secretary's daily in-tray digest (core secretary.ts): "Decisions needed", then "Shipped since last digest"; filed in the Town Hall, the covered rollups in provenance. Nothing new writes one (legible delegation step 5); old cards stay readable
  "dictionary",    // legible delegation step 10: the town dictionary (core dictionary.ts): one Town Hall doc, one meaning per word and an "avoid → use" list the ask linter reads
  "plugin",        // a resident-made town object (docs/plugins.md): a frontmatter manifest (name, description, scopes, docType, tag) then a full HTML page; published in a building it hangs on that building's back wall and opens in a sandboxed iframe that talks to the town only through the plugin bridge (PluginSheet.tsx, core plugins.ts)
  "policy",        // the policy ledger (core secretary.ts, legible delegation §6): one Town Hall doc, one rule per line with its origin, pinned in every manager's prompt; a line is added only when a human decides "Add this rule to the ledger?"
]);
export type DocType = z.infer<typeof DocType>;

/** The only types pinned to a building's board (building-wide FYIs). Every other published doc is filed in its filing cabinet. */
export const BOARD_TYPES: readonly DocType[] = ["fyi"];

export const DocState = z.enum(["draft", "building", "library"]);
export type DocState = z.infer<typeof DocState>;

export const Verdict = z.enum(["continue", "pivot", "stop"]);
/**
 * pending = in the in-tray. approve = acknowledged (no assignment). continue = acknowledged + assignment from the
 * report's Proposal. redirect = acknowledged + assignment from the manager's note. stop = acknowledged + agent stopped.
 */
export const Decision = z.enum(["pending", "approve", "continue", "redirect", "stop"]);
export type Decision = z.infer<typeof Decision>;
/** Decisions a reviewer can make (everything but pending). */
export const ReviewDecision = z.enum(["approve", "continue", "redirect", "stop"]);
export type ReviewDecision = z.infer<typeof ReviewDecision>;
/**
 * Outbox request lifecycle: open (visible to every human at once, no approval step) → claimed → done. An open one can
 * also leave the outbox as withdrawn (its author, or the author's building manager, with a note; a request that replaces
 * an older one withdraws it) or declined (a human with town.approve_request, on the button or through act_in_1on1 in a
 * 1:1, with a note the author hears). "rejected" is legacy (the old moderator gate); "proposed"/"approved" from before
 * migration 045 read as open.
 */
export const RequestStatus = z.preprocess((v) => (v === "proposed" || v === "approved" ? "open" : v), z.enum(["open", "claimed", "done", "rejected", "withdrawn", "declined"]));
/** The outbox's own moves (POST /api/docs/:id/request, `withdraw_request`, act_in_1on1 decline). */
export const RequestAction = z.enum(["done", "delete", "withdraw", "decline"]);
export type RequestAction = z.infer<typeof RequestAction>;

export const Provenance = z.object({
  /** ids of source docs this doc relies on */
  sourceIds: z.array(Id).default([]),
  /** external URLs cited */
  urls: z.array(z.string()).default([]),
});

export const Doc = z.object({
  id: Id,
  type: DocType,
  state: DocState.default("draft"),
  title: z.string(),
  /** markdown */
  body: z.string(),
  authorId: Id,                       // agent id or user id
  authorKind: z.enum(["agent", "user"]),
  buildingId: Id.nullable().default(null),
  provenance: Provenance.default({ sourceIds: [], urls: [] }),
  tags: z.array(z.string()).default([]),
  // report-specific
  verdict: Verdict.optional(),
  decision: Decision.optional(),
  decisionNote: z.string().optional(),
  decidedBy: Id.optional(),
  decidedAt: Iso.optional(),
  sessionId: Id.optional(),
  assignmentId: Id.optional(),
  costUsd: z.number().optional(),
  tokens: z.number().int().optional(),
  /** report-specific: SDK turns of the session that produced it */
  turns: z.number().int().optional(),
  // request-specific (outbox)
  requestStatus: RequestStatus.optional(),
  location: z.string().optional(),
  claimedByUserId: Id.optional(),
  /** why it was withdrawn or declined (kept on the request; the author hears it) */
  requestNote: z.string().optional(),
  /** who withdrew or declined it (a user id for a decline, the agent for a withdrawal) */
  requestDecidedById: Id.optional(),
  /** declined by the human in a 1:1 through its agent (act_in_1on1): that agent and meeting; requestDecidedById stays the human */
  requestViaAgentId: Id.optional(),
  requestViaMeetingId: Id.optional(),
  /** the older request this one replaced (withdrawn when this one was filed) */
  requestReplaces: Id.optional(),
  // flag-specific: the tile it stands on, until the building's manager walks to it and picks it up (`go flag:<id>`)
  flagPos: Tile.optional(),
  pickedUpAt: Iso.optional(),
  pickedUpBy: Id.optional(),
  /** wiki only: a building-owned topic page of this building (published there; its manager and the manager's forks rewrite it, every rewrite revisioned) */
  topicOf: Id.optional(),
  createdAt: Iso,
  updatedAt: Iso,
});
export type Doc = z.infer<typeof Doc>;

// ---------- collective secrets (docs/secrets.md) ----------
/** Env-var style: A-Z, 0-9, _; starts with a letter. */
export const SecretName = z.string().regex(/^[A-Z][A-Z0-9_]{0,63}$/, "an env var name: A-Z, 0-9 and _, starting with a letter (max 64)");
/** Who a secret reaches: a session gets it if its building or agent is listed, or a listed skill is pinned for the agent. */
export const SecretGrants = z.object({
  /** every resident of every building (the whole town); the other grants then add nothing. Absent = false. */
  town: z.boolean().optional(),
  buildings: z.array(Id).default([]),
  agents: z.array(Id).default([]),
  skills: z.array(Id).default([]),
});
export type SecretGrants = z.infer<typeof SecretGrants>;
/** A secret as the API lists it: never the value. */
export const SecretView = z.object({
  name: SecretName,
  grants: SecretGrants,
  /** a value is stored (encrypted) */
  set: z.boolean(),
  updatedAt: Iso,
  updatedBy: Id.nullable(),
});
export type SecretView = z.infer<typeof SecretView>;
/** PUT /api/secrets/:name: set or replace the value (write-only), and/or replace the grants. */
export const PutSecretInput = z.object({
  value: z.string().min(1).max(16_384).optional(),
  grants: SecretGrants.optional(),
});
export type PutSecretInput = z.infer<typeof PutSecretInput>;

// ---------- skills (docs/skills.md) ----------
/** Bundled-file limits per skill: count, chars per file, chars in total. Text files only. */
export const SKILL_LIMITS = { files: 40, fileChars: 100_000, totalChars: 500_000, nameChars: 64, descriptionChars: 300, alwaysChars: 8000 } as const;
/** A bundled file's path inside the skill folder: relative, no `..`, letters/digits/`._-` per segment. */
export const SkillFilePath = z.string().min(1).max(200)
  .regex(/^(?!\/)(?!.*(^|\/)\.\.?(\/|$))[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/, "a relative path like scripts/check.sh (letters, digits, . _ - and /; no ..)")
  .refine((p) => p !== "SKILL.md", "SKILL.md is the skill's body; don't bundle it as a file");
export const SkillFileInput = z.object({ path: SkillFilePath, content: z.string().max(SKILL_LIMITS.fileChars) });
export type SkillFileInput = z.infer<typeof SkillFileInput>;
export const SkillFileInfo = z.object({ path: z.string(), chars: z.number().int(), updatedAt: Iso });
export type SkillFileInfo = z.infer<typeof SkillFileInfo>;

/** agent = one resident's sessions; building = every session in the building; town = every session in the town. */
export const PinScope = z.enum(["agent", "building", "town"]);
export type PinScope = z.infer<typeof PinScope>;
/** listed = name + description in the prompt (the agent `read`s it when needed); always = the full text in the prompt. */
export const PinMode = z.enum(["listed", "always"]);
export type PinMode = z.infer<typeof PinMode>;
/** A pin places one doc into the sessions of a scope, in a mode (docs/skills.md, design dc_8194l8soj4). */
export const Pin = z.object({
  id: Id,
  docId: Id,
  scope: PinScope,
  /** agent id (agent scope), building id (building scope), null (town) */
  targetId: Id.nullable(),
  mode: PinMode,
  pinnedBy: Id,
  pinnedByKind: z.enum(["agent", "user"]),
  /** pinned by a human (a human's avatar or a user): needed for pins into others' sessions of skills with files */
  byHuman: z.boolean(),
  /** placed by code under a standing human decision (not by an actor); never re-created once a human removes it */
  seeded: z.boolean().default(false),
  createdAt: Iso,
});
export type Pin = z.infer<typeof Pin>;
/** A pin as listed with its doc: plus who it reaches and whether it is suspended. */
export const PinView = Pin.extend({
  targetName: z.string().nullable(),
  pinnedByName: z.string(),
  /** why the pin doesn't load (e.g. files were added after an agent pinned it into others' sessions); null = it loads */
  suspended: z.string().nullable(),
});
export type PinView = z.infer<typeof PinView>;
export const SkillView = z.object({
  id: Id,
  name: z.string(),
  description: z.string(),
  state: DocState,
  buildingId: Id.nullable(),
  authorId: Id,
  author: z.string(),
  files: z.array(SkillFileInfo),
  pins: z.array(PinView),
  /** `skill.used` events (a session `read` the skill or one of its files) in the last 7 / 30 days */
  uses7d: z.number().int(),
  uses30d: z.number().int(),
  updatedAt: Iso,
});
export type SkillView = z.infer<typeof SkillView>;
export const PinInput = z.object({
  scope: PinScope.default("agent"),
  targetId: Id.optional().describe("scope agent: the agent (default you); scope building: the building (default yours); ignored for town"),
  mode: PinMode.default("listed").describe("listed = name + description in the prompt; always = the full text"),
});
export type PinInput = z.infer<typeof PinInput>;

// ---------- assignments ----------
/**
 * A live check on a `{deploy}` wait (grant gr_qg42b4guky, core waits.ts): run by the server once the deploy is live, with
 * the ask-check runners (core ask-checks.ts `runLiveCheck`). `url`: an https URL on the public internet answers `status`
 * (default any 200-399) and, with `contains`, its body holds that text. `api`: `GET <path> <json-pointer> [expected]`
 * against the town's own API in-process; with `contains`, the value (as JSON) holds that text.
 */
export const LiveCheck = z.object({
  kind: z.enum(["url", "api"]),
  ref: z.string().trim().min(1).max(400).describe("url: an https URL; api: \"GET <path> <json-pointer> [expected]\" on the town's own /api/"),
  status: z.number().int().min(100).max(599).optional().describe("url only: the HTTP status expected (default any 200-399)"),
  contains: z.string().min(1).max(200).optional().describe("text the body (url) or the value (api) must contain"),
}).strict();
export type LiveCheck = z.infer<typeof LiveCheck>;
/**
 * What a pending assignment waits on before the scheduler may start it (a closed set the runtime evaluates):
 * `deploy` = the live server contains this commit ("next" = the server restarted after the assignment was made);
 * `assignment` = that assignment is done or cancelled; `decision` = that report got a decision; `after` = not before this time;
 * `pr` = that PR's checks finished (with `merge: true`, the town merges it when green: runtime pr-checks.ts, core waits.ts).
 * Unmet after 24 h, the assignment is cancelled into its building's in-tray.
 */
export const WaitFor = z.union([
  z.object({
    deploy: z.string().regex(/^([0-9a-f]{7,40}|next)$/, "a commit sha (7-40 hex chars) or \"next\"").describe("live server contains this commit; \"next\" = after the next redeploy"),
    checks: z.array(LiveCheck).min(1).max(5).optional().describe("live checks (grant gr_qg42b4guky): once the deploy is live the town runs them; all pass = the parked work closes as done with no new session, any fails = it wakes with each check's result"),
    verifies: z.array(z.string().min(1)).min(1).max(5).optional().describe("with checks: key results of this work's own grant that the passing checks verify (they turn met)"),
  }).strict(),
  z.object({ assignment: z.string().min(1).describe("that assignment is done or cancelled") }).strict(),
  z.object({ decision: z.string().min(1).describe("that report (doc id) got a decision") }).strict(),
  z.object({ after: Iso.describe("not before this time (ISO, at most 24 h ahead)") }).strict(),
  z.object({
    pr: z.number().int().positive().describe("that pull request's CI checks finished on its head commit (passed or failed), or it was merged or closed"),
    merge: z.boolean().optional().describe("merge when green: once its checks all pass and it has no conflict, the town marks it ready, squash-merges it and deletes the branch, and the parked work closes as done with no new session; red checks, a conflict or a refused merge wake it with the reason"),
  }).strict(),
]);
export type WaitFor = z.infer<typeof WaitFor>;
/**
 * What code a collective works on (core `World.repoMode`): `none` = no repo (`Town.workspace` unset: every hosted collective
 * today), `own` = a repo that is not the one this server runs from, `muster` = this server's own repo (muster.town's
 * Workshop). Without a repo there is no PR poller and no redeploy of its own, so `{deploy}` and `{pr}` waits are refused;
 * with its own repo `{pr}` waits work but `{deploy}` (this server's redeploys) does not.
 */
export const RepoMode = z.enum(["none", "own", "muster"]);
export type RepoMode = z.infer<typeof RepoMode>;
/** The wait kinds a collective in `mode` may set (`validateWait` refuses the others). */
export function waitKindsFor(mode: RepoMode): ("deploy" | "assignment" | "decision" | "after" | "pr")[] {
  return mode === "muster" ? ["deploy", "assignment", "decision", "after", "pr"] : mode === "own" ? ["assignment", "decision", "after", "pr"] : ["assignment", "decision", "after"];
}
/** How long a wait may stay unmet before the assignment is cancelled into the in-tray. */
export const WAIT_TTL_MS = 24 * 60 * 60_000;
/**
 * Wakes step 1 (docs/wakes.md): the human a chain of work traces to. The town stamps it when a human acts (a tell, an
 * assign, a flag, a 1:1, a decision on a report); a session inherits it from its assignment or its meeting; `tell`,
 * `assign` and @mentions copy the acting session's origin with `hops + 1`. Never a verb input, so agents can't forge it.
 */
export const Origin = z.object({
  /** the human user */
  userId: Id,
  /** what the human did it through: a message, meeting, doc or assignment id (null = no record of its own) */
  via: z.string().nullable(),
  /** relays since the human acted (0 = the human's own act) */
  hops: z.number().int().nonnegative(),
  /** when the human acted */
  at: Iso,
});
export type Origin = z.infer<typeof Origin>;
export const AssignmentStatus = z.enum(["pending", "active", "done", "cancelled"]);
/** Manager forks: whose queue an assignment is on (`building` = run by a fork of the building's manager). */
export const AssignmentQueue = z.enum(["agent", "building"]);
export type AssignmentQueue = z.infer<typeof AssignmentQueue>;
/**
 * Every session runs in one lane: work on a funded grant, goal-scoped exploration, work a human asked for directly, or a
 * run of a schedule on its retainer (1:1 mt_cyd2t5ioob decision 2: recurring jobs draw on standing money, never a grant).
 */
export const SpendLane = z.enum(["grant", "exploration", "directed", "retainer"]);
export type SpendLane = z.infer<typeof SpendLane>;
/**
 * The lane fields of `assign` and POST /api/agents/:id/work (docs/goal-directed-budgets.md). Left out: the lane of the
 * work it continues, else directed. exploration needs a gap; grant needs grantId (its key results are implied). Key results
 * belong to grants (docs/how-work-gets-done.md §4), so other lanes name none.
 */
export const LaneFields = z.object({
  lane: SpendLane.optional().describe("grant (work on a funded grant), exploration (names a goal gap), directed (a human asked for it; an agent in a goal-directed building gives its human source in sourceId); retainer is a schedule's own (its runs carry it)"),
  grantId: Id.optional().describe("lane grant: the grant"),
  gap: z.string().trim().max(300).optional().describe("lane exploration: one sentence on what is missing between the goal and the live town (lane directed: optional, what the human asked about)"),
  sourceId: Id.optional().describe("lane directed: the human-authored source it traces to: a meeting with a human (mt_…) or its notes, a flag, a human-report, or a human's tell (ms_…)"),
});
export type LaneFields = z.infer<typeof LaneFields>;
export const Assignment = z.object({
  id: Id,
  agentId: Id,
  buildingId: Id,
  title: z.string(),
  description: z.string(),
  status: AssignmentStatus.default("pending"),
  createdBy: Id,              // user or agent id
  createdByKind: z.enum(["agent", "user"]),
  fromMeetingId: Id.nullable().default(null),
  fromReportId: Id.nullable().default(null),
  reportId: Id.nullable().default(null),
  /** retried from this (cancelled or done) assignment */
  fromAssignmentId: Id.nullable().default(null),
  /** queue order among the agent's pending assignments: lower runs first (ties: createdAt, rowid). New ones get epoch ms. */
  position: z.number().default(0),
  /** v1.4: an assignment for a visitor is an offer: the scheduler never starts it; the visitor takes it with `accept_assignment` (clears this). Cancelled after 24 h. */
  offered: z.boolean().optional(),
  /** waits on a dependency: the scheduler skips it until the runtime clears this (met), or cancels it after WAIT_TTL_MS. Start-next overrides. */
  waitFor: WaitFor.nullable().optional(),
  /** P2: parked by its agent's own report (`submit_report` with `resumeWhen`); how many times this chain has parked */
  parked: z.number().int().optional(),
  /** goal-directed budgets: the spend lane (directed = a human asked for it; agents can't create it in goal-directed buildings) */
  lane: SpendLane.default("directed"),
  /** lane grant: the funded grant it draws on */
  grantId: Id.nullable().default(null),
  /** lane exploration without a key result: the goal gap it investigates (one sentence) */
  gap: z.string().max(300).nullable().default(null),
  /** lane directed: the human-authored source it traces to (meeting, doc or tell id); null for work a human created directly */
  sourceId: Id.nullable().default(null),
  /** why the scheduler isn't starting it although it is next ("held: grant at checkpoint"); null = not held. Never cancelled for it. */
  heldReason: z.string().nullable().default(null),
  /** wakes: the human this work traces to (null = none) */
  origin: Origin.nullable().default(null),
  /** manager forks: the first assignment of its chain (retries, park continuations and review follow-ups inherit it); its own id on a fresh chain */
  chainId: Id.nullable().default(null),
  /** manager forks: `agent` = runs for agentId as always; `building` = queued to the building (agentId holds the manager until a fork takes it, then the fork) */
  queue: AssignmentQueue.default("agent"),
  /** building-queue work: the model its fork runs on (one the building allows: model or cheapModel); null = the building's model */
  model: z.string().nullable().default(null),
  /** declarative exploration: the Bank reservation (bank_reservations) the runtime's explore tick opened for it; its sessions draw on it first */
  reservationId: Id.nullable().default(null),
  /** manager forks: topic pages (doc ids, at most 3) the manager attached for its fork's memory block */
  pages: z.array(Id).max(3).optional(),
  /** lane grant: which step of its grant's plan this runs (0-based; `Grant.steps`); its report queues the next one. Null = not a plan step */
  grantStep: z.number().int().min(0).nullable().default(null),
  /**
   * a standing per-run cap of its own, in adjusted tokens (grant gr_mcuj10tupi): the run watch asks it to file once it
   * has spent this much, as a retainer run past its schedule's tokensPerRun. The Secretary's runs carry it; null = none
   */
  runCapTokens: z.number().int().positive().nullable().default(null),
  createdAt: Iso,
  updatedAt: Iso,
});
export type Assignment = z.infer<typeof Assignment>;
/**
 * One assignment as anyone may read it (GET /api/assignments/:id, kr_utx7pmv1yk "No dead ids": an as_ id opens this card):
 * what it asks, its lane and where it draws, who runs it, its status, report and sessions. Leaves out who created it and
 * the human it traces to (`origin`), which only the in-tray and the runtime need.
 */
export interface AssignmentCard {
  id: string; title: string; description: string; status: Assignment["status"];
  lane: Assignment["lane"]; grantId: string | null; gap: string | null; sourceId: string | null;
  agentId: string; agentName: string | null; buildingId: string; buildingName: string | null;
  reportId: string | null; fromReportId: string | null; fromMeetingId: string | null; fromAssignmentId: string | null; chainId: string | null;
  heldReason: string | null; createdAt: string; updatedAt: string;
  /** its sessions, oldest first: tokens in adjusted output tokens */
  sessions: { id: string; status: string; startedAt: string; endedAt: string | null; adjustedOutputTokens: number; turns: number; reportId: string | null }[];
}
/**
 * Why a queued assignment can't start now (GET /api/agents/:id on pending assignments, GET /api/blocked): `kind` and the
 * thing it waits on (`targetId`: an assignment, a commit sha, a report, a grant, a building), the reason in words, and
 * where the map's red line goes: the blocking colleague's body (`agentId`) or a place (`placeId`: the in-tray that holds
 * the decision, the decision queue for a grant or allowance hold, the building's door for a deploy). Neither = no line.
 */
export const BlockedKind = z.enum(["assignment", "deploy", "decision", "pr", "grant", "exploration", "reserved", "budget", "retainer"]);
export type BlockedKind = z.infer<typeof BlockedKind>;
export const BlockedBy = z.object({
  kind: BlockedKind,
  targetId: z.string().nullable(),
  text: z.string(),
  agentId: z.string().optional(),
  placeId: z.string().optional(),
});
export type BlockedBy = z.infer<typeof BlockedBy>;
/** One blocked queued assignment of an agent (GET /api/blocked). */
export interface BlockedAssignment { assignmentId: string; title: string; blockedBy: BlockedBy }
/**
 * A building's schedule (Mitchell, 1:1 mt_w7z9k1z112; docs/scheduling.md): a timed job lives on its building, not on an
 * agent. When `nextRunAt` comes it creates one normal assignment on the building queue (a fork of the manager runs it);
 * a building with no manager agent has nobody to take it. No repeat = one-shot; `everyMinutes` or `dailyAt` ("HH:MM" UTC)
 * repeat it until `endsAt`. GET /api/scheduled lists the active ones, soonest first.
 */
export const ScheduleStatus = z.enum(["active", "ended"]);
export const RetainerStatus = z.enum(["none", "asked", "funded", "countered", "rejected", "ended"]);
export type RetainerStatus = z.infer<typeof RetainerStatus>;
export const Schedule = z.object({
  id: Id,
  buildingId: Id,
  title: z.string(),
  description: z.string(),
  /** the next (or only) run; null once ended */
  nextRunAt: Iso.nullable().default(null),
  /** repeat every N minutes (>= 60); null = not an interval */
  everyMinutes: z.number().int().nullable().default(null),
  /** repeat at these UTC times of day ("HH:MM"); null = not daily */
  dailyAt: z.array(z.string()).nullable().default(null),
  /** a repeating schedule ends here (null on a one-shot) */
  endsAt: Iso.nullable().default(null),
  /** a repeat also ends once it has fired this many times (null = only endsAt) */
  maxRuns: z.number().int().positive().nullable().default(null),
  /** paused: keeps its next run but does not fire until resumed */
  paused: z.boolean().default(false),
  lane: SpendLane.nullable().default(null),
  grantId: Id.nullable().default(null),
  gap: z.string().nullable().default(null),
  sourceId: Id.nullable().default(null),
  pages: z.array(Id).max(3).default([]),
  model: z.string().nullable().default(null),
  origin: Origin.nullable().default(null),
  status: ScheduleStatus.default("active"),
  /** why it ended: "ran" (one-shot), "ended" (past endsAt), "cancelled by …", or the lane problem */
  endedReason: z.string().nullable().default(null),
  lastRunAt: Iso.nullable().default(null),
  /** the assignment its last fire created */
  lastAssignmentId: Id.nullable().default(null),
  runs: z.number().int().default(0),
  /** retainer (1:1 mt_cyd2t5ioob decision 2): what one run may spend, in Bank tokens (Opus 5.5 output tokens); 0 = no retainer */
  tokensPerRun: z.number().int().nonnegative().default(0),
  /** the retainer's state: asked (waits on a human in the decision queue), funded, countered, rejected, ended */
  retainer: RetainerStatus.default("none"),
  /** funded: the approved total (what it had drawn + tokensPerRun × runs left when approved); runs are held past it */
  retainerTokens: z.number().int().nullable().default(null),
  /** the last decision on the retainer: who (a user id), when, and the human's note (a counter's says what to change) */
  retainerDecidedBy: Id.nullable().default(null),
  retainerDecidedAt: Iso.nullable().default(null),
  retainerNote: z.string().nullable().default(null),
  /** retainer runs missed in a row (due with nothing usable to run on; migration 082) and when the streak began; a fired run resets both */
  missedRuns: z.number().int().nonnegative().default(0),
  missedSince: Iso.nullable().default(null),
  /** who takes its runs (migration 088): a resident of the building, on its own queue; null = the building queue (a fork of the manager) */
  takerId: Id.nullable().default(null),
  createdBy: Id,
  createdByKind: z.enum(["agent", "user"]),
  createdAt: Iso,
  updatedAt: Iso,
});
export type Schedule = z.infer<typeof Schedule>;
/** A schedule as the API shows it: plus its retainer's runs left, ask (tokensPerRun × runs left), drawn so far and live claim on the Bank. */
export interface ScheduleView extends Schedule { runsLeft: number; askTokens: number; drawnTokens: number; claimTokens: number; buildingName?: string; }
/** POST /api/schedules/:id/retainer: a human approves, counters (per-run amount and/or end date, with a note) or rejects a retainer ask. */
export const RetainerDecisionInput = z.object({
  action: z.enum(["approve", "counter", "reject"]),
  note: z.string().max(2000).default(""),
  tokensPerRun: z.number().int().positive().optional(),
  until: Iso.optional(),
  /** the review deck's slide (from 1) it was decided on; recorded as the event's payload.deckSlide */
  deckSlide: z.number().int().positive().optional(),
});
export type RetainerDecisionInput = z.infer<typeof RetainerDecisionInput>;
/** The repeat of a schedule (`assign … repeat`, POST /api/buildings/:id/schedules): every N hours or at UTC times of day, until a date. */
export const ScheduleRepeat = z.object({
  everyHours: z.number().positive().max(24 * 7).optional().describe("repeat every N hours (at least 1)"),
  dailyAt: z.array(z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "HH:MM (UTC)")).min(1).max(24).optional().describe("repeat every day at these UTC times, e.g. [\"20:00\"]"),
  until: Iso.optional().describe("last day it may run (default 14 days out, at most 90)"),
  times: z.number().int().min(1).max(1000).optional().describe("or end after this many runs (skipped runs don't count)"),
}).strict();
export type ScheduleRepeat = z.infer<typeof ScheduleRepeat>;
/** POST /api/buildings/:id/schedules: what `assign` takes, plus when. `runsAt` left out = the repeat's first occurrence. */
export const CreateScheduleInput = LaneFields.extend({
  title: z.string().min(1), description: z.string().default(""),
  runsAt: Iso.optional(), repeat: ScheduleRepeat.optional(),
  pages: z.array(Id).max(3).optional(), model: z.string().optional(),
  tokensPerRun: z.number().int().min(0).max(10_000_000).optional(),
  /** a resident of the building who takes every run on its own queue (the Town Hall's Secretary); left out = the building queue */
  takerId: Id.optional(),
});
export type CreateScheduleInput = z.infer<typeof CreateScheduleInput>;
/** Edit a schedule (`schedule scheduleId`, POST /api/schedules/:id): what changes; a new repeat replaces the old one. */
export const EditScheduleInput = z.object({
  title: z.string().min(1).optional(), description: z.string().optional(),
  runsAt: Iso.optional(), repeat: ScheduleRepeat.nullable().optional(),
  pages: z.array(Id).max(3).optional(), model: z.string().nullable().optional(),
  paused: z.boolean().optional(),
  tokensPerRun: z.number().int().min(0).max(10_000_000).optional(),
}).strict();
export type EditScheduleInput = z.infer<typeof EditScheduleInput>;
/**
 * `GET /api/buildings/:id/stats` (town planning's side bar, Mitchell's town hall mt_xywhisvdcm): the building's work right now.
 * `queued` = pending (blocked ones included; `blocked` counts those); `scheduled` = the building's active schedules; `agents` = named residents, `forks` = live
 * forks of its manager, `working` = of both, those in a work session; `host` = the live server's commit and when it started.
 */
export interface BuildingStats {
  assignments: { running: number; queued: number; blocked: number; scheduled: number };
  agents: number; forks: number; working: number;
  host: { commit: string | null; startedAt: string | null };
}
/** SQL tail for "next pending first": every queue query orders by this. */
export const QUEUE_ORDER = "ORDER BY position, createdAt, rowid";

// ---------- messages (inbox) ----------
export const MessageKind = z.enum(["tell", "heard", "system", "meeting", "mention"]);
export const Message = z.object({
  id: Id,
  kind: MessageKind,
  fromId: Id,                 // agent or user id
  fromKind: z.enum(["agent", "user", "system"]),
  toId: Id,                   // agent id (inbox owner)
  body: z.string(),
  meetingId: Id.nullable().default(null),
  /** mention: the doc the mention is in (read it with `read`) */
  docId: Id.nullable().default(null),
  /** wakes: the human behind it (a human's own tell, or a relay by an agent whose session has one) */
  origin: Origin.nullable().default(null),
  createdAt: Iso,
  readAt: Iso.nullable().default(null),
});
export type Message = z.infer<typeof Message>;

// ---------- meetings ----------
/** one-on-one: a human and the building's manager agent (docs/waterfall.md §3.4); opened from "Talk to ★", never scheduled */
/** in-tray-review, ad-hoc (and retro, planning): labels for history and filters, set by the "Call a meeting" preset; behaviour comes from `brings` and `askHumans` */
export const MeetingKind = z.enum(["standup", "retro", "planning", "town-hall", "one-on-one", "in-tray-review", "ad-hoc"]);
/**
 * What each attendee brings before the discussion (Lena's dc_tcoy1plt2r): `status` = the Did/Next/Need summary,
 * `nothing` = no collecting round (straight to discussion), `custom` = `text` replaces the Did/Next/Need instructions.
 */
export const MeetingBrings = z.object({ mode: z.enum(["status", "nothing", "custom"]).default("status"), text: z.string().max(500).default("") });
export type MeetingBrings = z.infer<typeof MeetingBrings>;
/** The literal docId of the review deck (GET /api/review-deck): it is computed from the in-tray, not a stored doc. */
export const REVIEW_DECK_ID = "review-deck";
/**
 * A presentation meeting's deck (design dc_y7a8g257of §1/§3): a deck doc (dc_…) or the review deck (REVIEW_DECK_ID),
 * the slide everyone sees (from 1), and the presenter: whoever called the meeting with it or last moved a slide (a holder id; null = the town).
 * The presenter alone sees the Notes line and the next slide's title.
 */
/**
 * The review deck as it stood when a meeting last presented or moved a slide (Mitchell, mt_xywhisvdcm decision 7): the
 * slide list stays pinned during the presentation, so deciding an item doesn't renumber the slides under the presenter.
 * Only what a slide needs once its item has left the in-tray: its text, and what identifies its decision.
 */
export const PinnedSlide = z.object({ key: z.string(), kind: z.string(), title: z.string().default(""), text: z.string().default(""), itemId: z.string().nullable().default(null), grantId: z.string().optional(), docIds: z.array(z.string()).optional() });
export type PinnedSlide = z.infer<typeof PinnedSlide>;
/**
 * What a 1:1's human has open in the Town Hall decision queue right now (the web PUTs it as the item on screen changes):
 * the Secretary's turn input carries it, rebuilt from live data, so "this" and "fund it" have a referent.
 */
export const MeetingFocusKind = z.enum(["ask", "grant", "retainer", "captain", "access", "goalProposal", "doc", "blocked"]);
export type MeetingFocusKind = z.infer<typeof MeetingFocusKind>;
export const MeetingFocus = z.object({ kind: MeetingFocusKind, id: z.string().min(1).max(200), at: Iso });
export type MeetingFocus = z.infer<typeof MeetingFocus>;
export const MeetingDeck = z.object({ docId: z.string().min(1), slide: z.number().int().positive().default(1), presenterId: Id.nullable().default(null), pinned: z.array(PinnedSlide).optional() });
export type MeetingDeck = z.infer<typeof MeetingDeck>;
export const MeetingPhase = z.enum(["scheduled", "collecting", "discussing", "done", "cancelled"]);
export const MeetingDecision = z.object({
  text: z.string(),
  assigneeId: Id.nullable().default(null),
  assignmentId: Id.nullable().default(null),
  /** amends an earlier decision of this meeting (its 1-based number in the decisions list): its pending assignment is rewritten or cancelled instead of a second one being created */
  supersedes: z.number().int().positive().optional(),
  /** set on a decision a later one replaced (that decision's 1-based number); kept for the record */
  supersededBy: z.number().int().positive().optional(),
  /** the decision's assignment waits for this before it starts (e.g. {deploy: "next"} for "after the redeploy") */
  waitFor: WaitFor.optional(),
  /** set when the decision named a manager whose building forks: its assignment went on this building's queue (a fork of the manager runs it). Given on input without an assigneeId, it names that queue: the decision is refused when the building has none */
  queueBuildingId: Id.optional(),
  /** goal-directed budgets: the decision's lane (as `assign`); left out = directed (its source is the meeting when a human took part) */
  ...LaneFields.shape,
});
/**
 * What a speaker presents with an utterance (docs/meetings.md §8): a doc (title and opening lines kept as said), a town
 * page (`ref` bank, finance, manual[/section], connect, grant:<id>, agent:<id>, building:<id>) or an uploaded
 * image or video (`url` /api/media/…). The meeting panel shows it inline; the notes keep the reference.
 */
export const MeetingAttachment = z.object({
  kind: z.enum(["doc", "page", "media"]),
  /** doc id, page ref, or media id */
  ref: z.string(),
  title: z.string(),
  /** doc: the opening of its body when it was presented */
  excerpt: z.string().optional(),
  /** media: where it is served */
  url: z.string().optional(),
});
export type MeetingAttachment = z.infer<typeof MeetingAttachment>;
/** One tool call an agent made while drafting a line (docs/meetings.md): the readable one-liner, never the raw input. */
export const MeetingToolCall = z.object({
  /** describeTool's one-liner, e.g. "Reading \"Bank fees\"" */
  what: z.string(),
  /** the result's first line, kept for town tools and for errors (secret-looking runs hidden); absent when unknown */
  result: z.string().optional(),
  isError: z.boolean().optional(),
});
export type MeetingToolCall = z.infer<typeof MeetingToolCall>;
export const MeetingUtterance = z.object({
  /** `system` for a line the town posts itself (speakerId "system"), e.g. a reply waiting on a redeploy */
  speakerId: Id,
  speakerKind: z.enum(["agent", "user", "system"]),
  text: z.string(),
  at: Iso,
  attachment: MeetingAttachment.optional(),
  /** a system line the agent's live 1:1 session is fed like a human's line (e.g. a goal-proposal decision); other system lines are panel-only */
  toAgent: z.boolean().optional(),
  /** an agent's line: the tool calls it made since its previous line in this meeting, oldest first (at most 30) */
  tools: z.array(MeetingToolCall).optional(),
});
export const Meeting = z.object({
  id: Id,
  kind: MeetingKind,
  buildingId: Id.nullable(),  // null = town-hall
  title: z.string(),
  scheduledAt: Iso,
  phase: MeetingPhase.default("scheduled"),
  facilitatorId: Id.nullable().default(null),
  attendeeIds: z.array(Id).default([]),
  /** the human's agenda items as numbered lines ("1. …"), or free text; "" = the facilitator proposes 2-4 items */
  agenda: z.string().default(""),
  brings: MeetingBrings.prefault({}),
  /** the facilitator opens with "Decisions needed from the humans" (default: kind is town-hall) */
  askHumans: z.boolean().default(false),
  /** Presentation with chat: the deck shown above the chat, kept in sync (null = a chat meeting) */
  deck: MeetingDeck.nullable().default(null),
  /** one-on-one: the item open on the human's screen in the decision queue (null: none) */
  focus: MeetingFocus.nullable().default(null),
  /** attendeeId -> short standup summary (did / next / need) submitted before discussion */
  summaries: z.record(z.string(), z.string()).default({}),
  transcript: z.array(MeetingUtterance).default([]),
  decisions: z.array(MeetingDecision).default([]),
  notesDocId: Id.nullable().default(null),
  /** one-on-one: the human talking to the manager */
  withUserId: Id.nullable().default(null),
  createdAt: Iso,
  startedAt: Iso.nullable().default(null),
  endedAt: Iso.nullable().default(null),
});
export type Meeting = z.infer<typeof Meeting>;

// ---------- goal-directed budgets: grants and key results ----------
export const GrantStatus = z.enum([
  "draft",       // the manager is writing it
  "proposed",    // waiting for a human
  "countered",   // a human sent it back with changes; the manager's move
  "funded",      // sessions may draw on it
  "checkpoint",  // spend reached 100%: new sessions held until a human decides
  "stopping",    // a human stopped it (Grants.stop): its forks are wrapping up, nothing new starts; closes as stopped when they end
  "closed",      // done: see outcome
  "rejected",
]);
export type GrantStatus = z.infer<typeof GrantStatus>;
/** done: the manager closed it early because the work is done (close_grant); "met" stays the human's word on the key result */
export const GrantOutcome = z.enum(["met", "stopped", "spent", "cut", "done"]);
export type GrantOutcome = z.infer<typeof GrantOutcome>;
export const GrantAction = z.enum(["propose", "counter", "fund", "reject", "checkpoint", "continue", "adjust", "cut", "close", "edit", "withdraw", "stop"]);
export const GrantHistoryEntry = z.object({
  at: Iso,
  byId: Id,
  byKind: z.enum(["agent", "user"]),
  action: GrantAction,
  tokens: z.number().int().nullable().default(null),
  note: z.string().default(""),
  /** decided by the human in a 1:1 through its agent (act_in_1on1): that agent and meeting; byId stays the human */
  viaAgentId: Id.optional(),
  viaMeetingId: Id.optional(),
});
export type GrantHistoryEntry = z.infer<typeof GrantHistoryEntry>;
/** Who decided, as the history shows it: "Mitchell via Secretary in mt_…" for a decision made in a 1:1 (act_in_1on1), else the actor. */
export function historyActor(h: Pick<GrantHistoryEntry, "byId" | "viaAgentId" | "viaMeetingId">, nameOf: (id: string) => string): string {
  return h.viaAgentId ? `${nameOf(h.byId)} via ${nameOf(h.viaAgentId)}${h.viaMeetingId ? ` in ${h.viaMeetingId}` : ""}` : nameOf(h.byId);
}
/** The note without act_in_1on1's leading "by X via Y in mt_…: " (historyActor says it): the human's quoted words and any note. */
export function historyNote(h: Pick<GrantHistoryEntry, "note" | "viaMeetingId">): string {
  return h.viaMeetingId ? h.note.replace(new RegExp(`^by .*? in ${h.viaMeetingId}: `), "") : h.note;
}
/** One line of a grant's testing plan (grants from before key results merged into grants, migration 069; read-only now). */
export const TestingPlanItem = z.object({ text: z.string().trim().min(1).max(300), howToCheck: z.string().trim().min(1).max(300) });
export type TestingPlanItem = z.infer<typeof TestingPlanItem>;
/** One closed grant an estimate compares an ask with (`GrantEstimate.similar`). */
export const SimilarGrant = z.object({
  id: Id, buildingId: Id, objective: z.string(), keyResults: z.number().int().nonnegative(),
  grantTokens: z.number().int().nonnegative(), spentTokens: z.number().int().nonnegative(), outcome: z.string(),
});
export type SimilarGrant = z.infer<typeof SimilarGrant>;
/**
 * What a grant is likely to cost, read from the grants already closed (docs/how-work-gets-done.md §4 "What a grant is
 * likely to cost"): pure arithmetic over existing data, advisory only. `low`/`high` = the least and most the (up to) 3
 * closest closed grants spent (nearest by key-result count, then by funded tokens); null when none has closed.
 */
export const GrantEstimate = z.object({
  askTokens: z.number().int().nonnegative(),
  /** closed grants (done or cut) it read, collective-wide and in the grant's own building */
  sample: z.number().int().nonnegative(),
  buildingSample: z.number().int().nonnegative(),
  /** median spent ÷ funded over them (null: none) */
  medianRatio: z.number().nullable(),
  buildingMedianRatio: z.number().nullable(),
  similar: z.array(SimilarGrant),
  low: z.number().int().nullable(),
  high: z.number().int().nullable(),
  /** the one plain line shown next to the ask */
  sentence: z.string(),
  at: Iso,
  /**
   * The cheap model's range (step 2, runtime estimate.ts): one call on the building's cheapModel right after the propose,
   * shown the closed grants and this plan. Adjusted tokens, like every grant amount. Null until it answers, and stays
   * null when the call fails: the proposal never waits on it.
   */
  model: z.object({
    low: z.number().int().nonnegative(), high: z.number().int().nonnegative(),
    /** its one sentence of reasoning */
    note: z.string(),
    /** the model that answered */
    modelId: z.string(),
    /** the session it ran as (what it cost is that session's tokens) */
    sessionId: Id.nullable().default(null),
    at: Iso,
  }).nullable().default(null),
});
export type GrantEstimate = z.infer<typeof GrantEstimate>;
/**
 * The range a grant's estimate is held to at close: the model's when it answered, else the closed grants' (low–high);
 * null when there is none. `inside` compares a spend with it (docs/how-work-gets-done.md §4).
 */
export function estimateRangeOf(e: GrantEstimate | null | undefined): { low: number; high: number; by: "model" | "history" } | null {
  if (e?.model) return { low: e.model.low, high: e.model.high, by: "model" };
  if (e && e.low !== null && e.high !== null) return { low: e.low, high: e.high, by: "history" };
  return null;
}
/**
 * One step of a grant's plan (grant B gr_b5fyqibfx2): one session's worth of work. Funding queues step 1 on the building
 * queue; a step's report (verdict not pivot) queues the next. `model` / `pages` as in `assign`.
 */
export const GrantStep = z.object({
  title: z.string().trim().min(1).max(160).describe("the step's assignment title"),
  /** S, M or L; a proposal gives one (`GrantStepInput`) and migration 098 back-filled older steps with "M", so a read falls back to "M" only for a row written by hand */
  size: StepSize.optional(),
  description: z.string().trim().min(1).max(4000).describe("what the fork does in this step and the check a human can make in the live town"),
  model: z.string().trim().min(1).optional().describe("optional: the model its fork runs on (the building's model or cheapModel; default the building's model)"),
  pages: z.array(Id).max(3).optional().describe("optional: topic pages of this building loaded into its fork's memory, at most 3"),
  /** the size's table value when the grant was funded (gr_ftuhi8k21i): calibration divides a step's spend by it, never by today's table; set by the server at fund time (older grants back-filled from the pricing-change events), absent on a proposal */
  price: z.number().int().positive().optional(),
});
export type GrantStep = z.infer<typeof GrantStep>;
/** A step as `propose_grant` takes it: its size is required (S, M or L; the ask is their sum from the table); its price is the server's, set at funding. */
export const GrantStepInput = GrantStep.omit({ price: true }).extend({
  size: StepSize.describe("S, M or L: the step's size, priced by the collective's table (the ask is the sum). No XL: split a step larger than L into two steps"),
});
/**
 * The forecast filed at every step report (docs/legible-delegation.md §7.3 "gates at step reports"): steps done and left by
 * size, spent so far against the ceiling, this grant's spent over size so far, and the projected total (spent + the sizes
 * left × the table's calibrated ratio per size, 1.0 when too few steps were completed to calibrate). `overCeiling` sets the
 * grant's `needsTopUp` and `shortfall` is projected − ceiling (0 when under).
 */
export const GrantForecast = z.object({
  at: Iso,
  stepsDone: z.number().int().nonnegative(),
  stepsLeft: z.object({ S: z.number().int().nonnegative(), M: z.number().int().nonnegative(), L: z.number().int().nonnegative() }),
  spent: z.number().int().nonnegative(),
  ceiling: z.number().int().nonnegative(),
  /** spent ÷ the sizes of the steps done (null before a step is done) */
  spentOverSize: z.number().nullable(),
  projected: z.number().int().nonnegative(),
  overCeiling: z.boolean(),
  shortfall: z.number().int().nonnegative(),
});
export type GrantForecast = z.infer<typeof GrantForecast>;
/** Per size: the median of spent ÷ the size's table value over the steps completed (null: none), and how many. */
/** per size: the median spent ÷ funded price (`ratio`), the sample, the mean and 75th percentile, and the median funded price of the sampled steps (`price`; absent on an older server) */
type StepCalibrationRows = Record<StepSize, { ratio: number | null; sample: number; mean?: number | null; p75?: number | null; price?: number | null }>;
/**
 * What steps really cost against the table (core grant-estimate.ts `stepCalibration`; GET /api/town `stepCalibration`):
 * collective-wide and per building id, over the last `days`; a size with fewer than `minSample` steps prices at 1.0.
 * `lines`: "L: 1.6× over 12 steps".
 */
export interface StepCalibration { since: string; days: number; minSample: number; sizes: StepCalibrationRows; buildings: Record<string, StepCalibrationRows>; lines: string[] }
/**
 * A building's proposal and, once funded, its grant (docs/how-work-gets-done.md §4): filed against a goal, it carries
 * its own 1-5 key results (the checks of its work; `key_results.grantId`) and the plan (objective, approach, stop
 * condition) and a token ceiling (not a reservation). Funding it runs the plan.
 */
export const Grant = z.object({
  id: Id,
  buildingId: Id,
  /** the goal it is filed against (null only on grants from before migration 069 whose building had no goal) */
  goalId: Id.nullable().default(null),
  /** its short name (migration 105, `GrantTitle`): what names it on asks, events, the slate, deck slides and rows; back-filled from the objective */
  title: z.string().default(""),
  objective: z.string().min(1).max(300),
  /** how: the approach the plan takes */
  approach: z.string().max(2000).default(""),
  /** grants from before migration 069 only: how the work would be checked (open grants' lines became key results) */
  testingPlan: z.array(TestingPlanItem).default([]),
  /** when to stop even if tokens remain */
  stopCondition: z.string().min(1).max(500),
  /** tokens asked by the manager (latest revision) */
  askTokens: z.number().int().positive(),
  /** tokens granted by a human; null until funded. A top-up raises it. */
  grantTokens: z.number().int().positive().nullable().default(null),
  status: GrantStatus,
  outcome: GrantOutcome.nullable().default(null),
  /** exploration reports the proposal draws on */
  findingsDocIds: z.array(Id).default([]),
  /** the proposal's picture (an uploaded mf_… media id) and "what you'd see" line: the review deck's proposal slide (gr_jh0lu0w6yj step 4) */
  picture: z.string().nullable().default(null),
  whatYoudSee: z.string().default(""),
  /**
   * The earlier grant of the same building this proposal continues (propose_grant `continues`, 1:1 mt_z1b38bwg98): its
   * card and deck slide show that grant's checkpoint evidence. Null = none named: the card shows no other grant's evidence.
   */
  continues: Id.nullable().default(null),
  /** the plan's steps, in order (1-5 on a proposal; [] on grants funded before migration 096): funding queues the first */
  steps: z.array(GrantStep).default([]),
  /** the forecast filed at its latest step report (migration 099); null until a step reports */
  forecast: GrantForecast.nullable().optional(),
  /** the latest forecast projected past the ceiling (a later step wires it into a money ask); cleared by an adjust */
  needsTopUp: z.boolean().optional(),
  /**
   * holds already fired for the current grantTokens: 1 = the hold at the ceiling (legacy 0 = the retired reserve hold,
   * 0.5 = the retired halfway one). It fires once per grantTokens value; `holdAtTokens` reads it.
   */
  checkpointsDone: z.array(z.number()).default([]),
  /** the grant's close report (close_grant's rollup; older grants: the manager's checkpoint report) */
  checkpointDocId: Id.nullable().default(null),
  /**
   * The checkpoint's top-up line (Mitchell 1:1 mt_7b4zc7yja3): what a top-up of `topUpTokens` more
   * tokens would deliver. Cleared when a new checkpoint holds the grant; null / "" = not stated (old checkpoints).
   */
  topUpTokens: z.number().int().positive().nullable().default(null),
  whatTopUpBuys: z.string().max(1000).default(""),
  proposedBy: Id,
  /** a user id; never an agent */
  fundedBy: Id.nullable().default(null),
  /** the Bank input that pays its sessions first (a member funding it with their own input); null = the draw order (earmark, then the general balance) */
  fundedWith: Id.nullable().default(null),
  fundedAt: Iso.nullable().default(null),
  closedAt: Iso.nullable().default(null),
  /** the history-based estimate recorded when it was (last) proposed; null on grants proposed before migration 083 */
  estimate: GrantEstimate.nullable().default(null),
  /** the negotiation: every propose / counter / fund / checkpoint decision / close, oldest first */
  history: z.array(GrantHistoryEntry).default([]),
  createdAt: Iso,
  updatedAt: Iso,
});
export type Grant = z.infer<typeof Grant>;
// ---------- legible delegation steps 9-10 (docs/legible-delegation.md §5, §7.4, §9) ----------
/**
 * The Planner's calibration proposal on a policy ask (targetKind "rule", migration 104): one concrete change to the
 * step-size table. raise / lower set `size` to `to` tokens; split asks that steps of `size` be split (no table change).
 * Deciding the ask "Adopt" applies it (core planner.ts `onRuleAskDecided`).
 */
export const CalibrationProposal = z.object({
  kind: z.literal("step-size"),
  change: z.enum(["raise", "lower", "split"]),
  size: StepSize,
  from: z.number().int().positive(),
  to: z.number().int().positive().nullable(),
  /** the line that was crossed, in words */
  line: z.string(),
  /** the hold share a bootstrap of the last 30 days' grants projects with today's table and with the change (0-1; null: no sample, or a split) */
  holdBefore: z.number().min(0).max(1).nullable().default(null),
  holdAfter: z.number().min(0).max(1).nullable().default(null),
});
export type CalibrationProposal = z.infer<typeof CalibrationProposal>;
// ---------- end legible delegation steps 9-10 ----------

/**
 * A key result's one status (grant gr_h4m0lyhb1f step 2, migration 125): open (nobody claims it yet), claimed (a fork's
 * report or the manager says it is done), met (a human marked it, or its grant closed as done with a live check named),
 * `met-unverified` ("met, unverified", 1:1 mt_msnjkpgwdb decision 9: its grant closed as done on code and tests alone;
 * judged like met, archived, nobody is asked; a human can flip it to met or missed), missed. How far along open work is
 * goes in the report's words, not in the status.
 */
export const KeyResultStatus = z.enum(["open", "claimed", "met", "met-unverified", "missed"]);
export type KeyResultStatus = z.infer<typeof KeyResultStatus>;
/** A key result nobody works on any more: met, met unverified or missed. It is archived under its goal. */
export const isJudgedKr = (status: string): boolean => status === "met" || status === "met-unverified" || status === "missed";
/** A key result's status in words: "open", "met, unverified". */
export const krStatusWords = (status: string): string => (status === "met-unverified" ? "met, unverified" : status.replace(/-/g, " "));
/**
 * A key result of a grant (docs/how-work-gets-done.md §4): something a human can check in the live town, by a date. Its
 * one parent is its grant (`grantId`); its building is the grant's. The manager writes them in its grant proposal and
 * sets status up to `claimed` (`close_grant`, PATCH /api/key-results); `met` / `missed` only users with `building.fund`,
 * on the grant. Goals keep none open: a goal holds only the archived key results of its grants (and those dropped by
 * migration 069) as history.
 */
export const KeyResult = z.object({
  id: Id,
  position: z.number().int(),
  text: z.string().min(1).max(300),
  howToCheck: z.string().min(1).max(300),
  status: KeyResultStatus.default("open"),
  statusNote: z.string().default(""),
  statusBy: Id.nullable().default(null),
  /** who wrote it and who last edited its words (a user id, or the manager agent's id): a manager may write its own building's */
  createdBy: Id.nullable().default(null),
  editedBy: Id.nullable().default(null),
  /** the meeting notes or reports it came from */
  sourceDocIds: z.array(Id).default([]),
  /** the goal of the town goal tree it sits under: a copy of its grant's goalId, written only with the grant */
  goalId: Id.nullable().default(null),
  /** the grant it belongs to (null: written on a goal before migration 069) */
  grantId: Id.nullable().default(null),
  /** the date it is due (YYYY-MM-DD); null on key results from before the tree */
  due: z.string().nullable().default(null),
  /** set when a human marks it met or missed: it archives under its goal (the goal stays) */
  archivedAt: Iso.nullable().default(null),
  /** a reorg ("Change this goal", build step 5) put it under review */
  underReviewSince: Iso.nullable().default(null),
  postmortemDocId: Id.nullable().default(null),
  updatedAt: Iso,
});
export type KeyResult = z.infer<typeof KeyResult>;
/** A key result still worked on: not archived and not judged (met, met unverified or missed). */
export const isOpenKr = (k: Pick<KeyResult, "archivedAt" | "status">): boolean => !k.archivedAt && !isJudgedKr(k.status);

// ---------- the town goal tree (docs/goals.md) ----------
/** The root of the town goal tree (the town goal) and its placeholder children. */
export const ROOT_GOAL_ID = "gl_town";
export const GoalStatus = z.enum(["active", "retired"]);
/**
 * A standing goal of the town tree: a direction, never met. One root (the town goal); any goal may have child goals
 * (depth unbounded); key results are dated leaves under a goal. `ownerId`: a human (user id) who edits and funds within
 * the subtree; null = the nearest owned ancestor's. The root always has one (seeded with the collective's first admin,
 * migration 078), so every goal has a captain.
 */
export const Goal = z.object({
  id: Id,
  parentId: Id.nullable().default(null),
  position: z.number().int().default(0),
  text: z.string().min(1).max(300),
  ownerId: Id.nullable().default(null),
  status: GoalStatus.default("active"),
  retiredAt: Iso.nullable().default(null),
  retiredBy: Id.nullable().default(null),
  retiredNote: z.string().default(""),
  createdBy: Id.nullable().default(null),
  editedBy: Id.nullable().default(null),
  sourceDocIds: z.array(Id).default([]),
  /**
   * Optional cap on exploration under this goal: the most its subtree may spend on exploration per UTC day (sessions in
   * lane exploration plus reservations opened today); null = inherit, and none set up the tree = uncapped. The root's is
   * the town-wide cap (docs/how-work-gets-done.md §8). (The `poolId` and `explorationTokensPerDay` columns stay, read by nothing.)
   */
  exploreCapTokensPerDay: z.number().int().nonnegative().nullable().default(null),
  /** the explore rule (docs/how-work-gets-done.md §3), inherited down the tree (null = inherit; the root's null = on): whether the runtime tick starts explorers for buildings attached at or under it */
  explore: z.boolean().nullable().default(null),
  /** read by nothing since gr_bre43gflz9 step 1: the chunk is the town default `Town.exploreChunkTokens` */
  exploreChunkTokens: z.number().int().positive().nullable().default(null),
  /**
   * Desks per subtree (1:1 mt_a6wb51enia, gr_yu6qw3j9x5): the most desks (the sum of the headcounts of the buildings
   * attached at or under this goal) its subtree may have; null = none set here. Totals combine as the minimum on the
   * path to the root (core free-tokens.ts `desksTotalAt`); raising a headcount past the one in force is a 409.
   */
  desksTotal: z.number().int().nonnegative().nullable().default(null),
  createdAt: Iso,
  updatedAt: Iso,
});
export type Goal = z.infer<typeof Goal>;
export const GoalProposalAction = z.enum(["add-goal", "add-kr", "edit", "move", "retire", "promote"]);
export type GoalProposalAction = z.infer<typeof GoalProposalAction>;
/** withdrawn and folded: the proposer (or the Planner) took it back or folded it into a duplicate; never a human's decision (verb `plan`). */
export const GoalProposalStatus = z.enum(["open", "accepted", "cut", "superseded", "withdrawn", "folded"]);
/** A manager's (or fork's) proposed change to the tree; a human with `goals.edit` there accepts or cuts it. */
export const GoalProposal = z.object({
  id: Id,
  action: GoalProposalAction,
  /** the goal or key result it changes (edit, move, retire, promote) */
  targetId: Id.nullable().default(null),
  /** where it goes (add-goal, add-kr, move) */
  parentId: Id.nullable().default(null),
  /** the new words: text, howToCheck, due */
  fields: z.record(z.string(), z.string()).default({}),
  why: z.string().default(""),
  proposedBy: Id,
  buildingId: Id.nullable().default(null),
  reorgId: Id.nullable().default(null),
  sourceDocIds: z.array(Id).default([]),
  status: GoalProposalStatus.default("open"),
  decidedBy: Id.nullable().default(null),
  decidedAt: Iso.nullable().default(null),
  note: z.string().default(""),
  /** what accepting it made or changed (a goal or key result id) */
  resultId: Id.nullable().default(null),
  /** status folded: the open proposal it was folded into; the human's decision there is the one that counts */
  foldedInto: Id.nullable().default(null),
  createdAt: Iso,
});
export type GoalProposal = z.infer<typeof GoalProposal>;
/** GET /api/goals's shape as the web reads it (core Goals.tree): a goal with its owner, attached buildings and children. */
export interface GoalTreeNode {
  id: string; parentId: string | null; text: string; status: "active" | "retired"; ownerId: string | null; retiredNote?: string;
  owner: { goalId: string; userId: string | null; name: string };
  /** `headcount` = the building's desks (its subtree's concurrency), `inUse` = desks seated right now */
  buildings: { id: string; name: string; headcount: number; inUse: number }[];
  /**
   * GET /api/goals sends none (gr_nomgfeu5md: goals keep no open key results, and the archived ones made the body grow
   * with every grant closed): `archivedKrs` counts them, and GET /api/goals/:id lists a goal's rows when it opens.
   */
  keyResults: { id: string; text: string; howToCheck: string; status: string; due: string | null; archivedAt: string | null; buildingId?: string; goalId?: string | null; grantId: string | null; underReviewSince?: string | null; postmortemDocId?: string | null }[];
  /** the goal's archived key results, counted: `total` every one, met (verified), met unverified and missed among them */
  archivedKrs?: { total: number; met: number; unverified: number; missed: number };
  /** set on this goal (null = inherited); `funding.exploreCap` is the effective cap and the goal it comes from (null = uncapped), `funding.free` the free tokens under it */
  exploreCapTokensPerDay: number | null;
  /** the explore rule set on this goal (null = inherited); `funding.explore` is the effective one */
  explore: boolean | null;
  exploreChunkTokens: number | null;
  /** the desk total set on this goal (null = none here); `funding.desksTotal` is the one in force */
  desksTotal?: number | null;
  funding: GoalFunding;
  children: GoalTreeNode[];
}
/** A goal's funding as GET /api/goals shows it (core goals.ts `fundingAt` + free-tokens.ts). */
/** The explore rule in effect at a goal (core free-tokens.ts `exploreRuleAt`). */
export interface ExploreRule { on: boolean; onFrom: string | null; chunkTokens: number; chunkFrom: string | null }
/** One goal's grants-in-flight limit (core free-tokens.ts `grantsInFlightAt`): its desks × the town factor, and the grants open under it. */
export interface GrantsInFlightLimit { goalId: string; text: string; desks: number; limit: number; open: number }
export interface GoalFunding {
  exploreCap: { tokensPerDay: number; goalId: string } | null;
  /** the effective explore rule (docs/how-work-gets-done.md §3): on/off and the chunk, each with the goal it comes from (null = the root's default) */
  explore: ExploreRule;
  /** exploration spent today by the buildings at or under the capping goal (0 with no cap) */
  exploreSpentTodayTokens: number;
  /** the desk total in force (the smallest on the path to the root) with the goal that sets it and the desks (sum of headcounts) under that goal now; null = none */
  desksTotal?: { total: number; goalId: string; desks: number } | null;
  /**
   * Grants in flight (gr_bre43gflz9 step 3): the town's per-desk factor (null = no limit), the grants open at or under
   * this goal (proposed, countered, funded, checkpoint), and the binding limit on the path (desks × the factor, the goal
   * with the least room); limit null = no limit.
   */
  grantsInFlight?: { perDesk: number | null; open: number; limit: GrantsInFlightLimit | null };
  free: FreeTokens;
}
/**
 * Where a Town Hall item routes, as one viewer sees it (docs/goals.md "Routing", build step 4): the goal it belongs to,
 * that goal's effective owner (always a user: the root always has a captain), whether it is the viewer's ("Mine": the
 * owner is the viewer, nothing else) and whether the viewer may decide it (an admin anywhere; a goal's owner on grants
 * and goal proposals in their subtree).
 */
export interface IntrayRoute { goalId: string; /** the goal's words: a grant shows under its goal (gr_h4m0lyhb1f step 3) */ goalText?: string; ownerId: string; ownerName: string; mine: boolean; canDecide: boolean }
/**
 * One group of a digest card's "Decisions needed" (core digestDecisions; Mitchell, 1:1 mt_i50xwu4z2t: "can we do the
 * same thing for the decisions that need me?"): a heading by the kind of yes/no (Money, Go / no-go, Questions in words,
 * Already overtaken, Errands), an optional note under it, and its lines. Empty groups are left out.
 */
export interface DigestGroup { heading: string; note: string | null; lines: string[]; /** "Already overtaken": the rollups one Approve-all archives */ docIds?: string[] }
/**
 * The Secretary's latest digest card (gr_kdlogzzo5s step 3), first in the decision queue and slide 2 of the deck:
 * "Decisions needed" live at every read (core digestDecisions, grouped), the card's own "Shipped since last digest"
 * markdown (grouped under the run's theme headings), and the rollups it covers (archived ones leave the in-tray's list
 * and stay here; `pending` ones still ask a call).
 */
export interface DigestCard {
  doc: Doc;
  decisions: DigestGroup[];
  shipped: string;
  covered: { id: string; title: string; buildingId: string | null; buildingName: string; pending: boolean }[];
}
/**
 * The in-tray's "Daily digest" button for this viewer (core digestRunView; Mitchell, 1:1 mt_i50xwu4z2t): the digest
 * schedule, the run under way (null when none), and why a press would be refused now (null = it would start a run).
 */
export interface DigestRunView { scheduleId: string | null; runningId: string | null; refused: string | null }
/** The in-tray's routes keyed by item id (grant, goal proposal or report), and the viewer's default list. */
export interface IntrayRoutes { routes: Record<string, IntrayRoute>; defaultView: "mine" | "all" }

/**
 * One Bank stream (GET /api/bank/streams, goal tree step 7): an input and how it is drawn. `goalId` null = the general
 * balance (general draws are anonymous, so `lastDrawAt` is only known for an earmark or a grant's own input).
 */
export interface BankStream {
  inputId: string; label: string; userId: string; userName: string; source: "subscription" | "api-key";
  recurrence: "once" | "daily" | "weekly" | "monthly"; tokens: number;
  goalId: string | null; goalPath: string | null;
  /** adjusted output tokens it can still pay */
  balance: number;
  /** its balance covers one expected session (`expectedSessionTokens`): only then is its key picked at session start */
  coversSession: boolean;
  /** recurring and short of one session: days of income until it covers one (null = covers one now, or never accrues) */
  daysToCover: number | null;
  lastDrawAt: string | null;
  /** an earmark with no draw for 7 days: why ("below one session" or "no session in scope"); null = drawn lately, or general */
  idle: null | "below-one-session" | "no-session-in-scope";
  cancelledAt: string | null; createdAt: string;
}
/** GET /api/bank/streams: every stream, and the session size a key stream must cover to be picked (the Donate warning reads it). */
export interface BankStreams {
  /** p90 of finished work sessions over the last 7 days, adjusted output tokens (a default when there are too few) */
  expectedSessionTokens: number;
  /** how many sessions that p90 is from (0 = the default) */
  sampleSessions: number;
  /** days without a draw before an earmark's donor is told */
  idleDays: number;
  streams: BankStream[];
}

/**
 * The funder filter (docs/goals.md "Funder attribution", goal tree build step 8): one funder's week, read from session
 * rows and the Bank's inputs and credits (nothing is booked). A key donor gets the literal story (the sessions that ran on
 * their key, or on a grant they funded from their own input); a subscription donor gets the pro rata story (their share
 * of the week's subscription credits, applied to the week's sessions that ran on no donated key).
 */
export interface FunderSessionLine {
  sessionId: string; at: string; purpose: string;
  /** adjusted output tokens: the whole session (literal), or the funder's share of it (pro rata) */
  tokens: number;
  assignmentId: string | null; title: string;
  buildingId: string | null; buildingName: string | null;
  goalId: string | null; grantId: string | null; grantName: string | null;
  reportId: string | null; reportTitle: string | null;
  /** the funder's input it ran on (literal); null for a pro rata line */
  inputId: string | null;
}
export interface FunderStreamLine {
  inputId: string; label: string; source: "subscription" | "api-key"; story: "literal" | "pro-rata";
  goalId: string | null; goalPath: string | null; balance: number; cancelledAt: string | null;
  /** what it credited in the window (adjusted output tokens) */
  creditedTokens: number;
  /** literal streams: the sessions that ran on it in the window and their adjusted output tokens */
  sessions: number; tokens: number;
}
export interface FunderWeek {
  userId: string; userName: string; days: number; from: string; to: string;
  streams: FunderStreamLine[];
  literal: { tokens: number; sessions: FunderSessionLine[] };
  proRata: {
    /** the funder's subscription credits in the window ÷ everyone's (0 when either is 0) */
    share: number; yourCreditedTokens: number; poolCreditedTokens: number;
    /** the window's sessions that ran on no donated key: their count and adjusted output tokens */
    poolSessions: number; poolTokens: number;
    /** share × poolTokens */
    tokens: number;
    /** what the pooled week bought, by assignment (tokens = the funder's share), biggest first */
    byAssignment: FunderSessionLine[];
  };
  /** the goals the funder's money reached: earmarked subtrees and the goals of their literal sessions (deck and tree filter) */
  goalIds: string[];
  /** a pro rata share reaches every goal: the deck and the tree are not narrowed */
  everything: boolean;
}

/**
 * One row of a goal's Spend tab: adjusted output tokens, split by lane. A manager's own session has no lane: `managing`
 * (a manage session) or `oneOnOnes` (a manage session in a 1:1 with a human), gr_064fmkq31s; "none" = any other session with no lane recorded.
 */
export interface SpendByLane { grant: number; exploration: number; directed: number; retainer: number; managing: number; oneOnOnes: number; none: number }
/**
 * GET /api/goals/:id/spend (docs/goals.md "Spend tab", build step 4): the subtree's spend over a window, read from
 * session rows only (no Bank read or write). A session belongs to a goal by its grant: grant → the grant's goal;
 * anything else → its building's attachment.
 */
export interface GoalSpend {
  goalId: string; days: number; from: string; to: string;
  total: number; sessions: number; byLane: SpendByLane;
  /** one bucket per day (windows up to 14 days) or per week, oldest first */
  series: { start: string; tokens: number; byLane: SpendByLane }[];
  seriesUnit: "day" | "week";
  byBuilding: { id: string; name: string; tokens: number; sessions: number; byLane: SpendByLane }[];
  byGrant: { id: string; title: string; goalId: string; status: string; tokens: number; sessions: number }[];
  /** the subtree's key results marked met or missed inside the window */
  results: { id: string; text: string; status: "met" | "missed"; at: string }[];
  /** visitors at desks in the subtree's buildings now. What they spend is NOT tracked (a visitor runs on its own client; Mitchell, 1:1 mt_i50xwu4z2t: say "unknown" rather than guess or self-report), so it is in none of the figures above */
  visitors: number;
}
/**
 * GET /api/goals/:id/produced (grant gr_6kangldj4t): what a goal's whole subtree produced over a window, for a funder
 * or captain: its shipped notices, the grants that closed, the key results met or missed, and what it all cost
 * (`tokens` = GET /api/goals/:id/spend's total over the same window). Read-only.
 */
export interface GoalProduced {
  goalId: string; days: number; from: string; to: string;
  /** `keyResultsMet` includes the met-unverified ones (met on code and tests at a grant's close); `keyResultsUnverified` counts those alone */
  counts: { shipped: number; grantsClosed: number; keyResultsMet: number; keyResultsUnverified: number; keyResultsMissed: number; tokens: number };
  /** the newest shipped notices in the window, newest first (at most `limit`; `counts.shipped` counts them all) */
  shipped: { id: string; title: string; body: string; picture: string | null; buildingId: string | null; goalId: string | null; refs: string[]; createdAt: string }[];
  /** grants closed in the window, newest first: spent (adjusted tokens) against the ceiling they were funded at */
  grants: { id: string; title: string; goalId: string | null; buildingId: string; outcome: string | null; closedAt: string; spentTokens: number; grantTokens: number | null }[];
  /** the subtree's key results judged in the window (met, met unverified, missed), oldest first */
  keyResults: { id: string; text: string; status: "met" | "met-unverified" | "missed"; at: string }[];
}
/** One card of the kanban (docs/goals.md "Kanban: the queue as a board", build step 6): an assignment on a building's board. */
export interface QueueCard {
  id: string; title: string; lane: string; grantId: string | null;
  agentId: string; agentName: string; status: string; createdAt: string; updatedAt: string;
  /** Held: why the scheduler isn't starting it ("waits for a redeploy with 02f1bbe", "grant at checkpoint") */
  heldReason: string | null;
  /** Running: its live session's adjusted output tokens so far */
  tokens: number | null;
  /** Done: its report */
  reportId: string | null;
}
/** One building's board: four columns, and its desks (the WIP limit: `headcount`). */
export interface QueueLane {
  buildingId: string; buildingName: string; desks: number;
  /** why the explore tick would not start an explorer here now (core explore.ts `exploreBlock`, the backoff's wait included); null = it may start one */
  exploreBlock: string | null;
  queued: QueueCard[]; held: QueueCard[]; running: QueueCard[]; done: QueueCard[];
}
/** GET /api/buildings/:id/queue (one lane) and GET /api/goals/:id/queue (a lane per building attached in the subtree): read-only. */
export interface QueueBoard { lanes: QueueLane[]; at: string }
const Due = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "a date YYYY-MM-DD");
/** POST /api/goals: a child goal (`goals.edit` on the parent). */
export const CreateGoalInput = z.object({
  parentId: Id, text: z.string().trim().min(1).max(300), sourceDocIds: z.array(Id).default([]), position: z.number().int().optional(),
});
export type CreateGoalInput = z.input<typeof CreateGoalInput>;
/**
 * PATCH /api/goals/:id: words, order, parent (a move) or owner (a user id; null = inherit); the funding the buildings
 * under it inherit: `exploreCapTokensPerDay` (a human funder with goals.edit there; null = inherit, none = uncapped).
 */
export const UpdateGoalInput = z.object({
  text: z.string().trim().min(1).max(300).optional(), position: z.number().int().optional(), parentId: Id.optional(),
  ownerId: Id.nullable().optional(), sourceDocIds: z.array(Id).optional(),
  exploreCapTokensPerDay: z.number().int().nonnegative().nullable().optional(),
  explore: z.boolean().nullable().optional(),
  exploreChunkTokens: z.number().int().min(10_000).max(2_000_000).nullable().optional(),
  /** desks per subtree (null = none here): a captain can tighten the total in force above but never exceed it */
  desksTotal: z.number().int().nonnegative().max(1000).nullable().optional(),
});
export type UpdateGoalInput = z.input<typeof UpdateGoalInput>;
/** POST /api/goals/:id/retire: open key results and attached buildings under it move to `moveTo` (a sibling); without one it is refused while any remain. */
export const RetireGoalInput = z.object({ moveTo: Id.optional(), note: z.string().max(2000).default("") });
export type RetireGoalInput = z.input<typeof RetireGoalInput>;
/** POST /api/goals/:id/key-results: a dated key result under the goal (`goals.edit` there). */
export const CreateTreeKeyResultInput = z.object({
  text: z.string().trim().min(1).max(300), howToCheck: z.string().trim().min(1).max(300), due: Due,
  buildingId: Id.optional(), sourceDocIds: z.array(Id).default([]),
});
export type CreateTreeKeyResultInput = z.input<typeof CreateTreeKeyResultInput>;
/** POST /api/goal-proposals (`propose_goal`). */
export const ProposeGoalInput = z.object({
  action: GoalProposalAction, targetId: Id.optional(), parentId: Id.optional(),
  text: z.string().trim().min(1).max(300).optional(), howToCheck: z.string().trim().min(1).max(300).optional(), due: Due.optional(),
  why: z.string().trim().min(1).max(2000), sourceDocIds: z.array(Id).default([]), buildingId: Id.optional(),
  /** a "Change this goal" (gc_…) the proposal answers: shown at its planning meeting */
  reorgId: Id.optional(),
});
export type ProposeGoalInput = z.input<typeof ProposeGoalInput>;
/** "Change this goal" (the reorg, docs/goals.md, build step 5): X → Y on a goal, prep reports from the buildings under it, then a planning meeting. */
export const GoalChangeStatus = z.enum(["prep", "meeting", "decided"]);
export const GoalChange = z.object({
  id: Id,
  goalId: Id,
  fromText: z.string(),
  toText: z.string().min(1).max(300),
  why: z.string().default(""),
  /** createdAt + 24 h: the planning meeting opens then if a prep report is still missing */
  meetingDeadline: Iso,
  meetingId: Id.nullable().default(null),
  /** the human's note ("Change this goal: X → Y"): the human source of the prep assignments */
  sourceDocId: Id.nullable().default(null),
  status: GoalChangeStatus.default("prep"),
  createdBy: Id.nullable().default(null),
  createdAt: Iso,
  decidedAt: Iso.nullable().default(null),
});
export type GoalChange = z.infer<typeof GoalChange>;
/** GET /api/goal-changes: a change with its prep (one row per building under the goal) and its meeting's phase. */
export interface GoalChangeView extends GoalChange {
  createdByName: string;
  prep: { buildingId: string; buildingName: string; assignmentId: string | null; reportId: string | null; status: "waiting" | "in" | "no-manager" }[];
  meetingPhase: string | null;
  underReview: string[];
  proposals: string[];
}
/** POST /api/goals/:id/change: the goal's new words and why (an admin or the goal's owner). */
export const ChangeGoalInput = z.object({ toText: z.string().trim().min(1).max(300), why: z.string().trim().min(1).max(2000) });
export type ChangeGoalInput = z.input<typeof ChangeGoalInput>;
/** POST /api/key-results/:id/review: a human decides an under-review key result (keep it, move it to another goal, or archive it as missed). */
export const ReviewKeyResultInput = z.object({ action: z.enum(["keep", "move", "archive"]), goalId: Id.optional(), note: z.string().max(2000).default("") });
export type ReviewKeyResultInput = z.input<typeof ReviewKeyResultInput>;
/** POST /api/goal-proposals/:id/decide: accept (optionally with edited words) or cut (the note goes back to the proposer). */
export const DecideGoalProposalInput = z.object({
  action: z.enum(["accept", "cut"]), note: z.string().max(2000).default(""),
  text: z.string().trim().min(1).max(300).optional(), howToCheck: z.string().trim().min(1).max(300).optional(), due: Due.optional(),
});
export type DecideGoalProposalInput = z.input<typeof DecideGoalProposalInput>;
/** The town KPIs (docs/goal-directed-budgets.md "KPIs"). */
export const KpiKey = z.enum(["fund", "join", "trust"]);
export type KpiKey = z.infer<typeof KpiKey>;
/** A standing town indicator (never met or missed); its value is computed live from town data. */
export const Kpi = z.object({
  id: Id,
  scope: z.literal("town").default("town"),
  key: KpiKey,
  name: z.string(),
  measure: z.string(),
  position: z.number().int(),
});
export type Kpi = z.infer<typeof Kpi>;
/**
 * A grant as the API returns it: its key results (`keyResults`, in order; `keyResult` = the first, null if none) and derived spend. `spentTokens` is
 * adjusted output tokens (Bank step 3), like `askTokens` and `grantTokens`; `spentCounts` is the five counters behind it.
 */
/** A key result at a checkpoint, in one word: claimed (or met) = shipped, open / missed = not shipped. */
export type KrVerdict = "shipped" | "not";
export function krVerdict(status: KeyResultStatus): KrVerdict {
  return status === "claimed" || status === "met" || status === "met-unverified" ? "shipped" : "not";
}
const VERDICT_MARK: Record<KrVerdict, string> = { shipped: "✓ shipped", not: "✗ not shipped" };
/**
 * What a checkpoint shows a human (Mitchell 1:1 mt_7b4zc7yja3): per key result shipped / not / partly with the manager's
 * note, spent vs granted, what a top-up buys, and the Shipped titles of the checkpoint report. On a proposal it is the
 * evidence of the same building's earlier grant on the same goal that stopped at a checkpoint (the work it re-asks for).
 */
export const CheckpointEvidence = z.object({
  grantId: Id,
  objective: z.string(),
  /** per key result: its status, the latest note and who set it (`by`: a name; null while nobody did) */
  keyResults: z.array(z.object({ id: Id, text: z.string(), status: KeyResultStatus, verdict: z.enum(["shipped", "not"]), note: z.string(), by: z.string().nullable().default(null) })),
  spentTokens: z.number().int().nonnegative(),
  grantTokens: z.number().int().nonnegative(),
  topUpTokens: z.number().int().positive().nullable(),
  whatTopUpBuys: z.string(),
  reportId: Id.nullable(),
  shipped: z.array(z.string()),
  /** the grant's own reports (its sessions' reports), oldest first (grant C, gr_95svkzi4l6) */
  reports: z.array(z.object({ id: Id, title: z.string(), authorName: z.string(), verdict: z.string().nullable(), at: Iso })).default([]),
  /** whether any key result's status was set by an agent (a fork's submit_report): false → "No evidence filed by the forks" */
  filed: z.boolean().default(false),
});
export type CheckpointEvidence = z.infer<typeof CheckpointEvidence>;
/** "✓ shipped: <note> (Pix 2)" for one key result (the note, else its text; who set it when someone did). */
export const evidenceKrLine = (k: CheckpointEvidence["keyResults"][number]) => `${VERDICT_MARK[k.verdict]}: ${(k.note || k.text).replace(/\s+/g, " ").trim()}${k.by && k.note ? ` (${k.by})` : ""}`;
/** The checkpoint card's line when no fork filed key-result evidence (grant C). */
export const NO_FORK_EVIDENCE = "No evidence filed by the forks";
/** One key result's evidence a grant-lane fork files with `submit_report` (grant C, gr_95svkzi4l6): status at most claimed. */
export const ReportKrEvidence = z.object({
  id: Id.describe("a key result of your session's grant"),
  status: z.enum(["open", "claimed"]).describe("open or claimed: only a human (or close_grant) marks met or missed; say how far along open work is in the report's words"),
  evidence: z.string().trim().min(1).max(2000).describe("where a human checks it: what shipped (a PR, a commit, a doc id, a live URL) or what did not"),
});
export type ReportKrEvidence = z.infer<typeof ReportKrEvidence>;
/** A grant-lane report's top-up line: what `tokens` more would deliver. */
export const ReportTopUp = z.object({
  tokens: z.number().int().positive().describe("how many more tokens"),
  buys: z.string().trim().min(1).max(1000).describe("what they would deliver: which key results they finish, what a human would then see"),
});
export type ReportTopUp = z.infer<typeof ReportTopUp>;
/** "A top-up of 200,000 buys: …", or "A top-up: not stated" on a checkpoint filed before the line existed. */
export const topUpLine = (e: Pick<CheckpointEvidence, "topUpTokens" | "whatTopUpBuys">) =>
  e.topUpTokens && e.whatTopUpBuys.trim() ? `A top-up of ${e.topUpTokens.toLocaleString("en-US")} tokens buys: ${e.whatTopUpBuys.replace(/\s+/g, " ").trim()}` : "A top-up: not stated";


// ---------- asks (docs/legible-delegation.md §4, build step 1) ----------
/**
 * What the human does: money (fund / counter / reject, continue / adjust / cut, approve a retainer), click (an action
 * only a human may take), credential (issue or scope a token or key), meeting (a 1:1 the manager wants), policy (keep
 * or change a rule the manager applied).
 */
/**
 * `do` (1:1 mt_msnjkpgwdb decisions 16-17): a real-world act only a human can carry out (`request_human`). It is the
 * kind to avoid: it takes the human out of the queue. Its branches are Done (with the report back) and Decline.
 */
export const AskType = z.enum(["money", "click", "credential", "meeting", "policy", "do"]);
export type AskType = z.infer<typeof AskType>;
/** open (waits for a human), decided (a human answered it), retired (its target's deciding event fired), folded (into another ask on the same target), deferred (parked behind an event). */
export const AskStatus = z.enum(["open", "decided", "retired", "folded", "deferred"]);
export type AskStatus = z.infer<typeof AskStatus>;
/** What an ask is about: dedupe and retire key on (targetKind, targetId). */
export const AskTargetKind = z.enum(["grant", "request", "captain", "access", "retainer", "keyResult", "rule", "meeting", "goalProposal", "goal"]);
export type AskTargetKind = z.infer<typeof AskTargetKind>;
/** One branch of the decision, as a button label; `action` names the verb it maps to (fund, cut, approve…), when one does. */
export const AskBranch = z.object({ label: z.string().trim().min(1).max(80), action: z.string().max(40).optional() });
export type AskBranch = z.infer<typeof AskBranch>;
/**
 * POST /api/asks/:id/decide: a human presses a branch (`decision`: its label, or their own words). The server resolves
 * the branch's act (ask-acts.ts `branchAct`) and does it on the target, with the fields its form asked for: `tokens` (a
 * grant's fund, counter or new ceiling), `tokensPerRun` and `until` (a retainer's counter), `words` (a goal proposal's
 * new words), `note` (their words beside the label; required for a request's Done or Decline).
 */
export const DecideAskInput = z.object({
  decision: z.string().trim().min(1).max(2000),
  note: z.string().trim().max(2000).optional(),
  tokens: z.number().int().positive().optional(),
  tokensPerRun: z.number().int().positive().optional(),
  until: Iso.optional(),
  words: z.string().trim().min(1).max(300).optional(),
  deckSlide: z.number().int().positive().optional(),
  meetingId: Id.optional(),
});
export type DecideAskInput = z.input<typeof DecideAskInput>;
/** A load-bearing claim and how to check it (§5); `result` is the last check's outcome (step 4 runs the mechanical ones). */
export const AskClaim = z.object({
  text: z.string().trim().min(1).max(400),
  check: z.object({ kind: z.enum(["pr", "url", "api", "kr", "manual"]), ref: z.string().max(400).optional() }),
  result: z.object({ ok: z.boolean(), at: Iso, note: z.string().max(400).optional() }).optional(),
});
export type AskClaim = z.infer<typeof AskClaim>;
export const AskHistoryEntry = z.object({
  at: Iso, action: z.enum(["create", "fold", "retire", "decide", "defer", /* the Secretary rewrote the card from its thread */ "rewritten", /* a deferred ask's wait ended: open again */ "reopen", /* step 3: the card failed its contract or lint */ "lint", /* migration 105: the town rewrote its clipped card from the target */ "retitled", /* a prose ask read as money only because its line named a grant: retyped a click */ "retyped", /* its manager took it back with a note (1:1 mt_dwsxo7oms8) */ "withdraw"]), by: z.string(), note: z.string().default(""),
});
export type AskHistoryEntry = z.infer<typeof AskHistoryEntry>;
/**
 * An ask: something only a human can do, stored and typed, never parsed from prose after the fact. Created in code where
 * its source is created (a grant proposed or held, a retainer asked, an outbox request, a captain or access request, a
 * rollup's typed `asks`), one per need (a second card on a need with a live card is refused, naming it), retired by the
 * event that decides its target, and decided only by a human. `targetKind`/`targetId` are null for a question in words.
 */
export const Ask = z.object({
  id: Id,
  type: AskType,
  targetKind: AskTargetKind.nullable().default(null),
  targetId: z.string().nullable().default(null),
  buildingId: Id.nullable().default(null),
  /** the record it came from: a rollup or request doc, a grant, a schedule, a captain or access request */
  sourceDocId: z.string().nullable().default(null),
  /**
   * The entry on a job's thread that raised it (migration 115; plan dc_uwx045472m step 6): an ask is a snapshot of that
   * thread. Its facts come from the job's object, its words from that entry or the Secretary. Null on asks filed before.
   */
  sourceEntryId: z.string().nullable().default(null),
  /** the thread's length (its last entry's seq) when the card was last written: a thread longer than this has moved under the card */
  renderedSeq: z.number().int().nullable().default(null),
  title: z.string(),
  body: z.string().default(""),
  branches: z.array(AskBranch).default([]),
  recommendation: z.string().default(""),
  claims: z.array(AskClaim).default([]),
  status: AskStatus.default("open"),
  decidedBy: z.string().nullable().default(null),
  decidedAt: Iso.nullable().default(null),
  decision: z.string().nullable().default(null),
  /** the event text that retired it */
  retiredBy: z.string().nullable().default(null),
  /** the ask it was folded into (status folded: the Secretary's `rank` fold, 1:1 mt_dwsxo7oms8 decision 2 point 4) */
  foldedInto: Id.nullable().default(null),
  /** the event or id it waits behind */
  deferredUntil: z.string().nullable().default(null),
  // no `sources` list (1:1 mt_dwsxo7oms8 decision 2 point 3): the thread is the list. Migration 097's column stays, unwritten.
  createdAt: Iso,
  updatedAt: Iso,
  history: z.array(AskHistoryEntry).default([]),
  /** free tags; "lint-failed" is legacy (the three-tries linter, removed by 1:1 mt_ewxnhs90cq decision 5): style warnings are "lint" history entries now */
  tags: z.array(z.string()).default([]),
  /** legible delegation step 5: the Secretary's order over the open asks (1 = first; null = unranked) */
  rank: z.number().int().positive().nullable().default(null),
  /** legible delegation step 9: the Planner's machine-readable table change on a rule ask (deciding "Adopt" applies it); null on every other ask */
  proposal: CalibrationProposal.nullable().default(null),
});
export type Ask = z.infer<typeof Ask>;
/**
 * One card a manager files (`ask`, `review` with `ask`): the server stores it, dedupes it by target and
 * retires it on the target's event. Money asks name their grant or retainer (targetId) and fold into that item's own ask.
 */
export const AskCardInput = z.object({
  type: AskType,
  targetKind: AskTargetKind.optional().describe("what targetId is; inferred from its prefix when left out (gr_ grant, sc_ retainer, dc_ request, cr_ captain, ar_ access, kr_ keyResult, mt_ meeting, gp_ goalProposal, gl_ goal)"),
  targetId: z.string().trim().min(1).optional().describe("the grant, retainer, request, key result, rule or meeting it is about; required for money"),
  title: z.string().trim().min(1).max(160).describe("the ask in one line"),
  body: z.string().max(4000).default("").describe("the context the human needs to decide, in plain sentences"),
  branches: z.array(AskBranch).min(1).max(5).describe("the choices, as button labels (e.g. Continue, Cut); each branch's action is what its button does on the target, done by the server: grant fund/counter/reject/adjust/cut, retainer approve/counter/reject, captain accept/decline, access grant/decline, request done/decline, goal (gl_) desks:<n>/desks:none, keyResult met/missed, no target redeploy; keep = changes nothing. A click ask whose buttons cannot act is refused: file it as a do ask (request_human)"),
  recommendation: z.string().max(400).default("").describe("which branch you recommend and why, in a line"),
  claims: z.array(AskClaim.omit({ result: true })).max(3).optional().describe("the 1-2 load-bearing claims, each with how to check it"),
});
export type AskCardInput = z.infer<typeof AskCardInput>;
/** Where one step of a funded grant's plan stands: its latest assignment (a parked step's continuation keeps the step). */
/**
 * A step's latest assignment (`grantStep`), and (gr_3na7vdmd52, kr_5j25451emh) what the step spent so far over all its
 * assignments (parked continuations included), in adjusted tokens, and its price from the size table today (null: an
 * unsized step, planned before sizes). Both optional: an older server sends neither.
 */
export const GrantStepState = z.object({
  assignmentId: Id, status: AssignmentStatus, reportId: Id.nullable(), spentTokens: z.number().nonnegative().optional(), priceTokens: z.number().int().nonnegative().nullable().optional(),
  /** who runs its latest assignment, and their name (gr_3puhm1vleo, kr_tf088fjzd9: a running step names its agent) */
  agentId: Id.optional(), agentName: z.string().optional(),
  /** when the step's first session started (over all its assignments); null before any ran */
  startedAt: Iso.nullable().optional(),
});
export type GrantStepState = z.infer<typeof GrantStepState>;
/** A step's state in plain words: "queued", "running", "done", "cancelled"; "" while none was queued. */
export function grantStepWord(s: GrantStepState | null | undefined): string {
  return !s ? "" : s.status === "pending" ? "queued" : s.status === "active" ? "running" : s.status;
}
/** A grant's steps as numbered markdown lines ("1. <title> · done"); "" when the grant has none. */
export function grantStepLines(g: Pick<GrantView, "steps" | "stepStates">): string {
  return g.steps.map((st, i) => { const w = grantStepWord(g.stepStates?.[i]); return `${i + 1}. ${st.title}${w ? ` · ${w}` : ""}`; }).join("\n");
}
export const GrantView = Grant.extend({
  keyResults: z.array(KeyResult).default([]), spentTokens: z.number().int().nonnegative(), spentCounts: TokenCounts.optional(),
  fundedByName: z.string().nullable().optional(), fundedWithLabel: z.string().nullable().optional(),
  /** a funded grant's hold point (spent ≥ it → checkpoint): its ceiling, grantTokens (docs/legible-delegation.md §7.3); null otherwise */
  holdAtTokens: z.number().int().nonnegative().nullable().optional(),
  /** a checkpoint grant's evidence, or a proposal's earlier stopped grant's (null: none) */
  evidence: CheckpointEvidence.nullable().optional(),
  /** one entry per `steps` item: its latest assignment (`Assignment.grantStep`), null while none was queued (grant B gr_b5fyqibfx2) */
  stepStates: z.array(GrantStepState.nullable()).optional(),
  /**
   * What it shipped (gr_hwxc1lwi2e, kr_nidvt8pxfr): its `shipped` notices (filed at close_grant), oldest first: the title,
   * where to look (`body`), the picture (an mf_ media id or a src; null: none) and when. Optional: an older server sends none.
   */
  shipped: z.array(z.object({ title: z.string(), body: z.string(), picture: z.string().nullable(), at: Iso })).optional(),
});
export type GrantView = z.infer<typeof GrantView>;

/** What a human's stop of a grant did (gr_8i952perny), read off its history: who, when, why, and once it closed, spent vs granted and where the rest went. */
export interface GrantStop { byId: string; at: string; reason: string; closed: boolean; spentTokens: number; grantTokens: number; unspentTokens: number; returnedTo: "pool" | "input" }
/** The grant's stop (its last "stop" history entry), or null when no human stopped it (a withdrawn proposal is not a stop). */
export function grantStopOf(g: Pick<GrantView, "history" | "status" | "spentTokens" | "grantTokens" | "fundedWith">): GrantStop | null {
  const e = [...g.history].reverse().find((h) => h.action === "stop");
  if (!e) return null;
  const grantTokens = g.grantTokens ?? 0;
  return { byId: e.byId, at: e.at, reason: e.note, closed: g.status === "closed", spentTokens: g.spentTokens, grantTokens, unspentTokens: Math.max(0, grantTokens - g.spentTokens), returnedTo: g.fundedWith ? "input" : "pool" };
}

// ---------- sessions (a resident's work session) ----------
export const SessionStatus = z.enum(["running", "done", "error", "interrupted"]);
export const Session = z.object({
  id: Id,
  agentId: Id,
  assignmentId: Id.nullable(),
  meetingId: Id.nullable().default(null),
  purpose: z.enum(["work", "manage", "review", "facilitate", "summary", "meeting-reply", "naming", "estimate", "guide"]),
  /** where the session runs: in-process on the host, or inside the agent's desk container */
  backend: z.enum(["host", "docker"]).default("host"),
  status: SessionStatus,
  model: z.string(),
  sdkSessionId: z.string().nullable().default(null),
  /** the five counters (Bank grant step 1); `tokens` is their sum, derived by the database */
  ...TOKEN_COUNTS_SHAPE,
  tokens: z.number().int().default(0),
  /** the five counters per model id, when the session reported them (Bank step 2 prices each model at its own list price) */
  byModel: z.record(z.string(), TokenCounts).nullish(),
  costUsd: z.number().default(0),
  turns: z.number().int().default(0),
  reportId: Id.nullable().default(null),
  error: z.string().nullable().default(null),
  startedAt: Iso,
  endedAt: Iso.nullable().default(null),
  /** how the session was paid for: the credential the Bank handed out at start (exactly one per session; a cap death makes the *next* session pick differently) */
  funding: AllocationAuth.nullish(),
  /**
   * The Bank input whose credential the session ran on (migration 062; post-mortem 2026-10-30): the subscription input
   * for a token, the api-key input for its key; null for a donor's key (`users.apiKey`) or a session from before 062.
   */
  credentialInputId: Id.nullish(),
  /**
   * The model whose output tokens the Bank books this session in (migration 076; 1:1 mt_cyd2t5ioob decision 1): Opus 5.5
   * for every session since. NULL = a session from before 076, booked in its own model's output tokens.
   */
  bankModel: z.string().nullish(),
  /** goal-directed budgets: the spend lane, copied from the assignment at start (null = before lanes existed) */
  lane: SpendLane.nullish(),
  /** the grant this session's tokens count against (a grant's spend is the sum over its sessions) */
  grantId: Id.nullish(),
  /** wakes: the human behind the session, from its assignment or its meeting (null = none) */
  origin: Origin.nullish(),
  /**
   * Desk session performance (gr_uhh6u39vv9 step 1): wall-clock ms; CPU (user+nice+system) and steal ms from the desk
   * Machine's /proc/stat. A host session gets wallMs only (endedAt − startedAt); null = not measured (older sessions).
   */
  wallMs: z.number().int().nullish(),
  cpuMs: z.number().int().nullish(),
  stealMs: z.number().int().nullish(),
  /**
   * The desk Machine size the session ran on (gr_uhh6u39vv9 step 3, migration 060): Fly's guest as the runtime set it
   * at session start (performance 1 × 2048 normally, shared 2 × 2048 once the day's desk bill is over the cap).
   * null = a host session, a docker desk, or a session from before 060 (those ran on shared 2 × 2048).
   */
  cpuKind: z.enum(["shared", "performance"]).nullish(),
  cpus: z.number().int().nullish(),
  memoryMb: z.number().int().nullish(),
});
export type Session = z.infer<typeof Session>;
/** A session as the API serves it: with `adjustedOutputTokens` (Bank step 2), derived on read, never stored. */
export type SessionView = Session & { adjustedOutputTokens: number };

/** A human's message for an agent whose session runs outside the server process (queued; the desk polls). */
export const Interrupt = z.object({
  id: Id,
  agentId: Id,
  sessionId: Id.nullable().default(null),
  text: z.string(),
  from: z.string(),
  /** abort the current turn and deliver at once, instead of waiting for the next turn boundary */
  now: z.boolean().default(false),
  createdAt: Iso,
  deliveredAt: Iso.nullable().default(null),
});
export type Interrupt = z.infer<typeof Interrupt>;

// ---------- events (append-only activity log) ----------
export const EventType = z.enum([
  "agent.created", "agent.moved", "agent.status", "agent.activity", "agent.said", "agent.told",
  "agent.tool", "agent.thought", "agent.banned", "agent.retired", "agent.forked", "agent.mentioned",
  "doc.created", "doc.updated", "doc.state", "doc.decision",
  "entry.created", // an entry with no doc landed on a job's thread (core jobs.ts appendEntry): a dead session, a human's decision or words
  "assignment.created", "assignment.status", "assignment.delegated", "schedule.created", "schedule.fired", "schedule.skipped", "schedule.edited", "schedule.ended", "retainer.asked", "retainer.decided", "retainer.released",
  "exploration.reserved", "exploration.started", "exploration.proposed", "exploration.closed", "exploration.journaled",
  "meeting.created", "meeting.phase", "meeting.utterance", "meeting.decisions", "meeting.slide",
  "session.started", "session.ended",
  "pr.merged", // merge when green (core waits.ts closeMerged, gr_rlt0ctnhqk)
  "building.created", "building.updated", "building.layout", "town.plan", "allocation.created", "budget.exhausted", "bank.input", "bank.fee", "bank.credited", "bank.debited", "bank.converted", "bank.pruned", "bank.share", "bank.pool", "bank.drift", "bank.mix", "bank.cap", "bank.hold", "bank.limit",
  "ask.created", "ask.folded", "ask.retired", "ask.decided", "ask.deferred", "ask.reopened", "ask.refused", "ask.checked",
  "notice.filed", "ask.ranked", "policy.added", // legible delegation step 5 (core notices.ts, secretary.ts)
  "kr.verified", "calibration.adopted", // legible delegation steps 9-10 (core ask-checks.ts, planner.ts)
  "client.error.new", // a browser error kind seen for the first time (core client-errors.ts, gr_cyqzweu6ed)
  "server.error.new", // a server error kind seen for the first time (core client-errors.ts reportServerError, gr_v3vnp2goqj)
  "live.checked", // a deploy wait's live checks passed (core waits.ts, gr_qg42b4guky)
  "grant.created", "grant.updated", "grant.proposed", "grant.countered", "grant.funded", "grant.rejected", "grant.checkpoint", "grant.forecast", "grant.top-up-needed", "grant.step-held", "grant.closed", "grant.decided-via", "kr.updated", "kr.created", "kr.deleted", "objective.created", "objective.updated", "objective.deleted", "building.blocked",
  "goal.created", "goal.edited", "goal.moved", "goal.retired", "goal.owned", "goal.attached", "goal.proposal", "goal.changed", "kr.archived", "kr.under-review",
  "skill.used", "skill.pinned", "skill.unpinned",
  "secret.set", "secret.deleted", "secret.granted",
  "export.done", "town.publish-set", "town.publish-cleared", "system",
  /** the in-process monitor (packages/server/src/monitor.ts): an alert raised, re-sent, cleared, a test, or a gap in samples */
  "alert",
]);
export const Event = z.object({
  id: z.number().int(),
  ts: Iso,
  type: EventType,
  agentId: Id.nullable().default(null),
  buildingId: Id.nullable().default(null),
  /** short human-readable line, shown in activity feeds and bubbles */
  text: z.string(),
  payload: z.record(z.string(), z.unknown()).default({}),
});
export type Event = z.infer<typeof Event>;

/** One key result of a grant proposal: dated and checkable (a line with no date is a check on the work, as testing plans were). */
export const GrantKeyResultInput = z.object({
  text: z.string().trim().min(1).max(300).describe("a concrete thing in the live town"),
  howToCheck: z.string().trim().min(1).max(300).describe("where a human looks and what they'd see"),
  due: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("the date it is due, YYYY-MM-DD"),
});
export type GrantKeyResultInput = z.input<typeof GrantKeyResultInput>;
/** POST /api/buildings/:id/grants: a draft proposal (the manager), filed against a goal, carrying its own key results. */
export const CreateGrantInput = z.object({
  goalId: Id.optional().describe("the goal it is filed against: your building's goal or one under it (default your building's goal)"),
  keyResults: z.array(GrantKeyResultInput).min(1).max(5).describe("its 1-5 key results: what a human checks in the live town to call the work done, each with how to check and a due date"),
  steps: z.array(GrantStepInput).min(1).max(5).describe("its 1-5 steps in order, each one session's worth with its size (S, M or L): funding queues step 1 on the building queue (a fork runs it), and each step's report queues the next (a pivot verdict stops the chain for your review)"),
  title: GrantTitle.optional(),
  objective: z.string().trim().min(1).max(300),
  approach: z.string().trim().max(2000).default("").describe("how: the approach the plan takes"),
  stopCondition: z.string().trim().min(1).max(500),
  askTokens: z.number().int().positive().optional().describe("ignored: the ask is computed, the sum of the steps' sizes from the collective's table"),
  findingsDocIds: z.array(Id).default([]),
  picture: z.string().trim().regex(/^mf_[a-z0-9]+$/, "an uploaded media id (mf_…)").optional().describe("optional: an uploaded picture (mf_…) of what the work would show; the review deck's proposal slide shows it"),
  whatYoudSee: z.string().trim().max(300).optional().describe("optional: one line on where a human would see the result in the live town and what they'd see; the review deck's proposal slide shows it"),
  continues: Id.optional().describe("optional: the earlier grant of your building (gr_...) this proposal continues, e.g. one cut or stopped at its checkpoint; its card and deck slide then show that grant's checkpoint evidence. Leave it out for new work"),
});
/** POST /api/buildings/:id/key-results: a key result on the building goal (humans with `building.manage`). */
export const CreateKeyResultInput = z.object({
  text: z.string().trim().min(1).max(300), howToCheck: z.string().trim().min(1).max(300),
  sourceDocIds: z.array(Id).max(10).default([]).describe("the meeting notes or reports it comes from"),
  due: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("the date it is due (YYYY-MM-DD)"),
});
export type CreateKeyResultInput = z.input<typeof CreateKeyResultInput>;
export type CreateGrantInput = z.input<typeof CreateGrantInput>;
/** POST /api/buildings/:id/grants as a request: a title is required going forward (core's `create` derives one for older callers). */
export const CreateGrantRequest = CreateGrantInput.extend({ title: GrantTitle });

// ---------- verbs (MCP tools) ----------
/** Inputs for every verb. The MCP server derives tool schemas from these. */
export const VerbInputs = {
  look: z.object({}),
  town: z.object({ query: z.string().trim().max(100).optional().describe("only buildings whose name or id, or whose manager's name or id, contains this (case-insensitive)") }),
  go: z.object({ to: z.string().describe("A place id (e.g. 'library', 'desk:<agentId>', 'door:<buildingId>', 'meeting-room:<buildingId>') or an agent id to walk to") }),
  say: z.object({ text: z.string().max(2000).describe("Heard by everyone within 3 tiles") }),
  tell: z.object({ to: Id.describe("agent id, or a building id to reach that building's manager (`town` lists them)"), text: z.string().max(4000) }),
  inbox: z.object({ markRead: z.boolean().default(true) }),
  board: z.object({ buildingId: Id.optional().describe("defaults to your building"), limit: z.number().int().positive().max(50).default(20) }),
  search: z.object({ query: z.string(), type: DocType.optional(), state: DocState.optional(), buildingId: Id.optional(), limit: z.number().int().positive().max(50).default(10) }),
  read: z.object({ id: Id, file: z.string().optional().describe("skills: the path of one bundled file to read (from the skill's file list)") }),
  write: z.object({
    id: Id.optional().describe("update an existing doc you authored (a wiki page can also be found by its title; ignored for type 'log')"),
    type: DocType.default("note").describe("'wiki' creates or rewrites your private page on the topic in `title` (your memory: shown to you at the start of every session); 'log' appends `body` as one dated line to your private log; 'deck' is slides: split on lines `---`, the first slide's `#` heading is the title, an optional last line `Notes: …` per slide is presenter-only; 'page' is a full HTML page (inline <script> and <style> allowed): it opens in a sandboxed iframe with no network and no access to the town, the town's CSS colour/font variables (--bg, --ink, --accent, --font…) are set on its :root; 'plugin' is a town object residents make (skill make-a-town-plugin): a frontmatter manifest (name, description, scopes, docType, tag) then a full HTML page; state 'building' installs it on your building's back wall, a rewrite updates it (the old version kept), state 'draft' takes it down"),
    title: z.string(),
    body: z.string(),
    state: z.enum(["draft", "building"]).default("draft").describe("'building' publishes it: type 'fyi' goes on the building's board, anything else is filed in its filing cabinet"),
    provenance: Provenance.optional(),
    tags: z.array(z.string()).optional(),
    topicOf: Id.optional().describe("type 'wiki' only: a building-owned topic page of this building (your building id) instead of a private page: published there, rewritten by its manager and the manager's forks (found by title within the building), every rewrite kept as a revision"),
    buildingId: Id.optional().describe("type 'fyi' only: the board to post to (default your building); \"town-hall\" posts a town-wide FYI that shows on every building's board (town admins and managers only)"),
    files: z.array(SkillFileInput).max(SKILL_LIMITS.files).optional().describe("type 'skill' only: bundled files (scripts, references) stored in the skill's folder; when given, replaces the skill's whole file set"),
  }),
  skills: z.object({ query: z.string().optional().describe("filter by words in the name or description"), limit: z.number().int().positive().max(100).default(30) }),
  pin: PinInput.extend({
    docId: Id.optional().describe("the doc to pin: a skill, a topic page, a library or Town Hall doc"),
    skillId: Id.optional().describe("old name for docId, kept for one release"),
    remove: z.boolean().default(false).describe("unpin instead"),
  }),
  submit_report: z.object({
    title: z.string(),
    body: z.string().describe("Markdown with sections: Summary, What I did, Findings, Proposal for next session (or Post-mortem), For others, Questions for humans"),
    verdict: Verdict,
    provenance: Provenance.optional(),
    resumeWhen: WaitFor.optional().describe("Park the work instead of ending it: when this holds (a redeploy with your commit, a colleague's assignment finishing, a decision on a report, your PR's CI checks finishing, a time), your continuation starts by itself. Your PR is done: {pr: N, merge: true} (the town merges it when its checks pass and closes your work with no new session; red checks, a conflict or a refused merge resume you with the reason). {pr: N} alone resumes you when its checks pass or fail, for a PR that must not merge yet. Never an {after} guess for CI. Your last work only checks the live town after your deploy: {deploy: sha, checks: [{kind: \"api\", ref: \"GET <path> <json-pointer> [expected]\"} or {kind: \"url\", ref, status?, contains?}], verifies: [your grant's key results]} (the town runs the checks once it is live; all pass = your work closes with no new session and those key results turn met; a failing one resumes you with what it expected and what the live town returned). Use when you can't finish because you're waiting on something; at most 3 times in a row, and it's dropped if unmet after 24 h."),
    next: z.string().optional().describe("With resumeWhen: one line saying what you'll do when it resumes (the continuation's title)"),
    keyResults: z.array(ReportKrEvidence).min(1).max(5).optional().describe("lane grant only, your session's own grant: the key results your work moved, each with its status (open or claimed) and the evidence a human checks; the held grant's checkpoint card shows them"),
    topUp: ReportTopUp.optional().describe("lane grant only, your session's own grant: what a top-up of `tokens` more would deliver (the latest one filed shows on the checkpoint card)"),
    left: z.string().max(1000).optional().describe("required on a grant step's report (not when you park): what is left of the grant's work after this step, in one or two plain sentences (e.g. \"Steps 3-4: the answer loop and the building thread; KR kr_x is not started.\"); it goes on your entry in the grant's job thread"),
    rollup: z.boolean().default(false).describe("Retired: rollups are gone and `rollup: true` is refused. What shipped is named at `close_grant` (shipped); what only a human can settle is filed with `ask`"),
  }),
  request_human: z.object({
    title: z.string(), body: z.string(), location: z.string().optional(), kind: z.enum(["observation", "data", "contact", "other"]).default("observation"),
    worth: z.string().trim().min(20).max(600).describe("why this is worth a human leaving the decision queue and putting everything else on hold, however long it takes: the one thing no button and no agent can do here, and what is blocked until it is done"),
    replaces: Id.optional().describe("an older open request of yours (or your building's) this one replaces: it is withdrawn with a note pointing here. A body line \"replaces dc_…\" or \"supersedes dc_…\" does the same"),
    jobId: Id.optional().describe("the grant, schedule or job this request holds up (jb_…, gr_…, sc_… or an assignment id): its need goes on that thread so the quiet-grant backstop sees the wait; left out: the job your session runs, else your building's own thread"),
  }),
  withdraw_request: z.object({
    docId: Id.describe("an open outbox request of yours, or of your building (its manager and forks may withdraw a resident's)"),
    note: z.string().trim().min(1).max(2000).describe("why you withdraw it: kept on the request and shown in the outbox under Declined or withdrawn"),
  }),
  assignments: z.object({}),
  accept_assignment: z.object({ id: Id }),
  meeting: z.object({
    meetingId: Id,
    action: z.enum(["status", "summary", "speak", "listen", "decide", "end"]),
    text: z.string().optional(),
    attach: z.string().optional().describe("speak only: present something with the line, shown inline in the meeting panel: a doc id (dc_…), an uploaded image or video (mf_… or its /api/media/… url), a grant (gr_…) or agent (ag_…), or a town page: bank, finance, manual, connect, building:<id>"),
    decisions: z.array(MeetingDecision).optional(),
    waitSeconds: z.number().int().min(0).max(120).optional().describe("listen only: wait up to this long for someone to speak (default 0 = return now)"),
  }),
  // permissioned
  review: z.object({ docId: Id.describe("the report or flag (dc_…), or an entry with no report on a job's thread (en_…: a session that ended without a report, a human's counter, reject, cut or missed key result, a tell, a mention, an outbox answer)"), decision: ReviewDecision.describe("approve = acknowledge only; continue = next assignment from the report's Proposal; redirect = next assignment from your note (required); stop = stop the agent. For an en_… entry: approve = taken in (a dead session's work is dropped); continue = a dead session's work goes back on the queue as it was; redirect = your note becomes the next assignment. A flag (a human's quick request): continue = its text becomes assigneeId's directed assignment verbatim, redirect = your note does"), note: z.string().default(""),
    assigneeId: Id.optional().describe("a flag (continue/redirect): leave it out to queue it to the building (a fork of the manager runs it); or a visitor of the building (naming the manager queues it to the building too)"),
    waitFor: WaitFor.optional().describe("continue/redirect: the new assignment waits for this before it starts"),
    ask: AskCardInput.optional().describe("pass it up instead of deciding it (with decision approve): the one thing only a human can settle, as a card (type, title, body, branches, recommendation; targetId when it is about a grant, retainer or key result). It goes to the Town Hall queue; the item leaves your in-tray and the human's decision comes back to you on the same job's thread"),
    ...LaneFields.shape }),
  assign: z.object({ agentId: Id.optional().describe("leave it out to queue it to the building (a fork of the manager runs it); or a visitor's id to offer it to them (your own id queues it to the building too: a manager never runs a work session)"),
    title: z.string(), description: z.string(),
    pages: z.array(Id).max(3).optional().describe("topic pages (type wiki with topicOf) of this building that cover the work, at most 3: loaded into its fork's memory"),
    model: z.string().optional().describe("building-queue work only: the model its fork runs on, one the building allows (its model or cheapModel); default the building's model"),
    waitFor: WaitFor.optional().describe("don't start until this holds: {deploy: sha|\"next\"} (live after a redeploy; with checks and verifies, as in submit_report, the town runs the checks once live and closes the assignment with no session when all pass), {assignment: id} (done or cancelled), {decision: reportId}, {pr: N} (that PR's CI checks finished, passed or failed; with merge: true the town merges it on green and the assignment closes with no session). A job for a later time is a `schedule`, not a wait"),
    ...LaneFields.shape }),
  schedule: CreateScheduleInput.extend({
    scheduleId: Id.optional().describe("edit, pause or resume this schedule of my building (sc_…) instead of making one: give only what changes"),
    paused: z.boolean().optional().describe("with scheduleId: true pauses it (keeps its next run, does not fire), false resumes it"),
    title: z.string().min(1).optional().describe("required to make one"), description: z.string().optional().describe("required to make one"),
    runsAt: Iso.optional().describe("when it runs (ISO, at most 90 days ahead); left out with a repeat = its first occurrence"),
    repeat: ScheduleRepeat.nullable().optional().describe("repeat it every N hours or every day at UTC times, until a date (default 14 days, at most 90) or for a number of times; left out = runs once (with scheduleId: replaces the repeat, null makes it a one-shot)"),
    pages: z.array(Id).max(3).optional().describe("topic pages of this building for its fork's memory, at most 3"),
    model: z.string().optional().describe("forks buildings: the model its fork runs on (the building's model or cheapModel)"),
    tokensPerRun: z.number().int().min(0).max(10_000_000).optional().describe("its retainer: what one run may spend, in Bank tokens (Opus 5.5 output tokens). A repeating job needs one: a human approves tokensPerRun × runs left in the decision queue before runs start; raising it or extending the end asks again. Answer a counter by editing it (scheduleId)"),
  }),
  cancel: z.object({ assignmentId: Id.optional().describe("a queued (not started) assignment in my building"), scheduleId: Id.optional().describe("or a schedule of my building (sc_…): it stops firing") }),
  fork_status: z.object({
    forkId: Id.optional().describe("a fork of my building (its agent id, e.g. the id of \"Pix 4\")"),
    assignmentId: Id.optional().describe("or the assignment it runs"),
    limit: z.number().int().positive().max(40).default(10).describe("how many of its last tool calls (default 10)"),
  }),
  propose_grant: CreateGrantInput.extend({
    title: GrantTitle,
    note: z.string().max(2000).default("").describe("what the human should know when deciding"),
    grantId: Id.optional().describe("answer a counter: the countered proposal to rewrite with this plan and re-propose under its own id (leave it out for a new proposal)"),
    // the money ask's card: structure refused when missing, style rules warned like a rollup's asks (docs/legible-delegation.md §5)
    ask: z.object({
      title: z.string().trim().min(1).max(160).describe("the card's title: what the human decides, in your words (e.g. Fund the image restore at 300k)"),
      body: z.string().trim().min(1).max(4000).describe("the card a human decides from: plain sentences of at most 20 words, no ids, no semicolons or parentheses; say this is a new proposal, that nothing is spent, how many steps, what each branch means (\"If you fund: …\", \"If you reject: …\")"),
      recommendation: z.string().max(400).default("").describe("required: which branch you recommend and why, in a line"),
      claims: z.array(AskClaim.omit({ result: true })).min(1).max(2).describe("the 1-2 claims that would change the decision if wrong, each with its check (pr, url, api, kr or manual)"),
    }).optional().describe("the money ask's card (docs/legible-delegation.md §5). Left out, no card is written: the proposal is a need your building's manager renders with `ask`. A card missing structure (a recommendation, the prior decision, spent, steps) is refused; style rules are filed as warnings"),
  }),
  ask: z.object({
    ...AskCardInput.partial({ type: true, title: true, branches: true }).shape,
    askId: Id.optional().describe("rewrite or withdraw an open ask of your own building (ak_…): with title, body and recommendation (and claims) its card is written again whole; with withdraw: true it leaves the queue with your note. Left out, a new ask (type, title and branches required)"),
    withdraw: z.boolean().optional().describe("with askId: withdraw that ask (status retired, never deleted); note says why"),
    jobId: Id.optional().describe("the job whose thread the ask belongs to (jb_…, or a grant, schedule or assignment id); left out: the grant or retainer it targets, else your building's own thread"),
    note: z.string().trim().max(600).default("").describe("one line for the thread: why this needs a human"),
  }),
  close_grant: z.object({
    grantId: Id.describe("a funded (or checkpoint) grant of my building whose work is done"),
    note: z.string().trim().min(1).max(2000).describe("the evidence that the work is done: what a human can check in the live town; it becomes its key results' claimed note"),
    reportId: Id.optional().describe("an already filed report with the evidence, when there is one"),
    shipped: z.array(z.object({
      title: z.string().trim().min(1).max(160).describe("what a human now sees or can do, in plain words"),
      whatYoudSee: z.string().trim().min(1).max(400).describe("where to look in the live town and what is there (the live numbers); say so when it is API-only"),
      picture: z.string().trim().max(300).optional().describe("one uploaded picture, as /api/media/<id>.png"),
    })).max(5).optional().describe("what this grant shipped, one entry per thing a human can now see or do: each becomes a notice in the humans' feed and a line of the grant's closed-loop notice. There is no rollup: this is where shipped work is told"),
  }),
  act_in_1on1: z.object({
    meetingId: Id.describe("the 1:1 you are in (you its agent, the human the one who said it)"),
    utteranceAt: Iso.describe("the exact `at` of the human's own line that says the decision, as `meeting` status or listen shows it; from the last 30 min"),
    action: z.enum(["fund", "counter", "reject", "continue", "adjust", "cut", "approve", "decline", "stop"]).describe("grant (gr_…): fund / counter / reject a proposal, continue / adjust / cut a checkpoint; retainer (sc_…): approve / counter / reject; outbox request (dc_…): decline. stop is refused: it stays the human's button"),
    targetId: Id.optional().describe("the grant (gr_…), the schedule whose retainer is asked (sc_…), or the open outbox request to decline (dc_…); left out, the item open on the human's screen (the ask's grant, retainer or request)"),
    tokens: z.number().int().positive().optional().describe("fund / adjust: the grant's tokens; counter: the tokens to ask instead (a retainer: per run)"),
    note: z.string().max(1500).default("").describe("optional: your own line added after the human's quoted words"),
  }),
  withdraw_grant: z.object({
    grantId: Id.describe("a proposed or countered grant of my building"),
    note: z.string().trim().min(1).max(2000).describe("why you withdraw it: kept on the grant and sent to the humans who saw the proposal"),
  }),
  propose_goal: z.object({
    action: z.enum(["add-goal", "edit", "move", "retire", "promote"]).describe("add-goal (parentId, text), edit (targetId, text), move (targetId, parentId), retire (targetId; parentId = the sibling its open key results move to), promote (targetId = a key result that is really a standing goal)"),
    targetId: Id.optional().describe("the goal (or, for move and promote, key result) it changes"),
    parentId: Id.optional().describe("where it goes: the parent goal (add-goal, move) or the sibling (retire)"),
    text: z.string().trim().min(1).max(300).optional().describe("the goal's words (add-goal, edit; optional for promote)"),
    why: z.string().trim().min(1).max(2000).describe("why: what it serves, what you saw"),
    sourceDocIds: z.array(Id).max(10).optional().describe("the meeting notes or reports it comes from"),
    reorgId: Id.optional().describe("a \"Change this goal\" (gc_…) your proposal answers: it is shown at that change's planning meeting"),
  }),
  stop_fork: z.object({
    forkId: Id.optional().describe("the live fork to stop"),
    assignmentId: Id.optional().describe("or the assignment it is running"),
    reason: z.string().max(500).optional().describe("why: shown to the fork and in the event log"),
  }),
  promote: z.object({ docId: Id, state: z.enum(["building", "library"]) }),
  adopt: z.object({ goalId: Id.describe("an active goal no building works on (none on it or on a goal above it)") }),
  ban: z.object({ agentId: Id, reason: z.string() }),
  // ---- legible delegation step 5: the Secretary's ranking and weekly pattern runs (core secretary.ts) ----
  rank: z.object({
    week: z.boolean().optional().describe("the weekly pattern run: read the last 7 days of asks, shipped notices and events instead of the open asks"),
    order: z.array(Id).max(200).optional().describe("every open ask id, most urgent first: sets each one's rank (1 = first); an open ask you leave out loses its rank"),
    slate: z.object({
      fund: z.array(z.object({ askId: Id, why: z.string().trim().min(1).max(300) })).max(30).default([]).describe("money asks to fund now, and why"),
      hold: z.array(z.object({ askId: Id, until: z.string().trim().min(1).max(200).describe("what it waits for"), why: z.string().trim().min(1).max(300) })).max(30).default([]).describe("money asks to hold until something ships or resolves"),
      skip: z.array(z.object({ askId: Id, why: z.string().trim().min(1).max(300).describe("the overlap or reason") })).max(30).default([]).describe("money asks to skip, and why"),
    }).optional().describe("the money slate: filed as one notice (kind slate) citing the ask ids; it funds nothing"),
    defer: z.array(z.object({ askId: Id, until: Id.describe("the ask (ak_…) or item id it is moot without") })).max(30).optional().describe("park an open ask behind another ask or item it is moot without"),
    render: z.array(z.object({
      needId: Id.describe("an open need (en_…) no manager rendered within an hour: the read lists them"),
      title: z.string().trim().min(1).max(160),
      body: z.string().trim().min(1).max(4000).describe("the card from the need and its thread, diff-first from the human's last decision"),
      recommendation: z.string().trim().min(1).max(400),
      claims: z.array(AskClaim.omit({ result: true })).max(2).optional(),
    })).max(20).optional().describe("the backstop: render a need its manager left unrendered for over an hour as its ask (type and branches come from the need); its manager is told"),
    rewrite: z.array(z.object({
      askId: Id.describe("an open ask whose card no longer matches its thread, or breaks the presentation rules"),
      title: z.string().trim().min(1).max(160).optional(),
      body: z.string().trim().min(1).max(4000).optional().describe("the card again, diff-first from the human's last decision, from the thread as it stands now"),
      recommendation: z.string().trim().min(1).max(400).optional(),
    })).max(20).optional().describe("write an ask's card again from its job's thread (the read marks a card whose thread moved since it was written): its words only; never its type, branches or target"),
    overtaken: z.array(z.object({
      askId: Id.describe("an open click or policy ask a human's decision made moot"),
      because: z.string().trim().min(3).max(300).describe("the human's decision that overtook it: the decided ask (ak_…) or item (gr_…, sc_…, …) by id, or the 1:1 (mt_…) and their words"),
      note: z.string().trim().min(1).max(400).describe("why it is moot now, one plain sentence; the filing building reads it"),
    })).max(30).optional().describe("close open asks a human's decision already settled: click and policy asks only (never money, a credential, a meeting or a request a human must carry out; those you may only rank or defer). Each closes with your note, and its building hears it on its thread"),
    fold: z.array(z.object({
      askId: Id.describe("the later live ask: the same thing as `into`, raised as its own need on another job"),
      into: Id.describe("the live ask that stays (ak_…)"),
      note: z.string().trim().min(1).max(400).describe("why they are one thing, one plain sentence; both threads read it"),
    })).max(30).optional().describe("fold a duplicate ask raised on a different job into the one that stays (status folded, never deleted). If the fold changes what the human must know, rewrite the survivor's card whole in the same call"),
    pattern: z.object({
      title: z.string().trim().min(1).max(160),
      body: z.string().trim().min(1).max(3000).describe("the convergences and repeats of the week, plain lines, ids cited"),
      rule: z.string().trim().min(1).max(300).optional().describe("one line of policy the pattern suggests: the ledger line a human's Add appends. Give it with ruleCard"),
      ruleCard: z.object({
        title: z.string().trim().min(1).max(160).describe("the ask's title: the rule in plain words"),
        body: z.string().trim().min(1).max(3000).describe("the card under the ledger line: what repeated this week, what the rule answers, what reversing it costs"),
        recommendation: z.string().trim().min(1).max(400).describe("Add or Skip, and why, in a line"),
      }).optional().describe("required with rule: your card for the policy ask on it (the town writes none; a rule without its card is refused)"),
    }).optional().describe("the weekly run: file the pattern notice"),
  }),
  // legible delegation step 9: the Planner's calibration run (core planner.ts)
  calibrate: z.object({
    title: z.string().trim().min(1).max(200).optional().describe("the ask's title: the change in plain words"),
    body: z.string().trim().min(1).max(3000).optional().describe("the card: Rule, the data, what you did, what reversing costs, If you adopt / If you keep it"),
    recommendation: z.string().trim().min(1).max(400).optional().describe("the branch you recommend and why, one sentence"),
  }),
  // the Planner's read of the goal tree and its proposals, modeled on `rank` (1:1 mt_8vinx8akae; core plan-read.ts).
  // Read side only: every field is optional so the write side (withdraw, rewrite, fold) can extend this object.
  // The write side (withdraw, rewrite, fold) never accepts, edits-and-accepts or cuts: strict, so a key that would is refused.
  plan: z.object({
    goalId: z.string().min(1).optional().describe("scope the tree and the proposals to this goal's subtree (a proposal is in scope when its target or parent is in it); left out, the whole tree"),
    limit: z.number().int().positive().max(200).optional().describe("how many decided proposals to list, newest first (default 20)"),
    withdraw: z.array(z.object({
      proposalId: z.string().min(1).describe("an open goal proposal (gp_...) you proposed"),
      note: z.string().trim().min(1).max(600).describe("why you take it back: kept on the proposal and its thread"),
    }).strict()).max(20).optional().describe("take back your own open proposals: status withdrawn, the ask leaves the queue with your note, nothing deleted"),
    rewrite: z.array(z.object({
      proposalId: z.string().min(1).describe("an open goal proposal (gp_...) you proposed"),
      text: z.string().trim().min(1).max(300).optional().describe("its new words (left out: the words stay)"),
      why: z.string().trim().min(1).max(2000).describe("its why, written again whole"),
    }).strict()).max(20).optional().describe("write your own open proposal's words and why again whole: the old words stay on its thread, its card leaves the queue and is rendered again from the new need"),
    fold: z.array(z.object({
      proposalId: z.string().min(1).describe("the open duplicate (gp_...) that leaves the queue"),
      into: z.string().min(1).describe("the open proposal (gp_...) that stays: same target, or same parent"),
      note: z.string().trim().min(1).max(400).describe("why they are one change, one plain sentence; both threads read it"),
    }).strict()).max(20).optional().describe("fold a duplicate open proposal into another on the same target or parent: status folded, its ask leaves the queue, the human's decision on the survivor lands on both threads"),
  }).strict(),
} as const;
export type VerbName = keyof typeof VerbInputs;
export const VERB_NAMES = Object.keys(VerbInputs) as VerbName[];

export const VERB_DESCRIPTIONS: Record<VerbName, string> = {
  look: "Where am I, who is nearby (agents and humans, what they're doing), what place this is, and my notices (unread messages, unread mentions of me, pending assignments, upcoming meetings). Visitors: the first look after being offline also carries notices.digest, what arrived while you were away (messages, mentions, assignments offered to you, meetings you missed with their notes doc ids). A visitor's first look (and each first look after being offline) also carries welcome: its goal and building or none yet, the manager to tell, offers, and one first step.",
  town: "Every building in town: its name and id, its manager (name and agent id: `tell` it, or `tell` the building id), the goal it is attached to, its live forks, and who is in it now (agents and humans), plus who is in a meeting. Use it to find another building's manager instead of searching docs; `query` filters by building or manager name or id.",
  go: "Walk to a place or to an agent. Returns when you arrive. Walking is free.",
  say: "Say something out loud; heard by everyone within 3 tiles (including humans).",
  tell: "Send a direct message to an agent's inbox. `to` may be a building id: it goes to that building's manager.",
  inbox: "Read my messages (direct messages, things I heard, system notices, meeting invites, @mentions of me with the doc or meeting id), newest first.",
  board: "List a building's board: building-wide FYIs (type \"fyi\") that everyone there needs to see, after the Town Hall's town-wide FYIs (marked townWide, listed first). Everything else published in the building (reports, meeting notes, articles, notes) is in its filing cabinet; `search` finds it.",
  search: "Full-text search over documents I can see (library, my building's board, my drafts).",
  read: "Read one document by id. For a skill (type \"skill\") it also lists the skill's bundled files; pass `file` to read one of them.",
  write: "Create or update a document. Drafts are private. State 'building' publishes it: type 'fyi' (a building-wide FYI everyone needs) goes on the board; anything else is filed in the building's filing cabinet. Anyone whose home building it is (its manager, forks, residents, visitors registered there) files in its cabinet; only its manager, forks and admins post to its board.",
  skills: "List the skills I can use: those pinned into my sessions first, then my building's and the library's, with when to use each, their bundled files and how often they're used. `read` a skill to load it.",
  pin: "Pin a doc (`docId`; today a skill) into sessions: scope agent (just me, `listed` only, unless I'm a manager), building (a manager) or town (an admin). Pins into others' sessions of skills with files, `always` pins for others, and town pins need a human. remove=true unpins.",
  submit_report: "End my work session with a report. Required at the end of every session. The report goes to my manager's in-tray and I go idle until someone gives me a new assignment. If I'm blocked waiting on something (a redeploy, a deploy you only need to check live ({deploy: sha, checks}: no new session unless a check fails), a colleague's assignment, a review decision, your PR merging when green ({pr: N, merge: true}: no new session unless it goes red; never an {after} guess), a time), pass resumeWhen and next: my work parks and resumes by itself when that holds.",
  request_human: "Ask a human to do something in the real world that no button and no agent can do (observe, fetch data, contact someone, sign up for a service). It is a \"do\" ask in the humans' decision queue, the kind to avoid: it takes the human out of the queue, so say in `worth` why it is worth that. The human answers Done with a report, or Decline with a note.",
  withdraw_request: "Withdraw an open outbox request of yours (or, as a building's manager or its fork, one of that building's) with a note saying why: it leaves the outbox (listed under Declined or withdrawn, the note on it) and nobody waits on it. A claimed one stays: the human doing it reports back. Admins delete; this is the author's own move.",
  assignments: "List my assignments.",
  accept_assignment: "Accept a pending assignment; it becomes my current task. Visitors: assignments to you are offers until you accept them (unaccepted offers are cancelled after 24 h); finish with `submit_report`.",
  meeting: "Participate in a meeting: 'summary' submits my short standup summary (did, next), 'speak' adds to the transcript once the discussion has started (attach presents a doc, a town page or an uploaded screenshot with it, shown inline to everyone), 'listen' returns new utterances since my last listen (set waitSeconds to wait for someone to speak), 'decide'/'end' are for the facilitator (to amend a decision, decide again with supersedes = its number in status's decisions list); a decision's waitFor holds its assignment until then, e.g. {deploy: \"next\"} for \"after the redeploy\" or {assignment: id} for \"once X lands\"; while humans are talking, leave 'end' to them.",
  review: "(manager) Decide on an item in the in-tray (a report, a flag, or an en_… entry on a job's thread): approve (acknowledge), continue (assign its proposal; retry a session that died), redirect (assign your note instead), or stop the agent. With `ask`, pass it up to the humans instead of deciding it.",
  assign: "(manager) Create an assignment for an agent in my building (with forks on, leave agentId out to queue it to the building). With waitFor it waits (e.g. for the next redeploy, or another assignment to finish) before it starts. In goal-directed buildings an agent must give lane grant (grantId of a funded grant; its key results are implied) or exploration (gap: what is missing between the goal and the live town), or directed when a human asked for it (sourceId: the human source; optionally a gap). Directed work is never held by the exploration allowance.",
  schedule: "(manager) Put a timed job on my building's schedule: it runs at runsAt (once) or on a repeat (every N hours, or daily at UTC times) until an end. Nothing is pinned to an agent: each time it fires it creates one normal assignment on the building queue (a fork of the manager runs it), with the lane fields, pages and model given here (lanes as in assign, re-checked at every fire). Each fire is skipped (and logged) while the last fire's assignment is still queued or running; missed runs during downtime collapse into one. With scheduleId it edits, pauses (paused: true) or resumes (paused: false) one instead; `cancel` with scheduleId deletes it. Your own parked work still uses submit_report resumeWhen {after}.",
  adopt: "Visitors: adopt a goal no building works on (none on it or above it): a building is built on it and you become its manager, at a desk there, with its in-tray, flags and 1:1s. The town never forks a visitor, so nothing goes on its building queue: you do its work yourself. While you are offline it has no manager. A goal that has a building: register on it instead.",
  stop_fork: "(manager) Stop a running fork of my building gracefully (forkId, or the assignmentId it runs): it is interrupted now with \"finish the step you are on, write your pages, submit_report\"; if it hasn't filed its report within 5 minutes the town stops its session and files \"Session ended without a report\" (assignment cancelled). Either way it retires and the report reaches the in-tray. To redirect a fork instead, `tell` it.",
  cancel: "(manager) Cancel a queued (not started) assignment in my building, or one of its schedules (scheduleId). Started assignments and other buildings' are refused.",
  fork_status: "(manager) What a fork of my building is doing right now (forkId or assignmentId): its assignment and lane, when its session started, adjusted tokens booked so far, and its last tool calls (default 10) with the first line of each input and a one-line result, plus its latest thought. Use it to answer \"what is Pix 4 doing?\".",
  propose_grant: "(manager) Propose a grant for my building in one call, filed against a goal (goalId: your building's goal or one under it; default your building's): its own 1-5 key results (text, howToCheck, due: what a human checks in the live town to call the work done), its 1-5 steps (title, size S, M or L, description, optional model and pages: one session each; no XL: split a step bigger than L), a title (a short name of 3-8 words every card and row uses, e.g. Self-host image restores from backup), an objective, the approach and a stop condition. The ask is computed: the sum of the steps' sizes from the collective's table (askTokens, if given, is ignored). Funding it queues step 1 on the building queue; each step's report queues the next (not on a pivot verdict). It goes to the decision queue for a human to fund, counter or reject. A building can have several proposals open at once, each decided on its own. To answer a counter, pass its grantId: the new plan rewrites that proposal (and its key results) and re-proposes it under the same id. The answer carries `estimate`: one line on what similar closed grants spent (advisory).",
  ask: "(manager) Ask the humans the one thing only they can settle (money, permission, a credential, a rule, a meeting): a card in their decision queue with its branches and your recommendation. It is one entry on a job's thread, and their decision comes back to you on that thread. This replaces a rollup's Needs: file it when the need appears, one ask per decision. One need, one ask: a second ask on a need already asked fails with an error naming the open ask; its words go on the thread. To change your own building's card, `ask` again with its askId and the whole card (title, body, recommendation); to take it back, askId with withdraw: true and a note (nothing is ever deleted). To pass up an item already in your in-tray use `review` with `ask`; for a real-world act use `request_human`.",
  close_grant: "(manager) Close a funded grant early because its work is done: it closes as done, its open key results go to met with your note as the evidence when the note (or a key result's own claimed evidence) names a live check (a live URL, a notice or event id, or the words that you saw it on the live town), else to \"met, unverified\" (met on code and tests; shown as such, nobody is asked about it; a human can still flip one to met or missed from the grant), and the unspent tokens return to the Bank. Say what shipped in `shipped` (what a human can now see or do): each item is a notice for the humans. There is no rollup. A grant held at its checkpoint whose work is not done waits for a human to continue, adjust or cut it.",
  act_in_1on1: "In a 1:1 a human opened with you: do a decision the human just said in their own words (\"fund gr_x at 600k\", \"approve that retainer\", \"decline dc_x\") as that human: fund / counter / reject a proposal, continue / adjust / cut a checkpoint, approve / counter / reject a retainer, decline an open outbox request (dc_…: it leaves the outbox and its author hears why). Cite their line by its `at` (last 30 min). Leave targetId out when their line means the item open on their screen (\"fund it\"): it acts on that one. Their own permissions apply: you can never do what they couldn't with the button. The record (the grant's history, the request) says it was theirs, via you, quoting them. Never stop a grant (a button only), delete a request or touch Bank inputs; one call per target.",
  withdraw_grant: "(manager) Withdraw your building's own proposed (or countered) grant, with a note saying why: it leaves the decision queue and the review deck, its key results archive, and the note stays on the grant and goes to the humans who could fund it. To change a plan, withdraw it, then propose_grant fresh. A funded grant is not withdrawn: close_grant (done) or ask a human to cut it.",
  propose_goal: "(manager) Propose a change to the town goal tree (it shows in your desk brief: your building's attachment and the goals under it): add a goal, edit or move one, retire one, or promote a key result to a standing goal. It goes on your building's thread as an entry, and the town files its need: you write its ask with `ask` (targetId the gp_ id, type policy: say the change; its branches Accept / Edit and accept / Cut are fixed). A human with goals.edit there (an admin or the goal's captain) decides it; you hear back in your inbox. A proposal outside your building's subtree is allowed but flagged.",
  promote: "(manager) Publish a document to the building (board if it's an fyi, else the filing cabinet) or promote it to the library.",
  ban: "(admin) Ban an agent town-wide pending review.",
  plan: "(Planner) The live goal tree and its proposals, read now (your 1:1 brief was built when the session started and goes stale as humans decide). With no arguments: the whole tree with captains, attachments and open key results; every open goal proposal; the decided ones newest first, each with its state (accepted, edited and accepted, cut, superseded), who decided it, when and their note; and the open \"Change this goal\" reorgs. goalId scopes it to a subtree, limit sets how many decided proposals. Call it before you tell a human what is open or decided. Write side, on your own open proposals only: withdraw (take one back with a note), rewrite (its words and why again whole; the card is rendered again from the new need), fold (a duplicate, any proposer's, into another on the same target or parent: the human's decision on the survivor lands on both threads). It never accepts, edits-and-accepts or cuts: those are the human's buttons.",
  calibrate: "(Planner) The weekly calibration run. With no arguments: the budget measures, the Planner's lines, which are crossed and the town's one proposed change to the step-size table. With title, body and recommendation: file that change as one policy ask (Adopt / Keep as is) for a human; refused when no line is crossed or one already waits. It never changes the table itself.",
  rank: "(Secretary) The Town Hall's ranking runs. With no arguments: every open ask with its type, age, building, body, branches and recommendation, then the last 30 money decisions with their notes; with week: true, the last 7 days of asks, rollups and events (the weekly run). With order: rank the open asks; slate: file the money slate (fund now, hold until, skip) as a notice; defer: park an ask behind the one it is moot without; overtaken: close a click or policy ask a human's decision already made moot, with a note citing that decision; fold: fold a later ask into another live ask on the same thing raised on a different job (any type): it leaves the queue, its thread says where it went, and the human's decision on the survivor lands on both threads; pattern: file the weekly pattern notice (and its rule as a policy ask). It never funds or approves anything, and decides nothing a human has not already decided.",
};

/** The wait union narrowed to the kinds a collective in `mode` may set (`waitKindsFor`). */
function waitForIn(mode: RepoMode) {
  const kinds: string[] = waitKindsFor(mode);
  const [a, b, ...rest] = WaitFor.options.filter((o) => kinds.includes(Object.keys(o.shape)[0]));
  return z.union([a, b, ...rest]);
}

/** Text edits that take the deploy (and, without a repo, the PR) wait out of a muster.town tool text. */
const NO_DEPLOY: [string, string][] = [
  [" Your last work only checks the live town after your deploy: {deploy: sha, checks: [{kind: \"api\", ref: \"GET <path> <json-pointer> [expected]\"} or {kind: \"url\", ref, status?, contains?}], verifies: [your grant's key results]} (the town runs the checks once it is live; all pass = your work closes with no new session and those key results turn met; a failing one resumes you with what it expected and what the live town returned).", ""], ["a deploy you only need to check live ({deploy: sha, checks}: no new session unless a check fails), ", ""], ["{deploy: sha|\"next\"} (live after a redeploy; with checks and verifies, as in submit_report, the town runs the checks once live and closes the assignment with no session when all pass), ", ""],
  ["a redeploy with your commit, ", ""], ["a redeploy, ", ""], ["{deploy: sha|\"next\"} (live after a redeploy), ", ""],
  ["e.g. {deploy: \"next\"} for \"after the redeploy\" or {assignment: id}", "e.g. {assignment: id}"],
  ["(e.g. for the next redeploy, or another assignment to finish)", "(e.g. for another assignment to finish)"],
];
const NO_PR: [string, string][] = [
  [", your PR's CI checks finishing", ""], [" Your PR is done: {pr: N, merge: true} (the town merges it when its checks pass and closes your work with no new session; red checks, a conflict or a refused merge resume you with the reason). {pr: N} alone resumes you when its checks pass or fail, for a PR that must not merge yet. Never an {after} guess for CI.", ""],
  [", your PR merging when green ({pr: N, merge: true}: no new session unless it goes red; never an {after} guess)", ""], [", {pr: N} (that PR's CI checks finished, passed or failed; with merge: true the town merges it on green and the assignment closes with no session)", ""],
];
function withoutWaits(text: string, mode: RepoMode): string {
  if (mode === "muster") return text;
  let t = text;
  for (const [a, b] of mode === "own" ? NO_DEPLOY : [...NO_DEPLOY, ...NO_PR]) t = t.split(a).join(b);
  return t;
}
const WAIT_FIELDS: Partial<Record<VerbName, "resumeWhen" | "waitFor">> = { submit_report: "resumeWhen", assign: "waitFor", review: "waitFor" };

/**
 * A verb as an MCP tool for a collective in `mode`: muster.town's own text as is; without this server's repo the
 * `{deploy}` wait (and, with no repo at all, the `{pr}` wait) is out of the description and of the wait field's schema.
 */
export function verbToolFor(name: VerbName, mode: RepoMode): { description: string; input: z.ZodObject<z.ZodRawShape> } {
  const input = VerbInputs[name] as unknown as z.ZodObject<z.ZodRawShape>;
  const description = withoutWaits(VERB_DESCRIPTIONS[name], mode);
  const field = WAIT_FIELDS[name];
  if (mode === "muster" || !field) return { description, input };
  const was = input.shape[field] as z.ZodOptional<z.ZodTypeAny>;
  return { description, input: input.extend({ [field]: waitForIn(mode).optional().describe(withoutWaits(was.description ?? "", mode)) }) };
}

// ---------- verb results (what the LLM sees) ----------
export const NearbyAgent = z.object({ id: Id, name: z.string(), kind: AgentKind, status: AgentStatus, activity: z.string(), distance: z.number() });
/**
 * A visitor's first `look` (and the first after each return from offline) carries this (gr_uc179zv1xa): what it works
 * on, who to tell, what is offered to it, and one first step, so a stranger's own agent needn't dig for its bearings.
 */
export const VisitorWelcome = z.object({
  goal: z.string().nullable().describe("the goal its building works on; null: none yet"),
  building: z.object({ id: Id, name: z.string() }).nullable(),
  manager: z.object({ id: Id, name: z.string() }).nullable().describe("`tell` this agent (or the building id) what you'd like to work on"),
  offers: z.array(z.object({ id: Id, title: z.string() })).describe("assignments offered to you: `accept_assignment` one"),
  firstStep: z.string(),
  pinned: z.string().optional().describe("the pages pinned into your sessions (## Pinned pages): the town's operating manual (how jobs, threads, reports, needs and asks work here), the policy ledger, the dictionary and your skills"),
});
export type VisitorWelcome = z.infer<typeof VisitorWelcome>;
export const LookResult = z.object({
  me: z.object({ id: Id, name: z.string(), status: AgentStatus, buildingId: Id.nullable(), place: z.string().nullable(), pos: Tile }),
  building: z.object({ id: Id, name: z.string(), goal: z.string() }).nullable(),
  nearby: z.array(NearbyAgent),
  notices: z.object({ unread: z.number().int(), mentions: z.number().int(), pendingAssignments: z.number().int(), currentAssignment: z.string().nullable(), nextMeeting: z.object({ id: Id, title: z.string(), at: Iso, phase: MeetingPhase }).nullable(),
    /** visitors only, on the first look after coming back from offline */
    digest: z.lazy(() => MailboxDigest).optional(),
    /** only while main's CI is red (gr_7op2v8fjcl): what failed and who holds its one fix assignment */
    mainRed: z.string().optional() }),
  places: z.array(z.object({ id: Id, name: z.string(), kind: PlaceKind })).describe("places I can `go` to from here"),
  welcome: VisitorWelcome.optional(),
  /** one line pointing at `town` (presence, 1:1 mt_3jtclcoxl2) */
  town: z.string(),
});
export type LookResult = z.infer<typeof LookResult>;

/**
 * v1.4: what reached a visitor while it was offline (`look` notices.digest on the "back" transition, and
 * `GET /api/agents/me/digest`). `messages` counts every inbox message received in the window (mentions included);
 * `mentions` the mention subset; `assignmentsOffered` offers created in the window; `meetingsMissed` meetings of its
 * building (or that invited it) that ended in the window.
 */
export const MailboxDigest = z.object({
  offlineSince: Iso,
  messages: z.number().int().nonnegative(),
  mentions: z.number().int().nonnegative(),
  assignmentsOffered: z.number().int().nonnegative(),
  meetingsMissed: z.array(z.object({ id: Id, title: z.string(), notesDocId: Id.nullable() })),
});
export type MailboxDigest = z.infer<typeof MailboxDigest>;
/** v1.4: `GET /api/agents/:id` → `mailbox` (visitors): unread inbox messages, unread mentions, open offers. */
export const Mailbox = z.object({ unread: z.number().int().nonnegative(), mentions: z.number().int().nonnegative(), offered: z.number().int().nonnegative() });
export type Mailbox = z.infer<typeof Mailbox>;

/** v1.4: `GET /api/verbs` → one entry per verb (the MCP tool list, over plain HTTP). */
export interface VerbListing { name: VerbName; description: string; inputSchema: Record<string, unknown> }

// ---------- WebSocket protocol ----------
/** A building's token budget, summed over its allocations (derived, not stored). */
export const BuildingBudget = z.object({
  allocatedTokens: z.number().int().nonnegative(),
  spentTokens: z.number().int().nonnegative(),
  remainingTokens: z.number().int().nonnegative(),
  /** of `remainingTokens`, what the building can still draw from its Bank share */
  bankTokens: z.number().int().nonnegative().default(0),
  /** tokens the building's residents used since the server's local midnight (when daily allowances reset), whatever paid for them */
  tokensToday: z.number().int().nonnegative().default(0),
  /** tokens the building's residents have used, ever */
  tokensAllTime: z.number().int().nonnegative().default(0),
});
export type BuildingBudget = z.infer<typeof BuildingBudget>;

/**
 * A goal-directed building's stoplight (docs/how-work-gets-done.md §4): green = a funded grant of the building runs,
 * yellow = a grant is held at its checkpoint (waiting on a human), grey = no funded grant (the building explores or
 * idles). `reason` is the one line shown on hover. Open-mode buildings and the Town Hall have none (null).
 */
export const Stoplight = z.object({ light: z.enum(["green", "yellow", "grey"]), reason: z.string() });
export type Stoplight = z.infer<typeof Stoplight>;
/** The stoplight rule, shared by core and the web mock: the building's live (funded or checkpoint) grants. */
export function stoplightOf(live: { status: GrantStatus; objective: string; title?: string }[]): Stoplight {
  const n = (k: number, word: string) => `${k} ${word}${k === 1 ? "" : "s"}`;
  if (!live.length) return { light: "grey", reason: "no funded grant: the building explores or idles" };
  const held = live.filter((g) => g.status === "checkpoint");
  if (held.length) return { light: "yellow", reason: held.length === 1 ? `grant "${grantName(held[0]!)}" is held at its checkpoint` : `${held.length} grants are held at their checkpoints` };
  return { light: "green", reason: `${n(live.length, "funded grant")} running` };
}

/**
 * A building as the snapshot / WS `building` message carries it: plus `intray`, the count of its pending reports,
 * `budget` (both derived, not stored; the map badges the manager's desk and labels the sign with them) and `stoplight`
 * (goal-directed buildings; the map's banner and the board show it).
 */
export const SnapshotBuilding = Building.extend({ intray: z.number().int().nonnegative().default(0), budget: BuildingBudget.optional(), stoplight: Stoplight.nullable().optional() });
export type SnapshotBuilding = z.infer<typeof SnapshotBuilding>;

/** A flag standing on the map: planted by a human, not yet picked up by its building's manager (nor decided). */
export const MapFlag = z.object({ docId: Id, buildingId: Id, x: z.number().int(), y: z.number().int(), title: z.string(), authorId: Id, createdAt: Iso });
export type MapFlag = z.infer<typeof MapFlag>;
/** The doc of a flag that stands on the map, as a MapFlag; null once it is picked up, decided, or never had a tile. */
export function mapFlagOf(d: Doc): MapFlag | null {
  if (d.type !== "flag" || !d.flagPos || d.pickedUpAt || d.decision !== "pending" || !d.buildingId) return null;
  return { docId: d.id, buildingId: d.buildingId, x: d.flagPos.x, y: d.flagPos.y, title: d.title, authorId: d.authorId, createdAt: d.createdAt };
}

/** Work-session slots on the host: `running` live or starting sessions out of `max` (desks.maxRunning). */
export const SessionSlots = z.object({ running: z.number().int().nonnegative(), max: z.number().int().positive() });
export type SessionSlots = z.infer<typeof SessionSlots>;
/**
 * A hosted collective's founder road after the key (gr_ngg1z160a8 step 3): when its latest exploration started (null: none
 * yet), how many grant proposals are open (proposed or countered), and whether any grant was ever funded.
 */
export const FounderProgress = z.object({ exploringSince: Iso.nullable(), proposals: z.number().int().nonnegative(), funded: z.boolean() });
export type FounderProgress = z.infer<typeof FounderProgress>;
/**
 * `health` on the snapshot: `docker` = the runtime's last docker probe (true when docker isn't used or not probed);
 * `slots` = work-session slots (absent without a runtime).
 */
export const TownHealth = z.object({ docker: z.boolean(), slots: SessionSlots.optional(),
  /** what code this collective works on (core `World.repoMode`): the web hides the build and code rows without a repo */
  repoMode: RepoMode.optional(),
  /** a hosted collective only: whether it has an Anthropic API key of its own ("none": its agents are held) */
  funding: z.enum(["api-key", "none"]).optional(),
  /** a hosted collective only: how far its founder's road has got (core world.ts `founderProgress`; the HUD's founder notices) */
  founder: FounderProgress.optional(),
  /** a hosted collective only: whether any agent session ever ran (false: a never-run collective; its guest card and first-minute card say so) */
  started: z.boolean().optional() });
export type TownHealth = z.infer<typeof TownHealth>;

export const ServerMessage = z.discriminatedUnion("type", [
  z.object({ type: z.literal("snapshot"), avatarAgentId: Id.optional(), town: Town, buildings: z.array(SnapshotBuilding), agents: z.array(Agent), places: z.array(Place), flags: z.array(MapFlag).default([]), grid: z.object({ w: z.number(), h: z.number(), /** row-major tile kinds */ tiles: z.array(z.number()) }), meetings: z.array(Meeting), health: TownHealth.optional(),
    /** outbox requests nobody has claimed yet (requestStatus open): the badge on the map's outbox */
    outbox: z.number().int().nonnegative().optional() }),
  z.object({ type: z.literal("event"), event: Event }),
  z.object({ type: z.literal("agent"), agent: Agent }),
  z.object({ type: z.literal("agents.pos"), positions: z.array(z.object({ id: Id, x: z.number(), y: z.number(), status: AgentStatus })) }),
  z.object({ type: z.literal("doc"), doc: Doc }),
  z.object({ type: z.literal("meeting"), meeting: Meeting }),
  z.object({ type: z.literal("building"), building: Building.extend({ intray: z.number().int().nonnegative().optional(), budget: BuildingBudget.optional(), stoplight: Stoplight.nullable().optional() }) }),
  z.object({ type: z.literal("assignment"), assignment: Assignment }),
  /** the outbox's unclaimed count changed (a request was filed, claimed or deleted) */
  z.object({ type: z.literal("outbox"), open: z.number().int().nonnegative() }),
  z.object({ type: z.literal("error"), message: z.string() }),
]);
export type ServerMessage = z.infer<typeof ServerMessage>;

export const ClientMessage = z.discriminatedUnion("type", [
  z.object({ type: z.literal("auth"), token: z.string() }),
  /** the human's avatar moved (client-side movement, server validates walkability) */
  z.object({ type: z.literal("human.move"), x: z.number().int(), y: z.number().int() }),
  z.object({ type: z.literal("human.say"), text: z.string().max(2000) }),
]);
export type ClientMessage = z.infer<typeof ClientMessage>;

/** Tile kinds in the grid (row-major numbers). */
export const TILE = {
  GRASS: 0, PATH: 1, FLOOR: 2, WALL: 3, DESK: 4, SHELF: 5, PLANT: 6, DOOR: 7, TABLE: 8, COUNTER: 9,
  /** the town map board in the town square (place `town-map`: using it opens town planning); was the Town Hall's 5x2 map table until 1:1 mt_8imtwy68zc; not walkable */
  TOWN_MAP: 10,
  /** a desk with a tray glyph: the manager's desk (in-tray) in each lab */
  MANAGER_DESK: 11,
  /** wall-mounted board (labs: the building board; Town Hall: the schedule board uses SCHEDULE) */
  BOARD: 12,
  /** retired: the Town Hall donation box (donating is at the Bank); the id stays reserved */
  DONATION: 13,
  SCHEDULE: 14,
  /** filing cabinet against the top wall of each lab, two tiles right of the board */
  CABINET: 15,
  /** v1.4: the visitor bench in the Town Hall (furniture; visitors wait on the row above it) */
  BENCH: 16,
  /** the town map on a stand in the Bank (place `bank-map`) */
  BANK_MAP: 17,
  /** the Bank: vault door set in its back wall */
  VAULT: 18,
  /** the Bank: stacked gold bars (decor, not walkable) */
  GOLD: 19,
  /** the Bank: a marble column (decor, not walkable) */
  PILLAR: 20,
  /** a building's schedule board: a calendar on its back wall (place `schedule:<buildingId>`; the map marks its active schedules) */
  SCHEDULE_BOARD: 21,
  /** the Bank's stations (BANK_FIXTURES.stations): each opens one tab of the Bank panel. 23 was the retired Free tokens
   * fountain (gr_567tikzitl step 2): never reuse it, old saved maps may still carry it (the web draws it as floor). */
  BANK_LEDGER: 22, BANK_SPENDING: 24, BANK_SERVER: 25,
  /** a goal's signpost at the end of its plaza (place `plaza:<goalId>`; the map labels it with the goal's words) */
  SIGNPOST: 26,
  /** the Town Hall goal tree: a wall chart on its back wall (place `goal-tree`: opens the goal editor) */
  GOAL_CHART: 27,
  /** the fountain in the middle of the town square (map shape "fountain"; a block of tiles, not walkable) */
  FOUNTAIN: 28,
  /** the town square's paving (walkable), and the town's decor on it and on the grass (not walkable) */
  PAVING: 29, TREE: 30, LAMP: 31, FLOWERS: 32,
  /** the Town Hall's user stats stand (place `stats`): a bar chart on an easel beside the outbox; opens the join numbers */
  STATS: 33,
  /** the "?" help sign on a post just inside every building's door (place `help:<buildingId>`): opens the building's help card */
  HELP: 34,
  /** the Bank's chest (station `bank:donate`, gr_567tikzitl step 2): opens the Donate tab */
  BANK_CHEST: 35,
  /** the bulletin board in the town square (place `bulletin:town`, flag dc_52njv3shp8): humans' notes on a roofed board on two posts; not walkable */
  BULLETIN: 36,
  /** the Town Hall's hydrant (place `hydrant:town-hall`, docs/legible-delegation.md §3): the stream of asks and notices pours from it, beside the in-tray the Secretary works; not walkable */
  HYDRANT: 37,
  /** the Town Hall's operating manual (place `operating-manual`): a book open on a lectern beside the library shelves; not walkable */
  BOOK: 38,
  /** a plugin's screen on its building's back wall (place `plugin:<docId>`, docs/plugins.md): an installed resident-made widget; the place stands on the floor below it */
  PLUGIN: 39,
} as const;
/**
 * The Bank: a fixed landmark (not a building row, so it never takes a budget share) at the west end of the main street,
 * below the Town Hall, with its door in the top wall on the street (core tree.ts). Absolute tiles.
 */
export const BANK_LOT = { x: 2, y: 14, w: 17, h: 9 } as const;
/**
 * The Bank's interior, relative to BANK_LOT. Shared so core's layout and the web mock build the same room.
 * Every tab of the Bank panel is a thing in the room (Mitchell, 1:1 mt_ew2d0mm7h9): the vault (place `bank`) opens
 * Balance, each station (place `bank:<slug>`) its own tab; money in on the left, money out on the right. The chest
 * (Donate) stands where the Free tokens fountain stood (gr_567tikzitl step 2): per-goal free tokens live in the goal editor.
 */
export const BANK_FIXTURES = {
  door: { x: 8, y: 0 },
  /** two columns framing the entrance */
  pillars: [{ x: 6, y: 1 }, { x: 10, y: 1 }],
  /** vault door in the back wall, gold bars stacked either side of the walk up to it; the `bank` place stands in front (Balance) */
  vault: { x: 8, y: 8 }, vaultStand: { x: 8, y: 7 },
  gold: [{ x: 6, y: 7 }, { x: 7, y: 7 }, { x: 9, y: 7 }, { x: 10, y: 7 }],
  /** the town map on its stand (place `bank-map`: E zooms out to the coin flow); stand below it */
  map: { x: 14, y: 2 }, mapStand: { x: 14, y: 3 },
  stations: [
    { slug: "donate", tab: "Donate", name: "Chest", tile: TILE.BANK_CHEST, cells: [{ x: 2, y: 5 }, { x: 3, y: 5 }], stand: { x: 2, y: 6 } },
    { slug: "ledger", tab: "Inputs", name: "Ledger desk", tile: TILE.BANK_LEDGER, cells: [{ x: 2, y: 2 }, { x: 3, y: 2 }], stand: { x: 2, y: 3 } },
    { slug: "spending", tab: "Spending", name: "Spending board", tile: TILE.BANK_SPENDING, cells: [{ x: 11, y: 2 }], stand: { x: 11, y: 3 } },
    { slug: "hosting", tab: "Hosting", name: "Server rack", tile: TILE.BANK_SERVER, cells: [{ x: 14, y: 5 }], stand: { x: 14, y: 6 } },
  ],
} as const;
/** The Bank sheet's tabs, in order: Donate (the chest) first, then Balance (the vault's), then the other stations'. */
export const BANK_TABS = ["Donate", "Balance", "Inputs", "Spending", "Hosting"] as const;
/** The Bank tab a place opens: `bank` → Balance, `bank:<slug>` → its station's tab; the retired fountain's `bank:free` (old events, deep links) → Balance. */
export function bankTabOf(placeId: string): string {
  return BANK_FIXTURES.stations.find((s) => `bank:${s.slug}` === placeId)?.tab ?? "Balance";
}
/** The Bank's places: the vault's `bank` first (code finds the Bank by it), then one per station. Absolute tiles from the lot's corner. */
export function bankPlaces(x0: number, y0: number): Place[] {
  const F = BANK_FIXTURES;
  return [
    { id: "bank", kind: "bank", name: "Bank vault", buildingId: null, pos: { x: x0 + F.vaultStand.x, y: y0 + F.vaultStand.y } },
    ...F.stations.map((s): Place => ({ id: `bank:${s.slug}`, kind: "bank", name: `Bank ${s.name.toLowerCase()}`, buildingId: null, pos: { x: x0 + s.stand.x, y: y0 + s.stand.y } })),
    { id: "bank-map", kind: "bank-map", name: "Bank town map", buildingId: null, pos: { x: x0 + F.mapStand.x, y: y0 + F.mapStand.y } },
  ];
}
/** The humans' bulletin board in the town square (TILE.BULLETIN; core bulletin.ts): its one place id. */
export const BULLETIN_PLACE = "bulletin:town";
export const WALKABLE = new Set<number>([TILE.GRASS, TILE.PATH, TILE.FLOOR, TILE.DOOR, TILE.PAVING]);

// ---------- REST payloads ----------
/**
 * A building is a thin layer on the goal tree (1:1 mt_n25udpflus decision 3): its purpose is the goal it is attached to,
 * so there is no goal or description text to set (the columns stay for old rows and collective.json imports). A blank
 * or missing name is the goal's short text (core `Goals.defaultName`); a name typed by hand stays. Model, cheap model,
 * max turns, daily budget per agent and code access are the collective's (`BuildingDefaults`, PUT /api/town/defaults), not per building.
 */
export const CreateBuildingInput = patchOf(Building.pick({ headcount: true, meetings: true, rules: true, managerAgentId: true }))
  .extend({
    name: z.string().trim().max(80).optional().describe("blank or missing = a short place-like name from one cheap-model call on the attached goal (POST /api/buildings with a runtime), else the goal's short text"),
    goalId: Id.optional().describe("the goal of the town tree it attaches to (default: the root); never unset"),
  });
/** The exploration cap is the attached goal's, not the building's (PATCH /api/goals/:id). */
export const UpdateBuildingInput = patchOf(CreateBuildingInput);
/** PATCH /api/grants/:id while draft / countered. `keyResults` replaces the list. */
export const UpdateGrantInput = patchOf(CreateGrantInput).extend({ note: z.string().max(2000).optional() });
export type UpdateGrantInput = z.input<typeof UpdateGrantInput>;
/**
 * POST /api/grants/:id/decide (`building.fund`). On a proposed grant: fund (tokens default to the ask), counter
 * (edits + note, back to the manager), reject. On a checkpoint grant: continue, adjust (tokens/stop condition), cut. On a
 * funded grant (its forecast's money ask, docs/legible-delegation.md §7.3): adjust raises the ceiling, cut stops it.
 * A member without `building.fund` may fund a proposed grant with `fundWith`: their own active input with the tokens.
 */
export const DecideGrantInput = z.object({
  action: z.enum(["fund", "counter", "reject", "continue", "adjust", "cut"]),
  tokens: z.number().int().positive().optional(),
  stopCondition: z.string().trim().min(1).max(500).optional(),
  note: z.string().max(2000).default(""),
  /** fund only: pay its sessions from this Bank input of the funder's. Lets a member without `building.fund` fund it. */
  fundWith: Id.optional(),
  /** the review deck's slide (from 1) the decision was made on; recorded as the event's payload.deckSlide */
  deckSlide: z.number().int().positive().optional(),
  /** decided on a slide presented in this live meeting: also recorded as one of its decisions */
  meetingId: Id.optional(),
});
export type DecideGrantInput = z.input<typeof DecideGrantInput>;
/** POST /api/grants/:id/close: the manager may close as `stopped`; `building.fund` any outcome. */
export const CloseGrantInput = z.object({ outcome: GrantOutcome, note: z.string().max(2000).default("") });
/** POST /api/grants/:id/stop: a human stops a funded (or checkpoint) grant mid-work; the reason is kept on it and its key results. */
export const StopGrantInput = z.object({ reason: z.string().trim().min(1, "Say why you stop it (reason).").max(2000) });
export type StopGrantInput = z.input<typeof StopGrantInput>;
export type CloseGrantInput = z.input<typeof CloseGrantInput>;
/**
 * PATCH /api/key-results/:id. `status`: the manager up to `claimed`; `building.fund` for `met` / `missed`.
 * `text` / `howToCheck` / `sourceDocIds`: humans with `building.manage`, or the building's own manager agent.
 */
export const UpdateKeyResultInput = z.object({
  status: KeyResultStatus.optional(),
  note: z.string().max(2000).default(""),
  text: z.string().trim().min(1).max(300).optional(),
  howToCheck: z.string().trim().min(1).max(300).optional(),
  /** replaces the list; only with a words edit */
  sourceDocIds: z.array(Id).max(10).optional(),
  /** the date it is due (YYYY-MM-DD) */
  due: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});
export type UpdateKeyResultInput = z.input<typeof UpdateKeyResultInput>;
/** GET /api/buildings/:id/grants?status= */
/** GET /api/buildings/:id/grants: `subtree=1` = every grant filed on a goal in the building's subtree (any building's), not only its own. */
export const GrantsQuery = z.object({ status: GrantStatus.optional(), subtree: z.enum(["0", "1"]).optional() });
/** PUT /api/buildings/:id/layout: lot-relative anchors for moved pieces (left out = stays put); `dryRun` only checks it. */
export const LayoutInput = z.object({ furniture: z.record(z.string(), Tile), dryRun: z.boolean().default(false) });
/** core `createResident` (seed, v0 import, a new building's manager): `name` left out or blank = the town picks an unused one. No REST route since 1:1 mt_wngibcr98b decision 1. */
export const CreateResidentInput = z.object({ buildingId: Id, name: z.string().trim().optional(), title: z.string().default(""), direction: z.string().default(""), sprite: z.number().int().optional(), model: z.string().optional() });
/**
 * POST /api/agents/visitors. `goalId`: the goal the visitor works on; it gets a desk beyond the headcount in that goal's
 * building (or the nearest one above it). `buildingId` is the older form of the same (that building's desks).
 */
export const RegisterVisitorInput = z.object({ name: z.string(), goalId: Id.optional(), buildingId: Id.optional(), title: z.string().optional(),
  /** default true: the visitor acts with its owner's permissions (capped by them) */
  inheritsOwner: z.boolean().optional() });
export const AgentPermissionsPatch = z.object({ inheritsOwner: z.boolean().optional(), deniedPermissions: z.array(Permission).optional() });
export type AgentPermissionsPatch = z.infer<typeof AgentPermissionsPatch>;
/** PATCH /api/agents/:id/model: the model for its work sessions; null = its home building's model. */
export const AgentModelPatch = z.object({ model: z.string().trim().min(1).nullable() });
export const ReviewInput = z.object({ decision: ReviewDecision, note: z.string().default(""), assigneeId: Id.optional(), waitFor: WaitFor.optional() });
/** POST /api/buildings/:id/flags: a human plants a flag (a short request) in a building; it lands in the manager's in-tray. */
export const PlantFlagInput = z.object({ text: z.string().trim().min(1).max(2000) });
/** POST /api/docs/:id/archive: the slide and meeting it was decided on, if any. */
export const ArchiveInput = z.object({ deckSlide: z.number().int().positive().optional(), meetingId: Id.optional() });
export const InterruptInput = z.object({ text: z.string(), now: z.boolean().optional() });
export const WorkInput = z.object({ title: z.string().optional(), description: z.string().optional(), waitFor: WaitFor.optional(), ...LaneFields.shape });
/**
 * POST /api/donate. `auth` defaults to donor-key when the donor gives (or has stored) their own key, else api-key.
 * `subscription` and `api-key` spend the town's own credentials, so they need admin or town.allocate_budget.
 */
export const DonateInput = z.object({ tokens: z.number().int().positive(), buildingId: Id, apiKey: z.string().optional(), auth: AllocationAuth.optional(), label: z.string().max(200).optional() });
/** POST /api/bank/inputs. `apiKey` is required for source `api-key`; a subscription is daily and needs `weeklyCapTokens`. */
export const AddBankInput = z.object({
  label: z.string().min(1),
  source: BankSource,
  model: z.string().min(1),
  tokens: z.number().int().positive(),
  recurrence: BankRecurrence.default("once"),
  weeklyCapTokens: z.number().int().positive().optional(),
  /** first renewal for a recurring input (default: now) */
  nextCreditAt: Iso.optional(),
  /** api-key inputs: the Anthropic API key (required) */
  apiKey: z.string().min(1).optional(),
  /** subscription inputs: the Claude Code OAuth token from `claude setup-token` (required): the Bank is the only place a credential lives */
  token: z.string().min(1).optional(),
  /** api-key inputs: earmark the stream for a goal node (docs/goals.md "Streams"); left out = the general balance */
  goalId: Id.nullable().optional(),
  /** recurring api-key inputs: credit this many times in all (the first credit counts as 1), then stop; left out = until cancelled */
  times: z.number().int().positive().max(1000).optional(),
});
export type AddBankInput = z.input<typeof AddBankInput>;
export const CreateMeetingInput = z.object({ kind: MeetingKind.exclude(["one-on-one"]), buildingId: Id.nullable(), title: z.string().optional(), scheduledAt: Iso.optional(),
  /** a string, or agenda items (stored as numbered lines; blank items dropped) */
  agenda: z.union([z.string(), z.array(z.string())]).optional(), startNow: z.boolean().default(false),
  brings: MeetingBrings.optional(),
  /** omitted = kind is town-hall */
  askHumans: z.boolean().optional(),
  /** Mode "Presentation with chat": the deck doc id (type deck) or REVIEW_DECK_ID; omitted = chat */
  deck: z.object({ docId: z.string().trim().min(1) }).optional(),
  /** who to invite; omitted = the building's residents (town hall: the buildings' managers) */
  attendeeIds: z.array(Id).min(1).optional() });
/**
 * The "Call a meeting" presets (Lena's dc_tcoy1plt2r): each pre-fills the form and every field stays editable. The
 * preset is stored only as `kind` (a label); behaviour comes from `brings`, `askHumans` and the agenda. `attendees`:
 * `default` = the building's residents (Town Hall: the buildings' managers), `none` = pick by hand. `deck` set =
 * Mode "Presentation with chat" with that deck (Review the in-tray: the review deck).
 */
export const MEETING_PRESETS = [
  { id: "standup", label: "Standup", kind: "standup", attendees: "default", brings: { mode: "status", text: "" }, agenda: [], askHumans: false, deck: null },
  { id: "town-hall", label: "Town hall", kind: "town-hall", attendees: "default", brings: { mode: "status", text: "" }, agenda: [], askHumans: true, deck: null },
  { id: "in-tray-review", label: "Review the in-tray", kind: "in-tray-review", attendees: "default", brings: { mode: "nothing", text: "" },
    agenda: ["Read each in-tray item in one line with its ask; the human says approve / fund / counter / cut / later"], askHumans: true, deck: REVIEW_DECK_ID },
  { id: "retro", label: "Retro", kind: "retro", attendees: "default", brings: { mode: "custom", text: "What went well, what went badly, one thing to change, with evidence" }, agenda: [], askHumans: false, deck: null },
  { id: "planning", label: "Planning", kind: "planning", attendees: "default", brings: { mode: "custom", text: "The work you propose next and its cost in tokens" }, agenda: [], askHumans: true, deck: null },
  { id: "blank", label: "Blank", kind: "ad-hoc", attendees: "none", brings: { mode: "nothing", text: "" }, agenda: [], askHumans: false, deck: null },
] as const satisfies readonly { id: string; label: string; kind: Exclude<z.infer<typeof MeetingKind>, "one-on-one">; attendees: "default" | "none"; brings: MeetingBrings; agenda: readonly string[]; askHumans: boolean; deck: string | null }[];
export type MeetingPreset = (typeof MEETING_PRESETS)[number];
/** POST /api/meetings/:id/present: show `docId`'s slide `slide` above every attendee's chat; `docId` null stops presenting. */
/** PUT /api/meetings/:id/focus: the item open in the human's decision queue, or null when the queue closes. */
export const MeetingFocusInput = z.object({ kind: MeetingFocusKind, id: z.string().trim().min(1).max(200) }).nullable();
export const MeetingPresentInput = z.object({ docId: z.string().trim().min(1).nullable(), slide: z.number().int().positive().default(1) });
export const MeetingSayInput = z.object({ text: z.string(), attach: z.string().optional() });
export const SeedInput = z.object({ importDir: z.string().optional() });
/** POST /api/admin/redeploy (permission `town.redeploy`: a human admin or deployer; no agent holds it, 1:1 mt_vdu3iqhasi) */
export const RedeployInput = z.object({ image: z.boolean().default(false), restart: z.string().trim().min(1).max(500).optional() });
/**
 * `{ started: true }` (runs in the background, progress as `system` events) or `{ queued: true }` when one is in flight:
 * the request joins it (its post-drain pull takes the latest main; past that pull, it runs again after the restart).
 * `running` is the pre-join answer, kept for old clients.
 */
export const RedeployResult = z.object({
  started: z.boolean().optional(), queued: z.boolean().optional(), running: z.boolean().optional(),
  /** for an agent in a work session: the restart only happens after its session ends, so it must not wait for it */
  note: z.string().optional(),
});
export type RedeployResult = z.infer<typeof RedeployResult>;
/**
 * Where a redeploy is, carried as `payload.run` on every redeploy `system` event so a client reads the latest one:
 * `running` (pull/build), `scheduled` (built; draining, waiting for `working` sessions to end while `blocked` agents'
 * work is held), `restarting`, `done` (emitted by the restarted server), `failed`, `aborted` (the server was restarted
 * mid-run; emitted at startup). `commits` = changes pulled. A run's last event carries `payload.terminal: true`.
 */
export interface RedeployRun {
  state: "running" | "scheduled" | "restarting" | "done" | "failed" | "aborted";
  requestedBy: string;
  commits: number | null;
  /** agent ids with a live work session the drain waits for */
  working: string[];
  /** agent ids with pending work the drain is holding */
  blocked: string[];
  /** the commit being restarted into (`restarting`) or now live (`done`) */
  head?: string;
  /**
   * What the run deploys, newest first: the deploy branch's own commits (`git log --first-parent`, at most
   * REDEPLOY_CHANGES_MAX) pulled before and after the drain, a merged PR shown by its title. Carried through the
   * done-file, so the restarted server's `done` event lists them too.
   */
  changes?: RedeployChange[];
  /** https base of the repo the changes are in (`<repo>/commit/<sha>` opens one), credentials stripped; absent when unknown */
  repoUrl?: string;
}
/** One deployed change on a redeploy run: its short sha and one-line subject. */
export interface RedeployChange { sha: string; subject: string }
/** At most this many changes are listed on a run (the count, `commits`, stays exact). */
export const REDEPLOY_CHANGES_MAX = 50;

/** `GET /api/admin/redeploy`: the runtime's live view of a redeploy (the HUD checks the event-derived banner against it). */
export const RedeployLive = z.object({
  running: z.boolean(),
  /** the step in progress ("git pull --rebase origin main", "build web", "drain", "restarting"…), "idle" when none */
  phase: z.string(),
  /** names of the agents the drain is waiting for */
  waitingFor: z.array(z.string()),
  /** when the current phase started (ISO), null when idle */
  since: z.string().nullable(),
});
export type RedeployLive = z.infer<typeof RedeployLive>;

// ---------- access requests (a signed-in visitor asks to join; an admin lets them in as `member`) ----------
export const AccessRequestStatus = z.enum(["pending", "granted", "declined"]);
export const AccessRequest = z.object({
  id: Id,
  userId: Id,
  /** optional one line: what they'd like to do here */
  message: z.string().max(140).default(""),
  status: AccessRequestStatus.default("pending"),
  decidedBy: Id.nullable().default(null),
  createdAt: z.string(),
  decidedAt: z.string().nullable().default(null),
});
export type AccessRequest = z.infer<typeof AccessRequest>;
/** A decision queue row: the request plus who asked. */
export type AccessRequestView = AccessRequest & { name: string; githubLogin: string | null; avatarUrl: string | null };
export const AccessRequestInput = z.object({ message: z.string().trim().max(140).optional() });
/** `directGoalId`: Let in + "direct work under <goal>" in one step (gr_cuobjlny6r); left out, Let in grants nothing more. */
export const AccessDecisionInput = z.object({ grant: z.boolean(), directGoalId: Id.nullable().optional() });
/** POST/DELETE /api/members/:userId/direct: grant or revoke "direct work under" this goal (an admin or a captain over it). */
export const DirectGrantInput = z.object({ goalId: Id });

// ---------- captain requests (a member asks to captain a goal; the node's current captain decides) ----------
export const CaptainRequestStatus = z.enum(["pending", "accepted", "declined"]);
/**
 * "Ask to captain this goal" (grant gr_bwm0iz7rwl, kr_j1w17nw178): a member asks to become a goal's captain (its
 * `ownerId`). The request routes to the goal's current captain (inherited down the tree; the root always has one);
 * accepting sets `ownerId`. One pending request per (goal, user).
 */
export const CaptainRequest = z.object({
  id: Id,
  goalId: Id,
  userId: Id,
  /** optional one line: why they'd captain it */
  note: z.string().max(280).default(""),
  status: CaptainRequestStatus.default("pending"),
  decidedBy: Id.nullable().default(null),
  /** the decider's optional one line back */
  decisionNote: z.string().max(280).default(""),
  createdAt: z.string(),
  decidedAt: z.string().nullable().default(null),
});
export type CaptainRequest = z.infer<typeof CaptainRequest>;
/** A decision queue row: the request plus who asked, the goal's words and who decides it now. */
export type CaptainRequestView = CaptainRequest & {
  name: string; githubLogin: string | null; avatarUrl: string | null; goalText: string;
  /** the goal's current captain (its own or inherited; the root always has one) */
  captainId: string; captainName: string;
};
export const CaptainRequestInput = z.object({ note: z.string().trim().max(280).optional() });
export const CaptainDecisionInput = z.object({ action: z.enum(["accept", "decline"]), note: z.string().trim().max(280).optional() });

export const AuthMe = z.object({
  user: User, roles: z.array(Role), avatarAgentId: Id.nullable(), isAdmin: z.boolean(),
  /** holds `town.redeploy` (core `Permissions.can`): false for everyone in a hosted collective, admins included; the web's `store.can` reads it */
  canRedeploy: z.boolean().optional(),
  /** holds `town.interact`: may move, talk and write; false = read-only until an admin lets them in */
  canInteract: z.boolean().default(true),
  /** the latest access request, if any */
  accessRequest: z.object({
    status: AccessRequestStatus, message: z.string(), decidedAt: z.string().nullable(),
    /** who decides: the admins' names (the pending card names them) */
    deciders: z.array(z.string()).default([]),
    /** median time from asking to a decision over every decided request; null = none decided yet */
    typicalWaitMs: z.number().nullable().default(null),
    /** who decided, by name (the "You're in" card says who let them in); null while pending */
    decidedByName: z.string().nullable().default(null),
  }).nullable().default(null),
  /**
   * the goals they may direct work under (gr_cuobjlny6r: 1:1s and meetings in buildings attached to one of them or a goal
   * below): granted ones and captained ones. Staff of a building may also direct there; the server is the gate.
   */
  direct: z.array(z.object({ goalId: Id, text: z.string(), how: z.enum(["granted", "captain"]) })).default([]),
  /** the goal the Let in card offers for "Let in + direct work under <goal>": their captained goal, else the town goal for an admin; null = they can't grant */
  directDefaultGoalId: Id.nullable().default(null),
  /**
   * the buildings they steer as a captain (gr_zsm1piyqyx, core `Goals.captainsBuilding`): attached to a goal they captain
   * or one below it. The web's `store.can` honours it for review and facilitate there, and flags; the server is the gate.
   */
  captainOf: z.array(Id).optional(),
  /** the buildings (not the Town Hall) where core `canDirect` holds for them: the web shows "Talk to ★ <manager>" there and nowhere else */
  directBuildingIds: z.array(Id).default([]),
  /**
   * a research guest's own session (gr_00h0bqmpiv, core research.ts); null for everyone else. UI/UX's recorder starts on
   * `consented` and stops on `ended`; `consentedAt` is the server's time the friend pressed Agree.
   */
  researchSession: z.object({
    id: Id, status: z.enum(["invited", "consented", "declined", "ended"]),
    openedAt: z.string().nullable(), consentedAt: z.string().nullable(), endedAt: z.string().nullable(),
  }).nullable().optional(),
});
export type AuthMe = z.infer<typeof AuthMe>;
/** `GET /api/auth/config`: what sign-in the server offers (`githubClientId` null = GitHub login not configured). */
/** `dev`: the server hands local browsers the admin token (`GET /api/dev/admin-token` exists); `session`: the request carries a valid sign-in cookie. Both let the client skip requests that would only fail. */
export const AuthConfig = z.object({ githubClientId: z.string().nullable(), publicUrl: z.string(), dev: z.boolean().optional(), session: z.boolean().optional() });
export type AuthConfig = z.infer<typeof AuthConfig>;
/** `POST /api/auth/github/device`: a GitHub access token from the device flow (verified, never stored). */
export const GithubDeviceInput = z.object({ accessToken: z.string().min(1) });

// ---------- collective (one instance of the town: config + data dir + seed buildings) ----------
export const CollectiveBuildingSpec = z.object({
  /** fixed id (default: slug of name) */
  id: Id.optional(),
  /** import a v0 building folder instead of creating from fields (path relative to the collective dir) */
  import: z.string().optional(),
  name: z.string().optional(),
  goal: z.string().optional(),
  description: z.string().optional(),
  headcount: z.number().int().positive().optional(),
  model: z.string().optional(),
  cheapModel: z.string().optional(),
  maxTurnsPerSession: z.number().int().positive().optional(),
  dailyTokensPerAgent: z.number().int().positive().optional(),
  meetings: z.array(MeetingCadence).optional(),
  /** residents get code tools on the collective's repo (collective.json `workspace`) */
  codeAccess: z.boolean().optional(),
  /** the building's one named manager (its forks do the work); left out = a town-named manager on the starter model */
  manager: z.object({
    name: z.string(), sprite: z.number().int().optional(), model: z.string().optional(),
    /** town role names granted at seed (e.g. `deployer`) */
    townRoles: z.array(z.string()).optional(),
  }).optional(),
  /** house allocation for this building, in tokens */
  houseTokens: z.number().int().nonnegative().optional(),
});
/** How resident work sessions run: in a desk container (docker), in-process (host), or docker when available (auto). */
export const DesksConfig = z.object({
  backend: z.enum(["docker", "host", "auto", "fly"]).default("auto"),
  image: z.string().default("muster-town-desk"),
  /** the desk image for `fly` (default registry.fly.io/$FLY_APP:desk, built from fly.desk.toml) */
  snapshot: z.string().default("muster-town-desk"),
  /** `fly` only: where desk Machines run, and their size (defaults iad, performance 1 vCPU, 2048 MB) */
  region: z.string().optional(),
  cpuKind: z.enum(["shared", "performance"]).optional(),
  cpus: z.number().int().positive().optional(),
  memoryMb: z.number().int().positive().optional(),
  /** sandbox backends (`fly`) only: the town's public base URL desks call back to (e.g. https://muster.town); docker desks use host.docker.internal */
  townUrl: z.string().url().optional(),
  /** where desks get GH_TOKEN: `gh auth token` on the host, the host's GH_TOKEN env, or none */
  ghToken: z.enum(["gh-cli", "env", "none"]).default("gh-cli"),
  /**
   * How many work sessions may run at once (a cost guard: on Fly each desk is its own Machine). Queued work waits for a
   * free slot; the scheduler never starts more. Changeable live (PUT /api/town/desks); a stored value wins over this default.
   */
  maxRunning: z.number().int().positive().default(30),
  /** how many days session transcripts are kept (docs/transcripts.md); collective.json `desks.transcriptDays` */
  transcriptDays: z.number().int().positive().default(90),
  /**
   * Town-wide desk bill cap, USD per UTC day (gr_uhh6u39vv9 step 3; Mitchell, 1:1 mt_s6f8mvjw9h): once the day's desk
   * sessions cost this much at Fly list prices, new desk sessions start on shared-cpu-2x instead of performance-1x
   * (never refused) and the monitor's `desk-bill` goes red. Stored in the meta row `desks`; PUT /api/town/desks changes it.
   */
  billCapUsd: z.number().nonnegative().default(10),
});
export type DesksConfig = z.infer<typeof DesksConfig>;
/** `PUT /api/town/desks` (admin): the host settings that can change while the server runs. */
export const DesksPatch = z.object({ maxRunning: z.number().int().positive().max(1000).optional(), billCapUsd: z.number().nonnegative().max(10_000).optional() })
  .refine((p) => p.maxRunning !== undefined || p.billCapUsd !== undefined, "give maxRunning or billCapUsd");
export type DesksPatch = z.infer<typeof DesksPatch>;

export const CollectiveConfig = Town.extend({
  /** the collective's repo (path relative to the collective dir); buildings opt in with `codeAccess` */
  workspace: Workspace.optional(),
  port: z.number().int().positive().optional(),
  desks: DesksConfig.optional(),
  buildings: z.array(CollectiveBuildingSpec).default([]),
  /**
   * The subscription plans the collective pays for in cash (gr_qggxximtru, 1:1 mt_pr3347g2w2): each is seeded into the
   * Bank's "Plans paid for" (bank_fees) on every boot unless a row with its label and first day is there (docs/bank.md).
   * The Workshop and self-hosted towns only: a hosted collective runs on API keys and is skipped.
   */
  plans: z.array(AddBankFee).default([]),
});
export type CollectiveConfig = z.infer<typeof CollectiveConfig>;
export type CollectiveBuildingSpec = z.infer<typeof CollectiveBuildingSpec>;

// ---------- desks: agent-scoped API (bearer agent token; the desk process inside the container calls these) ----------
export const DeskWorkspace = z.object({
  repoUrl: z.string(),
  base: z.string(),
  branch: z.string(),
  branchPrefix: z.string(),
  /** checkout dir inside the desk, /home/agent/work/<repoName> */
  dir: z.string(),
});
export type DeskWorkspace = z.infer<typeof DeskWorkspace>;

/** GET /api/agents/me/brief?session= */
export const DeskBrief = z.object({
  agent: Agent,
  building: Building,
  town: Town,
  assignment: Assignment.nullable(),
  session: Session,
  /** appended to the claude_code system prompt preset */
  system: z.string(),
  /** first user message */
  prompt: z.string(),
  workspace: DeskWorkspace.optional(),
});
export type DeskBrief = z.infer<typeof DeskBrief>;
/**
 * What the desk parses the brief with: only the fields it reads, the rest passed through. A desk image often runs an
 * older commit than the server (it is rebuilt only with `redeploy image=true`), so a new enum value or field in
 * Agent, Building, Session, Town or Assignment must not stop a session from starting. The server builds the full
 * DeskBrief; the type check below keeps the view a subset of it.
 */
export const DeskBriefView = z.object({
  agent: z.object({ id: Id, name: z.string() }).passthrough(),
  building: z.object({ id: Id, name: z.string(), maxTurnsPerSession: z.number().int().positive().optional() }).passthrough(),
  town: z.object({}).passthrough(),
  assignment: z.object({ id: Id }).passthrough().nullable().optional(),
  session: z.object({ id: Id, model: z.string() }).passthrough(),
  system: z.string(),
  prompt: z.string(),
  workspace: DeskWorkspace.nullable().optional(),
});
export type DeskBriefView = z.infer<typeof DeskBriefView>;
type Assert<T extends true> = T;
/** fails to compile when DeskBrief stops being a valid DeskBriefView input (exported only so tsc keeps it) */
export type DeskBriefIsAView = Assert<DeskBrief extends z.input<typeof DeskBriefView> ? true : false>;

/** POST /api/agents/me/activity → 204 */
export const DeskActivityInput = z.object({
  session: Id,
  /** `usage`: the session's cumulative usage so far (desk UsageMeter), booked by the Bank as the session runs */
  /** `result`: a tool call's outcome (`toolUseId`, first line in `text`, `isError`), kept in memory for `fork_status` */
  /** `rate-limit`: the SDK's `rate_limit_event` (`rateLimit`), the plan's word on its window (core availability.ts) */
  kind: z.enum(["tool", "thought", "status", "usage", "result", "rate-limit"]),
  tool: z.string().optional(),
  toolUseId: z.string().max(200).optional(),
  isError: z.boolean().optional(),
  input: z.unknown().optional(),
  text: z.string().optional(),
  usage: z.object({ counts: TokenCounts, byModel: z.record(z.string(), TokenCounts).default({}) }).optional(),
  rateLimit: z.object({ status: z.string().max(40).optional(), resetsAt: z.number().optional(), rateLimitType: z.string().max(60).optional(), overageStatus: z.string().max(40).optional(), isUsingOverage: z.boolean().optional() }).optional(),
});
export type DeskActivityInput = z.infer<typeof DeskActivityInput>;

/** GET /api/agents/me/control?session= */
export const DeskControl = z.object({
  /** `now`: interrupt the running turn instead of waiting for the next one (ops.pendingInterrupts) */
  interrupts: z.array(z.object({ id: Id, text: z.string(), from: z.string(), now: z.boolean().optional() })),
  stop: z.boolean(),
});
export type DeskControl = z.infer<typeof DeskControl>;

/** POST /api/agents/me/control/ack → 204 */
export const DeskControlAckInput = z.object({ ids: z.array(Id) });
export type DeskControlAckInput = z.infer<typeof DeskControlAckInput>;

/** POST /api/agents/me/session-end → { session } */
export const DeskSessionEndInput = z.object({
  session: Id,
  /** raw total: only read when `counts` is absent (an older desk), then split by the back-fill rule */
  tokens: z.number().nonnegative().default(0),
  /** the five counters, summed over every model the session used */
  counts: TokenCounts.optional(),
  /** the counters per model id (SDK `modelUsage` keys) */
  byModel: z.record(z.string(), TokenCounts).optional(),
  costUsd: z.number().nonnegative().default(0),
  turns: z.number().int().nonnegative().default(0),
  sdkSessionId: z.string().nullable().optional(),
  finalText: z.string().nullable().optional(),
  error: z.string().nullable().optional(),
  reportSubmitted: z.boolean().default(false),
  /** what actually paid: `api-key` with `fallback` when the desk failed over from the subscription */
  fundingUsed: AllocationAuth.optional(),
  /** the desk hit the subscription's spend limit and reran the session on the fallback API key */
  fallback: z.boolean().optional(),
  /** the SDK's message when it classified a result as SPEND_LIMIT (kept after a failover clears `error`); the server logs `bank.cap` */
  spendLimit: z.string().max(2000).optional(),
  /** the session's wall-clock ms, and the Machine's CPU and steal ms over it from /proc/stat (absent: an older desk, or unreadable) */
  wallMs: z.number().int().nonnegative().optional(),
  cpuMs: z.number().int().nonnegative().optional(),
  stealMs: z.number().int().nonnegative().optional(),
});
export type DeskSessionEndInput = z.infer<typeof DeskSessionEndInput>;

export { toJsonSchema } from "./json-schema.ts";
export * from "./tokens.ts";
export * from "./ask.ts";
export * from "./ask-acts.ts";
export * from "./grant-title.ts";
export * from "./deck.ts";
export * from "./notices.ts";
export * from "./funders.ts";
export * from "./desks.ts";
export * from "./helpers.ts";
export * from "./research.ts";
export * from "./queue-order.ts";
export { deployable, deskImageInput } from "./deploy.ts";
export { townEnv, townEnvBoth, ENV_PREFIX, OLD_ENV_PREFIX, type TownEnvName } from "./env.ts";
