// SRV-DNEVNIK-WORKER-PRAVA: the chain reader and the runner of the nightly
// chain check over scripted ports and a manual clock. Every id, hash, byte
// and text here is invented.
import { describe, expect, it, vi } from "vitest";

import type { WorkerSignedChainRead } from "../../database/index.ts";
import type { LogLevel } from "../../log/index.ts";
import { reversedReads } from "../../../test-support/reversed-reads/index.ts";

import {
  createNightlyChainCheckWorker,
  createNightlyChainReader,
  MAX_NIGHTLY_CATCH_UP_SLOTS,
  NIGHTLY_CHAIN_CHECK_FAILED_EVENT,
  NIGHTLY_CHAIN_CHECK_RUN_EVENT,
  NIGHTLY_CHAIN_CHECK_STALLED_EVENT,
} from "./index.ts";
import { STORAGE_RECHECK_MS } from "./stored-segments.ts";

const INSTITUTION = "c7a1e5d3-2b9f-4c86-a4e0-6d3b8f1c9e27";
const H = (letter: string) => letter.repeat(64);
const KEYS = [{ keyId: "kljuc-izmisljeni" }] as never;
const DOMAIN = "3f8b1d62-7a4e-4c95-b0d3-e61a9c2f5b84";
const RECEIPT = (n: number, over: Record<string, unknown> = {}) => ({
  payload: {
    receiptId: `potvrda-${n}`,
    evidencePackageId: "pkg-a",
    evidenceDomainId: DOMAIN,
    ...over,
  },
  signature: {},
});
const signal = () => new AbortController().signal;

function chainRead(over: Partial<{ segments: unknown[]; initialDocument: string | null }> = {}) {
  return {
    status: "found",
    chain: {
      institutionId: INSTITUTION,
      headSegmentHash: H("c"),
      initialDocument: '{"type":"doc","content":[]}',
      segments: [
        { segmentHash: H("b"), receipt: RECEIPT(1) },
        { segmentHash: H("c"), receipt: RECEIPT(2) },
      ],
      ...over,
    },
  } as WorkerSignedChainRead;
}

function reader(
  read: WorkerSignedChainRead,
  options: {
    stored?: (hash: string) => unknown;
    keys?: () => Promise<unknown>;
    maxBytes?: number;
    listed?: unknown;
    now?: () => number;
  } = {},
) {
  const payloads = {
    readImmutable: vi.fn(
      async ({ segmentHash }: { segmentHash: string }) =>
        (options.stored?.(segmentHash) ?? {
          status: "found",
          bytes: new TextEncoder().encode(segmentHash.slice(0, 4)),
        }) as never,
    ),
  };
  const source = {
    listChanged: vi.fn(
      async () => (options.listed ?? { status: "found", ids: ["pkg-a"] }) as never,
    ),
    readSignedChain: vi.fn(async () => read),
  };
  return {
    payloads,
    source,
    ports: createNightlyChainReader({
      evidenceDomainId: DOMAIN,
      source,
      readKeys: (options.keys ?? (async () => ({ status: "ok", keys: KEYS }))) as never,
      payloads,
      ...(options.maxBytes === undefined ? {} : { maxBytes: options.maxBytes }),
      ...(options.now === undefined ? {} : { now: options.now }),
    }),
  };
}

