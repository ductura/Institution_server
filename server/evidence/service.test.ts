// DAN-815 b2, plan of attack ductura/server#119 parts B3, C6 to C8, D2 and E5.
// Port of Ductus src/server/evidence/evidence-commit-request.test.ts at
// d52a92c3 over createEvidenceService and the real committer of part a2; the
// signer is never reached (the acceptance answers a stale base). The segment
// and document are the invented golden chain.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { describe, expect, it, vi } from "vitest";

import {
  type ActorTransaction,
  createEvidenceCommitter,
  type EvidenceCommitHistory,
  type ReceiptSigner,
  type WithActor,
} from "../database/index.ts";
import {
  applySheetSteps,
  applySlideSteps,
  canonicalizeJcs,
  EDIT_STEP_FORMAT_V5,
  isEvidenceSegment,
  MAX_DOCUMENT_SNAPSHOT_BYTES,
  MAX_EVIDENCE_SEGMENT_BYTES,
  parseEditSteps,
  parseSheetSteps,
  parseSlideSteps,
  REVISION_ZERO_V4_SHA256,
  REVISION_ZERO_V5_JCS,
  REVISION_ZERO_V5_SHA256,
  SHEET_STEP_FORMAT_V1,
  sheetRevisionZeroDocument,
  SLIDE_STEP_FORMAT_V1,
  slidesRevisionZeroDocument,
  replayEvidenceSegmentsV2,
  REVISION_ZERO_V4_JCS,
  type EvidenceSegment,
  type JcsJsonValue,
  type SheetDocument,
  type SlidesDocument,
  verifyVersionedDocumentSnapshot,
} from "../domain/index.ts";
import {
  createEditStepsV1Replayer,
  createEditStepsV4Replayer,
  createEditStepsV5Replayer,
} from "../external/storage/index.ts";

import { replayWithinWork } from "./replay-turns/index.ts";
import {
  COMMIT_STEP_CHECK_BUDGET_MS,
  createEvidenceService,
  type EvidenceCommitDependencies,
  type EvidenceCommitRequest,
  MAX_OBSERVED_AHEAD_MS,
} from "./service.ts";

// The invented first segment of the golden chain and the document it ends in.
// The domain's golden vectors, read as bytes: another area may import only
// server/domain/index.ts, and the loader is not part of it.
type GoldenSegment = {
  documentId: string;
  evidenceProfileId: string;
  initialDocumentHash: string;
  finalDocumentHash: string;
  predecessorSegmentHash: string | null;
  sequenceFrom: number;
  sequenceTo: number;
  events: Record<string, unknown>[];
};
const { chain } = JSON.parse(
  readFileSync(
    new URL("../domain/forensics/golden-vectors/evidence-v2.json", import.meta.url),
    "latin1",
  ),
) as {
  chain: {
    segments: {
      canonicalUtf8Hex: string;
      segment: GoldenSegment;
      descriptor: Record<string, unknown>;
      segmentHash: string;
    }[];
    documentStates: { afterSequence: number; value: unknown }[];
  };
};
const golden = chain.segments[0]!;
const SEGMENT = Buffer.from(golden.canonicalUtf8Hex, "hex");
const final = chain.documentStates.find(
  (state) => state.afterSequence === golden.segment.sequenceTo,
);
const DOCUMENT = new TextEncoder().encode(canonicalizeJcs(final?.value));
const INSTITUTION = "00000000-0000-4000-8000-0000000000a1";
// SRV-7F: the revision 0 hashes as contracts v1, v2 and v3 write them.
const V1_ZERO = "a102ced8a59b446a86c135c8d87d3ddf9f889e4ac93bcbc1857cd7c2c73ad14b";
const V2_ZERO = "8f8aa5047daa07e8d68f4952aa70ab3c671eccdf6191bfaf6dcba591735f2618";
const V3_ZERO = "b6d1831785f40ae90b5a44a70d28b401913eecd347f02961f14874734fcd9141";
/** A context row as the database names it; written in camelCase, sent in snake_case. */
const CONTEXT_ROW = {
  outcome: "ok",
  evidencePackageId: "paket-iz-baze-1",
  institutionId: INSTITUTION,
  evidenceDomainId: "00000000-0000-4000-8000-0000000000d1",
  evidenceProfileId: golden.segment.evidenceProfileId,
  maxPayloadBytes: 262144,
  transactionKnown: false,
  // The chain the golden segment continues: base revision 3 of REQUEST.
  currentRevision: "3",
  documentHash: golden.segment.initialDocumentHash,
  headSegmentHash: golden.segment.predecessorSegmentHash,
  lastSequenceTo: String(golden.segment.sequenceFrom - 1),
};
// The acceptance answers a stale base, so these tests stop before any signature.
const STALE = {
  outcome: "stale_base",
  currentRevision: "4",
  documentHash: "e".repeat(64),
  headSegmentHash: null,
  lastSequenceTo: "8",
};
const REQUEST: EvidenceCommitRequest = {
  documentId: golden.segment.documentId,
  clientTransactionId: "tx-izmisljeni-1",
  baseRevision: 3,
  segment: SEGMENT,
  document: DOCUMENT,
};
const refusingSigner: ReceiptSigner = {
  sign: () => Promise.reject(new Error("never")),
};

/** The row with the column names of the database (only server/database writes them). */
const snake = (row: Record<string, unknown>) =>
  Object.fromEntries(
    Object.entries(row).map(([key, value]) => [
      key.replace(/[A-Z]/gu, (c) => `_${c.toLowerCase()}`),
      value,
    ]),
  );

/**
 * `workVersion` stands in for the version the database lane reads from the
 * revision 0 (SRV-10E); since KR-V4-SRV the lane also reads the v4 one, and
 * a test ties the stand-in to it; since ED-OGL-POPISI-SRV-2 also v5. It
 * still names versions no lane reads (6).
 */
function setup(
  contextRow: Record<string, unknown> = CONTEXT_ROW,
  revisionZero = V1_ZERO,
  workVersion?: number,
  extra: Partial<EvidenceCommitDependencies> = {},
  studio: () => boolean = () => true,
) {
  const queries: { kind: string; values: readonly unknown[] }[] = [];
  const zeroReads: { kind: string; values: readonly unknown[] }[] = [];
  const kindReads: { kind: string; values: readonly unknown[] }[] = [];
  const withActor: WithActor = async (_token, fn) => {
    const tx: ActorTransaction = {
      async query(text, values = []) {
        const kind = text.includes("studio_receipt_matches")
          ? "studio"
          : text.includes("evidence_commit_context")
            ? "context"
            : text.includes("evidence.document_revision")
              ? "revision0"
              : text.includes("document_kind")
                ? "kind"
                : "commit";
        // The reads of revision 0 and of the work's kind (SRV-V14-SHEET-COMMIT)
        // are kept apart, so `queries` stays context and commit.
        (kind === "revision0" ? zeroReads : kind === "kind" ? kindReads : queries).push({
          kind,
          values,
        });
        const row =
          kind === "studio"
            ? { matched: studio() }
            : kind === "context"
              ? snake(contextRow)
              : kind === "revision0"
                ? { content_hash: revisionZero }
                : kind === "kind"
                  ? snake({ documentKind: "text" })
                  : snake(STALE);
        const rows = [row] as never[];
        return { rows, rowCount: 1 };
      },
    };
    return fn(tx);
  };
  const payloads = {
    putImmutable: vi.fn(async () => ({ status: "stored" as const, storageRef: "memory:put-ref" })),
    storageRefFor: vi.fn(async () => ({ status: "ok" as const, storageRef: "memory:known-ref" })),
  };
  const real = createEvidenceCommitter(withActor, refusingSigner);
  const committer: typeof real =
    workVersion === undefined
      ? real
      : {
          ...real,
          async readContext(...args) {
            const read = await real.readContext(...args);
            if (read.status !== "ok") return read;
            const documentSchemaVersion = workVersion as typeof read.context.documentSchemaVersion;
            return { ...read, context: { ...read.context, documentSchemaVersion } };
          },
        };
  const run = (request: Partial<EvidenceCommitRequest> = {}) =>
    createEvidenceService({ committer, payloads, ...extra }).commit("t", {
      ...REQUEST,
      ...request,
    });
  return { run, queries, payloads, zeroReads };
}

const segmentWith = (change: Record<string, unknown>) =>
  new TextEncoder().encode(canonicalizeJcs({ ...golden.segment, ...change }));

