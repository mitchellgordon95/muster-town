/** The research guest's first session (gr_7u3lm88fqt step 1): task ticks and closing answers (core research-tasks.ts). */
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { CLOSING_QUESTIONS, FIRST_SESSION_TASKS } from "@muster-town/schema";
import { CLOSING_ANSWER_MAX_CHARS, closingLines, taskLineText, tasksDone, taskTurn } from "../src/research-tasks.ts";

const status = fc.constantFrom("invited", "consented", "declined", "ended" as const);
const tick = fc.record({ index: fc.integer({ min: 0, max: FIRST_SESSION_TASKS.length - 1 }), done: fc.boolean() });

describe("tasksDone and taskTurn", () => {
  it("examples: a tick, an untick, a repeat and an unknown task", () => {
    const lines = [{ speaker: "task" as const, text: taskLineText(1, true) }];
    expect(taskLineText(1, true)).toBe(`Ticked task 2: ${FIRST_SESSION_TASKS[1]}`);
    expect(tasksDone(lines)).toEqual([false, true, false]);
    expect(tasksDone([...lines, { speaker: "task", text: taskLineText(1, false) }])).toEqual([false, false, false]);
    // a friend typing the same words to the guide is not a tick
    expect(tasksDone([{ speaker: "friend", text: taskLineText(0, true) }])).toEqual([false, false, false]);
    expect(taskTurn({ status: "consented" }, lines, 1, true)).toMatchObject({ ok: false, code: "conflict" });
    expect(taskTurn({ status: "consented" }, lines, 1, false)).toEqual({ ok: true, text: taskLineText(1, false) });
    expect(taskTurn({ status: "consented" }, [], 3, true)).toMatchObject({ ok: false, code: "bad_request" });
    expect(taskTurn({ status: "ended" }, [], 0, true)).toMatchObject({ ok: false, code: "conflict" });
    expect(taskTurn(null, [], 0, true)).toMatchObject({ ok: false, code: "not_found" });
  });

  it("replaying accepted ticks: each task's state is its last accepted tick, and every accepted turn changes it", () => {
    fc.assert(fc.property(status, fc.array(tick, { maxLength: 40 }), (st, ticks) => {
      const lines: { speaker: "task"; text: string }[] = [];
      const want = FIRST_SESSION_TASKS.map(() => false);
      for (const t of ticks) {
        const before = tasksDone(lines);
        const out = taskTurn({ status: st }, lines, t.index, t.done);
        if (!out.ok) { expect(st !== "consented" || before[t.index] === t.done).toBe(true); continue; }
        expect(st).toBe("consented");
        lines.push({ speaker: "task", text: out.text });
        want[t.index] = t.done;
        expect(tasksDone(lines)).toEqual(want);
      }
    }));
  });
});

describe("closingLines", () => {
  it("one line per question, in order, each starting with its question; empty is saved as skipped; long is cut", () => {
    fc.assert(fc.property(fc.array(fc.string({ maxLength: CLOSING_ANSWER_MAX_CHARS + 20 }), { maxLength: 4 }), (answers) => {
      const out = closingLines(answers);
      expect(out).toHaveLength(CLOSING_QUESTIONS.length);
      out.forEach((l, i) => {
        expect(l.startsWith(`${CLOSING_QUESTIONS[i]} `)).toBe(true);
        expect(l.length).toBeLessThanOrEqual(CLOSING_QUESTIONS[i]!.length + 1 + CLOSING_ANSWER_MAX_CHARS);
        if (!(answers[i] ?? "").trim()) expect(l).toBe(`${CLOSING_QUESTIONS[i]} (skipped)`);
      });
    }));
    expect(closingLines(["  A town of agents. "])).toEqual([`${CLOSING_QUESTIONS[0]} A town of agents.`, `${CLOSING_QUESTIONS[1]} (skipped)`]);
  });
});
