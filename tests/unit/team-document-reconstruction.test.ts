import { createHash, generateKeyPairSync, sign as nodeSign } from "node:crypto";

import { describe, expect, it } from "vitest";

import {
  assembleContribution,
  canonicalizeJcs,
  digestEvidenceReceiptPayloadV2,
  REVISION_ZERO_JCS,
  REVISION_ZERO_NODE_ID,
  type EvidenceDomainKey,
  type EvidenceReceiptPayloadV2,
  type JcsJsonValue,
} from "../../server/domain/index.ts";
import { reconstructSubmission, type SubmissionRecord } from "../../server/evidence/index.ts";
import {
  createEditStepsV1Replayer,
  type EvidencePayloadReader,
} from "../../server/external/storage/index.ts";
import { attributeChain, teamDocumentParts } from "../../server/evidence/team-document/index.ts";

// NF-S-TIM-DOK-SRV-2: the reconstruction of a team's shared document. Two
// members write into one chain, each in her own session; every receipt names
// the chain's one principal (the holder, Ana). The reconstruction is the one
// of every work, so it gives exactly the document; the record pairs every
// revision with the member who sent it; the contribution card counts from the
// same events. A segment whose receipt named the member instead of the holder
// would break the chain. Invented ids, names, text and a key made here only.
const DOMAIN = "00000000-0000-4000-8000-0000000000d1";
const HOLDER = "00000000-0000-4000-8000-0000000000e1";
const ANA = HOLDER;
const DORA = "00000000-0000-4000-8000-0000000000e2";
const BORIS = "00000000-0000-4000-8000-0000000000e3";
const replayer = createEditStepsV1Replayer();
const pair = generateKeyPairSync("ed25519");
const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");
const key: EvidenceDomainKey = {
  algorithm: "Ed25519",
  keyId: "kljuc-tim-1",
  keyVersion: "1",
  encoding: "spki-der",
  keyBase64Url: pair.publicKey.export({ type: "spki", format: "der" }).toString("base64url"),
  evidenceDomainId: DOMAIN,
  purpose: "receipt",
  validFrom: "2026-12-01T00:00:00.000Z",
  validTo: null,
  revokedAt: null,
};

type Edit = { author: string; session: string; source: string; text: string };
// Each edit inserts its text at the start of the one paragraph.
const EDITS: Edit[] = [
  { author: ANA, session: "sesija-ana", source: "editor", text: "Anin uvod. " },
  { author: DORA, session: "sesija-dora", source: "paste", text: "Dorin citat. " },
  { author: ANA, session: "sesija-ana", source: "editor", text: "Anina veza. " },
  { author: DORA, session: "sesija-dora", source: "editor", text: "Dorin zaključak. " },
];