describe("createEvidenceService().commit", () => {
  it("builds the descriptor from the received bytes and the package from the context, then commits", async () => {
    const { run, queries, payloads } = setup();
    expect(await run()).toEqual({
      status: "stale_base",
      state: {
        currentRevision: 4,
        documentHash: "e".repeat(64),
        headSegmentHash: null,
        lastSequenceTo: 8,
      },
    });
    expect(payloads.putImmutable).toHaveBeenCalledExactlyOnceWith({
      institutionId: INSTITUTION,
      evidencePackageId: "paket-iz-baze-1",
      segmentHash: golden.segmentHash,
      canonicalPayload: SEGMENT.toString("utf8"),
    });
    expect(payloads.storageRefFor).not.toHaveBeenCalled();
    const commit = queries.find((q) => q.kind === "commit");
    expect(commit?.values).toEqual([
      "paket-iz-baze-1",
      "tx-izmisljeni-1",
      3,
      golden.segment.initialDocumentHash,
      golden.segment.finalDocumentHash,
      JSON.stringify({ ...golden.descriptor, evidencePackageId: "paket-iz-baze-1" }),
      golden.segmentHash,
      "memory:put-ref",
      new TextDecoder().decode(DOCUMENT),
      null,
      // F4-EDI-R05-SRV: no resolution sent, none passed on.
      null,
      // OPORAVAK-SLANJA: the client stated nothing about steps not received.
      false,
      null,
    ]);
  });

  it("passes the client's resolution to the commit, a copy of exactly its two keys (F4-EDI-R05-SRV B3)", async () => {
    const { run, queries } = setup();
    for (const conflictBaseRevision of [0, 2]) {
      await run({ resolution: { kind: "keep_local", conflictBaseRevision } });
    }
    await run({ resolution: null });
    expect(queries.filter((q) => q.kind === "commit").map((q) => q.values[10])).toEqual([
      JSON.stringify({ kind: "keep_local", conflictBaseRevision: 0 }),
      JSON.stringify({ kind: "keep_local", conflictBaseRevision: 2 }),
      null,
    ]);
  });

  describe("the mark that earlier steps were not received (OPORAVAK-SLANJA)", () => {
    const withSources = (sourceOf: (index: number) => string) =>
      segmentWith({
        events: golden.segment.events.map((event, i) => ({ ...event, source: sourceOf(i) })),
      });
    const unattributed = withSources(() => "unattributed");

    it("passes the mark to the commit, also beside a resolution, and false without one", async () => {
      const { run, queries } = setup();
      const resolution = { kind: "keep_local" as const, conflictBaseRevision: 2 };
      await run({ segment: unattributed, stepsNotReceived: true });
      await run({ segment: unattributed, stepsNotReceived: true, resolution });
      await run({ segment: unattributed });
      const commits = queries.filter((q) => q.kind === "commit").map((q) => q.values);
      expect(commits.map((values) => values[11])).toEqual([true, true, false]);
      expect(commits.map((values) => values[10])).toEqual([null, JSON.stringify(resolution), null]);
    });

    it("passes the mark of a retry on, so the database compares it", async () => {
      const { run, queries } = setup({ ...CONTEXT_ROW, transactionKnown: true });
      await run({ segment: unattributed, stepsNotReceived: true });
      expect(queries.find((q) => q.kind === "commit")?.values[11]).toBe(true);
    });

    it("passes the stated cause of the interruption on, and null without one (R-143)", async () => {
      const { run, queries } = setup();
      const marked = { segment: unattributed, stepsNotReceived: true } as const;
      await run({ ...marked, interruption: { cause: "offline", statedBy: "client" } });
      await run({ ...marked, interruption: { cause: "unclean_close", statedBy: "client" } });
      await run(marked);
      const commits = queries.filter((q) => q.kind === "commit").map((q) => q.values[12]);
      expect(commits).toEqual(["offline", "unclean_close", null]);
    });

    it("refuses the mark when any change of the segment names another source", async () => {
      expect(golden.segment.events.length).toBeGreaterThan(1);
      const last = golden.segment.events.length - 1;
      for (const segment of [
        withSources(() => "editor"),
        withSources((i) => (i === last ? "editor" : "unattributed")),
      ]) {
        const { run, queries, payloads } = setup();
        // The same segment without the mark goes on to the commit.
        expect((await run({ segment })).status).toBe("stale_base");
        payloads.putImmutable.mockClear();
        queries.length = 0;
        expect(await run({ segment, stepsNotReceived: true })).toEqual({ status: "invalid" });
        expect(queries.some((q) => q.kind === "commit")).toBe(false);
        expect(payloads.putImmutable).not.toHaveBeenCalled();
      }
    });
  });

  it("writes nothing for a known idempotency key and names the object it stored before", async () => {
    const { run, queries, payloads } = setup({ ...CONTEXT_ROW, transactionKnown: true });
    await run();
    expect(payloads.putImmutable).not.toHaveBeenCalled();
    expect(payloads.storageRefFor).toHaveBeenCalledExactlyOnceWith({
      institutionId: INSTITUTION,
      evidencePackageId: "paket-iz-baze-1",
      segmentHash: golden.segmentHash,
    });
    expect(queries.find((q) => q.kind === "commit")?.values[7]).toBe("memory:known-ref");
  });

  // F-099: for a new key, what the acceptance would refuse is refused before storage.
  const read = (row: Record<string, unknown>) => ({
    currentRevision: Number(row.currentRevision),
    documentHash: row.documentHash,
    headSegmentHash: row.headSegmentHash,
    lastSequenceTo: Number(row.lastSequenceTo),
  });
  it.each<[string, Record<string, unknown>, (row: Record<string, unknown>) => unknown]>([
    [
      "a stale base",
      { currentRevision: "4" },
      (row) => ({ status: "stale_base", state: read(row) }),
    ],
    [
      "another head segment",
      { headSegmentHash: "a".repeat(64) },
      (row) => ({ status: "chain_conflict", state: read(row) }),
    ],
    [
      "a sequence that goes back",
      { lastSequenceTo: String(golden.segment.sequenceFrom) },
      () => ({ status: "invalid" }),
    ],
    [
      "another document state",
      { documentHash: "c".repeat(64) },
      (row) => ({ status: "not_continuous", state: read(row) }),
    ],
  ])(
    "refuses %s from the context's state without storing or committing",
    async (_, change, expected) => {
      const row = { ...CONTEXT_ROW, ...change };
      const { run, queries, payloads } = setup(row);
      expect(await run()).toEqual(expected(row));
      expect(payloads.putImmutable).not.toHaveBeenCalled();
      expect(queries.map((q) => q.kind)).toEqual(["context"]);
    },
  );

  // R-194: an impossible transition is kept as a fault of the record; an
  // ordinary conflict, a known key and an allowed transition are not.
  it.each<[string, Record<string, unknown>, boolean]>([
    ["another head segment", { headSegmentHash: "a".repeat(64) }, true],
    ["a sequence that goes back", { lastSequenceTo: String(golden.segment.sequenceFrom) }, true],
    ["another document state", { documentHash: "c".repeat(64) }, true],
    ["a stale base", { currentRevision: "4", headSegmentHash: "a".repeat(64) }, false],
    ["a known key", { transactionKnown: true, headSegmentHash: "a".repeat(64) }, false],
    ["an allowed transition", {}, false],
  ])("keeps a fault of the record for %s: %#", async (_, change, kept) => {
    const recordRefusedTransition = vi.fn(async () => {});
    await setup({ ...CONTEXT_ROW, ...change }, V1_ZERO, undefined, {
      recordRefusedTransition,
    }).run();
    expect(recordRefusedTransition.mock.calls).toEqual(
      kept
        ? [
            [
              "t",
              {
                documentId: golden.segment.documentId,
                clientTransactionId: REQUEST.clientTransactionId,
                baseRevision: REQUEST.baseRevision,
                predecessorSegmentHash: null,
                sequenceFrom: golden.segment.sequenceFrom,
                initialDocumentHash: golden.segment.initialDocumentHash,
              },
            ],
          ]
        : [],
    );
  });

  it("answers the same refusal when the fault could not be kept, and reports that", async () => {
    const row = { ...CONTEXT_ROW, headSegmentHash: "a".repeat(64) };
    const failure = new Error("database");
    const onUnrecorded = vi.fn();
    const { run, payloads } = setup(row, V1_ZERO, undefined, {
      recordRefusedTransition: async () => {
        throw failure;
      },
      onUnrecorded,
    });
    expect(await run()).toEqual({ status: "chain_conflict", state: read(row) });
    expect(onUnrecorded).toHaveBeenCalledExactlyOnceWith(failure);
    expect(payloads.putImmutable).not.toHaveBeenCalled();
  });

  // R-194: exercise the precedence of the guards against the same valid
  // second segment. The fixture's commit RPC simulates a concurrent save.
  describe("transitions for a new key", () => {
    const predecessor = "b".repeat(64);
    const segment = segmentWith({
      predecessorSegmentHash: predecessor,
      sequenceFrom: 2,
      sequenceTo: 3,
      events: golden.segment.events.map((event, index) => ({ ...event, sequence: index + 2 })),
    });
    const cases = [
      { revision: "4", head: "other", expected: "stale_base" },
      { revision: "4", head: "same", expected: "stale_base" },
      { revision: "3", head: "other", expected: "chain_conflict" },
      { revision: "3", head: "same", expected: null },
    ];
    const sequences = [
      { last: "0", outcome: "not_continuous" },
      { last: "1", outcome: null },
      { last: "2", outcome: "invalid" },
      { last: "3", outcome: "invalid" },
    ];
    for (const { revision, head, expected } of cases) {
      for (const { last, outcome } of sequences) {
        it.each([true, false])(
          `revision ${revision}, ${head} head, last sequence ${last}, matching content %s`,
          async (matches) => {
            const row = {
              ...CONTEXT_ROW,
              currentRevision: revision,
              headSegmentHash: head === "same" ? predecessor : "a".repeat(64),
              lastSequenceTo: last,
              documentHash: matches ? CONTEXT_ROW.documentHash : "c".repeat(64),
            };
            const { run, payloads, queries } = setup(row);
            const result = await run({ segment });
            const refusal = expected ?? outcome ?? (matches ? null : "not_continuous");
            if (refusal === null) {
              expect(payloads.putImmutable).toHaveBeenCalledTimes(1);
              expect(queries.map((q) => q.kind)).toEqual(["context", "commit"]);
              expect(result.status).toBe("stale_base");
              return;
            }
            expect(result).toEqual(
              refusal === "invalid" ? { status: refusal } : { status: refusal, state: read(row) },
            );
            expect(payloads.putImmutable).not.toHaveBeenCalled();
            expect(queries.map((q) => q.kind)).toEqual(["context"]);
          },
        );
      }
    }
  });

  it("answers not_accepting from the context without storing or committing", async () => {
    const { run, queries, payloads } = setup({ outcome: "not_accepting" });
    expect(await run()).toEqual({ status: "not_accepting" });
    expect(payloads.putImmutable).not.toHaveBeenCalled();
    expect(queries.map((q) => q.kind)).toEqual(["context"]);
  });

  it("lets a known key past a changed chain to its receipt: the acceptance decides, nothing is stored", async () => {
    const { run, queries, payloads } = setup({
      ...CONTEXT_ROW,
      transactionKnown: true,
      currentRevision: "9",
    });
    await run();
    expect(payloads.putImmutable).not.toHaveBeenCalled();
    expect(queries.map((q) => q.kind)).toEqual(["context", "commit"]);
  });

  it.each([
    ["no revision", { currentRevision: null }],
    ["a revision as a fraction", { currentRevision: "1.5" }],
    ["a document hash in capitals", { documentHash: "E".repeat(64) }],
    ["a head that is no hash", { headSegmentHash: "x" }],
    ["no sequence", { lastSequenceTo: undefined }],
  ])("is unavailable when the context's state has %s", async (_, change) => {
    const { run, payloads } = setup({ ...CONTEXT_ROW, ...change });
    expect(await run()).toEqual({
      status: "unavailable",
      stage: "context",
      code: "context_malformed",
    });
    expect(payloads.putImmutable).not.toHaveBeenCalled();
  });

  it.each([
    ["a transaction id with a control character", { clientTransactionId: "tx\n1" }],
    ["an empty transaction id", { clientTransactionId: "" }],
    ["a base revision that is not whole (qa467a)", { baseRevision: 0.5 }],
    ["a negative base revision", { baseRevision: -1 }],
    ["a base revision with no next revision", { baseRevision: Number.MAX_SAFE_INTEGER }],
    ["a segment that is no byte array", { segment: "{}" as unknown as Uint8Array }],
    ["a document id that is no text", { documentId: 7 as unknown as string }],
    // F4-EDI-R05-SRV (B3): the resolution is checked with the form, M below baseRevision.
    ...(
      [
        ["a resolution with the base equal to baseRevision", { conflictBaseRevision: 3 }],
        ["a resolution with the base above baseRevision", { conflictBaseRevision: 4 }],
        ["a resolution with a negative base", { conflictBaseRevision: -1 }],
        ["a resolution with a fractional base", { conflictBaseRevision: 1.5 }],
        ["a resolution of another kind", { kind: "keep_remote", conflictBaseRevision: 1 }],
        ["a resolution with a third key", { conflictBaseRevision: 1, note: "x" }],
      ] as const
    ).map(([name, change]): [string, Partial<EvidenceCommitRequest>] => [
      name,
      {
        resolution: {
          kind: "keep_local",
          ...change,
        } as unknown as NonNullable<EvidenceCommitRequest["resolution"]>,
      },
    ]),
    [
      "a resolution that is no object",
      { resolution: "keep_local" as unknown as NonNullable<EvidenceCommitRequest["resolution"]> },
    ],
    ...[false, null, "true"].map((mark): [string, Partial<EvidenceCommitRequest>] => [
      `a mark of steps not received that is ${JSON.stringify(mark)}`,
      { stepsNotReceived: mark as unknown as true },
    ]),
    [
      "an interruption without the mark (R-143)",
      { interruption: { cause: "offline", statedBy: "client" } },
    ],
    ...[null, "offline", { cause: "crash", statedBy: "client" }].map(
      (interruption): [string, Partial<EvidenceCommitRequest>] => [
        `an interruption that is ${JSON.stringify(interruption)}`,
        {
          stepsNotReceived: true,
          interruption: interruption as unknown as NonNullable<
            EvidenceCommitRequest["interruption"]
          >,
        },
      ],
    ),
  ] as [string, Partial<EvidenceCommitRequest>][])(
    "refuses %s as invalid before reading any state",
    async (_, change) => {
      const { run, queries } = setup();
      expect(await run(change)).toEqual({ status: "invalid" });
      expect(queries).toEqual([]);
    },
  );

  it.each([
    ["a segment over D-96", { segment: new Uint8Array(MAX_EVIDENCE_SEGMENT_BYTES + 1) }],
    ["a snapshot over 2 MiB", { document: new Uint8Array(MAX_DOCUMENT_SNAPSHOT_BYTES + 1) }],
  ])("refuses %s as too large before reading any state", async (_, change) => {
    const { run, queries } = setup();
    expect(await run(change)).toEqual({ status: "too_large" });
    expect(queries).toEqual([]);
  });

  it.each(["unauthenticated", "not_found", "invalid"])(
    "answers context %s and does nothing else",
    async (outcome) => {
      const { run, queries, payloads } = setup({ outcome });
      expect(await run({ segment: new TextEncoder().encode("no segment") })).toEqual({
        status: outcome,
      });
      expect(queries.map((q) => q.kind)).toEqual(["context"]);
      expect(payloads.putImmutable).not.toHaveBeenCalled();
    },
  );

  it.each([
    [
      "a segment that is not JCS",
      { segment: new TextEncoder().encode(` ${SEGMENT.toString("utf8")}`) },
      "invalid",
    ],
    [
      "a segment with a byte order mark",
      { segment: new Uint8Array([0xef, 0xbb, 0xbf, ...SEGMENT]) },
      "invalid",
    ],
    [
      "a segment of another document",
      { segment: segmentWith({ documentId: "dokument-drugi" }) },
      "invalid",
    ],
    [
      "a segment of another profile",
      { segment: segmentWith({ evidenceProfileId: "drugi-profil" }) },
      "invalid",
    ],
    [
      "a snapshot that is not JCS",
      { document: new TextEncoder().encode(` ${new TextDecoder().decode(DOCUMENT)}`) },
      "invalid",
    ],
    [
      "a snapshot of another document",
      { document: new TextEncoder().encode(canonicalizeJcs(chain.documentStates[0]!.value)) },
      "document_mismatch",
    ],
  ])("refuses %s and stores nothing", async (_, change, status) => {
    const { run, queries, payloads } = setup();
    expect(await run(change)).toEqual({ status });
    expect(queries.map((q) => q.kind)).toEqual(["context"]);
    expect(payloads.putImmutable).not.toHaveBeenCalled();
  });

  it("refuses a segment over the package's own limit as too large", async () => {
    const { run, payloads } = setup({ ...CONTEXT_ROW, maxPayloadBytes: SEGMENT.byteLength - 1 });
    expect(await run()).toEqual({ status: "too_large" });
    expect(payloads.putImmutable).not.toHaveBeenCalled();
  });

  it.each([
    [
      "unavailable",
      { status: "unavailable", reason: "storage_unavailable" },
      { status: "unavailable", stage: "storage", code: "storage_unavailable" },
    ],
    // A fault of the store, never of the client: a retry, not a refusal (review468a 1).
    [
      "conflict",
      { status: "conflict" },
      { status: "unavailable", stage: "storage", code: "storage_conflict" },
    ],
    [
      "invalid",
      { status: "invalid" },
      { status: "unavailable", stage: "storage", code: "storage_refused" },
    ],
  ])("maps a store answering %s and commits nothing", async (_, answer, expected) => {
    const { run, queries, payloads } = setup();
    payloads.putImmutable.mockResolvedValueOnce(answer as never);
    expect(await run()).toEqual(expected);
    expect(queries.map((q) => q.kind)).toEqual(["context"]);
  });

  it("is unavailable when a known key's object cannot be named", async () => {
    const { run, queries, payloads } = setup({ ...CONTEXT_ROW, transactionKnown: true });
    payloads.storageRefFor.mockResolvedValueOnce({ status: "unavailable", reason: "x" } as never);
    expect(await run()).toEqual({
      status: "unavailable",
      stage: "storage",
      code: "storage_unavailable",
    });
    expect(queries.map((q) => q.kind)).toEqual(["context"]);
  });

  it("gives a closed code, never a message, when a dependency throws", async () => {
    const { run, payloads } = setup();
    payloads.putImmutable.mockRejectedValueOnce(
      new Error("bucket ductus-evidence-x secret detail"),
    );
    expect(await run()).toEqual({
      status: "unavailable",
      stage: "repository",
      code: "prepare_failed",
    });
  });
});

