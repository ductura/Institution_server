import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { MUTATION_GUARD } from "./shared.ts";
import { CODE_POINT, END } from "./teacher.ts";

// SRV-1606 (Ductus#2052, WEB-2155, WEB-2121): the teacher returns the WHOLE submitted
// work to the student for revision (prototype dialog dd-h, ReturnForRevisionDialog:
// a comment and a new revision due date). Not a milestone and not a comment anchored
// in the text. The submission is no longer the live one: the student edits and
// submits again as the next round (attempt) of the history of submissions. Database:
// evidence.submission_return and app.return_work_for_revision (20261213100600).

const DocumentId = Type.String({
  pattern: `^(?!\\s)(?:${CODE_POINT}|[^\\u0000-\\u001f\\u007f-\\u009f\\uD800-\\uDFFF]){1,256}(?<!\\s)${END}`,
});
/** A date and time with an offset, as the revision due date of a milestone. */
const AnyInstant = Type.String({
  pattern: `^\\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\\d|3[01])T(?:[01]\\d|2[0-3]):[0-5]\\d:[0-5]\\d(?:\\.\\d{1,3})?(?:Z|[+-](?:[01]\\d|2[0-3]):[0-5]\\d)${END}`,
});
/** Date.toISOString of a finite instant. */
const Instant = Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$" });
const Uuid = Type.String({
  pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
});

/** The comment and the new revision due date, as the dialog sends them. */
export const ReturnForRevisionInput = closed({
  /** ARH-C1: names one attempt of the action; the same key and body answer again without writing. */
  requestKey: Type.Optional(Uuid),
  /** Submission shown when the teacher opened the dialog. A mismatch gives 409. Optional for existing clients. */
  expectedSubmissionId: Type.Optional(Uuid),
  comment: Type.String({ minLength: 1, maxLength: 2000 }),
  /** A reminder: it never blocks writing or submitting. */
  revisionDueAt: Type.Optional(AnyInstant),
});

export const ReturnForRevisionResult = closed({
  id: Uuid,
  /** The state of the work: the submission is returned and the student revises it. */
  state: Type.Literal("returned_for_revision"),
  /** The round (attempt) of the submission that was returned, from 1. */
  round: Type.Integer({ minimum: 1, maximum: 1000 }),
  comment: Type.String({ minLength: 1, maxLength: 2000 }),
  revisionDueAt: Type.Union([Instant, Type.Null()]),
  returnedAt: Instant,
});

export const workReturnForRevisionPost = defineRoute({
  id: "work.return-for-revision.post",
  method: "POST",
  path: "/api/v1/works/{documentId}/return-for-revision",
  inventory: "app/api/works/[documentId]/return-for-revision/route.ts",
  access: "course_teacher",
  summary:
    "The teacher of the work's assignment (its course teacher or its mentor) returns the whole submitted work to the student for revision, with a required comment and an optional new revision due date (a reminder, it never blocks). The submission stays recorded but is no longer the live one: the student edits and submits again as the next round. Only a live submission can be returned (409 otherwise). The student owner gets 403; everybody else who is not its teacher, and an unknown work, 404.",
  request: {
    params: closed({ documentId: DocumentId }),
    contentType: "application/json",
    body: ReturnForRevisionInput,
    maxBodyBytes: 8192,
  },
  responses: [
    {
      status: 200,
      description: "The return, written once",
      body: ReturnForRevisionResult,
      headers: ["cache-control"],
    },
  ],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(404, "not_found"),
    error(403, "forbidden"),
    error(409, "conflict"),
    error(400, "invalid_json"),
    error(415, "unsupported_media_type"),
    error(422, "invalid_input"),
    error(503, "unavailable"),
  ],
});

// NF-N-SKUPNO-SRV (Ductus#2064): the teacher of an assignment returns several submitted works of
// it for revision with the same comment and due date. Each work is returned by the command of
// work.return-for-revision.post and gets a return record of its own (evidence). The whole request
// is one transaction: a work outside the assignment, or one the caller is not the teacher of,
// refuses the whole request (404) and nothing is written. A work with no live submission is
// skipped with its reason, never silently. The choice is the teacher's alone (PRODUCT §5.2).

/** The most works of one request. */
export const RETURNS_FOR_REVISION_MAX = 200;
/** Why a work of the request was not returned. */
export const RETURN_FOR_REVISION_SKIP_REASONS = ["not_submitted"] as const;

