// NF-S-EVID-IZVOZ-SRV: the offline check of an unpacked evidence export, with
// no network and no database. The builder runs it over its own output before
// anything leaves, so an export that goes out has passed it. Every check is an
// existing function of server/domain/forensics, called as the DAN-1563 chain
// check (scripts/evidence-verify --chain) calls it: the manifest names every
// file with its SHA-256; the segments form one chain to the head (JCS, hash,
// predecessor); each segment has one receipt v2 signed by a receipt key the
// export carries and bound to that segment; the explanations carry whole
// minutes only. A gap in the record is not a failure (PRODUCT §5 rule 3): it
// stays in the record as it was received. The steps are replayed by
// scripts/evidence-verify --chain over the same files (`paket.json`), which
// holds the server's step replayers. The answer is a closed code; no value of
// the export is ever echoed.
import {
  canonicalizeJcs,
  isEvidenceMinuteV2,
  isSignedEvidenceReceiptV2,
  verifyCanonicalEvidencePayloadV2,
  verifyEvidenceChainV2,
  verifySignedEvidenceReceiptV2,
  type EvidenceDomainKey,
  type SignedEvidenceReceiptV2,
  type VerifiedEvidencePayloadV2,
} from "../../domain/index.ts";

import {
  EVIDENCE_EXPORT_CHAIN_FORMAT,
  EVIDENCE_EXPORT_DISPUTES_FORMAT,
  EVIDENCE_EXPORT_FILES as FILES,
  EVIDENCE_EXPORT_FORMAT,
  MAX_EVIDENCE_EXPORT_FILE_BYTES as MAX,
  MAX_EVIDENCE_EXPORT_SEGMENTS,
  receiptFileName,
  segmentFileName,
  type EvidenceExportHead,
} from "./format.ts";
import {
  checkGradeMarks,
  readGradeMarks,
  type EvidenceGradeMark,
  type EvidenceGradeMarkCheck,
} from "./grade-marks.ts";

import { isProvenanceCrateOf } from "./provenance-crate.ts";

export type EvidenceExportProblem =
  | "manifest_malformed"
  | "not_marked_as_not_submission"
  | "file_missing"
  | "file_unexpected"
  | "file_too_large"
  | "file_mismatch"
  | "chain_malformed"
  | "chain_invalid"
  | "keys_malformed"
  | "receipt_malformed"
  | "receipt_invalid"
  | "receipt_segment_mismatch"
  | "notes_malformed"
  | "disputes_malformed"
  | "grade_marks_malformed"
  | "crate_malformed"
  | "notice_malformed"
  | "verification_unavailable";

export type EvidenceExportVerification =
  | {
      readonly ok: true;
      readonly documentId: string;
      readonly head: EvidenceExportHead | null;
      readonly segments: number;
      /** The distinct key ids that sign the receipts, in chain order of first use. */
      readonly receiptKeyIds: readonly string[];
      /**
       * OC-241: how many published grades carry a mark this package bears out, and how many one
       * it does not. The package itself is checked on its own, so a difference is not a failure
       * of the export; whoever reads the answer says so.
       */
      readonly gradeMarks: EvidenceGradeMarkCheck;
    }
  | {
      readonly ok: false;
      readonly problem: EvidenceExportProblem;
      readonly segment: number | null;
    };

const HEX64 = /^[0-9a-f]{64}$/;
const FILE_NAME = /^(?!\.{1,2}$)[A-Za-z0-9._-]{1,128}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const EVENT_ID = /^[a-z][a-z0-9_.:/-]{0,127}$/u;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const hasExactly = (value: Record<string, unknown>, keys: readonly string[]) =>
  Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));

function text(bytes: Uint8Array): string | undefined {
  // Strict UTF-8: a byte sequence that does not come back the same is not text.
  const decoded = Buffer.from(bytes).toString("utf8");
  return Buffer.from(decoded, "utf8").equals(Buffer.from(bytes)) ? decoded : undefined;
}

function parseJson(bytes: Uint8Array): unknown {
  const decoded = text(bytes);
  if (decoded === undefined) return undefined;
  try {
    return JSON.parse(decoded);
  } catch {
    return undefined;
  }
}

/** The JSON of `bytes` only when the bytes are its own JCS; else undefined. */
function parseJcs(bytes: Uint8Array): unknown {
  const value = parseJson(bytes);
  if (value === undefined) return undefined;
  try {
    return canonicalizeJcs(value as never) === text(bytes) ? value : undefined;
  } catch {
    return undefined;
  }
}

function sha256Hex(bytes: Uint8Array): Promise<string> {
  return crypto.subtle
    .digest("SHA-256", bytes as Uint8Array<ArrayBuffer>)
    .then((digest) => Buffer.from(digest).toString("hex"));
}