// SRV-33 (Ductus#2028 c.7009695691): the snapshot may be of schema 2; it goes
// to the acceptance as received, whose database keeps a work at the version
// of its revision 0. An unknown field is still refused before storage (B-8).
describe("createEvidenceService().commit with a document v2", () => {
  const SRC = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const v2 = (source: Record<string, unknown>) =>
    canonicalizeJcs({
      schemaVersion: 2,
      nodes: [
        {
          type: "paragraph",
          id: "11111111-1111-4111-8111-111111111111",
          children: [
            { type: "text", text: "Izmišljeni odlomak.", marks: [] },
            { type: "citation", sourceId: SRC, locator: "str. 12" },
          ],
        },
      ],
      sources: [source],
    });
  const book = {
    type: "book",
    id: SRC,
    authors: [{ kind: "person", family: "Prezime", given: "Ime" }],
    year: 2020,
    title: "Izvor 1",
    place: "Zagreb",
    publisher: "Nakladnik",
  };
  /** The golden segment, its last event and the segment ending in `text`. */
  const ending = (text: string) => {
    const hash = createHash("sha256").update(text, "utf8").digest("hex");
    const events = golden.segment.events.map((event, i, all) =>
      i === all.length - 1 ? { ...event, afterDocumentHash: hash } : event,
    );
    return {
      segment: segmentWith({ finalDocumentHash: hash, events }),
      document: new TextEncoder().encode(text),
    };
  };

  it("commits a v2 snapshot byte for byte", async () => {
    const text = v2(book);
    const { run, queries, payloads } = setup(CONTEXT_ROW, V2_ZERO);
    expect((await run(ending(text))).status).toBe("stale_base");
    expect(payloads.putImmutable).toHaveBeenCalledOnce();
    expect(queries.find((q) => q.kind === "commit")?.values[8]).toBe(text);
  });

  it("refuses a v2 snapshot with an unknown field before anything is stored", async () => {
    const { run, queries, payloads } = setup(CONTEXT_ROW, V2_ZERO);
    expect(await run(ending(v2({ ...book, note: "x" })))).toEqual({ status: "invalid" });
    expect(payloads.putImmutable).not.toHaveBeenCalled();
    expect(queries.some((q) => q.kind === "commit")).toBe(false);
  });
});

