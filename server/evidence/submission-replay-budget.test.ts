// F4S-REPLAY: the reconstruction of a slides or spreadsheet submission runs
// within a budget, so one submission cannot hold the server. Past it the
// outcome is `unavailable` (no verdict on the record). All ids, texts and keys
// are invented.
import { createHash, generateKeyPairSync, sign as nodeSign } from "node:crypto";

import { describe, expect, it, vi } from "vitest";

import {
  canonicalizeJcs,
  digestEvidenceReceiptPayloadV2,
  SHEET_STEP_FORMAT_V1,
  SLIDE_STEP_FORMAT_V1,
  SLIDES_REVISION_ZERO_SLIDE_ID,
  sheetRevisionZeroDocument,
  slideTextSha256,
  slidesRevisionZeroDocument,
  type EvidenceDomainKey,
  type EvidenceReceiptPayloadV2,
  type JcsJsonValue,
} from "../domain/index.ts";

import { sheetStepReplayer } from "./sheet/index.ts";
import { slidesStepReplayer } from "./slides/index.ts";
import {
  REPLAY_BUDGET_EXCEEDED,
  reconstructSheetSubmission,
  reconstructSlidesSubmission,
  type SubmissionRecord,
  type SubmissionReplayBudget,
} from "./submission-reconstruction.ts";

type EvidencePayloadReader = Parameters<typeof reconstructSlidesSubmission>[0]["payloads"];

const DOMAIN = "00000000-0000-4000-8000-0000000000d1";
const AUTHOR = "00000000-0000-4000-8000-0000000000e1";
const pair = generateKeyPairSync("ed25519");
const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");
const keys: EvidenceDomainKey[] = [
  {
    algorithm: "Ed25519",
    keyId: "test-key-1",
    keyVersion: "1",
    encoding: "spki-der",
    keyBase64Url: pair.publicKey.export({ type: "spki", format: "der" }).toString("base64url"),
    evidenceDomainId: DOMAIN,
    purpose: "receipt",
    validFrom: "2026-10-19T05:00:00.000Z",
    validTo: null,
    revokedAt: null,
  },
];

type Replayer = {
  load(canonical: JcsJsonValue): unknown;
  apply(document: unknown, event: never): unknown;
  toCanonical(document: unknown): JcsJsonValue;
};

const hashOf = (replayer: Replayer, document: unknown) =>
  sha256(canonicalizeJcs(replayer.toCanonical(document)));

/**
 * A record from revision 0: a first segment of one event (`setup`), then
 * `segments` segments of `perSegment` events that alternate `there` and
 * `back`, two steps that undo each other. The document so has only two states
 * after the setup, and the fixture hashes each once, however long the record.
 */
