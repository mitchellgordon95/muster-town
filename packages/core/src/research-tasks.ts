/**
 * The research guest's first session (grant gr_7u3lm88fqt step 1): the research bar shows three tasks (schema
 * FIRST_SESSION_TASKS); the friend ticks each when done, and each tick (or untick) is a `task` line in the session's
 * transcript with the server's time. Pressing Stop asks the two closing questions (schema CLOSING_QUESTIONS); the answers
 * are `answer` lines, saved in the same transaction that ends the session, so the report on a session can quote them.
 *
 * Pure core (AGENTS.md rule 8): `taskLineText`, `tasksDone`, `taskTurn` and `closingLines` take data and return data;
 * `tickTask` and `endWithAnswers` are the shell on `world.db`, clock passed in.
 */
import { CLOSING_QUESTIONS, FIRST_SESSION_TASKS } from "@muster-town/schema";
import { AppError } from "./errors.ts";
import { answerResearch, type ResearchSessionRow } from "./research.ts";
import { addLine, researchTranscript, sessionOfUser, type TranscriptLine } from "./research-guide.ts";
import type { World } from "./world.ts";

/** Longest closing answer kept, in characters. */
export const CLOSING_ANSWER_MAX_CHARS = 2000;
/** Ticks one session may save: stops a runaway tab, not a friend. */
const TICKS_MAX = 60;
const TICK = /^(Ticked|Unticked) task (\d+):/;

/** A tick's words in the transcript (pure): "Ticked task 2: Find what one grant built and what it cost." */
export function taskLineText(index: number, done: boolean): string {
  return `${done ? "Ticked" : "Unticked"} task ${index + 1}: ${FIRST_SESSION_TASKS[index]}`;
}

/** Which tasks are ticked now (pure): the last tick or untick of each, from the transcript's `task` lines. */
export function tasksDone(lines: Pick<TranscriptLine, "speaker" | "text">[]): boolean[] {
  const done = FIRST_SESSION_TASKS.map(() => false);
  for (const l of lines) {
    const m = l.speaker === "task" ? TICK.exec(l.text) : null;
    const i = m ? Number(m[2]) - 1 : -1;
    if (i >= 0 && i < done.length) done[i] = m![1] === "Ticked";
  }
  return done;
}

/** Whether the friend may tick (pure): a running session, a known task, a real change, under the cap. */
export function taskTurn(row: Pick<ResearchSessionRow, "status"> | null, lines: Pick<TranscriptLine, "speaker" | "text">[], index: number, done: boolean):
  { ok: true; text: string } | { ok: false; code: "not_found" | "conflict" | "bad_request"; why: string } {
  if (!row) return { ok: false, code: "not_found", why: "You have no research session." };
  if (row.status !== "consented") return { ok: false, code: "conflict", why: "The tasks are on only while the research session runs." };
  if (!Number.isInteger(index) || index < 0 || index >= FIRST_SESSION_TASKS.length) return { ok: false, code: "bad_request", why: `There are ${FIRST_SESSION_TASKS.length} tasks.` };
  if (tasksDone(lines)[index] === done) return { ok: false, code: "conflict", why: done ? "That task is already ticked." : "That task is not ticked." };
  if (lines.filter((l) => l.speaker === "task").length >= TICKS_MAX) return { ok: false, code: "conflict", why: `This session has used its ${TICKS_MAX} ticks.` };
  return { ok: true, text: taskLineText(index, done) };
}

/**
 * The closing answers as transcript lines (pure): one per question, the question then the answer, in order. An answer
 * left empty is saved as skipped, so the record shows it was asked; a long one is cut.
 */
export function closingLines(answers: readonly string[]): string[] {
  return CLOSING_QUESTIONS.map((q, i) => {
    const a = (answers[i] ?? "").replace(/\r\n?/g, "\n").trim();
    const kept = a.length > CLOSING_ANSWER_MAX_CHARS ? `${a.slice(0, CLOSING_ANSWER_MAX_CHARS - 1)}…` : a;
    return `${q} ${kept || "(skipped)"}`;
  });
}

// ---- the shell ----

/** The friend ticks or unticks one task: a `task` line with the server's time. Returns every task's state after it. */
export function tickTask(world: World, userId: string, input: { task: number; done: boolean }, o: { now: number }): { done: boolean[]; line: TranscriptLine } {
  return world.transaction(() => {
    const s = sessionOfUser(world, userId);
    const lines = s ? researchTranscript(world, s.id) : [];
    const turn = taskTurn(s, lines, input.task, input.done);
    if (!turn.ok) throw new AppError(turn.code, turn.why);
    const line = addLine(world, s!.id, new Date(o.now).toISOString(), "task", turn.text, null);
    return { done: tasksDone([...lines, line]), line };
  });
}

/** The friend presses Stop: the closing answers go in the transcript and the session ends, at once (AppError if it is not running). */
export function endWithAnswers(world: World, userId: string, answers: readonly string[], o: { now: number }): ReturnType<typeof answerResearch> {
  return world.transaction(() => {
    const s = sessionOfUser(world, userId);
    if (!s) throw new AppError("not_found", "You have no research session.");
    if (s.status === "consented") {
      const at = new Date(o.now).toISOString();
      for (const text of closingLines(answers)) addLine(world, s.id, at, "answer", text, null);
    }
    return answerResearch(world, userId, "end", o);
  });
}
