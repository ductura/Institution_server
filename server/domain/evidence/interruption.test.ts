import { describe, expect, it } from "vitest";

import { INTERRUPTION_CAUSES, isClientInterruption, isInterruptionCause } from "./interruption.ts";

describe("isClientInterruption (R-143)", () => {
  it("takes the two known causes, stated by the client", () => {
    expect(INTERRUPTION_CAUSES).toEqual(["offline", "unclean_close"]);
    for (const cause of INTERRUPTION_CAUSES) {
      expect(isInterruptionCause(cause)).toBe(true);
      expect(isClientInterruption({ cause, statedBy: "client" })).toBe(true);
    }
  });

  it.each([
    ["nothing", undefined],
    ["null", null],
    ["a text", "offline"],
    ["no cause", { statedBy: "client" }],
    ["another cause", { cause: "crash", statedBy: "client" }],
    ["another author", { cause: "offline", statedBy: "server" }],
    ["no author", { cause: "offline" }],
    ["one more key", { cause: "offline", statedBy: "client", device: "x" }],
  ])("refuses %s", (_, value) => {
    expect(isClientInterruption(value)).toBe(false);
  });
});
