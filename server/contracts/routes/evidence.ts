import { Type, type TSchema } from "@sinclair/typebox";

import { closed, defineRoute, type ErrorSpec, messageKeyOf } from "../schema/index.ts";

import { ClientInterruption, INTERRUPTION_READ } from "./interruption-shape.ts";
import { DocumentKind, WorkKind } from "./shared.ts";

// Port of Ductus src/server/evidence/{open,commit}-route.ts and ingest-http.ts at
// d52a92c3 (docs/BACKEND.md 4.13). These two routes answer every refusal as
// {status: <code>}, not {error: <code>}: the browser client of that revision
// (src/client/evidence-ingest.ts) reads `status`, so the shape is kept.

const Sha256 = Type.String({ pattern: "^[0-9a-f]{64}$" });
const Count = Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER });
/** Standard base64 with padding; the route also asks that it encodes back to the same text. */
const Base64 = Type.String({
  pattern: "^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$",
});
/** A whole UTC minute, the form of acceptedAt (D-24). */
const Minute = Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:00\\.000Z$" });
/** A canonical lowercase UUID v4: evidence domain and principal ids in a receipt. */
const UuidV4 = Type.String({
  pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$",
});
/** Non-blank text of at most `max` UTF-16 code units, as the receipt validators measure it. */
const Text = (max: number) => Type.String({ minLength: 1, maxLength: max, pattern: "\\S" });
/** isReceiptClientTransactionId: non-blank, at most 128, no control character (Cc). */
const TransactionId = Type.String({
  minLength: 1,
  maxLength: 128,
  pattern: "^(?=.*\\S)[^\\u0000-\\u001f\\u007f-\\u009f]+$",
});
const Positive = Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER });
const Algorithm = Type.Union([
  Type.Literal("Ed25519"),
  Type.Literal("ECDSA_P256_SHA256"),
  Type.Literal("RSA_PSS_SHA256"),
]);

/** Ductus MAX_COMMIT_REQUEST_BYTES: one segment and one snapshot in base64, plus the envelope. */
export const MAX_COMMIT_BODY_BYTES = 5_596_504;

/** A public receipt key of the work's evidence domain (EvidenceDomainKey). */
const ReceiptKey = closed({
  algorithm: Algorithm,
  keyId: Text(2048),
  keyVersion: Text(256),
  encoding: Type.Literal("spki-der"),
  keyBase64Url: Type.String({ pattern: "^[A-Za-z0-9_-]+$", maxLength: 4096 }),
  evidenceDomainId: UuidV4,
  purpose: Type.Literal("receipt"),
  validFrom: Minute,
  validTo: Type.Union([Minute, Type.Null()]),
  revokedAt: Type.Union([Type.String({ format: "date-time" }), Type.Null()]),
});

/**
 * PQ-POTPISI (API 1.243.0): the hybrid signature beside the legacy Ed25519
 * `signature` (isHybridSignatureV1 of server/domain/pq/hybrid-signature.ts).
 * `algorithm` is the list of every algorithm that must verify, exactly
 * ["Ed25519", "ML-DSA-65"] in that order, and `components` holds one envelope
 * per algorithm in the same order. The Ed25519 part is the legacy `signature`
 * itself; the ML-DSA-65 part (FIPS 204, 3309 bytes) signs the hybrid input
 * named in the domain. Absent on every receipt signed before the hybrid is
 * switched on; such receipts stay valid.
 */
const Ed25519Envelope = closed({
  algorithm: Type.Literal("Ed25519"),
  keyId: Text(2048),
  keyVersion: Text(256),
  signatureEncoding: Type.Literal("raw"),
  signatureBase64Url: Type.String({ pattern: "^[A-Za-z0-9_-]{86}$" }),
});
const MlDsaEnvelope = closed({
  algorithm: Type.Literal("ML-DSA-65"),
  keyId: Text(2048),
  keyVersion: Text(256),
  signatureEncoding: Type.Literal("raw"),
  signatureBase64Url: Type.String({ pattern: "^[A-Za-z0-9_-]{4412}$" }),
});
export const HybridSignature = closed({
  hybridSchema: Type.Literal("ductura-hybrid-signature-v1"),
  // Exactly ["Ed25519", "ML-DSA-65"] in this order, and one envelope per entry in the
  // same order (isHybridSignatureV1). The contract generator has no tuples, so the
  // order is in `description`; a reader must refuse any other list.
  algorithm: Type.Array(Type.Union([Type.Literal("Ed25519"), Type.Literal("ML-DSA-65")]), {
    minItems: 2,
    maxItems: 2,
    uniqueItems: true,
    description: 'Exactly ["Ed25519", "ML-DSA-65"], in this order.',
  }),
  components: Type.Array(Type.Union([Ed25519Envelope, MlDsaEnvelope]), {
    minItems: 2,
    maxItems: 2,
    description: "One envelope per entry of algorithm, in the same order: Ed25519, then ML-DSA-65.",
  }),
});

const SCHEMA_V2 = Type.Literal("ductus-evidence-segment-v2");
const SCHEMA_V3 = Type.Literal("ductus-evidence-segment-v3");
const SCHEMA_V4 = Type.Literal("ductus-evidence-segment-v4");

/**
 * SignedEvidenceReceiptV2 (server/domain/forensics/evidence-receipt.ts) whose
 * payload names one of `schemas`.
 */
