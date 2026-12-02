/**
 * The research guide's answer (grant gr_00h0bqmpiv step 2; core research-guide.ts): one call on the Town Hall's cheap model,
 * funded through the Bank (`fundingFor`, never an env key) and booked like any host call on the Town Hall's manager (the
 * Secretary), in the directed lane: research mode is a town service an admin starts, not one building's work. The server
 * saves the friend's line before and the answer (or a note) after; this only makes the call. Never throws.
 */
import { NoCredential } from "@muster-town/core";
import { oneShot } from "./sdk.ts";
import { chargeUsage, fundingFor, type Ctx } from "./session.ts";

export async function askGuide(ctx: Ctx, call: { system: string; prompt: string }): Promise<{ text: string; error: string | null }> {
  const { world } = ctx;
  try {
    const hall = world.buildings.all().find((b) => b.kind === "town-hall");
    const agentId = hall?.managerAgentId;
    if (!hall || !agentId) return { text: "", error: "the Town Hall has no manager to book the guide on" };
    const model = hall.cheapModel;
    let funding;
    try { funding = fundingFor(world, agentId, model); }
    catch (e) { if (e instanceof NoCredential) return { text: "", error: `no credential: ${e.message}` }; throw e; }
    const session = world.ops.startSession(agentId, { purpose: "guide", model, lane: "directed", credentialInputId: funding.credential.inputId ?? null });
    const out = await oneShot(ctx.sdk, { model, system: call.system, prompt: call.prompt, credential: funding.credential, env: ctx.env, hosted: !!ctx.hosted || world.bank.hosted() });
    const error = out.error ?? (out.text.trim() ? null : "empty answer");
    world.ops.endSession(session.id, { status: error ? "error" : "done", counts: out.counts, byModel: out.byModel, costUsd: out.costUsd, turns: out.turns, error });
    chargeUsage(world, agentId, out, funding.allocationId, model);
    return { text: out.text, error };
  } catch (e) {
    console.log("[runtime] research guide failed:", e instanceof Error ? e.message : e);
    return { text: "", error: e instanceof Error ? e.message : String(e) };
  }
}
