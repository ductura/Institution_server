import { describe, expect, it } from "vitest";

import { zagrebReadableMinute } from "./zagreb.ts";

describe("zagrebReadableMinute", () => {
  it("reads winter time as UTC+1 and summer time as UTC+2", () => {
    expect(zagrebReadableMinute("2026-12-19T08:05:00.000Z")).toBe("19. 12. 2026. 09:05");
    expect(zagrebReadableMinute("2026-07-01T22:30:00.000Z")).toBe("2. 7. 2026. 00:30");
  });

  it("is an empty cell for what is not an instant", () => {
    expect(zagrebReadableMinute("not an instant")).toBe("");
  });
});