// SRV-7F (docs/contracts/document-schema-v3.md §5 t. 7, §7): the step format
// and the snapshot are judged against the version of the work's revision 0,
// before anything is stored. Steps of the golden segment, recorded under
// ductus-edit-steps-v3, are valid v3 steps.
describe("createEvidenceService().commit by the version of the work", () => {
  const V3_DOCUMENT = canonicalizeJcs({
    schemaVersion: 3,
    nodes: [
      {
        type: "paragraph",
        id: "11111111-1111-4111-8111-111111111111",
        children: [
          { type: "text", text: "Izmišljeni odlomak.", marks: [] },
          { type: "footnote", text: "Izmišljeno objašnjenje." },
        ],
      },
    ],
    sources: [],
  });
  const V1_TEXT = new TextDecoder().decode(DOCUMENT);
  /** The golden segment under `format`, ending in `text`. */
  const ending = (text: string, format: string) => {
    const hash = createHash("sha256").update(text, "utf8").digest("hex");
    const events = golden.segment.events.map((event, i, all) =>
      i === all.length - 1 ? { ...event, afterDocumentHash: hash } : event,
    );
    return {
      segment: segmentWith({
        finalDocumentHash: hash,
        events,
        captureContext: { editorModel: "prosemirror", transactionFormat: format },
      }),
      document: new TextEncoder().encode(text),
    };
  };
  const V1_STEPS = "ductus-edit-steps-v1";
  const V3_STEPS = "ductus-edit-steps-v3";

  it("commits v3 steps and a v3 snapshot on a v3 work", async () => {
    const { run, queries, payloads, zeroReads } = setup(CONTEXT_ROW, V3_ZERO);
    expect((await run(ending(V3_DOCUMENT, V3_STEPS))).status).toBe("stale_base");
    expect(payloads.putImmutable).toHaveBeenCalledOnce();
    expect(zeroReads.map((q) => q.values)).toEqual([[REQUEST.documentId]]);
    expect(queries.find((q) => q.kind === "commit")?.values[8]).toBe(V3_DOCUMENT);
  });

  it.each([
    ["v3 steps on a v1 work", V1_ZERO, V3_DOCUMENT, V3_STEPS],
    ["v3 steps and a v1 snapshot on a v1 work", V1_ZERO, V1_TEXT, V3_STEPS],
    ["v3 steps on a v2 work", V2_ZERO, V3_DOCUMENT, V3_STEPS],
    ["v1 steps on a v3 work", V3_ZERO, V3_DOCUMENT, V1_STEPS],
    ["v3 steps and a v1 snapshot on a v3 work", V3_ZERO, V1_TEXT, V3_STEPS],
    ["v1 steps and a v3 snapshot on a v1 work", V1_ZERO, V3_DOCUMENT, V1_STEPS],
    ["v1 steps and a v1 snapshot on a v2 work", V2_ZERO, V1_TEXT, V1_STEPS],
    ["v2 steps on a v2 work", V2_ZERO, V1_TEXT, "ductus-edit-steps-v2"],
  ])("refuses %s as invalid before anything is stored", async (_, zero, text, format) => {
    const { run, queries, payloads } = setup(CONTEXT_ROW, zero);
    expect(await run(ending(text, format))).toEqual({ status: "invalid" });
    expect(payloads.putImmutable).not.toHaveBeenCalled();
    expect(queries.some((q) => q.kind === "commit")).toBe(false);
  });

  it("is unavailable, storing nothing, when the work's revision 0 names no version", async () => {
    const { run, queries, payloads } = setup(CONTEXT_ROW, "c".repeat(64));
    expect(await run()).toEqual({
      status: "unavailable",
      stage: "context",
      code: "context_malformed",
    });
    expect(payloads.putImmutable).not.toHaveBeenCalled();
    expect(queries.some((q) => q.kind === "commit")).toBe(false);
  });
});

// SRV-10E (docs/contracts/document-schema-v4.md §9 t. 9, §10): v4 steps and a
// v4 snapshot only on a v4 work, and a v4 work takes no other; each refusal
// comes before anything is stored. The steps of the golden segment are text,
// so under -v4 they pass exactly when the document's v4 parser reads them.
describe("createEvidenceService().commit by the version of the work, v4", () => {
  const { documentsV4 } = JSON.parse(
    readFileSync(new URL("../domain/document/golden-vectors-v4.json", import.meta.url), "latin1"),
  ) as { documentsV4: { name: string; utf8Hex: string }[] };
  const V4_DOCUMENTS = documentsV4.map((d) => Buffer.from(d.utf8Hex, "hex").toString("utf8"));
  const V4_DOCUMENT = V4_DOCUMENTS.at(-1)!;
  const V3_DOCUMENT = canonicalizeJcs({
    schemaVersion: 3,
    nodes: [
      {
        type: "paragraph",
        id: "11111111-1111-4111-8111-111111111111",
        children: [{ type: "text", text: "Izmišljeni odlomak.", marks: [] }],
      },
    ],
    sources: [],
  });
  const V1_TEXT = new TextDecoder().decode(DOCUMENT);
  const ending = (text: string, format: string) => {
    const hash = createHash("sha256").update(text, "utf8").digest("hex");
    const events = golden.segment.events.map((event, i, all) =>
      i === all.length - 1 ? { ...event, afterDocumentHash: hash } : event,
    );
    return {
      segment: segmentWith({
        finalDocumentHash: hash,
        events,
        captureContext: { editorModel: "prosemirror", transactionFormat: format },
      }),
      document: new TextEncoder().encode(text),
    };
  };
  const V1_STEPS = "ductus-edit-steps-v1";
  const V3_STEPS = "ductus-edit-steps-v3";
  const V4_STEPS = "ductus-edit-steps-v4";
  const goldenStepsAreV4 = golden.segment.events.every(
    (event) => parseEditSteps(V4_STEPS, event.steps).ok,
  );

  it("has golden v4 documents the domain takes", async () => {
    expect(V4_DOCUMENTS.length).toBeGreaterThan(0);
    for (const text of V4_DOCUMENTS) {
      const verified = await verifyVersionedDocumentSnapshot(new TextEncoder().encode(text));
      expect(verified.ok && verified.document.schemaVersion).toBe(4);
    }
  });

  it.each([
    ["v4 steps on a v1 work", V1_ZERO, 1, V1_TEXT, V4_STEPS],
    ["v4 steps on a v2 work", V2_ZERO, 2, V1_TEXT, V4_STEPS],
    ["v4 steps on a v3 work", V3_ZERO, 3, V3_DOCUMENT, V4_STEPS],
    ["v4 steps and a v4 snapshot on a v3 work", V3_ZERO, 3, V4_DOCUMENT, V4_STEPS],
    ["v1 steps and a v4 snapshot on a v1 work", V1_ZERO, 1, V4_DOCUMENT, V1_STEPS],
    ["v1 steps and a v4 snapshot on a v2 work", V2_ZERO, 2, V4_DOCUMENT, V1_STEPS],
    ["v3 steps and a v4 snapshot on a v3 work", V3_ZERO, 3, V4_DOCUMENT, V3_STEPS],
    ["v1 steps on a v4 work", V1_ZERO, 4, V4_DOCUMENT, V1_STEPS],
    ["v3 steps on a v4 work", V1_ZERO, 4, V4_DOCUMENT, V3_STEPS],
    ["v4 steps and a v3 snapshot on a v4 work", V1_ZERO, 4, V3_DOCUMENT, V4_STEPS],
    ["v4 steps and a v1 snapshot on a v4 work", V1_ZERO, 4, V1_TEXT, V4_STEPS],
    ["v1 steps on a work of version 5", V1_ZERO, 5, V1_TEXT, V1_STEPS],
  ])("refuses %s as invalid before anything is stored", async (_, zero, version, text, format) => {
    const { run, queries, payloads } = setup(CONTEXT_ROW, zero, version);
    expect(await run(ending(text, format))).toEqual({ status: "invalid" });
    expect(payloads.putImmutable).not.toHaveBeenCalled();
    expect(queries.some((q) => q.kind === "commit")).toBe(false);
  });

  it.each(V4_DOCUMENTS.map((text, i) => [documentsV4[i]!.name, text]))(
    "takes v4 steps and the v4 snapshot %s on a v4 work exactly when the steps are v4",
    async (_, text) => {
      const { run, queries, payloads } = setup(CONTEXT_ROW, V1_ZERO, 4);
      const outcome = await run(ending(text, V4_STEPS));
      if (goldenStepsAreV4) {
        expect(outcome.status).toBe("stale_base");
        expect(payloads.putImmutable).toHaveBeenCalledOnce();
        expect(queries.find((q) => q.kind === "commit")?.values[8]).toBe(text);
      } else {
        // Until the document reads ductus-edit-steps-v4 (SRV-10A §11 t. 5).
        expect(outcome).toEqual({ status: "invalid" });
        expect(payloads.putImmutable).not.toHaveBeenCalled();
      }
    },
  );

  // KR-V4-SRV (contract v4 §10): the database lane names a work v4 by its v4
  // revision 0, so the real lane, not a stand-in version, judges it as the
  // stand-in above does; until the document reads ductus-edit-steps-v4 the
  // segment is invalid and nothing is stored.
  it("reads a v4 revision 0 as a v4 work and judges it as one, storing nothing until v4 steps are read", async () => {
    const real = setup(CONTEXT_ROW, REVISION_ZERO_V4_SHA256);
    const standIn = setup(CONTEXT_ROW, V1_ZERO, 4);
    const outcome = await real.run(ending(V4_DOCUMENT, V4_STEPS));
    expect(outcome).toEqual(await standIn.run(ending(V4_DOCUMENT, V4_STEPS)));
    expect(outcome).not.toMatchObject({ code: "context_malformed" });
    if (!goldenStepsAreV4) {
      expect(outcome).toEqual({ status: "invalid" });
      expect(real.payloads.putImmutable).not.toHaveBeenCalled();
      expect(real.queries.some((q) => q.kind === "commit")).toBe(false);
    }
  });

  it.each([
    ["v1 steps", V1_TEXT, V1_STEPS],
    ["v3 steps", V3_DOCUMENT, V3_STEPS],
  ])("refuses %s on a work whose revision 0 is v4, storing nothing", async (_, text, format) => {
    const { run, queries, payloads } = setup(CONTEXT_ROW, REVISION_ZERO_V4_SHA256);
    expect(await run(ending(text, format))).toEqual({ status: "invalid" });
    expect(payloads.putImmutable).not.toHaveBeenCalled();
    expect(queries.some((q) => q.kind === "commit")).toBe(false);
  });
});

