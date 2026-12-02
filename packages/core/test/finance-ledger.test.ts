import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { csvCell, ledgerCheck, ledgerCreditRows, ledgerSessionRows, toCsv, CREDIT_COLUMNS, LEDGER_EXACT_FROM, SESSION_COLUMNS, sessionTokens, type LedgerSession } from "../src/index.ts";

const MODEL = "claude-opus-5-5";
const sess = (id: string, agentId: string, startedAt: string, output: number, extra: Partial<LedgerSession> = {}): LedgerSession => ({
  id, agentId, assignmentId: null, purpose: "work", status: "done", model: MODEL, bankModel: MODEL, byModel: null, startedAt, endedAt: startedAt,
  lane: null, grantId: null, input: 0, output, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0, ...extra,
});

describe("finance ledger (GET /api/finance/ledger/*.csv, ledgerCheck, gr_igal9x7xnx)", () => {
  it("writes one session row per session, oldest first, with the booked adj. tokens and a building from the assignment", () => {
    const sessions = [
      sess("se_b", "ag_1", "2026-11-20T10:00:00.000Z", 300, { assignmentId: "as_1", lane: "grant", grantId: "gr_1" }),
      sess("se_a", "ag_2", "2026-11-19T10:00:00.000Z", 100, { input: 1000, cacheRead: 20_000 }),
    ];
    const rows = ledgerSessionRows({
      sessions, agents: new Map([["ag_1", { name: "Nell 1", buildingId: "bl_home" }], ["ag_2", { name: "Pix", buildingId: "workshop" }]]),
      assignmentBuildings: new Map([["as_1", "bl_bank"]]), buildingNames: new Map([["bl_bank", "Bank Transparency"], ["workshop", "Town Workshop"]]),
    });
    expect(rows.map((r) => r[0])).toEqual(["se_a", "se_b"]);
    const at = (name: string) => SESSION_COLUMNS.indexOf(name as never);
    expect(rows[1]![at("building")]).toBe("Bank Transparency");
    expect(rows[1]![at("agent")]).toBe("Nell 1");
    expect(rows[1]![at("adjusted_tokens")]).toBe(300);
    expect(rows[0]![at("building")]).toBe("Town Workshop");
    expect(rows[0]![at("adjusted_tokens")]).toBe(sessionTokens(sessions[1]!));
    expect(rows.every((r) => r.length === SESSION_COLUMNS.length)).toBe(true);
  });

  it("writes one credit row per Bank credit with its input and funder", () => {
    const rows = ledgerCreditRows({
      credits: [{ id: "cr_2", inputId: "in_1", rawTokens: 9, tokens: 500, createdAt: "2026-11-02T00:00:00.000Z", expiresAt: null },
        { id: "cr_1", inputId: "in_1", rawTokens: 0, tokens: 700, createdAt: "2026-11-01T00:00:00.000Z", expiresAt: "2026-11-02T00:00:00.000Z" }],
      inputs: [{ id: "in_1", label: "Max plan", source: "subscription", userId: "us_1" }], userNames: new Map([["us_1", "Mitchell"]]),
    });
    expect(rows).toEqual([
      ["cr_1", "2026-11-01T00:00:00.000Z", "2026-11-02T00:00:00.000Z", "in_1", "Max plan", "subscription", "Mitchell", 0, 700],
      ["cr_2", "2026-11-02T00:00:00.000Z", null, "in_1", "Max plan", "subscription", "Mitchell", 9, 500],
    ]);
    expect(CREDIT_COLUMNS).toHaveLength(9);
  });

  it("quotes commas and quotes, and keeps text from being read as a formula", () => {
    expect(csvCell('a, "b"')).toBe('"a, ""b"""');
    expect(csvCell("=SUM(A1)")).toBe("'=SUM(A1)");
    expect(csvCell(-5)).toBe("-5");
    expect(csvCell(null)).toBe("");
    expect(toCsv(["x", "y"], [[1, "a\nb"]])).toBe('x,y\n1,"a\nb"\n');
  });

  it("re-adds the files against used and credited and explains the session diff by agent", () => {
    const sessions = [
      sess("se_1", "ag_1", "2026-10-30T10:00:00.000Z", 100), // before exact charging: its debits were 120
      sess("se_2", "ag_2", "2026-11-20T10:00:00.000Z", 50),
      sess("se_3", "ag_2", "2026-11-21T10:00:00.000Z", 25, { status: "running" }),
    ];
    const debits = [{ agentId: "ag_1", tokens: 120 }, { agentId: "ag_2", tokens: 75 }, { agentId: "ag_9", tokens: 4 }];
    const credits = [{ id: "c1", inputId: "i", rawTokens: 0, tokens: 1000, createdAt: "2026-11-01T00:00:00.000Z", expiresAt: null }];
    const c = ledgerCheck({ sessions, credits, debits }, { used: 199 + 10, credited: 1000, usedDonations: 10 });
    expect(c.sessions).toEqual({ rows: 3, sum: 175, used: 209, diff: 34, running: 1 });
    expect(c.credits).toEqual({ rows: 1, sum: 1000, credited: 1000, diff: 0 });
    expect(c.explained.byAgent.map((r) => [r.agentId, r.diff])).toEqual([["ag_1", 20], ["ag_9", 4]]);
    expect(c.explained.byAgent[1]).toMatchObject({ sessions: 0, firstAt: null });
    expect(c.explained).toMatchObject({ ok: true, donations: 10, beforeExact: 20, exactFrom: LEDGER_EXACT_FROM, otherAgents: { agents: 0, diff: 0 } });
    expect(c.ok).toBe(true);
    // a credit missing from the file fails the check
    expect(ledgerCheck({ sessions, credits, debits }, { used: 209, credited: 1001, usedDonations: 10 }).ok).toBe(false);
  });

  it("property: the per-agent split plus donations always equals the diff, and every session is one CSV line", () => {
    const agent = fc.constantFrom("ag_1", "ag_2", "ag_3", "ag_4");
    const arb = fc.record({
      sessions: fc.array(fc.record({ agentId: agent, output: fc.nat(10_000), input: fc.nat(100_000), day: fc.integer({ min: 25, max: 30 }) }), { maxLength: 30 }),
      debits: fc.array(fc.record({ agentId: fc.constantFrom("ag_1", "ag_2", "ag_3", "ag_9"), tokens: fc.nat(10_000) }), { maxLength: 30 }),
      donations: fc.nat(5_000),
      names: fc.array(fc.string(), { minLength: 4, maxLength: 4 }),
    });
    fc.assert(fc.property(arb, (a) => {
      const sessions = a.sessions.map((s, i) => sess(`se_${i}`, s.agentId, `2026-10-${s.day}T10:00:00.000Z`, s.output, { input: s.input }));
      const used = a.debits.reduce((t, d) => t + d.tokens, 0) + a.donations;
      const c = ledgerCheck({ sessions, credits: [], debits: a.debits }, { used, credited: 0, usedDonations: a.donations });
      const listed = c.explained.byAgent.reduce((t, r) => t + r.diff, 0) + c.explained.otherAgents.diff;
      expect(listed + c.explained.donations).toBe(c.sessions.diff);
      expect(c.explained.ok && c.ok).toBe(true);
      const agents = new Map(["ag_1", "ag_2", "ag_3", "ag_4"].map((id, i) => [id, { name: a.names[i]!, buildingId: null }]));
      const rows = ledgerSessionRows({ sessions, agents });
      expect(rows.reduce((t, r) => t + Number(r[SESSION_COLUMNS.indexOf("adjusted_tokens")]), 0)).toBe(c.sessions.sum);
      // quoted cells keep a row on one CSV record however odd the agent's name
      expect(toCsv(SESSION_COLUMNS, rows).split("\n").filter((l) => /^se_/.test(l)).length).toBeLessThanOrEqual(rows.length);
    }));
  });
});