async function record(options: {
  replayer: Replayer;
  zero: JcsJsonValue;
  format: string;
  setup: unknown[];
  there: unknown[];
  back: unknown[];
  segments: number;
  perSegment: number;
}) {
  const { replayer } = options;
  const zero = replayer.load(options.zero);
  const set = replayer.apply(zero, {
    sequence: 1,
    source: "editor",
    steps: options.setup,
  } as never);
  const moved = replayer.apply(set, {
    sequence: 2,
    source: "editor",
    steps: options.there,
  } as never);
  const hashes = {
    zero: hashOf(replayer, zero),
    set: hashOf(replayer, set),
    moved: hashOf(replayer, moved),
  };
  const bytes = new Map<string, Uint8Array>();
  const segments: SubmissionRecord["segments"] = [];
  let sequence = 0;
  let before = hashes.zero;
  let predecessor: string | null = null;
  let previousReceiptId: string | null = null;
  for (let index = 0; index <= options.segments; index += 1) {
    const events: unknown[] = [];
    const from = sequence + 1;
    const count = index === 0 ? 1 : options.perSegment;
    const initial = before;
    for (let k = 0; k < count; k += 1) {
      sequence += 1;
      const forth = index > 0 && k % 2 === 0;
      const after = index === 0 ? hashes.set : forth ? hashes.moved : hashes.set;
      const steps = index === 0 ? options.setup : forth ? options.there : options.back;
      events.push({
        sequence,
        source: "editor",
        steps,
        beforeDocumentHash: before,
        afterDocumentHash: after,
      });
      before = after;
    }
    const segment = canonicalizeJcs({
      evidenceSchema: "ductus-evidence-segment-v2",
      canonicalization: "RFC8785-JCS",
      hashAlgorithm: "sha256",
      documentId: "doc-1",
      sessionId: "session-1",
      segmentId: `segment-${index + 1}`,
      sequenceFrom: from,
      sequenceTo: sequence,
      observedStartedAt: "2026-10-19T06:00:00.000Z",
      observedEndedAt: "2026-10-19T06:00:00.000Z",
      initialDocumentHash: initial,
      finalDocumentHash: before,
      predecessorSegmentHash: predecessor,
      events,
      captureContext: { editorModel: "prosemirror", transactionFormat: options.format },
      evidenceProfileId: "standard-v1",
    } as unknown as JcsJsonValue);
    const segmentHash = sha256(segment);
    bytes.set(segmentHash, new TextEncoder().encode(segment));
    const payload: EvidenceReceiptPayloadV2 = {
      receiptSchema: "ductus-evidence-receipt-v2",
      receiptId: `00000000-0000-4000-8000-${(index + 1).toString(16).padStart(12, "0")}`,
      evidenceDomainId: DOMAIN,
      evidencePackageId: "pkg-1",
      documentId: "doc-1",
      revision: index + 1,
      clientTransactionId: `tx-${index + 1}`,
      principalId: AUTHOR,
      sessionId: "session-1",
      segmentId: `segment-${index + 1}`,
      segmentHash,
      predecessorSegmentHash: predecessor,
      previousReceiptId,
      evidenceSchema: "ductus-evidence-segment-v2",
      evidenceProfileId: "standard-v1",
      sequenceFrom: from,
      sequenceTo: sequence,
      eventCount: count,
      payloadBytes: bytes.get(segmentHash)!.length,
      acceptedAt: "2026-10-19T06:00:00.000Z",
    };
    const digest = await digestEvidenceReceiptPayloadV2(payload);
    segments.push({
      segmentHash,
      receipt: {
        receiptPayload: canonicalizeJcs(payload),
        signature: {
          algorithm: "Ed25519",
          keyId: "test-key-1",
          keyVersion: "1",
          signatureEncoding: "raw",
          signatureBase64Url: nodeSign(
            null,
            Buffer.from(digest.signingInput),
            pair.privateKey,
          ).toString("base64url"),
        },
      },
    });
    predecessor = segmentHash;
    previousReceiptId = payload.receiptId;
  }
  const submission: SubmissionRecord = {
    institutionId: "00000000-0000-4000-8000-0000000000a1",
    evidencePackageId: "pkg-1",
    evidenceDomainId: DOMAIN,
    documentId: "doc-1",
    principalId: AUTHOR,
    revision: segments.length,
    contentHash: before,
    head: { segmentHash: predecessor!, segmentCount: segments.length },
    segments,
  };
  const payloads: EvidencePayloadReader = {
    readImmutable: async ({ segmentHash }) => {
      const found = bytes.get(segmentHash);
      return found ? { status: "found", bytes: found } : { status: "not_found" };
    },
  };
  return { record: submission, payloads };
}

const slideId = (n: number) =>
  `00000000-0000-4000-8000-${(0x100 + n).toString(16).padStart(12, "0")}`;
const blockId = (n: number) => `00000000-0000-4000-9000-${n.toString(16).padStart(12, "0")}`;
const text = (length: number) => `Izmisljeno${"a".repeat(length - 10)}`;

