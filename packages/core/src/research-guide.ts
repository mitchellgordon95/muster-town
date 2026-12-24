/**
 * UX research mode, the guide (grant gr_00h0bqmpiv step 2): during a research session the friend types to a guide in the
 * sidebar. Each question is one cheap-model call through the runtime (runtime guide.ts, on the town's own credential via
 * the Bank); its instructions are the operating manual (the system prompt, the same from one question to the next) and
 * what is on the friend's screen with the help sign of the building they are in (the question's prompt). Every line, the
 * friend's and the guide's, is saved to the session's transcript with the server's time, so it lines up with the recording.
 * The transcript is admin-only to read; the friend sees their own chat.
 *
 * Step 3, voice: the friend may talk instead of type. With the collective secret RESEARCH_VOICE_KEY (an OpenAI key, server
 * only, never granted to a desk) the server mints a one-minute client key for a live speech call (`voiceSession` is its
 * config: the same rules and manual, told to speak); the browser opens the call and posts each side's words as they are
 * written down (`addVoiceLine`). Without the key the browser's own speech does it through the text guide (`voice: true`).
 * Either way the lines carry `voice` in the transcript.
 *
 * Pure core (AGENTS.md rule 8): `guideTurn` (may this question be asked) and `guidePrompt` (the call's words) take data
 * and return data; `beginGuideTurn`, `endGuideTurn` and `researchTranscript` are the shell on `world.db`, clock passed in.
 */
import { FIRST_SESSION_TASKS } from "@muster-town/schema";
import { AppError } from "./errors.ts";
import type { ResearchSessionRow } from "./research.ts";
import type { World } from "./world.ts";

/** Longest question the friend may type, in characters. */
export const GUIDE_MAX_CHARS = 1000;
/** Longest screen description the browser may send, in characters (more is cut). */
const SCREEN_MAX_CHARS = 2500;
/** Questions one session may ask: a friend session is an hour or so; this only stops a runaway tab. */
export const GUIDE_MAX_QUESTIONS = 80;
/** Lines of earlier chat the guide sees with a question. */
const HISTORY_LINES = 12;
/** Longest answer kept, in characters. */
const ANSWER_MAX_CHARS = 2000;
/** The manual in the guide's instructions, in characters (docs/manual.md is under 1,900 words, about 13k). */
const MANUAL_MAX_CHARS = 16_000;

/** Who a line is from: the friend, the guide, a note, a task tick (gr_7u3lm88fqt) or a closing answer. */
type TranscriptSpeaker = "friend" | "guide" | "note" | "task" | "answer";
/**
 * One line of a research session's transcript. `at` is the server's clock; `screen` is what the friend had open (their
 * lines); `voice` is true when it was said aloud (step 3).
 */
export interface TranscriptLine { id: number; researchId: string; at: string; speaker: TranscriptSpeaker; text: string; screen: string | null; voice: boolean }

/** The collective secret holding the speech key (docs/secrets.md): read by the server only, never granted to a desk. */
export const VOICE_KEY_SECRET = "RESEARCH_VOICE_KEY";
/** The live speech model (OpenAI realtime): audio about $10 in, $20 out per million tokens. */
export const VOICE_MODEL = "gpt-realtime-2.1-mini";
/** Times one session may turn live voice on (each mints a client key): stops a runaway tab, not a friend. */
export const VOICE_MAX_STARTS = 20;
/** Spoken lines one session may save, both sides. */
export const VOICE_MAX_LINES = 600;
/** The note that marks live voice turned on; counting them counts the starts. */
const VOICE_ON_NOTE = "Voice on.";

