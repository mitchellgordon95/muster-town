import { afterEach, describe, expect, it, vi } from "vitest";
import type { AuthMe } from "@muster-town/schema";
import { RESEARCH_SIGN_IN_WARNING, signInWithGithub } from "../src/auth/auth";
import { store } from "../src/state";

const me = (status: "consented" | "ended") => ({ researchSession: { id: "rx_1", status, openedAt: null, consentedAt: null, endedAt: null } }) as unknown as AuthMe;

describe("sign in during a research session (gr_7u3lm88fqt step 2, dry run dc_5d1chk5itq)", () => {
  afterEach(() => { vi.unstubAllGlobals(); store.set({ me: null }); });
  it("a running session asks first, and Cancel keeps the friend in the session", () => {
    const confirm = vi.fn(() => false);
    const location = { href: "https://muster.town/workshop/" };
    vi.stubGlobal("confirm", confirm);
    vi.stubGlobal("location", location);
    store.set({ me: me("consented") });
    signInWithGithub();
    expect(confirm).toHaveBeenCalledWith(RESEARCH_SIGN_IN_WARNING);
    expect(location.href).toBe("https://muster.town/workshop/");
    expect(RESEARCH_SIGN_IN_WARNING).toContain("ends your research session");
  });
  it("a stopped session, or none, signs in without asking", () => {
    const confirm = vi.fn(() => false);
    vi.stubGlobal("confirm", confirm);
    vi.stubGlobal("location", { href: "" });
    store.set({ me: me("ended") });
    signInWithGithub();
    store.set({ me: null });
    signInWithGithub();
    expect(confirm).not.toHaveBeenCalled();
  });
});
