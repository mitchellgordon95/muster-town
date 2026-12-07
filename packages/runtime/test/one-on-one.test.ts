import { describe, expect, test, vi } from "vitest";
import { intrayOf, meetingNotice } from "@muster-town/core";
import { HostBackend, startRuntime, type CmdResult, type CommandRunner, type RuntimeOptions } from "../src/index.ts";
import { drainNudgeOneOnOne } from "../src/redeploy.ts";
import { oneOnOneQuietSince, oneOnOneWaiting } from "../src/manage.ts";
import type { Meeting } from "@muster-town/schema";
import { callVerb, deferred, fakeSdk, init, result, setup, text, toolUse, type Script } from "./helpers.ts";

const until = async (ok: () => boolean) => { for (let i = 0; i < 200 && !ok(); i++) await new Promise((r) => setTimeout(r, 5)); expect(ok()).toBe(true); };

async function managed(script: Script, extra: Partial<RuntimeOptions> = {}) {
  const env = setup(script, extra);
  const admin = env.world.ops.ensureAvatar(env.seed.admin.id);
  for (const d of intrayOf(env.world, env.lab.id)) await env.world.verbs.review(admin.id, { docId: d.id, decision: "approve" });
  env.world.ops.updateBuilding(admin, env.lab.id, { managerAgentId: env.by("Mei").id });
  return { ...env, admin };
}

