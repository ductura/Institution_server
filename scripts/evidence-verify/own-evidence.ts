// NF-S-IZVOZ-SVE-SRV: the offline check of `evidencija.json` of one work in a
// person's own export, with the same CLI as the daily root (SRV-1311):
//   node scripts/evidence-verify/index.ts --own-evidence evidencija.json --keys kljucevi-potvrda.json
// The file lists the hash of every segment in chain order. A receipt is there
// only for the person's own segments; in shared work a segment of another
// member is only its hash. Such a segment, and an own one whose receipt is not
// signed yet, is counted and said, never a fault: what the file does carry is
// checked in full. Files of format v1 (no other member's segments) read the
// same way. No network, no database; a failure names a closed code, never an
// input value.
import {
  EVIDENCE_VERIFICATION_UNAVAILABLE,
  digestEvidenceReceiptPayloadV2,
  isEvidenceReceiptPayloadV2,
  verifySignedEvidenceReceiptV2,
  type EvidenceDomainKey,
  type EvidenceReceiptPayloadV2,
} from "../../server/domain/index.ts";

import type { ReadFile } from "./verify.ts";

export type OwnEvidenceProblem =
  | "usage"
  | "file_unreadable"
  | "file_too_large"
  | "evidence_malformed"
  | "keys_malformed"
  | "receipt_invalid"
  | "receipt_not_for_segment"
  | "chain_broken"
  | "verification_unavailable";

export type OwnEvidenceOutcome = {
  exitCode: 0 | 1;
  /** One line for the person who runs the check. */
  line: string;
  problem: OwnEvidenceProblem | null;
};

export const OWN_EVIDENCE_USAGE =
  "Upotreba: node scripts/evidence-verify/index.ts --own-evidence evidencija.json --keys kljucevi-potvrda.json";

const MAX_EVIDENCE_BYTES = 256 * 1024 * 1024;
const MAX_KEYS_BYTES = 4 * 1024 * 1024;
const SHA256_HEX = /^[0-9a-f]{64}$/;

type Segment = {
  segmentHash: string;
  otherMember: boolean;
  receipt: { payload: EvidenceReceiptPayloadV2; signature: unknown } | null;
};
type OwnEvidence = {
  documentId: string;
  evidencePackageId: string;
  evidenceDomainId: string;
  segments: Segment[];
};

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Exactly these fields, no fewer and no more. */
const hasExactly = (value: Record<string, unknown>, fields: readonly string[]) =>
  Object.keys(value).length === fields.length && fields.every((name) => Object.hasOwn(value, name));

function parseJson(bytes: Uint8Array): unknown {
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return undefined;
  }
}

function readSegment(value: unknown): Segment | null {
  if (!isObject(value)) return null;
  const { segmentHash, receipt } = value;
  if (typeof segmentHash !== "string" || !SHA256_HEX.test(segmentHash)) return null;
  // Another member's segment carries its hash and nothing else.
  if (Object.hasOwn(value, "otherMember")) {
    return hasExactly(value, ["segmentHash", "otherMember"]) && value.otherMember === true
      ? { segmentHash, otherMember: true, receipt: null }
      : null;
  }
  if (!hasExactly(value, ["segmentHash", "receipt"])) return null;
  if (receipt === null) return { segmentHash, otherMember: false, receipt: null };
  if (!isObject(receipt) || !hasExactly(receipt, ["payload", "signature"])) return null;
  const { payload, signature } = receipt;
  return isEvidenceReceiptPayloadV2(payload)
    ? { segmentHash, otherMember: false, receipt: { payload, signature } }
    : null;
}

function readEvidence(value: unknown): OwnEvidence | null {
  const fields = ["documentId", "evidencePackageId", "evidenceDomainId", "segments"];
  if (!isObject(value) || !hasExactly(value, fields)) return null;
  const { documentId, evidencePackageId, evidenceDomainId, segments } = value;
  if (
    typeof documentId !== "string" ||
    typeof evidencePackageId !== "string" ||
    typeof evidenceDomainId !== "string" ||
    !Array.isArray(segments)
  ) {
    return null;
  }
  const read = segments.map(readSegment);
  return read.every((segment) => segment !== null)
    ? { documentId, evidencePackageId, evidenceDomainId, segments: read }
    : null;
}