const signedReceiptOf = (schemas: TSchema[]) =>
  closed({
    payload: closed({
      receiptSchema: Type.Literal("ductus-evidence-receipt-v2"),
      receiptId: Text(256),
      evidencePackageId: Text(256),
      documentId: Text(256),
      sessionId: Text(256),
      segmentId: Text(256),
      segmentHash: Sha256,
      predecessorSegmentHash: Type.Union([Sha256, Type.Null()]),
      previousReceiptId: Type.Union([Text(256), Type.Null()]),
      evidenceSchema: Type.Union(schemas),

      evidenceProfileId: Text(120),
      sequenceFrom: Positive,
      sequenceTo: Positive,
      eventCount: Positive,
      payloadBytes: Positive,
      acceptedAt: Minute,
      revision: Positive,
      clientTransactionId: TransactionId,
      evidenceDomainId: UuidV4,
      principalId: UuidV4,
    }),
    payloadDigestSha256: Sha256,
    // D-92: pure Ed25519, 64 raw bytes in unpadded base64url.
    signature: closed({
      algorithm: Type.Literal("Ed25519"),
      keyId: Text(2048),
      keyVersion: Text(256),
      signatureEncoding: Type.Literal("raw"),
      signatureBase64Url: Type.String({ pattern: "^[A-Za-z0-9_-]{86}$" }),
    }),
    hybridSignature: Type.Optional(HybridSignature),
  });

/** A receipt of evidence.commit.post: v2 or v3 only. */
const SignedReceipt = signedReceiptOf([SCHEMA_V2, SCHEMA_V3]);
/** A receipt of evidence.commit-four.post: v2, v3 or v4 (ED-D-AITRANSFER-SRV). */
const SignedReceiptV4 = signedReceiptOf([SCHEMA_V2, SCHEMA_V3, SCHEMA_V4]);

/** The work's state, sent with every 409 that asks the author to reconcile. */
const WorkState = {
  currentRevision: Count,
  documentHash: Sha256,
  headSegmentHash: Type.Union([Sha256, Type.Null()]),
  lastSequenceTo: Count,
};

function refusal(status: number, code: string, extra: Record<string, TSchema> = {}): ErrorSpec {
  return {
    status,
    code,
    key: messageKeyOf(code),
    body: closed({ status: Type.Literal(code), ...extra }),
  };
}

/** 503 with the closed stage that failed, and `retry-after: 5`. */
function unavailable(stages: readonly string[]): ErrorSpec {
  const stage = stages.map((s) => Type.Literal(s));
  return refusal(503, "unavailable", {
    stage: stage.length === 1 ? (stage[0] as TSchema) : Type.Union(stage),
  });
}

// readGuardedBody: method and Origin, protocol, media type, cookie, then the body under limits.
const GUARD_ERRORS = [
  refusal(403, "forbidden"),
  refusal(426, "upgrade_required"),
  refusal(415, "unsupported_media_type"),
  refusal(401, "unauthenticated"),
  refusal(413, "too_large"),
  refusal(408, "timeout"),
  refusal(400, "bad_request"),
  refusal(422, "invalid"),
  refusal(404, "not_found"),
  refusal(409, "not_accepting"),
] as const;

export const open = defineRoute({
  id: "evidence.open.post",
  method: "POST",
  path: "/api/v1/evidence/open",
  inventory: "app/api/evidence/open/route.ts",
  access: "student",
  summary:
    "The caller's own work for one assignment and its current revision; `start: true` makes it. " +
    "Same Origin, `ductus-protocol: 1`; anyone but the student gets 404.",
  request: {
    contentType: "application/json",
    maxBodyBytes: 1024,
    body: closed({
      assignmentId: Type.String({
        pattern: "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$",
      }),
      start: Type.Optional(Type.Boolean()),
      // ED-POB-63-SRV (docs/contracts/document-schema-v5.md §11): the newest document version
      // this client can write. Read only when this request makes a text work: 5 or no
      // field begins it as v5, 4 as v4. A work that exists keeps its version, whatever is sent here.
      maxWorkSchemaVersion: Type.Optional(Type.Union([Type.Literal(4), Type.Literal(5)])),
    }),
  },
  responses: [
    {
      status: 200,
      description: "opened",
      body: closed({
        status: Type.Literal("opened"),
        documentId: Type.String({ minLength: 1 }),
        evidenceProfileId: Text(120),
        ...WorkState,
        // SRV-7F (docs/contracts/document-schema-v3.md §7): the version of the work, which is
        // the schemaVersion of its revision 0, and the server's SHA-256 of that revision, at
        // every revision. The server always sends both; they are optional only so that a
        // client of an earlier minor stays valid, and a client that lacks them treats the
        // work as unconfirmed (no v3).
        schemaVersion: Type.Optional(
          Type.Union([Type.Literal(1), Type.Literal(2), Type.Literal(3)]),
        ),
        // KR-V4-SRV (docs/contracts/document-schema-v4.md §10): widening schemaVersion to 4
        // is refused by contracts:breaking (as DocumentKind and WorkKind, SRV-V14-KIND-ENUM),
        // so the version of a text work, 1 to 4, is also sent here. The server always sends it
        // for a text work, beside schemaVersion for 1 to 3; for a v4 work schemaVersion is
        // absent. The rule for a client: version = workSchemaVersion ?? schemaVersion; a
        // client without this field sees a v4 work as unconfirmed.
        // ED-OGL-POPISI-SRV-2 (docs/contracts/document-schema-v5.md §11): 5 is a v5 work,
        // sent like 4 (schemaVersion absent). Widening this union is the owner's
        // contracts:major (@ductura/contracts 6.0.0, Ductus#2074 c.7859574659).
        workSchemaVersion: Type.Optional(
          Type.Union([
            Type.Literal(1),
            Type.Literal(2),
            Type.Literal(3),
            Type.Literal(4),
            Type.Literal(5),
          ]),
        ),
        revisionZeroHash: Type.Optional(Sha256),
        // SRV-V13-UGOVOR-VRSTA: the kind of the work, fixed at its start; the server always
        // sends it, optional only for contracts:breaking. For "slides" the version of the
        // slides schema is slidesSchemaVersion and schemaVersion is absent.
        documentKind: Type.Optional(DocumentKind),
        workKind: Type.Optional(WorkKind),
        slidesSchemaVersion: Type.Optional(Type.Literal(1)),
        // SRV-V14-KIND: for "spreadsheet" the version of the sheet model is sheetSchemaVersion
        // (1) and schemaVersion is absent; sent only together with workKind "spreadsheet".
        // SRV-V14-KIND-ENUM: workKind is the kind of the work, always sent; documentKind is
        // sent only for "text" and "slides" (kind = workKind ?? documentKind ?? "text").
        sheetSchemaVersion: Type.Optional(Type.Literal(1)),
        /** Exact JCS bytes of the snapshot of currentRevision. */
        document: Base64,
        // The receipt keys of the work's evidence domain; the route sends [] when the domain
        // has none, and the client then treats the work as unavailable (openedWorkFrom).
        receiptKeys: Type.Array(ReceiptKey),
        submitted: Type.Boolean(),
        // IZV-RUTE-1a (ED-22): acceptedAt of the newest signed receipt of the work, the minute
        // the receipt signs; null while none is signed. The server always sends it; optional
        // only so that a client of an earlier minor stays valid.
        lastSignedAt: Type.Optional(Type.Union([Minute, Type.Null()])),
      }),
    },
  ],
  errors: [...GUARD_ERRORS, refusal(409, "not_started"), unavailable(["context"])],
});