// ED-OGL-POPISI-SRV-2 (docs/contracts/document-schema-v5.md §9 and §10): v5
// steps and a v5 snapshot only on a v5 work, and a v5 work takes no other,
// exactly as v4 (above); the real lane names a work v5 by its v5 revision 0.
describe("createEvidenceService().commit by the version of the work, v5", () => {
  const V5_DOCUMENT = canonicalizeJcs({
    schemaVersion: 5,
    nodes: [
      {
        type: "paragraph",
        id: "11111111-1111-4111-8111-111111111111",
        align: "justify",
        indent: 1,
        children: [{ type: "text", text: "Izmišljeni odlomak.", marks: ["strike"] }],
      },
      {
        type: "bulletItem",
        id: "22222222-2222-4222-8222-222222222222",
        level: 8,
        children: [],
      },
    ],
    sources: [],
  });
  const V4_DOCUMENT = canonicalizeJcs({
    ...(JSON.parse(V5_DOCUMENT) as Record<string, unknown>),
    schemaVersion: 4,
    nodes: [
      {
        type: "paragraph",
        id: "11111111-1111-4111-8111-111111111111",
        children: [{ type: "text", text: "Izmišljeni odlomak.", marks: [] }],
      },
    ],
  });
  const ending = (text: string, format: string) => {
    const hash = createHash("sha256").update(text, "utf8").digest("hex");
    const events = golden.segment.events.map((event, i, all) =>
      i === all.length - 1 ? { ...event, afterDocumentHash: hash } : event,
    );
    return {
      segment: segmentWith({
        finalDocumentHash: hash,
        events,
        captureContext: { editorModel: "prosemirror", transactionFormat: format },
      }),
      document: new TextEncoder().encode(text),
    };
  };
  const V4_STEPS = "ductus-edit-steps-v4";
  const V5_STEPS = "ductus-edit-steps-v5";

  // ED-FAK-04-SRV (document v5 §2.12.1): valid, but not taken into a work until the web reads it.
  const ADDED = {
    id: "cccccccc-cccc-4ccc-8ccc-000000000001",
    type: "dataset",
    title: "Izmišljeni podaci",
  };
  const ARCHIVED = { ...ADDED, type: "web", archiveUrl: "https://arhiva.invalid/a" };
  const ARCHIVED_DOCUMENT = canonicalizeJcs({
    ...(JSON.parse(V5_DOCUMENT) as Record<string, unknown>),
    sources: [ARCHIVED],
  });
  const ADDED_TYPE_DOCUMENT = canonicalizeJcs({
    ...(JSON.parse(V5_DOCUMENT) as Record<string, unknown>),
    sources: [ADDED],
  });

  it("takes a source of any type in a step, and refuses a field not written yet", async () => {
    for (const text of [ADDED_TYPE_DOCUMENT, ARCHIVED_DOCUMENT]) {
      const verified = await verifyVersionedDocumentSnapshot(new TextEncoder().encode(text));
      expect(verified.ok).toBe(true);
    }
    for (const [label, source, status] of [
      ["book", { ...ADDED, type: "book" }, "stale_base"],
      ["dataset", ADDED, "stale_base"],
      ["web with an archive link", ARCHIVED, "invalid"],
    ] as const) {
      const { document } = ending(V5_DOCUMENT, V5_STEPS);
      const hash = createHash("sha256").update(document).digest("hex");
      const last = golden.segment.events.length - 1;
      const segment = segmentWith({
        finalDocumentHash: hash,
        events: golden.segment.events.map((event, i) =>
          i === last
            ? {
                ...event,
                steps: [{ stepType: "sourceSet", source }],
                afterDocumentHash: hash,
              }
            : event,
        ),
        captureContext: { editorModel: "prosemirror", transactionFormat: V5_STEPS },
      });
      const { run } = setup(CONTEXT_ROW, V1_ZERO, 5);
      expect((await run({ segment, document })).status, label).toBe(status);
    }
  });

  it("has a v5 document the domain takes", async () => {
    const verified = await verifyVersionedDocumentSnapshot(new TextEncoder().encode(V5_DOCUMENT));
    expect(verified.ok && verified.document.schemaVersion).toBe(5);
    expect(golden.segment.events.every((e) => parseEditSteps(V5_STEPS, e.steps).ok)).toBe(true);
  });

  it("takes v5 steps and the v5 snapshot on a v5 work", async () => {
    const { run, queries, payloads } = setup(CONTEXT_ROW, V1_ZERO, 5);
    expect((await run(ending(V5_DOCUMENT, V5_STEPS))).status).toBe("stale_base");
    expect(payloads.putImmutable).toHaveBeenCalledOnce();
    expect(queries.find((q) => q.kind === "commit")?.values[8]).toBe(V5_DOCUMENT);
  });

  it("reads a v5 revision 0 as a v5 work and judges it as the stand-in does", async () => {
    const real = setup(CONTEXT_ROW, REVISION_ZERO_V5_SHA256);
    const standIn = setup(CONTEXT_ROW, V1_ZERO, 5);
    const outcome = await real.run(ending(V5_DOCUMENT, V5_STEPS));
    expect(outcome).toEqual(await standIn.run(ending(V5_DOCUMENT, V5_STEPS)));
    expect(outcome.status).toBe("stale_base");
  });

  it.each([
    ["v5 steps and a v5 snapshot on a v4 work", 4, V5_DOCUMENT, V5_STEPS],
    ["v4 steps and a v5 snapshot on a v4 work", 4, V5_DOCUMENT, V4_STEPS],
    ["v5 steps and a v4 snapshot on a v4 work", 4, V4_DOCUMENT, V5_STEPS],
    ["v4 steps and a v4 snapshot on a v5 work", 5, V4_DOCUMENT, V4_STEPS],
    ["v4 steps and a v5 snapshot on a v5 work", 5, V5_DOCUMENT, V4_STEPS],
    ["v5 steps and a v4 snapshot on a v5 work", 5, V4_DOCUMENT, V5_STEPS],
    ["v5 steps on a work of version 6", 6, V5_DOCUMENT, V5_STEPS],
    ["a source with an archive link on a v5 work", 5, ARCHIVED_DOCUMENT, V5_STEPS],
  ])("refuses %s as invalid before anything is stored", async (_, version, text, format) => {
    const { run, queries, payloads } = setup(CONTEXT_ROW, V1_ZERO, version);
    expect(await run(ending(text, format))).toEqual({ status: "invalid" });
    expect(payloads.putImmutable).not.toHaveBeenCalled();
    expect(queries.some((q) => q.kind === "commit")).toBe(false);
  });

  it("takes a v5 work with a source of an added type", async () => {
    const { run, queries } = setup(CONTEXT_ROW, V1_ZERO, 5);
    expect((await run(ending(ADDED_TYPE_DOCUMENT, V5_STEPS))).status).toBe("stale_base");
    expect(queries.find((q) => q.kind === "commit")?.values[8]).toBe(ADDED_TYPE_DOCUMENT);
  });
});

// DAN-343 (contract on #896): the server takes a v3 segment and names v3 in
// the descriptor it commits; citation-form in a v2 segment is refused before
// anything is stored.
describe("createEvidenceService().commit with format v3", () => {
  const withCitation = (evidenceSchema: string) =>
    segmentWith({
      evidenceSchema,
      events: golden.segment.events.map((event, index) =>
        index === 0 ? { ...event, source: "citation-form" } : event,
      ),
    });

  it("commits a v3 segment under a v3 descriptor", async () => {
    const { run, queries, payloads } = setup();
    const segment = withCitation("ductus-evidence-segment-v3");
    await run({ segment });
    expect(payloads.putImmutable).toHaveBeenCalledOnce();
    const descriptor = JSON.parse(String(queries.find((q) => q.kind === "commit")?.values[5]));
    expect(descriptor).toMatchObject({
      evidenceSchema: "ductus-evidence-segment-v3",
      segmentHash: createHash("sha256").update(segment).digest("hex"),
      payloadBytes: segment.byteLength,
    });
  });

  it.each(["ductus-evidence-segment-v2", "ductus-evidence-segment-v4"])(
    "refuses citation-form under %s without storing or committing",
    async (evidenceSchema) => {
      // acceptV4: refused for citation-form even where v4 is open (ED-D-AITRANSFER-SRV).
      const { run, queries, payloads } = setup(CONTEXT_ROW, V1_ZERO, undefined, { acceptV4: true });
      expect(await run({ segment: withCitation(evidenceSchema) })).toEqual({ status: "invalid" });
      expect(payloads.putImmutable).not.toHaveBeenCalled();
      expect(queries.map((q) => q.kind)).not.toContain("commit");
    },
  );
});
// DAN-411 (contract on #1836), ED-D-AITRANSFER-SRV: the domain parses a valid v4
// segment and only evidence.commit-four.post (acceptV4) opens v4, for AI
// transfer only; evidence.commit.post refuses every v4 segment as before. An
// import or a paste with pasteOrigin has no binding check at acceptance yet, so
// it is refused on both paths and nothing is stored or committed.
describe("createEvidenceService().commit with format v4", () => {
  const FOUR: Partial<EvidenceCommitDependencies> = { acceptV4: true };
  const link = {
    aiTransferId: "00000000-0000-4000-8000-0000000000b3",
    aiTransferSha256: "3".repeat(64),
  };
  const transferSegment = () =>
    segmentWith({
      evidenceSchema: "ductus-evidence-segment-v4",
      events: golden.segment.events.map((event, index) =>
        index === 0 ? { ...event, source: "ai-transfer", ...link } : event,
      ),
    });

  it.each([
    ["absent", {}],
    ["false", { acceptV4: false }],
  ])(
    "refuses a v4 segment with an AI transfer when acceptV4 is %s (evidence.commit.post)",
    async (_name, extra: Partial<EvidenceCommitDependencies>) => {
      const { run, queries, payloads } = setup(CONTEXT_ROW, V1_ZERO, undefined, extra);
      const segment = transferSegment();
      expect(isEvidenceSegment(JSON.parse(new TextDecoder().decode(segment)))).toBe(true);
      expect(await run({ segment })).toEqual({ status: "invalid" });
      expect(payloads.putImmutable).not.toHaveBeenCalled();
      expect(payloads.storageRefFor).not.toHaveBeenCalled();
      expect(queries.map((q) => q.kind)).not.toContain("commit");
    },
  );

  it("commits a v4 segment with an AI transfer under a v4 descriptor and its link (acceptV4)", async () => {
    const { run, queries, payloads } = setup(CONTEXT_ROW, V1_ZERO, undefined, FOUR);
    const segment = transferSegment();
    expect(isEvidenceSegment(JSON.parse(new TextDecoder().decode(segment)))).toBe(true);
    await run({ segment });
    expect(payloads.putImmutable).toHaveBeenCalledOnce();
    const commit = queries.find((q) => q.kind === "commit");
    expect(JSON.parse(String(commit?.values[5]))).toMatchObject({
      evidenceSchema: "ductus-evidence-segment-v4",
      segmentHash: createHash("sha256").update(segment).digest("hex"),
    });
    expect(JSON.stringify(commit?.values)).toContain(link.aiTransferId);
  });

  const IMPORT = {
    source: "import",
    importId: "00000000-0000-4000-8000-0000000000b1",
    importManifestSha256: "1".repeat(64),
  };
  const ORIGIN = {
    kind: "ai-response",
    refId: "00000000-0000-4000-8000-0000000000b2",
    textSha256: "2".repeat(64),
  };

  it.each([
    ["an import", IMPORT],
    ["a paste with pasteOrigin", { source: "paste", pasteOrigin: ORIGIN }],
  ])("refuses a valid v4 segment with %s without storing or committing", async (_name, change) => {
    // Refused even where v4 is open (evidence.commit-four.post).
    const { run, queries, payloads } = setup(CONTEXT_ROW, V1_ZERO, undefined, FOUR);
    const segment = segmentWith({
      evidenceSchema: "ductus-evidence-segment-v4",
      events: golden.segment.events.map((event, index) =>
        index === 0 ? { ...event, ...change } : event,
      ),
    });
    // The refusal is the server's: the domain accepts this segment.
    expect(isEvidenceSegment(JSON.parse(new TextDecoder().decode(segment)))).toBe(true);
    expect(await run({ segment })).toEqual({ status: "invalid" });
    expect(payloads.putImmutable).not.toHaveBeenCalled();
    expect(payloads.storageRefFor).not.toHaveBeenCalled();
    expect(queries.map((q) => q.kind)).not.toContain("commit");
  });
});

