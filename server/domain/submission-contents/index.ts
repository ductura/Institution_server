// TEH-54: what a submission was made of, besides its text: each picture of the
// text, each drawing and each research attachment, with its version and the
// SHA-256 of its bytes, as the database fixed them at the student's click
// (evidence.submission_request_contents, migration 20270101001000).
import { createHash } from "node:crypto";

export const SUBMISSION_ELEMENT_KINDS = [
  "picture",
  "drawing",
  "dataset",
  "questionnaire",
  "code",
] as const;
export type SubmissionElementKind = (typeof SUBMISSION_ELEMENT_KINDS)[number];

export type SubmissionElement = {
  readonly kind: SubmissionElementKind;
  /** The file name; null for a picture of the text, and while names are hidden. */
  readonly name: string | null;
  readonly version: number;
  readonly sha256: string;
};

/**
 * The titles a submission went in under, fixed at the student's click
 * (evidence.submission_request, migration 20270102240000), for its receipt PDF.
 */
export type SubmissionTitles = {
  readonly assignmentTitle: string;
  /** Null while the student gave the work no title, and while names are hidden. */
  readonly workTitle: string | null;
};

/**
 * SHA-256 (lower-case hex) of the list: one line per element, in the order of the
 * list, each `kind TAB version TAB sha256 LF`. Names are left out, so the digest
 * is the same for a reader who does not see them.
 */
export function submissionContentsSha256(elements: readonly SubmissionElement[]): string {
  const hash = createHash("sha256");
  for (const { kind, version, sha256 } of elements) {
    hash.update(`${kind}\t${version}\t${sha256}\n`, "utf8");
  }
  return hash.digest("hex");
}
