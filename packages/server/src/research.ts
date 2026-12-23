/**
 * UX research mode, the friend link (grant gr_00h0bqmpiv step 1; core research.ts). Root app only.
 * - `POST /api/research/links {friendName}` (an admin, or until 2027-01-31 the town's test account: core
 *   `RESEARCH_TEST_MINTER`, Mitchell's permission on dc_rezri99ptw): a one-use link `/research/<token>`, 48 h; the token is in this reply only.
 * - `GET /api/research`, `GET /api/research/:id` (`requireResearchReader`: an admin, or a resident agent of this collective, i.e. a
 *   manager or its fork, never a visitor's agent; Mitchell on ask ak_7fug8o7bqd, 2026-12-06): the sessions, never their tokens.
 *   The agents transcribe and summarize a session and pick out where the friend got confused; the consent screen says so.
 * - `GET /research/:token`: the first open makes a guest (no GitHub, `visitor` only), signs this browser in as it and shows the
 *   consent screen; the same browser may reload it until it answers; any other open is refused with a plain page.
 * - `POST /research/agree` → the Workshop, recording may start (`/api/me.researchSession.status` "consented").
 *   `POST /research/decline` → the plain homepage, signed out. `POST /api/research/end`: the friend's Stop.
 * - `GET /api/research/guide`, `POST /api/research/guide {text, screen}` (the guest, step 2; core research-guide.ts): the guide
 *   chat in the sidebar. The question is saved with the friend's screen, the runtime's cheap model answers (runtime guide.ts),
 *   the answer is saved; both lines carry the server's time. One question at a time per session. The reader's
 *   `GET /api/research/:id` carries the whole transcript.
 * - Step 3, voice: `GET /api/research/guide` says `voice: "live" | "browser"` (live when the collective secret RESEARCH_VOICE_KEY
 *   is set). `POST /api/research/guide {voice: true}` is a question the browser's speech wrote down (the answer is read
 *   aloud there). `POST /api/research/voice {screen}` (live): notes "Voice on.", mints a one-minute OpenAI client key with the
 *   guide's instructions and returns it (the real key never leaves the server); `POST /api/research/voice/lines {speaker,
 *   text, screen}`: each side of the call as written down. Both carry `voice` in the transcript.
 * - The first session (grant gr_7u3lm88fqt; core research-tasks.ts): `GET /api/research/guide` also says which of the three
 *   tasks are ticked (`tasks`); `POST /api/research/tasks {task, done}` ticks or unticks one (a `task` line in the transcript);
 *   `POST /api/research/end {answers}` saves the two closing answers (`answer` lines) and stops, in one step.
 * The friend POSTs are on the write gate's allowlist (context.ts): a guest has no `town.interact`.
 */
import { addVoiceLine, answerResearch, AppError, CLOSING_ANSWER_MAX_CHARS, endWithAnswers, tasksDone, tickTask, beginGuideTurn, beginVoice, endGuideTurn, findManual, GUIDE_MAX_CHARS, guideChatOf, isAppError, isAutomatedClient, mintResearchLink, openResearchLink, researchSession, researchSessions, researchTranscript, type TranscriptLine, VOICE_KEY_SECRET, voiceNote, type World } from "@muster-town/core";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { clearSessionCookie, sessionCookie, type AuthSettings } from "./auth/index.ts";
import { parse, requireUser, WEB_BASE } from "./context.ts";
import { esc } from "@muster-town/schema";

const MintInput = z.object({ friendName: z.string().trim().min(1).max(60) });
const GuideInput = z.object({ text: z.string().max(GUIDE_MAX_CHARS * 2), screen: z.string().max(20_000).default(""), voice: z.boolean().default(false) });
const VoiceInput = z.object({ screen: z.string().max(20_000).default("") });
const TaskInput = z.object({ task: z.number().int(), done: z.boolean().default(true) });
const EndInput = z.object({ answers: z.array(z.string().max(CLOSING_ANSWER_MAX_CHARS * 2)).max(5).optional() });
const VoiceLineInput = z.object({ speaker: z.string().max(10), text: z.string().max(8000), screen: z.string().max(20_000).default("") });
/** A line as the friend sees it in their chat: no screen, no id. */
const chatLine = (l: TranscriptLine) => ({ at: l.at, speaker: l.speaker, text: l.text, voice: l.voice });
/** How long the browser has to open the live call with the client key the server mints, in seconds. */
const CLIENT_KEY_SECONDS = 60;

