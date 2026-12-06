// KOL-SRV-MODEL (Ductus#2064; Daniel 6 Dec 2026, "Stranica kolegija"): migration 20261221720000.
// The course page of a student: the course and its metadata, the caller's own assignments of the
// course and how it is passed.
//
// institution.course_page decides who may (C-23): a student of the course, its holder or a member
// of its team, within the caller's institution. This port serves the student page, so only the
// relation 'student' reads; a teacher gets the same not_found as a stranger. The assignments are
// the rows of student.my-assignments.get (MY_ASSIGNMENTS_SQL) of this course, in one transaction
// with the page. Refusals are outcomes, never thrown: ZD401 unauthorized, ZD403 not_found. Any
// other error, and an answer that is not what the database promises, is thrown.
import { type MyAssignment, MY_ASSIGNMENTS_SQL, myAssignmentOf, type WithActor } from "../index.ts";

export type Threshold = { readonly value: number; readonly unit: "points" | "percent" };

export type CourseHeader = {
  readonly courseId: string;
  readonly name: string;
  readonly academicYear: string;
  readonly ects: number | null;
  readonly semester: "winter" | "summer" | "full_year" | null;
  readonly status: "mandatory" | "elective" | null;
  readonly holder: string | null;
  readonly hours: readonly { readonly form: string; readonly hours: number | null }[];
  readonly links: {
    readonly syllabus: string | null;
    readonly merlin: string | null;
    readonly studomat: string | null;
    readonly examTerms: string | null;
  };
  readonly source: "isvu_public" | "teacher" | null;
  readonly retrievedAt: string | null;
};

export type PassingElement = {
  readonly name: string | null;
  readonly points: number | null;
  readonly sharePercent: number | null;
  readonly threshold: Threshold | null;
  readonly week: number | null;
  readonly date: string | null;
};

export const GRADES = ["5", "4", "3", "2", "1", "pass", "fail"] as const;
export type Grade = (typeof GRADES)[number];

export type PassingRules = {
  readonly elements: readonly PassingElement[];
  readonly passThreshold: Threshold | null;
  readonly signatureCondition: string | null;
  readonly examCondition: string | null;
  readonly partialValidity: string | null;
  readonly gradeScale: readonly { readonly grade: Grade; readonly minPoints: number | null }[];
  readonly enteredByRole: "holder" | "teacher" | null;
  readonly enteredAt: string | null;
};

export type CoursePage = {
  readonly course: CourseHeader;
  readonly assignments: readonly MyAssignment[];
  readonly passingRules: PassingRules | null;
};

export type CoursePageRead =
  ({ readonly status: "read" } & CoursePage) | { readonly status: "unauthorized" | "not_found" };

export type CoursePagePort = {
  /** The course page of a course the caller is an open student member of. */
  readAsStudent(token: string, courseId: string): Promise<CoursePageRead>;
};

/** The one row of institution.course_page, with the names passingRulesOf reads. */
export const COURSE_PAGE_SQL = `SELECT relation, course_id AS "courseId", name, academic_year AS "academicYear",
  ects::float8 AS ects, semester, course_status AS "courseStatus", holder_name AS "holderName", hours,
  syllabus_url AS "syllabusUrl", merlin_url AS "merlinUrl", studomat_url AS "studomatUrl",
  exam_terms_url AS "examTermsUrl", source, retrieved_at AS "retrievedAt",
  has_assessment AS "hasAssessment", pass_threshold::float8 AS "passThreshold",
  pass_threshold_unit AS "passThresholdUnit", signature_condition AS "signatureCondition",
  exam_condition AS "examCondition", partial_validity AS "partialValidity",
  entered_by_role AS "enteredByRole", entered_at AS "enteredAt", elements,
  grade_scale AS "gradeScale"
  FROM institution.course_page($1::uuid)`;
const ASSIGNMENTS_SQL = `SELECT * FROM (${MY_ASSIGNMENTS_SQL}) mine WHERE mine."courseId" = $1::uuid
  ORDER BY mine."dueAt", mine."assignmentId"`;

const LOWER_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const ACADEMIC_YEAR = /^\d{4}\/\d{4}$/u;
const CALENDAR_DATE = /^\d{4}-\d{2}-\d{2}$/u;

type Row = Readonly<Record<string, unknown>>;

const invalid = () => new Error("Invalid course page response");

const isObject = (value: unknown): value is Row =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function text(value: unknown): string {
  if (typeof value !== "string" || value.length === 0) throw invalid();
  return value;
}
function textOrNull(value: unknown): string | null {
  return value === null ? null : text(value);
}
function numberOrNull(value: unknown): number | null {
  if (value === null) return null;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) throw invalid();
  return value;
}
function oneOfOrNull<T extends string>(value: unknown, allowed: readonly T[]): T | null {
  if (value === null) return null;
  if (typeof value !== "string" || !(allowed as readonly string[]).includes(value)) throw invalid();
  return value as T;
}
function instantOrNull(value: unknown): string | null {
  if (value === null) return null;
  if (!(value instanceof Date) || !Number.isFinite(value.getTime())) throw invalid();
  const iso = value.toISOString();
  if (!/^\d{4}-/u.test(iso)) throw invalid();
  return iso;
}
function thresholdOf(value: unknown, unit: unknown): Threshold | null {
  if (value === null && unit === null) return null;
  const amount = numberOrNull(value);
  const kind = oneOfOrNull(unit, ["points", "percent"] as const);
  if (amount === null || kind === null || (kind === "percent" && amount > 100)) throw invalid();
  return { value: amount, unit: kind };
}

