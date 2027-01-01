import { describe, expect, it, vi } from "vitest";

import { InMemoryEvidencePayloadStore } from "../external/storage/index.ts";

// A test may replace the reconstruction once; by default the real one runs.
const override = vi.hoisted(() => ({ next: null as null | ((...args: unknown[]) => unknown) }));
vi.mock("./submission-record.ts", async (original) => {
  const real = await original<typeof import("./submission-record.ts")>();
  return {
    ...real,
    reconstructRecordedSubmission: (
      ...args: Parameters<typeof real.reconstructRecordedSubmission>
    ) => {
      const fake = override.next;
      override.next = null;
      return fake ? fake(...args) : real.reconstructRecordedSubmission(...args);
    },
  };
});

import { runSubmissionVerdictPass, type VerdictQuery } from "./submission-verdict.ts";

// Invented ids and hashes. The record is well formed but has no stored bytes,
// so the real reconstruction of it ends in `mismatch` (missing payload), which
// the pass counts and leaves for a later one (F4S-06); a verdict of the record
// itself is the override `brokenRecord`.
const DOMAIN = "00000000-0000-4000-8000-0000000000d1";
const SUB1 = "00000000-0000-4000-8000-0000000000f1";
const SUB2 = "00000000-0000-4000-8000-0000000000f2";
const RECORD = {
  outcome: "found",
  institutionId: "00000000-0000-4000-8000-0000000000a1",
  evidencePackageId: "pkg-1",
  evidenceDomainId: DOMAIN,
  documentId: "doc-1",
  principalId: "00000000-0000-4000-8000-0000000000e1",
  revision: "2",
  contentHash: "d".repeat(64),
  headSegmentHash: "c".repeat(64),
  segmentCount: 1,
  segments: [{ segmentHash: "c".repeat(64), receiptPayload: "{}", signature: null }],
  documentKind: "text",
};

type Options = {
  list?: unknown[];
  record?: unknown[];
  keep?: unknown[];
  failOn?: "list" | "record" | "keep";
};
function setup(options: Options = {}) {
  const calls: { kind: string; values: readonly unknown[] }[] = [];
  const query: VerdictQuery = async (text, values) => {
    const kind = text.includes("to_reconstruct")
      ? "list"
      : text.includes("worker_submission_record")
        ? "record"
        : "keep";
    calls.push({ kind, values });
    if (options.failOn === kind) throw new Error("connection reset: secret detail");
    const rows =
      kind === "list"
        ? (options.list ?? [{ submissionId: SUB1 }])
        : kind === "record"
          ? (options.record ?? [RECORD])
          : (options.keep ?? [{ outcome: "unreadable" }]);
    return { rows };
  };
  const readKeys = vi.fn(async () => ({ status: "ok" as const, keys: [] }));
  const run = (extra: Record<string, unknown> = {}, after: string | null = null) =>
    runSubmissionVerdictPass(
      {
        query,
        evidenceDomainId: DOMAIN,
        payloads: new InMemoryEvidencePayloadStore(),
        readKeys,
        ...extra,
      },
      after,
    );
  return { run, calls, readKeys };
}

/** A record whose bytes were read and do not reproduce the revision. */
const counts = (over: object) => ({
  listed: 1,
  complete: 0,
  incomplete: 0,
  unreadable: 0,
  unavailable: 0,
  ...over,
});
const UNAVAILABLE = [DOMAIN, SUB1, "unavailable", null, null, null];
const brokenRecord = () => ({ status: "mismatch", reason: "target_mismatch", index: null });

