// NF-S-EVID-IZVOZ-SRV: the files of the export of one work's evidence up to
// its last confirmed revision, built and then checked with the same function
// as the offline check (verifyEvidenceExport) before anything leaves. Only the
// evidence class goes in (PRODUCT §5 rule 4, §9): the stored segments, each
// with its whole-minute device times and its author's events (editor, paste
// with its size, import with its manifest hash, AI transfer with its hash),
// the signed receipt v2 of each (the minute the server accepted it, kept apart
// from the device time, so work done offline stays recognisable as such,
// rule 10), the receipt keys and the student's own explanations, amendments and disputes, to the
// minute. Never the per-change timing class, the live view or the student's
// own history of the work (rule 7). The same input gives the same bytes.
import type { EventDispute, SubmittedUnder } from "../../database/index.ts";
import {
  canonicalizeJcs,
  findEvidenceBreakV2,
  REVISION_ZERO_SHA256,
  REVISION_ZERO_V2_SHA256,
  REVISION_ZERO_V3_SHA256,
  REVISION_ZERO_V4_SHA256,
  REVISION_ZERO_V5_SHA256,
  SHEET_REVISION_ZERO_SHA256,
  SLIDES_REVISION_ZERO_SHA256,
  verifyCanonicalEvidencePayloadV2,
  type EvidenceDomainKey,
  type JcsJsonValue,
  type SignedEvidenceReceiptV2,
  type VerifiedEvidencePayloadV2,
} from "../../domain/index.ts";