/**
 * Mint a client key for one live voice call (OpenAI realtime `POST /v1/realtime/client_secrets`). The secret key stays
 * here; the browser gets only `value`, good for CLIENT_KEY_SECONDS to start the call. Never logs either key.
 */
async function mintClientKey(apiKey: string, session: unknown): Promise<{ value: string; expiresAt: number }> {
  const r = await fetch("https://api.openai.com/v1/realtime/client_secrets", {
    method: "POST",
    headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
    body: JSON.stringify({ expires_after: { anchor: "created_at", seconds: CLIENT_KEY_SECONDS }, session }),
    signal: AbortSignal.timeout(15_000),
  });
  const body = await r.json().catch(() => null) as { value?: string; expires_at?: number; error?: { message?: string } } | null;
  if (!r.ok || !body?.value) throw new Error(`speech service ${r.status}: ${body?.error?.message ?? "no client key"}`);
  return { value: body.value, expiresAt: body.expires_at ?? 0 };
}

const CSS = `body{margin:0;background:#e9e4d8;color:#22201c;font:17px/1.55 system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:34rem;margin:3rem auto;padding:1.6rem 1.8rem;background:#fbf8f1;border:1px solid #cfc6b4;border-radius:6px;box-shadow:0 2px 0 #cfc6b4}
h1{font-size:1.5rem;margin:0 0 .6rem}h2{font-size:1rem;margin:1.2rem 0 .3rem}ul{margin:.2rem 0;padding-left:1.2rem}p{margin:.4rem 0}
.acts{display:flex;gap:.8rem;margin-top:1.4rem;flex-wrap:wrap}form{margin:0}
button{font:inherit;padding:.55rem 1.2rem;border-radius:4px;border:1px solid #8a7f6c;background:#fff;cursor:pointer}
button.primary{background:#2b5d8a;border-color:#2b5d8a;color:#fff}.muted{color:#6b6458;font-size:.9rem}
@media (max-width:600px){main{margin:0;border:0;border-radius:0;min-height:100vh;box-sizing:border-box}}`;

function page(title: string, body: string): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><title>${esc(title)}</title><style>${CSS}</style></head>
<body><main>${body}</main></body></html>`;
}

/** The consent screen: what is recorded, who sees it, how to stop; Agree and Decline. Agree is the primary button. */
function consentPage(friendName: string): string {
  return page("Muster Town: before you start", `
