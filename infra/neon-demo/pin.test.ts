import { describe, expect, it, vi } from "vitest";
import { checkDemo } from "./demo.ts";
import { main } from "./osvjezi.ts";

const blocked = "API 1.511.0";

describe("the archived Neon demo on the current server", () => {
  it.each([{ args: [] }, { args: ["--stanje"] }, { args: ["--stanje", "--bez-pravne"] }])(
    "refuses before reading the environment or asking for an owner URL (%j)",
    async ({ args }) => {
      const read = vi.fn(() => {
        throw Error("unexpected access");
      });
      const write = vi.fn();
      expect(
        await main(args, new Proxy({}, { get: read }), { hidden: read, visible: read, write }),
      ).toBe(2);
      expect(read).not.toHaveBeenCalled();
      expect(write).toHaveBeenCalledWith(expect.stringContaining(blocked));
    },
  );

  it("refuses before calling the builder", async () => {
    const buildServer = vi.fn();
    vi.doMock("../../scripts/build/index.ts", () => ({ buildServer }));
    try {
      await expect(import("./build.ts")).rejects.toThrow(blocked);
      expect(buildServer).not.toHaveBeenCalled();
    } finally {
      vi.doUnmock("../../scripts/build/index.ts");
    }
  });

  it("rejects a different migration ledger even at the approved API version", async () => {
    vi.resetModules();
    vi.doMock("../../server/contracts/index.ts", () =>
      Object.fromEntries([["API_VERSION", "1.511.0"]]),
    );
    try {
      const pin = await import("./pin.ts");
      expect(pin.requireDemoApi).not.toThrow();
      expect(pin.requireDemoSource).toThrow(blocked);
    } finally {
      vi.doUnmock("../../server/contracts/index.ts");
      vi.resetModules();
    }
  });

  it("refuses before inspecting a connection or a key", () => {
    const read = vi.fn(() => {
      throw Error("unexpected access");
    });
    expect(() => checkDemo(new Proxy({}, { get: read }))).toThrow(blocked);
    expect(read).not.toHaveBeenCalled();
  });
});
