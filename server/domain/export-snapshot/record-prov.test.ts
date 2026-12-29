import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { expect, it } from "vitest";
import {
  canonicalizeJcs,
  digestEvidenceReceiptPayloadV2,
  digestSubmissionReceiptPayloadV2,
  type EvidenceDomainKey,
  type EvidenceReceiptPayloadV2,
  type SubmissionReceiptExpectationV2,
} from "../forensics/index.ts";
import { recordProv } from "./record-prov.ts";

const pair = generateKeyPairSync("ed25519");
const id = (n: number) => "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const key: EvidenceDomainKey = {
  algorithm: "Ed25519",
  keyId: "local-test",
  keyVersion: "1",
  encoding: "spki-der",
  keyBase64Url: pair.publicKey.export({ format: "der", type: "spki" }).toString("base64url"),
  evidenceDomainId: id(1),
  purpose: "receipt",
  validFrom: "2026-01-01T00:00:00.000Z",
  validTo: null,
  revokedAt: null,
};
function signed<T>(payload: T, digest: { sha256: string; signingInput: Uint8Array }) {
  return {
    payload,
    payloadDigestSha256: digest.sha256,
    signature: {
      algorithm: "Ed25519",
      keyId: key.keyId,
      keyVersion: "1",
      signatureEncoding: "raw",
      signatureBase64Url: sign(null, digest.signingInput, pair.privateKey).toString("base64url"),
    },
  };
}
async function receipt(payload: EvidenceReceiptPayloadV2) {
  return signed(payload, await digestEvidenceReceiptPayloadV2(payload));
}

async function sample(revision = 1, evidenceRecord: "continuous" | "with_gaps" = "continuous") {
  const doc = (text: string) =>
    canonicalizeJcs({
      schemaVersion: 1,
      nodes: [
        { id: "p1", type: "paragraph", children: text ? [{ type: "text", text, marks: [] }] : [] },
      ],
    });
  const initialJcs = doc(""),
    artifactJcs = doc("AB");
  const parts = [];
  let predecessor: string | null = null;
  const scope = {
    documentId: "doc-1",
    evidencePackageId: "package-1",
    evidenceDomainId: key.evidenceDomainId,
  };
  for (const sequence of [1, 2]) {
    const beforeDocumentHash = sha(sequence === 1 ? initialJcs : doc("A"));
    const afterDocumentHash = sha(sequence === 1 ? doc("A") : artifactJcs);
    const common = {
      documentId: scope.documentId,
      evidenceSchema: "ductus-evidence-segment-v2" as const,
      evidenceProfileId: "standard-v1",
      segmentId: "segment-" + sequence,
      sessionId: "session-1",
      sequenceFrom: sequence,
      sequenceTo: sequence,
      predecessorSegmentHash: predecessor as string | null,
    };
    const segmentJcs = canonicalizeJcs({
      ...common,
      canonicalization: "RFC8785-JCS",
      hashAlgorithm: "sha256",
      observedStartedAt: "2026-10-02T20:00:00.000Z",
      observedEndedAt: "2026-10-02T20:01:00.000Z",
      initialDocumentHash: beforeDocumentHash,
      finalDocumentHash: afterDocumentHash,
      captureContext: { editorModel: "prosemirror", transactionFormat: "ductus-edit-steps-v1" },
      events: [
        {
          sequence,
          source: "editor",
          beforeDocumentHash,
          afterDocumentHash,
          touchedNodeIds: ["p1"],
          steps: [
            {
              stepType: "replace",
              from: sequence,
              to: sequence,
              slice: { content: [{ type: "text", text: sequence === 1 ? "A" : "B" }] },
            },
          ],
        },
      ],
    });
    predecessor = sha(segmentJcs);
    parts.push({
      segmentJcs,
      receipt: await receipt({
        ...scope,
        ...common,
        segmentHash: predecessor,
        receiptSchema: "ductus-evidence-receipt-v2",
        receiptId: "receipt-" + sequence,
        previousReceiptId: sequence === 1 ? null : "receipt-1",
        acceptedAt: "2026-10-02T20:02:00.000Z",
        eventCount: 1,
        payloadBytes: Buffer.byteLength(segmentJcs),
        revision: 1,
        principalId: id(2),
        clientTransactionId: "transaction-1",
      }),
    });
  }
  const expected: SubmissionReceiptExpectationV2 = {
    ...scope,
    principalId: id(2),
    assignmentId: id(4),
    submissionId: id(5),
    assignmentVersion: 1,
    revision,
    artifactSha256: sha(artifactJcs),
    evidenceHeadSegmentHash: predecessor!,
    evidenceRecord,
    requestedAt: "2026-10-02T20:03:00.000000Z",
    dueAt: "2026-10-03T00:00:00.000000Z",
    afterDeadline: false,
  };
  const payload = {
    ...expected,
    receiptSchema: "ductus-submission-receipt-v2" as const,
    signedAt: "2026-10-02T20:03:01.000000Z",
  };
  return {
    initialJcs,
    artifactJcs,
    parts,
    expected,
    keys: [key],
    submission: signed(payload, await digestSubmissionReceiptPayloadV2(payload)),
  };
}

