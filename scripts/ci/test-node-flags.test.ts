import { describe, expect, it } from "vitest";

describe("the node flags of a test process", () => {
  // `vitest --execArgv=...` is accepted but does not reach the test process,
  // so the flag is checked where it has to work.
  it("runs without V8's wasm code collection (vitest.config.ts)", () => {
    expect(process.execArgv).toContain("--no-wasm-code-gc");
  });
});
