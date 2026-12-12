/**
 * The study status a login releases (SRV-MENTOR-PRAVO; owner decision of
 * 12 Dec 2026): the level of the student's programme, the year of study and
 * the length of the programme in years, from the institution's AAI@EduHr
 * attributes. Only these three leave here, and only together: the database
 * (identity.record_login_study_status) decides from them whether the student
 * may ask for a mentor, and only that boolean ever reaches a response.
 *
 * A missing, malformed or unknown attribute gives no status and never refuses
 * the login; the institution may give the same data through ISVU instead.
 *
 * NEPROVJERENO: the attribute names and the level values are not yet read in
 * the hrEdu schema register (www.aaiedu.hr/sheme). When they differ, only the
 * constants below and their test change.
 */

export const STUDY_LEVELS = Object.freeze(["undergraduate", "graduate", "integrated"] as const);
export type StudyLevel = (typeof STUDY_LEVELS)[number];

export type StudyStatus = {
  readonly level: StudyLevel;
  readonly yearOfStudy: number;
  readonly programYears: number;
};

/** The attribute of the level of the programme (NEPROVJERENO). */
export const STUDY_LEVEL_CLAIM = "hrEduPersonStudentCategory";
/** The attribute of the year of study, 1 to 8 (NEPROVJERENO). */
export const YEAR_OF_STUDY_CLAIM = "hrEduPersonStudyYear";
/** The attribute of the length of the programme in years, 1 to 8 (NEPROVJERENO). */
export const PROGRAM_YEARS_CLAIM = "hrEduPersonStudyDuration";

/** The three study attributes, each also the scope that releases it (oidc.ts SCOPES). */
export const STUDY_STATUS_CLAIMS = Object.freeze([
  STUDY_LEVEL_CLAIM,
  YEAR_OF_STUDY_CLAIM,
  PROGRAM_YEARS_CLAIM,
] as const);

/**
 * The level values (NEPROVJERENO), compared exactly: no case folding or
 * trimming. Both spellings of the undergraduate level count: the older
 * „preddiplomski” and „prijediplomski” of the 2022 act.
 */
export const STUDY_LEVEL_VALUES: Readonly<Record<string, StudyLevel>> = Object.freeze({
  preddiplomski: "undergraduate",
  prijediplomski: "undergraduate",
  diplomski: "graduate",
  integrirani: "integrated",
});

const MAX_YEARS = 8;
const YEAR = /^[1-8]$/;

type Claims = Readonly<Record<string, unknown>>;

/** A single value: a string, or an array of exactly one string, as AAI@EduHr sends hrEdu claims. */
function single(value: unknown): string | undefined {
  const only: unknown = Array.isArray(value)
    ? value.length === 1 && Object.hasOwn(value, 0)
      ? value[0]
      : undefined
    : value;
  return typeof only === "string" ? only : undefined;
}

function yearOf(value: unknown): number | undefined {
  const text = single(value);
  return text !== undefined && YEAR.test(text) ? Number(text) : undefined;
}

/** The study status the claims give, or undefined when any part is missing or invalid. */
export function studyStatusFromClaims(claims: Claims): StudyStatus | undefined {
  const levelText = single(claims[STUDY_LEVEL_CLAIM]);
  const level =
    levelText !== undefined && Object.hasOwn(STUDY_LEVEL_VALUES, levelText)
      ? STUDY_LEVEL_VALUES[levelText]
      : undefined;
  const yearOfStudy = yearOf(claims[YEAR_OF_STUDY_CLAIM]);
  const programYears = yearOf(claims[PROGRAM_YEARS_CLAIM]);
  if (level === undefined || yearOfStudy === undefined || programYears === undefined)
    return undefined;
  if (yearOfStudy > programYears || programYears > MAX_YEARS) return undefined;
  return { level, yearOfStudy, programYears };
}