it("connects two events from one revision to issuance without attributing the work", async () => {
  const input = await sample();
  const output = await recordProv(input);
  expect(output).not.toBeNull();
  const graph = JSON.parse(output!).bundle["ex:predaja"];
  expect(Object.keys(graph.entity).sort()).toEqual([
    "ex:potvrda",
    "ex:stanje0",
    "ex:stanje1",
    "ex:stanje2",
  ]);
  expect(Object.values(graph.wasDerivedFrom)).toEqual(
    [1, 2].map((n) => ({
      "prov:generatedEntity": "ex:stanje" + n,
      "prov:usedEntity": "ex:stanje" + (n - 1),
    })),
  );
  expect(Object.values(graph.used)).toContainEqual({
    "prov:activity": "ex:izdavanje",
    "prov:entity": "ex:stanje2",
  });
  expect(Object.values(graph.wasGeneratedBy)).toContainEqual({
    "prov:entity": "ex:potvrda",
    "prov:activity": "ex:izdavanje",
  });
  expect(Object.values(graph.wasAssociatedWith)).toEqual([
    { "prov:activity": "ex:izdavanje", "prov:agent": "ex:izdavatelj" },
  ]);
  const scope = graph.prefix.ex;
  expect(scope).toMatch(/^urn:uuid:[a-f0-9-]{36}#$/);
  expect(JSON.parse(output!).prefix.ex).toBe(scope);
  expect(output!.replaceAll(scope, "")).not.toMatch(
    /wasAttributedTo|wasQuotedFrom|hadPlan|[a-f0-9]{64}|00000000-|doc-1|package-1|session-1|receipt-|transaction-|2026-|AB/,
  );
  const second = await recordProv(input);
  const other = JSON.parse(second!).prefix.ex;
  expect(other).not.toBe(scope);
  expect(second!.replaceAll(other, scope)).toBe(output);
});

it("refuses a different cut, either invalid signature and missing or discontinuous evidence", async () => {
  expect(await recordProv(await sample(2))).toBeNull();
  expect(await recordProv(await sample(1, "with_gaps"))).toBeNull();
  const input = await sample();
  const [first, second] = input.parts;
  for (const delta of [
    { keys: [] },
    { initialJcs: input.artifactJcs },
    { artifactJcs: input.initialJcs },
    { expected: { ...input.expected, submissionId: id(6) } },
    { submission: { ...input.submission, signature: first!.receipt.signature } },
    { parts: [] },
    { parts: [first!] },
    { parts: [second!, first!] },
    { parts: [first!, first!] },
    { parts: [first!, { ...second!, segmentJcs: second!.segmentJcs + " " }] },
    {
      parts: [
        first!,
        { ...second!, receipt: { ...second!.receipt, signature: first!.receipt.signature } },
      ],
    },
  ])
    expect(await recordProv({ ...input, ...delta })).toBeNull();
});

it("rejects even signed receipts that do not describe the selected segment", async () => {
  const input = await sample();
  const [first, second] = input.parts;
  for (const delta of [
    { principalId: id(3) },
    { segmentHash: sha("other") },
    { previousReceiptId: null },
    { receiptId: "receipt-1" },
    { segmentId: "other" },
    { sessionId: "other" },
    { revision: 2 },
    { evidencePackageId: "other" },
    { payloadBytes: 1 },
  ]) {
    const other = await receipt({ ...second!.receipt.payload, ...delta });
    expect(
      await recordProv({ ...input, parts: [first!, { ...second!, receipt: other }] }),
    ).toBeNull();
  }
});