function isHead(value: unknown): value is EvidenceExportHead | null {
  return (
    value === null ||
    (isObject(value) &&
      hasExactly(value, ["segmentHash", "segmentCount"]) &&
      typeof value.segmentHash === "string" &&
      HEX64.test(value.segmentHash) &&
      Number.isSafeInteger(value.segmentCount) &&
      (value.segmentCount as number) >= 1)
  );
}

const sameHead = (a: EvidenceExportHead | null, b: EvidenceExportHead | null) =>
  a === null || b === null
    ? a === b
    : a.segmentHash === b.segmentHash && a.segmentCount === b.segmentCount;

type Manifest = {
  documentId: string;
  evidencePackageId: string;
  head: EvidenceExportHead | null;
  files: { name: string; sha256: string; bytes: number }[];
};

function readManifest(value: unknown): Manifest | "not_submission" | null {
  const keys = ["format", "submission", "documentId", "evidencePackageId", "head", "files"];
  if (!isObject(value) || !hasExactly(value, keys)) return null;
  if (value.format !== EVIDENCE_EXPORT_FORMAT) return null;
  if (value.submission !== false) return "not_submission";
  const { documentId, evidencePackageId, head, files } = value;
  if (typeof documentId !== "string" || documentId.length === 0 || documentId.length > 256) {
    return null;
  }
  if (typeof evidencePackageId !== "string" || evidencePackageId.length === 0) return null;
  if (!isHead(head) || !Array.isArray(files)) return null;
  let previous = "";
  for (const file of files) {
    if (
      !isObject(file) ||
      !hasExactly(file, ["name", "sha256", "bytes"]) ||
      typeof file.name !== "string" ||
      !FILE_NAME.test(file.name) ||
      file.name === FILES.manifest ||
      // Code point order, which also rules out a name listed twice.
      file.name <= previous ||
      typeof file.sha256 !== "string" ||
      !HEX64.test(file.sha256) ||
      !Number.isSafeInteger(file.bytes) ||
      (file.bytes as number) < 0
    ) {
      return null;
    }
    previous = file.name;
  }
  return { documentId, evidencePackageId, head, files: files as Manifest["files"] };
}

type Chain = { segments: string[]; receipts: string[]; head: EvidenceExportHead | null };

function readChain(value: unknown): (Chain & { initialDocument: string | null }) | null {
  const keys = ["format", "segments", "receipts", "head", "initialDocument", "merkle"];
  if (!isObject(value) || !hasExactly(value, keys)) return null;
  const { format, segments, receipts, head, initialDocument, merkle } = value;
  if (format !== EVIDENCE_EXPORT_CHAIN_FORMAT || merkle !== null || !isHead(head)) return null;
  if (!Array.isArray(segments) || !Array.isArray(receipts)) return null;
  if (segments.length > MAX_EVIDENCE_EXPORT_SEGMENTS || segments.length !== receipts.length) {
    return null;
  }
  // The names are fixed by position, so the order of the chain is the order of the names.
  if (
    !segments.every((name, index) => name === segmentFileName(index)) ||
    !receipts.every((name, index) => name === receiptFileName(index))
  ) {
    return null;
  }
  if (initialDocument !== null && initialDocument !== FILES.initialDocument) return null;
  if ((head === null) !== (segments.length === 0)) return null;
  if (head !== null && head.segmentCount !== segments.length) return null;
  return { segments, receipts, head, initialDocument };
}

function isNotes(value: unknown): boolean {
  if (!Array.isArray(value)) return false;
  return value.every(
    (note) =>
      isObject(note) &&
      hasExactly(note, ["id", "eventId", "context", "text", "supersedes", "createdAt"]) &&
      typeof note.id === "string" &&
      UUID.test(note.id) &&
      typeof note.eventId === "string" &&
      EVENT_ID.test(note.eventId) &&
      typeof note.context === "string" &&
      note.context.length > 0 &&
      (note.text === null || typeof note.text === "string") &&
      (note.supersedes === null ||
        (typeof note.supersedes === "string" && UUID.test(note.supersedes))) &&
      // PRODUCT §9: a time the student or a teacher sees is a whole minute.
      isEvidenceMinuteV2(note.createdAt),
  );
}

