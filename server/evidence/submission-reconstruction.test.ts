import { createHash, generateKeyPairSync, sign as nodeSign } from "node:crypto";

import { describe, expect, it } from "vitest";

import {
  createEditStepsV1Replayer,
  removedRangeSha256,
} from "../external/storage/edit-steps-v1-replayer.ts";
import {
  createEditStepsV1OnV2Replayer,
  createEditStepsV2Replayer,
  createEditStepsV3Replayer,
} from "../external/storage/edit-steps-v2-replayer.ts";
import type { EditStepsV2Document } from "../external/storage/edit-steps-v2-rules.ts";
import { createEditStepsV4Replayer } from "../external/storage/edit-steps-v4-replayer.ts";
import type { EditStepsV4Document } from "../external/storage/edit-steps-v4-rules.ts";
import type { EvidencePayloadReader } from "../application/ports/evidence-reconstruction.ts";
import {
  REVISION_ZERO_JCS,
  REVISION_ZERO_NODE_ID,
  REVISION_ZERO_V2_JCS,
  REVISION_ZERO_V3_JCS,
  REVISION_ZERO_V4_JCS,
} from "../domain/document/revision-zero.ts";
import {
  digestEvidenceReceiptPayloadV2,
  type EvidenceReceiptPayloadV2,
} from "../domain/forensics/evidence-receipt.ts";
import type { EvidenceDomainKey } from "../domain/forensics/evidence-receipt-verifier.ts";
import type { EvidenceStepReplayerV2 } from "../domain/forensics/evidence-replay-v2.ts";
import { canonicalizeJcs, type JcsJsonValue } from "../domain/forensics/jcs.ts";

import { decideSubmission } from "./submission-decision.ts";
import {
  reconstructSubmission,
  reconstructTextSubmission,
  type StoredEvidenceReceiptV2,
  type SubmissionRecord,
} from "./submission-reconstruction.ts";

// B-12 step 4b1: invented ids, synthetic text ("Odlomak A", "Odlomak B") and a
// key made for this test only. The steps are real ductus-edit-steps-v1 steps,
// replayed from the known-answer revision 0 by the server replayer.
const DOMAIN = "00000000-0000-4000-8000-0000000000d1";
const OTHER_DOMAIN = "00000000-0000-4000-8000-0000000000d2";
const AUTHOR = "00000000-0000-4000-8000-0000000000e1";
const replayer = createEditStepsV1Replayer();
const pair = generateKeyPairSync("ed25519");
const other = generateKeyPairSync("ed25519");
const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

function key(overrides: Partial<EvidenceDomainKey> = {}, keyPair = pair): EvidenceDomainKey {
  return {
    algorithm: "Ed25519",
    keyId: "test-key-1",
    keyVersion: "1",
    encoding: "spki-der",
    keyBase64Url: keyPair.publicKey.export({ type: "spki", format: "der" }).toString("base64url"),
    evidenceDomainId: DOMAIN,
    purpose: "receipt",
    validFrom: "2026-10-19T05:00:00.000Z",
    validTo: null,
    revokedAt: null,
    ...overrides,
  };
}

const replayerV2 = createEditStepsV2Replayer();
const replayerV3 = createEditStepsV3Replayer();

/** The replayer, revision 0 and step format of one document schema version (contract §9.2). */
type Engine = { replayer: EvidenceStepReplayerV2<unknown>; zero: string; format: string };
const V1: Engine = {
  replayer: replayer as EvidenceStepReplayerV2<unknown>,
  zero: REVISION_ZERO_JCS,
  format: "ductus-edit-steps-v1",
};
const V2: Engine = {
  replayer: replayerV2 as EvidenceStepReplayerV2<unknown>,
  zero: REVISION_ZERO_V2_JCS,
  format: "ductus-edit-steps-v2",
};

const hashOf = (document: unknown, engine = V1) =>
  sha256(canonicalizeJcs(engine.replayer.toCanonical(document)));

/** One event per segment: its steps applied to the document after the segment before. */
type Edit = (document: ReturnType<typeof replayer.load>) => unknown[];

