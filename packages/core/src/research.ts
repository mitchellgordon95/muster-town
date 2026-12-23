/**
 * UX research mode (grant gr_00h0bqmpiv step 1): an admin mints a one-use link (`/research/<token>`, 48 h) for one friend.
 * Opening it makes a guest user (no GitHub, the town `visitor` role only: no member or admin rights) and binds the link to
 * that browser; a second open anywhere else is refused. The friend sees the consent screen first: Agree starts the session
 * (`consented`, recording may start: UI/UX's recorder reads `/api/me.researchSession`), Decline ends it (`declined`, the
 * plain homepage, signed out). A consented session ends when the friend presses Stop (`ended`).
 * The token is never stored, only its sha256.
 *
 * Pure core (AGENTS.md rule 8): `linkVerdict` and `consentStep` take a row and the time and return what happens;
 * `mintResearchLink`, `openResearchLink`, `answerResearch` and the reads are the shell on `world.db`, with the clock passed in.
 */
import { createHash, randomBytes } from "node:crypto";
import { createUser } from "./entities.ts";
import { AppError } from "./errors.ts";
import { townRoleId } from "./permissions.ts";
import { newId } from "./util.ts";
import type { World } from "./world.ts";

/** How long a minted link may be opened. */
export const RESEARCH_LINK_HOURS = 48;
const RESEARCH_STATUSES = ["invited", "consented", "declined", "ended"] as const;
type ResearchStatus = (typeof RESEARCH_STATUSES)[number];

/** One research session: one link, one friend. `userId` is the guest made when the link was first opened. */
export interface ResearchSessionRow {
  id: string;
  friendName: string;
  createdBy: string;
  createdAt: string;
  expiresAt: string;
  openedAt: string | null;
  userId: string | null;
  status: ResearchStatus;
  consentedAt: string | null;
  declinedAt: string | null;
  endedAt: string | null;
}

/** What `/api/me` carries for the friend's guest user (null for everyone else): the recorder starts on `consented`, stops on `ended`. */
export interface ResearchSessionView { id: string; status: ResearchStatus; openedAt: string | null; consentedAt: string | null; endedAt: string | null }

const hashOf = (token: string) => createHash("sha256").update(token).digest("hex");
/** A link token's shape: base64url, what `mintResearchLink` makes (32 chars). */
const TOKEN = /^[A-Za-z0-9_-]{20,80}$/;

/** Why a link is refused, in the words the refusal page shows. */
export const REFUSED: Record<"unknown" | "expired" | "used" | "signedIn", string> = {
  unknown: "This research link is not valid. Ask the person who sent it for a new one.",
  expired: "This research link has expired. Links work for 48 hours. Ask the person who sent it for a new one.",
  used: "This research link was already opened. Each link opens once, in one browser. Ask the person who sent it for a new one.",
  signedIn: "You are already signed in to Muster Town in this browser. Open the link in a private window instead. The link has not been used, so it still works.",
};

/**
 * Opening a link (pure): the consent screen (`first`: the first open, which makes the guest) or a refusal. The browser that
 * first opened it (its session is the guest, `viewerUserId`) sees the consent screen again until it answers; anyone else,
 * and that browser after it answered, is refused as `used`. An unopened link past `expiresAt` is `expired`. An unopened
 * link opened by a browser already signed in as someone (`viewerUserId`, the admin who made it) is refused as `signedIn`
 * and stays unopened: the first open would otherwise swap that browser's session for the guest's without saying so.
 */
export function linkVerdict(row: Pick<ResearchSessionRow, "expiresAt" | "openedAt" | "userId" | "status"> | null, o: { now: number; viewerUserId: string | null }):
  { ok: true; first: boolean } | { ok: false; reason: keyof typeof REFUSED } {
  if (!row) return { ok: false, reason: "unknown" };
  if (row.openedAt) {
    return row.status === "invited" && o.viewerUserId != null && o.viewerUserId === row.userId ? { ok: true, first: false } : { ok: false, reason: "used" };
  }
  if (o.now >= Date.parse(row.expiresAt)) return { ok: false, reason: "expired" };
  // a signed-in browser (the admin who made the link, testing it) would lose its own session to the guest: refuse, unused
  return o.viewerUserId != null ? { ok: false, reason: "signedIn" } : { ok: true, first: true };
}

/** The friend's answer (pure): `agree` and `decline` from `invited`, `end` from `consented`; the fields to set, or why not. */
export function consentStep(row: Pick<ResearchSessionRow, "status">, action: "agree" | "decline" | "end", nowIso: string):
  { ok: true; set: Partial<Pick<ResearchSessionRow, "status" | "consentedAt" | "declinedAt" | "endedAt">> } | { ok: false; why: string } {
  if (action === "end") {
    return row.status === "consented" ? { ok: true, set: { status: "ended", endedAt: nowIso } } : { ok: false, why: `This research session is ${row.status}: only a running session can be stopped.` };
  }
  if (row.status !== "invited") return { ok: false, why: `This research session was already answered (${row.status}).` };
  return action === "agree" ? { ok: true, set: { status: "consented", consentedAt: nowIso } } : { ok: true, set: { status: "declined", declinedAt: nowIso } };
}

const view = (r: ResearchSessionRow): ResearchSessionView => ({ id: r.id, status: r.status, openedAt: r.openedAt, consentedAt: r.consentedAt, endedAt: r.endedAt });

/** A session by id (UI/UX's recorder routes check the writer against `userId`). */
export function researchSession(world: World, id: string): ResearchSessionRow | null {
  return (world.db.prepare("SELECT * FROM research_sessions WHERE id = ?").get(id) as ResearchSessionRow | undefined) ?? null;
}