<h1>Hi ${esc(friendName)}, before you start</h1>
<p>You are invited to try Muster Town and tell us where it is confusing. Nothing starts until you press Agree.</p>
<h2>What is recorded</h2>
<ul>
<li>Your screen in Muster Town and your clicks, while this tab is open.</li>
<li>What you write to the guide, and what it writes back.</li>
<li>Your voice and the guide's voice, only when you turn voice on.</li>
</ul>
<p class="muted">Nothing outside this tab is recorded. Do not type passwords or private details.</p>
<h2>Who sees it</h2>
<p>The admins of this collective, and its AI agents. The agents write down and sum up your session, and pick out where you got confused.</p>
<p>Short quotes, without your name, may appear in a report inside the town. The recording itself is not public.</p>
<h2>How to stop</h2>
<p>Press Stop in the research bar at any time, or close the tab. Recording stops at once.</p>
<p class="muted">You join as a guest: no account, and you can look around but not change anything.</p>
<div class="acts">
<form method="post" action="/research/agree"><button class="primary" type="submit">Agree and start</button></form>
<form method="post" action="/research/decline"><button type="submit">Decline</button></form>
</div>`);
}

/**
 * A chat app's link preview fetches the link before the friend taps it (iMessage, Slack, WhatsApp, Telegram, Discord...),
 * and so would a HEAD: neither may use up the one open. Crawlers and scripts (core `isAutomatedClient`) count as previewers too.
 */
const PREVIEWER = /WhatsApp|TelegramBot|Twitterbot|LinkedInBot|Discordbot|Slack|SkypeUriPreview|Iframely|Embedly|redditbot|Mastodon|Signal|Viber|Line\//i;
const isLinkPreview = (method: string, userAgent: string | undefined) => method === "HEAD" || isAutomatedClient(userAgent) || PREVIEWER.test(userAgent ?? "");
const previewPage = () => page("Muster Town: research invitation", `<h1>An invitation to try Muster Town</h1><p>Open this link in your web browser to start.</p>`);

/** A refused link: why, and the way to the homepage. */
function refusedPage(why: string): string {
  return page("Muster Town: research link", `<h1>This link cannot be used</h1><p>${esc(why)}</p><p><a href="/">Go to the Muster Town homepage</a></p>`);
}

/**
 * Who may read a research session (its transcript, its recording): an admin, or a resident agent of this collective (a
 * building's manager or one of its forks), so the report on a session is written without a human click. A visitor's
 * agent (a stranger's own) and every other signed-in human are refused. Writes are not opened by this.
 */
export function requireResearchReader(world: World, req: FastifyRequest): void {
  const a = req.auth;
  if (!a) throw new AppError("unauthorized", "Missing or invalid bearer token.");
  if (a.kind === "agent") {
    if (a.agent.kind === "resident" && a.agent.status !== "banned") return;
    throw new AppError("forbidden", "Only an admin or the collective's own agents see research sessions.");
  }
  world.permissions.requireAdmin({ kind: "user", id: a.user.id }, "Only an admin or the collective's own agents see research sessions.");
}

export function researchRoutes(o: { world: World; auth: AuthSettings; now?: () => number }) {
  const { world, auth } = o;
  const now = o.now ?? Date.now;
  const viewer = (req: FastifyRequest) => (req.auth?.kind === "user" ? req.auth.user.id : null);
  /** research sessions whose guide is answering now: one question at a time */
  const asking = new Set<string>();
  return async (app: FastifyInstance) => {
    // the consent forms post with an empty urlencoded body
    app.addContentTypeParser("application/x-www-form-urlencoded", { parseAs: "string" }, (_req, body, done) => done(null, body));

    app.post("/api/research/links", async (req, reply) => {
      const user = requireUser(req);
      const { friendName } = parse(MintInput, req.body);
      const { session, token } = mintResearchLink(world, user.id, friendName, { now: now() });
      reply.header("cache-control", "private, no-store");
      return reply.code(201).send({ session, url: `${auth.publicUrl}/research/${token}` });
    });
    app.get("/api/research", async (req, reply) => {
      requireResearchReader(world, req);
      reply.header("cache-control", "private, no-store");
      return { sessions: researchSessions(world) };
    });
    app.get<{ Params: { id: string } }>("/api/research/:id", async (req, reply) => {
      requireResearchReader(world, req);
      const s = researchSession(world, req.params.id);
      if (!s) throw new AppError("not_found", `No research session ${req.params.id}.`);
      reply.header("cache-control", "private, no-store");
      return { session: s, transcript: researchTranscript(world, s.id) };
    });

    app.get("/api/research/guide", async (req, reply) => {
      const user = requireUser(req);
      reply.header("cache-control", "private, no-store");
      const lines = guideChatOf(world, user.id)?.lines ?? [];
      return { lines: lines.filter((l) => l.speaker !== "task" && l.speaker !== "answer").map(chatLine), tasks: tasksDone(lines), voice: world.secrets.value(VOICE_KEY_SECRET) ? "live" : "browser" };
    });
    app.post("/api/research/guide", async (req, reply) => {
      const user = requireUser(req);
      const input = parse(GuideInput, req.body);
      const chat = guideChatOf(world, user.id);
      if (chat && asking.has(chat.researchId)) throw new AppError("conflict", "The guide is still answering your last question.");
      const turn = beginGuideTurn(world, user.id, { ...input, manual: findManual(world)?.body ?? "" }, { now: now() });
      asking.add(turn.session.id);
      try {
        const out = app.runtime?.askGuide ? await app.runtime.askGuide(turn.call) : { text: "", error: "no runtime" };
        if (out.error) req.log.warn({ researchId: turn.session.id, error: out.error }, "research guide could not answer");
        const answer = endGuideTurn(world, turn.session.id, { ...out, voice: input.voice }, { now: now() });
        reply.header("cache-control", "private, no-store");
        return { lines: [chatLine(turn.line), chatLine(answer)] };
      } finally {
        asking.delete(turn.session.id);
      }
    });

    app.post("/api/research/voice", async (req, reply) => {
      const user = requireUser(req);
      const { screen } = parse(VoiceInput, req.body);
      const apiKey = world.secrets.value(VOICE_KEY_SECRET);
      if (!apiKey) throw new AppError("conflict", "Live voice is not set up in this town. The mic uses your browser's speech instead.");
      const { session, config } = beginVoice(world, user.id, { screen, manual: findManual(world)?.body ?? "" }, { now: now() });
      reply.header("cache-control", "private, no-store");
      try {
        const key = await mintClientKey(apiKey, config);
        return { clientKey: key.value, expiresAt: key.expiresAt, model: config.model };
      } catch (e) {
        req.log.warn({ researchId: session.id, error: e instanceof Error ? e.message : String(e) }, "research voice could not start");
        voiceNote(world, session.id, "Voice could not start this time.", { now: now() });
        throw new AppError("unreachable", "Voice could not start this time. You can type to the guide, or try the mic again in a moment.", 502);
      }
    });
    app.post("/api/research/voice/lines", async (req, reply) => {
      const user = requireUser(req);
      const line = addVoiceLine(world, user.id, parse(VoiceLineInput, req.body), { now: now() });
      reply.header("cache-control", "private, no-store");
      return { line: chatLine(line) };
    });

    app.get<{ Params: { token: string } }>("/research/:token", async (req, reply) => {
      // same-origin, not no-referrer: under no-referrer the browser posts the consent form with `Origin: null`, the session
      // cookie is then dropped as cross-origin (auth sameOrigin) and Agree/Decline found no guest (Mitchell's raw JSON error
      // on Decline, dc_rezri99ptw). same-origin still keeps the token out of every other site's Referer.
      reply.header("cache-control", "private, no-store").header("referrer-policy", "same-origin").header("x-robots-tag", "noindex");
      if (isLinkPreview(req.method, req.headers["user-agent"])) return reply.type("text/html; charset=utf-8").send(previewPage());
      try {
        const opened = openResearchLink(world, req.params.token, { now: now(), viewerUserId: viewer(req) });
        return reply.header("set-cookie", sessionCookie(auth, opened.userId, now())).type("text/html; charset=utf-8").send(consentPage(opened.session.friendName));
      } catch (e) {
        if (!isAppError(e)) throw e;
        return reply.code(e.status).type("text/html; charset=utf-8").send(refusedPage(e.message));
      }
    });

    // The consent forms are plain HTML posts: they answer with a page or a redirect, never the JSON error body.
    const answer = (req: FastifyRequest, action: "agree" | "decline"): { ok: true; userId: string } | { ok: false; why: string } => {
      const id = viewer(req);
      if (!id) return { ok: false, why: "This browser has no research session: it may have ended, or the link was opened in another window. Ask the person who sent it for a new link." };
      try {
        answerResearch(world, id, action, { now: now() });
        return { ok: true, userId: id };
      } catch (e) {
        if (!isAppError(e)) throw e;
        req.log.warn({ action, error: e.message }, "research consent answer refused");
        return { ok: false, why: e.message };
      }
    };
    app.post("/research/agree", async (req, reply) => {
      reply.header("cache-control", "private, no-store");
      const r = answer(req, "agree");
      if (!r.ok) return reply.code(409).type("text/html; charset=utf-8").send(refusedPage(r.why));
      world.ops.ensureAvatar(r.userId);
      return reply.redirect(WEB_BASE, 303);
    });
    app.post("/research/decline", async (req, reply) => {
      // Decline always lands on the plain homepage, signed out, whatever the session's state
      answer(req, "decline");
      return reply.header("cache-control", "private, no-store").header("set-cookie", clearSessionCookie(auth)).redirect("/", 303);
    });
    app.post("/api/research/tasks", async (req, reply) => {
      const user = requireUser(req);
      const { done } = tickTask(world, user.id, parse(TaskInput, req.body), { now: now() });
      reply.header("cache-control", "private, no-store");
      return { tasks: done };
    });
    app.post("/api/research/end", async (req) => {
      const user = requireUser(req);
      const { answers } = parse(EndInput, req.body ?? {});
      return { researchSession: answers ? endWithAnswers(world, user.id, answers, { now: now() }) : answerResearch(world, user.id, "end", { now: now() }) };
    });
  };
}
