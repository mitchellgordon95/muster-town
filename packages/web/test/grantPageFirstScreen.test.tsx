import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { GrantRow, pageSpendLine } from "../src/panels/Places";
import { krDueWords } from "../src/panels/keyResults";
import { store } from "../src/state";
import { grants } from "../src/mock/fixture";

vi.mock("../src/map/sprites", async (orig) => ({ ...(await orig<object>()), portraitUrl: () => "", iconUrl: () => "" }));

// gr_3puhm1vleo step 2 (kr_5xm2s5yz94): a grant page's first screen reads its key results in full, its due dates in words, one spend line
describe("a funded grant's page, first screen", () => {
  it("says a due date in words, late ones flagged", () => {
    const today = "2026-12-23";
    expect(krDueWords({ status: "open", due: "2026-12-28" }, today)).toEqual({ text: "due in 5 days", late: false });
    expect(krDueWords({ status: "claimed", due: "2026-12-24" }, today)).toEqual({ text: "due tomorrow", late: false });
    expect(krDueWords({ status: "open", due: "2026-12-23" }, today)).toEqual({ text: "due today", late: false });
    expect(krDueWords({ status: "open", due: "2026-12-20" }, today)).toEqual({ text: "3 days late", late: true });
    expect(krDueWords({ status: "open", due: "2026-12-22" }, today)).toEqual({ text: "1 day late", late: true });
    expect(krDueWords({ status: "met", due: "2026-12-14" }, today)).toEqual({ text: "was due Dec 14", late: false });
    expect(krDueWords({ status: "open", due: null }, today)).toBeNull();
  });

  it("has one plain spend line", () => {
    const base = { outcome: null, spentTokens: 99_000, grantTokens: 390_000, askTokens: 390_000, fundedAt: null };
    expect(pageSpendLine({ ...base, status: "funded" })).toBe("Spent 99k of 390k tokens (25%)");
    expect(pageSpendLine({ ...base, status: "proposed", grantTokens: null })).toBe("Asks 390k tokens");
    expect(pageSpendLine({ ...base, status: "closed", outcome: "done" })).toBe("Spent 99k of 390k tokens; 291k went back to the Bank");
  });

  it("shows each key result whole with its due words, and leaves the ask, estimate, sizes and managing to Plan", () => {
    const long = "A grant page first screen shows each key result full text with no cut in the middle of a sentence, however long it runs on the page.";
    const g = { ...grants.find((x) => x.status === "funded")!, keyResults: [
      { ...grants.find((x) => x.status === "funded")!.keyResults[0]!, id: "kr_a", text: long, status: "open" as const, due: "2020-01-01" },
    ] };
    store.state = { ...store.state, me: null, agents: { ag_m: { id: "ag_m", name: "Moss", kind: "resident", status: "idle", homeBuildingId: g.buildingId, buildingId: g.buildingId, forkOf: null } } as never, buildings: [{ id: g.buildingId, name: "B", managerAgentId: "ag_m" }] as never };
    const h = renderToStaticMarkup(<GrantRow grant={g} onPage onDecided={() => undefined} onOpenDoc={() => undefined} />);
    expect(h).toContain(long);
    expect(h).not.toContain("…");
    expect(h).toMatch(/class="kr-due late" title="due 2020-01-01">[\d,]+ days late/);
    expect(h).toContain("How to check it");
    expect(h).not.toContain("adj. tokens");
    expect(h).not.toContain("(model)");
    expect(h).not.toContain("Managing it");
    expect(h).not.toContain("step-strip");
    expect(h).not.toContain("sessions draw on it");
  });
});