describe("the worker's second reconstruction of a recorded submission (F4-PM2-R01)", () => {
  it("keeps a record that does not give the text as unreadable, without a hash", async () => {
    override.next = brokenRecord;
    const { run, calls } = setup();
    expect((await run()).pass).toEqual(counts({ unreadable: 1 }));
    expect(calls.map((c) => c.kind)).toEqual(["list", "record", "keep"]);
    expect(calls[0]!.values).toEqual([DOMAIN, 100, null]);
    expect(calls[2]!.values).toEqual([DOMAIN, SUB1, "unreadable", null, null, null]);
  });

  it("hands the database the hash it reconstructed and counts complete only on its word", async () => {
    override.next = () => ({
      status: "match",
      head: { segmentHash: "c".repeat(64), segmentCount: 1 },
      documentSha256: "a".repeat(64),
    });
    const { run, calls } = setup({ keep: [{ outcome: "complete" }] });
    expect((await run()).pass).toEqual(counts({ complete: 1 }));
    expect(calls[2]!.values).toEqual([DOMAIN, SUB1, "complete", "a".repeat(64), null, null]);
  });

  it("a slides work is read and reconstructed, not left unavailable (F4-V13-R02)", async () => {
    const kinds: unknown[] = [];
    override.next = (...args) => {
      kinds.push(args[2]);
      return brokenRecord();
    };
    const { run } = setup({ record: [{ ...RECORD, documentKind: "slides" }] });
    expect((await run()).pass).toEqual(counts({ unreadable: 1 }));
    expect(kinds).toEqual(["slides"]);
  });

  it("a payload the storage does not find is a check that could not be made (F4S-06)", async () => {
    for (const documentKind of ["text", "slides", "spreadsheet"]) {
      // The real reconstruction over a store without the segment's bytes.
      const { run, calls } = setup({
        record: [{ ...RECORD, documentKind }],
        keep: [{ outcome: "unavailable" }],
      });
      expect((await run()).pass).toEqual(counts({ unavailable: 1 }));
      expect(calls[2]!.values).toEqual(UNAVAILABLE);
    }
    override.next = () => ({ status: "mismatch", reason: "missing_payload", index: 0 });
    const { run, calls } = setup({ keep: [{ outcome: "waiting" }] });
    expect((await run()).pass).toEqual(counts({ unavailable: 1 }));
    expect(calls[2]!.values).toEqual(UNAVAILABLE);
  });

  it("a verdict that already exists changes no count", async () => {
    override.next = brokenRecord;
    const { run } = setup({ keep: [{ outcome: "exists" }] });
    expect((await run()).pass).toEqual(counts({}));
  });

  it("a full page goes on after its last id, so older unavailable submissions do not hold back newer ones", async () => {
    const { run, calls } = setup({ list: [{ submissionId: SUB1 }, { submissionId: SUB2 }] });
    const first = await run({ batchLimit: 2 });
    expect(first.next).toBe(SUB2);
    await run({ batchLimit: 2 }, first.next);
    expect(calls.filter((c) => c.kind === "list").map((c) => c.values[2])).toEqual([null, SUB2]);
  });

  it("a short page starts again from the beginning", async () => {
    const { run } = setup();
    expect((await run()).next).toBeNull();
  });

  it("nothing to reconstruct reads no key and no record", async () => {
    const { run, calls, readKeys } = setup({ list: [] });
    expect((await run()).pass).toEqual(counts({ listed: 0 }));
    expect(calls.map((c) => c.kind)).toEqual(["list"]);
    expect(readKeys).not.toHaveBeenCalled();
  });

  it("an outage of the storage is a check that could not be made", async () => {
    override.next = () => ({ status: "unavailable", stage: "storage", reason: "x" });
    const { run, calls } = setup({ keep: [{ outcome: "unavailable" }] });
    expect((await run()).pass).toEqual(counts({ unavailable: 1 }));
    expect(calls[2]!.values).toEqual(UNAVAILABLE);
  });

  // R-203: what each outcome of the reconstruction says about the record.
  const SEGMENTS = ["1", "2", "3"].map((digit) => ({
    segmentHash: digit.repeat(64),
    receiptPayload: "{}",
    signature: null,
  }));
  const broken = { kind: "gap" };
  it.each<[string, unknown, unknown[]]>([
    [
      "a break without the text after it is open to the submission",
      { status: "discontinuity", discontinuity: { ...broken, index: 1 } },
      ["incomplete", null, "2".repeat(64), null],
    ],
    [
      "breaks the text goes across have a first and a last one",
      {
        status: "match_across_gaps",
        documentSha256: "a".repeat(64),
        breaks: [
          { ...broken, index: 1 },
          { ...broken, index: 2 },
        ],
      },
      ["incomplete", "a".repeat(64), "2".repeat(64), "3".repeat(64)],
    ],
    [
      "a break at a place the record does not have is unreadable",
      { status: "discontinuity", discontinuity: { ...broken, index: 9 } },
      ["unreadable", null, null, null],
    ],
    [
      "a segment whose receipt is not signed yet is no verdict",
      { status: "mismatch", reason: "receipt_missing", index: 0 },
      ["unavailable", null, null, null],
    ],
    [
      "a receipt of another record is unreadable",
      { status: "mismatch", reason: "receipt_mismatch", index: 0 },
      ["unreadable", null, null, null],
    ],
    ["no evidence is unreadable", { status: "no_evidence" }, ["unreadable", null, null, null]],
  ])("%s", async (_name, outcome, expected) => {
    override.next = () => outcome;
    const { run, calls } = setup({
      record: [{ ...RECORD, headSegmentHash: "3".repeat(64), segmentCount: 3, segments: SEGMENTS }],
      keep: [{ outcome: expected[0] }],
    });
    expect((await run()).pass).toEqual(counts({ [expected[0] as string]: 1 }));
    expect(calls[2]!.values).toEqual([DOMAIN, SUB1, ...expected]);
  });

  it("a record the database cannot put together is unreadable at once", async () => {
    const { run, calls } = setup({ record: [{ outcome: "unavailable" }] });
    expect((await run()).pass).toEqual(counts({ unreadable: 1 }));
    expect(calls[2]!.values).toEqual([DOMAIN, SUB1, "unreadable", null, null, null]);
  });

  it("the database may turn a check that cannot be made into unreadable", async () => {
    override.next = () => ({ status: "unavailable", stage: "storage", reason: "x" });
    expect((await setup({ keep: [{ outcome: "unreadable" }] }).run()).pass).toEqual(
      counts({ unreadable: 1 }),
    );
  });

  it("a reconstruction that throws is a check that could not be made", async () => {
    override.next = () => Promise.reject(new Error("izmišljen kvar"));
    const { run, calls } = setup({ keep: [{ outcome: "unavailable" }] });
    expect((await run()).pass).toEqual(counts({ unavailable: 1 }));
    expect(calls[2]!.values).toEqual(UNAVAILABLE);
  });

  it("keys that are unavailable leave every submission for a later pass", async () => {
    const { run, calls, readKeys } = setup({
      list: [{ submissionId: SUB1 }, { submissionId: SUB2 }],
    });
    readKeys.mockResolvedValueOnce({ status: "unavailable", reason: "x" } as never);
    expect((await run()).pass).toEqual(counts({ listed: 2, unavailable: 2 }));
    expect(calls.map((c) => c.kind)).toEqual(["list"]);
  });

  const again = { keep: [{ outcome: "unavailable" }] };
  it.each<[string, Options]>([
    ["no record row", { record: [], ...again }],
    ["a record that is not found", { record: [{ ...RECORD, outcome: "not_found" }], ...again }],
    ["a record of another form", { record: [{ ...RECORD, revision: "0" }], ...again }],
    ["an unknown kind of work", { record: [{ ...RECORD, documentKind: "video" }], ...again }],
    ["a record that fails to read", { failOn: "record", ...again }],
    ["a verdict the database refuses", { keep: [{ outcome: "not_found" }] }],
    ["a verdict write that fails", { failOn: "keep" }],
  ])("%s is left for a later pass", async (_name, options) => {
    expect((await setup(options).run()).pass).toEqual(counts({ unavailable: 1 }));
  });

  it("a list that fails or has a row of another shape trusts nothing", async () => {
    expect((await setup({ failOn: "list" }).run()).pass).toEqual(counts({ listed: 0 }));
    const odd = setup({ list: [{ submissionId: SUB1 }, { submissionId: "pkg-1" }] });
    expect((await odd.run()).pass).toEqual(counts({ listed: 0 }));
    expect(odd.calls.map((c) => c.kind)).toEqual(["list"]);
  });

  it.each([
    { evidenceDomainId: "nije-uuid" },
    { batchLimit: 0 },
    { batchLimit: 1001 },
    { batchLimit: 1.5 },
  ])("refuses the configuration %j before any query", async (extra) => {
    const { run, calls } = setup();
    await expect(run(extra)).rejects.toThrow(RangeError);
    expect(calls).toEqual([]);
  });
});