/** Every session, newest first (the admin's list; the token is never in it). */
export function researchSessions(world: World): ResearchSessionRow[] {
  return world.db.prepare("SELECT * FROM research_sessions ORDER BY createdAt DESC, rowid DESC LIMIT 200").all() as ResearchSessionRow[];
}

/** The guest's own session for `/api/me`: the latest one bound to this user, or null (everyone who is not a research guest). */
export function researchSessionOf(world: World, userId: string): ResearchSessionView | null {
  const r = world.db.prepare("SELECT * FROM research_sessions WHERE userId = ? ORDER BY openedAt DESC, rowid DESC LIMIT 1").get(userId) as ResearchSessionRow | undefined;
  return r ? view(r) : null;
}

/**
 * The town's test account (GitHub dungeonrpg99-ops, the MUSTER_TEST_GH_TOKEN login, skill test-account-live-check) may
 * also mint links until `until`, so agents can run the research path end to end without an admin's click. Temporary, on
 * Mitchell's word declining dry-run request dc_rezri99ptw (2026-12-23): "you have permission to temporarily drop the admin
 * requirement to do end-to-end testing". Matched on the GitHub id (a login can be renamed and taken), never on a name.
 */
export const RESEARCH_TEST_MINTER = { githubId: 353180121, login: "dungeonrpg99-ops", until: "2027-01-31T00:00:00Z" } as const;

/** May this user make a research link now: an admin, or the test account before `RESEARCH_TEST_MINTER.until`. */
export function canMintResearchLink(world: World, userId: string, now: number): boolean {
  if (world.permissions.isUserAdmin(userId)) return true;
  return world.users.get(userId)?.githubId === RESEARCH_TEST_MINTER.githubId && now < Date.parse(RESEARCH_TEST_MINTER.until);
}

/** An admin (or the test account, `canMintResearchLink`) makes a link for one friend: the session row and the token (shown once; only its hash is kept). */
export function mintResearchLink(world: World, adminUserId: string, friendName: string, o: { now: number }): { session: ResearchSessionRow; token: string } {
  if (!canMintResearchLink(world, adminUserId, o.now)) world.permissions.requireAdmin({ kind: "user", id: adminUserId }, "Only an admin can make a research link.");
  const name = friendName.replace(/\s+/g, " ").trim().slice(0, 60);
  if (!name) throw new AppError("bad_request", "Give the friend's name.");
  const token = randomBytes(24).toString("base64url");
  const row: ResearchSessionRow = {
    id: newId("rx"), friendName: name, createdBy: adminUserId, createdAt: new Date(o.now).toISOString(),
    expiresAt: new Date(o.now + RESEARCH_LINK_HOURS * 3_600_000).toISOString(),
    openedAt: null, userId: null, status: "invited", consentedAt: null, declinedAt: null, endedAt: null,
  };
  world.db.prepare("INSERT INTO research_sessions (id, tokenHash, friendName, createdBy, createdAt, expiresAt, status) VALUES (?, ?, ?, ?, ?, ?, 'invited')")
    .run(row.id, hashOf(token), row.friendName, row.createdBy, row.createdAt, row.expiresAt);
  return { session: row, token };
}

/**
 * Open a link. The first open makes the guest: a user with no GitHub holding only the town `visitor` role, named as the
 * admin named the friend, and binds the link to it (the caller sets that user's session cookie). The same browser may open
 * it again until it answers; anything else is refused (AppError forbidden, `REFUSED` words).
 */
export function openResearchLink(world: World, token: string, o: { now: number; viewerUserId: string | null }): { session: ResearchSessionRow; userId: string; first: boolean } {
  return world.transaction(() => {
    const row = TOKEN.test(token) ? (world.db.prepare("SELECT * FROM research_sessions WHERE tokenHash = ?").get(hashOf(token)) as ResearchSessionRow | undefined) ?? null : null;
    const v = linkVerdict(row, o);
    if (!v.ok) throw new AppError(v.reason === "unknown" ? "not_found" : v.reason === "signedIn" ? "conflict" : "forbidden", REFUSED[v.reason]);
    if (!v.first) return { session: row!, userId: row!.userId!, first: false };
    world.permissions.ensureTownRoles();
    const { user } = createUser(world, row!.friendName);
    world.permissions.grant({ kind: "user", id: user.id }, townRoleId("visitor"));
    const openedAt = new Date(o.now).toISOString();
    world.db.prepare("UPDATE research_sessions SET openedAt = ?, userId = ? WHERE id = ?").run(openedAt, user.id, row!.id);
    return { session: { ...row!, openedAt, userId: user.id }, userId: user.id, first: true };
  });
}

/** The guest answers the consent screen (agree or decline), or stops a running session (end). */
export function answerResearch(world: World, userId: string, action: "agree" | "decline" | "end", o: { now: number }): ResearchSessionView {
  const r = world.db.prepare("SELECT * FROM research_sessions WHERE userId = ? ORDER BY openedAt DESC, rowid DESC LIMIT 1").get(userId) as ResearchSessionRow | undefined;
  if (!r) throw new AppError("not_found", "You have no research session.");
  const step = consentStep(r, action, new Date(o.now).toISOString());
  if (!step.ok) throw new AppError("conflict", step.why);
  const next = { ...r, ...step.set };
  world.db.prepare("UPDATE research_sessions SET status = ?, consentedAt = ?, declinedAt = ?, endedAt = ? WHERE id = ?").run(next.status, next.consentedAt, next.declinedAt, next.endedAt, r.id);
  return view(next);
}