function isDisputes(value: unknown): boolean {
  if (
    !isObject(value) ||
    !hasExactly(value, ["format", "records"]) ||
    value.format !== EVIDENCE_EXPORT_DISPUTES_FORMAT ||
    !Array.isArray(value.records) ||
    value.records.length === 0
  )
    return false;
  const ids = new Set<string>();
  let previous = "";
  for (const row of value.records) {
    if (
      !isObject(row) ||
      !hasExactly(row, ["id", "eventId", "kind", "text", "createdAt"]) ||
      typeof row.id !== "string" ||
      !UUID.test(row.id) ||
      ids.has(row.id) ||
      typeof row.eventId !== "string" ||
      !EVENT_ID.test(row.eventId) ||
      (row.kind !== "amendment" && row.kind !== "dispute") ||
      typeof row.text !== "string" ||
      !row.text.trim() ||
      [...row.text].length > 1000 ||
      !isEvidenceMinuteV2(row.createdAt) ||
      row.createdAt < previous
    )
      return false;
    ids.add(row.id);
    previous = row.createdAt;
  }
  return true;
}

/** The receipt fields that must repeat the segment they confirm (as scripts/evidence-verify --chain). */
function receiptSegmentMismatch(
  receipt: SignedEvidenceReceiptV2,
  verified: VerifiedEvidencePayloadV2,
  previous: { hash: string; receiptId: string; domainId: string } | null,
  packageId: string,
): boolean {
  const payload = receipt.payload;
  const segment = verified.segment;
  return (
    payload.segmentHash !== verified.sha256 ||
    payload.predecessorSegmentHash !== (previous?.hash ?? null) ||
    payload.previousReceiptId !== (previous?.receiptId ?? null) ||
    payload.documentId !== segment.documentId ||
    payload.sessionId !== segment.sessionId ||
    payload.segmentId !== segment.segmentId ||
    payload.evidenceSchema !== segment.evidenceSchema ||
    payload.evidenceProfileId !== segment.evidenceProfileId ||
    payload.sequenceFrom !== segment.sequenceFrom ||
    payload.sequenceTo !== segment.sequenceTo ||
    payload.eventCount !== segment.events.length ||
    payload.payloadBytes !== verified.byteLength ||
    payload.evidencePackageId !== packageId ||
    payload.evidenceDomainId !== (previous?.domainId ?? payload.evidenceDomainId)
  );
}

type Fail = { ok: false; problem: EvidenceExportProblem; segment: number | null };
const fail = (problem: EvidenceExportProblem, segment: number | null = null): Fail => ({
  ok: false,
  problem,
  segment,
});

/**
 * Checks the unpacked export `files` (every file of the ZIP by name). Receipts
 * are checked in full unless the caller brings `verifyReceipt`: only the server
 * that builds an export does (../receipt-run), the offline check never.
 */