async function build(edits: readonly Edit[], principalOf: (edit: Edit) => string = () => HOLDER) {
  const bytes = new Map<string, Uint8Array>();
  const segments: SubmissionRecord["segments"] = [];
  const events: { source: string; steps: unknown[] }[] = [];
  let document = replayer.load(JSON.parse(REVISION_ZERO_JCS) as JcsJsonValue);
  let before = sha256(canonicalizeJcs(replayer.toCanonical(document)));
  let predecessor: string | null = null;
  let previousReceiptId: string | null = null;
  for (const [i, edit] of edits.entries()) {
    const sequence = i + 1;
    const steps = [
      {
        stepType: "replace",
        from: 1,
        to: 1,
        slice: { content: [{ type: "text", text: edit.text }] },
      },
    ];
    events.push({ source: edit.source, steps });
    const event = { sequence, source: edit.source, steps, touchedNodeIds: [REVISION_ZERO_NODE_ID] };
    document = replayer.apply(document, event as never);
    const after = sha256(canonicalizeJcs(replayer.toCanonical(document)));
    const segment = canonicalizeJcs({
      evidenceSchema: "ductus-evidence-segment-v2",
      canonicalization: "RFC8785-JCS",
      hashAlgorithm: "sha256",
      documentId: "dokument-tima",
      sessionId: edit.session,
      segmentId: `odsjecak-${sequence}`,
      sequenceFrom: sequence,
      sequenceTo: sequence,
      observedStartedAt: "2026-12-10T09:00:00.000Z",
      observedEndedAt: "2026-12-10T09:00:00.000Z",
      initialDocumentHash: before,
      finalDocumentHash: after,
      predecessorSegmentHash: predecessor,
      events: [{ ...event, beforeDocumentHash: before, afterDocumentHash: after }],
      captureContext: { editorModel: "prosemirror", transactionFormat: "ductus-edit-steps-v1" },
      evidenceProfileId: "standard-v1",
    });
    const segmentHash = sha256(segment);
    bytes.set(segmentHash, new TextEncoder().encode(segment));
    const payload: EvidenceReceiptPayloadV2 = {
      receiptSchema: "ductus-evidence-receipt-v2",
      receiptId: `00000000-0000-4000-8000-00000000010${sequence}`,
      evidenceDomainId: DOMAIN,
      evidencePackageId: "paket-tima",
      documentId: "dokument-tima",
      revision: sequence,
      clientTransactionId: `tx-${sequence}`,
      principalId: principalOf(edit),
      sessionId: edit.session,
      segmentId: `odsjecak-${sequence}`,
      segmentHash,
      predecessorSegmentHash: predecessor,
      previousReceiptId,
      evidenceSchema: "ductus-evidence-segment-v2",
      evidenceProfileId: "standard-v1",
      sequenceFrom: sequence,
      sequenceTo: sequence,
      eventCount: 1,
      payloadBytes: bytes.get(segmentHash)!.length,
      acceptedAt: "2026-12-10T09:00:00.000Z",
    };
    const digest = await digestEvidenceReceiptPayloadV2(payload);
    segments.push({
      segmentHash,
      receipt: {
        receiptPayload: canonicalizeJcs(payload),
        signature: {
          algorithm: "Ed25519",
          keyId: "kljuc-tim-1",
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
    before = after;
    predecessor = segmentHash;
    previousReceiptId = payload.receiptId;
  }
  const record: SubmissionRecord = {
    institutionId: "00000000-0000-4000-8000-0000000000a1",
    evidencePackageId: "paket-tima",
    evidenceDomainId: DOMAIN,
    documentId: "dokument-tima",
    principalId: HOLDER,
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
  return { record, payloads, events, final: replayer.toCanonical(document) };
}

const reconstruct = (built: Awaited<ReturnType<typeof build>>) =>
  reconstructSubmission(
    {
      payloads: built.payloads,
      // A v1 work: the v2 and v3 readers are never asked.
      replayers: { v1: replayer, v2: replayer, v3: replayer },
      keys: [key],
    },
    built.record,
    1,
  );
const revisionsOf = (record: SubmissionRecord) =>
  record.segments.map((segment) => ({
    revision: (JSON.parse(segment.receipt!.receiptPayload) as { revision: number }).revision,
  }));

describe("reconstruction of a team's shared document", () => {
  it("gives exactly the document from the one chain of two members and names each member", async () => {
    const built = await build(EDITS);
    expect(await reconstruct(built)).toMatchObject({
      status: "match",
      documentSha256: built.record.contentHash,
    });
    // The text of the document, newest edit first, as each was inserted at the start.
    expect(JSON.stringify(built.final)).toContain(
      "Dorin zaključak. Anina veza. Dorin citat. Anin uvod. ",
    );
    const authors = EDITS.map((edit, index) => ({ revision: index + 1, authorId: edit.author }));
    expect(attributeChain(revisionsOf(built.record), authors)).toEqual([
      { revision: 1, authorId: ANA },
      { revision: 2, authorId: DORA },
      { revision: 3, authorId: ANA },
      { revision: 4, authorId: DORA },
    ]);
  });

  it("breaks if a receipt named the member instead of the chain's one principal", async () => {
    const built = await build(EDITS, (edit) => edit.author);
    expect((await reconstruct(built)).status).toBe("mismatch");
  });

  it("names no author where the record and the chain disagree", async () => {
    const built = await build(EDITS);
    const authors = EDITS.slice(0, 3).map((edit, index) => ({
      revision: index + 1,
      authorId: edit.author,
    }));
    expect(attributeChain(revisionsOf(built.record), authors)).toBeNull();
  });
});

describe("contribution of a team's shared document", () => {
  const members = [
    { id: ANA, givenName: "Ana", familyName: "Horvat" },
    { id: DORA, givenName: "Dora", familyName: "Babić" },
    { id: BORIS, givenName: "Boris", familyName: "Anić" },
  ];
  const count = (text: string) => [...text].length;

  it("counts from the same events each member's own code points per category", async () => {
    const built = await build(EDITS);
    const parts = teamDocumentParts({
      share: {
        initialDocument: JSON.parse(REVISION_ZERO_JCS),
        events: built.events,
        transactionFormats: built.events.map(() => "ductus-edit-steps-v1"),
        submittedDocument: built.final,
      },
      eventAuthors: EDITS.map((edit) => edit.author),
      members,
    });
    // A member with no event of his own has an explicit zero in every category.
    const boris = parts.find((member) => member.id === BORIS)?.part;
    expect(boris?.state === "ready" && Object.entries(boris.codePoints)).toEqual(
      ["written", "ai_transferred", "pasted", "imported", "unattributed"].map((category) => [
        category,
        0,
      ]),
    );
    const card = assembleContribution({ enabled: true, members: parts });
    expect(card).toEqual({
      state: "ready",
      // In the order of the names, never by an amount; Boris, with nothing of his own, is there with zero.
      members: [
        {
          givenName: "Boris",
          familyName: "Anić",
          categories: [
            { category: "written", codePoints: 0 },
            { category: "ai_transferred", codePoints: 0 },
            { category: "pasted", codePoints: 0 },
            { category: "imported", codePoints: 0 },
            { category: "unattributed", codePoints: 0 },
          ],
          totalCodePoints: 0,
        },
        {
          givenName: "Dora",
          familyName: "Babić",
          categories: [
            { category: "written", codePoints: count("Dorin zaključak. ") },
            { category: "ai_transferred", codePoints: 0 },
            { category: "pasted", codePoints: count("Dorin citat. ") },
            { category: "imported", codePoints: 0 },
            { category: "unattributed", codePoints: 0 },
          ],
          totalCodePoints: count("Dorin zaključak. ") + count("Dorin citat. "),
        },
        {
          givenName: "Ana",
          familyName: "Horvat",
          categories: [
            { category: "written", codePoints: count("Anin uvod. ") + count("Anina veza. ") },
            { category: "ai_transferred", codePoints: 0 },
            { category: "pasted", codePoints: 0 },
            { category: "imported", codePoints: 0 },
            { category: "unattributed", codePoints: 0 },
          ],
          totalCodePoints: count("Anin uvod. ") + count("Anina veza. "),
        },
      ],
      notice: "not_authorship_evidence",
    });
    // No percent, rank or "least" anywhere in the card (§5 rule 2).
    expect(JSON.stringify(card)).not.toMatch(/percent|share|rank|least|najmanje/u);
  });

  it("is failed for every member when the authors do not match the events one to one", async () => {
    const built = await build(EDITS);
    const parts = teamDocumentParts({
      share: {
        initialDocument: JSON.parse(REVISION_ZERO_JCS),
        events: built.events,
        transactionFormats: built.events.map(() => "ductus-edit-steps-v1"),
        submittedDocument: built.final,
      },
      eventAuthors: [ANA, DORA],
      members,
    });
    expect(parts.every((member) => member.part.state === "failed")).toBe(true);
    expect(assembleContribution({ enabled: true, members: parts })).toEqual({ state: "failed" });
  });
});
