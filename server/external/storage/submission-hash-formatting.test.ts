// @vitest-environment node
import { createPrivateKey, createPublicKey, sign } from "node:crypto";

import { Transform } from "@tiptap/pm/transform";
import { describe, expect, it } from "vitest";

import {
  canonicalizeJcs,
  digestCanonicalDocumentV2,
  digestSubmissionReceiptPayloadV2,
  digestSubmissionReceiptPayloadV3,
  replayEvidenceSegmentsV2,
  textBlocksOf,
  validateVersionedDocument,
  verifySignedSubmissionReceiptV2,
  verifySignedSubmissionReceiptV3,
  verifyVersionedDocumentSnapshot,
  type EvidenceEventV2,
  type EvidenceSegmentV2,
  type EvidenceStepReplayerV2,
  type JcsJsonValue,
  type SubmissionReceiptPayloadV2,
  type SubmissionReceiptPayloadV3,
} from "../../domain/index.ts";

import { createEditStepsV1Replayer, removedRangeSha256 } from "./edit-steps-v1-replayer.ts";
import { createEditStepsV4Replayer } from "./edit-steps-v4-replayer.ts";
import { editStepJsonV4 } from "./edit-steps-v4-rules.ts";

/**
 * PREDAJA-OTISAK-TEST: the content hash of a revision, which the submission
 * request pins (`evidence.submission_request.content_hash`), `record_submission`
 * compares with the artifact and the receipt signs as `artifactSha256`, is the
 * SHA-256 of the whole canonical document (JCS, BACKEND 4.13 t. 3.4), its
 * formatting included, never of the bare text. The same word with another mark
 * or another heading level is another hash, so a receipt holds for its exact
 * revision only. Synthetic only: invented ids and filler text.
 */

const P = "aaaaaaaa-0000-4000-8000-0000000000a1";
const H = "aaaaaaaa-0000-4000-8000-0000000000a2";

type Mark = "bold" | "italic";
const text = (value: string, marks: Mark[] = []) => ({ type: "text", text: value, marks });

/** One heading and one paragraph with the same word, of schema 1 or 4. */
function documentOf(
  schemaVersion: 1 | 4,
  { level = 1, marks = [] as Mark[] }: { level?: number; marks?: Mark[] } = {},
): JcsJsonValue {
  const nodes = [
    { type: "heading", id: H, level, children: [text("Uvod")] },
    { type: "paragraph", id: P, children: [text("Uvod", marks)] },
  ];
  return schemaVersion === 1 ? { schemaVersion, nodes } : { schemaVersion, nodes, sources: [] };
}

/** The hash the commit takes as the revision's: of the exact JCS bytes (snapshot.ts). */
async function revisionHash(document: JcsJsonValue): Promise<string> {
  const verified = await verifyVersionedDocumentSnapshot(
    new TextEncoder().encode(canonicalizeJcs(document)),
  );
  if (!verified.ok) throw new Error(`snapshot refused: ${verified.reason}`);
  return verified.sha256;
}

/** The bare text a reader sees, the blocks without their formatting. */
function bareText(document: JcsJsonValue): string[] {
  const valid = validateVersionedDocument(document);
  if (!valid.ok) throw new Error("invalid document");
  const doc = valid.doc;
  const blocks =
    doc.schemaVersion === 1
      ? textBlocksOf(doc)
      : textBlocksOf(
          doc as never,
          {
            style: "fpzg-author-date",
            orphanMark: "[?]",
            viaJoiner: ", ",
          } as never,
        );
  return blocks.map((block) => block.text);
}

describe.each([1, 4] as const)("revision hash of document v%i covers formatting", (version) => {
  const plain = documentOf(version);
  const variants: [string, JcsJsonValue][] = [
    ["bold on the word", documentOf(version, { marks: ["bold"] })],
    ["italic on the word", documentOf(version, { marks: ["italic"] })],
    ["another heading level", documentOf(version, { level: 2 })],
  ];

  it.each(variants)("%s: the same bare text, another hash", async (_name, changed) => {
    expect(bareText(changed)).toEqual(bareText(plain));
    expect(bareText(plain)).toEqual(["Uvod", "Uvod"]);
    const [a, b] = [await revisionHash(plain), await revisionHash(changed)];
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(b).not.toBe(a);
    // The replay digest the commit and the reconstruction compare is the same hash.
    expect((await digestCanonicalDocumentV2(changed)).sha256).toBe(b);
    expect((await digestCanonicalDocumentV2(plain)).sha256).toBe(a);
  });

  it("every variant has its own hash", async () => {
    const hashes = await Promise.all([plain, ...variants.map(([, d]) => d)].map(revisionHash));
    expect(new Set(hashes).size).toBe(hashes.length);
  });
});