const Accepted = Type.Union([Type.Literal("committed"), Type.Literal("duplicate")]);
/**
 * M3.6 (D-212): a repeated commit (same documentId and clientTransactionId, same segment) is
 * answered with the first answer's revision and `duplicate: true`, and writes no new row. The
 * key is present only on a duplicate; `status: "duplicate"` stays for existing clients.
 */
const DuplicateMark = Type.Optional(Type.Literal(true));

/** The body of evidence.commit.post, which evidence.commit-four.post shares. */
const COMMIT_REQUEST = {
  contentType: "application/json" as const,
  maxBodyBytes: MAX_COMMIT_BODY_BYTES,
  body: closed({
    documentId: Type.String(),
    clientTransactionId: TransactionId,
    baseRevision: Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER - 1 }),
    segments: Type.Array(Base64, { minItems: 1, maxItems: 1 }),
    document: Base64,
    // F4-EDI-R05-SRV (B3): the client resolved a stale_base by keeping its own text.
    resolution: Type.Optional(
      Type.Object(
        {
          kind: Type.Literal("keep_local"),
          conflictBaseRevision: Type.Integer({
            minimum: 0,
            maximum: Number.MAX_SAFE_INTEGER - 2,
          }),
        },
        {
          additionalProperties: false,
          description:
            "Only when this commit keeps the local text over a conflict: conflictBaseRevision is " +
            "the revision that text was written on, below baseRevision (422 invalid otherwise). " +
            "A retry sends the same resolution, or none if the first had none.",
        },
      ),
    ),
    // OPORAVAK-SLANJA: the client continues after steps it could not deliver.
    stepsNotReceived: Type.Optional(
      Type.Literal(true, {
        description:
          "Only when earlier steps from this device were not received before this commit: the " +
          "client states it and the record keeps it beside the new revision as the client's " +
          "statement. Every event of such a segment is unattributed (422 invalid otherwise). A " +
          "retry sends the same mark, or none if the first had none (409 txid_reused otherwise).",
      }),
    ),
    // R-143: only beside the mark; the retry rule of the mark holds for it too.
    interruption: Type.Optional(
      ClientInterruption(
        "Only with `stepsNotReceived` (422 invalid otherwise): what the client says interrupted " +
          "the recording before this commit, being offline or a page closed uncleanly. The " +
          "client's statement, not proof; left out, the cause is unknown. A retry sends the " +
          "same value, or none if the first had none (409 txid_reused otherwise).",
      ),
    ),
  }),
};

/** The answers of a commit whose signed receipt is signedReceipt. */
const commitResponses = (signedReceipt: TSchema) => [
  {
    status: 200,
    description: "stored and signed",
    body: closed({
      status: Accepted,
      duplicate: DuplicateMark,
      revision: Count,
      receipt: closed({ status: Type.Literal("signed"), signedReceipt }),
    }),
  },
  {
    status: 202,
    description: "stored, receipt pending_signature (protocol 2 only); not an acknowledgement",
    headers: ["retry-after"],
    body: closed({
      status: Accepted,
      duplicate: DuplicateMark,
      revision: Count,
      receipt: closed({ status: Type.Literal("pending_signature") }),
    }),
  },
];

/** The refusals of evidence.commit.post, which evidence.commit-four.post shares. */
const COMMIT_ERRORS = [
  ...GUARD_ERRORS,
  refusal(409, "stale_base", WorkState),
  refusal(409, "chain_conflict", WorkState),
  refusal(409, "not_continuous", WorkState),
  refusal(409, "txid_reused"),
  refusal(422, "document_mismatch"),
  unavailable(["context", "storage", "repository", "signing"]),
];

export const commit = defineRoute({
  id: "evidence.commit.post",
  method: "POST",
  path: "/api/v1/evidence/commit",
  inventory: "app/api/evidence/commit/route.ts",
  access: "student_owner",
  summary:
    "One evidence segment and the document after it. Same Origin, `ductus-protocol: 1` (signed " +
    "now, 200) or `2` (signed by the worker: 202 pending_signature, then the same request again).",
  request: COMMIT_REQUEST,
  responses: commitResponses(SignedReceipt),
  errors: COMMIT_ERRORS,
});

// ED-D-AITRANSFER-SRV: a receipt naming ductus-evidence-segment-v4 widens the
// answer of evidence.commit.post, which breaks its clients
// (scripts/check-breaking.ts), so v4 is accepted on its own path. The old
// route stays as it was and refuses every v4 segment. Here v4 is open for AI
// transfer only: a v4 segment with an import event or a pasteOrigin is 422
// invalid, as is an AI transfer whose link the commit does not bind.
export const commitV4 = defineRoute({
  id: "evidence.commit-four.post",
  method: "POST",
  path: "/api/v1/evidence/commit/v4",
  inventory: "app/api/evidence/commit/v4/route.ts",
  access: "student_owner",
  summary:
    "evidence.commit.post for a segment of ductus-evidence-segment-v2, v3 or v4: the same body, " +
    "guards, protocols and answers, and the signed receipt may name v4. A v4 segment is accepted " +
    "only with AI transfer events beside v3 events: each ai-transfer event names a record of the " +
    "same student and document by aiTransferId and aiTransferSha256, once. An import event, a " +
    "pasteOrigin, or an unbound transfer is 422 invalid and nothing is stored.",
  request: COMMIT_REQUEST,
  responses: commitResponses(SignedReceiptV4),
  errors: COMMIT_ERRORS,
});