export async function verifyEvidenceExport(
  files: ReadonlyMap<string, Uint8Array>,
  verifyReceipt: typeof verifySignedEvidenceReceiptV2 = verifySignedEvidenceReceiptV2,
): Promise<EvidenceExportVerification> {
  try {
    const manifestBytes = files.get(FILES.manifest);
    if (manifestBytes === undefined) return fail("file_missing");
    if (manifestBytes.byteLength > MAX.manifest) return fail("file_too_large");
    const manifest = readManifest(parseJcs(manifestBytes));
    if (manifest === "not_submission") return fail("not_marked_as_not_submission");
    if (manifest === null) return fail("manifest_malformed");

    // Every listed file is there with its size and hash, and nothing else is.
    const listed = new Set(manifest.files.map((file) => file.name));
    for (const name of files.keys()) {
      if (name !== FILES.manifest && !listed.has(name)) return fail("file_unexpected");
    }
    for (const file of manifest.files) {
      const bytes = files.get(file.name);
      if (bytes === undefined) return fail("file_missing");
      if (bytes.byteLength !== file.bytes || (await sha256Hex(bytes)) !== file.sha256) {
        return fail("file_mismatch");
      }
    }
    const read = (name: string, max: number): Uint8Array | "missing" | "too_large" => {
      const bytes = files.get(name);
      if (bytes === undefined) return "missing";
      return bytes.byteLength > max ? "too_large" : bytes;
    };

    const notice = read(FILES.notice, MAX.notice);
    if (notice === "missing") return fail("file_missing");
    if (notice === "too_large") return fail("file_too_large");
    const noticeText = text(notice);
    if (noticeText === undefined || noticeText.trim() === "") return fail("notice_malformed");

    const notes = read(FILES.notes, MAX.notes);
    if (notes === "missing") return fail("file_missing");
    if (notes === "too_large") return fail("file_too_large");
    if (!isNotes(parseJcs(notes))) return fail("notes_malformed");

    const disputes = read(FILES.disputes, MAX.disputes);
    if (disputes === "too_large") return fail("file_too_large");
    if (disputes !== "missing" && !isDisputes(parseJcs(disputes)))
      return fail("disputes_malformed");

    const marksBytes = read(FILES.gradeMarks, MAX.gradeMarks);
    if (marksBytes === "too_large") return fail("file_too_large");
    let marks: readonly EvidenceGradeMark[] = [];
    if (marksBytes !== "missing") {
      const listedMarks = readGradeMarks(parseJcs(marksBytes));
      if (listedMarks === null) return fail("grade_marks_malformed");
      marks = listedMarks;
    }

    const chainBytes = read(FILES.chain, MAX.chain);
    if (chainBytes === "missing") return fail("file_missing");
    if (chainBytes === "too_large") return fail("file_too_large");
    const chain = readChain(parseJcs(chainBytes));
    if (chain === null || !sameHead(chain.head, manifest.head)) return fail("chain_malformed");
    if (chain.initialDocument !== null) {
      const initial = read(chain.initialDocument, MAX.initialDocument);
      if (initial === "missing") return fail("file_missing");
      if (initial === "too_large") return fail("file_too_large");
      if (parseJcs(initial) === undefined) return fail("chain_malformed");
    } else if (files.has(FILES.initialDocument)) {
      return fail("file_unexpected");
    }

    const keysBytes = read(FILES.keys, MAX.keys);
    if (keysBytes === "missing") return fail("file_missing");
    if (keysBytes === "too_large") return fail("file_too_large");
    const keys = parseJcs(keysBytes);
    if (!Array.isArray(keys)) return fail("keys_malformed");

    // The chain: JCS, hash, predecessor and the head the manifest names.
    const payloads: Uint8Array[] = [];
    for (const [index, name] of chain.segments.entries()) {
      const bytes = read(name, MAX.segment);
      if (bytes === "missing") return fail("file_missing", index + 1);
      if (bytes === "too_large") return fail("file_too_large", index + 1);
      payloads.push(bytes);
    }
    const verifiedChain = await verifyEvidenceChainV2(payloads, chain.head);
    if (!verifiedChain.ok) {
      return fail("chain_invalid", verifiedChain.index === null ? null : verifiedChain.index + 1);
    }
    const segments: VerifiedEvidencePayloadV2[] = [];
    for (const payload of payloads) {
      const one = await verifyCanonicalEvidencePayloadV2(payload);
      if (!one.ok) return fail("chain_invalid", segments.length + 1);
      if (one.segment.documentId !== manifest.documentId) {
        return fail("chain_invalid", segments.length + 1);
      }
      segments.push(one);
    }

    // One receipt v2 per segment, signed by a key the export carries, bound to it.
    const keyIds: string[] = [];
    const receipts: SignedEvidenceReceiptV2["payload"][] = [];
    let previous: { hash: string; receiptId: string; domainId: string } | null = null;
    for (const [index, name] of chain.receipts.entries()) {
      const segment = index + 1;
      const bytes = read(name, MAX.receipt);
      if (bytes === "missing") return fail("file_missing", segment);
      if (bytes === "too_large") return fail("file_too_large", segment);
      const receipt = parseJcs(bytes);
      if (!isSignedEvidenceReceiptV2(receipt)) return fail("receipt_malformed", segment);
      const verification = await verifyReceipt(
        receipt,
        {
          documentId: manifest.documentId,
          clientTransactionId: receipt.payload.clientTransactionId,
          revision: receipt.payload.revision,
          evidenceDomainId: previous?.domainId ?? receipt.payload.evidenceDomainId,
        },
        keys as EvidenceDomainKey[],
      );
      if (!verification.ok) {
        return verification.reason === "verification_unavailable"
          ? fail("verification_unavailable", segment)
          : fail("receipt_invalid", segment);
      }
      const bound = segments[index]!;
      if (receiptSegmentMismatch(receipt, bound, previous, manifest.evidencePackageId)) {
        return fail("receipt_segment_mismatch", segment);
      }
      receipts.push(receipt.payload);
      if (!keyIds.includes(receipt.signature.keyId)) keyIds.push(receipt.signature.keyId);
      previous = {
        hash: bound.sha256,
        receiptId: receipt.payload.receiptId,
        domainId: receipt.payload.evidenceDomainId,
      };
    }

    // TEH-245: an export from before the crate has none; one that is there states this record.
    const crate = read(FILES.crate, MAX.crate);
    if (crate === "too_large") return fail("file_too_large");
    if (crate !== "missing") {
      const files = manifest.files.filter((file) => file.name !== FILES.crate);
      if (!isProvenanceCrateOf(parseJcs(crate), { segments, receipts, files }))
        return fail("crate_malformed");
    }

    return {
      ok: true,
      documentId: manifest.documentId,
      head: manifest.head,
      segments: segments.length,
      receiptKeyIds: keyIds,
      gradeMarks: checkGradeMarks(
        marks,
        manifest.evidencePackageId,
        segments.map((segment) => segment.sha256),
      ),
    };
  } catch {
    return fail("verification_unavailable");
  }
}