/** Whether the friend may ask now (pure): only in a running (`consented`) session, a non-empty question, under the caps. */
export function guideTurn(row: Pick<ResearchSessionRow, "status"> | null, asked: number, raw: string):
  { ok: true; text: string } | { ok: false; code: "not_found" | "conflict" | "bad_request"; why: string } {
  if (!row) return { ok: false, code: "not_found", why: "You have no research session." };
  if (row.status !== "consented") return { ok: false, code: "conflict", why: row.status === "ended" ? "This research session has stopped, so the guide is off." : "The guide starts after you agree on the consent screen." };
  const text = raw.replace(/\r\n?/g, "\n").trim();
  if (!text) return { ok: false, code: "bad_request", why: "Type a question for the guide." };
  if (text.length > GUIDE_MAX_CHARS) return { ok: false, code: "bad_request", why: `Keep a question under ${GUIDE_MAX_CHARS} characters.` };
  if (asked >= GUIDE_MAX_QUESTIONS) return { ok: false, code: "conflict", why: `This session has used its ${GUIDE_MAX_QUESTIONS} questions to the guide.` };
  return { ok: true, text };
}

const GUIDE_RULES = [
  "You are the guide inside Muster Town, a pixel-art town on the web where AI agents work at desks toward goals that humans set and fund.",
  "The person talking to you is a friend of the town's owner, trying the town for the first time as a guest. They can look around and read everything, but they cannot change anything.",
  "This is a research session: the owner wants to learn where the town is confusing. When the friend is confused, that is useful, not their fault.",
  "",
  "How to answer:",
  "- Answer in plain words, in at most four short sentences. No headings, no lists unless they ask for steps.",
  "- Say where to look or what to click on their screen when that helps (\"walk into the Town Hall and click the hydrant\").",
  "- Use only what the manual below and the screen description say. If you do not know, say so plainly and suggest where they might look. Never invent a feature, a number or a name.",
  "- Never ask them to sign in, pay, or type anything private. They are a guest: if they want to do something only a member can do, say that it needs a member and that they can still read it.",
  "- They cannot decide anything: only the town's humans with that right fund, reject or approve. When you explain an ask, a grant or the hydrant, say they can read it, never that they can decide it or press its buttons.",
  "- If they say something is confusing, thank them in a few words and, if you can, explain it; do not argue.",
  `- Their research bar lists three tasks to try: ${FIRST_SESSION_TASKS.map((t, i) => `${i + 1}. ${t}`).join(" ")} If they ask what to do, name the tasks. Help them find their way, but let them do each task themselves.`,
  "",
  "The town's operating manual (what each thing is and how work runs):",
].join("\n");

const VOICE_RULES = [
  "",
  "You are speaking aloud, in a live voice call. Speak short, natural sentences: at most three per turn. No lists, no markdown, no links read out.",
  "Messages that start with \"What is on the friend's screen now\" come from the town, not from the friend: use them to know what they see. Do not read them out.",
].join("\n");

/**
 * The live voice call's session (pure): OpenAI realtime's `session` for `POST /v1/realtime/client_secrets`. The
 * instructions are the text guide's (the rules and the manual) told to speak, with the friend's name and their screen when
 * the mic was turned on; the browser sends each later screen as a message. Both sides are written down (`transcription`
 * for the friend; the guide's own audio transcript), so they reach the transcript as text.
 */
export function voiceSession(i: { manual: string; friendName: string; screen: string }) {
  const { system } = guidePrompt({ ...i, history: [], question: "" });
  const instructions = [system, VOICE_RULES, "", `The friend's name: ${i.friendName}.`, "", "What is on their screen as the call starts:", i.screen.trim().slice(0, SCREEN_MAX_CHARS) || "(unknown)"].join("\n");
  return {
    type: "realtime" as const,
    model: VOICE_MODEL,
    instructions,
    audio: {
      input: { transcription: { model: "gpt-4o-mini-transcribe" }, turn_detection: { type: "server_vad" } },
      output: { voice: "marin" },
    },
  };
}

/** Whether a spoken line may be saved (pure): a running session, a known speaker, non-empty, under the caps. */
export function voiceLineTurn(row: Pick<ResearchSessionRow, "status"> | null, spoken: number, speaker: string, raw: string):
  { ok: true; speaker: "friend" | "guide"; text: string } | { ok: false; code: "not_found" | "conflict" | "bad_request"; why: string } {
  if (!row) return { ok: false, code: "not_found", why: "You have no research session." };
  if (row.status !== "consented") return { ok: false, code: "conflict", why: "Voice is off: the research session is not running." };
  if (speaker !== "friend" && speaker !== "guide") return { ok: false, code: "bad_request", why: "A spoken line is the friend's or the guide's." };
  const text = raw.replace(/\s+/g, " ").trim();
  if (!text) return { ok: false, code: "bad_request", why: "Nothing was said." };
  if (spoken >= VOICE_MAX_LINES) return { ok: false, code: "conflict", why: `This session has used its ${VOICE_MAX_LINES} spoken lines.` };
  return { ok: true, speaker, text: text.length > ANSWER_MAX_CHARS ? `${text.slice(0, ANSWER_MAX_CHARS - 1)}…` : text };
}

