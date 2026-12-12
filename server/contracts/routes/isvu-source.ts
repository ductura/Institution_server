import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { ROSTER_IMPORT_MAX_ROWS, ROSTER_IMPORT_REASONS } from "./roster-import.ts";
import { MUTATION_GUARD } from "./shared.ts";

// SRV-V22-ISVU-POPIS (Ductus val 22, WEB docs/nalazi/val22-razlika.md §3 t. 2,
// t. 3 and §4 t. 2; contract docs/contracts/isvu-v1.md): the administrator
// reads the courses of the TRIAL source and previews the students enrolled in
// one of them, then confirms with the existing
// institution.roster-import-confirm.post.
//
// The source is the synthetic ISVU adapter (server/external/isvu): invented
// courses and students, no network, no secret. It is not the interface of ISVU
// or of Srce, and nothing here reads one. The setting of the institution
// (config/faculties/<faculty>/isvu.json) is off by default and in production;
// when it is off both routes answer the existing 404 not_found, so they do not
// reveal that an integration exists, and no new error code is added. Students
// are matched to accounts only by their AAI@EduHr identifier, never by name
// (the database's decision, institution.preview_roster_import).
//
// The preview answer is the one of institution.roster-imports.post, with
// source always "isvu"; the lines of the rows count from 2 as there. No grade
// is read or written here (PG-10).

/** At most this many courses in one answer; the trial source has a handful. */
export const ISVU_COURSES_MAX = 200;

const END = "(?![\\s\\S])";
const Uuid = Type.String({
  pattern: "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$",
});
const LowerUuid = Type.String({
  pattern: `^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}${END}`,
});
const Instant = Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$" });
const Count = Type.Integer({ minimum: 0, maximum: ROSTER_IMPORT_MAX_ROWS });
const literals = <T extends string>(values: readonly T[]) =>
  Type.Union(values.map((value) => Type.Literal(value)));

/** The academic year as the trial source names it: 2026/2027. */
const AcademicYear = Type.String({ pattern: `^\\d{4}/\\d{4}${END}` });
/** The source's own key of a course: letters, digits, dot, hyphen, underscore. */
const SourceCourseKey = Type.String({ pattern: `^[A-Za-z0-9._-]{1,64}${END}` });

const Cell = (maxLength: number) => Type.String({ maxLength });
const ROW_CELLS = {
  line: Type.Integer({ minimum: 2 }),
  identifier: Cell(255),
  givenName: Cell(200),
  familyName: Cell(200),
};
const PreviewRow = Type.Union([
  closed({ ...ROW_CELLS, status: Type.Literal("new"), reason: Type.Null() }),
  closed({ ...ROW_CELLS, status: Type.Literal("already_enrolled"), reason: Type.Null() }),
  closed({
    ...ROW_CELLS,
    status: Type.Literal("unsuitable"),
    reason: literals(ROSTER_IMPORT_REASONS),
  }),
]);

const GET_ERRORS = [
  error(401, "unauthorized"),
  error(403, "forbidden"),
  error(404, "not_found"),
  error(422, "invalid_input"),
  error(503, "unavailable"),
] as const;

const POST_ERRORS = [
  ...MUTATION_GUARD,
  error(401, "unauthorized"),
  error(422, "invalid_input"),
  error(415, "unsupported_media_type"),
  error(400, "invalid_json"),
  error(403, "forbidden"),
  error(404, "not_found"),
  error(503, "unavailable"),
] as const;

export const isvuCoursesGet = defineRoute({
  id: "institution.isvu-courses.get",
  method: "GET",
  path: "/api/v1/institution/admin/isvu/courses",
  inventory: "app/api/institution/admin/isvu/courses/route.ts",
  access: "institution_admin",
  summary:
    "The courses of the TRIAL ISVU source of the caller's institution for an administrator (val 22). The source is an invented one with invented courses and students, not ISVU and not any interface of Srce; nothing leaves the server. Query: exactly academicYear (for example 2026/2027), any other parameter or a missing or malformed value is 422. Answer: mode (always mock) and the courses of that year, each with its sourceCourseKey, name, academicYear and enrolledCount (the number of students the source lists; no names). Only an administrator of the institution (403 otherwise). When the institution's ISVU setting is off, which is the default and always the case in production, the answer is the ordinary 404 not_found, so the integration is not revealed.",
  request: { query: closed({ academicYear: AcademicYear }) },
  responses: [
    {
      status: 200,
      description: "the courses of the trial source",
      body: closed({
        mode: Type.Literal("mock"),
        courses: Type.Array(
          closed({
            sourceCourseKey: SourceCourseKey,
            name: Cell(200),
            academicYear: AcademicYear,
            enrolledCount: Count,
          }),
          { maxItems: ISVU_COURSES_MAX },
        ),
      }),
      headers: ["cache-control"],
    },
  ],
  errors: GET_ERRORS,
});