/** A deck of about `paragraphs` × 2 kB built in one event, then a heading edited back and forth. */
function slidesRecord(paragraphs: number, segments: number, perSegment: number) {
  const slides = Math.ceil(paragraphs / 7);
  const setup: unknown[] = [
    {
      type: "blockSet",
      slideId: SLIDES_REVISION_ZERO_SLIDE_ID,
      index: 0,
      block: { type: "heading", id: blockId(0), slot: "title", text: "Naslov" },
    },
  ];
  for (let s = 0; s < slides; s += 1) {
    setup.push({ type: "slideAdd", slideId: slideId(s), layout: "titleContent", index: s + 1 });
    for (let k = 0; k < 7 && s * 7 + k < paragraphs; k += 1) {
      setup.push({
        type: "blockSet",
        slideId: slideId(s),
        index: k,
        block: { type: "paragraph", id: blockId(1 + s * 7 + k), slot: "body", text: text(2000) },
      });
    }
  }
  const target = { slideId: SLIDES_REVISION_ZERO_SLIDE_ID, blockId: blockId(0) };
  return record({
    replayer: slidesStepReplayer as unknown as Replayer,
    zero: slidesRevisionZeroDocument() as unknown as JcsJsonValue,
    format: SLIDE_STEP_FORMAT_V1,
    setup,
    there: [{ type: "textEdit", ...target, from: 0, to: 0, insert: "X" }],
    back: [
      {
        type: "textEdit",
        ...target,
        from: 0,
        to: 1,
        insert: "",
        removedSha256: slideTextSha256("X"),
      },
    ],
    segments,
    perSegment,
  });
}

/** A spreadsheet of `cells` (at most 1000, the grid of revision 0) cells of about 600 bytes built in one event, then a row inserted and removed. */
function sheetRecord(cells: number, segments: number, perSegment: number) {
  const id = sheetRevisionZeroDocument().sheets[0]!.id;
  const setup: unknown[] = [];
  for (let k = 0; k < cells; k += 1) {
    setup.push({
      type: "cellSet",
      sheetId: id,
      ref: `${"ABCDEFGHIJ"[k % 10]}${1 + Math.floor(k / 10)}`,
      value: text(600),
    });
  }
  return record({
    replayer: sheetStepReplayer as unknown as Replayer,
    zero: sheetRevisionZeroDocument() as unknown as JcsJsonValue,
    format: SHEET_STEP_FORMAT_V1,
    setup,
    there: [{ type: "rowInsert", sheetId: id, row: 1 }],
    back: [{ type: "rowRemove", sheetId: id, row: 1, removedSha256: sha256("{}") }],
    segments,
    perSegment,
  });
}

/** The longest the event loop went without running a timer while `work` ran. */
async function longestStall<T>(work: () => Promise<T>): Promise<{ result: T; stall: number }> {
  let last = performance.now();
  let stall = 0;
  const timer = setInterval(() => {
    const now = performance.now();
    stall = Math.max(stall, now - last);
    last = now;
  }, 5);
  try {
    const result = await work();
    stall = Math.max(stall, performance.now() - last);
    return { result, stall };
  } finally {
    clearInterval(timer);
  }
}

/** A clock that moves `step` ms each time it is read. */
function ticking(limitMs: number, step: number): SubmissionReplayBudget {
  let now = 0;
  return { limitMs, now: () => (now += step) };
}