const AssignmentId = Type.String({
  pattern: "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$",
});

export const teacherReturnsForRevisionPost = defineRoute({
  id: "teacher.returns-for-revision.post",
  method: "POST",
  path: "/api/v1/teacher/assignments/{assignmentId}/returns-for-revision",
  inventory: "app/api/teacher/assignments/[assignmentId]/returns-for-revision/route.ts",
  access: "course_teacher",
  summary: `The teacher of the assignment returns the works it names (1 to ${RETURNS_FOR_REVISION_MAX} distinct document ids of the assignment's works) for revision with the same required comment and optional revision due date. Each work is returned as by work.return-for-revision.post, as a record of its own. items follow the order of documentIds: returned, with the return, or skipped with reason not_submitted (the work has no live submission). A work of another assignment, one the caller is not the teacher of, an unknown or a malformed id refuses the whole request with 404 and nothing is written. The same requestKey with the same body answers the same items without writing again; with another body it is 409. A repeated id or invalid input is 422. Success follows the database commit.`,
  request: {
    params: closed({ assignmentId: AssignmentId }),
    contentType: "application/json",
    maxBodyBytes: 96 * 1024,
    body: closed({
      requestKey: AssignmentId,
      documentIds: Type.Array(DocumentId, { minItems: 1, maxItems: RETURNS_FOR_REVISION_MAX }),
      /** Same order and length as documentIds. Null expects no live submission. A mismatch fails the batch with 409. */
      expectedSubmissionIds: Type.Optional(
        Type.Array(Type.Union([Uuid, Type.Null()]), {
          minItems: 1,
          maxItems: RETURNS_FOR_REVISION_MAX,
        }),
      ),
      comment: Type.String({ minLength: 1, maxLength: 2000 }),
      /** A reminder: it never blocks writing or submitting. */
      revisionDueAt: Type.Optional(AnyInstant),
    }),
  },
  responses: [
    {
      status: 200,
      description: "one item per work, in the order of documentIds",
      body: closed({
        items: Type.Array(
          Type.Union([
            closed({
              documentId: Type.String(),
              outcome: Type.Literal("returned"),
              return: ReturnForRevisionResult,
            }),
            closed({
              documentId: Type.String(),
              outcome: Type.Literal("skipped"),
              reason: Type.Union(RETURN_FOR_REVISION_SKIP_REASONS.map((r) => Type.Literal(r))),
            }),
          ]),
          { minItems: 1, maxItems: RETURNS_FOR_REVISION_MAX },
        ),
      }),
      headers: ["cache-control"],
    },
  ],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(422, "invalid_input"),
    error(404, "not_found"),
    error(409, "conflict"),
    error(503, "unavailable"),
  ],
});

const assignmentSubmissionIds = defineRoute({
  id: "teacher.assignment-submission-ids.post",
  method: "POST",
  path: "/api/v1/teacher/assignments/{assignmentId}/submission-ids",
  inventory: "app/api/teacher/assignments/[assignmentId]/submission-ids/route.ts",
  access: "course_teacher",
  summary:
    "Read the live submission identity for each selected work in order before the teacher confirms a batch return. Both submissionId and revision are null when no submission is active. The selection must contain distinct works of this assignment visible to the teacher.",
  request: {
    params: closed({ assignmentId: AssignmentId }),
    contentType: "application/json",
    maxBodyBytes: 96 * 1024,
    body: closed({
      documentIds: Type.Array(DocumentId, { minItems: 1, maxItems: RETURNS_FOR_REVISION_MAX }),
    }),
  },
  responses: [
    {
      status: 200,
      description: "Current submissions in the order of documentIds",
      body: closed({
        items: Type.Array(
          Type.Union([
            closed({
              documentId: DocumentId,
              submissionId: Uuid,
              revision: Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
            }),
            closed({ documentId: DocumentId, submissionId: Type.Null(), revision: Type.Null() }),
          ]),
          { minItems: 1, maxItems: RETURNS_FOR_REVISION_MAX },
        ),
      }),
      headers: ["cache-control"],
    },
  ],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(422, "invalid_input"),
    error(404, "not_found"),
    error(409, "conflict"),
    error(503, "unavailable"),
  ],
});

export const returnForRevisionRoutes = [
  workReturnForRevisionPost,
  teacherReturnsForRevisionPost,
  assignmentSubmissionIds,
] as const;