// PASTE-IZVOR-SRV (docs/contracts/paste-source-v1.md): the source of a paste
// widens what evidence.commit-four.post accepts, and its summary may not
// change (scripts/check-breaking.ts), so it is a path of its own. Everything
// else is evidence.commit-four.post, byte for byte.
export const commitPaste = defineRoute({
  id: "evidence.commit-paste.post",
  method: "POST",
  path: "/api/v1/evidence/commit/paste",
  inventory: "app/api/evidence/commit/paste/route.ts",
  access: "student_owner",
  summary:
    "evidence.commit-four.post that also accepts the source of a paste in a v4 segment: a " +
    "pasteOrigin of kind ductura-document (a Ductura document of the same student by its id, the " +
    "same work when it is the segment's document) or a pasteExternal (word, web or other, the " +
    "class of the clipboard). The claim is checked for shape only and never refuses the segment " +
    "for its source; an import event, a pasteOrigin of another kind, or an unbound transfer is 422 " +
    "invalid and nothing is stored. The same body, guards, protocols and answers.",
  request: COMMIT_REQUEST,
  responses: commitResponses(SignedReceiptV4),
  errors: COMMIT_ERRORS,
});

// Port of Ductus 078c780 src/server/evidence/submission-route.ts and submission.ts
// (B-12): the same guards and {status: <code>} answers as open and commit.

/** A canonical lowercase UUID of any version (submission-receipt.ts CANONICAL_UUID). */
const Uuid = Type.String({
  pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
});
/** isSubmissionInstant: the database clock with exactly six fraction digits, in UTC. */
const Microsecond = Type.String({
  pattern: "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{6}Z$",
});

/** SignedSubmissionReceiptV2 (Ductus src/domain/forensics/submission-receipt-v2.ts). */
export const SignedSubmissionReceipt = closed({
  payload: closed({
    receiptSchema: Type.Literal("ductus-submission-receipt-v2"),
    submissionId: Uuid,
    evidenceDomainId: UuidV4,
    principalId: UuidV4,
    assignmentId: Uuid,
    assignmentVersion: Positive,
    // isDocumentId of the receipt: 1 to 256 UTF-16 units, trimmed, no control
    // character and no lone surrogate.
    documentId: Type.String({
      minLength: 1,
      maxLength: 256,
      pattern:
        "^(?!\\s)(?:[\\uD800-\\uDBFF][\\uDC00-\\uDFFF]|[^\\u0000-\\u001f\\u007f-\\u009f\\uD800-\\uDFFF])+(?<!\\s)$",
    }),
    evidencePackageId: Type.String({ pattern: "^[a-z0-9][a-z0-9_-]{0,127}$" }),
    revision: Positive,
    artifactSha256: Sha256,
    evidenceHeadSegmentHash: Sha256,
    evidenceRecord: Type.Union([Type.Literal("continuous"), Type.Literal("with_gaps")]),
    requestedAt: Microsecond,
    dueAt: Microsecond,
    afterDeadline: Type.Boolean(),
    signedAt: Microsecond,
  }),
  payloadDigestSha256: Sha256,
  signature: closed({
    algorithm: Type.Literal("Ed25519"),
    keyId: Text(2048),
    keyVersion: Text(256),
    signatureEncoding: Type.Literal("raw"),
    signatureBase64Url: Type.String({ pattern: "^[A-Za-z0-9_-]{86}$" }),
  }),
  hybridSignature: Type.Optional(HybridSignature),
});

const ReceiptV2 = SignedSubmissionReceipt.properties.payload.properties;

/**
 * SignedSubmissionReceiptV4 (server/domain/forensics/submission-receipt-v4.ts): v2 without the
 * head of the record, for a submission whose record was checked and not confirmed (R-203).
 */
export const SignedSubmissionReceiptV4 = closed({
  payload: closed({
    receiptSchema: Type.Literal("ductus-submission-receipt-v4"),
    submissionId: ReceiptV2.submissionId,
    evidenceDomainId: ReceiptV2.evidenceDomainId,
    principalId: ReceiptV2.principalId,
    assignmentId: ReceiptV2.assignmentId,
    assignmentVersion: ReceiptV2.assignmentVersion,
    documentId: ReceiptV2.documentId,
    evidencePackageId: ReceiptV2.evidencePackageId,
    revision: ReceiptV2.revision,
    artifactSha256: ReceiptV2.artifactSha256,
    evidenceRecord: Type.Literal("continuity_not_confirmed"),
    requestedAt: ReceiptV2.requestedAt,
    dueAt: ReceiptV2.dueAt,
    afterDeadline: ReceiptV2.afterDeadline,
    signedAt: ReceiptV2.signedAt,
  }),
  payloadDigestSha256: SignedSubmissionReceipt.properties.payloadDigestSha256,
  signature: SignedSubmissionReceipt.properties.signature,
});

