import { describe, expect, it } from "vitest";

import { createConnectionsReader } from "./connections.ts";

// SRV-INFRA-METRIKE: the connection states of the view. Sources and the
// monotonic clock are fakes; error texts are invented and must never pass.
const ALL_OK = { main: "ok", logs: "ok", legal: "ok" } as const;

describe("the connections of the infrastructure view", () => {
  it("maps health and readiness to closed words; the queue is nije_provjereno", async () => {
    const read = createConnectionsReader({
      health: async () => ({ main: "ok", logs: "nedostupno", legal: "nije_konfigurirano" }),
      readiness: async () => ({ capabilities: { storage: "ok", signing: "nije_konfigurirano" } }),
    });
    expect(await read()).toEqual({
      mainDatabase: "ok",
      logsDatabase: "nedostupno",
      legalDatabase: "nije_konfigurirano",
      storage: "ok",
      signing: "nije_konfigurirano",
      queue: "nije_provjereno",
    });
  });

  it("without a readiness check storage and signing are nije_provjereno", async () => {
    const read = createConnectionsReader({ health: async () => ALL_OK });
    const states = await read();
    expect([states.storage, states.signing, states.queue]).toEqual([
      "nije_provjereno",
      "nije_provjereno",
      "nije_provjereno",
    ]);
  });

  it("a source that throws, rejects or answers another word is nedostupno, never its text", async () => {
    const read = createConnectionsReader({
      health: () => {
        throw new Error("connect ECONNREFUSED 10.0.0.7:5432 user=ductus");
      },
      readiness: async () => {
        throw new Error("https://bucket.example.invalid failed");
      },
    });
    const states = await read();
    expect(JSON.stringify(states)).not.toMatch(/ECONNREFUSED|10\.0\.0\.7|bucket/u);
    expect(states).toEqual({
      mainDatabase: "nedostupno",
      logsDatabase: "nedostupno",
      legalDatabase: "nedostupno",
      storage: "nedostupno",
      signing: "nedostupno",
      queue: "nije_provjereno",
    });
    const odd = createConnectionsReader({
      health: async () => ({ main: "postgres://host", logs: 1, legal: null }) as never,
      readiness: async () => ({ capabilities: { storage: "radi" } }),
    });
    expect(await odd()).toMatchObject({
      mainDatabase: "nedostupno",
      logsDatabase: "nedostupno",
      legalDatabase: "nedostupno",
      storage: "nedostupno",
    });
  });

  it("reads no getter or inherited key of a report", async () => {
    const report = Object.create({ main: "ok" }) as Record<string, string>;
    Object.defineProperty(report, "logs", { get: () => "ok", enumerable: true });
    const read = createConnectionsReader({ health: async () => report as never });
    expect(await read()).toMatchObject({ mainDatabase: "nedostupno", logsDatabase: "nedostupno" });
  });

  it("a source past the deadline is nedostupno", async () => {
    const read = createConnectionsReader({
      health: () => new Promise(() => undefined),
      readiness: () => new Promise(() => undefined),
      deadlineMs: 5,
    });
    expect(await read()).toMatchObject({ mainDatabase: "nedostupno", storage: "nedostupno" });
  });

  it("one read answers every caller within the reuse time, then reads again", async () => {
    let clock = 0;
    let reads = 0;
    const read = createConnectionsReader({
      health: async () => {
        reads += 1;
        return ALL_OK;
      },
      monotonic: () => clock,
      reuseMs: 5_000,
    });
    await Promise.all([read(), read(), read()]);
    expect(reads).toBe(1);
    clock = 4_999;
    await read();
    expect(reads).toBe(1);
    clock = 10_000;
    await read();
    expect(reads).toBe(2);
  });

  it("refuses a health that is not a function", () => {
    expect(() => createConnectionsReader({ health: undefined as never })).toThrow(RangeError);
  });
});
