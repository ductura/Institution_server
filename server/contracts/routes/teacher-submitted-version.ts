import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error, problemFields } from "../schema/index.ts";

import { DocumentKind, WorkKind } from "./shared.ts";
import { WorkId } from "./versions.ts";

// F4-NAS-R20-SRV (Ductus#2059; owner decision 27. 11. 2026): the course teacher's
// read of the revision of a student's work that was submitted for the
// assignment, by its revision number. A new read-only route beside
// work.version.get, which is unchanged and still answers only the owner and the
// active mentor. Who asks comes only from the session; the database decides
// whether the caller teaches the course of the work. Only the revision tied to
// the live submission is returned: any other revision, a work that was not
// submitted or whose submission was withdrawn, another teacher's course, the
// student of the work and a malformed id all read the same 404. The read of the
// text writes a row of the access log (surface submitted_text).
//
// PODRIJETLO-404-RAZLIKA-SRV (Ductus#2074 c.7857755739): a teacher who may read
// the work reads that 404 with reason revision_not_submitted when the revision
// is not the live submission, so a client can tell it from a work that is not
// theirs. Everyone else reads the 404 without a reason (C-23): it never says
// that the work exists. The reason is an optional field, not a new code or
// status: those would break v1 clients (scripts/check-breaking.ts), as for the
// 404 of mentorship.requests.post.

/** The reason of the 404 for a revision that is not the live submission of a readable work. */
const REVISION_NOT_SUBMITTED = "revision_not_submitted";

const NOT_FOUND_OR_NOT_SUBMITTED = error(
  404,
  "not_found",
  closed({
    error: Type.Literal("not_found"),
    ...problemFields("not_found", 404),
    reason: Type.Optional(
      Type.Literal(REVISION_NOT_SUBMITTED, {
        description:
          "Only for a caller who may read the work: the revision is not the one of its live submission. Absent for a work that is not there or not the caller's.",
      }),
    ),
  }),
);

const RevisionText = Type.String({ pattern: "^[1-9][0-9]{0,15}(?![\\s\\S])" });

export const teacherWorkSubmittedVersionGet = defineRoute({
  id: "teacher.work.submitted-version.get",
  method: "GET",
  path: "/api/v1/teacher/works/{documentId}/submitted-versions/{revision}",
  inventory: "app/api/teacher/works/[documentId]/submitted-versions/[revision]/route.ts",
  access: "course_teacher",
  summary:
    "The submitted revision of a student's work, for a teacher of the course of the assignment: the verified canonical text of the revision the student submitted. Only that revision is answered; an earlier or later revision, an unsubmitted or withdrawn work, another course's teacher, the student and an unknown or malformed work id all return 404. A malformed revision returns 422. The read writes a row of the access log.",
  description:
    "The 404 carries reason revision_not_submitted only when the caller may read the work and the revision is not the one of its live submission (another revision, an unsubmitted or a withdrawn work). For an unknown, malformed or unreadable work it has no reason, so it does not say whether the work exists.",
  request: {
    params: closed({ documentId: WorkId, revision: RevisionText }),
  },
  responses: [
    {
      status: 200,
      description: "the submitted revision",
      body: closed({
        revision: Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
        document: Type.String({
          minLength: 1,
          maxLength: 2_097_152,
          description: "Canonical JSON of the document.",
        }),
        documentKind: Type.Optional(DocumentKind),
        workKind: Type.Optional(WorkKind),
      }),
    },
  ],
  errors: [
    error(401, "unauthorized"),
    NOT_FOUND_OR_NOT_SUBMITTED,
    error(422, "invalid_input"),
    error(503, "unavailable"),
  ],
});

export const teacherWorkSubmittedVersionRoutes = [teacherWorkSubmittedVersionGet] as const;
