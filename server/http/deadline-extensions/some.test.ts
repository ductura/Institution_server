import { describe, expect, it } from "vitest";

import { anyExtended } from "./some.ts";

// KONZ-NASTAVA-SRV: the extension for named students is a deadline change only when
// at least one deadline moved. Invented ids only.
const STUDENT = "00000000-0000-4000-8000-0000000000e1";

describe("anyExtended", () => {
  it("is true when one student was extended", () => {
    expect(
      anyExtended({
        items: [
          { studentId: STUDENT, outcome: "skipped", reason: "not_later" },
          { studentId: STUDENT, outcome: "extended" },
        ],
      }),
    ).toBe(true);
  });

  it.each([
    ["every student skipped", { items: [{ studentId: STUDENT, outcome: "skipped" }] }],
    ["no items", { items: [] }],
    ["no list", {}],
    ["no body", null],
    ["items that are no objects", { items: [null, "extended", 1] }],
  ])("is false for %s", (_why, body) => {
    expect(anyExtended(body)).toBe(false);
  });
});
