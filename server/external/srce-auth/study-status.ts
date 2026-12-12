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
 * The level comes from hrEduPersonStudentCategory, whose values are the
 * closed code list of the hrEdu schema register (read 12 Dec 2026 at
 * www.aaiedu.hr/sheme/atributi/person/hrEduPersonStudentCategory).
 * NEPROVJERENO: the register has no attribute for the year of study or for
 * the length of the programme; the two names below are the port an
 * institution releases them under, otherwise they come through ISVU.
 */

export const STUDY_LEVELS = Object.freeze(["undergraduate", "graduate", "integrated"] as const);
export type StudyLevel = (typeof STUDY_LEVELS)[number];

export type StudyStatus = {
  readonly level: StudyLevel;
  readonly yearOfStudy: number;
  readonly programYears: number;
};

/** The attribute of the kind of student and of the programme (hrEdu register). */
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
 * The programmes of the register's code list that lead to a final or a
 * graduate thesis, by level. Every value is „<kind of student>:<programme>”.
 * The keys are written without diacritics (local/no-hardcoded-text allows no
 * letter outside ASCII in server code) and a value is compared after its
 * diacritics are dropped (foldDiacritics); everything else is compared
 * exactly: no case folding or trimming. Doctoral, specialist postgraduate and
 * pre-Bologna study, a paused status and pupils give no level.
 */
const PROGRAM_LEVELS: Readonly<Record<string, StudyLevel>> = Object.freeze({
  "preddiplomski sveucilisni studij": "undergraduate",
  "preddiplomski strucni studij": "undergraduate",
  "diplomski sveucilisni studij": "graduate",
  "specijalisticki diplomski strucni studij": "graduate",
  "integrirani studij": "integrated",
});

/** Both kinds of student of the register: full-time and part-time. */
const STUDENT_KINDS = Object.freeze(["redoviti student", "izvanredni student"] as const);

/**
 * The register's values that give a level, without diacritics: the key of
 * „redoviti student:diplomski sveučilišni studij” is
 * "redoviti student:diplomski sveucilisni studij".
 */
export const STUDY_LEVEL_VALUES: Readonly<Record<string, StudyLevel>> = Object.freeze(
  Object.fromEntries(
    STUDENT_KINDS.flatMap((kind) =>
      Object.entries(PROGRAM_LEVELS).map(([program, level]) => [`${kind}:${program}`, level]),
    ),
  ),
);

/** The text without its combining marks; canonical decomposition only, so no compatibility mapping. */
export function foldDiacritics(text: string): string {
  return text.normalize("NFD").replace(/\p{M}/gu, "");
}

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
  const levelKey = levelText === undefined ? undefined : foldDiacritics(levelText);
  const level =
    levelKey !== undefined && Object.hasOwn(STUDY_LEVEL_VALUES, levelKey)
      ? STUDY_LEVEL_VALUES[levelKey]
      : undefined;
  const yearOfStudy = yearOf(claims[YEAR_OF_STUDY_CLAIM]);
  const programYears = yearOf(claims[PROGRAM_YEARS_CLAIM]);
  if (level === undefined || yearOfStudy === undefined || programYears === undefined)
    return undefined;
  if (yearOfStudy > programYears || programYears > MAX_YEARS) return undefined;
  return { level, yearOfStudy, programYears };
}
