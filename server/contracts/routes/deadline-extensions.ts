import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { MUTATION_GUARD } from "./shared.ts";

// SRV-1108 (Ductus#2028, Val 11, N-13, C-15, PO-22): the teacher of an
// assignment extends its deadline for one student or for all of them, with a
// reason from the closed list of N-13. A record is never changed or removed;
// an extension never changes a submission already recorded. The reason is
// private: a list shows it only on the records the caller wrote. Database:
// institution.extend_assignment_deadline and institution.deadline_extensions
// (20261121106000).

/** Lowercase UUID. */
const Uuid = Type.String({
  pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
});
const AnyCaseUuid = Type.String({
  pattern: "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$",
});
/** Date.toISOString of a finite instant. */
const Instant = Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$" });
const literals = <T extends string>(values: readonly T[]) =>
  Type.Union(values.map((value) => Type.Literal(value)));

/** N-13 EXT_REASONS: Opravdan razlog, Tehnička poteškoća, Dogovor s nastavnikom, Produljenje za sve. */
export const DEADLINE_EXTENSION_REASONS = ["justified", "technical", "agreement", "all"] as const;
const ReasonId = literals(DEADLINE_EXTENSION_REASONS);

const Extension = closed({
  id: Uuid,
  scope: literals(["one", "all"]),
  studentId: Type.Union([Uuid, Type.Null()]),
  previousDueAt: Instant,
  dueAt: Instant,
  /** Null on a record another teacher wrote. */
  reasonId: Type.Union([ReasonId, Type.Null()]),
  createdBy: Uuid,
  createdAt: Instant,
});

const AssignmentParams = closed({ assignmentId: Type.String({ minLength: 1 }) });

export const teacherDeadlineExtensionsGet = defineRoute({
  id: "teacher.deadline-extensions.get",
  method: "GET",
  path: "/api/v1/teacher/assignments/{assignmentId}/deadline-extensions",
  inventory: "app/api/teacher/assignments/[assignmentId]/deadline-extensions/route.ts",
  access: "course_teacher",
  summary:
    "The deadline extensions of an assignment, oldest first, for its teacher. reasonId is null on a record another teacher wrote. An inaccessible, unknown or malformed assignment id returns 404.",
  request: { params: AssignmentParams },
  responses: [
    {
      status: 200,
      description: "the extensions, possibly none",
      body: closed({ extensions: Type.Array(Extension) }),
      headers: ["cache-control"],
    },
  ],
  errors: [error(401, "unauthorized"), error(404, "not_found"), error(503, "unavailable")],
});