/** The request and the answers of a submission, the same in every major of the route. */
const SUBMIT_SHAPE = {
  request: {
    contentType: "application/json" as const,
    maxBodyBytes: 1024,
    body: closed({
      documentId: Type.String({ minLength: 1 }),
      // Revision 0 is a work with nothing saved: 409 blocked no_evidence while the
      // work has none either, else 409 stale_revision (app.request_submission).
      revision: Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
    }),
  },
  responses: [
    {
      status: 200,
      description: "submitted",
      body: closed({ status: Type.Literal("submitted"), receipt: SignedSubmissionReceipt }),
    },
  ],
};
const SUBMIT_ERRORS = [
  refusal(403, "forbidden"),
  refusal(426, "upgrade_required"),
  refusal(415, "unsupported_media_type"),
  refusal(401, "unauthenticated"),
  refusal(413, "too_large"),
  refusal(408, "timeout"),
  refusal(400, "bad_request"),
  refusal(422, "invalid"),
  refusal(404, "not_found"),
  refusal(409, "blocked", {
    reason: Type.Union(
      ["segment_unsigned", "record_mismatch", "record_discontinuous", "no_evidence"].map((r) =>
        Type.Literal(r),
      ),
    ),
  }),
  refusal(409, "stale_revision", { currentRevision: Count }),
  refusal(409, "already_requested", { revision: Positive }),
  refusal(409, "not_acknowledged"),
  refusal(409, "not_open"),
  unavailable([
    "context",
    "request",
    "record",
    "chain",
    "storage",
    "verification",
    "submission",
    "signing",
  ]),
];

export const submit = defineRoute({
  id: "submission.submit.post",
  method: "POST",
  path: "/api/v1/submission",
  inventory: "app/api/submission/route.ts",
  access: "student_owner",
  summary:
    "The student submits the revision they saw: exactly {documentId, revision}, at most 1 KiB; " +
    "no time, text of the work or hash comes from the client. Same Origin, `ductus-protocol: 1`. The " +
    "database clock at the click is the time; the revision is reconstructed and, only when it " +
    "matches, the submission is recorded and its signed receipt returned. The first click binds: " +
    "another revision later is 409 already_requested. Another student's or a missing work is " +
    "404. 503 carries the stage and `retry-after: 5`.",
  ...SUBMIT_SHAPE,
  errors: SUBMIT_ERRORS,
});

// PIL-K-IZJAVA-SRV (owner decision of 23. 11. 2026; orchestrator review
// c.7090474307 on ductura/Institution_server#646): the refusal of a submission whose assignment
// requires a declaration the student has not confirmed for the submitted
// revision is 409 declaration_required, never 503. A new answer of
// submission.submit.post breaks its clients (scripts/check-breaking.ts), so it
// is the next major of the route under its own path; the first major stays as
// it was and refuses the same case with its 503 request. Nothing is written for
// a refused submission, and the receipt (submission-receipt-v2) is the same.
export const submitV2 = defineRoute({
  id: "submission.submit-second.post",
  method: "POST",
  path: "/api/v1/submission/v2",
  inventory: "app/api/submission/v2/route.ts",
  access: "student_owner",
  summary:
    "The second major of submission.submit.post: the same body, guards, answers and receipt, and " +
    "one more answer. While the assignment requires a declaration (declarationRequired in " +
    "student.declaration.get) and none is confirmed for the submitted revision, the submission is " +
    "refused with 409 declaration_required and nothing is written; the student confirms the " +
    "declaration and submits again. A retry alone never changes it, so it has no `retry-after`. " +
    "submission.submit.post answers the same case with 503 request.",
  ...SUBMIT_SHAPE,
  errors: [...SUBMIT_ERRORS, refusal(409, "declaration_required")],
});

// IDE-F3-SRV-PREDAJA-BLOK (Daniel 18. 12. 2026, Ductus#2074 c.7837637082: "the
// word range does not block the submission, but shows clearly when there are
// too few or too many"; it replaces the decision of 17. 12. and keeps C-31,
// C-42 and D-222): the third major answers a submission as the second and,
// when the word count of the submitted revision (the editor's count;
// footnotes are not counted) is outside the word range of the assignment
// version, adds `warnings` to the 200: each bound not met with the bound and
// the count. A null bound is none. A range that cannot be read or counted
// gives no warning and never stops the submission. A new field in the 200
// breaks the clients of the second major's closed answer
// (scripts/check-breaking.ts), so it is the next major of the route under its
// own path; v1 and v2 stay as they were and do not read the range.
const WordRangeWarning = closed({
  rule: Type.Union([Type.Literal("word_min"), Type.Literal("word_max")]),
  required: Positive,
  actual: Count,
});

export const submitV3 = defineRoute({
  id: "submission.submit-third.post",
  method: "POST",
  path: "/api/v1/submission/v3",
  inventory: "app/api/submission/v3/route.ts",
  access: "student_owner",
  summary:
    "The third major of submission.submit.post: the same body, guards, refusals and receipt as " +
    "submission.submit-second.post. The word range never refuses a submission. When the word " +
    "count of the submitted revision (footnotes not counted) is below word_min or above word_max " +
    "of the current assignment version, the 200 also carries `warnings`, each bound not met with " +
    "the bound and the count. A null bound is none. Without warnings the field is absent; a range " +
    "that cannot be read gives none and never stops the submission.",
  ...SUBMIT_SHAPE,
  responses: [
    {
      status: 200,
      description: "submitted",
      body: closed({
        status: Type.Literal("submitted"),
        receipt: SignedSubmissionReceipt,
        warnings: Type.Optional(Type.Array(WordRangeWarning, { minItems: 1, maxItems: 2 })),
      }),
    },
  ],
  errors: [...SUBMIT_ERRORS, refusal(409, "declaration_required")],
});

// ED-OGL-6-SRV (LAB-EDITOR BLOK, Ductus#2074 c.7825274188): the student's
// message to the mentor with the submission ("Poruka mentoru"). The body of
// the earlier majors is at most 1 KiB, and a larger bound on their route
// breaks their clients (scripts/check-breaking.ts), so the message is the
// next major of the route under its own path: the third major's body, guards,
// refusals, receipt and warnings, plus an optional `message` and a 32 KiB
// body (2000 code points even when every one is sent as an escaped surrogate
// pair). The server normalizes it: NFC, then trimmed; absent, null or empty
// after the trim is none. What is left is a revision text (isRevisionText, at
// most REVISION_TEXT_MAX = 2000 code points), else 422 invalid. It is
// recorded with the request to submit (evidence.submission_request_message,
// 20261225470000), and the first click binds it as it binds the revision. The
// 200 always carries `message`: the one stored with the submission, or null.
// The message is not part of the signed receipt and never reaches a log.
// There is no `kind`: sending a revision for review is
// collaboration.revision-send.post, a submission is always final.