describe("createNightlyChainReader", () => {
  it("hands the job the whole confirmed chain with the package's head, its starting document and the keys", async () => {
    const { ports, payloads } = reader(chainRead());
    const read = await ports.readChain("pkg-a", signal());
    expect(read).toEqual({
      status: "found",
      chain: {
        segments: [new TextEncoder().encode("bbbb"), new TextEncoder().encode("cccc")],
        receipts: [RECEIPT(1), RECEIPT(2)],
        head: { segmentHash: H("c"), segmentCount: 2 },
        initialDocument: { document: { type: "doc", content: [] } },
        keys: KEYS,
        pendingSegments: 0,
        receiptMismatch: null,
      },
    });
    expect(payloads.readImmutable.mock.calls.map(([input]) => input)).toEqual([
      { institutionId: INSTITUTION, evidencePackageId: "pkg-a", segmentHash: H("b") },
      { institutionId: INSTITUTION, evidencePackageId: "pkg-a", segmentHash: H("c") },
    ]);
  });

  it("hands over the first confirmed receipt of another package or domain with its place (SRV-DNEVNIK-WORKER-PRAVA)", async () => {
    const cases: [unknown[], unknown][] = [
      [
        [
          { segmentHash: H("b"), receipt: RECEIPT(1, { evidencePackageId: "pkg-z" }) },
          { segmentHash: H("c"), receipt: RECEIPT(2) },
        ],
        { segment: 1, detail: "evidencePackageId" },
      ],
      [
        [
          { segmentHash: H("b"), receipt: RECEIPT(1) },
          {
            segmentHash: H("c"),
            receipt: RECEIPT(2, { evidenceDomainId: "9d4c2e17-0b6a-4f38-8a51-c7e3f9b2d604" }),
          },
        ],
        { segment: 2, detail: "evidenceDomainId" },
      ],
      // What the database adapter found is taken as it is.
      [
        [
          { segmentHash: H("b"), receipt: RECEIPT(1), receiptMismatch: null },
          { segmentHash: H("c"), receipt: RECEIPT(2), receiptMismatch: "evidencePackageId" },
        ],
        { segment: 2, detail: "evidencePackageId" },
      ],
      // A receipt with no payload object is the check's to call malformed; one still waiting is not read.
      [
        [
          { segmentHash: H("b"), receipt: { payload: "nije potvrda" } },
          { segmentHash: H("c"), receipt: null },
          { segmentHash: H("d"), receipt: RECEIPT(3, { evidencePackageId: "pkg-z" }) },
        ],
        null,
      ],
    ];
    for (const [segments, receiptMismatch] of cases) {
      const { ports } = reader(chainRead({ segments }));
      const read = await ports.readChain("pkg-a", signal());
      expect(read).toMatchObject({ status: "found", chain: { receiptMismatch } });
    }
    // A receipt of pkg-a read for pkg-b is not pkg-b's.
    const { ports } = reader(chainRead());
    expect(await ports.readChain("pkg-b", signal())).toMatchObject({
      status: "found",
      chain: { receiptMismatch: { segment: 1, detail: "evidencePackageId" } },
    });
  });

  it("stops at the first segment without a signed receipt and heads the chain there", async () => {
    const { ports, payloads } = reader(
      chainRead({
        segments: [
          { segmentHash: H("b"), receipt: RECEIPT(1) },
          { segmentHash: H("c"), receipt: null },
          { segmentHash: H("d"), receipt: RECEIPT(3) },
        ],
      }),
    );
    const read = await ports.readChain("pkg-a", signal());
    expect(read).toMatchObject({
      status: "found",
      chain: { head: { segmentHash: H("b"), segmentCount: 1 }, pendingSegments: 2 },
    });
    expect(payloads.readImmutable).toHaveBeenCalledTimes(1);
  });

  it("gives an unconfirmed chain as empty, with no head and nothing read", async () => {
    const { ports, payloads } = reader(
      chainRead({ segments: [{ segmentHash: H("b"), receipt: null }] }),
    );
    expect(await ports.readChain("pkg-a", signal())).toMatchObject({
      status: "found",
      // No starting document either: nothing confirmed is nothing to replay (Codex #1612).
      chain: { segments: [], receipts: [], head: null, initialDocument: null, pendingSegments: 1 },
    });
    expect(payloads.readImmutable).not.toHaveBeenCalled();
  });

  it("passes on what says something about the record, so the check names the break", async () => {
    const missing = reader(chainRead(), {
      stored: (hash) => (hash === H("c") ? { status: "not_found" } : undefined),
    });
    const read = await missing.ports.readChain("pkg-a", signal());
    expect(read.status === "found" && read.chain.segments[1]).toEqual(new Uint8Array(0));

    const notJson = reader(chainRead({ initialDocument: "{nije json" }));
    expect(await notJson.ports.readChain("pkg-a", signal())).toMatchObject({
      chain: { initialDocument: { document: "{nije json" } },
    });
    const none = reader(chainRead({ initialDocument: null }));
    expect(await none.ports.readChain("pkg-a", signal())).toMatchObject({
      chain: { initialDocument: null },
    });
  });

  it("reads a package the database no longer has as not_found", async () => {
    const { ports } = reader({ status: "none" });
    expect(await ports.readChain("pkg-a", signal())).toEqual({ status: "not_found" });
  });

  it("is unavailable with a closed reason when the chain cannot be read", async () => {
    const cases: [string, ReturnType<typeof reader>][] = [
      ["database_source_failed", reader({ status: "unavailable", reason: "source_failed" })],
      [
        "storage_not_answering",
        reader(chainRead(), { stored: () => ({ status: "unavailable", reason: "x" }) }),
      ],
      [
        "storage_not_answering",
        reader(chainRead(), {
          stored: () => {
            throw new Error("veza je pukla");
          },
        }),
      ],
      [
        "keys_unavailable",
        reader(chainRead(), { keys: async () => ({ status: "unavailable", reason: "x" }) }),
      ],
      [
        "keys_unavailable",
        reader(chainRead(), {
          keys: async () => {
            throw new Error("baza ne odgovara");
          },
        }),
      ],
    ];
    for (const [reason, { ports }] of cases) {
      expect(await ports.readChain("pkg-a", signal())).toEqual({ status: "unavailable", reason });
    }
    const aborted = new AbortController();
    aborted.abort();
    expect(await reader(chainRead()).ports.readChain("pkg-a", aborted.signal)).toEqual({
      status: "unavailable",
      reason: "aborted",
    });
  });

  describe("reads that end in reverse order", () => {
    const hashes = Array.from({ length: 40 }, (_, i) => i.toString(16).padStart(4, "0").repeat(16));
    const long = () =>
      chainRead({
        segments: hashes.map((segmentHash, i) => ({ segmentHash, receipt: RECEIPT(i + 1) })),
      });
    const reversed = (failures: Record<string, unknown> = {}) => {
      const reads = reversedReads(
        async (hash: string) =>
          failures[hash] ?? {
            status: "found",
            bytes: new TextEncoder().encode(hash.slice(0, 4)),
          },
        (hash) => hash,
      );
      return { seen: reads.seen, reader: reader(long(), { stored: reads.read }) };
    };

    it("hands the segments over in the chain's order", async () => {
      const { seen, reader: nightly } = reversed();
      const read = await nightly.ports.readChain("pkg-a", signal());
      expect(read).toEqual(await reader(long()).ports.readChain("pkg-a", signal()));
      expect(read.status).toBe("found");
      expect(seen.ended).not.toEqual(hashes);
      expect(seen.peak).toBeGreaterThan(1);
      expect(seen.peak).toBeLessThanOrEqual(32);
    });

    it("stops at the earliest failed segment with its reason", async () => {
      const { reader: nightly } = reversed({
        [hashes[5]!]: { status: "unavailable", reason: "storage_object_corrupt" },
        [hashes[9]!]: { status: "unavailable", reason: "timeout" },
      });
      expect(await nightly.ports.readChain("pkg-a", signal())).toEqual({
        status: "unavailable",
        reason: "storage_object_invalid",
      });
    });

    it("stops when it is aborted between two segments", async () => {
      const stop = new AbortController();
      const nightly = reader(long(), {
        stored: (hash) => {
          if (hash === hashes[6]) stop.abort();
          return undefined;
        },
      });
      expect(await nightly.ports.readChain("pkg-a", stop.signal)).toEqual({
        status: "unavailable",
        reason: "aborted",
      });
    });
  });

  it("proves an outage by asking for an object that cannot exist, not by counting works", async () => {
    // Only the work's own object fails: the storage answers `not_found` for the impossible one.
    const { ports, payloads } = reader(chainRead(), {
      stored: (hash) =>
        hash === "0".repeat(64)
          ? { status: "not_found" }
          : { status: "unavailable", reason: "timeout" },
    });
    const own = { status: "unavailable", reason: "storage_unavailable" };
    expect(await ports.readChain("pkg-a", signal())).toEqual(own);
    const reads = payloads.readImmutable.mock.calls.length;
    // The storage answered, so the next work of the institution is read as usual.
    expect(await ports.readChain("pkg-a", signal())).toEqual(own);
    expect(payloads.readImmutable.mock.calls.length).toBe(2 * reads);
  });

  it("does not ask an institution's silent storage again for a minute", async () => {
    let time = 0;
    let silent = true;
    const { ports, payloads } = reader(chainRead(), {
      now: () => time,
      stored: () => (silent ? { status: "unavailable", reason: "timeout" } : undefined),
    });
    const notAnswering = { status: "unavailable", reason: "storage_not_answering" };
    expect(await ports.readChain("pkg-a", signal())).toEqual(notAnswering);
    const reads = payloads.readImmutable.mock.calls.length;
    silent = false;
    time = STORAGE_RECHECK_MS - 1;
    expect(await ports.readChain("pkg-a", signal())).toEqual(notAnswering);
    expect(payloads.readImmutable.mock.calls.length).toBe(reads);
    time = STORAGE_RECHECK_MS;
    expect(await ports.readChain("pkg-a", signal())).toMatchObject({ status: "found" });
  });

  it("tells a work's own fault from storage that does not answer", async () => {
    const cases: [string, ReturnType<typeof reader>][] = [
      ["too_large", reader(chainRead(), { maxBytes: 7 })],
      ["database_invalid_row", reader({ status: "unavailable", reason: "invalid_row" })],
      ["database_invalid_request", reader({ status: "unavailable", reason: "invalid_request" })],
      ...[
        "storage_object_corrupt",
        "storage_object_too_large",
        "storage_get_encoded",
        "storage_request_invalid",
      ].map((reason): [string, ReturnType<typeof reader>] => [
        "storage_object_invalid",
        reader(chainRead(), { stored: () => ({ status: "unavailable", reason }) }),
      ]),
    ];
    for (const [reason, { ports }] of cases) {
      expect(await ports.readChain("pkg-a", signal())).toEqual({ status: "unavailable", reason });
    }
  });

  it("lists the works of the window through the database and throws when it cannot", async () => {
    const ok = reader(chainRead());
    const from = new Date("2026-12-12T00:00:00.000Z");
    const to = new Date("2026-12-13T00:00:00.000Z");
    expect(await ok.ports.listWorks(from, to, null, 500, signal())).toEqual(["pkg-a"]);
    // The day before too: a receipt signed on the checked day may confirm a segment of the day before.
    expect(ok.source.listChanged).toHaveBeenCalledWith(
      new Date("2026-12-11T00:00:00.000Z"),
      to,
      null,
      500,
    );
    const failed = reader(chainRead(), {
      listed: { status: "unavailable", reason: "source_failed" },
    });
    await expect(failed.ports.listWorks(from, to, null, 500, signal())).rejects.toThrow(
      "works_unavailable",
    );
  });
});

