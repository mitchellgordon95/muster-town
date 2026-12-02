/**
 * UX research mode, the guide (grant gr_00h0bqmpiv step 2): during a research session the friend types to a guide in the
 * sidebar. Each question is one cheap-model call through the runtime (runtime guide.ts, on the town's own credential via
 * the Bank); its instructions are the operating manual (the system prompt, the same from one question to the next) and
 * what is on the friend's screen with the help sign of the building they are in (the question's prompt). Every line, the
 * friend's and the guide's, is saved to the session's transcript with the server's time, so it lines up with the recording.
 * The transcript is admin-only to read; the friend sees their own chat.
 *
 * Pure core (AGENTS.md rule 8): `guideTurn` (may this question be asked) and `guidePrompt` (the call's words) take data
 * and return data; `beginGuideTurn`, `endGuideTurn` and `researchTranscript` are the shell on `world.db`, clock passed in.
 */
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

type TranscriptSpeaker = "friend" | "guide" | "note";
/** One line of a research session's transcript. `at` is the server's clock; `screen` is what the friend had open (their lines). */
export interface TranscriptLine { id: number; researchId: string; at: string; speaker: TranscriptSpeaker; text: string; screen: string | null }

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
  "- If they say something is confusing, thank them in a few words and, if you can, explain it; do not argue.",
  "",
  "The town's operating manual (what each thing is and how work runs):",
].join("\n");

/**
 * The call's words (pure). `system` holds only what is the same from one question to the next (the rules and the manual:
 * docs/prompt-caching.md); `prompt` holds the live part: who is asking, their screen, the chat so far and the question.
 */
export function guidePrompt(i: { manual: string; friendName: string; screen: string; history: Pick<TranscriptLine, "speaker" | "text">[]; question: string }): { system: string; prompt: string } {
  const manual = i.manual.trim().slice(0, MANUAL_MAX_CHARS) || "(The manual is not available. Answer only from the screen description, and say when you are not sure.)";
  const chat = i.history.filter((l) => l.speaker !== "note").slice(-HISTORY_LINES)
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

function sessionOfUser(world: World, userId: string): ResearchSessionRow | null {
  return (world.db.prepare("SELECT * FROM research_sessions WHERE userId = ? ORDER BY openedAt DESC, rowid DESC LIMIT 1").get(userId) as ResearchSessionRow | undefined) ?? null;
}

function addLine(world: World, researchId: string, at: string, speaker: TranscriptSpeaker, text: string, screen: string | null): TranscriptLine {
  const r = world.db.prepare("INSERT INTO research_transcript (researchId, at, speaker, text, screen) VALUES (?, ?, ?, ?, ?)").run(researchId, at, speaker, text, screen);
  return { id: Number(r.lastInsertRowid), researchId, at, speaker, text, screen };
}

/** A session's transcript, oldest first (the admin's read; the guest reads their own through `/api/research/guide`). */
export function researchTranscript(world: World, researchId: string): TranscriptLine[] {
  return world.db.prepare("SELECT * FROM research_transcript WHERE researchId = ? ORDER BY id").all(researchId) as TranscriptLine[];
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
export function beginGuideTurn(world: World, userId: string, input: { text: string; screen: string; manual: string }, o: { now: number }):
  { session: ResearchSessionRow; line: TranscriptLine; call: { system: string; prompt: string } } {
  return world.transaction(() => {
    const s = sessionOfUser(world, userId);
    const history = s ? researchTranscript(world, s.id) : [];
    const turn = guideTurn(s, history.filter((l) => l.speaker === "friend").length, input.text);
    if (!turn.ok) throw new AppError(turn.code, turn.why);
    const screen = input.screen.trim().slice(0, SCREEN_MAX_CHARS);
    const line = addLine(world, s!.id, new Date(o.now).toISOString(), "friend", turn.text, screen || null);
    return { session: s!, line, call: guidePrompt({ manual: input.manual, friendName: s!.friendName, screen, history, question: turn.text }) };
  });
}

/** The answer came back (or didn't): the guide's line, or a note saying it could not answer (the error stays on the runtime's session row). */
export function endGuideTurn(world: World, researchId: string, out: { text: string; error: string | null }, o: { now: number }): TranscriptLine {
  const answer = out.error ? "" : cleanGuideAnswer(out.text);
  const at = new Date(o.now).toISOString();
  return answer ? addLine(world, researchId, at, "guide", answer, null)
    : addLine(world, researchId, at, "note", "The guide could not answer this time. Try again in a moment.", null);
}