/** The keys as `kljucevi-potvrda.json` carries them; each is checked again where it is used. */
function readKeys(value: unknown): EvidenceDomainKey[] | null {
  if (!isObject(value) || !hasExactly(value, ["keys"]) || !Array.isArray(value.keys)) return null;
  if (!value.keys.every(isObject)) return null;
  return value.keys.map(
    (key) =>
      ({
        ...key,
        algorithm: "Ed25519",
        encoding: "spki-der",
        purpose: "receipt",
      }) as unknown as EvidenceDomainKey,
  );
}

function parseOwnEvidenceArgs(argv: readonly string[]): { evidence: string; keys: string } | null {
  if (argv.length !== 4) return null;
  const found = new Map([
    [argv[0], argv[1]],
    [argv[2], argv[3]],
  ]);
  const evidence = found.get("--own-evidence");
  const keys = found.get("--keys");
  return evidence && keys ? { evidence, keys } : null;
}

/** The receipt's own signature, under the domain key it names. */
async function receiptProblem(
  evidence: OwnEvidence,
  receipt: NonNullable<Segment["receipt"]>,
  keys: readonly EvidenceDomainKey[],
): Promise<OwnEvidenceProblem | null> {
  const { payload, signature } = receipt;
  const verdict = await verifySignedEvidenceReceiptV2(
    {
      payload,
      payloadDigestSha256: (await digestEvidenceReceiptPayloadV2(payload)).sha256,
      signature,
    },
    {
      documentId: evidence.documentId,
      clientTransactionId: payload.clientTransactionId,
      revision: payload.revision,
      evidenceDomainId: evidence.evidenceDomainId,
    },
    keys,
  );
  if (verdict.ok) return null;
  return verdict.reason === EVIDENCE_VERIFICATION_UNAVAILABLE
    ? "verification_unavailable"
    : "receipt_invalid";
}

/** What a receipt must say of the segment it confirms and of the one before it. */
function linkProblem(
  evidence: OwnEvidence,
  segment: Segment,
  payload: EvidenceReceiptPayloadV2,
  previous: Segment | null,
): OwnEvidenceProblem | null {
  if (
    payload.segmentHash !== segment.segmentHash ||
    payload.evidencePackageId !== evidence.evidencePackageId
  ) {
    return "receipt_not_for_segment";
  }
  if (payload.predecessorSegmentHash !== (previous?.segmentHash ?? null)) return "chain_broken";
  // The previous receipt is comparable only when the file carries it.
  if (previous === null) return payload.previousReceiptId === null ? null : "chain_broken";
  const before = previous.receipt?.payload.receiptId;
  return before === undefined || payload.previousReceiptId === before ? null : "chain_broken";
}

function refuse(problem: OwnEvidenceProblem): OwnEvidenceOutcome {
  return {
    exitCode: 1,
    line: problem === "usage" ? OWN_EVIDENCE_USAGE : `NEISPRAVNO: ${problem}`,
    problem,
  };
}

/** `--own-evidence <file> --keys <file>`. */
export async function runOwnEvidenceVerify(
  argv: readonly string[],
  readFile: ReadFile,
): Promise<OwnEvidenceOutcome> {
  const args = parseOwnEvidenceArgs(argv);
  if (args === null) return refuse("usage");
  const evidenceBytes = await readFile(args.evidence, MAX_EVIDENCE_BYTES);
  const keysBytes = await readFile(args.keys, MAX_KEYS_BYTES);
  if (evidenceBytes === null || keysBytes === null) return refuse("file_unreadable");
  if (evidenceBytes === "too_large" || keysBytes === "too_large") return refuse("file_too_large");
  const evidence = readEvidence(parseJson(evidenceBytes));
  if (evidence === null) return refuse("evidence_malformed");
  const keys = readKeys(parseJson(keysBytes));
  if (keys === null) return refuse("keys_malformed");

  let previous: Segment | null = null;
  for (const segment of evidence.segments) {
    if (segment.receipt !== null) {
      const problem =
        (await receiptProblem(evidence, segment.receipt, keys)) ??
        linkProblem(evidence, segment, segment.receipt.payload, previous);
      if (problem !== null) return refuse(problem);
    }
    previous = segment;
  }
  const count = (is: (segment: Segment) => boolean) => evidence.segments.filter(is).length;
  const confirmed = count((segment) => segment.receipt !== null);
  const others = count((segment) => segment.otherMember);
  const pending = count((segment) => !segment.otherMember && segment.receipt === null);
  return {
    exitCode: 0,
    line:
      `ISPRAVNO: odsjecaka ${evidence.segments.length}, provjerenih potvrda ${confirmed}, ` +
      `drugih clanova tima (samo otisak, bez provjere potvrde) ${others}, bez potvrde ${pending}`,
    problem: null,
  };
}