function headerOf(row: Row): CourseHeader {
  const courseId = text(row.courseId);
  const academicYear = text(row.academicYear);
  if (!LOWER_UUID.test(courseId) || !ACADEMIC_YEAR.test(academicYear)) throw invalid();
  if (!Array.isArray(row.hours)) throw invalid();
  const hours = row.hours.map((entry: unknown) => {
    if (!isObject(entry)) throw invalid();
    return { form: text(entry.form), hours: numberOrNull(entry.hours) };
  });
  const ects = numberOrNull(row.ects);
  if (ects === 0) throw invalid();
  return {
    courseId,
    name: text(row.name),
    academicYear,
    ects,
    semester: oneOfOrNull(row.semester, ["winter", "summer", "full_year"] as const),
    status: oneOfOrNull(row.courseStatus, ["mandatory", "elective"] as const),
    holder: textOrNull(row.holderName),
    hours,
    links: {
      syllabus: textOrNull(row.syllabusUrl),
      merlin: textOrNull(row.merlinUrl),
      studomat: textOrNull(row.studomatUrl),
      examTerms: textOrNull(row.examTermsUrl),
    },
    source: oneOfOrNull(row.source, ["isvu_public", "teacher"] as const),
    retrievedAt: instantOrNull(row.retrievedAt),
  };
}

function elementOf(entry: unknown): PassingElement {
  if (!isObject(entry)) throw invalid();
  const week = numberOrNull(entry.week);
  if (week !== null && !Number.isInteger(week)) throw invalid();
  const date = textOrNull(entry.dueOn);
  if (date !== null && !CALENDAR_DATE.test(date)) throw invalid();
  const sharePercent = numberOrNull(entry.sharePercent);
  if (sharePercent !== null && sharePercent > 100) throw invalid();
  return {
    name: textOrNull(entry.name),
    points: numberOrNull(entry.points),
    sharePercent,
    threshold: thresholdOf(entry.threshold, entry.thresholdUnit),
    week,
    date,
  };
}

/** The rules of a row of COURSE_PAGE_SQL, or null while the course has none; throws on a broken row. */
export function passingRulesOf(row: Row): PassingRules | null {
  if (row.hasAssessment === false) return null;
  if (row.hasAssessment !== true || !Array.isArray(row.elements) || !Array.isArray(row.gradeScale))
    throw invalid();
  const gradeScale = row.gradeScale.map((entry: unknown) => {
    if (!isObject(entry)) throw invalid();
    const grade = oneOfOrNull(entry.grade, GRADES);
    if (grade === null) throw invalid();
    return { grade, minPoints: numberOrNull(entry.minPoints) };
  });
  if (new Set(gradeScale.map((band) => band.grade)).size !== gradeScale.length) throw invalid();
  return {
    elements: row.elements.map(elementOf),
    passThreshold: thresholdOf(row.passThreshold, row.passThresholdUnit),
    signatureCondition: textOrNull(row.signatureCondition),
    examCondition: textOrNull(row.examCondition),
    partialValidity: textOrNull(row.partialValidity),
    gradeScale,
    enteredByRole: oneOfOrNull(row.enteredByRole, ["holder", "teacher"] as const),
    enteredAt: instantOrNull(row.enteredAt),
  };
}

function assignmentsOf(rows: readonly Row[], courseId: string): MyAssignment[] {
  const seen = new Set<string>();
  return rows.map((raw) => {
    const row = myAssignmentOf(raw);
    if (row === null || row.courseId !== courseId || seen.has(row.assignmentId)) throw invalid();
    seen.add(row.assignmentId);
    return row;
  });
}

function refusalOf(error: unknown): { status: "unauthorized" | "not_found" } | undefined {
  const code = (error as { code?: unknown } | null)?.code;
  if (code === "ZD401") return { status: "unauthorized" };
  if (code === "ZD403") return { status: "not_found" };
  return undefined;
}

export function createCoursePagePort(withActor: WithActor): CoursePagePort {
  return {
    async readAsStudent(token, courseId) {
      if (!LOWER_UUID.test(courseId)) return { status: "not_found" };
      try {
        return await withActor(token, async (tx) => {
          const { rows } = await tx.query<Row>(COURSE_PAGE_SQL, [courseId]);
          const row = rows.length === 1 ? rows[0] : undefined;
          if (row === undefined) throw invalid();
          if (row.relation !== "student") {
            if (row.relation === "teacher") return { status: "not_found" as const };
            throw invalid();
          }
          const course = headerOf(row);
          if (course.courseId !== courseId) throw invalid();
          const passingRules = passingRulesOf(row);
          const mine = await tx.query<Row>(ASSIGNMENTS_SQL, [courseId]);
          return {
            status: "read" as const,
            course,
            assignments: assignmentsOf(mine.rows, courseId),
            passingRules,
          };
        });
      } catch (error) {
        const refusal = refusalOf(error);
        if (refusal !== undefined) return refusal;
        throw error;
      }
    },
  };
}
