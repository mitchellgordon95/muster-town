import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { FIRST_SESSION_TASKS, type AuthMe } from "@muster-town/schema";
import { ResearchBar } from "../src/research";

const me = (status: "invited" | "consented" | "ended") => ({ researchSession: { id: "rx_1", status, openedAt: null, consentedAt: null, endedAt: null } }) as unknown as AuthMe;

describe("research bar: the first session (gr_7u3lm88fqt step 1)", () => {
  it("a running session lists the three tasks as checkboxes, unticked, with Stop", () => {
    const html = renderToStaticMarkup(<ResearchBar me={me("consented")} />);
    for (const t of FIRST_SESSION_TASKS) expect(html).toContain(t);
    expect(html.match(/type="checkbox"/g)).toHaveLength(3);
    expect(html).not.toContain("checked");
    expect(html).toContain(">Stop</button>");
  });
  it("a stopped session says so and lists no tasks; a session not yet agreed shows nothing", () => {
    const ended = renderToStaticMarkup(<ResearchBar me={me("ended")} />);
    expect(ended).toContain("Research session stopped");
    expect(ended).not.toContain("checkbox");
    expect(renderToStaticMarkup(<ResearchBar me={me("invited")} />)).toBe("");
  });
});