/**
 * The stored message: a revision text (collaboration.ts RevisionText): 1 to
 * 2000 code points, no lone surrogate; NFC, trimmed, a visible character, no
 * control character but newline and tab and no bidi control are the server's.
 */
const SubmissionMessage = Type.String({
  pattern: "^(?:[\\uD800-\\uDBFF][\\uDC00-\\uDFFF]|[^\\uD800-\\uDFFF]){1,2000}(?![\\s\\S])",
});

export const submitV4 = defineRoute({
  id: "submission.submit-fourth.post",
  method: "POST",
  path: "/api/v1/submission/v4",
  inventory: "app/api/submission/v4/route.ts",
  access: "student_owner",
  summary:
    "The fourth major of submission.submit.post: the same guards, refusals, receipt and warnings as " +
    "submission.submit-third.post, and the student's message to the mentor. The body is " +
    "{documentId, revision} with an optional `message`, a string or null, at most 32 KiB. The " +
    "server normalizes the message (NFC, then trimmed); absent, null or empty is none. Over 2000 " +
    "code points, without a visible character, or with a control character other than newline " +
    "and tab or a bidi control, it is 422 invalid and nothing is written. The message is recorded " +
    "with the request to submit and, like the revision, the first click binds it. The 200 always " +
    "carries `message`, the one stored with the submission or null. It is not in the signed receipt.",
  request: {
    contentType: "application/json",
    maxBodyBytes: 32 * 1024,
    body: closed({
      documentId: SUBMIT_SHAPE.request.body.properties.documentId,
      revision: SUBMIT_SHAPE.request.body.properties.revision,
      message: Type.Optional(Type.Union([Type.String(), Type.Null()])),
    }),
  },
  responses: [
    {
      status: 200,
      description: "submitted",
      body: closed({
        status: Type.Literal("submitted"),
        receipt: SignedSubmissionReceipt,
        warnings: Type.Optional(Type.Array(WordRangeWarning, { minItems: 1, maxItems: 2 })),
        message: Type.Union([SubmissionMessage, Type.Null()]),
      }),
    },
  ],
  errors: [...SUBMIT_ERRORS, refusal(409, "declaration_required")],
});

// Port of Ductus src/server/evidence/replay-route.ts and
// src/application/evidence/replay-reader.ts at 333e163 (DAN-344, route R3;
// DAN-818): one page of the replay of a work, the exact stored bytes of its
// segments, the same JCS text for the owner and the teacher of its assignment
// (PRODUCT §5 rule 5). The server does not run the steps; the reader does
// (B-12 on the server is DAN-819). Same guards and {status: <code>} answers
// as open and commit (contract c.6912301853 on Ductus#1836).

/** Ductus MAX_REPLAY_PAGE_SEGMENTS: segments per page. */
export const MAX_REPLAY_PAGE_SEGMENTS = 256;

/** EvidenceChainHeadV2: the last listed segment and how many there are. */
export const ReplayHead = closed({ segmentHash: Sha256, segmentCount: Positive });
/** A whole UTC minute, the form of a receipt's acceptedAt. */
const ReplayMinute = Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:00\\.000Z$" });

/** The request of both replay routes. */
const REPLAY_REQUEST = {
  contentType: "application/json",
  maxBodyBytes: 1024,
  // The first page has no head; every later page has the head the first one reported.
  body: Type.Union([
    closed({ documentId: Type.String(), from: Type.Literal(0) }),
    closed({ documentId: Type.String(), from: Positive, head: ReplayHead }),
  ]),
} as const;
const ReplayResolutions = Type.Record(
  Type.String({ pattern: "^[0-9a-f]{64}$" }),
  closed({ kind: Type.Literal("keep_local"), conflictBaseRevision: Count }),
  {
    additionalProperties: false,
    description:
      "Per segment hash on this page whose revision was committed over a conflict: " +
      "the text of the committing device was kept over revision conflictBaseRevision. " +
      "A segment without an entry resolved no conflict; the same for owner and teacher. " +
      "Sent on every page since 1.193.0.",
  },
);
const ReplayRestores = Type.Record(
  Type.String({ pattern: "^[0-9a-f]{64}$" }),
  closed({
    kind: Type.Literal("restore"),
    revision: Positive,
    restoredFromRevision: Positive,
  }),
  {
    additionalProperties: false,
    description:
      "Per segment hash on this page whose revision the server recorded as a restore " +
      "of an earlier version (work.restore.post): the revision the segment committed " +
      "and restoredFromRevision, the earlier revision whose text it put back, always " +
      "lower. Named only for a segment whose last change has the shape of a restore " +
      "(source unattributed), so the segment's last change is the restore, to be shown " +
      "as one, never as typing or a paste. A segment without an entry is not shown as a " +
      "restore; the same for owner and teacher. Sent on every page since 1.350.0.",
  },
);
const ReplaySuggestions = Type.Record(
  Type.String({ pattern: "^[0-9a-f]{64}$" }),
  closed({
    kind: Type.Literal("accepted_suggestion"),
    suggestionId: Type.String({
      pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
    }),
    authorRole: Type.Literal("teacher"),
    anchor: closed({
      nodeId: Type.String(),
      quote: Type.String(),
      prefix: Type.String(),
      suffix: Type.String(),
      startHint: Type.Integer(),
      endHint: Type.Integer(),
    }),
    beforeRevision: Count,
  }),
  {
    additionalProperties: false,
    description:
      "Per segment hash on this page whose revision is exactly a teacher's suggestion " +
      "the student owner accepted and applied (an event of the writing log): the id of " +
      "the suggestion, the role of its author in the relation to the work (never the " +
      "author), the anchor it was made on and `beforeRevision`, the version before the " +
      "suggestion. The student's own commit binds it; the teacher writes neither the " +
      "document nor the chain. A segment without an entry holds no accepted suggestion; " +
      "the same for owner and teacher. Since 1.345.0.",
  },
);
const REPLAY_ERRORS = [
  refusal(403, "forbidden"),
  refusal(426, "upgrade_required"),
  refusal(415, "unsupported_media_type"),
  refusal(401, "unauthenticated"),
  refusal(413, "too_large"),
  refusal(408, "timeout"),
  refusal(400, "bad_request"),
  refusal(422, "invalid"),
  refusal(404, "not_found"),
  refusal(409, "record_changed"),
  unavailable(["context", "storage"]),
];
/** What both replay routes say of a page, besides who and in which session. */
const REPLAY_PAGE = {
  segmentCount: Count,
  head: Type.Union([ReplayHead, Type.Null()]),
  from: Count,
  next: Type.Union([Positive, Type.Null()]),
  /** Only on the first page: the canonical document before the first change. */
  startDocument: Type.Union([Type.String(), Type.Null()]),
  /** Exact canonical segment texts, at least one unless the record is empty. */
  segments: Type.Array(Type.String(), { maxItems: MAX_REPLAY_PAGE_SEGMENTS }),
  /** Per chain break on this page: the checkpoint text the replay resumes from. */
  resumeDocuments: Type.Record(Type.String({ pattern: "^[0-9a-f]{64}$" }), Type.String(), {
    additionalProperties: false,
  }),
};
const REPLAY_SESSION = {
  number: Positive,
  firstIndex: Count,
  lastIndex: Count,
  startedAt: ReplayMinute,
  endedAt: ReplayMinute,
};