const EDITS: Edit[] = [
  () => [
    {
      stepType: "replace",
      from: 1,
      to: 1,
      slice: { content: [{ type: "text", text: "Odlomak A" }] },
    },
  ],
  // Replaces "A" with "B": the removed range carries its hash (C12, positive).
  (document) => [
    {
      stepType: "replace",
      from: 9,
      to: 10,
      removedSha256: removedRangeSha256(document as never, 9, 10),
      slice: { content: [{ type: "text", text: "B" }] },
    },
  ],
];

type Built = {
  bytes: Map<string, Uint8Array>;
  record: SubmissionRecord;
  payloads: EvidencePayloadReader;
};

async function build(
  options: {
    gapAt?: number;
    edits?: Edit[];
    record?: (steps: unknown[]) => unknown[];
    engine?: Engine;
  } = {},
): Promise<Built> {
  const engine = options.engine ?? V1;
  const bytes = new Map<string, Uint8Array>();
  const segments: SubmissionRecord["segments"] = [];
  let document = engine.replayer.load(JSON.parse(engine.zero) as JcsJsonValue);
  let before = hashOf(document, engine);
  let predecessor: string | null = null;
  let previousReceiptId: string | null = null;
  let sequence = 0;
  for (const [i, edit] of (options.edits ?? EDITS).entries()) {
    sequence += options.gapAt === i ? 2 : 1;
    const steps = edit(document as never);
    const event = { sequence, source: "editor", steps, touchedNodeIds: [REVISION_ZERO_NODE_ID] };
    document = engine.replayer.apply(document, event as never);
    const after = hashOf(document, engine);
    const segment = canonicalizeJcs({
      evidenceSchema: "ductus-evidence-segment-v2",
      canonicalization: "RFC8785-JCS",
      hashAlgorithm: "sha256",
      documentId: "doc-1",
      sessionId: "session-1",
      segmentId: `segment-${i + 1}`,
      sequenceFrom: sequence,
      sequenceTo: sequence,
      observedStartedAt: "2026-10-19T06:00:00.000Z",
      observedEndedAt: "2026-10-19T06:00:00.000Z",
      initialDocumentHash: before,
      finalDocumentHash: after,
      predecessorSegmentHash: predecessor,
      events: [
        {
          ...event,
          steps: options.record?.(steps) ?? steps,
          beforeDocumentHash: before,
          afterDocumentHash: after,
        },
      ],
      captureContext: { editorModel: "prosemirror", transactionFormat: engine.format },
      evidenceProfileId: "standard-v1",
    });
    const segmentHash = sha256(segment);
    bytes.set(segmentHash, new TextEncoder().encode(segment));
    const payload: EvidenceReceiptPayloadV2 = {
      receiptSchema: "ductus-evidence-receipt-v2",
      receiptId: `00000000-0000-4000-8000-00000000000${i + 1}`,
      evidenceDomainId: DOMAIN,
      evidencePackageId: "pkg-1",
      documentId: "doc-1",
      revision: i + 1,
      clientTransactionId: `tx-${i + 1}`,
      principalId: AUTHOR,
      sessionId: "session-1",
      segmentId: `segment-${i + 1}`,
      segmentHash,
      predecessorSegmentHash: predecessor,
      previousReceiptId,
      evidenceSchema: "ductus-evidence-segment-v2",
      evidenceProfileId: "standard-v1",
      sequenceFrom: sequence,
      sequenceTo: sequence,
      eventCount: 1,
      payloadBytes: bytes.get(segmentHash)!.length,
      acceptedAt: "2026-10-19T06:00:00.000Z",
    };
    segments.push({ segmentHash, receipt: await stored(payload) });
    before = after;
    predecessor = segmentHash;
    previousReceiptId = payload.receiptId;
  }
  const record: SubmissionRecord = {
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
  return { bytes, record, payloads };
}

async function stored(
  payload: EvidenceReceiptPayloadV2,
  keyPair = pair,
): Promise<StoredEvidenceReceiptV2> {
  const digest = await digestEvidenceReceiptPayloadV2(payload);
  return {
    receiptPayload: canonicalizeJcs(payload),
    signature: {
      algorithm: "Ed25519",
      keyId: "test-key-1",
      keyVersion: "1",
      signatureEncoding: "raw",
      signatureBase64Url: nodeSign(
        null,
        Buffer.from(digest.signingInput),
        keyPair.privateKey,
      ).toString("base64url"),
    },
  };
}

/** The reconstruction under an explicit schema version, `undefined` included. */
const runAt = (built: Built, version: unknown, keys: EvidenceDomainKey[] = [key()]) =>
  reconstructSubmission(
    { payloads: built.payloads, replayers: { v1: replayer, v2: replayerV2, v3: replayerV3 }, keys },
    built.record,
    version,
  );
const run = (built: Built, keys: EvidenceDomainKey[] = [key()]) => runAt(built, 1, keys);

/** The last segment's receipt, rewritten and signed again under the test key. */
async function resign(
  built: Built,
  change: Partial<EvidenceReceiptPayloadV2>,
  index = built.record.segments.length - 1,
) {
  const receipt = built.record.segments[index]!.receipt!;
  const payload = {
    ...(JSON.parse(receipt.receiptPayload) as EvidenceReceiptPayloadV2),
    ...change,
  };
  built.record.segments[index] = {
    ...built.record.segments[index]!,
    receipt: await stored(payload),
  };
}

describe("reconstruction of a submission over receipts v2 (B-12 step 4b1)", () => {
  it("matches the requested revision from revision 0, a removed range with its hash included (C1, C12)", async () => {
    const built = await build();
    const outcome = await run(built);
    expect(outcome).toEqual({
      status: "match",
      head: built.record.head,
      documentSha256: built.record.contentHash,
    });
    expect(decideSubmission(outcome)).toMatchObject({
      decision: "submit",
      artifactSha256: built.record.contentHash,
    });
  });

  it("matches a record cut at an earlier revision against that revision's hash (B4)", async () => {
    const whole = await build();
    const cut = await build({ edits: EDITS.slice(0, 1) });
    expect(cut.record.segments[0]).toEqual(whole.record.segments[0]);
    expect(await run(cut)).toMatchObject({
      status: "match",
      documentSha256: cut.record.contentHash,
    });
  });

  it("never matches a target other than the requested revision's hash (C14, B2)", async () => {
    const built = await build();
    built.record.contentHash = sha256("Odlomak X");
    const outcome = await run(built);
    expect(outcome).toEqual({ status: "mismatch", reason: "target_mismatch", index: null });
    expect(decideSubmission(outcome)).toEqual({ decision: "blocked", reason: "record_mismatch" });
  });

  it("never matches a target hash of another form, even of the same value", async () => {
    const built = await build();
    built.record.contentHash = built.record.contentHash.toUpperCase();
    expect(await run(built)).toEqual({ status: "mismatch", reason: "invalid_target", index: null });
  });

  it("blocks a removed range recorded with a wrong hash (C12, negative)", async () => {
    // The document hashes are those of the real edit; only the recorded hash is wrong.
    const built = await build({
      record: (steps) =>
        steps.map((step) =>
          "removedSha256" in (step as object)
            ? { ...(step as object), removedSha256: "0".repeat(64) }
            : step,
        ),
    });
    const outcome = await run(built);
    expect(outcome).toEqual({ status: "mismatch", reason: "step_failed", index: 1 });
    expect(decideSubmission(outcome)).toEqual({ decision: "blocked", reason: "record_mismatch" });
  });
  it("blocks a break the server did not record (C5)", async () => {
    const built = await build({ gapAt: 1 });
    const outcome = await run(built);
    expect(outcome).toMatchObject({ status: "discontinuity" });
    expect(decideSubmission(outcome)).toEqual({
      decision: "blocked",
      reason: "record_discontinuous",
    });
  });

  it("blocks a segment whose acceptance has no signature and says so (P3, C9)", async () => {
    const built = await build();
    built.record.segments[1] = { ...built.record.segments[1]!, receipt: null };
    const outcome = await run(built);
    expect(outcome).toEqual({ status: "mismatch", reason: "receipt_missing", index: 1 });
    expect(decideSubmission(outcome)).toEqual({ decision: "blocked", reason: "segment_unsigned" });
  });

  it("blocks a signature changed by one character (C9)", async () => {
    const built = await build();
    const receipt = built.record.segments[0]!.receipt!;
    const signature = receipt.signature as { signatureBase64Url: string };
    // A character in the low bytes of S: still a well-formed signature, of other bytes.
    const at = 50;
    const s = signature.signatureBase64Url;
    const flipped = s.slice(0, at) + (s[at] === "A" ? "B" : "A") + s.slice(at + 1);
    built.record.segments[0] = {
      ...built.record.segments[0]!,
      receipt: { ...receipt, signature: { ...signature, signatureBase64Url: flipped } },
    };
    expect(await run(built)).toEqual({
      status: "mismatch",
      reason: "receipt_signature_invalid",
      index: 0,
    });
  });

  it("blocks changed stored bytes (C8)", async () => {
    const built = await build();
    const first = built.record.segments[0]!;
    const text = new TextDecoder()
      .decode(built.bytes.get(first.segmentHash))
      .replace("Odlomak A", "Odlomak C");
    built.bytes.set(first.segmentHash, new TextEncoder().encode(text));
    const outcome = await run(built);
    expect(outcome.status).toBe("mismatch");
    expect(decideSubmission(outcome)).toEqual({ decision: "blocked", reason: "record_mismatch" });
  });

  it.each<[string, (built: Built) => Promise<void> | void]>([
    [
      "another author",
      (built) => resign(built, { principalId: "00000000-0000-4000-8000-0000000000e2" }),
    ],
    ["another package", (built) => resign(built, { evidencePackageId: "pkg-2" })],
    ["another document", (built) => resign(built, { documentId: "doc-2" })],
    ["another domain", (built) => resign(built, { evidenceDomainId: OTHER_DOMAIN })],
    ["a broken receipt chain", (built) => resign(built, { previousReceiptId: null })],
    ["a revision above the request's", (built) => resign(built, { revision: 3 })],
    ["a last revision below the request's", (built) => resign(built, { revision: 1 })],
    ["revisions going back", (built) => resign(built, { revision: 3 }, 0)],
    [
      "receipt text that is not its own JCS form",
      (built) => {
        const receipt = built.record.segments[0]!.receipt!;
        built.record.segments[0] = {
          ...built.record.segments[0]!,
          receipt: { ...receipt, receiptPayload: ` ${receipt.receiptPayload}` },
        };
      },
    ],
    [
      "a receipt of another form",
      (built) => {
        built.record.segments[0] = {
          ...built.record.segments[0]!,
          receipt: { payload: {} } as never,
        };
      },
    ],
  ])("blocks a receipt with %s (C10, C11, F1)", async (_name, change) => {
    const built = await build();
    await change(built);
    const outcome = await run(built);
    expect(outcome).toMatchObject({ status: "mismatch", reason: "receipt_mismatch" });
    expect(decideSubmission(outcome)).toEqual({ decision: "blocked", reason: "record_mismatch" });
  });

  it.each<[string, EvidenceDomainKey[]]>([
    ["no key in the registry", []],
    ["a revoked key", [key({ revokedAt: "2026-10-19T07:00:00.123Z" })]],
    ["a retired key past the acceptance", [key({ validTo: "2026-10-19T06:00:00.000Z" })]],
    ["a key of another domain", [key({ evidenceDomainId: OTHER_DOMAIN })]],
    ["a key of another purpose", [key({ purpose: "checkpoint" })]],
  ])("asks for a retry, never a verdict, with %s", async (_name, keys) => {
    const outcome = await run(await build(), keys);
    expect(outcome).toMatchObject({ status: "unavailable", stage: "verification" });
    expect(decideSubmission(outcome)).toEqual({ decision: "retry", stage: "verification" });
  });

  it("blocks a receipt signed by a key other than the registered one", async () => {
    const built = await build();
    const receipt = built.record.segments[1]!.receipt!;
    built.record.segments[1] = {
      ...built.record.segments[1]!,
      receipt: await stored(JSON.parse(receipt.receiptPayload) as EvidenceReceiptPayloadV2, other),
    };
    expect(await run(built)).toEqual({
      status: "mismatch",
      reason: "receipt_signature_invalid",
      index: 1,
    });
  });

  it("3-R07: an earlier match does not survive an outage or replace a new verification", async () => {
    const built = await build();
    const available = built.payloads;
    expect(decideSubmission(await run(built)).decision).toBe("submit");
    built.payloads = { readImmutable: async () => ({ status: "unavailable", reason: "timeout" }) };
    expect(decideSubmission(await run(built))).toEqual({ decision: "retry", stage: "storage" });
    built.payloads = available;
    expect(decideSubmission(await run(built, []))).toEqual({
      decision: "retry",
      stage: "verification",
    });
    expect(decideSubmission(await run(built))).toMatchObject({
      decision: "submit",
      artifactSha256: built.record.contentHash,
    });
  });

  it("asks for a retry when the storage does not answer (C18)", async () => {
    const built = await build();
    built.payloads = { readImmutable: async () => ({ status: "unavailable", reason: "timeout" }) };
    expect(decideSubmission(await run(built))).toEqual({ decision: "retry", stage: "storage" });
  });
});

// DAN-619 (d), contract §9.2, classes D8 to D11: the replayer and revision 0
// follow the document's schema version. Invented source and text only.
const SOURCE = {
  id: "00000000-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  type: "book",
  authors: [{ kind: "person", family: "Prezime", given: "Ime" }],
  year: 2020,
  title: "Izvor 1",
  place: "Mjesto",
  publisher: "Nakladnik",
};
const EDITS_V2: Edit[] = [
  () => [{ stepType: "sourceSet", source: SOURCE }],
  () => [
    {
      stepType: "replace",
      from: 1,
      to: 1,
      slice: {
        content: [
          { type: "text", text: "Odlomak A " },
          { type: "citation", sourceId: SOURCE.id, locator: "str. 12" },
        ],
      },
    },
  ],
];
const buildV2 = () => build({ engine: V2, edits: EDITS_V2 });

describe("reconstruction by document schema version (DAN-619, contract §9.2)", () => {
  it("replays a v1 record from v1 revision 0 under version 1, as before (D8)", async () => {
    const built = await build();
    expect(await runAt(built, 1)).toMatchObject({
      status: "match",
      documentSha256: built.record.contentHash,
    });
  });

  it("loads v2 revision 0 into the v2 replayer under version 2, and v1 revision 0 into the v1 replayer under 1 (D9)", async () => {
    const built = await build();
    const loaded: [string, unknown][] = [];
    const spy = <T>(name: string, inner: EvidenceStepReplayerV2<T>): EvidenceStepReplayerV2<T> => ({
      ...inner,
      load: (document) => {
        loaded.push([name, document]);
        return inner.load(document);
      },
    });
    const replayers = {
      v1: spy("v1", replayer),
      v2: spy("v2", replayerV2),
      v3: spy("v3", replayerV3),
    };
    await reconstructSubmission(
      { payloads: built.payloads, replayers, keys: [key()] },
      built.record,
      2,
    );
    expect(loaded.length).toBeGreaterThan(0);
    expect(
      loaded.every(
        ([name, document]) => name === "v2" && canonicalizeJcs(document) === REVISION_ZERO_V2_JCS,
      ),
    ).toBe(true);
    loaded.length = 0;
    await reconstructSubmission(
      { payloads: built.payloads, replayers, keys: [key()] },
      built.record,
      1,
    );
    expect(loaded.length).toBeGreaterThan(0);
    expect(
      loaded.every(
        ([name, document]) => name === "v1" && canonicalizeJcs(document) === REVISION_ZERO_JCS,
      ),
    ).toBe(true);
    // SRV-7A (contract document-schema-v3 §8): version 3 takes the v3 pair.
    loaded.length = 0;
    await reconstructSubmission(
      { payloads: built.payloads, replayers, keys: [key()] },
      built.record,
      3,
    );
    expect(loaded.length).toBeGreaterThan(0);
    expect(
      loaded.every(
        ([name, document]) => name === "v3" && canonicalizeJcs(document) === REVISION_ZERO_V3_JCS,
      ),
    ).toBe(true);
  });

  // Until DB step 1 the segment validator takes only `ductus-edit-steps-v1`
  // (contract §5.4), so a v2 record is refused there under either version:
  // never a match. The successful v2 submission is DB step 2's integration test.
  it.each<
    [
      string,
      () => Promise<Built>,
      number,
      { status: string; reason?: string; index?: number | null },
    ]
  >([
    [
      "a v2 record under version 2",
      buildV2,
      2,
      { status: "mismatch", reason: "invalid_segment", index: 0 },
    ],
    [
      "a v2 record under version 1",
      buildV2,
      1,
      { status: "mismatch", reason: "invalid_segment", index: 0 },
    ],
  ])("never matches %s before DB step 1 (D10)", async (_name, make, version, expected) => {
    const outcome = await runAt(await make(), version);
    expect(outcome).toEqual(expected);
    expect(decideSubmission(outcome)).toEqual({ decision: "blocked", reason: "record_mismatch" });
  });

  it("never matches a v1 record under version 2: it does not start at v2 revision 0 (D10)", async () => {
    const outcome = await runAt(await build(), 2);
    expect(outcome).toMatchObject({
      status: "discontinuity",
      discontinuity: { index: 0, documentHashBreak: true },
    });
    expect(decideSubmission(outcome)).toEqual({
      decision: "blocked",
      reason: "record_discontinuous",
    });
  });

  it.each<[string, unknown]>([
    ["0", 0],
    ["4", 4],
    ['"1"', "1"],
    ['"3"', "3"],
    ['"2"', "2"],
    ["null", null],
    ["undefined", undefined],
    ["1.5", 1.5],
    ["NaN", Number.NaN],
  ])(
    "asks for a retry with a closed code, reading no payload, for version %s (D11)",
    async (_name, version) => {
      const built = await build();
      let reads = 0;
      built.payloads = {
        readImmutable: async () => {
          reads += 1;
          return { status: "unavailable", reason: "timeout" };
        },
      };
      const outcome = await runAt(built, version);
      expect(outcome).toEqual({
        status: "unavailable",
        stage: "verification",
        reason: "document_version_unknown",
      });
      expect(reads).toBe(0);
      expect(decideSubmission(outcome)).toEqual({ decision: "retry", stage: "verification" });
    },
  );
});

// SRV-33C: a work of document v2 records its steps in ductus-edit-steps-v1
// (v4 §9 t. 9, FORMAT_OF_WORK). The reconstruction takes the version from the
// revision 0 the record starts at and reads the recorded v1 steps over
// document v2. Invented text only ("Odlomak A", "Odlomak B").
const replayerV1OnV2 = createEditStepsV1OnV2Replayer();
const V1_ON_V2: Engine = {
  replayer: replayerV1OnV2 as EvidenceStepReplayerV2<unknown>,
  zero: REVISION_ZERO_V2_JCS,
  format: "ductus-edit-steps-v1",
};
const EDITS_V1_ON_V2: Edit[] = [
  EDITS[0]!,
  (state) => [
    {
      stepType: "replace",
      from: 9,
      to: 10,
      removedSha256: removedRangeSha256((state as unknown as EditStepsV2Document).doc, 9, 10),
      slice: { content: [{ type: "text", text: "B" }] },
    },
  ],
];
const buildV1OnV2 = (engine: Partial<Engine> = {}) =>
  build({ engine: { ...V1_ON_V2, ...engine }, edits: EDITS_V1_ON_V2 });
const textReplayers = { v1: replayer, v2: replayerV1OnV2, v3: replayerV3 };
const runText = (built: Built, keys: EvidenceDomainKey[] = [key()]) =>
  reconstructTextSubmission(
    { payloads: built.payloads, replayers: textReplayers, keys },
    built.record,
  );

describe("reconstruction of a work of document v2 recorded in ductus-edit-steps-v1 (SRV-33C)", () => {
  it("matches the requested revision from v2 revision 0, a removed range with its hash included", async () => {
    const built = await buildV1OnV2();
    const outcome = await runText(built);
    expect(outcome).toEqual({
      status: "match",
      head: built.record.head,
      documentSha256: built.record.contentHash,
    });
    expect(decideSubmission(outcome)).toMatchObject({ decision: "submit" });
  });

  it("was a discontinuity under the version assumed for every work, and is refused by the v2 step reader", async () => {
    // What the route did before SRV-33C: version 1, so revision 0 of v1.
    expect(await runAt(await buildV1OnV2(), 1)).toMatchObject({
      status: "discontinuity",
      discontinuity: { index: 0, documentHashBreak: true },
    });
    // And by the document version alone: the v2 reader takes no v1 segment.
    const byVersion = await reconstructSubmission(
      {
        payloads: (await buildV1OnV2()).payloads,
        replayers: { v1: replayer, v2: replayerV2, v3: replayerV3 },
        keys: [key()],
      },
      (await buildV1OnV2()).record,
      2,
    );
    expect(byVersion).toEqual({ status: "mismatch", reason: "unsupported_format", index: 0 });
  });

  it("reads the version from the record under version 2 as well (reconstructSubmission)", async () => {
    const built = await buildV1OnV2();
    expect(
      await reconstructSubmission(
        { payloads: built.payloads, replayers: textReplayers, keys: [key()] },
        built.record,
        2,
      ),
    ).toMatchObject({ status: "match", documentSha256: built.record.contentHash });
  });

  it.each<[string, string, string]>([
    // A format a segment may name, but not the one a v2 work takes: the replay refuses it.
    ["ductus-edit-steps-v3", "ductus-edit-steps-v3", "unsupported_format"],
    // KR-V4-SRV: the segment validator reads v4 now; the v2 work's replay refuses it.
    ["ductus-edit-steps-v4", "ductus-edit-steps-v4", "unsupported_format"],
    // Formats whose steps the segment validator already refuses here.
    ["ductus-edit-steps-v2", "ductus-edit-steps-v2", "invalid_segment"],
    ["an unknown format", "ductus-edit-steps-v9", "invalid_segment"],
  ])(
    "never matches a work of document v2 recorded in %s: a format the work does not take",
    async (_name, format, reason) => {
      const outcome = await runText(await buildV1OnV2({ format }));
      expect(outcome).toEqual({ status: "mismatch", reason, index: 0 });
      expect(decideSubmission(outcome)).toMatchObject({ decision: "blocked" });
    },
  );

  it("refuses a source step recorded in ductus-edit-steps-v1 over document v2", async () => {
    const built = await build({
      engine: V1_ON_V2,
      edits: EDITS_V1_ON_V2,
      record: (steps) =>
        (steps as { from?: number }[])[0]?.from === 1
          ? [
              {
                stepType: "sourceSet",
                source: { id: "00000000-0000-4000-8000-0000000000f1", type: "book" },
              },
            ]
          : steps,
    });
    const outcome = await runText(built);
    expect(outcome).toEqual({ status: "mismatch", reason: "invalid_segment", index: 0 });
    expect(decideSubmission(outcome)).toMatchObject({ decision: "blocked" });
  });

  it("keeps a v1 work on revision 0 of v1 and the v1 reader, as before", async () => {
    const built = await build();
    expect(await runText(built)).toEqual({
      status: "match",
      head: built.record.head,
      documentSha256: built.record.contentHash,
    });
  });

  it("keeps a v3 work on revision 0 of v3 and the v3 reader", async () => {
    const built = await build({
      engine: {
        replayer: replayerV3 as never,
        zero: REVISION_ZERO_V3_JCS,
        format: "ductus-edit-steps-v3",
      },
      edits: [EDITS[0]!],
    });
    expect(await runText(built)).toMatchObject({
      status: "match",
      documentSha256: built.record.contentHash,
    });
  });

  it("keeps the v1 path for a first segment that does not verify, and refuses the record", async () => {
    const built = await buildV1OnV2();
    built.bytes.set(built.record.segments[0]!.segmentHash, new TextEncoder().encode("{}"));
    const outcome = await runText(built);
    expect(outcome.status).toBe("mismatch");
    expect(decideSubmission(outcome).decision).toBe("blocked");
  });

  it("reads the first segment once and reports an outage of it as a retry, never a verdict", async () => {
    const built = await buildV1OnV2();
    const first = built.record.segments[0]!.segmentHash;
    let reads = 0;
    const inner = built.payloads;
    built.payloads = {
      readImmutable: async (input) => {
        if (input.segmentHash !== first) return inner.readImmutable(input);
        reads += 1;
        return { status: "unavailable", reason: "timeout" };
      },
    };
    const outcome = await runText(built);
    expect(outcome).toEqual({ status: "unavailable", stage: "storage", reason: "timeout" });
    expect(reads).toBe(1);
    expect(decideSubmission(outcome)).toMatchObject({ decision: "retry" });

    reads = 0;
    built.payloads = {
      readImmutable: async (input) => {
        if (input.segmentHash !== first) return inner.readImmutable(input);
        reads += 1;
        throw new Error("storage down");
      },
    };
    expect(await runText(built)).toMatchObject({ status: "unavailable", stage: "storage" });
    expect(reads).toBe(1);
  });

  it("reconstructs a v2 work whose first read succeeds from exactly the bytes read once", async () => {
    const built = await buildV1OnV2();
    const counts = new Map<string, number>();
    const inner = built.payloads;
    built.payloads = {
      readImmutable: async (input) => {
        counts.set(input.segmentHash, (counts.get(input.segmentHash) ?? 0) + 1);
        return inner.readImmutable(input);
      },
    };
    expect(await runText(built)).toMatchObject({ status: "match" });
    expect([...counts.values()].every((n) => n === 1)).toBe(true);
  });

  it("has no segment to read for an empty record", async () => {
    const built = await buildV1OnV2();
    let reads = 0;
    built.payloads = {
      readImmutable: async () => {
        reads += 1;
        return { status: "not_found" };
      },
    };
    built.record.segments = [];
    const outcome = await runText(built);
    expect(outcome.status).not.toBe("match");
    expect(reads).toBe(0);
  });
});

describe("reconstruction of a work of document v4 (KR-V4-SRV, v4 §11)", () => {
  const replayerV4 = createEditStepsV4Replayer();
  const V4: Engine = {
    replayer: replayerV4 as EvidenceStepReplayerV2<unknown>,
    zero: REVISION_ZERO_V4_JCS,
    format: "ductus-edit-steps-v4",
  };
  const EDITS_V4: Edit[] = [
    () => [
      {
        stepType: "replace",
        from: 1,
        to: 1,
        slice: {
          content: [
            { type: "text", text: "Odlomak A", marks: [{ type: "lang", attrs: { lang: "en" } }] },
          ],
        },
      },
    ],
    (document) => [
      {
        stepType: "replace",
        from: 9,
        to: 10,
        removedSha256: removedRangeSha256((document as unknown as EditStepsV4Document).doc, 9, 10),
        slice: { content: [{ type: "text", text: "B" }] },
      },
      { stepType: "coverSet", cover: { place: "Izmišljeno Mjesto" } },
    ],
  ];
  const withV4 = { ...textReplayers, v4: replayerV4 };
  const run = (built: Built, replayers: typeof textReplayers = withV4) =>
    reconstructTextSubmission({ payloads: built.payloads, replayers, keys: [key()] }, built.record);

  it("matches the requested revision from the v4 revision 0 with the v4 reader", async () => {
    const built = await build({ engine: V4, edits: EDITS_V4 });
    expect(await run(built)).toEqual({
      status: "match",
      head: built.record.head,
      documentSha256: built.record.contentHash,
    });
  });

  it("is unavailable, never a verdict, for a caller without the v4 reader", async () => {
    const built = await build({ engine: V4, edits: EDITS_V4 });
    expect(await run(built, textReplayers)).toEqual({
      status: "unavailable",
      stage: "verification",
      reason: "document_version_unknown",
    });
  });

  it("never matches a v4 work whose steps were recorded in another format", async () => {
    const built = await build({
      engine: { ...V4, format: "ductus-edit-steps-v3" },
      edits: [EDITS[0]!],
    });
    const outcome = await run(built);
    expect(outcome).toEqual({ status: "mismatch", reason: "unsupported_format", index: 0 });
    expect(decideSubmission(outcome)).toMatchObject({ decision: "blocked" });
  });
});