export const teacherDeadlineExtensionPost = defineRoute({
  id: "teacher.deadline-extension.post",
  method: "POST",
  path: "/api/v1/teacher/assignments/{assignmentId}/deadline-extensions",
  inventory: "app/api/teacher/assignments/[assignmentId]/deadline-extensions/route.ts",
  access: "course_teacher",
  summary:
    "The teacher of the assignment extends its deadline for one student of it (scope one) or for all (scope all). dueAt must be later than the deadline in force; the reason all is only for scope all. existingSubmissionsUnchanged is true when a submission in the scope was already recorded: the extension leaves it as it is. Success follows the database commit. An inaccessible assignment or student returns 404; invalid input or an earlier deadline 422.",
  request: {
    params: AssignmentParams,
    contentType: "application/json",
    maxBodyBytes: 4096,
    body: Type.Union([
      closed({
        scope: Type.Literal("one"),
        studentId: AnyCaseUuid,
        dueAt: Instant,
        reasonId: literals(["justified", "technical", "agreement"]),
      }),
      closed({ scope: Type.Literal("all"), dueAt: Instant, reasonId: ReasonId }),
    ]),
  },
  responses: [
    {
      status: 201,
      description: "the recorded extension",
      body: closed({ extension: Extension, existingSubmissionsUnchanged: Type.Boolean() }),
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
    error(503, "unavailable"),
  ],
});

export const studentDeadlineHistoryGet = defineRoute({
  id: "student.deadline-history.get",
  method: "GET",
  path: "/api/v1/student/assignments/{assignmentId}/deadline-extensions",
  inventory: "app/api/student/assignments/[assignmentId]/deadline-extensions/route.ts",
  access: "student_enrolled",
  summary:
    "The caller's individual and assignment-wide extensions, oldest first. An inaccessible, unknown or malformed assignment id returns 404.",
  request: { params: AssignmentParams },
  responses: [
    {
      status: 200,
      description: "the student's extensions, possibly empty",
      body: closed({
        extensions: Type.Array(
          closed({
            id: Uuid,
            scope: literals(["one", "all"]),
            previousDueAt: Instant,
            dueAt: Instant,
            reasonId: ReasonId,
            createdAt: Instant,
          }),
        ),
      }),
      headers: ["cache-control"],
    },
  ],
  errors: [error(401, "unauthorized"), error(404, "not_found"), error(503, "unavailable")],
});

// SRV-NF4-IZNIMKA-ZAPIS (Ductus#2055, plan NF-4, NZ-5 B): the exception of a
// late submission for one student, a record of its own beside the extensions.
// It changes no deadline: it says the student may still submit until a time.
// The reason is from the closed list of N-13 (no "all", no free text); a record
// is never changed or removed; the grant and its audit row are one command.
// Database: institution.grant_late_submission_exception and
// institution.late_submission_exception (20261219290000). Honouring it at a
// submission is SRV-NF4-IZNIMKA-PREDAJA.

/** The reasons of an exception: those of an extension for one student. */
export const LATE_EXCEPTION_REASONS = ["justified", "technical", "agreement"] as const;
const ExceptionReasonId = literals(LATE_EXCEPTION_REASONS);

const LateException = closed({
  id: Uuid,
  studentId: Uuid,
  untilAt: Instant,
  /** Null on a record another teacher wrote. */
  reasonId: Type.Union([ExceptionReasonId, Type.Null()]),
  createdBy: Uuid,
  createdAt: Instant,
});

export const teacherLateExceptionsGet = defineRoute({
  id: "teacher.late-exceptions.get",
  method: "GET",
  path: "/api/v1/teacher/assignments/{assignmentId}/late-submission-exceptions",
  inventory: "app/api/teacher/assignments/[assignmentId]/late-submission-exceptions/route.ts",
  access: "course_teacher",
  summary:
    "The late-submission exceptions of an assignment, oldest first, for its teacher. reasonId is null on a record another teacher wrote. An inaccessible, unknown or malformed assignment id returns 404.",
  request: { params: AssignmentParams },
  responses: [
    {
      status: 200,
      description: "the exceptions, possibly none",
      body: closed({ exceptions: Type.Array(LateException) }),
      headers: ["cache-control"],
    },
  ],
  errors: [error(401, "unauthorized"), error(404, "not_found"), error(503, "unavailable")],
});

export const teacherLateExceptionPost = defineRoute({
  id: "teacher.late-exception.post",
  method: "POST",
  path: "/api/v1/teacher/assignments/{assignmentId}/late-submission-exceptions",
  inventory: "app/api/teacher/assignments/[assignmentId]/late-submission-exceptions/route.ts",
  access: "course_teacher",
  summary:
    "The teacher of the assignment records that one student of it may still submit until untilAt, with a reason from the closed list. untilAt must be later than now, than the deadline that holds for the student and than the student's earlier exception. The record is never changed or removed and its audit row is written by the same command. Success follows the database commit. An inaccessible assignment or student returns 404; invalid input or a time that is not later 422.",
  request: {
    params: AssignmentParams,
    contentType: "application/json",
    maxBodyBytes: 4096,
    body: closed({ studentId: AnyCaseUuid, untilAt: Instant, reasonId: ExceptionReasonId }),
  },
  responses: [
    {
      status: 201,
      description: "the recorded exception",
      body: closed({ exception: LateException }),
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
    error(503, "unavailable"),
  ],
});

export const studentLateExceptionsGet = defineRoute({
  id: "student.late-exceptions.get",
  method: "GET",
  path: "/api/v1/student/assignments/{assignmentId}/late-submission-exceptions",
  inventory: "app/api/student/assignments/[assignmentId]/late-submission-exceptions/route.ts",
  access: "student_enrolled",
  summary:
    "The caller's own late-submission exceptions, oldest first; each carries kind exception, the mark the student sees. Nothing of another student. An inaccessible, unknown or malformed assignment id returns 404.",
  request: { params: AssignmentParams },
  responses: [
    {
      status: 200,
      description: "the student's exceptions, possibly empty",
      body: closed({
        exceptions: Type.Array(
          closed({
            id: Uuid,
            kind: Type.Literal("exception"),
            untilAt: Instant,
            reasonId: ExceptionReasonId,
            createdAt: Instant,
          }),
        ),
      }),
      headers: ["cache-control"],
    },
  ],
  errors: [error(401, "unauthorized"), error(404, "not_found"), error(503, "unavailable")],
});

// NF-S-PRODULJ-SRV (Ductus#2064): the student asks the teacher of the assignment for a longer
// deadline (kind extension) or a late submission (kind late_exception), with a proposed time and a
// short reason; the teacher approves or declines. An approval makes the extension or the exception
// through the existing commands above, in the same transaction; a decline changes nothing else.
// The reason is read only by the student and the teacher of the assignment. A request and its
// decision are not part of the process summary, the evidence or the submission (PRODUCT §5 rule
// 3); nothing declines a request but a teacher (§11). Database: institution.deadline_request and
// its five RPCs (20261221860000).

/** The kinds of a request. */
export const DEADLINE_REQUEST_KINDS = ["extension", "late_exception"] as const;
/** The states of a request; it leaves pending once. */
export const DEADLINE_REQUEST_STATES = ["pending", "approved", "declined", "withdrawn"] as const;
/** The longest reason or response, in characters. */
export const DEADLINE_REQUEST_TEXT_MAX = 500;

/** 1 to 500 characters, no control character but a line break or a tab. */
const RequestText = Type.String({
  minLength: 1,
  maxLength: DEADLINE_REQUEST_TEXT_MAX,
  pattern: "^[^\\u0000-\\u0008\\u000b-\\u001f\\u007f]*(?![\\s\\S])",
});
const RequestKind = literals(DEADLINE_REQUEST_KINDS);
const RequestState = literals(DEADLINE_REQUEST_STATES);

const OwnDeadlineRequest = closed({
  id: Uuid,
  kind: RequestKind,
  proposedAt: Instant,
  reason: Type.String(),
  state: RequestState,
  /** The teacher's response, or null. */
  response: Type.Union([Type.String(), Type.Null()]),
  createdAt: Instant,
  /** When it was approved, declined or withdrawn; null while pending. */
  decidedAt: Type.Union([Instant, Type.Null()]),
});

const DeadlineRequest = closed({
  id: Uuid,
  studentId: Uuid,
  kind: RequestKind,
  proposedAt: Instant,
  reason: Type.String(),
  state: RequestState,
  response: Type.Union([Type.String(), Type.Null()]),
  /** The teacher who decided; null while pending and on a withdrawn request. */
  decidedBy: Type.Union([Uuid, Type.Null()]),
  createdAt: Instant,
  decidedAt: Type.Union([Instant, Type.Null()]),
  /** The extension or the exception an approval made; null otherwise. */
  recordId: Type.Union([Uuid, Type.Null()]),
});

const RequestParams = closed({
  assignmentId: Type.String({ minLength: 1 }),
  requestId: Type.String({ minLength: 1 }),
});
const C23_REQUEST =
  "An inaccessible, unknown or malformed assignment or request id returns 404, the same for another student's request and another teacher's assignment.";

export const studentDeadlineRequestsGet = defineRoute({
  id: "student.deadline-requests.get",
  method: "GET",
  path: "/api/v1/student/assignments/{assignmentId}/deadline-requests",
  inventory: "app/api/student/assignments/[assignmentId]/deadline-requests/route.ts",
  access: "student_enrolled",
  summary: `The caller's own requests for a longer deadline or a late submission on the assignment, oldest first, with their state and the teacher's response. Nothing of another student. ${C23_REQUEST}`,
  description:
    "Deprecated (ARH-E1): new clients use student.extension-request*, which writes the same table and keeps the reason of N-13; this route stays until every client has moved. The replacement is student.extension-requests.get.",
  request: { params: AssignmentParams },
  responses: [
    {
      status: 200,
      description: "the student's requests, possibly none",
      body: closed({ requests: Type.Array(OwnDeadlineRequest) }),
      headers: ["cache-control"],
    },
  ],
  errors: [error(401, "unauthorized"), error(404, "not_found"), error(503, "unavailable")],
});

export const studentDeadlineRequestPost = defineRoute({
  id: "student.deadline-request.post",
  method: "POST",
  path: "/api/v1/student/assignments/{assignmentId}/deadline-requests",
  inventory: "app/api/student/assignments/[assignmentId]/deadline-requests/route.ts",
  access: "student_enrolled",
  summary: `A student of the assignment asks its teacher for a longer deadline (kind extension) or a late submission (kind late_exception) until proposedAt, with a reason of 1 to ${DEADLINE_REQUEST_TEXT_MAX} characters (trimmed; no document is asked for). proposedAt must be later than now and than the deadline that holds for the student, for a late submission also than the student's latest exception (422). At most one pending request of a kind: a second is 409. The request changes no deadline until the teacher approves it. ${C23_REQUEST}`,
  // The summary above stays as published (contracts:breaking counts a summary change
  // as breaking); the description narrows "of a kind" to the rule that holds.
  description:
    "Deprecated (ARH-E1): new clients use student.extension-request*, which writes the same table and keeps the reason of N-13; this route stays until every client has moved. The replacement is student.extension-request.post with kind. At most one request per student and assignment is open at a time, of either kind and through either route (this one or student.extension-request.post): while one is pending, a second of the same or the other kind is 409 conflict. Withdrawing the open one (student.deadline-request.delete) or the teacher's decision frees the place.",
  request: {
    params: AssignmentParams,
    contentType: "application/json",
    maxBodyBytes: 4096,
    body: closed({ kind: RequestKind, proposedAt: Instant, reason: RequestText }),
  },
  responses: [
    {
      status: 201,
      description: "the pending request",
      body: closed({ request: OwnDeadlineRequest }),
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

export const studentDeadlineRequestDelete = defineRoute({
  id: "student.deadline-request.delete",
  method: "DELETE",
  path: "/api/v1/student/assignments/{assignmentId}/deadline-requests/{requestId}",
  inventory: "app/api/student/assignments/[assignmentId]/deadline-requests/[requestId]/route.ts",
  access: "student_enrolled",
  summary: `The student withdraws an own pending request; it is kept as withdrawn and changes nothing else. A request that is no longer pending is 409. ${C23_REQUEST}`,
  description:
    "Deprecated (ARH-E1): new clients use student.extension-request*, which writes the same table and keeps the reason of N-13; this route stays until every client has moved. The replacement is student.extension-request.delete.",
  request: { params: RequestParams },
  responses: [
    {
      status: 200,
      description: "the withdrawn request",
      body: closed({ request: OwnDeadlineRequest }),
      headers: ["cache-control"],
    },
  ],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(404, "not_found"),
    error(409, "conflict"),
    error(503, "unavailable"),
  ],
});

export const teacherDeadlineRequestsGet = defineRoute({
  id: "teacher.deadline-requests.get",
  method: "GET",
  path: "/api/v1/teacher/assignments/{assignmentId}/deadline-requests",
  inventory: "app/api/teacher/assignments/[assignmentId]/deadline-requests/route.ts",
  access: "course_teacher",
  summary: `The requests for a longer deadline or a late submission of the assignment's students inside the teacher's boundary, oldest first, with their reasons. recordId is the extension or the exception an approval made. ${C23_REQUEST}`,
  request: { params: AssignmentParams },
  responses: [
    {
      status: 200,
      description: "the requests, possibly none",
      body: closed({ requests: Type.Array(DeadlineRequest) }),
      headers: ["cache-control"],
    },
  ],
  errors: [error(401, "unauthorized"), error(404, "not_found"), error(503, "unavailable")],
});

export const teacherDeadlineRequestDecisionPost = defineRoute({
  id: "teacher.deadline-request-decision.post",
  method: "POST",
  path: "/api/v1/teacher/assignments/{assignmentId}/deadline-requests/{requestId}/decision",
  inventory:
    "app/api/teacher/assignments/[assignmentId]/deadline-requests/[requestId]/decision/route.ts",
  access: "course_teacher",
  summary: `The teacher of the assignment decides a pending request. approve, with a reason from the closed list: the extension (teacher.deadline-extension.post) or the exception (teacher.late-exception.post) is made until proposedAt in the same transaction, exactly as by hand; if that command refuses (the time is no longer later than the deadline in force) the answer is 422 and the request stays pending. decline: nothing else changes. An optional response of 1 to ${DEADLINE_REQUEST_TEXT_MAX} characters is shown to the student. A request that is no longer pending is 409. Success follows the database commit. ${C23_REQUEST}`,
  request: {
    params: RequestParams,
    contentType: "application/json",
    maxBodyBytes: 4096,
    body: Type.Union([
      closed({
        decision: Type.Literal("approve"),
        reasonId: ExceptionReasonId,
        response: Type.Optional(RequestText),
      }),
      closed({ decision: Type.Literal("decline"), response: Type.Optional(RequestText) }),
    ]),
  },
  responses: [
    {
      status: 200,
      description: "the decided request",
      body: closed({ request: DeadlineRequest }),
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

// NF-N-SKUPNO-SRV (Ductus#2064): the teacher of an assignment extends its deadline for a hand-picked
// set of its students (scope some) to the same time with the same reason. Each student gets a record
// of its own, written by the command of scope one; nothing new is stored. The whole request is one
// transaction: a student outside the assignment or the teacher's boundary refuses the whole request
// (404) and nothing is written. A student whose deadline in force is already at or after dueAt is
// skipped with its reason, never silently. The choice is the teacher's alone: nothing proposes whom
// to pick (PRODUCT §5.2). requestKey makes a repeat answer the same.

/** The most students of one request. */
export const DEADLINE_EXTENSION_SOME_MAX = 200;
/** Why a student of the request got no record. */
export const DEADLINE_EXTENSION_SKIP_REASONS = ["not_later"] as const;

export const teacherDeadlineExtensionSomePost = defineRoute({
  id: "teacher.deadline-extension-some.post",
  method: "POST",
  path: "/api/v1/teacher/assignments/{assignmentId}/deadline-extensions/some",
  inventory: "app/api/teacher/assignments/[assignmentId]/deadline-extensions/some/route.ts",
  access: "course_teacher",
  summary: `The teacher of the assignment extends its deadline for the students it names (scope some, 1 to ${DEADLINE_EXTENSION_SOME_MAX} distinct ids, any case) to the same dueAt with the same reason (not all). Each student gets a record of scope one, as teacher.deadline-extension.post writes it. items follow the order of studentIds: extended, with the record, or skipped with reason not_later (the deadline in force for that student is already at or after dueAt). A student outside the assignment or the teacher's boundary refuses the whole request with 404 and nothing is written. The same requestKey with the same body answers the same items without writing again; with another body it is 409. A repeated id or invalid input is 422. Success follows the database commit.`,
  request: {
    params: AssignmentParams,
    contentType: "application/json",
    maxBodyBytes: 16 * 1024,
    body: closed({
      scope: Type.Literal("some"),
      requestKey: AnyCaseUuid,
      studentIds: Type.Array(AnyCaseUuid, { minItems: 1, maxItems: DEADLINE_EXTENSION_SOME_MAX }),
      dueAt: Instant,
      reasonId: literals(["justified", "technical", "agreement"]),
    }),
  },
  responses: [
    {
      status: 200,
      description: "one item per student, in the order of studentIds",
      body: closed({
        items: Type.Array(
          Type.Union([
            closed({
              studentId: Uuid,
              outcome: Type.Literal("extended"),
              extension: Extension,
              existingSubmissionsUnchanged: Type.Boolean(),
            }),
            closed({
              studentId: Uuid,
              outcome: Type.Literal("skipped"),
              reason: literals(DEADLINE_EXTENSION_SKIP_REASONS),
            }),
          ]),
          { minItems: 1, maxItems: DEADLINE_EXTENSION_SOME_MAX },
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

// STU-PRODUZENJE-ZAHTJEV (Ductus#2071; Daniel 11. 12. 2026): the student asks for a longer
// deadline with a reason from the closed list of N-13 and a short note, only while the deadline
// that holds for the student lasts; the teacher of the assignment lists the requests and approves
// (the extension of SRV-1108 is made, so the deadline in force of SRV-1509 moves) or declines with
// a note. The same requests as NF-S-PRODULJ-SRV above (one table, institution.deadline_request).
// ARH-E1b (20261226480000): both kinds, the reason of N-13 kept for both, an optional requestKey
// and the withdrawal here; the NF-S-PRODULJ-SRV student routes are deprecated. At most one
// open request per student and assignment, of either kind. Every request, decision and withdrawal
// is appended to the request's event trail in the same transaction. Nothing approves or declines
// a request but a teacher. Database: 20261223010000.

/** The reasons a student may give: N-13 without "all", which is the teacher's scope, not a reason. */
export const EXTENSION_REQUEST_REASONS = LATE_EXCEPTION_REASONS;

/** The student's view of a request, as every client reads it. */
const ownExtensionRequest = {
  id: Uuid,
  /** Null on a request made without one (student.deadline-request.post). */
  reasonId: Type.Union([ExceptionReasonId, Type.Null()]),
  note: Type.String(),
  proposedAt: Instant,
  state: RequestState,
  /** The teacher's note on the decision, or null. */
  response: Type.Union([Type.String(), Type.Null()]),
  createdAt: Instant,
  decidedAt: Type.Union([Instant, Type.Null()]),
};

/** The teacher's view of a request, as every client reads it. */
const extensionRequest = {
  id: Uuid,
  studentId: Uuid,
  reasonId: Type.Union([ExceptionReasonId, Type.Null()]),
  note: Type.String(),
  proposedAt: Instant,
  state: RequestState,
  response: Type.Union([Type.String(), Type.Null()]),
  decidedBy: Type.Union([Uuid, Type.Null()]),
  createdAt: Instant,
  decidedAt: Type.Union([Instant, Type.Null()]),
  /** The extension an approval of an extension request made; null otherwise. */
  extensionId: Type.Union([Uuid, Type.Null()]),
};
/** The exception an approval of a late_exception request made; null otherwise (ARH-E1b). */
const ExceptionId = Type.Union([Uuid, Type.Null()]);

// ARH-E1b: a published client refuses a field it does not know and joins the lists below with
// those of student.deadline-requests.get and teacher.deadline-requests.get. So the lists stay of the
// kind extension without the kind, both kinds are read from the -second lists, and an answer to a
// change carries the new fields only when its body named the kind.
const OwnExtensionRequest = closed(ownExtensionRequest);
const ExtensionRequest = closed(extensionRequest);
const OwnExtensionRequestV2 = closed({ ...ownExtensionRequest, kind: RequestKind });
const ExtensionRequestV2 = closed({
  ...extensionRequest,
  kind: RequestKind,
  exceptionId: ExceptionId,
});
/** The answer of a change: kind (and exceptionId) are there exactly when the body named the kind. */
const AskedExtensionRequest = closed({
  ...ownExtensionRequest,
  kind: Type.Optional(RequestKind),
});
const DecidedExtensionRequest = closed({
  ...extensionRequest,
  kind: Type.Optional(RequestKind),
  exceptionId: Type.Optional(ExceptionId),
});

export const studentExtensionRequestsGet = defineRoute({
  id: "student.extension-requests.get",
  method: "GET",
  path: "/api/v1/student/assignments/{assignmentId}/extension-requests",
  inventory: "app/api/student/assignments/[assignmentId]/extension-requests/route.ts",
  access: "student_enrolled",
  summary: `The caller's own requests for a longer deadline on the assignment, oldest first, with their state (pending, approved, declined, withdrawn) and the teacher's note. Nothing of another student. ${C23_REQUEST}`,
  request: { params: AssignmentParams },
  responses: [
    {
      status: 200,
      description: "the student's requests, possibly none",
      body: closed({ requests: Type.Array(OwnExtensionRequest) }),
      headers: ["cache-control"],
    },
  ],
  errors: [error(401, "unauthorized"), error(404, "not_found"), error(503, "unavailable")],
  description:
    "The kind extension only. Both kinds, with the kind, are read from student.extension-requests-second.get (ARH-E1b).",
});

export const studentExtensionRequestsV2Get = defineRoute({
  id: "student.extension-requests-second.get",
  method: "GET",
  path: "/api/v1/student/assignments/{assignmentId}/extension-requests-v2",
  inventory: "app/api/student/assignments/[assignmentId]/extension-requests-v2/route.ts",
  access: "student_enrolled",
  summary: `The caller's own requests of both kinds on the assignment (ARH-E1b), oldest first: student.extension-requests.get with the late submissions and the kind, a longer deadline (extension) or a late submission (late_exception). A request made through the deprecated student.deadline-request.post has reasonId null. Nothing of another student. ${C23_REQUEST}`,
  request: { params: AssignmentParams },
  responses: [
    {
      status: 200,
      description: "the student's requests, possibly none",
      body: closed({ requests: Type.Array(OwnExtensionRequestV2) }),
      headers: ["cache-control"],
    },
  ],
  errors: [error(401, "unauthorized"), error(404, "not_found"), error(503, "unavailable")],
});

export const studentExtensionRequestPost = defineRoute({
  id: "student.extension-request.post",
  method: "POST",
  path: "/api/v1/student/assignments/{assignmentId}/extension-requests",
  inventory: "app/api/student/assignments/[assignmentId]/extension-requests/route.ts",
  access: "student_enrolled",
  summary: `A student of the assignment asks its teacher for a longer deadline until proposedAt, with a reason from the closed list of N-13 and a note of 1 to ${DEADLINE_REQUEST_TEXT_MAX} characters (trimmed; no document is asked for). Only while the deadline that holds for the student lasts: after it, or on an assignment without a deadline, 409 not_open. proposedAt must be later than that deadline (422). At most one open request per student and assignment, of either kind: a second is 409 conflict. The request changes no deadline until the teacher approves it. ${C23_REQUEST}`,
  request: {
    params: AssignmentParams,
    contentType: "application/json",
    maxBodyBytes: 4096,
    body: closed({
      reasonId: ExceptionReasonId,
      note: RequestText,
      proposedAt: Instant,
      /** Default extension (ARH-E1b). */
      kind: Type.Optional(RequestKind),
      /** Makes the request idempotent (ARH-E1b). */
      requestKey: Type.Optional(AnyCaseUuid),
    }),
  },
  description:
    "kind (ARH-E1b, default extension): extension asks for a longer deadline as the summary says; late_exception asks for a late submission until proposedAt, which must be later than now, than the deadline that holds for the student and than the student's latest exception (422), and is open also after the deadline (no 409 not_open). The reason of N-13 is kept for both kinds. requestKey: the same requestKey with the same body (kind, reasonId, note, proposedAt) answers the same request again with 201; with another body it is 409 conflict. The answer carries kind exactly when the body did.",
  responses: [
    {
      status: 201,
      description:
        "the pending request; for a repeated requestKey the earlier request in its present state, which may be approved, declined or withdrawn",
      body: closed({ request: AskedExtensionRequest }),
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
    error(409, "not_open"),
    error(503, "unavailable"),
  ],
});

export const studentExtensionRequestDelete = defineRoute({
  id: "student.extension-request.delete",
  method: "DELETE",
  path: "/api/v1/student/assignments/{assignmentId}/extension-requests/{requestId}",
  inventory: "app/api/student/assignments/[assignmentId]/extension-requests/[requestId]/route.ts",
  access: "student_enrolled",
  summary: `The student withdraws an own pending request of either kind (ARH-E1b); it is kept as withdrawn, appended to the request's trail and changes nothing else. A request that is no longer pending is 409 conflict. ${C23_REQUEST}`,
  request: { params: RequestParams },
  responses: [
    {
      status: 200,
      description: "the withdrawn request",
      body: closed({ request: OwnExtensionRequestV2 }),
      headers: ["cache-control"],
    },
  ],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(404, "not_found"),
    error(409, "conflict"),
    error(503, "unavailable"),
  ],
});

export const teacherExtensionRequestsGet = defineRoute({
  id: "teacher.extension-requests.get",
  method: "GET",
  path: "/api/v1/teacher/assignments/{assignmentId}/extension-requests",
  inventory: "app/api/teacher/assignments/[assignmentId]/extension-requests/route.ts",
  access: "course_teacher",
  summary: `The requests for a longer deadline of the assignment's students inside the teacher's boundary, oldest first, with their reason and note. extensionId is the extension an approval made. ${C23_REQUEST}`,
  request: { params: AssignmentParams },
  responses: [
    {
      status: 200,
      description: "the requests, possibly none",
      body: closed({ requests: Type.Array(ExtensionRequest) }),
      headers: ["cache-control"],
    },
  ],
  errors: [error(401, "unauthorized"), error(404, "not_found"), error(503, "unavailable")],
  description:
    "The kind extension only. Both kinds, with the kind, are read from teacher.extension-requests-second.get (ARH-E1b).",
});

export const teacherExtensionRequestsV2Get = defineRoute({
  id: "teacher.extension-requests-second.get",
  method: "GET",
  path: "/api/v1/teacher/assignments/{assignmentId}/extension-requests-v2",
  inventory: "app/api/teacher/assignments/[assignmentId]/extension-requests-v2/route.ts",
  access: "course_teacher",
  summary: `The requests of both kinds of the assignment's students inside the teacher's boundary (ARH-E1b), oldest first: teacher.extension-requests.get with the late submissions, the kind and exceptionId, the exception an approval of a late_exception request made. ${C23_REQUEST}`,
  request: { params: AssignmentParams },
  responses: [
    {
      status: 200,
      description: "the requests, possibly none",
      body: closed({ requests: Type.Array(ExtensionRequestV2) }),
      headers: ["cache-control"],
    },
  ],
  errors: [error(401, "unauthorized"), error(404, "not_found"), error(503, "unavailable")],
});

export const teacherExtensionRequestDecisionPost = defineRoute({
  id: "teacher.extension-request-decision.post",
  method: "POST",
  path: "/api/v1/teacher/assignments/{assignmentId}/extension-requests/{requestId}/decision",
  inventory:
    "app/api/teacher/assignments/[assignmentId]/extension-requests/[requestId]/decision/route.ts",
  access: "course_teacher",
  summary: `The teacher of the assignment decides a pending request for a longer deadline. approve: the extension (teacher.deadline-extension.post) is made until proposedAt in the same transaction, with reasonId or else the student's reason; if that command refuses (the time is no longer later than the deadline in force) or there is no reason, the answer is 422 and the request stays pending. decline: nothing else changes. An optional note of 1 to ${DEADLINE_REQUEST_TEXT_MAX} characters is shown to the student. A request that is no longer pending is 409. Success follows the database commit. ${C23_REQUEST}`,
  request: {
    params: RequestParams,
    contentType: "application/json",
    maxBodyBytes: 4096,
    body: Type.Union([
      closed({
        decision: Type.Literal("approve"),
        reasonId: Type.Optional(ExceptionReasonId),
        response: Type.Optional(RequestText),
        /** The kind of the request (ARH-E1b); without it only an extension is decided. */
        kind: Type.Optional(RequestKind),
      }),
      closed({
        decision: Type.Literal("decline"),
        response: Type.Optional(RequestText),
        kind: Type.Optional(RequestKind),
      }),
    ]),
  },
  responses: [
    {
      status: 200,
      description: "the decided request",
      body: closed({ request: DecidedExtensionRequest }),
      headers: ["cache-control"],
    },
  ],
  description:
    "kind (ARH-E1b) names the kind of the request: without it only an extension is decided and a late_exception request is 404; with it a request of the other kind is 404. Approving a late_exception request makes the exception of a late submission (teacher.late-exception.post) until proposedAt in the same transaction, under the same rules as above; exceptionId names it. The answer carries kind and exceptionId exactly when the body carried kind.",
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

// TIM-ROK-IZNIMKA-SRV: the teacher of an assignment gives a whole work team an
// extension of its deadline or an exception of a late submission, with a
// reason from the closed list of an extension for one student. A grant is
// never changed or removed; the submission of the team's shared document
// honours it, while a member's own extension or exception does not move the
// team's deadline. A member who joins later has the grant, one who leaves
// loses it. Database: institution.grant_team_deadline and
// institution.team_deadline_grants (20261224060000).

const TeamDeadlineGrant = closed({
  id: Uuid,
  teamId: Uuid,
  kind: literals(["extension", "late_exception"]),
  /** The team's deadline the extension replaced; null on a late exception. */
  previousAt: Type.Union([Instant, Type.Null()]),
  /** The team's new deadline, or the end of its late exception. */
  at: Instant,
  /** Null on a grant another teacher wrote. */
  reasonId: Type.Union([ExceptionReasonId, Type.Null()]),
  createdBy: Uuid,
  createdAt: Instant,
});

export const teacherTeamDeadlineGrantsGet = defineRoute({
  id: "teacher.team-deadline-grants.get",
  method: "GET",
  path: "/api/v1/teacher/assignments/{assignmentId}/team-deadline-grants",
  inventory: "app/api/teacher/assignments/[assignmentId]/team-deadline-grants/route.ts",
  access: "course_teacher",
  summary:
    "The deadline grants of the work teams of an assignment, oldest first, for its teacher. A grant of a team with a current member outside the caller's boundary is left out. reasonId is null on a grant another teacher wrote. An inaccessible, unknown or malformed assignment id returns 404.",
  request: { params: AssignmentParams },
  responses: [
    {
      status: 200,
      description: "the grants, possibly none",
      body: closed({ grants: Type.Array(TeamDeadlineGrant) }),
      headers: ["cache-control"],
    },
  ],
  errors: [error(401, "unauthorized"), error(404, "not_found"), error(503, "unavailable")],
});

export const teacherTeamDeadlineGrantPost = defineRoute({
  id: "teacher.team-deadline-grant.post",
  method: "POST",
  path: "/api/v1/teacher/assignments/{assignmentId}/team-deadline-grants",
  inventory: "app/api/teacher/assignments/[assignmentId]/team-deadline-grants/route.ts",
  access: "course_teacher",
  summary:
    "The teacher of the assignment gives one work team of it an extension of its deadline until at, or an exception of a late submission until at, with a reason from the closed list. An extension must be later than the team's deadline in force; a late exception later than now, than the team's deadline and than its earlier late exception. The team must have a current member and every current member must be within the caller's boundary. The grant is never changed or removed. Success follows the database commit. An inaccessible assignment or team returns 404; invalid input or a time that is not later 422.",
  request: {
    params: AssignmentParams,
    contentType: "application/json",
    maxBodyBytes: 4096,
    body: closed({
      teamId: AnyCaseUuid,
      kind: literals(["extension", "late_exception"]),
      at: Instant,
      reasonId: ExceptionReasonId,
    }),
  },
  responses: [
    {
      status: 201,
      description: "the recorded grant",
      body: closed({ grant: TeamDeadlineGrant }),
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
    error(503, "unavailable"),
  ],
});

export const deadlineExtensionRoutes = [
  teacherDeadlineExtensionsGet,
  teacherDeadlineExtensionPost,
  studentDeadlineHistoryGet,
  teacherLateExceptionsGet,
  teacherLateExceptionPost,
  studentLateExceptionsGet,
  teacherTeamDeadlineGrantsGet,
  teacherTeamDeadlineGrantPost,
  studentDeadlineRequestsGet,
  studentDeadlineRequestPost,
  studentDeadlineRequestDelete,
  teacherDeadlineRequestsGet,
  teacherDeadlineRequestDecisionPost,
  teacherDeadlineExtensionSomePost,
  studentExtensionRequestsGet,
  studentExtensionRequestsV2Get,
  studentExtensionRequestPost,
  studentExtensionRequestDelete,
  teacherExtensionRequestsGet,
  teacherExtensionRequestsV2Get,
  teacherExtensionRequestDecisionPost,
] as const;
