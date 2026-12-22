import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

const Uuid = Type.String({
  pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
});

export const teacherSubmissionDetailGet = defineRoute({
  id: "teacher.submission-detail.get",
  method: "GET",
  path: "/api/v1/teacher/assignments/{assignmentId}/submissions/{studentId}",
  inventory: "app/api/teacher/assignments/[assignmentId]/submissions/[studentId]/route.ts",
  access: "course_teacher",
  summary:
    "The immutable submitted document of a student in the named assignment. The teacher must have access to the work. Missing or inaccessible submissions return 404. Opening the submitted document is recorded in the access log.",
  request: {
    params: closed({
      assignmentId: Type.String({ minLength: 1 }),
      studentId: Type.String({ minLength: 1 }),
    }),
  },
  responses: [
    {
      status: 200,
      description: "the submitted version and the lateness recorded at submission",
      body: closed({
        studentId: Uuid,
        revision: Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
        late: Type.Boolean(),
        document: Type.String({
          description: "The exact UTF-8 JSON text of the submitted document.",
        }),
      }),
      headers: ["cache-control"],
    },
  ],
  errors: [
    error(401, "unauthorized"),
    error(403, "forbidden"),
    error(404, "not_found"),
    error(503, "unavailable"),
  ],
});

/** ARH-S8c: the same read; an assignment that hides the names answers with the label and no lateness. */
export const teacherSubmissionDetailSecondGet = defineRoute({
  ...teacherSubmissionDetailGet,
  id: "teacher.submission-detail-second.get",
  path: "/api/v1/teacher/assignments/{assignmentId}/submissions/{studentId}/detail-v2",
  inventory:
    "app/api/teacher/assignments/[assignmentId]/submissions/[studentId]/detail-v2/route.ts",
  summary:
    "The submitted document of a student in the named assignment, as teacher.submission-detail.get answers. While the assignment hides the names, the student is named by the label of the assignment, in the request and in the answer, and late is null; the first version then answers 503. Missing or inaccessible submissions return 404. Opening the submitted document is recorded in the access log.",
  responses: [
    {
      status: 200,
      description: "the submitted version; late is null while the names are hidden",
      body: closed({
        studentId: Uuid,
        revision: Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
        late: Type.Union([Type.Boolean(), Type.Null()]),
        document: Type.String({
          description: "The exact UTF-8 JSON text of the submitted document.",
        }),
      }),
      headers: ["cache-control"],
    },
  ],
});

// NF-N-IZVOZ-SRV (Ductus#2064; orkestrator 10. 12. 2026., NAS-R20): the
// submission state of one assignment or of a whole course as a file for the
// teacher of the course, the data of teacher.assignment-overview.get and of
// the course summary (N-17). New narrow routes; no existing route changes.
// Database: app.assignment_status_export and app.course_status_export
// (20261221830000), which also write the trail row of every export.
const EXPORT_FORMAT = Type.Union([Type.Literal("csv"), Type.Literal("xlsx")]);
const EXPORT_ERRORS = [
  error(401, "unauthorized"),
  error(403, "forbidden"),
  error(404, "not_found"),
  error(422, "invalid_input"),
  error(503, "unavailable"),
];
const EXPORT_COLUMNS =
  "One row per student visible to the caller, in the order of the family name and then the given name (Croatian collation). Columns: family name, given name, the state of the work in words (not started, in progress, submitted), the UTC minute of the submission (YYYY-MM-DD HH:MM UTC), whether the submission was before or after the deadline that held for the student at the click (an approved extension counts), the student's extended deadline when an extension moved it past the due date, and the number of revision requests the student received (every state but withdrawn). There is no JMBAG column: the institution returns none. No column of origin, AI, gaps, time or rhythm of writing, and the order never follows them.";
const EXPORT_FILE =
  "format=csv is text/csv; charset=utf-8 (RFC 4180, CRLF, UTF-8 byte order mark, ; as the separator); a cell a spreadsheet would read as a formula (= + - @, a tab or a carriage return first) starts with an apostrophe. format=xlsx is an .xlsx (OOXML, no macros, no formulas: every cell is text or a whole number). The header words come from the message catalogue. Every export writes one trail row (who, what, format, row count) in the same call; a refusal writes none. A read that is not same-origin is 403. format other than csv or xlsx, a missing format and any other parameter are 422.";

export const teacherAssignmentStatusExportGet = defineRoute({
  id: "teacher.assignment-status-export.get",
  method: "GET",
  path: "/api/v1/teacher/assignments/{assignmentId}/status-export",
  inventory: "app/api/teacher/assignments/[assignmentId]/status-export/route.ts",
  access: "course_teacher",
  summary: `The submission state of one assignment as a CSV or XLSX file, for a teacher of its course. ${EXPORT_COLUMNS} ${EXPORT_FILE} Content-Disposition names the file stanje-predaja.csv or stanje-predaja.xlsx. An assignment of the caller's institution without that relation (a teacher of another course, an administrator, a student) is 403 forbidden; an unknown, malformed or another institution's assignment and a practice assignment are 404.`,
  request: {
    params: closed({ assignmentId: Type.String({ minLength: 1 }) }),
    query: closed({ format: EXPORT_FORMAT }),
  },
  responses: [
    {
      status: 200,
      description: "the CSV or XLSX bytes",
      contentType: [
        "text/csv",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      ],
      headers: ["content-disposition", "cache-control"],
    },
  ],
  errors: EXPORT_ERRORS,
});

export const teacherCourseStatusExportGet = defineRoute({
  id: "teacher.course-status-export.get",
  method: "GET",
  path: "/api/v1/teacher/courses/{courseId}/status-export",
  inventory: "app/api/teacher/courses/[courseId]/status-export/route.ts",
  access: "course_teacher",
  summary: `The submission state of every assignment of a course as a CSV or XLSX file, for a teacher of the course: the columns of teacher.assignment-status-export.get with the title of the assignment first; the rows of each student in the order of the family name, the given name and then the order of the assignments. A practice assignment is left out. ${EXPORT_FILE} Content-Disposition names the file stanje-predaja-kolegij.csv or stanje-predaja-kolegij.xlsx. A course of the caller's institution without that relation (a teacher of another course, an administrator, a student) is 403 forbidden; an unknown, malformed or another institution's course is 404.`,
  request: {
    params: closed({ courseId: Type.String({ minLength: 1 }) }),
    query: closed({ format: EXPORT_FORMAT }),
  },
  responses: [
    {
      status: 200,
      description: "the CSV or XLSX bytes",
      contentType: [
        "text/csv",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      ],
      headers: ["content-disposition", "cache-control"],
    },
  ],
  errors: EXPORT_ERRORS,
});
