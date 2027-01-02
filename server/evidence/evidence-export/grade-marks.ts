// OC-241: a published grade carries the mark of the evidence package as it was
// then: the package, the hash of its last confirmed segment and how many there
// were (collaboration.work_grade). Every segment names the hash of the one
// before it, so the mark holds while the same segment stands at the same place
// of the same package; segments added later do not break it. The export lists
// the marks and the builder and the offline check compare them the same way.
// The comparison says nothing of the grade, the text or who wrote it.
import { isEvidenceMinuteV2 } from "../../domain/index.ts";

export const EVIDENCE_EXPORT_GRADE_MARKS_FORMAT = "ductura.grade-evidence-marks.v1";

/** The most marks one file lists, far more grades than a work gets. */
export const MAX_GRADE_MARKS = 1000;

/** One published grade and what its evidence package was then; the time to the minute. */
export type EvidenceGradeMark = {
  readonly gradeId: string;
  readonly publishedAt: string;
  readonly evidencePackageId: string;
  readonly segmentHash: string;
  readonly segmentCount: number;
};

/** How many marks the package still bears out, and how many it does not. */
export type EvidenceGradeMarkCheck = { readonly matching: number; readonly differing: number };

const HEX64 = /^[0-9a-f]{64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const KEYS = ["gradeId", "publishedAt", "evidencePackageId", "segmentHash", "segmentCount"];

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const hasExactly = (value: Record<string, unknown>, keys: readonly string[]) =>
  Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));

const isMark = (value: unknown): value is EvidenceGradeMark =>
  isObject(value) &&
  hasExactly(value, KEYS) &&
  typeof value.gradeId === "string" &&
  UUID.test(value.gradeId) &&
  isEvidenceMinuteV2(value.publishedAt) &&
  typeof value.evidencePackageId === "string" &&
  value.evidencePackageId.length > 0 &&
  typeof value.segmentHash === "string" &&
  HEX64.test(value.segmentHash) &&
  Number.isSafeInteger(value.segmentCount) &&
  (value.segmentCount as number) >= 1;

/** The marks of a parsed file, or null when it is not one: 1 to 1000, each grade once. */
export function readGradeMarks(value: unknown): readonly EvidenceGradeMark[] | null {
  if (!isObject(value) || !hasExactly(value, ["format", "grades"])) return null;
  const { format, grades } = value;
  if (format !== EVIDENCE_EXPORT_GRADE_MARKS_FORMAT || !Array.isArray(grades)) return null;
  if (grades.length === 0 || grades.length > MAX_GRADE_MARKS || !grades.every(isMark)) return null;
  return new Set(grades.map((mark) => mark.gradeId)).size === grades.length ? grades : null;
}

/** Compares the marks with the package: its id and the hashes of its segments in chain order. */
export function checkGradeMarks(
  marks: readonly EvidenceGradeMark[],
  evidencePackageId: string,
  segmentHashes: readonly string[],
): EvidenceGradeMarkCheck {
  const matching = marks.filter(
    (mark) =>
      mark.evidencePackageId === evidencePackageId &&
      segmentHashes[mark.segmentCount - 1] === mark.segmentHash,
  ).length;
  return { matching, differing: marks.length - matching };
}