export const replay = defineRoute({
  id: "evidence.replay.post",
  method: "POST",
  path: "/api/v1/evidence/replay",
  inventory: "app/api/evidence/replay/route.ts",
  access: "owner_or_course_teacher",
  summary:
    "One page of the replay of a work: the verified stored bytes of its segments in chain order, " +
    "as the JCS text of the page. The body is exactly {documentId, from: 0} for the first page " +
    "and {documentId, from, head} for every later one, with the head the first page reported; " +
    "any other shape is 422. Same Origin, `ductus-protocol: 1`. A work the caller may not read, " +
    "an id that cannot exist or a page past the end is 404. A record that no longer ends at " +
    "`head` is 409 record_changed (read again from the first page); a record that does not " +
    "verify is 503, never a partial page.",
  request: REPLAY_REQUEST,
  responses: [
    {
      status: 200,
      description: "one page, its JCS text unchanged",
      body: closed({
        replayFormat: Type.Literal("ductus-evidence-replay-v1"),
        ...REPLAY_PAGE,
        // F4-EDI-R05-SRV (B2): per segment on this page committed over a conflict.
        // Optional for clients of older versions; this server always sends it.
        resolutions: Type.Optional(ReplayResolutions),
        // SRV-VRACANJE-VERZIJE-DNEVNIK: per segment on this page whose revision was recorded
        // as a restore of an earlier version. Optional for clients of older versions; this
        // server always sends it.
        restores: Type.Optional(ReplayRestores),
        // REPRO-SESIJE-SRV (D-239): the writing sessions of the whole record, first page only.
        // Optional for clients of older versions; this server always sends it.
        sessions: Type.Optional(
          Type.Array(closed(REPLAY_SESSION), {
            description:
              "The writing sessions of the record up to `head`, in chain order: a run of " +
              "consecutive segments written in one opening of the work. `number` counts from 1; " +
              "`firstIndex` and `lastIndex` are segment indices of the record (as `from`); " +
              "`startedAt` and `endedAt` are the whole UTC minutes in which the server accepted " +
              "the first and the last segment of the session. Filled on the first page only " +
              "(empty on every later page and for a record without segments); the same for " +
              "owner and teacher. Since 1.256.0.",
          }),
        ),
        // SRV-PRIJEDLOG-DNEVNIK: per segment on this page whose revision holds an accepted
        // teacher's suggestion. Optional for clients of older versions; this server always sends it.
        suggestions: Type.Optional(ReplaySuggestions),
        // R-132, R-169: per segment on this page, when the server accepted it. Optional for
        // clients of older versions; this server always sends it.
        arrivals: Type.Optional(
          Type.Record(
            Type.String({ pattern: "^[0-9a-f]{64}$" }),
            closed({ receivedAt: ReplayMinute, late: Type.Boolean() }),
            {
              additionalProperties: false,
              description:
                "Per segment hash on this page, every one of them: `receivedAt`, the whole UTC " +
                "minute in which the server accepted the segment, and `late`, true when it came " +
                "more than five minutes after the recording minute on the device. " +
                "The device minute is in the segment. A fact " +
                "of transport, never of the writer: no delay is named, and the order of the " +
                "record is that of the chain. The same for owner and teacher. Since 1.472.0.",
            },
          ),
        ),
        // OPORAVAK-SLANJA: per segment on this page whose commit carried the client's statement.
        // Absent when no segment of the page has one.
        stepsNotReceived: Type.Optional(
          Type.Record(
            Type.String({ pattern: "^[0-9a-f]{64}$" }),
            closed({
              statedBy: Type.Literal("client"),
              interruption: Type.Optional(ClientInterruption(INTERRUPTION_READ)),
            }),
            {
              additionalProperties: false,
              description:
                "Per segment hash on this page whose commit carried `stepsNotReceived`: the " +
                "client stated that earlier steps from the device were not received. It is the " +
                "client's own statement and names no number of steps and nothing of " +
                "the writer. Present only when a segment of the page has it; the same for owner " +
                "and teacher. Since 1.505.0.",
            },
          ),
        ),
      }),
    },
  ],
  errors: REPLAY_ERRORS,
});

/** A person of a shared work, only within this record: 16 hex characters. */
const ReplayPersonLabel = Type.String({ pattern: "^[0-9a-f]{16}$" });