describe("createNightlyChainCheckWorker", () => {
  const DAY = 86_400_000;
  const NOW = new Date("2026-12-13T02:30:00.000Z");
  type Line = { level: LogLevel; event: string; fields: Record<string, unknown> | undefined };

  function build(candidates: () => Promise<number>) {
    const lines: Line[] = [];
    const job = {
      name: "evidence_nightly_chain_check",
      mode: "dry-run" as const,
      everyMs: DAY,
      candidates: vi.fn(candidates),
      execute: vi.fn(async () => 99),
    };
    const worker = createNightlyChainCheckWorker({
      job,
      log: (level, event, fields) => lines.push({ level, event, fields }),
      now: () => NOW,
      stallAfter: 2,
    });
    return { worker, job, lines };
  }

  it("runs the check as a dry run for the slot from midnight UTC, under its own events", async () => {
    const { worker, job, lines } = build(async () => 4);
    expect(await worker.runPass()).toEqual([
      {
        job: "evidence_nightly_chain_check",
        mode: "dry-run",
        slot: "2026-12-13T00:00:00.000Z",
        count: 4,
        code: null,
      },
    ]);
    expect(job.execute).not.toHaveBeenCalled();
    expect(lines).toEqual([
      {
        level: "info",
        event: NIGHTLY_CHAIN_CHECK_RUN_EVENT,
        fields: {
          job: "evidence_nightly_chain_check",
          mode: "dry-run",
          slot: "2026-12-13T00:00:00.000Z",
          count: 4,
        },
      },
    ]);
    expect(NIGHTLY_CHAIN_CHECK_RUN_EVENT).toBe("worker.nightly_chain_check.run");
  });

  it("tries a failed slot again and says it is stalled at level error", async () => {
    const { worker, lines } = build(async () => {
      throw Object.assign(new Error("chain_unavailable"), { code: "chain_unavailable" });
    });
    await worker.runPass();
    await worker.runPass();
    expect(lines.map((line) => [line.level, line.event, line.fields?.code])).toEqual([
      ["warn", NIGHTLY_CHAIN_CHECK_FAILED_EVENT, "chain_unavailable"],
      ["warn", NIGHTLY_CHAIN_CHECK_FAILED_EVENT, "chain_unavailable"],
      ["error", NIGHTLY_CHAIN_CHECK_STALLED_EVENT, "chain_unavailable"],
    ]);
  });

  it("catches up the nights an outage left behind, oldest first, asking each open one at every wake", async () => {
    let now = new Date("2026-12-13T02:00:00.000Z");
    const failing = new Set(["2026-12-13", "2026-12-14"]);
    const asked: string[] = [];
    const job = {
      name: "evidence_nightly_chain_check",
      mode: "dry-run" as const,
      everyMs: DAY,
      candidates: vi.fn(async (slot: Date) => {
        const day = slot.toISOString().slice(0, 10);
        asked.push(day);
        if (failing.has(day))
          throw Object.assign(new Error("works_unavailable"), { code: "works_unavailable" });
        return 2;
      }),
      execute: vi.fn(async () => 99),
    };
    const worker = createNightlyChainCheckWorker({ job, log: () => undefined, now: () => now });
    await worker.runPass();
    now = new Date("2026-12-14T02:00:00.000Z");
    await worker.runPass();
    // The outage ends on the 15th: the 13th and 14th are run before the 15th, in order.
    failing.clear();
    now = new Date("2026-12-15T02:00:00.000Z");
    expect(await worker.runPass()).toEqual([
      expect.objectContaining({ slot: "2026-12-15T00:00:00.000Z", count: 6, code: null }),
    ]);
    // The 14th's wake asks the 13th again and, although it still fails, goes on to the 14th.
    expect(asked.map((day) => day.slice(-2))).toEqual(["13", "13", "14", "13", "14", "15"]);
    // The next night runs only its own slot.
    now = new Date("2026-12-16T02:00:00.000Z");
    await worker.runPass();
    expect(asked.at(-1)).toBe("2026-12-16");
    expect(asked).toHaveLength(7);
    expect(job.execute).not.toHaveBeenCalled();
  });

  it("never holds the later slots for one that fails, and asks only that one again", async () => {
    let now = new Date("2026-12-13T02:00:00.000Z");
    const asked: string[] = [];
    let failOn: string | null = "2026-12-13";
    const job = {
      name: "evidence_nightly_chain_check",
      mode: "dry-run" as const,
      everyMs: DAY,
      candidates: vi.fn(async (slot: Date) => {
        const day = slot.toISOString().slice(0, 10);
        asked.push(day);
        if (day === failOn) throw Object.assign(new Error("x"), { code: "chain_unavailable" });
        return 1;
      }),
      execute: vi.fn(async () => 99),
    };
    const worker = createNightlyChainCheckWorker({ job, log: () => undefined, now: () => now });
    await worker.runPass();
    now = new Date("2026-12-15T02:00:00.000Z");
    failOn = "2026-12-14";
    expect(await worker.runPass()).toEqual([
      expect.objectContaining({ count: null, code: "chain_unavailable" }),
    ]);
    failOn = null;
    expect(await worker.runPass()).toEqual([expect.objectContaining({ count: 1, code: null })]);
    expect(asked.map((day) => day.slice(-2))).toEqual(["13", "13", "14", "15", "14"]);
  });

  it("catches up at most a week of nights", async () => {
    let now = new Date("2026-12-01T02:00:00.000Z");
    const asked: string[] = [];
    let fail = true;
    const job = {
      name: "evidence_nightly_chain_check",
      mode: "dry-run" as const,
      everyMs: DAY,
      candidates: vi.fn(async (slot: Date) => {
        asked.push(slot.toISOString().slice(0, 10));
        if (fail) throw Object.assign(new Error("x"), { code: "works_unavailable" });
        return 0;
      }),
      execute: vi.fn(async () => 99),
    };
    const worker = createNightlyChainCheckWorker({ job, log: () => undefined, now: () => now });
    await worker.runPass();
    fail = false;
    now = new Date("2026-12-20T02:00:00.000Z");
    asked.length = 0;
    await worker.runPass();
    expect(asked).toHaveLength(MAX_NIGHTLY_CATCH_UP_SLOTS);
    expect(asked[0]).toBe("2026-12-14");
    expect(asked.at(-1)).toBe("2026-12-20");
  });
});