// --- The steps of a commit: formatting alone moves the final hash ------------

type Built = { steps: unknown[]; tr: Transform };

function segmentOf<TDocument>(
  replayer: EvidenceStepReplayerV2<TDocument>,
  transactionFormat: string,
) {
  return async (
    initial: JcsJsonValue,
    steps: unknown[],
    claimedFinal?: string,
  ): Promise<EvidenceSegmentV2> => {
    const start = replayer.load(initial);
    const initialHash = (await digestCanonicalDocumentV2(replayer.toCanonical(start))).sha256;
    const event = {
      sequence: 1,
      source: "editor",
      steps,
      beforeDocumentHash: initialHash,
      afterDocumentHash: "0".repeat(64),
    } as unknown as EvidenceEventV2;
    const after = replayer.apply(start, event);
    const afterHash = (await digestCanonicalDocumentV2(replayer.toCanonical(after))).sha256;
    return {
      initialDocumentHash: initialHash,
      finalDocumentHash: claimedFinal ?? afterHash,
      events: [{ ...event, afterDocumentHash: claimedFinal ?? afterHash }],
      captureContext: { editorModel: "prosemirror", transactionFormat },
    } as unknown as EvidenceSegmentV2;
  };
}

function record(tr: Transform, json: (step: unknown) => unknown = (s) => s): unknown[] {
  return tr.steps.map((step, i) => {
    const out = json(step.toJSON()) as Record<string, unknown>;
    const [from, to] = [out.from as number, out.to as number];
    if (out.stepType === "replace" && to > from && out.structure !== true) {
      out.removedSha256 = removedRangeSha256(tr.docs[i]!, from, to);
    }
    return JSON.parse(JSON.stringify(out)) as unknown;
  });
}

const cases = [
  {
    version: 1 as const,
    format: "ductus-edit-steps-v1",
    replayer: createEditStepsV1Replayer() as EvidenceStepReplayerV2<unknown>,
    json: (s: unknown) => s,
  },
  {
    version: 4 as const,
    format: "ductus-edit-steps-v4",
    replayer: createEditStepsV4Replayer() as unknown as EvidenceStepReplayerV2<unknown>,
    json: editStepJsonV4 as (s: unknown) => unknown,
  },
];

describe.each(cases)("a commit of format v$version", ({ version, format, replayer, json }) => {
  const segment = segmentOf(replayer, format);
  const plain = documentOf(version);
  // Positions: heading "Uvod" is 1..5, the paragraph's "Uvod" is 7..11.
  const docOf = (initial: JcsJsonValue) => {
    const loaded = replayer.load(initial) as unknown;
    return (loaded as { doc?: unknown }).doc ?? loaded;
  };
  const build = (edit: (tr: Transform) => void): Built => {
    const tr = new Transform(docOf(plain) as never);
    edit(tr);
    return { steps: record(tr, json), tr };
  };
  const bold = () => build((tr) => tr.addMark(7, 11, tr.doc.type.schema.marks.bold!.create()));
  // The editor writes a change of a block's attributes as `replaceAround`
  // (edit-step.ts), never as an `attr` step, which carries only `nodeId`.
  const level = () =>
    build((tr) =>
      tr.setBlockType(1, 5, tr.doc.type.schema.nodes.heading!, { level: 2, nodeId: H }),
    );

  it.each([
    ["adding bold", bold, documentOf(version, { marks: ["bold"] })],
    ["changing the heading level", level, documentOf(version, { level: 2 })],
  ])(
    "%s ends in the formatted document's hash, not the plain one",
    async (_name, make, expected) => {
      const { steps } = make();
      const good = await segment(plain, steps);
      const result = await replayEvidenceSegmentsV2(plain, [good], replayer);
      expect(result).toMatchObject({ ok: true, documentSha256: await revisionHash(expected) });
      expect(good.finalDocumentHash).toBe(await revisionHash(expected));
      expect(good.finalDocumentHash).not.toBe(await revisionHash(plain));
    },
  );

  it.each([
    ["bold", bold],
    ["a heading level", level],
  ])(
    "a segment that adds %s but claims the plain text's hash does not replay to it",
    async (_name, make) => {
      const plainHash = await revisionHash(plain);
      const forged = await segment(plain, make().steps, plainHash);
      const result = await replayEvidenceSegmentsV2(plain, [forged], replayer);
      // service.ts (F4S-08) accepts only `replay.documentSha256 === finalDocumentHash`.
      const matches = result.ok && result.documentSha256 === forged.finalDocumentHash;
      expect(matches).toBe(false);
    },
  );
});