describe("the manager's 1:1", () => {
  test("opening it starts the manager's session; the human's lines stream in; decisions become assignments; ending it ends the session", async () => {
    const env = await managed(async function* (s) {
      yield init();
      const mid = s.received[0].match(/(mt_[a-z0-9]+)/)![1];
      yield* callVerb(s, "meeting", { meetingId: mid, action: "speak", text: "Hi. What do you need?" });
      yield result(100, 0.01); // turn over: the session stays open while the 1:1 is
      const said = await s.next();
      expect(said).toContain("Can Noor pull SOCAT 2025?");
      yield* callVerb(s, "meeting", { meetingId: mid, action: "speak", text: "Yes, assigning it." });
      yield* callVerb(s, "meeting", { meetingId: mid, action: "decide", decisions: [{ text: "Noor: pull SOCAT 2025", assigneeId: s.world.agents.first("name = 'Noor'")!.id }] });
      yield result(200, 0.02);
      const over = await s.next();
      expect(over).toContain("is over");
      yield result(250, 0.03);
    });
    const { world, runtime, sdk, by, lab, admin } = env;
    const mei = by("Mei"), noor = by("Noor");
    const m = world.ops.openOneOnOne(admin, lab.id);
    await until(() => world.meetings.require(m.id).transcript.length === 1);
    expect(sdk.sessions).toHaveLength(1);
    expect(sdk.sessions[0].received[0]).toContain(m.id);
    expect(sdk.sessions[0].options.tools).toEqual(["WebSearch", "WebFetch"]); // a 1:1 has web (mt_msnjkpgwdb decision 2)
    const live = world.sessions.first("agentId = ? AND status = 'running'", [mei.id])!;
    expect(live).toMatchObject({ purpose: "manage", meetingId: m.id });
    expect(runtime.isWorking(mei.id)).toBe(true);

    world.ops.meetingSay(admin, m.id, "Can Noor pull SOCAT 2025?");
    await until(() => world.meetings.require(m.id).decisions.length === 1);
    const a = world.assignments.require(world.meetings.require(m.id).decisions[0].assignmentId!);
    expect(a).toMatchObject({ agentId: noor.id, fromMeetingId: m.id });
    expect(world.sessions.require(live.id).status).toBe("running"); // still open between turns

    world.ops.endMeeting(admin, m.id);
    await runtime.whenIdle();
    expect(sdk.sessions).toHaveLength(1);
    expect(world.sessions.require(live.id)).toMatchObject({ status: "done", reportId: null });
    expect(world.meetings.require(m.id).notesDocId).not.toBeNull();
    expect(world.agents.require(mei.id).status).toBe("idle");
  });

  test("a town line meant for the agent (toAgent) is fed into its live 1:1 session; a plain town notice is not", async () => {
    const env = await managed(async function* (s) {
      yield init();
      const mid = s.received[0].match(/(mt_[a-z0-9]+)/)![1];
      yield* callVerb(s, "meeting", { meetingId: mid, action: "speak", text: "Hi." });
      yield result(100, 0.01);
      const fed = await s.next();
      expect(fed).toContain("The town posted in the 1:1");
      expect(fed).toContain("Mitchell decided goal proposal gp_x");
      expect(fed).not.toContain("panel only");
      yield* callVerb(s, "meeting", { meetingId: mid, action: "speak", text: "Noted: that one is accepted." });
      yield result(200, 0.02);
      expect(await s.next()).toContain("is over");
      yield result(250, 0.03);
    });
    const { world, runtime, lab, admin } = env;
    const m = world.ops.openOneOnOne(admin, lab.id);
    await until(() => world.meetings.require(m.id).transcript.length === 1);
    meetingNotice(world, m.id, "panel only");
    meetingNotice(world, m.id, "Mitchell decided goal proposal gp_x (add-goal: \"x\"): Accept. Result: gl_x.", ["discussing"], { toAgent: true });
    await until(() => world.meetings.require(m.id).transcript.at(-1)!.text === "Noted: that one is accepted.");
    world.ops.endMeeting(admin, m.id);
    await runtime.whenIdle();
  });

  test("the 1:1 shows the manager writing from the human's line, through an \"On it\" line while its tool calls go on, and nobody once its turn ends (flag dc_1nduwk2af8)", async () => {
    const seen: string[][] = [];
    const look = (s: { world: { ops: { meetingDrafting(id: string): { name: string }[] } } }, mid: string) => seen.push(s.world.ops.meetingDrafting(mid).map((d) => d.name));
    const env = await managed(async function* (s) {
      yield init();
      const mid = s.received[0].match(/(mt_[a-z0-9]+)/)![1];
      look(s, mid); // 0: opened, before any call
      yield toolUse("Read", { file_path: "notes/goals.txt" });
      look(s, mid); // 1: working
      yield* callVerb(s, "meeting", { meetingId: mid, action: "speak", text: "On it." });
      look(s, mid); // 2: just spoke
      yield toolUse("Grep", { pattern: "keyResult" });
      look(s, mid); // 3: working again after its line
      yield* callVerb(s, "meeting", { meetingId: mid, action: "speak", text: "Here is the map." });
      yield toolUse("Read", { file_path: "notes/readme.txt" });
      yield result(100, 0.01);
      look(s, mid); // 4: turn over, waiting for the human
      const said = await s.next();
      expect(said).toContain("thanks");
      look(s, mid); // 5: the human's line is in
      yield* callVerb(s, "meeting", { meetingId: mid, action: "speak", text: "Welcome." });
      yield result(200, 0.02);
      expect(await s.next()).toContain("is over");
      yield result(250, 0.03);
    });
    const { world, runtime, lab, admin } = env;
    const m = world.ops.openOneOnOne(admin, lab.id);
    await until(() => seen.length === 5);
    world.ops.meetingSay(admin, m.id, "thanks");
    await until(() => world.meetings.require(m.id).transcript.length === 4);
    world.ops.endMeeting(admin, m.id);
    await runtime.whenIdle();
    expect(seen).toEqual([["Mei"], ["Mei"], [], ["Mei"], [], ["Mei"]]);
  });

  test("the human's line carries the item open on their screen, read live when the line arrives; none, no block", async () => {
    const env = await managed(async function* (s) {
      yield init();
      const mid = s.received[0].match(/(mt_[a-z0-9]+)/)![1];
      expect(s.received[0]).not.toContain("## Open on");
      yield* callVerb(s, "meeting", { meetingId: mid, action: "speak", text: "Hi." });
      yield result(100, 0.01);
      const said = await s.next();
      expect(said).toMatch(/^## Open on .+'s screen\n/);
      expect(said).toMatch(/Doc dc_\w+: \w+ ".+" by /);
      expect(said).toContain("said in the 1:1");
      expect(said).toContain("what's this about?");
      yield* callVerb(s, "meeting", { meetingId: mid, action: "speak", text: "It's the report." });
      yield result(200, 0.02);
      expect(await s.next()).toContain("is over");
      yield result(250, 0.03);
    });
    const { world, runtime, lab, admin } = env;
    const m = world.ops.openOneOnOne(admin, lab.id);
    await until(() => world.meetings.require(m.id).transcript.length === 1);
    const doc = world.docs.first("buildingId = ? AND state != 'draft'", [lab.id])!;
    world.ops.meetingFocus(admin, m.id, { kind: "doc", id: doc.id });
    world.ops.meetingSay(admin, m.id, "what's this about?");
    await until(() => world.meetings.require(m.id).transcript.length === 3);
    expect(world.meetings.require(m.id).transcript.at(-1)!.text).toBe("It's the report.");
    world.ops.endMeeting(admin, m.id);
    await runtime.whenIdle();
  });

  test("Plan with an agent: the Planner answers its Town Hall 1:1 with the tree brief in its prompt and proposes for no building", async () => {
    const env = await managed(async function* (s) {
      yield init();
      const mid = s.received[0].match(/(mt_[a-z0-9]+)/)![1];
      expect(s.received[0]).toContain("You are the Planner");
      yield* callVerb(s, "propose_goal", { action: "add-goal", parentId: "gl_join", text: "Strangers finish a task", why: "asked in the 1:1" });
      yield* callVerb(s, "meeting", { meetingId: mid, action: "speak", text: "Drafted one proposal." });
      yield result(100, 0.01);
      expect(await s.next()).toContain("is over");
      yield result(150, 0.02);
    });
    const { world, runtime, sdk, admin } = env;
    // the Town Hall draws nothing from the Bank: an allocation of its own pays the Planner
    world.budget.donate(env.seed.admin.id, { tokens: 1_000_000, buildingId: "town-hall", auth: "api-key" });
    const m = world.reorgs.openPlanner(admin, "gl_join");
    const planner = world.reorgs.planner()!;
    await until(() => world.meetings.require(m.id).transcript.length === 2);
    expect(sdk.sessions).toHaveLength(1);
    expect(world.sessions.first("agentId = ? AND status = 'running'", [planner.id])).toMatchObject({ purpose: "manage", meetingId: m.id });
    expect(world.goalProposals.first("proposedBy = ?", [planner.id])).toMatchObject({ buildingId: null, status: "open" });
    world.ops.endMeeting(admin, m.id);
    await runtime.whenIdle();
    expect(world.agents.require(planner.id).status).toBe("idle");
  });

  test("a report's Talk to <author>: the resident author answers its own 1:1 (report id in its prompt) and the session ends with it", async () => {
    const env = await managed(async function* (s) {
      yield init();
      const mid = s.received[0].match(/(mt_[a-z0-9]+)/)![1];
      yield* callVerb(s, "meeting", { meetingId: mid, action: "speak", text: "Sure, ask away." });
      yield result(100, 0.01);
      expect(await s.next()).toContain("is over");
      yield result(150, 0.02);
    });
    const { world, runtime, sdk, by, lab, admin } = env;
    const noor = by("Noor");
    const { id } = await world.verbs.submit_report(noor, { title: "Ocean sink", body: "## Findings\n2.9 GtC/yr", verdict: "continue" });
    await runtime.whenIdle(); // the manager's in-tray session over the new report
    const before = sdk.sessions.length;
    const m = world.ops.openOneOnOne(admin, lab.id, { agentId: noor.id, docId: id });
    await until(() => world.meetings.require(m.id).transcript.length === 2);
    const s = sdk.sessions[before];
    expect(s.received[0]).toContain(m.id);
    expect(s.received[0]).toContain(id);
    expect(world.sessions.first("agentId = ? AND status = 'running'", [noor.id])).toMatchObject({ purpose: "manage", meetingId: m.id });
    world.ops.endMeeting(admin, m.id);
    await runtime.whenIdle();
    expect(world.sessions.first("agentId = ? AND meetingId = ?", [noor.id, m.id])).toMatchObject({ status: "done" });
    expect(world.agents.require(noor.id).status).toBe("idle");
  });

  test("a busy manager waits for the next tick; a quiet 1:1 is closed by the town", async () => {
    const env = await managed(async function* (s) { yield init(); yield result(100, 0.01); await s.next(); yield result(50, 0.01); });
    const { world, runtime, sdk, by, lab, admin, clock } = env;
    const mei = by("Mei");
    world.setStatus(mei.id, "working");
    const m = world.ops.openOneOnOne(admin, lab.id);
    await new Promise((r) => setTimeout(r, 20));
    expect(sdk.sessions).toHaveLength(0);
    world.setStatus(mei.id, "idle");
    await runtime.tickOnce();
    await until(() => sdk.sessions.length === 1);
    clock.t = Date.now() + 21 * 60_000; // meeting timestamps are wall-clock
    await runtime.tickOnce();
    await runtime.whenIdle();
    expect(world.meetings.require(m.id).phase).toBe("done");
    expect(world.sessions.first("agentId = ? AND purpose = 'manage'", [mei.id])).toMatchObject({ status: "done" });
  });

  test("a Bank limit that holds the reply is said in the 1:1, once; clearing it (Try now) lets the manager answer", async () => {
    const env = await managed(async function* (s) {
      yield init();
      const mid = s.received[0].match(/(mt_[a-z0-9]+)/)![1];
      yield* callVerb(s, "meeting", { meetingId: mid, action: "speak", text: "Here now." });
      yield result(100, 0.01);
      await s.next();
      yield result(50, 0.01);
    });
    const { world, runtime, sdk, by, lab, admin, seed } = env;
    const mei = by("Mei");
    const lim = world.bank.availability.limit({ inputId: world.bank.subscriptionInput()!.id, scope: "*", kind: "window", until: new Date(Date.now() + 4 * 3_600_000).toISOString(), reason: "rate_limit_event seven_day_overage_included rejected" });
    const m = world.ops.openOneOnOne(admin, lab.id);
    world.ops.meetingSay(admin, m.id, "hello?");
    await runtime.tickOnce();
    const notices = () => world.meetings.require(m.id).transcript.filter((u) => u.speakerKind === "system");
    expect(sdk.sessions).toHaveLength(0);
    expect(notices()).toHaveLength(1);
    expect(notices()[0].text).toContain("Mei can't reply yet: Test subscription: limited, resets ");
    expect(notices()[0].text).toContain(`"Try now" on that input at the Bank`);
    // a second line under the same hold is not told again
    world.ops.meetingSay(admin, m.id, "helloooo");
    await runtime.tickOnce();
    expect(notices()).toHaveLength(1);
    expect(sdk.sessions).toHaveLength(0);

    world.bank.clearLimit(seed.admin.id, lim.id);
    await runtime.tickOnce();
    await until(() => world.meetings.require(m.id).transcript.some((u) => u.speakerId === mei.id));
    expect(notices()).toHaveLength(1);
    world.ops.endMeeting(admin, m.id);
    await runtime.whenIdle();
  });

  test("an agent in a work session answers its 1:1 beside it, hands the human's request to the work by telling itself, and the work goes on", async () => {
    const work = deferred();
    const env = await managed(async function* (s) {
      yield init();
      if (s.agentId !== s.world.agents.first("name = 'Noor'")!.id) { yield result(50, 0.01); return; } // Mei's in-tray
      const mid = s.received[0].match(/(mt_[a-z0-9]+)/)?.[1];
      if (!mid || !s.received[0].includes("1:1")) {
        // the work session (mid-turn): the human's request arrives from its 1:1 as an interrupt
        expect(await s.next()).toContain("Treat it as direction from Mitchell");
        await work.promise;
        yield* callVerb(s, "submit_report", { title: "Done", body: "## Findings\nok", verdict: "stop" });
        yield result(100, 0.01);
        return;
      }
      expect(s.received[0]).toContain("## What you are doing now");
      expect(s.received[0]).toContain('"Measure the growth rate"');
      yield* callVerb(s, "meeting", { meetingId: mid, action: "speak", text: "I'm measuring the growth rate. What do you need?" });
      yield result(100, 0.01);
      expect(await s.next()).toContain("use the 2025 data");
      yield* callVerb(s, "tell", { to: s.agentId!, text: "Use the 2025 data, not 2024." });
      yield* callVerb(s, "meeting", { meetingId: mid, action: "speak", text: "Passed it to my work session." });
      yield result(120, 0.01);
      expect(await s.next()).toContain("is over");
      yield result(150, 0.02);
    });
    const { world, runtime, sdk, by, lab, admin } = env;
    const noor = by("Noor");
    const asg = world.ops.createWork(null, noor.id, { title: "Measure the growth rate" });
    const noorSessions = () => sdk.sessions.filter((x) => x.agentId === noor.id);
    const running = runtime.runWorkSession(noor.id, asg.id);
    await until(() => noorSessions().length === 1);
    const m = world.ops.openOneOnOne(admin, lab.id, { agentId: noor.id });
    world.ops.meetingSay(admin, m.id, "hello?");
    await until(() => world.meetings.require(m.id).transcript.some((u) => u.speakerId === noor.id));
    expect(noorSessions()).toHaveLength(2); // the work and, beside it, the 1:1
    expect(noorSessions()[1].options.disallowedTools).toContain("mcp__town__submit_report");
    expect(world.meetings.require(m.id).transcript.filter((u) => u.speakerKind === "system")).toHaveLength(0); // no "busy" notice
    const talk = world.sessions.first("agentId = ? AND status = 'running' AND purpose = 'manage'", [noor.id])!;
    expect(talk.meetingId).toBe(m.id);
    expect(world.sessions.first("agentId = ? AND status = 'running' AND purpose = 'work'", [noor.id])).toBeTruthy();

    world.ops.meetingSay(admin, m.id, "Please use the 2025 data");
    await until(() => world.meetings.require(m.id).transcript.some((u) => u.text === "Passed it to my work session."));
    await until(() => noorSessions()[0].received.some((t) => t.includes("Use the 2025 data, not 2024.") && t.includes(m.id)));
    work.resolve();
    await running;
    expect(world.sessions.require(talk.id).status).toBe("running"); // the 1:1 outlives the work
    expect(world.sessions.first("agentId = ? AND purpose = 'work'", [noor.id])!.reportId).not.toBeNull(); // the report is the work's
    world.ops.endMeeting(admin, m.id);
    await runtime.whenIdle();
    expect(world.sessions.require(talk.id).status).toBe("done");
    expect(world.agents.require(noor.id).status).toBe("idle");
    expect(world.sessions.require(talk.id).reportId).toBeNull();
    // each session booked on its own
    expect(world.sessions.require(talk.id).tokens).toBeGreaterThan(0);
  });

  test("a 1:1 opened mid team-lead session cuts its turn short and is answered before the pending batch; a note says so; a later line cuts in again (1:1 mt_q10xf3bkoq decision 2)", async () => {
    const deciding = deferred();
    const cut = { id: "" };
    const waitCut = async (s: { interrupted: boolean }) => { await vi.waitFor(() => { if (!s.interrupted) throw new Error("not yet"); }, { timeout: 2000 }); s.interrupted = false; };
    const aborted = { type: "result", subtype: "error_during_execution", is_error: true, errors: ["interrupted"], num_turns: 1, total_cost_usd: 0, session_id: "sdk-session-1", queued_turn_count: 1 };
    const env = await managed(async function* (s) {
      yield init();
      expect(s.received[0]).not.toMatch(/mt_[a-z0-9]+/); // the in-tray prompt
      const docId = s.received[0].match(/(dc_[a-z0-9]+)/)![1];
      yield text("Reading the Ocean sink report before I decide it.");
      deciding.resolve();
      await waitCut(s);
      yield aborted;
      const opened = (await s.next())!;
      const mid = opened.match(/(mt_[a-z0-9]+)/)![1];
      expect(opened).toContain("cut short");
      expect(s.world.docs.require(docId).decidedAt ?? null).toBeNull(); // answered before the batch it was on
      yield* callVerb(s, "meeting", { meetingId: mid, action: "speak", text: "Hi, deciding reports. What do you need?" });
      yield text("Back to the in-tray.");
      cut.id = mid;
      await waitCut(s);
      yield aborted;
      expect(await s.next()).toContain("Approve it");
      yield* callVerb(s, "meeting", { meetingId: mid, action: "speak", text: "Approving it now." });
      yield* callVerb(s, "review", { docId, decision: "approve" });
      yield result(200, 0.02);
      expect(await s.next()).toContain("is over");
      yield result(250, 0.03);
    });
    const { world, runtime, sdk, by, lab, admin } = env;
    const mei = by("Mei"), noor = by("Noor");
    await world.verbs.submit_report(noor, { title: "Ocean sink", body: "## Findings\n2.9 GtC/yr", verdict: "continue" });
    await deciding.promise;
    const lead = world.sessions.first("agentId = ? AND status = 'running' AND purpose = 'manage'", [mei.id])!;
    expect(lead.meetingId).toBeNull();
    const m = world.ops.openOneOnOne(admin, lab.id);
    await until(() => world.meetings.require(m.id).transcript.some((u) => u.speakerId === mei.id));
    expect(sdk.sessions).toHaveLength(1); // no second session
    expect(world.meetings.require(m.id).transcript[0]).toMatchObject({ speakerKind: "system", text: "Mei is in a team-lead session; it answers between steps." });
    await until(() => cut.id === m.id);
    world.ops.meetingSay(admin, m.id, "Approve it");
    await until(() => world.meetings.require(m.id).transcript.some((u) => u.text === "Approving it now."));
    expect(world.meetings.require(m.id).transcript.filter((u) => u.speakerKind === "system")).toHaveLength(1); // one note per 1:1
    expect(world.events.list({ agentId: mei.id, types: ["system"] }).filter((e) => e.payload.interrupt && e.payload.now)).toHaveLength(2);
    world.ops.endMeeting(admin, m.id);
    await runtime.whenIdle();
    expect(world.sessions.require(lead.id)).toMatchObject({ status: "done", error: null });
    expect(world.agents.require(mei.id).status).toBe("idle");
  });

  test("a tell to yourself outside a 1:1 beside your work is refused", async () => {
    const env = await managed(async function* (s) { yield init(); yield result(50, 0.01); });
    const noor = env.by("Noor");
    await expect(env.world.verbs.tell(noor.id, { to: noor.id, text: "hi" })).rejects.toThrow(/can't tell yourself/);
  });

  test("a redeploy doesn't silence the 1:1: the manager keeps answering, no notice when it had the last word, and a new session answers what it missed", async () => {
    const ok = (stdout = ""): CmdResult => ({ code: 0, stdout, stderr: "" });
    const run: CommandRunner = async (cmd, args) => ok([cmd, ...args].join(" ").startsWith("git rev-parse HEAD") ? "abc1234def\n" : args[0] === "rev-list" ? "0\n" : "");
    const exit = vi.fn();
    const env = await managed(async function* (s) {
      yield init();
      const mid = s.received[0].match(/(mt_[a-z0-9]+)/)![1];
      yield* callVerb(s, "meeting", { meetingId: mid, action: "speak", text: "Hi. What do you need?" });
      yield result(100, 0.01);
      expect(await s.next()).toBe(drainNudgeOneOnOne()); // told to keep answering, not to wrap up
      yield result(110, 0.01);
      expect(await s.next()).toContain("Still there?");
      yield* callVerb(s, "meeting", { meetingId: mid, action: "speak", text: "Yes, still here." });
      yield result(120, 0.01);
      await s.next(); // the restart cuts the session here
    }, { repoRoot: "/repo", redeploy: { run, exit, exitDelayMs: 1, drainPollMs: 1, drainMeetingMs: 300, drainTimeoutMs: 60_000 } });
    const { world, runtime, by, lab, admin } = env;
    const mei = by("Mei");
    const m = world.ops.openOneOnOne(admin, lab.id);
    await until(() => world.meetings.require(m.id).transcript.length === 1);

    expect(runtime.redeploy({ image: false, requestedBy: "Pix" })).toEqual({ started: true });
    await until(() => env.sdk.sessions[0].received.length === 2); // the nudge
    world.ops.meetingSay(admin, m.id, "Still there?"); // during the drain: still answered
    await until(() => world.meetings.require(m.id).transcript.some((u) => u.text === "Yes, still here."));
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(75), { timeout: 3000 }); // the drain didn't wait for the 1:1 to end
    // Mei had the last word: no reply is owed, so the restart posts no notice into this 1:1 (gr_xoso5f3oot)
    expect(world.meetings.require(m.id).transcript.at(-1)!.text).toBe("Yes, still here.");
    expect(world.meetings.require(m.id).transcript.some((u) => u.speakerKind === "system")).toBe(false);
    world.ops.meetingSay(admin, m.id, "Also, can Noor pull SOCAT?"); // spoken while the server restarts
    await runtime.stop();

    // the restarted server: the orphaned session is reconciled, the open 1:1 wakes the manager with what it missed
    world.ops.reconcile([]);
    let prompt = "";
    const sdk2 = fakeSdk(world, async function* (s) {
      prompt = s.received[0];
      yield init();
      yield* callVerb(s, "meeting", { meetingId: m.id, action: "speak", text: "Back after the restart: yes, assigning Noor." });
      yield result(100, 0.01);
      await s.next();
    });
    const runtime2 = startRuntime({ world, mcpUrl: "http://127.0.0.1:4321/mcp", sdk: sdk2, intervalMs: 0, exportDir: false, deskBackend: new HostBackend() });
    await runtime2.tickOnce();
    await until(() => world.meetings.require(m.id).transcript.at(-1)!.text.startsWith("Back after the restart"));
    expect(prompt).toContain("still unanswered:\n- ");
    expect(prompt).toContain("Also, can Noor pull SOCAT?");
    expect(prompt.split("still unanswered")[1]).not.toContain("Still there?"); // only lines after its last reply count as missed
    expect(world.sessions.first("agentId = ? AND status = 'running'", [mei.id])).toMatchObject({ purpose: "manage", meetingId: m.id });
    await runtime2.stop();
  });

  test("after a restart an idle 1:1 (the agent had the last word) starts no session; the human's next line wakes it", async () => {
    const env = await managed(async function* (s) {
      yield init();
      const mid = s.received[0].match(/(mt_[a-z0-9]+)/)![1];
      yield* callVerb(s, "meeting", { meetingId: mid, action: "speak", text: "Hi." });
      yield result(100, 0.01);
      expect(await s.next()).toContain("thanks, that's all");
      yield* callVerb(s, "meeting", { meetingId: mid, action: "speak", text: "Bye." });
      yield result(120, 0.01);
      await s.next(); // the restart cuts the session here
    });
    const { world, runtime, by, lab, admin } = env;
    const mei = by("Mei");
    const m = world.ops.openOneOnOne(admin, lab.id);
    await until(() => world.meetings.require(m.id).transcript.length === 1);
    world.ops.meetingSay(admin, m.id, "thanks, that's all");
    await until(() => world.meetings.require(m.id).transcript.at(-1)!.text === "Bye.");
    await runtime.stop();
    world.ops.reconcile([]);

    // the restarted server: Mei had the last word, so nothing starts and nothing is posted
    let started = 0;
    const sdk2 = fakeSdk(world, async function* (s) {
      started++;
      yield init();
      expect(s.received[0]).toContain("one more thing");
      yield* callVerb(s, "meeting", { meetingId: m.id, action: "speak", text: "Sure." });
      yield result(100, 0.01);
      await s.next();
    });
    const runtime2 = startRuntime({ world, mcpUrl: "http://127.0.0.1:4321/mcp", sdk: sdk2, intervalMs: 0, exportDir: false, deskBackend: new HostBackend() });
    const before = world.meetings.require(m.id).transcript.length;
    await runtime2.tickOnce();
    await runtime2.tickOnce();
    expect(started).toBe(0);
    expect(world.sessions.first("agentId = ? AND status = 'running'", [mei.id])).toBeUndefined();
    expect(world.meetings.require(m.id).transcript).toHaveLength(before);
    // the human speaks again: that wakes it
    world.ops.meetingSay(admin, m.id, "one more thing");
    await runtime2.tickOnce();
    await until(() => world.meetings.require(m.id).transcript.at(-1)!.text === "Sure.");
    expect(started).toBe(1);
    await runtime2.stop();
  });
});

describe("the 1:1 quiet clock counts only the human (gr_xoso5f3oot)", () => {
  const at = (min: number) => new Date(Date.UTC(2026, 10, 22, 12, min)).toISOString();
  const line = (speakerId: string, speakerKind: string, min: number, text = "x") => ({ speakerId, speakerKind, text, at: at(min) });
  const meeting = (transcript: ReturnType<typeof line>[]) => ({ id: "mt_x", kind: "one-on-one", facilitatorId: "ag_mgr", phase: "discussing", startedAt: at(0), createdAt: at(0), transcript }) as unknown as Meeting;

  test("runs from the agent's first reply to the human's last line; Town notices and later agent lines don't reset it", () => {
    const m = meeting([line("ag_mgr", "agent", 1), line("us_h", "user", 5), line("ag_mgr", "agent", 6), line("system", "system", 20, "reply waits on a redeploy"), line("ag_mgr", "agent", 21, "Back again")]);
    expect(oneOnOneQuietSince(m, Date.parse(at(21)))).toBe(Date.parse(at(6))); // a restart's new session doesn't count either
    expect(oneOnOneWaiting(m)).toBe(false);
  });

  test("an unanswered human line runs it from that line, or from the answering session's start when woken late", () => {
    const m = meeting([line("ag_mgr", "agent", 1), line("us_h", "user", 5), line("system", "system", 6)]);
    expect(oneOnOneQuietSince(m)).toBe(Date.parse(at(5)));
    expect(oneOnOneQuietSince(m, Date.parse(at(40)))).toBe(Date.parse(at(40)));
    expect(oneOnOneWaiting(m)).toBe(true);
  });

  test("with no human line yet it runs from the agent's greeting; a 1:1 the agent hasn't spoken in yet waits for it", () => {
    expect(oneOnOneQuietSince(meeting([line("ag_mgr", "agent", 2), line("system", "system", 15), line("ag_mgr", "agent", 16)]), Date.parse(at(16)))).toBe(Date.parse(at(2)));
    expect(oneOnOneWaiting(meeting([line("ag_mgr", "agent", 2)]))).toBe(false);
    expect(oneOnOneWaiting(meeting([]))).toBe(true);
    expect(oneOnOneQuietSince(meeting([]))).toBe(Date.parse(at(0)));
  });
});
