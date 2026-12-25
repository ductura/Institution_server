// NF-S-EVID-IZVOZ-SRV: the files of the export of one work's evidence up to
// its last confirmed revision, built and then checked with the same function
// as the offline check (verifyEvidenceExport) before anything leaves. Only the
// evidence class goes in (PRODUCT §5 rule 4, §9): the stored segments, each
// with its whole-minute device times and its author's events (editor, paste
// with its size, import with its manifest hash, AI transfer with its hash),
// the signed receipt v2 of each (the minute the server accepted it, kept apart
// from the device time, so work done offline stays recognisable as such,
// rule 10), the receipt keys and the student's own explanations, to the
// minute. Never the per-change timing class, the live view or the student's
// own history of the work (rule 7). The same input gives the same bytes.
import {
  canonicalizeJcs,
  type EvidenceDomainKey,
  type JcsJsonValue,
  type SignedEvidenceReceiptV2,
} from "../../domain/index.ts";

import {
  EVIDENCE_EXPORT_CHAIN_FORMAT,
  EVIDENCE_EXPORT_FILES as FILES,
  EVIDENCE_EXPORT_FORMAT,
  MAX_EVIDENCE_EXPORT_BYTES,
  MAX_EVIDENCE_EXPORT_SEGMENTS,
  receiptFileName,
  segmentFileName,
  type EvidenceExportChain,
  type EvidenceExportFile,
  type EvidenceExportHead,
  type EvidenceExportManifest,
  type EvidenceExportNote,
  type EvidenceExportNotice,
} from "./format.ts";
import { createReceiptRunVerifier } from "../receipt-run/index.ts";
import { verifyEvidenceExport, type EvidenceExportProblem } from "./verify.ts";

/** One explanation as the database gives it; `createdAt` is any canonical instant. */
export type EvidenceExportNoteInput = Omit<EvidenceExportNote, "createdAt"> & {
  readonly createdAt: string;
};

export type EvidenceExportInput = {
  readonly documentId: string;
  readonly evidencePackageId: string;
  /** The stored bytes of each segment, in chain order. */
  readonly segments: readonly Uint8Array[];
  /** The signed receipt v2 of each segment, in the same order. */
  readonly receipts: readonly SignedEvidenceReceiptV2[];
  readonly keys: readonly EvidenceDomainKey[];
  readonly notes: readonly EvidenceExportNoteInput[];
  /** The canonical starting document when the record does not start at a revision 0. */
  readonly initialDocument: string | null;
  readonly notice: EvidenceExportNotice;
};

export type EvidenceExportBuild =
  | {
      readonly status: "built";
      /** The files in the order of the ZIP: the manifest first, then by name. */
      readonly files: readonly EvidenceExportFile[];
      readonly head: EvidenceExportHead | null;
    }
  | {
      readonly status: "refused";
      readonly reason: EvidenceExportProblem | "too_many_segments" | "too_large" | "count_mismatch";
    };

const MINUTE_MS = 60_000;
const utf8 = new TextEncoder();
const jcs = (value: unknown) => utf8.encode(canonicalizeJcs(value as JcsJsonValue));

/** The whole UTC minute an instant falls in (PRODUCT §9), in the receipt's own form. */
export function wholeMinute(instant: string): string {
  const ms = Date.parse(instant);
  if (!Number.isFinite(ms)) throw new Error("not an instant");
  return new Date(Math.floor(ms / MINUTE_MS) * MINUTE_MS).toISOString();
}

/** The notice file: plain text in the catalogue's words, one paragraph per text. */
export function noticeText(notice: EvidenceExportNotice): string {
  return `${[notice.notSubmission, notice.integrity, notice.times, notice.contents, notice.check].join("\n\n")}\n`;
}

async function hexSha256(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>);
  return Buffer.from(digest).toString("hex");
}

/** The files of the export, checked by verifyEvidenceExport before they are answered. */
export async function buildEvidenceExport(
  input: EvidenceExportInput,
): Promise<EvidenceExportBuild> {
  const count = input.segments.length;
  if (count > MAX_EVIDENCE_EXPORT_SEGMENTS)
    return { status: "refused", reason: "too_many_segments" };
  if (input.receipts.length !== count) return { status: "refused", reason: "count_mismatch" };

  const last = input.segments[count - 1];
  const head: EvidenceExportHead | null =
    last === undefined ? null : { segmentHash: await hexSha256(last), segmentCount: count };

  const body = new Map<string, Uint8Array>();
  const segmentNames = input.segments.map((_, index) => segmentFileName(index));
  const receiptNames = input.receipts.map((_, index) => receiptFileName(index));
  input.segments.forEach((bytes, index) => body.set(segmentNames[index]!, bytes));
  input.receipts.forEach((receipt, index) => body.set(receiptNames[index]!, jcs(receipt)));
  const chain: EvidenceExportChain = {
    format: EVIDENCE_EXPORT_CHAIN_FORMAT,
    segments: segmentNames,
    receipts: receiptNames,
    head,
    initialDocument: input.initialDocument === null ? null : FILES.initialDocument,
    merkle: null,
  };
  body.set(FILES.chain, jcs(chain));
  if (input.initialDocument !== null)
    body.set(FILES.initialDocument, utf8.encode(input.initialDocument));
  body.set(FILES.keys, jcs(input.keys));
  const notes: EvidenceExportNote[] = input.notes.map((note) => ({
    id: note.id,
    eventId: note.eventId,
    context: note.context,
    text: note.text,
    supersedes: note.supersedes,
    createdAt: wholeMinute(note.createdAt),
  }));
  body.set(FILES.notes, jcs(notes));
  body.set(FILES.notice, utf8.encode(noticeText(input.notice)));

  let total = 0;
  for (const bytes of body.values()) total += bytes.byteLength;
  if (total > MAX_EVIDENCE_EXPORT_BYTES) return { status: "refused", reason: "too_large" };

  // Code point order, as the manifest lists them.
  const names = [...body.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const manifest: EvidenceExportManifest = {
    format: EVIDENCE_EXPORT_FORMAT,
    submission: false,
    documentId: input.documentId,
    evidencePackageId: input.evidencePackageId,
    head,
    files: await Promise.all(
      names.map(async (name) => {
        const bytes = body.get(name)!;
        return { name, sha256: await hexSha256(bytes), bytes: bytes.byteLength };
      }),
    ),
  };
  const files: EvidenceExportFile[] = [
    { name: FILES.manifest, data: jcs(manifest) },
    ...names.map((name) => ({ name, data: body.get(name)! })),
  ];

  const check = await verifyEvidenceExport(
    new Map(files.map((file) => [file.name, file.data])),
    createReceiptRunVerifier(),
  );
  if (!check.ok) return { status: "refused", reason: check.problem };
  return { status: "built", files, head };
}
