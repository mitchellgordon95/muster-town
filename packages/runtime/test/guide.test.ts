/** The research guide's call (gr_00h0bqmpiv step 2; guide.ts): one booked session on the Town Hall's manager, cheap model. */
import { describe, expect, test } from "vitest";
import { result, setup, text } from "./helpers.ts";

describe("the research guide", () => {
  test("answers on the Town Hall's cheap model, booked on its manager as one directed session", async () => {
    const { world, runtime, sdk } = setup(async function* (s) {
      if (!s.agentId) { yield text("It is the decision queue."); yield result(40, 0.0001, "It is the decision queue."); }
    });
    const out = await runtime.askGuide({ system: "RULES AND MANUAL", prompt: "Sam asks: what is the hydrant?" });
    expect(out).toEqual({ text: "It is the decision queue.", error: null });
    const hall = world.buildings.all().find((b) => b.kind === "town-hall")!;
    const calls = sdk.sessions.filter((s) => !s.agentId);
    expect(calls).toHaveLength(1);
    expect(calls[0].options.model).toBe(hall.cheapModel);
    expect(calls[0].received[0]).toContain("what is the hydrant?");
    const session = world.sessions.first("purpose = 'guide'")!;
    expect(session.agentId).toBe(hall.managerAgentId);
    expect(session.status).toBe("done");
    expect(session.tokens).toBeGreaterThan(0);
  });

  test("a failed call returns its error and records it; it never throws", async () => {
    const { world, runtime } = setup(async function* (s) {
      if (!s.agentId) { yield text("Not logged in"); yield { ...result(0, 0, "Not logged in"), subtype: "error_during_execution", is_error: true }; }
    });
    const out = await runtime.askGuide({ system: "s", prompt: "p" });
    expect(out.error).toBeTruthy();
    expect(world.sessions.first("purpose = 'guide'")!.status).toBe("error");
  });
});