import {
  EVIDENCE_EXPORT_CHAIN_FORMAT,
  EVIDENCE_EXPORT_DISPUTES_FORMAT,
  EVIDENCE_EXPORT_FILES as FILES,
  EVIDENCE_EXPORT_FORMAT,
  MAX_EVIDENCE_EXPORT_BYTES,
  MAX_EVIDENCE_EXPORT_FILE_BYTES as MAX,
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
import {
  checkGradeMarks,
  EVIDENCE_EXPORT_GRADE_MARKS_FORMAT,
  MAX_GRADE_MARKS,
  type EvidenceGradeMark,
} from "./grade-marks.ts";
import { provenanceCrate } from "./provenance-crate.ts";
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
  readonly disputes: readonly EventDispute[];
  /** OC-241: what each published grade marked; the time of any precision, kept to the minute. */
  readonly gradeMarks: readonly EvidenceGradeMark[];
  /** The canonical starting document when the record does not start at a revision 0. */
  readonly initialDocument: string | null;
  /** What every submission was taken under, the oldest first; null: the list is not available. */
  readonly submissions: readonly SubmittedUnder[] | null;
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

/** The most bytes the submissions take in the notice, so the rules of the segments keep their place. */
const MAX_SUBMISSIONS_BYTES = 6 * 1024;
const PLAIN = /^[a-zA-Z0-9._-]+$/u;

/**
 * R-73: one line for each submission, the latest first, so a shortened list
 * loses the oldest. A value that is not a plain identifier is never printed.
 */
function submissionLines(
  submissions: readonly SubmittedUnder[] | null,
  labels: EvidenceExportNotice["versions"]["submissions"],
): string {
  if (submissions === null) return `${labels.notListed}\n`;
  if (submissions.length === 0) return `${labels.none}\n`;
  const shown = (value: string | null) =>
    value !== null && PLAIN.test(value) ? value : labels.notRecorded;
  let text = `${labels.title}\n`;
  for (const submission of submissions.toReversed()) {
    const { rules } = submission;
    const facts = [
      `${labels.submission} ${shown(submission.submissionId)}`,
      `${labels.api} ${shown(submission.apiVersion)}`,
      `${labels.components} ${shown(submission.componentsSha256)}`,
      `${labels.citationStyle} ${shown(submission.citationStyle)}`,
      `${labels.printVersion} ${shown(submission.printVersion?.toString() ?? null)}`,
      ...(rules === null
        ? []
        : [
            `${labels.release} ${shown(rules.release)}`,
            `${labels.profile} ${shown(rules.profileId)}`,
          ]),
    ];
    const line = `${facts.join("; ")}\n`;
    if (utf8.encode(text + line).byteLength > MAX_SUBMISSIONS_BYTES)
      return `${text}${labels.shortened}\n`;
    text += line;
  }
  return text;
}

/**
 * The empty revision 0 of every kind of work. The starting document of a work
 * opened at one of them says nothing of an earlier text, even when it is in
 * the export (the server keeps the empty document of a v4 or v5 work).
 */
const EMPTY_STARTS: ReadonlySet<string> = new Set([
  REVISION_ZERO_SHA256,
  REVISION_ZERO_V2_SHA256,
  REVISION_ZERO_V3_SHA256,
  REVISION_ZERO_V4_SHA256,
  REVISION_ZERO_V5_SHA256,
  SHEET_REVISION_ZERO_SHA256,
  SLIDES_REVISION_ZERO_SHA256,
]);

/** What the record starts from: an empty work, a text in the export, or one that was not kept. */
type RecordStart = "empty" | "stored" | "not_kept";

/**
 * R-35: one line for each of the nine questions. The texts say only what the
 * builder checks before the export leaves (verifyEvidenceExport) and what
 * nobody can read from it; the gaps are counted here, never judged.
 */
function qualityLines(
  labels: EvidenceExportNotice["quality"],
  record: { readonly gaps: number; readonly start: RecordStart },
): string {
  const complete = [
    labels.complete,
    `${labels.gaps} ${record.gaps}.`,
    ...(record.start === "stored" ? [labels.start] : []),
    ...(record.start === "not_kept" ? [labels.startNotKept] : []),
  ].join(" ");
  return [
    labels.title,
    labels.attributable,
    labels.legible,
    labels.contemporaneous,
    labels.original,
    labels.accurate,
    complete,
    labels.consistent,
    labels.enduring,
    labels.available,
  ].join("\n");
}

// Keep each observed combination together, in first occurrence order. The
// profile id can contain arbitrary text. Only print plain identifiers here.
// The builder still checks the entire chain and its receipts before release.
async function versionedNotice(
  input: EvidenceExportInput,
  hashes: readonly string[],
): Promise<Uint8Array | null> {
  const { notice, segments } = input;
  const labels = notice.versions;
  const combinations = new Set<string>();
  let shortened = false;
  let gaps = 0;
  let start: RecordStart = "empty";
  let previous: { sequenceTo: number; finalDocumentHash: string } | null = null;
  for (const [index, bytes] of segments.entries()) {
    const verified = await verifyCanonicalEvidencePayloadV2(bytes);
    if (!verified.ok) return null;
    const { segment } = verified;
    // The first event of a record has the number 1; the start has no document to compare with.
    const from = previous ?? { sequenceTo: 0, finalDocumentHash: segment.initialDocumentHash };
    if (findEvidenceBreakV2(index, from, segment) !== null) gaps += 1;
    if (previous === null && !EMPTY_STARTS.has(segment.initialDocumentHash)) {
      start = input.initialDocument === null ? "not_kept" : "stored";
    }
    previous = segment;
    const { evidenceSchema, captureContext, evidenceProfileId } = segment;
    if (PLAIN.test(evidenceProfileId)) {
      combinations.add(
        `${evidenceSchema} / ${captureContext.transactionFormat} / ${evidenceProfileId}\n`,
      );
    } else shortened = true;
  }
  const marks = checkGradeMarks(input.gradeMarks, input.evidencePackageId, hashes);
  const header =
    [
      noticeText(notice),
      `${segments.length ? qualityLines(notice.quality, { gaps, start }) : notice.quality.empty}\n`,
      `${labels.server} ${notice.serverVersion}`,
      `${labels.api} ${notice.apiVersion}`,
      `${labels.chain} ${EVIDENCE_EXPORT_CHAIN_FORMAT}`,
      labels.unknownClient,
      submissionLines(input.submissions, labels.submissions).trimEnd(),
      ...(marks.differing > 0
        ? [notice.gradeMarks.differing]
        : marks.matching > 0
          ? [notice.gradeMarks.matching]
          : []),
      segments.length ? labels.rules : labels.empty,
    ].join("\n") + "\n";
  let lines = "";
  let remaining = MAX.notice - utf8.encode(header + labels.shortened + "\n").byteLength;
  for (const line of combinations) {
    remaining -= utf8.encode(line).byteLength;
    if (remaining < 0) {
      shortened = true;
      break;
    }
    lines += line;
  }
  return utf8.encode(header + lines + (shortened ? labels.shortened + "\n" : ""));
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

  if (input.gradeMarks.length > MAX_GRADE_MARKS)
    return { status: "refused", reason: "grade_marks_malformed" };

  const hashes: string[] = [];
  for (const segment of input.segments) hashes.push(await hexSha256(segment));
  const last = hashes.at(-1);
  const head: EvidenceExportHead | null =
    last === undefined ? null : { segmentHash: last, segmentCount: count };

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
  // Keep the original notes file and manifest format. A dispute is not an explanation.
  if (input.disputes.length > 0) {
    const records = input.disputes.map(({ id, eventId, kind, text, createdAt }) => ({
      id,
      eventId,
      kind,
      text,
      createdAt: wholeMinute(createdAt),
    }));
    body.set(FILES.disputes, jcs({ format: EVIDENCE_EXPORT_DISPUTES_FORMAT, records }));
  }

  if (input.gradeMarks.length > 0) {
    const grades = input.gradeMarks.map((mark) => ({
      gradeId: mark.gradeId,
      publishedAt: wholeMinute(mark.publishedAt),
      evidencePackageId: mark.evidencePackageId,
      segmentHash: mark.segmentHash,
      segmentCount: mark.segmentCount,
    }));
    body.set(FILES.gradeMarks, jcs({ format: EVIDENCE_EXPORT_GRADE_MARKS_FORMAT, grades }));
  }

  let total = 0;
  for (const bytes of body.values()) total += bytes.byteLength;
  if (total > MAX_EVIDENCE_EXPORT_BYTES) return { status: "refused", reason: "too_large" };

  if (input.segments.some((segment) => segment.byteLength > MAX.segment))
    return { status: "refused", reason: "file_too_large" };
  const notice = await versionedNotice(input, hashes);
  if (!notice) return { status: "refused", reason: "chain_invalid" };
  if (notice.byteLength > MAX.notice) return { status: "refused", reason: "file_too_large" };
  if (total + notice.byteLength > MAX_EVIDENCE_EXPORT_BYTES)
    return { status: "refused", reason: "too_large" };
  body.set(FILES.notice, notice);

  // Code point order, as the manifest lists them.
  const byName = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  const list = (names: readonly string[]) =>
    Promise.all(
      names.map(async (name) => {
        const bytes = body.get(name)!;
        return { name, sha256: await hexSha256(bytes), bytes: bytes.byteLength };
      }),
    );
  const files = await list([...body.keys()].sort(byName));
  const verified: VerifiedEvidencePayloadV2[] = [];
  for (const bytes of input.segments) {
    const one = await verifyCanonicalEvidencePayloadV2(bytes);
    if (!one.ok) return { status: "refused", reason: "chain_invalid" };
    verified.push(one);
  }
  const crate = provenanceCrate(
    { segments: verified, receipts: input.receipts.map((receipt) => receipt.payload), files },
    input.notice.crate,
  );
  if (crate !== null) {
    if (crate.byteLength > MAX.crate) return { status: "refused", reason: "file_too_large" };
    total += notice.byteLength + crate.byteLength;
    if (total > MAX_EVIDENCE_EXPORT_BYTES) return { status: "refused", reason: "too_large" };
    body.set(FILES.crate, crate);
    files.push(...(await list([FILES.crate])));
    files.sort((a, b) => byName(a.name, b.name));
  }
  const manifest: EvidenceExportManifest = {
    format: EVIDENCE_EXPORT_FORMAT,
    submission: false,
    documentId: input.documentId,
    evidencePackageId: input.evidencePackageId,
    head,
    files,
  };
  const answer: EvidenceExportFile[] = [
    { name: FILES.manifest, data: jcs(manifest) },
    ...files.map(({ name }) => ({ name, data: body.get(name)! })),
  ];

  const check = await verifyEvidenceExport(
    new Map(answer.map((file) => [file.name, file.data])),
    createReceiptRunVerifier(),
  );
  if (!check.ok) return { status: "refused", reason: check.problem };
  return { status: "built", files: answer, head };
}