/**
 * The call's words (pure). `system` holds only what is the same from one question to the next (the rules and the manual:
 * docs/prompt-caching.md); `prompt` holds the live part: who is asking, their screen, the chat so far and the question.
 */
export function guidePrompt(i: { manual: string; friendName: string; screen: string; history: Pick<TranscriptLine, "speaker" | "text">[]; question: string }): { system: string; prompt: string } {
  const manual = i.manual.trim().slice(0, MANUAL_MAX_CHARS) || "(The manual is not available. Answer only from the screen description, and say when you are not sure.)";
  const chat = i.history.filter((l) => l.speaker === "friend" || l.speaker === "guide").slice(-HISTORY_LINES)
    .map((l) => `${l.speaker === "friend" ? i.friendName : "Guide"}: ${l.text}`).join("\n");
  const prompt = [
    `The friend's name: ${i.friendName}.`,
    "",
    "What is on their screen now:",
    i.screen.trim().slice(0, SCREEN_MAX_CHARS) || "(unknown)",
    "",
    ...(chat ? ["The chat so far:", chat, ""] : []),
    `${i.friendName} asks: ${i.question}`,
    "",
    "Your answer:",
  ].join("\n");
  return { system: `${GUIDE_RULES}\n\n${manual}`, prompt };
}

/** The model's text as the guide's line (pure): trimmed, a leading "Guide:" dropped, capped; empty when unusable. */
export function cleanGuideAnswer(raw: string): string {
  const t = raw.trim().replace(/^guide\s*:\s*/i, "").trim();
  return t.length > ANSWER_MAX_CHARS ? `${t.slice(0, ANSWER_MAX_CHARS - 1)}…` : t;
}

// ---- the shell ----

export function sessionOfUser(world: World, userId: string): ResearchSessionRow | null {
  return (world.db.prepare("SELECT * FROM research_sessions WHERE userId = ? ORDER BY openedAt DESC, rowid DESC LIMIT 1").get(userId) as ResearchSessionRow | undefined) ?? null;
}

export function addLine(world: World, researchId: string, at: string, speaker: TranscriptSpeaker, text: string, screen: string | null, voice = false): TranscriptLine {
  const r = world.db.prepare("INSERT INTO research_transcript (researchId, at, speaker, text, screen, voice) VALUES (?, ?, ?, ?, ?, ?)").run(researchId, at, speaker, text, screen, voice ? 1 : 0);
  return { id: Number(r.lastInsertRowid), researchId, at, speaker, text, screen, voice };
}

/** A session's transcript, oldest first (the admin's and the resident agents' read; the guest reads their own through `/api/research/guide`). */
export function researchTranscript(world: World, researchId: string): TranscriptLine[] {
  return (world.db.prepare("SELECT * FROM research_transcript WHERE researchId = ? ORDER BY id").all(researchId) as (Omit<TranscriptLine, "voice"> & { voice: number })[])
    .map((r) => ({ ...r, voice: r.voice === 1 }));
}

/** The guest's own session and its transcript (null when this user has no research session). */
export function guideChatOf(world: World, userId: string): { researchId: string; lines: TranscriptLine[] } | null {
  const s = sessionOfUser(world, userId);
  return s ? { researchId: s.id, lines: researchTranscript(world, s.id) } : null;
}

/**
 * The friend asks: checks the turn, saves their line (with their screen) and returns what the call needs. Throws AppError
 * with `guideTurn`'s words when the question may not be asked. The manual is read here (core `findManual`'s doc body).
 */
