// NF-S-EVID-IZVOZ-SRV: the source of the export of one work's evidence, for
// the student who owns the work and nobody else. No new function and no new
// right: one withActor transaction of the web role reads the tables it already
// reads under RLS, whose policies give a session only its own institution's
// rows of its own principal (evidence_package_read, evidence_segment_read,
// evidence_receipt_read; 20261126100600). So another student's work, a
// teacher's request for a student's work and an unknown document all find no
// package and read alike as not_found (C-23). The receipt keys are the work's
// domain keys as the open route reads them (receiptKeys, open-work.ts).
//
// Segments are listed in chain order (sequence_from) with the first signed
// receipt of each; a segment whose receipt is still pending has none, and the
// export ends before it (the last confirmed revision). Nothing is written.
// Every row is checked before it leaves this folder; the receipts themselves
// are verified by the builder (server/evidence/evidence-export).
import {
  canonicalizeJcs,
  isEvidenceReceiptPayloadV2,
  isSha256Hex,
  type EvidenceDomainKey,
  type EvidenceReceiptPayloadV2,
  type SignatureEnvelope,
} from "../../domain/index.ts";
import { receiptKeys, type WithActor } from "../index.ts";

/** The most segments one read lists; one more makes the read too large. */
export const MAX_EXPORT_SEGMENT_ROWS = 10_000;

export type EvidenceExportSegmentRow = {
  readonly segmentHash: string;
  /** The first signed receipt v2 of the segment, or null while none is signed. */
  readonly receipt: {
    readonly payload: EvidenceReceiptPayloadV2;
    readonly signature: SignatureEnvelope;
  } | null;
};

/** OC-241: what one published grade of the work marked of its evidence package. */
export type EvidenceExportGradeMarkRow = {
  readonly gradeId: string;
  /** ISO 8601, UTC. */
  readonly publishedAt: string;
  readonly evidencePackageId: string;
  readonly segmentHash: string;
  readonly segmentCount: number;
};

export type EvidenceExportSource = {
  readonly institutionId: string;
  readonly evidencePackageId: string;
  readonly segments: readonly EvidenceExportSegmentRow[];
  readonly keys: readonly EvidenceDomainKey[];
  /** The marks of the published grades, oldest first; a grade without one is not listed. */
  readonly gradeMarks: readonly EvidenceExportGradeMarkRow[];
};

export type EvidenceExportUnavailableReason =
  | "package_malformed"
  | "segment_malformed"
  | "receipt_malformed"
  | "key_malformed"
  | "grade_mark_malformed"
  | "too_many_segments";

export type EvidenceExportSourceRead =
  | { readonly status: "found"; readonly source: EvidenceExportSource }
  | { readonly status: "not_found" }
  | { readonly status: "unauthenticated" }
  /** The reason is a closed code for the server's own record, never for the answer. */
  | { readonly status: "unavailable"; readonly reason: EvidenceExportUnavailableReason };

/** The source of the work `documentId` for the session `token`. */
export type EvidenceExportReader = (
  token: string,
  documentId: string,
) => Promise<EvidenceExportSourceRead>;

type Row = Record<string, unknown>;

const ACTOR_SQL = `SELECT app.current_user_id()::text AS "userId"`;
// The first package of the document, as the open route takes it (open-work.ts).
const PACKAGE_SQL = `SELECT p.id AS "packageId", p.institution_id::text AS "institutionId",
       p.evidence_domain_id::text AS "domainId"
  FROM evidence.package p
 WHERE p.document_id = $1
 ORDER BY p.created_at, p.id LIMIT 1`;
const SEGMENTS_SQL = `SELECT s.segment_hash AS "segmentHash", r.receipt_payload AS "payload", r.signature
  FROM evidence.segment s
  LEFT JOIN LATERAL (
    SELECT x.receipt_payload, x.signature
      FROM evidence.receipt x
     WHERE x.segment_id = s.id AND x.evidence_package_id = s.evidence_package_id
       AND x.institution_id = s.institution_id AND x.status = 'signed'
     ORDER BY x.created_at, x.id LIMIT 1) r ON true
 WHERE s.evidence_package_id = $1 AND s.institution_id = $2::uuid
 ORDER BY s.sequence_from
 LIMIT ${MAX_EXPORT_SEGMENT_ROWS + 1}`;

const GRADE_MARKS_SQL = `SELECT grade_id::text AS "gradeId", published_at AS "publishedAt",
       evidence_package_id AS "evidencePackageId", segment_hash AS "segmentHash",
       segment_count AS "segmentCount"
  FROM collaboration.read_work_grade_marks($1)`;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const DOCUMENT_ID_MAX = 256;