// PASTE-IZVOR-SRV (docs/contracts/paste-source-v1.md): only
// evidence.commit-paste.post (acceptV4 with acceptPasteSource) takes the
// source of a paste, a Ductura document or the outside. evidence.commit-four.post
// keeps refusing both, and the paste path keeps refusing an import and the
// paste origins that still have no verdict at acceptance.
describe("createEvidenceService().commit with the source of a paste", () => {
  const FOUR: Partial<EvidenceCommitDependencies> = { acceptV4: true };
  const PASTE: Partial<EvidenceCommitDependencies> = { acceptV4: true, acceptPasteSource: true };
  const ref = (last: string) => `00000000-0000-4000-8000-0000000000${last}`;
  const own = { kind: "ductura-document", refId: ref("c1"), textSha256: "4".repeat(64) };
  const pasteWith = (change: Record<string, unknown>) =>
    segmentWith({
      evidenceSchema: "ductus-evidence-segment-v4",
      events: golden.segment.events.map((event, index) =>
        index === 0 ? { ...event, source: "paste", ...change } : event,
      ),
    });
  const SOURCES: [string, Record<string, unknown>][] = [
    ["a Ductura document", { pasteOrigin: own }],
    // The same work is the document's own id; the fixture's id is no UUID, so
    // it is the format test (evidence-segment-v4.test.ts) that holds it.
    ["another Ductura document", { pasteOrigin: { ...own, refId: ref("c2") } }],
    ["a Word clipboard", { pasteExternal: "word" }],
    ["a web clipboard", { pasteExternal: "web" }],
    ["another clipboard", { pasteExternal: "other" }],
  ];

  it.each(SOURCES)(
    "evidence.commit-four.post refuses %s without storing or committing",
    async (_name, change) => {
      const { run, queries, payloads } = setup(CONTEXT_ROW, V1_ZERO, undefined, FOUR);
      const segment = pasteWith(change);
      expect(isEvidenceSegment(JSON.parse(new TextDecoder().decode(segment)))).toBe(true);
      expect(await run({ segment })).toEqual({ status: "invalid" });
      expect(payloads.putImmutable).not.toHaveBeenCalled();
      expect(queries.map((q) => q.kind)).not.toContain("commit");
    },
  );

  it("evidence.commit.post refuses it even with acceptPasteSource, v4 being closed there", async () => {
    const { run, queries } = setup(CONTEXT_ROW, V1_ZERO, undefined, { acceptPasteSource: true });
    expect(await run({ segment: pasteWith({ pasteExternal: "web" }) })).toEqual({
      status: "invalid",
    });
    expect(queries.map((q) => q.kind)).not.toContain("commit");
  });

  it.each(SOURCES)(
    "evidence.commit-paste.post commits %s under a v4 descriptor",
    async (_name, change) => {
      const { run, queries, payloads } = setup(CONTEXT_ROW, V1_ZERO, undefined, PASTE);
      const segment = pasteWith(change);
      await run({ segment });
      expect(payloads.putImmutable).toHaveBeenCalledOnce();
      const commit = queries.find((q) => q.kind === "commit");
      expect(JSON.parse(String(commit?.values[5]))).toMatchObject({
        evidenceSchema: "ductus-evidence-segment-v4",
        segmentHash: createHash("sha256").update(segment).digest("hex"),
      });
    },
  );

  it.each([
    ["an import", { source: "import", importId: ref("c3"), importManifestSha256: "1".repeat(64) }],
    ["an AI response as the paste origin", { pasteOrigin: { ...own, kind: "ai-response" } }],
    [
      "a source notebook item as the paste origin",
      { pasteOrigin: { ...own, kind: "source-notebook" } },
    ],
  ])("evidence.commit-paste.post still refuses %s", async (_name, change) => {
    const { run, queries, payloads } = setup(CONTEXT_ROW, V1_ZERO, undefined, PASTE);
    const segment = pasteWith(change);
    expect(isEvidenceSegment(JSON.parse(new TextDecoder().decode(segment)))).toBe(true);
    expect(await run({ segment })).toEqual({ status: "invalid" });
    expect(payloads.putImmutable).not.toHaveBeenCalled();
    expect(queries.map((q) => q.kind)).not.toContain("commit");
  });
});

// DAN-453 PR 0 (#1258 G2): the real caller refuses every reserved value of
// D-34 and D-132 before anything is stored or committed.
describe("createEvidenceService().commit with a reserved value", () => {
  const SUGGESTION = "33333333-3333-4333-8333-333333333333";
  const VARIANT = "44444444-4444-4444-8444-444444444444";
  const withFirstEvent = (evidenceSchema: string, change: Record<string, unknown>) =>
    segmentWith({
      evidenceSchema,
      events: golden.segment.events.map((event, index) =>
        index === 0 ? { ...event, ...change } : event,
      ),
    });

  it.each([
    ["ductus-evidence-segment-v2", { source: "applied-suggestion", suggestionId: SUGGESTION }],
    ["ductus-evidence-segment-v3", { source: "applied-suggestion", suggestionId: SUGGESTION }],
    ["ductus-evidence-segment-v2", { source: "own-variant", variantId: VARIANT }],
    ["ductus-evidence-segment-v3", { source: "own-variant", variantId: VARIANT }],
    ["ductus-evidence-segment-v3", { source: "citation-form", suggestionId: SUGGESTION }],
    ["ductus-evidence-segment-v2", { variantId: VARIANT }],
    ["ductus-evidence-variant-v1", {}],
  ])("refuses %s with %j without storing or committing", async (evidenceSchema, change) => {
    const { run, queries, payloads } = setup();
    expect(await run({ segment: withFirstEvent(evidenceSchema, change) })).toEqual({
      status: "invalid",
    });
    expect(payloads.putImmutable).not.toHaveBeenCalled();
    expect(payloads.storageRefFor).not.toHaveBeenCalled();
    expect(queries.map((q) => q.kind)).not.toContain("commit");
  });
});

// E7, E8: the service hands the committer the signing the route asked for and
// nothing else; without one it signs inline (protocol 1), so a protocol-1
// commit never comes back pending.
describe("createEvidenceService().commit signing", () => {
  function spying() {
    const withActor: WithActor = async (_token, fn) => {
      const tx: ActorTransaction = {
        async query(text) {
          // SRV-7F: the context's read of revision 0 names a v1 work, and its
          // read of the kind a text work (SRV-V14-SHEET-COMMIT).
          const row = text.includes("evidence.document_revision")
            ? { content_hash: V1_ZERO }
            : text.includes("document_kind")
              ? snake({ documentKind: "text" })
              : snake(CONTEXT_ROW);
          return { rows: [row] as never[], rowCount: 1 };
        },
      };
      return fn(tx);
    };
    const real = createEvidenceCommitter(withActor, refusingSigner);
    const commit = vi.fn(async () => ({ status: "txid_reused" as const }));
    const payloads = {
      putImmutable: vi.fn(async () => ({ status: "stored" as const, storageRef: "memory:ref" })),
      storageRefFor: vi.fn(async () => ({ status: "ok" as const, storageRef: "memory:ref" })),
    };
    const service = createEvidenceService({
      committer: { ...real, commit },
      payloads,
    });
    return { service, commit };
  }

  it.each([
    ["no signing given", undefined, "inline"],
    ["inline", "inline", "inline"],
    ["deferred", "deferred", "deferred"],
  ] as const)("%s reaches the committer as %s", async (_name, signing, expected) => {
    const { service, commit } = spying();
    expect(await service.commit("t", REQUEST, signing)).toEqual({ status: "txid_reused" });
    expect(commit).toHaveBeenCalledTimes(1);
    expect(commit.mock.calls[0]).toEqual(["t", expect.any(Object), expected]);
  });
});