// --- The receipt holds for the exact revision only ---------------------------

// Public RFC 8032 test vector 1 seed, never a deployed signing key.
const privateKey = createPrivateKey({
  key: Buffer.from(
    "302e020100300506032b6570042204209d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60",
    "hex",
  ),
  type: "pkcs8",
  format: "der",
});
const DOMAIN = "d21fe0a3-103c-42e5-a29e-c102f9030af5";
const key = {
  algorithm: "Ed25519" as const,
  keyId: "synthetic-test-key",
  keyVersion: "1",
  encoding: "spki-der" as const,
  keyBase64Url: createPublicKey(privateKey)
    .export({ format: "der", type: "spki" })
    .toString("base64url"),
  evidenceDomainId: DOMAIN,
  purpose: "receipt" as const,
  validFrom: "2026-11-02T10:59:00.000Z",
  validTo: "2026-11-02T11:00:00.000Z",
  revokedAt: null,
};

function basePayload(artifactSha256: string, revision: number) {
  return {
    afterDeadline: false,
    artifactSha256,
    assignmentId: "3b7e2f4a-9c1d-4e8b-a5f6-0d2c4b6a8e91",
    assignmentVersion: 1,
    documentId: "doc-1",
    dueAt: "2026-11-02T11:00:00.000000Z",
    evidenceDomainId: DOMAIN,
    evidenceHeadSegmentHash: "a".repeat(64),
    evidencePackageId: "evidence-1",
    evidenceRecord: "continuous",
    principalId: "72cd1705-85fc-4754-a382-c2500d038368",
    requestedAt: "2026-11-02T10:58:00.123456Z",
    revision,
    signedAt: "2026-11-02T10:59:00.654321Z",
    submissionId: "c4a1e9d2-7b3f-4a65-8e0c-1f2d3b4c5a69",
  };
}

const receiptFormats = [
  {
    name: "v2",
    payload: (hash: string, revision: number) =>
      ({
        ...basePayload(hash, revision),
        receiptSchema: "ductus-submission-receipt-v2",
      }) as SubmissionReceiptPayloadV2,
    digest: (p: unknown) => digestSubmissionReceiptPayloadV2(p as SubmissionReceiptPayloadV2),
    verify: verifySignedSubmissionReceiptV2,
  },
  {
    name: "v3",
    payload: (hash: string, revision: number) =>
      ({
        ...basePayload(hash, revision),
        receiptSchema: "ductus-submission-receipt-v3",
        declarationSha256: null,
      }) as SubmissionReceiptPayloadV3,
    digest: (p: unknown) => digestSubmissionReceiptPayloadV3(p as SubmissionReceiptPayloadV3),
    verify: verifySignedSubmissionReceiptV3,
  },
];

describe.each(receiptFormats)("submission receipt $name", ({ payload, digest, verify }) => {
  async function issued(hash: string, revision: number) {
    const p = payload(hash, revision);
    const d = await digest(p);
    return {
      payload: p,
      payloadDigestSha256: d.sha256,
      signature: {
        algorithm: "Ed25519" as const,
        keyId: key.keyId,
        keyVersion: key.keyVersion,
        signatureEncoding: "raw" as const,
        signatureBase64Url: sign(null, d.signingInput, privateKey).toString("base64url"),
      },
    };
  }
  const expectation = (hash: string, revision: number) => {
    const { receiptSchema: unusedSchema, signedAt: unusedTime, ...rest } = payload(hash, revision);
    void unusedSchema;
    void unusedTime;
    return rest;
  };

  it("verifies for the bold revision it was issued for and for no other", async () => {
    const plainHash = await revisionHash(documentOf(1));
    const boldHash = await revisionHash(documentOf(1, { marks: ["bold"] }));
    const levelHash = await revisionHash(documentOf(1, { level: 2 }));
    const receipt = await issued(boldHash, 8);

    expect(await verify(receipt, expectation(boldHash, 8), [key])).toMatchObject({ ok: true });
    // The same words without the bold, or with another heading level: refused.
    for (const other of [plainHash, levelHash]) {
      expect(await verify(receipt, expectation(other, 8), [key])).toEqual({
        ok: false,
        reason: "submission_mismatch",
      });
    }
    // The right content claimed for another revision: refused.
    expect(await verify(receipt, expectation(boldHash, 7), [key])).toEqual({
      ok: false,
      reason: "submission_mismatch",
    });
    // A receipt rewritten to the plain text's hash no longer matches its signature.
    const rewritten = structuredClone(receipt);
    rewritten.payload.artifactSha256 = plainHash;
    expect(await verify(rewritten, expectation(plainHash, 8), [key])).toMatchObject({
      ok: false,
    });
  });
});