export const replayAuthors = defineRoute({
  id: "evidence.replay-authors.post",
  method: "POST",
  path: "/api/v1/evidence/replay-authors",
  inventory: "app/api/evidence/replay-authors/route.ts",
  access: "owner_or_course_teacher",
  summary:
    "One page of the replay of a work with the person who sent each segment. The request, the " +
    "guards, the page, `head` and every refusal are those of evidence.replay.post; `authors` " +
    "names one person per segment of the page. The author is the person signed in when the " +
    "server accepted the segment, never a value of the device. While names are hidden from the " +
    "teacher the work is 404, as for evidence.replay.post. A record with a segment whose author " +
    "is not known is 503, never a partial page. No answer counts, measures or ranks people. " +
    "Since 1.516.0.",
  request: REPLAY_REQUEST,
  responses: [
    {
      status: 200,
      description: "one page, its JCS text unchanged",
      body: closed({
        replayFormat: Type.Literal("ductura.replay-authors.v1"),
        notice: Type.Literal("not_authorship_evidence", {
          description: "Who sent a segment is not evidence of who thought of its text.",
        }),
        ...REPLAY_PAGE,
        resolutions: ReplayResolutions,
        restores: ReplayRestores,
        suggestions: ReplaySuggestions,
        persons: Type.Array(
          Type.Union([
            closed({
              person: ReplayPersonLabel,
              givenName: Type.String({ minLength: 1 }),
              familyName: Type.String({ minLength: 1 }),
            }),
            closed({
              person: ReplayPersonLabel,
              givenName: Type.Null(),
              familyName: Type.Null(),
            }),
          ]),
          {
            description:
              "Everyone who sent a segment of the record up to `head`, the same on every page, in " +
              "alphabetical order. Both names are null when the account has no stored name; such " +
              "people stand last. `person` tells apart two people of the same name or without " +
              "one; it means nothing outside this record.",
          },
        ),
        authors: Type.Array(closed({ person: ReplayPersonLabel, session: Positive }), {
          maxItems: MAX_REPLAY_PAGE_SEGMENTS,
          description:
            "One entry per segment of this page, in the order of `segments`: its person and the " +
            "`number` of its session.",
        }),
        sessions: Type.Array(closed({ ...REPLAY_SESSION, person: ReplayPersonLabel }), {
          description:
            "The writing sessions of each person up to `head`: the segments one person sent in " +
            "one opening of the work, so sessions of two people may overlap. Times are whole UTC " +
            "minutes. Filled on the first page only.",
        }),
      }),
    },
  ],
  errors: REPLAY_ERRORS,
});

// IP-6 (docs/contracts/work-team-v1.md, "Dohvat promjena"): the changes of a team's
// shared document after a revision, for a present member of the team.
/** Changes per page; the client asks for no size of its own. */
export const MAX_TEAM_CHANGES_PER_PAGE = 256;

const AuthorName = Type.String({ minLength: 1, maxLength: 200 });

export const teamChanges = defineRoute({
  id: "evidence.team-changes.post",
  method: "POST",
  path: "/api/v1/evidence/team-changes",
  inventory: "app/api/evidence/team-changes/route.ts",
  access: "student_enrolled",
  summary:
    "The changes of a team's shared document after revision `fromRevision`, for a present member " +
    "of the team: the exact stored segment texts in chain order, each with the member whose " +
    "session sent it. The body is exactly {documentId, fromRevision}, the revision as decimal " +
    'digits ("0" for the whole record); any other shape is 422. Same Origin, `ductus-protocol: ' +
    "1`. When nothing is new the list is empty. While `hasMore` is true, ask again from the last " +
    "revision of the page. Everyone but a present member gets 404, and so does every member while " +
    "the institution has teams switched off. While a submission stands the record ends at the " +
    "submitted revision. A revision past the end of the record is 409 record_changed, never an " +
    "empty list; a segment that does not verify is 503, never a shorter page. Since 1.459.0.",
  request: {
    contentType: "application/json",
    maxBodyBytes: 1024,
    body: closed({
      documentId: Type.String(),
      fromRevision: Type.String({
        pattern: "^(?:0|[1-9][0-9]{0,15})$",
        description: "The last revision the client has, as decimal digits; at most 2^53-1.",
      }),
    }),
  },
  responses: [
    {
      status: 200,
      description: "the changes after `fromRevision`, as many as one page holds",
      body: closed({
        format: Type.Literal("ductura.team-changes.v1"),
        /** The author of a change is the source of the change, not a claim of authorship. */
        notice: Type.Literal("not_authorship_evidence"),
        /** Where the record ends for this reader; null hash only for an empty record. */
        headRevision: Count,
        headSegmentHash: Type.Union([Sha256, Type.Null()]),
        /** The segment of `fromRevision`, the predecessor of the first change; null at 0. */
        baseSegmentHash: Type.Union([Sha256, Type.Null()]),
        changes: Type.Array(
          closed({
            revision: Positive,
            segmentHash: Sha256,
            /** The exact canonical segment text. */
            segment: Type.String(),
            /** The member whose session sent the change, from the server's own record. */
            author: closed({ givenName: AuthorName, familyName: AuthorName }),
          }),
          { maxItems: MAX_TEAM_CHANGES_PER_PAGE },
        ),
        hasMore: Type.Boolean(),
      }),
    },
  ],
  errors: [
    refusal(403, "forbidden"),
    refusal(426, "upgrade_required"),
    refusal(415, "unsupported_media_type"),
    refusal(401, "unauthenticated"),
    refusal(413, "too_large"),
    refusal(408, "timeout"),
    refusal(400, "bad_request"),
    refusal(422, "invalid"),
    refusal(404, "not_found"),
    refusal(409, "record_changed"),
    unavailable(["context", "storage"]),
  ],
});

export const evidenceRoutes = [
  open,
  commit,
  commitV4,
  commitPaste,
  submit,
  submitV2,
  submitV3,
  submitV4,
  replay,
  replayAuthors,
  teamChanges,
] as const;
