import { describe, expect, it, vi } from "vitest";
import { allowedTransition, requireDemoSource } from "./source-pin.ts";
import { main } from "./osvjezi.ts";

const blocked = "API 1.518.0";

describe("isolated demo 1.518.0", () => {
  it("accepts the reviewed SQL and all three ledgers", () => {
    expect(requireDemoSource).not.toThrow();
  });

  it.each(["main", "logs", "legal"])(
    "refuses changed SQL in %s even with the pinned ledger",
    async (name) => {
      const ledger = await import("../../scripts/db/index.ts");
      const read = ledger.readMigrations;
      const mock = vi.spyOn(ledger, "readMigrations").mockImplementation((dir) => {
        const files = read(dir);
        if (dir.replaceAll("\\", "/").endsWith("/" + name + "/migrations"))
          files.set("unexpected.sql", Buffer.from("SELECT 1"));
        return files;
      });
      try {
        expect(requireDemoSource).toThrow(blocked);
      } finally {
        mock.mockRestore();
      }
    },
  );

  it("refuses unsupported states before any write", () => {
    const counts = (applied: number, pending: number) => ({
      applied,
      pending: Array.from({ length: pending }),
    });
    const legal = counts(5, 0);
    expect(allowedTransition(counts(617, 52), legal)).toBe(true);
    expect(allowedTransition(counts(669, 0), legal)).toBe(true);
    for (const n of [616, 618, 657, 668])
      expect(allowedTransition(counts(n, 669 - n), legal)).toBe(false);
    expect(allowedTransition(counts(617, 51), legal)).toBe(false);
    expect(allowedTransition(counts(617, 52), counts(4, 1))).toBe(false);
    expect(allowedTransition(counts(617, 52), counts(5, 1))).toBe(false);
  });

  it("rejects a partial write request without prompting", async () => {
    const read = vi.fn(() => {
      throw Error("unexpected access");
    });
    expect(await main(["--bez-pravne"], {}, { hidden: read, visible: read, write: vi.fn() })).toBe(
      2,
    );
    expect(read).not.toHaveBeenCalled();
  });

  it("refuses the old API before building, reading credentials or opening a connection", async () => {
    vi.resetModules();
    const read = vi.fn(() => {
      throw Error("unexpected access");
    });
    const buildServer = vi.fn();
    vi.doMock("../../server/contracts/index.ts", async (original) => ({
      ...(await original<typeof import("../../server/contracts/index.ts")>()),
      ...Object.fromEntries([["API_VERSION", "1.511.0"]]),
    }));
    vi.doMock("../../scripts/build/index.ts", () => ({ buildServer }));
    try {
      await expect(import("./build.ts")).rejects.toThrow(blocked);
      expect(buildServer).not.toHaveBeenCalled();
      const { checkDemo } = await import("./demo.ts");
      const env = new Proxy({}, { get: read });
      expect(() => checkDemo(env)).toThrow(blocked);
      const refresh = await import("./osvjezi.ts");
      for (const args of [[], ["--stanje"], ["--stanje", "--bez-pravne"]]) {
        const write = vi.fn();
        expect(await refresh.main(args, env, { hidden: read, visible: read, write })).toBe(2);
        expect(write).toHaveBeenCalledWith(expect.stringContaining(blocked));
      }
      expect(read).not.toHaveBeenCalled();
    } finally {
      vi.doUnmock("../../server/contracts/index.ts");
      vi.doUnmock("../../scripts/build/index.ts");
      vi.resetModules();
    }
  });
});

it("stops a 617 to 618 race under the migration lock before dbmate starts", async () => {
  const { EventEmitter } = await import("node:events");
  const { runLocked } = await import("../../scripts/db/index.ts");
  const { checkLockedPrefix } = await import("./locked.ts");
  const calls: string[] = [];
  const client = Object.assign(new EventEmitter(), {
    query: async (sql: string) => {
      calls.push(sql);
      return { rows: Array.from({ length: 618 }, () => ({ version: "changed" })) };
    },
    end: async () => {
      calls.push("closed");
    },
  });
  const start = vi.fn(() => {
    throw Error("must not start");
  });
  expect(
    await runLocked({
      connect: async () => client,
      beforeStart: checkLockedPrefix,
      start,
      log: vi.fn(),
    }),
  ).toBe(1);
  expect(start).not.toHaveBeenCalled();
  expect(calls.join(" ")).toMatch(/pg_advisory_lock.*SELECT version.*closed/);
});