export const isvuRosterImportsPost = defineRoute({
  id: "institution.isvu-roster-imports.post",
  method: "POST",
  path: "/api/v1/institution/admin/courses/{courseId}/isvu-roster-imports",
  inventory: "app/api/institution/admin/courses/[courseId]/isvu-roster-imports/route.ts",
  access: "institution_admin",
  summary:
    "Step one of the import of a course's students from the TRIAL ISVU source (val 22): the preview. Exactly {sourceCourseKey} as application/json, at most 1 KiB. The server reads the students of that course from the trial source and previews them as institution.roster-imports.post previews a file, with the same answer (source is isvu; the lines count from 2): every row is new, already_enrolled or unsuitable with a reason, matched to an account only by its AAI@EduHr identifier, never by name. Nothing is enrolled. importId confirms it with institution.roster-import-confirm.post until expiresAt (30 minutes), as for a file. A sourceCourseKey the source does not know, a course that is not the institution's and an institution whose ISVU setting is off (the default, and always in production) are the ordinary 404 not_found; a body that is not exactly a valid key is 422. Only an administrator of the institution (403 otherwise).",
  request: {
    contentType: "application/json",
    maxBodyBytes: 1024,
    params: closed({ courseId: Uuid }),
    body: closed({ sourceCourseKey: SourceCourseKey }),
  },
  responses: [
    {
      status: 200,
      description: "the preview; nothing enrolled",
      body: closed({
        importId: LowerUuid,
        source: Type.Literal("isvu"),
        expiresAt: Instant,
        counts: closed({ new: Count, alreadyEnrolled: Count, unsuitable: Count }),
        rows: Type.Array(PreviewRow, { maxItems: ROSTER_IMPORT_MAX_ROWS }),
      }),
    },
  ],
  errors: POST_ERRORS,
});

export const isvuSourceRoutes = [isvuCoursesGet, isvuRosterImportsPost] as const;

// NF-N-ISVU-OCJ-SRV (Ductus#2071; docs/contracts/isvu-v1.md §3): a teacher of a
// course exports the grades they typed to the TRIAL ISVU source, in two steps.
// Ductura never proposes, computes, sorts or keeps a grade (PG-10): the grades
// of a preview live only in the server's memory until it expires, the database
// keeps who, when and how many, and the answers never aggregate grades.

/** At most this many grades in one export (the port's GRADE_BATCH_MAX_ROWS). */
export const ISVU_GRADES_MAX_ROWS = 1000;

const GradeValue = Type.Integer({ minimum: 1, maximum: 5 });
const GradeCount = Type.Integer({ minimum: 0, maximum: ISVU_GRADES_MAX_ROWS });
const GradeRowStatus = literals(["ready", "not_enrolled"] as const);

const GRADE_POST_ERRORS = [
  ...MUTATION_GUARD,
  error(401, "unauthorized"),
  error(422, "invalid_input"),
  error(415, "unsupported_media_type"),
  error(400, "invalid_json"),
  error(403, "forbidden"),
  error(404, "not_found"),
  error(503, "disabled"),
  error(503, "unavailable"),
] as const;

