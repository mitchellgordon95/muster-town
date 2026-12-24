import { describe, expect, it } from "vitest";
import { formatForks } from "../src/forks.ts";

describe("formatForks with no readable fork", () => {
  it("says none is running only when none is hidden either", () => {
    expect(formatForks({ forks: [], hidden: 0 })).toContain("(no fork is running)");
    const hidden = formatForks({ forks: [], hidden: 4 });
    expect(hidden).toContain("(4 more you may not read)");
    expect(hidden).toContain("(none you may read)");
    expect(hidden).not.toContain("no fork is running");
  });
});
