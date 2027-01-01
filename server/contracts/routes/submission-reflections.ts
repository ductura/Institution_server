import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { RequestKeyWithConflict } from "./request-key.ts";
import { MUTATION_GUARD } from "./shared.ts";
import { CODE_POINT, END } from "./teacher.ts";

// EF-14: a student's reflection on one submission: what they revised and why,
// with the comment threads it answers. Optional: no submission waits for it.
// student.submission-notes.* stays as it is. Database:
// app.my_submission_reflections, app.teacher_submission_reflections and
// app.add_submission_reflection (20261231170000).

const LowerUuid = Type.String({
  pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
});
const ReflectionText = Type.String({
  pattern: `^(?=[\\s\\S]*\\S)(?:${CODE_POINT}|[^\\u0000\\uD800-\\uDFFF]){1,2000}${END}`,
});
const Reflection = closed({
  attempt: Type.Integer({ minimum: 1 }),
  revision: Type.Integer({ minimum: 1 }),
  text: ReflectionText,
  /** As they were written, also when a thread was removed later. */
  threadIds: Type.Array(LowerUuid, { maxItems: 50, uniqueItems: true }),
});
const list = {
  status: 200,
  description: "the reflections by attempt, possibly none",
  body: closed({ reflections: Type.Array(Reflection, { maxItems: 1000 }) }),
  headers: ["cache-control"],
} as const;
const readErrors = [
  error(401, "unauthorized"),
  error(404, "not_found"),
  error(503, "unavailable"),
] as const;
const assignmentParams = closed({ assignmentId: Type.String({ minLength: 1 }) });
const PATH = "/api/v1/student/assignments/{assignmentId}/submission-reflections";
const FILE = "app/api/student/assignments/[assignmentId]/submission-reflections/route.ts";

export const studentSubmissionReflectionsGet = defineRoute({
  id: "student.submission-reflections.get",
  method: "GET",
  path: PATH,
  inventory: FILE,
  access: "student_enrolled",
  summary:
    "The reflections on the caller's own submissions of the assignment, by attempt, withdrawn ones too; a team's for its current members. A submission without a reflection is not in the list. An inaccessible, unknown or malformed assignment id returns 404.",
  request: { params: assignmentParams },
  responses: [list],
  errors: readErrors,
});

export const studentSubmissionReflectionPost = defineRoute({
  id: "student.submission-reflection.post",
  method: "POST",
  path: PATH,
  inventory: FILE,
  access: "student_enrolled",
  summary:
    "Adds the one reflection of a submission: what the student revised and why, with the comment threads it answers. It is optional, is never changed later and changes nothing about the submission or its receipt. The text has 1 to 2000 Unicode code points and contains a non-whitespace character. A thread that is not of this work, or that the student cannot see, returns 422; a submission that already has a reflection returns 409 conflict; one that is not the caller's, or is withdrawn, returns 404. For a team's submission any current member may write it, once for the team.",
  request: {
    params: assignmentParams,
    contentType: "application/json",
    // Fits 2000 supplementary characters sent as escaped surrogate pairs and 50 threads.
    maxBodyBytes: 32_768,
    body: closed({
      submissionId: LowerUuid,
      text: ReflectionText,
      // A thread named twice is 422 from the database (no uniqueItems in a request schema).
      threadIds: Type.Array(LowerUuid, { maxItems: 50 }),
      requestKey: RequestKeyWithConflict,
    }),
  },
  responses: [{ status: 201, description: "the stored reflection", body: Reflection }],
  errors: [
    ...MUTATION_GUARD,
    ...readErrors,
    error(409, "conflict"),
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(422, "invalid_input"),
  ],
});

export const teacherSubmissionReflectionsGet = defineRoute({
  id: "teacher.submission-reflections.get",
  method: "GET",
  path: "/api/v1/teacher/assignments/{assignmentId}/students/{studentId}/submission-reflections",
  inventory:
    "app/api/teacher/assignments/[assignmentId]/students/[studentId]/submission-reflections/route.ts",
  access: "course_teacher",
  summary:
    "The reflections of one student on their submissions, by attempt, for a reader of the work; the one of a withdrawn submission is not given. Also while the names of the assignment are hidden. An inaccessible, unknown or malformed id returns 404.",
  request: {
    params: closed({
      assignmentId: Type.String({ minLength: 1 }),
      studentId: Type.String({ minLength: 1 }),
    }),
  },
  responses: [list],
  errors: readErrors,
});

export const submissionReflectionRoutes = [
  teacherSubmissionReflectionsGet,
  studentSubmissionReflectionsGet,
  studentSubmissionReflectionPost,
] as const;