export const isvuGradesPreviewPost = defineRoute({
  id: "teacher.isvu-grades-preview.post",
  method: "POST",
  path: "/api/v1/teacher/courses/{courseId}/isvu-grades/preview",
  inventory: "app/api/teacher/courses/[courseId]/isvu-grades/preview/route.ts",
  access: "course_teacher",
  summary:
    "Step one of the export of a course's grades to the TRIAL ISVU source (an invented source with invented students, not ISVU and not any interface of Srce): the preview. Body as application/json, at most 128 KiB: sourceCourseKey (the course of the trial source), optional assignmentId (an assignment of this course whose grades these are; absent or null for the grade of the course) and grades, 1 to 1000 rows of {studentId, grade}, grade a whole number 1 to 5 the teacher typed, each student at most once; anything else is 422. Nothing is sent and no grade is kept: the rows live only in the server's memory until expiresAt (30 minutes) and do not survive a restart. Each row comes back as sent, in the same order, with rowStatus ready (an open student of this course whom the source lists in sourceCourseKey) or not_enrolled (anyone else: not a student of the course, unknown, or not in the source); counts count the statuses, never the grades. Ductura proposes, computes and ranks no grade. Only a teacher of the course (holder or teaching team): a teacher of another course, an administrator and a student are 403; a course of another institution, an assignment of another course and a sourceCourseKey the source does not know are 404; a practice assignment is 409 practice_assignment and is never exported; when the institution's ISVU setting is off (the default, always in production) the answer is 503 disabled.",
  request: {
    contentType: "application/json",
    maxBodyBytes: 131072,
    params: closed({ courseId: Uuid }),
    body: closed({
      sourceCourseKey: SourceCourseKey,
      assignmentId: Type.Optional(Type.Union([Uuid, Type.Null()])),
      grades: Type.Array(closed({ studentId: Uuid, grade: GradeValue }), {
        minItems: 1,
        maxItems: ISVU_GRADES_MAX_ROWS,
      }),
    }),
  },
  responses: [
    {
      status: 200,
      description: "the preview; nothing sent, no grade kept",
      body: closed({
        exportId: LowerUuid,
        mode: Type.Literal("mock"),
        expiresAt: Instant,
        counts: closed({ ready: GradeCount, notEnrolled: GradeCount }),
        rows: Type.Array(
          closed({ studentId: LowerUuid, grade: GradeValue, rowStatus: GradeRowStatus }),
          { minItems: 1, maxItems: ISVU_GRADES_MAX_ROWS },
        ),
      }),
    },
  ],
  errors: [...GRADE_POST_ERRORS, error(409, "practice_assignment")],
});

export const isvuGradesConfirmPost = defineRoute({
  id: "teacher.isvu-grades-confirm.post",
  method: "POST",
  path: "/api/v1/teacher/courses/{courseId}/isvu-grades/{exportId}/confirm",
  inventory: "app/api/teacher/courses/[courseId]/isvu-grades/[exportId]/confirm/route.ts",
  access: "course_teacher",
  summary:
    "Step two of the export of a course's grades to the TRIAL ISVU source: the teacher's confirmation of their own preview. Exactly {requestKey} (a UUID the client makes once per confirmation) as application/json, at most 1 KiB. The ready rows of the preview are sent to the trial source through its port, and the audit trail records who confirmed, when and how many grades were sent, never a grade. The answer: sent (how many grades went out), mode (always mock), confirmedAt and replayed. The same requestKey again answers the first result with replayed true and sends nothing again; another requestKey for a confirmed preview is 409 already_confirmed. A preview past expiresAt, or one the server no longer holds (after a restart), is 410 import_expired: make a new preview. Only the teacher who made the preview, while a teacher of the course: a teacher of another course, an administrator and a student are 403; another course's or another teacher's preview, or none, is 404; the institution's ISVU setting off (the default, always in production) is 503 disabled. The answer never carries a grade.",
  request: {
    contentType: "application/json",
    maxBodyBytes: 1024,
    params: closed({ courseId: Uuid, exportId: Uuid }),
    body: closed({ requestKey: Uuid }),
  },
  responses: [
    {
      status: 200,
      description: "the grades were sent to the trial source, now or by the first confirmation",
      body: closed({
        sent: GradeCount,
        mode: Type.Literal("mock"),
        confirmedAt: Instant,
        replayed: Type.Boolean(),
      }),
    },
  ],
  errors: [...GRADE_POST_ERRORS, error(409, "already_confirmed"), error(410, "import_expired")],
});

export const isvuGradeRoutes = [isvuGradesPreviewPost, isvuGradesConfirmPost] as const;
