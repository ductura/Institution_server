// NF-S-EVID-IZVOZ-SRV: the export of one work's evidence for its owner, read
// through ports so the HTTP layer hands in the adapters. The source (bound to
// the session) decides access; the export ends at the last segment whose
// receipt is signed, the last confirmed revision. The segment bytes come from
// the institution's store under the institution the source names, never one
// from the request. Every failure is whole: no partial export ever leaves.
import type {
  EventDisputes,
  EvidenceExportReader,
  SubmittedUnderReader,
} from "../../database/index.ts";
import {
  orderedReads,
  digestEvidenceReceiptPayloadV2,
  REVISION_ZERO_SHA256,
  REVISION_ZERO_V2_SHA256,
  REVISION_ZERO_V3_SHA256,
  verifyCanonicalEvidencePayloadV2,
  type SignedEvidenceReceiptV2,
} from "../../domain/index.ts";
import type { InstitutionEvidencePayloadReader } from "../../external/storage/index.ts";

import {
  buildEvidenceExport,
  type EvidenceExportBuild,
  type EvidenceExportNoteInput,
} from "./build.ts";
import {
  MAX_EVIDENCE_EXPORT_BYTES,
  type EvidenceExportFile,
  type EvidenceExportHead,
  type EvidenceExportNotice,
} from "./format.ts";

/** The student's explanations of the work, as server/database/event-explanations lists them. */
export type EvidenceExportNotesReader = (
  token: string,
  documentId: string,
) => Promise<
  | { readonly status: "read"; readonly records: readonly EvidenceExportNoteInput[] }
  | { readonly status: "unauthorized" | "not_found" }
>;

export type EvidenceExportDeps = {
  /** Already bound to main's withActor; decides access and lists the record. */
  readonly read: EvidenceExportReader;
  /** The canonical body of the work's document with this hash, or null (commit-history.ts). */
  readonly documentAt: (token: string, documentId: string, hash: string) => Promise<string | null>;
  readonly notes: EvidenceExportNotesReader;
  readonly disputes: EventDisputes["listForWork"];
  /** R-73: the version and the rules every submission of the work was taken under. */
  readonly submittedUnder: SubmittedUnderReader;
  /** Storage of every institution; bound here to the institution the source names. */
  readonly payloads: InstitutionEvidencePayloadReader;
  readonly notice: EvidenceExportNotice;
};

export type EvidenceExportResult =
  | {
      readonly status: "built";
      readonly files: readonly EvidenceExportFile[];
      readonly head: EvidenceExportHead | null;
    }
  | { readonly status: "not_found" }
  | { readonly status: "unauthenticated" }
  /** A closed code for the server's own log, never shown. */
  | { readonly status: "unavailable"; readonly reason: string };

/** Revision 0 of each document version: a record starting there needs no starting document. */
const REVISION_ZEROS: ReadonlySet<string> = new Set([
  REVISION_ZERO_SHA256,
  REVISION_ZERO_V2_SHA256,
  REVISION_ZERO_V3_SHA256,
]);

const unavailable = (reason: string): EvidenceExportResult => ({ status: "unavailable", reason });

/** The export of `documentId` for the session `token`. */
export async function readEvidenceExport(
  deps: EvidenceExportDeps,
  token: string,
  documentId: string,
): Promise<EvidenceExportResult> {
  const read = await deps.read(token, documentId);
  if (read.status !== "found") return read;
  const { source } = read;

  // The last confirmed revision: the chain up to the first segment without a signed receipt.
  const confirmed = [];
  for (const segment of source.segments) {
    if (segment.receipt === null) break;
    confirmed.push({ segmentHash: segment.segmentHash, receipt: segment.receipt });
  }

  const receipts: SignedEvidenceReceiptV2[] = [];
  for (const { receipt } of confirmed) {
    let digest: string;
    try {
      digest = (await digestEvidenceReceiptPayloadV2(receipt.payload)).sha256;
    } catch {
      return unavailable("receipt_malformed");
    }
    receipts.push({
      payload: receipt.payload,
      payloadDigestSha256: digest,
      signature: receipt.signature,
    });
  }

  const segments: Uint8Array[] = [];
  let total = 0;
  const hashes = confirmed.map((segment) => segment.segmentHash);
  const { institutionId, evidencePackageId } = source;
  const take = orderedReads({
    to: hashes.length,
    read: (index) =>
      deps.payloads.readImmutable({
        institutionId,
        evidencePackageId,
        segmentHash: hashes[index] as string,
      }),
  });
  for (const index of hashes.keys()) {
    const stored = await take(index);
    if (stored.status !== "found") return unavailable(`storage_${stored.status}`);
    total += stored.bytes.byteLength;
    if (total > MAX_EVIDENCE_EXPORT_BYTES) return unavailable("too_large");
    segments.push(stored.bytes);
  }

  // A record that does not start at a revision 0 carries the document it starts from, when kept.
  let initialDocument: string | null = null;
  const first = segments[0];
  if (first !== undefined) {
    const verified = await verifyCanonicalEvidencePayloadV2(first);
    if (!verified.ok) return unavailable("segment_invalid");
    const start = verified.segment.initialDocumentHash;
    if (!REVISION_ZEROS.has(start)) {
      initialDocument = await deps.documentAt(token, documentId, start);
    }
  }

  const notes = await deps.notes(token, documentId);
  if (notes.status !== "read") {
    return notes.status === "unauthorized"
      ? { status: "unauthenticated" }
      : { status: "not_found" };
  }

  const disputes = await deps.disputes(token, documentId);
  if (disputes.status !== "read") {
    return disputes.status === "unauthorized"
      ? { status: "unauthenticated" }
      : { status: "not_found" };
  }

  const submitted = await deps.submittedUnder(token, documentId);
  if (submitted.status === "unauthorized") return { status: "unauthenticated" };

  const built: EvidenceExportBuild = await buildEvidenceExport({
    documentId,
    evidencePackageId: source.evidencePackageId,
    segments,
    receipts,
    keys: source.keys,
    notes: notes.records,
    disputes: disputes.records,
    gradeMarks: source.gradeMarks,
    initialDocument,
    submissions: submitted.status === "read" ? submitted.submissions : null,
    notice: deps.notice,
  });
  if (built.status === "refused") return unavailable(built.reason);
  return { status: "built", files: built.files, head: built.head };
}