// F4-PREGLED-SRV items F4S-07, F4S-08 and F4S-09: the checks of a commit
// against the server's clock and the work's own history. The answer STALE of
// the acceptance stands for "the commit went on to the database".
describe("createEvidenceService().commit against the clock and the work's history", () => {
  const initial = chain.documentStates.find((state) => state.afterSequence === 0)!.value;
  // The golden chain is a work of document v1.
  const textReplayerOf = (version: number) => (version === 1 ? createEditStepsV1Replayer() : null);
  const ENDED = Date.parse(
    (golden.segment as unknown as { observedEndedAt: string }).observedEndedAt,
  );
  const history = (
    body: string | null,
    other: boolean | null = true,
  ): EvidenceCommitHistory & {
    documentAt: ReturnType<typeof vi.fn>;
    otherSessionBetween: ReturnType<typeof vi.fn>;
  } => ({
    documentAt: vi.fn(async () => body),
    otherSessionBetween: vi.fn(async () => other),
  });

  it("refuses a segment observed after the server's clock plus the bound, before storage (F4S-07)", async () => {
    const late = setup(CONTEXT_ROW, V1_ZERO, undefined, {
      now: () => ENDED - MAX_OBSERVED_AHEAD_MS - 1,
    });
    expect(await late.run()).toEqual({ status: "invalid" });
    expect(late.payloads.putImmutable).not.toHaveBeenCalled();
    const atBound = setup(CONTEXT_ROW, V1_ZERO, undefined, {
      now: () => ENDED - MAX_OBSERVED_AHEAD_MS,
    });
    expect((await atBound.run()).status).toBe("stale_base");
  });

  it("goes on when the segment's steps reproduce its document from the current revision (F4S-08)", async () => {
    const h = history(canonicalizeJcs(initial));
    const { run } = setup(CONTEXT_ROW, V1_ZERO, undefined, { history: h, textReplayerOf });
    expect((await run()).status).toBe("stale_base");
    expect(h.documentAt).toHaveBeenCalledWith(
      "t",
      golden.segment.documentId,
      golden.segment.initialDocumentHash,
    );
  });

  it("refuses a segment whose steps do not give the document it names, before storage (F4S-08)", async () => {
    const [first, ...rest] = golden.segment.events;
    const steps = (first!.steps as { slice: { content: { text: string }[] } }[]).map((step) => ({
      ...step,
      slice: { content: [{ type: "text", text: "Drukčiji izmišljeni tekst. " }] },
    }));
    const segment = segmentWith({ events: [{ ...first, steps }, ...rest] });
    const { run, payloads } = setup(CONTEXT_ROW, V1_ZERO, undefined, {
      history: history(canonicalizeJcs(initial)),
      textReplayerOf,
    });
    expect(await run({ segment })).toEqual({ status: "invalid" });
    expect(payloads.putImmutable).not.toHaveBeenCalled();
    // Without the history the same segment reaches the acceptance, as before.
    expect((await setup().run({ segment })).status).toBe("stale_base");
  });

  it("does not refuse when the current document is not kept or is not the state it continues (F4S-08)", async () => {
    for (const body of [null, "{not json", canonicalizeJcs({ schemaVersion: 1, nodes: [] })]) {
      const { run } = setup(CONTEXT_ROW, V1_ZERO, undefined, {
        history: history(body),
        textReplayerOf,
      });
      expect((await run()).status).toBe("stale_base");
    }
  });

  it("refuses keep_local over revisions of the same session only (F4S-09)", async () => {
    const resolution = { kind: "keep_local" as const, conflictBaseRevision: 1 };
    const same = history(canonicalizeJcs(initial), false);
    const refused = setup(CONTEXT_ROW, V1_ZERO, undefined, { history: same });
    expect(await refused.run({ resolution })).toEqual({ status: "invalid" });
    expect(same.otherSessionBetween).toHaveBeenCalledWith("t", {
      documentId: golden.segment.documentId,
      fromRevision: 1,
      toRevision: 3,
      sessionId: (golden.segment as unknown as { sessionId: string }).sessionId,
    });
    expect(refused.payloads.putImmutable).not.toHaveBeenCalled();

    const other = history(canonicalizeJcs(initial), true);
    const accepted = setup(CONTEXT_ROW, V1_ZERO, undefined, { history: other });
    expect((await accepted.run({ resolution })).status).toBe("stale_base");

    const unknown = setup(CONTEXT_ROW, V1_ZERO, undefined, {
      history: history(canonicalizeJcs(initial), null),
    });
    expect(await unknown.run({ resolution })).toEqual({
      status: "unavailable",
      stage: "context",
      code: "context_failed",
    });

    // No resolution asks nothing about sessions.
    const plain = history(canonicalizeJcs(initial), false);
    expect((await setup(CONTEXT_ROW, V1_ZERO, undefined, { history: plain }).run()).status).toBe(
      "stale_base",
    );
    expect(plain.otherSessionBetween).not.toHaveBeenCalled();
  });

  it("keeps refusing keep_local on the revision the commit is written on (F4S-09)", async () => {
    const { run } = setup(CONTEXT_ROW, V1_ZERO, undefined, { history: history(null, true) });
    expect(
      await run({ resolution: { kind: "keep_local", conflictBaseRevision: REQUEST.baseRevision } }),
    ).toEqual({ status: "invalid" });
  });
});

// F4S-V4-REPLAY: the step check of a commit for slides and spreadsheet works,
// from a kept checkpoint or from revision 0, within its bound. Invented
// decks, sheets and ids only.
describe("createEvidenceService().commit checks the steps of every kind (F4S-V4-REPLAY)", () => {
  const SLIDE = "00000000-0000-4000-8000-0000000000b1";
  const SHEET = sheetRevisionZeroDocument().sheets[0]!.id;
  const sha = (doc: unknown) => createHash("sha256").update(canonicalizeJcs(doc)).digest("hex");

  type Kind = "slides" | "spreadsheet" | "text";
  const zeroOf = (kind: Kind): unknown =>
    kind === "slides" ? slidesRevisionZeroDocument() : sheetRevisionZeroDocument();
  const format = (kind: Kind) =>
    kind === "text"
      ? EDIT_STEP_FORMAT_V5
      : kind === "slides"
        ? SLIDE_STEP_FORMAT_V1
        : SHEET_STEP_FORMAT_V1;
  const goodSteps = (kind: Kind): unknown[] =>
    kind === "slides"
      ? [{ type: "slideAdd", slideId: SLIDE, layout: "title", index: 1 }]
      : [{ type: "cellSet", sheetId: SHEET, ref: "A1", value: "Izmisljeno" }];
  const apply = (kind: Kind, doc: unknown, steps: unknown[]): unknown => {
    if (kind === "slides") {
      const parsed = parseSlideSteps(steps);
      if (!parsed.ok) throw new Error("fixture steps");
      const applied = applySlideSteps(doc as SlidesDocument, parsed.steps);
      if (!applied.ok) throw new Error("fixture refused");
      return applied.doc;
    }
    const parsed = parseSheetSteps(steps);
    if (!parsed.ok) throw new Error("fixture steps");
    const applied = applySheetSteps(doc as SheetDocument, parsed.steps);
    if (!applied.ok) throw new Error("fixture refused");
    return applied.doc;
  };

  /** One segment of events from `start`: each event's steps, and the document it claims to end in. */
  function segmentOf(kind: Kind, start: unknown, events: { steps: unknown[]; after: unknown }[]) {
    let before = sha(start);
    const out = events.map((event, index) => {
      const after = sha(event.after);
      const built = {
        sequence: index + 1,
        source: "editor",
        steps: event.steps,
        touchedNodeIds: [kind === "slides" ? SLIDE : SHEET],
        beforeDocumentHash: before,
        afterDocumentHash: after,
      };
      before = after;
      return built;
    });
    const last = events.at(-1)!.after;
    return {
      segment: new TextEncoder().encode(
        canonicalizeJcs({
          ...golden.segment,
          sequenceFrom: 1,
          sequenceTo: events.length,
          predecessorSegmentHash: null,
          initialDocumentHash: sha(start),
          finalDocumentHash: sha(last),
          events: out,
          captureContext: { editorModel: "prosemirror", transactionFormat: format(kind) },
        }),
      ),
      document: new TextEncoder().encode(canonicalizeJcs(last)),
    };
  }

  function service(
    kind: Kind,
    start: unknown,
    kept: string | null,
    extra: Partial<EvidenceCommitDependencies> = {},
  ) {
    const readContext = vi.fn().mockResolvedValue({
      status: "ok",
      context: {
        evidencePackageId: "paket-izmisljeni-1",
        institutionId: INSTITUTION,
        evidenceDomainId: "00000000-0000-4000-8000-0000000000d1",
        evidenceProfileId: golden.segment.evidenceProfileId,
        maxPayloadBytes: 262144,
        transactionKnown: false,
        documentSchemaVersion: kind === "text" ? 5 : 1,
        documentKind: kind,
        state: {
          currentRevision: 0,
          documentHash: sha(start),
          headSegmentHash: null,
          lastSequenceTo: 0,
        },
      },
    });
    const commit = vi.fn().mockResolvedValue({ status: "stale_base" });
    const payloads = {
      putImmutable: vi.fn(async () => ({ status: "stored" as const, storageRef: "memory:ref" })),
      storageRefFor: vi.fn(),
    };
    const history = {
      documentAt: vi.fn(async () => kept),
      otherSessionBetween: vi.fn(async () => true),
    };
    const evidence = createEvidenceService({
      committer: { readContext, commit } as never,
      payloads: payloads as never,
      history,
      now: () => Date.parse("2026-10-12T09:00:00.000Z"),
      ...extra,
    });
    const run = (body: { segment: Uint8Array; document: Uint8Array }) =>
      evidence.commit("t", {
        documentId: golden.segment.documentId,
        clientTransactionId: "tx-izmisljeni-1",
        baseRevision: 0,
        ...body,
      });
    return { run, commit, payloads, history };
  }

  for (const kind of ["slides", "spreadsheet"] as const) {
    it(`commits a ${kind} segment whose steps give its document, from revision 0`, async () => {
      const zero = zeroOf(kind);
      const after = apply(kind, zero, goodSteps(kind));
      const { run, commit, history } = service(kind, zero, null);
      expect(await run(segmentOf(kind, zero, [{ steps: goodSteps(kind), after }]))).toEqual({
        status: "stale_base",
      });
      expect(commit).toHaveBeenCalledTimes(1);
      expect(history.documentAt).toHaveBeenCalledWith("t", golden.segment.documentId, sha(zero));
    });

    it(`refuses a ${kind} segment whose steps do not give the document it names, before storage`, async () => {
      const zero = zeroOf(kind);
      // A valid document of the kind, but not the one the steps make.
      const other = apply(kind, apply(kind, zero, goodSteps(kind)), [
        kind === "slides"
          ? { type: "notesSet", slideId: SLIDE, notes: "Izmisljene biljeske" }
          : {
              type: "cellSet",
              sheetId: SHEET,
              ref: "B2",
              value: 7,
            },
      ]);
      for (const kept of [null, canonicalizeJcs(zero)]) {
        const { run, commit, payloads } = service(kind, zero, kept);
        expect(
          await run(segmentOf(kind, zero, [{ steps: goodSteps(kind), after: other }])),
        ).toEqual({ status: "invalid" });
        expect(payloads.putImmutable).not.toHaveBeenCalled();
        expect(commit).not.toHaveBeenCalled();
      }
    });

    it(`checks a later ${kind} commit from the kept document of the current revision`, async () => {
      const zero = zeroOf(kind);
      const current = apply(kind, zero, goodSteps(kind));
      const steps =
        kind === "slides"
          ? [{ type: "notesSet", slideId: SLIDE, notes: "Izmisljene biljeske" }]
          : [{ type: "cellSet", sheetId: SHEET, ref: "B2", value: 7 }];
      const good = segmentOf(kind, current, [{ steps, after: apply(kind, current, steps) }]);
      const bad = segmentOf(kind, current, [{ steps, after: current }]);
      expect((await service(kind, current, canonicalizeJcs(current)).run(good)).status).toBe(
        "stale_base",
      );
      expect(await service(kind, current, canonicalizeJcs(current)).run(bad)).toEqual({
        status: "invalid",
      });
      // Not kept and not revision 0: the check is not made, as before (D-11).
      expect((await service(kind, current, null).run(bad)).status).toBe("stale_base");
    });

    it(`stops the ${kind} check at its bound and leaves the segment to the submission`, async () => {
      const zero = zeroOf(kind);
      const first = apply(kind, zero, goodSteps(kind));
      const steps =
        kind === "slides"
          ? [{ type: "notesSet", slideId: SLIDE, notes: "Izmisljene biljeske" }]
          : [{ type: "cellSet", sheetId: SHEET, ref: "B2", value: 7 }];
      // The second event is wrong, but the bound is spent before it.
      const body = segmentOf(kind, zero, [
        { steps: goodSteps(kind), after: first },
        { steps, after: first },
      ]);
      let clock = 0;
      const spent = { limitMs: 10, now: () => (clock += 11) - 11 };
      expect((await service(kind, zero, null, { stepCheckBudget: spent }).run(body)).status).toBe(
        "stale_base",
      );
      // Within the bound the same segment is refused.
      const ample = { limitMs: 10, now: () => 0 };
      expect(await service(kind, zero, null, { stepCheckBudget: ample }).run(body)).toEqual({
        status: "invalid",
      });
    });
  }

  it("stops the check of a text commit inside one event of many steps", async () => {
    const start = JSON.parse(REVISION_ZERO_V5_JCS) as unknown;
    const steps = Array.from({ length: 50 }, () => ({
      stepType: "replace",
      from: 1,
      to: 1,
      slice: { content: [{ type: "text", text: "a" }] },
    }));
    // The one event is wrong: it does not end in the document it names.
    const body = segmentOf("text", start, [{ steps, after: start }]);
    let reads = 0;
    const run = (limitMs: number) => {
      reads = 0;
      return service("text", start, null, {
        textReplayerOf: () => createEditStepsV5Replayer(),
        stepCheckBudget: { limitMs, now: () => reads++ },
      }).run(body);
    };
    expect((await run(10)).status).toBe("stale_base");
    expect(reads).toBeLessThan(20);
    expect(await run(1_000)).toEqual({ status: "invalid" });
  });

  it("keeps the default bound of the check", () => {
    expect(COMMIT_STEP_CHECK_BUDGET_MS).toBe(2_000);
  });
});