export function beginGuideTurn(world: World, userId: string, input: { text: string; screen: string; manual: string; voice?: boolean }, o: { now: number }):
  { session: ResearchSessionRow; line: TranscriptLine; call: { system: string; prompt: string } } {
  return world.transaction(() => {
    const s = sessionOfUser(world, userId);
    const history = s ? researchTranscript(world, s.id) : [];
    // typed questions count against the question cap; spoken ones (the browser's speech) against the spoken-line cap
    const turn = guideTurn(s, history.filter((l) => l.speaker === "friend" && !l.voice).length, input.text);
    if (!turn.ok) throw new AppError(turn.code, turn.why);
    if (input.voice && history.filter((l) => l.voice && l.speaker !== "note").length >= VOICE_MAX_LINES) throw new AppError("conflict", `This session has used its ${VOICE_MAX_LINES} spoken lines.`);
    const screen = input.screen.trim().slice(0, SCREEN_MAX_CHARS);
    const line = addLine(world, s!.id, new Date(o.now).toISOString(), "friend", turn.text, screen || null, !!input.voice);
    return { session: s!, line, call: guidePrompt({ manual: input.manual, friendName: s!.friendName, screen, history, question: turn.text }) };
  });
}

/** The answer came back (or didn't): the guide's line, or a note saying it could not answer (the error stays on the runtime's session row). */
export function endGuideTurn(world: World, researchId: string, out: { text: string; error: string | null; voice?: boolean }, o: { now: number }): TranscriptLine {
  const answer = out.error ? "" : cleanGuideAnswer(out.text);
  const at = new Date(o.now).toISOString();
  return answer ? addLine(world, researchId, at, "guide", answer, null, !!out.voice)
    : addLine(world, researchId, at, "note", "The guide could not answer this time. Try again in a moment.", null);
}

/**
 * The friend turns live voice on: checks the session runs and has starts left, notes "Voice on." in the transcript (with
 * their screen) and returns the call's session config. The caller mints the client key with it; when that fails it adds
 * a note with `voiceNote`. Throws AppError when voice may not start.
 */
export function beginVoice(world: World, userId: string, input: { screen: string; manual: string }, o: { now: number }):
  { session: ResearchSessionRow; config: ReturnType<typeof voiceSession> } {
  return world.transaction(() => {
    const s = sessionOfUser(world, userId);
    if (!s) throw new AppError("not_found", "You have no research session.");
    if (s.status !== "consented") throw new AppError("conflict", "Voice starts after you agree on the consent screen, and stops with the session.");
    const starts = researchTranscript(world, s.id).filter((l) => l.speaker === "note" && l.voice && l.text === VOICE_ON_NOTE).length;
    if (starts >= VOICE_MAX_STARTS) throw new AppError("conflict", `This session has turned voice on ${VOICE_MAX_STARTS} times, the most it may.`);
    const screen = input.screen.trim().slice(0, SCREEN_MAX_CHARS);
    addLine(world, s.id, new Date(o.now).toISOString(), "note", VOICE_ON_NOTE, screen || null, true);
    return { session: s, config: voiceSession({ manual: input.manual, friendName: s.friendName, screen }) };
  });
}

/** A note in a session's transcript about voice (it could not start, or it stopped). */
export function voiceNote(world: World, researchId: string, text: string, o: { now: number }): TranscriptLine {
  return addLine(world, researchId, new Date(o.now).toISOString(), "note", text, null, true);
}

/** One side of the live voice call, as written down: saved with the server's time (the friend's with their screen). */
export function addVoiceLine(world: World, userId: string, input: { speaker: string; text: string; screen: string }, o: { now: number }): TranscriptLine {
  return world.transaction(() => {
    const s = sessionOfUser(world, userId);
    const spoken = s ? researchTranscript(world, s.id).filter((l) => l.voice && l.speaker !== "note").length : 0;
    const turn = voiceLineTurn(s, spoken, input.speaker, input.text);
    if (!turn.ok) throw new AppError(turn.code, turn.why);
    const screen = turn.speaker === "friend" ? input.screen.trim().slice(0, SCREEN_MAX_CHARS) || null : null;
    return addLine(world, s!.id, new Date(o.now).toISOString(), turn.speaker, turn.text, screen, true);
  });
}