describe("submission replay budget (F4S-REPLAY)", () => {
  it("a slides record within the budget is a match", async () => {
    const { record: submission, payloads } = await slidesRecord(10, 2, 20);
    const outcome = await reconstructSlidesSubmission({ payloads, keys }, submission);
    expect(outcome.status).toBe("match");
  });

  it("a slides record past the budget is unavailable, never a mismatch", async () => {
    const { record: submission, payloads } = await slidesRecord(10, 2, 20);
    const outcome = await reconstructSlidesSubmission(
      { payloads, keys, budget: ticking(10_000, 1_000) },
      submission,
    );
    expect(outcome).toEqual({
      status: "unavailable",
      stage: "verification",
      reason: REPLAY_BUDGET_EXCEEDED,
    });
  });

  it("a spreadsheet record within the budget is a match, past it unavailable", async () => {
    const { record: submission, payloads } = await sheetRecord(50, 2, 20);
    const within = await reconstructSheetSubmission({ payloads, keys }, submission);
    expect(within.outcome.status).toBe("match");
    const past = await reconstructSheetSubmission(
      { payloads, keys, budget: ticking(10_000, 1_000) },
      submission,
    );
    expect(past.outcome).toEqual({
      status: "unavailable",
      stage: "verification",
      reason: REPLAY_BUDGET_EXCEEDED,
    });
  });

  it("waiting for storage or for other requests spends none of the budget (IP-17)", async () => {
    const { record: submission, payloads } = await slidesRecord(10, 6, 20);
    // Each read of storage takes a minute of this clock, twice the budget.
    let now = 0;
    const slow: EvidencePayloadReader = {
      readImmutable: async (input) => {
        await new Promise((resolve) => setImmediate(resolve));
        now += 60_000;
        return payloads.readImmutable(input);
      },
    };
    // So does whatever else the process does between two events of the replay.
    const others = setInterval(() => (now += 60_000), 0);
    try {
      const outcome = await reconstructSlidesSubmission(
        { payloads: slow, keys, budget: { limitMs: 30_000, now: () => now } },
        submission,
      );
      expect(now).toBeGreaterThan(30_000 * 2 * submission.segments.length);
      expect(outcome.status).toBe("match");
    } finally {
      clearInterval(others);
    }
  });

  it("writing the document out counts as the replay's own work", async () => {
    // The clock moves only while the document is being written out: listing
    // the keys of the canonical form moves it, and only the writing does that.
    const { record: submission, payloads } = await slidesRecord(10, 2, 20);
    let now = 0;
    const original = slidesStepReplayer.toCanonical;
    const spy = vi.spyOn(slidesStepReplayer, "toCanonical").mockImplementation((document) => {
      return new Proxy(original(document) as Record<string, JcsJsonValue>, {
        ownKeys(target) {
          now += 1_000;
          return Reflect.ownKeys(target);
        },
      });
    });
    try {
      const outcome = await reconstructSlidesSubmission(
        { payloads, keys, budget: { limitMs: 10_000, now: () => now } },
        submission,
      );
      expect(outcome).toEqual({
        status: "unavailable",
        stage: "verification",
        reason: REPLAY_BUDGET_EXCEEDED,
      });
    } finally {
      spy.mockRestore();
    }
  });

  it("a large invented slides record stops at its budget instead of holding the server", async () => {
    // About 1 MiB of slides and 9000 events: without the budget, every event
    // writes out and hashes the whole deck, far beyond the bound below.
    const { record: submission, payloads } = await slidesRecord(500, 3, 3000);
    const started = performance.now();
    const { result: outcome, stall } = await longestStall(() =>
      reconstructSlidesSubmission(
        { payloads, keys, budget: { limitMs: 500, now: () => performance.now() } },
        submission,
      ),
    );
    const elapsed = performance.now() - started;
    // Other requests are served between events: no single stretch holds the loop.
    expect(stall).toBeLessThan(1_000);
    expect(outcome).toEqual({
      status: "unavailable",
      stage: "verification",
      reason: REPLAY_BUDGET_EXCEEDED,
    });
    expect(elapsed).toBeLessThan(5_000);
  }, 60_000);

  it("a large invented spreadsheet record stops at its budget instead of holding the server", async () => {
    const { record: submission, payloads } = await sheetRecord(1000, 3, 3000);
    const started = performance.now();
    const { result: outcome, stall } = await longestStall(() =>
      reconstructSheetSubmission(
        { payloads, keys, budget: { limitMs: 500, now: () => performance.now() } },
        submission,
      ),
    );
    const elapsed = performance.now() - started;
    expect(stall).toBeLessThan(1_000);
    expect(outcome.outcome).toEqual({
      status: "unavailable",
      stage: "verification",
      reason: REPLAY_BUDGET_EXCEEDED,
    });
    expect(elapsed).toBeLessThan(5_000);
  }, 60_000);
});