const STUDIO_CONTEXT = {
  ...CONTEXT_ROW,
  currentRevision: "0",
  documentHash: REVISION_ZERO_V4_SHA256,
  headSegmentHash: null,
  lastSequenceTo: "0",
  evidenceProfileId: "standard-v1",
};
const STUDIO_DEPS = {
  now: () => Date.parse("2026-12-19T16:00:00.000Z"),
  acceptV4: true,
  textReplayerOf: () => createEditStepsV4Replayer(),
  history: { documentAt: async () => null, otherSessionBetween: async () => false },
};

it("binds the recorder's text, image and code projections to the signed digest after real replay", async () => {
  const segment = readFileSync(new URL("./fixtures/studio-segment.json", import.meta.url));
  const document = readFileSync(new URL("./fixtures/studio-document.json", import.meta.url));
  const request = { segment, document, documentId: "doc-a", baseRevision: 0 };
  const { run, queries } = setup(STUDIO_CONTEXT, REVISION_ZERO_V4_SHA256, 4, STUDIO_DEPS);
  expect(await run(request)).toMatchObject({ status: "stale_base" });
  expect(queries.map((q) => q.kind)).toEqual(["context", "studio", "studio", "commit"]);
  expect(queries[2]?.values).toEqual(queries[1]?.values);
  expect(queries[1]?.values).toEqual([
    "doc-a",
    "68bc2905-0d15-47ab-aae3-741f35976b85",
    "b795167061013d4ad3284127f8d0fbbb0badf7c61a93335b8b14c38104f2a451",
    [
      "blk_02c5345909d57b52d5abbe038d55247e",
      "blk_6f5b55db01b304e40bb145a67a3b8d13",
      "blk_04af02e48cb2a6722264d7f701edccea",
      "blk_72c211b013be3a8184d10b4e304a01c0",
      "blk_aa9712cb344badcea043206523938f32",
      "blk_75b7b498c37115a2804861ff1561cc17",
    ],
    "2026-12-19T15:00:00.000Z",
    [
      "3e1947150421698e2a47c462032fc82f1279e0b72507b26e7aab00bee19a3689",
      "e4b71fb63fcba7d8b2e527dddebcbdf68d658a096bb1e4788423bd7fa17c745e",
      "93c8fc852113e0126300b995cefd184ea4e5bbc2f4fd2cec84abcbab154f2b35",
      "c37d443dc3dad41b49dee577e734328361b25bb047fbf7e640f7e17f1b11503d",
      "ffc73d0c53adb9afb15d10bf1f0ce4b21481b60e08c7fd81eac52d4eb84952de",
      "9c0e2243e7b56a350db0565021f094df77ab900f4152c06e293643be02388715",
    ],
  ]);
  expect(queries[3]?.values[6]).toEqual(createHash("sha256").update(segment).digest("hex"));
});

describe("createEvidenceService().commit bounds the work of a Studio import", () => {
  const segment = readFileSync(new URL("./fixtures/studio-segment.json", import.meta.url));
  const document = readFileSync(new URL("./fixtures/studio-document.json", import.meta.url));
  const commit = async (
    extra: Partial<EvidenceCommitDependencies> = {},
    { studio, contextRow = STUDIO_CONTEXT, body = segment as Uint8Array }: StudioCase = {},
  ) => {
    const made = setup(
      contextRow,
      REVISION_ZERO_V4_SHA256,
      4,
      { ...STUDIO_DEPS, ...extra },
      studio,
    );
    const outcome = await made.run({
      segment: body,
      document,
      documentId: "doc-a",
      baseRevision: 0,
    });
    return { ...made, outcome };
  };
  type StudioCase = {
    studio?: () => boolean;
    contextRow?: Record<string, unknown>;
    body?: Uint8Array;
  };
  /** The work the fixture counts. */
  const counted = async () => {
    const bounded = replayWithinWork(createEditStepsV4Replayer(), Infinity);
    const start = JSON.parse(REVISION_ZERO_V4_JCS) as JcsJsonValue;
    const parsed = JSON.parse(segment.toString("utf8")) as EvidenceSegment;
    expect(await replayEvidenceSegmentsV2(start, [parsed], bounded.replayer)).toMatchObject({
      ok: true,
    });
    return bounded.work();
  };

  it("takes a segment exactly at the limit and refuses it one above, storing nothing", async () => {
    const work = await counted();
    expect(work).toBeGreaterThan(0);
    expect((await commit({ studioWorkLimit: work })).outcome.status).toBe("stale_base");
    const above = await commit({ studioWorkLimit: work - 1 });
    expect(above.outcome).toEqual({ status: "invalid" });
    expect(above.payloads.putImmutable).not.toHaveBeenCalled();
    expect(above.queries.map((q) => q.kind)).toEqual(["context", "studio"]);
  });

  it("does not depend on the clock: a slow machine ends the same way", async () => {
    let ms = 0;
    const now = vi.spyOn(performance, "now").mockImplementation(() => (ms += 60_000));
    try {
      const stepCheckBudget = { limitMs: 0, now: () => (ms += 60_000) };
      const studioWorkLimit = await counted();
      const { outcome } = await commit({ stepCheckBudget, studioWorkLimit });
      expect(outcome.status).toBe("stale_base");
    } finally {
      now.mockRestore();
    }
  });

  it("still refuses steps that do not give the document", async () => {
    const changed = segment
      .toString("utf8")
      .replace('"attr":"nodeId","pos":0', '"attr":"nodeId","pos":1');
    expect(changed).not.toBe(segment.toString("utf8"));
    const { outcome, payloads } = await commit({}, { body: new TextEncoder().encode(changed) });
    expect(outcome).toEqual({ status: "invalid" });
    expect(payloads.putImmutable).not.toHaveBeenCalled();
  });

  it("refuses an import over a state no kept document hashes to", async () => {
    const parsed = JSON.parse(segment.toString("utf8")) as EvidenceSegment;
    const body = new TextEncoder().encode(
      canonicalizeJcs({
        ...parsed,
        initialDocumentHash: "0".repeat(64),
        events: parsed.events.map((event, index) =>
          index === 0 ? { ...event, beforeDocumentHash: "0".repeat(64) } : event,
        ),
      } as never),
    );
    const contextRow = { ...STUDIO_CONTEXT, documentHash: "0".repeat(64) };
    const documentAt = vi.fn(async () => null);
    const history = { ...STUDIO_DEPS.history, documentAt };
    expect((await commit({ history }, { contextRow, body })).outcome).toEqual({
      status: "invalid",
    });
    expect(documentAt).toHaveBeenCalledTimes(1);
  });

  it("refuses an import without a receipt before the work is read or replayed", async () => {
    const documentAt = vi.fn(async () => null);
    const textReplayerOf = vi.fn(() => createEditStepsV4Replayer());
    const history = { ...STUDIO_DEPS.history, documentAt };
    const refused = await commit({ history, textReplayerOf }, { studio: () => false });
    expect(refused.outcome).toEqual({ status: "invalid" });
    expect(documentAt).not.toHaveBeenCalled();
    expect(textReplayerOf).not.toHaveBeenCalled();
    expect(refused.payloads.putImmutable).not.toHaveBeenCalled();
  });

  it("is unavailable when the receipt cannot be read, and refuses one gone by the commit", async () => {
    const failing = () => {
      throw new Error("no database");
    };
    expect((await commit({}, { studio: failing })).outcome).toEqual({
      status: "unavailable",
      stage: "context",
      code: "context_failed",
    });
    const answers = [true, false];
    const later = await commit({}, { studio: () => answers.shift()! });
    expect(later.outcome).toEqual({ status: "invalid" });
    expect(later.queries.map((q) => q.kind)).toEqual(["context", "studio", "studio"]);
  });
});
