/** UX research mode, the guide (gr_00h0bqmpiv step 2): the pure turn rule and the call's words (core research-guide.ts). */
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { cleanGuideAnswer, GUIDE_MAX_CHARS, GUIDE_MAX_QUESTIONS, guidePrompt, guideTurn, VOICE_MAX_LINES, VOICE_MODEL, voiceLineTurn, voiceSession } from "../src/research-guide.ts";

const status = fc.constantFrom("invited", "consented", "declined", "ended" as const);

describe("guideTurn", () => {
  it("examples: only a running session, a non-empty question under the caps", () => {
    expect(guideTurn({ status: "consented" }, 0, "  what is the hydrant? ")).toEqual({ ok: true, text: "what is the hydrant?" });
    expect(guideTurn(null, 0, "hi")).toMatchObject({ ok: false, code: "not_found" });
    expect(guideTurn({ status: "invited" }, 0, "hi")).toMatchObject({ ok: false, code: "conflict" });
    expect(guideTurn({ status: "ended" }, 0, "hi")).toMatchObject({ ok: false, code: "conflict" });
    expect(guideTurn({ status: "consented" }, 0, " \n ")).toMatchObject({ ok: false, code: "bad_request" });
    expect(guideTurn({ status: "consented" }, 0, "x".repeat(GUIDE_MAX_CHARS + 1))).toMatchObject({ ok: false, code: "bad_request" });
    expect(guideTurn({ status: "consented" }, GUIDE_MAX_QUESTIONS, "hi")).toMatchObject({ ok: false, code: "conflict" });
  });

  it("an accepted question is always from a consented session, non-empty, trimmed and within the cap", () => {
    fc.assert(fc.property(status, fc.nat({ max: GUIDE_MAX_QUESTIONS * 2 }), fc.string({ maxLength: GUIDE_MAX_CHARS + 50 }), (st, asked, raw) => {
      const out = guideTurn({ status: st }, asked, raw);
      if (!out.ok) return;
      expect(st).toBe("consented");
      expect(asked).toBeLessThan(GUIDE_MAX_QUESTIONS);
      expect(out.text.length).toBeGreaterThan(0);
      expect(out.text.length).toBeLessThanOrEqual(GUIDE_MAX_CHARS);
      expect(out.text).toBe(out.text.trim());
    }));
  });
});

describe("guidePrompt", () => {
  const line = fc.record({ speaker: fc.constantFrom("friend", "guide", "note" as const), text: fc.string({ maxLength: 80 }) });
  it("the system prompt holds only the rules and the manual: never the screen, the chat or the question", () => {
    fc.assert(fc.property(fc.string({ maxLength: 200 }), fc.array(line, { maxLength: 20 }), fc.string({ minLength: 1, maxLength: 80 }), (screen, history, q) => {
      const a = guidePrompt({ manual: "THE MANUAL", friendName: "Sam", screen, history, question: q });
      const b = guidePrompt({ manual: "THE MANUAL", friendName: "Ada", screen: "other", history: [], question: "other" });
      expect(a.system).toBe(b.system);
      expect(a.system).toContain("THE MANUAL");
      expect(a.prompt).toContain(`Sam asks: ${q}`);
    }));
  });
  it("notes are never shown to the model; the chat is cut to its last lines", () => {
    const history = Array.from({ length: 30 }, (_, i) => ({ speaker: (i % 2 ? "guide" : "friend") as "guide" | "friend", text: `line ${i}` }));
    const p = guidePrompt({ manual: "", friendName: "Sam", screen: "", history: [...history, { speaker: "note", text: "SECRET NOTE" }], question: "q" }).prompt;
    expect(p).not.toContain("SECRET NOTE");
    expect(p).toContain("line 29");
    expect(p).not.toContain("line 3\n");
    expect(p).toContain("(unknown)");
  });
});

describe("cleanGuideAnswer", () => {
  it("drops a leading Guide: and caps the length", () => {
    expect(cleanGuideAnswer("  Guide: It is the queue. ")).toBe("It is the queue.");
    expect(cleanGuideAnswer("y".repeat(5000)).length).toBeLessThanOrEqual(2000);
    expect(cleanGuideAnswer("   ")).toBe("");
  });
});

describe("voice (step 3)", () => {
  it("voiceLineTurn: a running session, the friend or the guide, non-empty, under the cap", () => {
    expect(voiceLineTurn({ status: "consented" }, 0, "friend", "  what is\n the hydrant ")).toEqual({ ok: true, speaker: "friend", text: "what is the hydrant" });
    expect(voiceLineTurn({ status: "consented" }, 0, "guide", "It is the queue.")).toMatchObject({ ok: true, speaker: "guide" });
    expect(voiceLineTurn(null, 0, "friend", "hi")).toMatchObject({ ok: false, code: "not_found" });
    expect(voiceLineTurn({ status: "ended" }, 0, "friend", "hi")).toMatchObject({ ok: false, code: "conflict" });
    expect(voiceLineTurn({ status: "consented" }, 0, "note", "hi")).toMatchObject({ ok: false, code: "bad_request" });
    expect(voiceLineTurn({ status: "consented" }, 0, "friend", "  ")).toMatchObject({ ok: false, code: "bad_request" });
    expect(voiceLineTurn({ status: "consented" }, VOICE_MAX_LINES, "friend", "hi")).toMatchObject({ ok: false, code: "conflict" });
  });

  it("an accepted spoken line is from a consented session, by friend or guide, one-line, non-empty", () => {
    fc.assert(fc.property(status, fc.nat({ max: VOICE_MAX_LINES * 2 }), fc.constantFrom("friend", "guide", "note", "x"), fc.string({ maxLength: 3000 }), (st, n, who, raw) => {
      const out = voiceLineTurn({ status: st }, n, who, raw);
      if (!out.ok) return;
      expect(st).toBe("consented");
      expect(n).toBeLessThan(VOICE_MAX_LINES);
      expect(["friend", "guide"]).toContain(out.speaker);
      expect(out.text.length).toBeGreaterThan(0);
      expect(out.text.length).toBeLessThanOrEqual(2000);
      expect(out.text).not.toMatch(/\n/);
    }));
  });

  it("voiceSession: the text guide's rules and manual, told to speak, with the friend's name and screen", () => {
    fc.assert(fc.property(fc.string({ maxLength: 200 }), fc.string({ minLength: 1, maxLength: 30 }), fc.string({ maxLength: 4000 }), (manual, name, screen) => {
      const c = voiceSession({ manual, friendName: name, screen });
      expect(c.model).toBe(VOICE_MODEL);
      expect(c.instructions.startsWith(guidePrompt({ manual, friendName: name, screen, history: [], question: "" }).system)).toBe(true);
      expect(c.instructions).toContain("speaking aloud");
      expect(c.instructions).toContain("never that they can decide it"); // the dry run (dc_5d1chk5itq): the voice guide told a guest they could decide
      expect(c.instructions).toContain(`The friend's name: ${name}.`);
      expect(c.audio.input.transcription.model).toBeTruthy();
    }));
  });
});
