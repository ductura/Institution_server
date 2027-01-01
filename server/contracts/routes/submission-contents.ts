import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

// TEH-54: what a submission was made of, fixed at the student's click: each
// picture of the text, each drawing and each research attachment, with its
// version and its hash. Routes of their own: the signed receipt and the answers
// that carry it stay as they are. Database: app.my_submission_contents,
// app.teacher_submission_contents (20270101001000).

const Sha256 = Type.String({ pattern: "^[0-9a-f]{64}$" });
const Element = closed({
  kind: Type.Union([
    Type.Literal("picture"),
    Type.Literal("drawing"),
    Type.Literal("dataset"),
    Type.Literal("questionnaire"),
    Type.Literal("code"),
  ]),
  /** The file name; null for a picture of the text, and for the teacher while the names are hidden. */
  name: Type.Union([Type.String({ minLength: 1, maxLength: 255 }), Type.Null()]),
  version: Type.Integer({ minimum: 1 }),
  sha256: Sha256,
});
const Contents = closed({
  elements: Type.Array(Element, { maxItems: 500 }),
  /** SHA-256 of the lines `kind TAB version TAB sha256 LF`, one per element in the order given. */
  listSha256: Sha256,
});
const answer = {
  status: 200,
  description: "the submissions with what each was made of, possibly none",
  body: closed({
    submissions: Type.Array(
      closed({
        attempt: Type.Integer({ minimum: 1 }),
        revision: Type.Integer({ minimum: 1 }),
        /** null: not known; an empty list says there was none (for a team's work, no pictures in its text). */
        contents: Type.Union([Contents, Type.Null()]),
      }),
      { maxItems: 1000 },
    ),
  }),
  headers: ["cache-control"],
} as const;

const LIST =
  "The pictures of the submitted text in reading order, each once, then the drawings in the version submitted, then the research attachments included in the submission, each with its version and the SHA-256 of its bytes. The list is fixed at the student's click and never changes. contents is null when what a submission was made of is not known; an empty list says it had none of these. For a team's work only the pictures of its text are listed, so there an empty list says only that its text had no pictures. listSha256 is the SHA-256 of the UTF-8 lines kind TAB version TAB sha256 LF, one per element in the order given; names are not part of it.";

export const studentSubmissionContentsGet = defineRoute({
  id: "student.submission-contents.get",
  method: "GET",
  path: "/api/v1/student/assignments/{assignmentId}/submission-contents",
  inventory: "app/api/student/assignments/[assignmentId]/submission-contents/route.ts",
  access: "student_enrolled",
  summary: `What each of the caller's own submissions of the assignment was made of, by attempt, withdrawn ones too; a team's for its current members. ${LIST} An inaccessible, unknown or malformed assignment id returns 404.`,
  request: { params: closed({ assignmentId: Type.String({ minLength: 1 }) }) },
  responses: [answer],
  errors: [error(401, "unauthorized"), error(404, "not_found"), error(503, "unavailable")],
});

export const teacherSubmissionContentsGet = defineRoute({
  id: "teacher.submission-contents.get",
  method: "GET",
  path: "/api/v1/teacher/assignments/{assignmentId}/students/{studentId}/submission-contents",
  inventory:
    "app/api/teacher/assignments/[assignmentId]/students/[studentId]/submission-contents/route.ts",
  access: "course_teacher",
  summary: `What each submission of one student was made of, by attempt, for a reader of the work; a withdrawn submission is not given. ${LIST} While the names of the assignment are hidden every name is null, since a file name may name its student. An inaccessible, unknown or malformed id returns 404.`,
  request: {
    params: closed({
      assignmentId: Type.String({ minLength: 1 }),
      studentId: Type.String({ minLength: 1 }),
    }),
  },
  responses: [answer],
  errors: [error(401, "unauthorized"), error(404, "not_found"), error(503, "unavailable")],
});

export const submissionContentsRoutes = [
  teacherSubmissionContentsGet,
  studentSubmissionContentsGet,
] as const;