const CONTROL = /\p{Cc}/u;
const NOT_FOUND = { status: "not_found" } as const;
const unavailable = (reason: EvidenceExportUnavailableReason) =>
  ({ status: "unavailable", reason }) as const;

/** The signature envelope in one fixed key order, or null when it is not one. */
function envelopeOf(value: unknown): SignatureEnvelope | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const { algorithm, keyId, keyVersion, signatureEncoding, signatureBase64Url } = value as Row;
  if (
    Object.keys(value).length !== 5 ||
    algorithm !== "Ed25519" ||
    typeof keyId !== "string" ||
    typeof keyVersion !== "string" ||
    signatureEncoding !== "raw" ||
    typeof signatureBase64Url !== "string"
  ) {
    return null;
  }
  return { algorithm, keyId, keyVersion, signatureEncoding, signatureBase64Url };
}

/** A receipt payload stored as its own JCS, or null. */
function payloadOf(value: unknown): EvidenceReceiptPayloadV2 | null {
  if (typeof value !== "string") return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return null;
  }
  return isEvidenceReceiptPayloadV2(parsed) && canonicalizeJcs(parsed) === value ? parsed : null;
}

function gradeMarkOf(row: Row): EvidenceExportGradeMarkRow | null {
  const { gradeId, publishedAt, evidencePackageId, segmentHash, segmentCount } = row;
  if (
    typeof gradeId !== "string" ||
    !UUID.test(gradeId) ||
    !(publishedAt instanceof Date) ||
    !Number.isFinite(publishedAt.getTime()) ||
    typeof evidencePackageId !== "string" ||
    !isSha256Hex(segmentHash) ||
    !Number.isSafeInteger(segmentCount) ||
    (segmentCount as number) < 1
  ) {
    return null;
  }
  return {
    gradeId,
    publishedAt: publishedAt.toISOString(),
    evidencePackageId,
    segmentHash,
    segmentCount: segmentCount as number,
  };
}

/** The reader over main's application withActor; the token is only presented, never a parameter. */
export function createEvidenceExportReader(withActor: WithActor): EvidenceExportReader {
  return async (token, documentId) => {
    if (
      documentId.length === 0 ||
      documentId.length > DOCUMENT_ID_MAX ||
      CONTROL.test(documentId) ||
      documentId !== documentId.trim()
    ) {
      return NOT_FOUND;
    }
    return withActor<EvidenceExportSourceRead>(token, async (tx) => {
      const actor = (await tx.query<Row>(ACTOR_SQL)).rows;
      if (actor.length !== 1 || typeof actor[0]?.userId !== "string") {
        return { status: "unauthenticated" };
      }
      const packages = (await tx.query<Row>(PACKAGE_SQL, [documentId])).rows;
      if (packages.length === 0) return NOT_FOUND;
      const { packageId, institutionId, domainId } = packages[0]!;
      if (
        typeof packageId !== "string" ||
        typeof institutionId !== "string" ||
        !UUID.test(institutionId) ||
        typeof domainId !== "string" ||
        !UUID.test(domainId)
      ) {
        return unavailable("package_malformed");
      }
      const rows = (await tx.query<Row>(SEGMENTS_SQL, [packageId, institutionId])).rows;
      if (rows.length > MAX_EXPORT_SEGMENT_ROWS) return unavailable("too_many_segments");
      const segments: EvidenceExportSegmentRow[] = [];
      for (const row of rows) {
        if (!isSha256Hex(row.segmentHash)) return unavailable("segment_malformed");
        if (row.payload === null && row.signature === null) {
          segments.push({ segmentHash: row.segmentHash, receipt: null });
          continue;
        }
        const payload = payloadOf(row.payload);
        const signature = envelopeOf(row.signature);
        if (
          payload === null ||
          signature === null ||
          payload.segmentHash !== row.segmentHash ||
          payload.evidencePackageId !== packageId ||
          payload.evidenceDomainId !== domainId ||
          payload.documentId !== documentId
        ) {
          return unavailable("receipt_malformed");
        }
        segments.push({ segmentHash: row.segmentHash, receipt: { payload, signature } });
      }
      const keys = await receiptKeys(tx, domainId);
      if (keys === null) return unavailable("key_malformed");
      const gradeMarks: EvidenceExportGradeMarkRow[] = [];
      for (const row of (await tx.query<Row>(GRADE_MARKS_SQL, [documentId])).rows) {
        const mark = gradeMarkOf(row);
        if (mark === null) return unavailable("grade_mark_malformed");
        gradeMarks.push(mark);
      }
      return {
        status: "found",
        source: { institutionId, evidencePackageId: packageId, segments, keys, gradeMarks },
      };
    });
  };
}
