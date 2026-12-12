import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { NOTIFICATIONS_PAGE_SIZE, NotificationId, NotificationState } from "./notifications.ts";
import { MUTATION_GUARD } from "./shared.ts";
import { CODE_POINT, END } from "./teacher.ts";

// NF-N-PRIGOVOR-SRV nf-n-prigovor-srv (Ductus#2071; orchestrator 6 Dec 2026): the student's
// objection to the published assessment of an own graded work (teacher.assessment-publication.post,
// NF-N-OBRAZ-SRV) and the teacher's one answer. Migration 20261223110000.
//
// Who may comes from the relation to the work, never the role alone (C-23):
//   objecting and reading the own   the student owner of a graded (not practice) work with a
//                                   published assessment
//   reading and answering           a teacher of the work
//   the trail                       a confirmed administrator of the own institution: that an
//                                   objection exists and was answered, never its text, student
//                                   or work
// An objection changes nothing by itself (PRODUCT §11): never the publication, the grade, the
// submission or the evidence, and nothing decides or sanctions automatically. A correction is a
// later publication the teacher makes with teacher.assessment-publication.post; the answer only
// links it.

/** At most this many objections of one work, answered ones included. */
export const ASSESSMENT_OBJECTIONS_PER_WORK = 20;
/** The faculty's period when the institution sets none: calendar days in Zagreb after publication. */
export const ASSESSMENT_OBJECTION_DEFAULT_DAYS = 8;
export const ASSESSMENT_OBJECTION_STATES = ["received", "answered", "corrected"] as const;
export const ASSESSMENT_OBJECTION_TRAIL_ACTIONS = ["filed", "answered", "corrected"] as const;
export const ASSESSMENT_OBJECTION_EVENTS = ["filed", "answered"] as const;
/** A page of the trail: the server reads one more to tell whether there is a next one. */
export const ASSESSMENT_OBJECTION_TRAIL_PAGE_SIZE = 50;

const literals = <T extends string>(values: readonly T[]) =>
  Type.Union(values.map((value) => Type.Literal(value)));
const nullable = <T extends Parameters<typeof Type.Union>[0][number]>(schema: T) =>
  Type.Union([schema, Type.Null()]);

const LowerUuid = Type.String({
  pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
});
const AnyCaseUuid = Type.String({
  pattern: "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$",
});
/** Date.toISOString of a finite instant. */
const Instant = Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$" });
/** A work id (evidence.document.id): 1 to 256 code points, trimmed, no control character. */
const WorkId = Type.String({
  pattern: `^(?!\\s)(?:${CODE_POINT}|[^\\u0000-\\u001f\\u007f-\\u009f\\uD800-\\uDFFF]){1,256}(?<!\\s)${END}`,
});
const CriterionId = Type.String({ pattern: "^[a-z0-9][a-z0-9_-]{0,31}$" });
/**
 * The text of an objection or an answer, as a comment body: 1 to 2000 code points with a
 * non-space. NFC, no control character but newline and tab and no bidi control stay the
 * database's (422).
 */
const ObjectionText = Type.String({
  pattern: `^(?=[\\s\\S]*\\S)(?:${CODE_POINT}|[^\\uD800-\\uDFFF]){1,2000}${END}`,
});
const State = literals(ASSESSMENT_OBJECTION_STATES);

/** What the student owner reads of an own objection. */
const OwnObjectionFields = {
  id: LowerUuid,
  /** The publication objected to: the latest one when the objection was made. */
  publicationId: LowerUuid,
  /** One criterion of that publication, or null. */
  criterionId: nullable(CriterionId),
  /** One paragraph of the work (the editor's node id), or null. */
  nodeId: nullable(LowerUuid),
  text: ObjectionText,
  /** received: no answer yet; answered; corrected: the answer names a later publication. */
  state: State,
  /** The teacher's answer, or null while received. */
  answer: nullable(ObjectionText),
  /** The later publication that corrects the assessment; only when corrected. */
  correctedPublicationId: nullable(LowerUuid),
  createdAt: Instant,
  answeredAt: nullable(Instant),
};
export const AssessmentObjection = closed(OwnObjectionFields);

/** What a teacher of the work reads of an objection. */
export const TeacherAssessmentObjection = closed({
  ...OwnObjectionFields,
  documentId: WorkId,
  studentId: LowerUuid,
  /** The teacher who answered, or null while received. */
  answeredBy: nullable(LowerUuid),
});

export const AssessmentObjectionWindow = closed({
  /** The latest publication of the work: the only one an objection may name. */
  publicationId: LowerUuid,
  /** Until when it may be objected to (the faculty's days after the publication, in Zagreb). */
  openUntil: Instant,
  /** Whether the period lasts at the time of the answer (the database's clock). */
  open: Type.Boolean(),
});

export const AssessmentObjectionInput = closed({
  publicationId: AnyCaseUuid,
  text: ObjectionText,
  criterionId: Type.Optional(nullable(CriterionId)),
  nodeId: Type.Optional(nullable(AnyCaseUuid)),
});

export const AssessmentObjectionAnswerInput = Type.Union([
  closed({ outcome: Type.Literal("answered"), text: ObjectionText }),
  closed({
    outcome: Type.Literal("corrected"),
    text: ObjectionText,
    correctedPublicationId: AnyCaseUuid,
  }),
]);

const WorkParams = closed({ documentId: WorkId });
const AssignmentParams = closed({ assignmentId: Type.String({ minLength: 1 }) });
const AnswerParams = closed({
  assignmentId: Type.String({ minLength: 1 }),
  objectionId: Type.String({ minLength: 1 }),
});

const C23_STUDENT =
  "Only the student owner of the work: another student, a teacher, an administrator, anyone of another institution, a practice work, a work with nothing published yet, an unknown and a malformed id all read the same 404.";
const C23_TEACHER =
  "Only a teacher of the work (through the course or the student's seminar group): another teacher, an administrator, a student, a practice assignment, another institution's, an unknown and a malformed id all read the same 404.";
const NOTHING_BY_ITSELF =
  "An objection changes nothing by itself (PRODUCT §11): never the publication, the grade, the submission or the evidence, and never an automatic change or sanction.";

export const studentAssessmentObjectionsGet = defineRoute({
  id: "student.assessment-objections.get",
  method: "GET",
  path: "/api/v1/works/{documentId}/assessment-objections",
  inventory: "app/api/works/[documentId]/assessment-objections/route.ts",
  access: "student_owner",
  summary: `The student's own graded work: until when its latest published assessment may be objected to, {window: {publicationId, openUntil, open}} (null before the first publication), and the student's own objections of the work, oldest first, each with its state (received, answered, corrected) and the teacher's answer. ${C23_STUDENT}`,
  request: { params: WorkParams },
  responses: [
    {
      status: 200,
      description: "the period and the own objections, possibly none",
      body: closed({
        window: nullable(AssessmentObjectionWindow),
        objections: Type.Array(AssessmentObjection, { maxItems: ASSESSMENT_OBJECTIONS_PER_WORK }),
      }),
      headers: ["cache-control"],
    },
  ],
  errors: [error(401, "unauthorized"), error(404, "not_found"), error(503, "unavailable")],
});

export const studentAssessmentObjectionPost = defineRoute({
  id: "student.assessment-objection.post",
  method: "POST",
  path: "/api/v1/works/{documentId}/assessment-objections",
  inventory: "app/api/works/[documentId]/assessment-objections/route.ts",
  access: "student_owner",
  summary: `The student owner objects to the published assessment of the own graded work: exactly {publicationId, text, criterionId?, nodeId?}, at most 16 KiB, application/json. Only the own graded work with a published assessment, and only against its latest publication: a publicationId that is no longer the latest is 409 conflict. Only within the faculty's period (the institution's assessment_objection_days, by default ${ASSESSMENT_OBJECTION_DEFAULT_DAYS} calendar days in Zagreb after the publication): after it, 409 not_open. One open (received) objection per work at a time (a second is 409 conflict), at most ${ASSESSMENT_OBJECTIONS_PER_WORK} per work (422). text is 1 to 2000 characters as a comment body; criterionId, when given, must be a criterion of that publication (422); nodeId names one paragraph. Answers 201 {objection} in state received; the teachers of the work are told. ${NOTHING_BY_ITSELF} ${C23_STUDENT}`,
  request: {
    params: WorkParams,
    contentType: "application/json",
    maxBodyBytes: 16 * 1024,
    body: AssessmentObjectionInput,
  },
  responses: [
    {
      status: 201,
      description: "the received objection",
      body: closed({ objection: AssessmentObjection }),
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

export const teacherAssessmentObjectionsGet = defineRoute({
  id: "teacher.assessment-objections.get",
  method: "GET",
  path: "/api/v1/teacher/assignments/{assignmentId}/assessment-objections",
  inventory: "app/api/teacher/assignments/[assignmentId]/assessment-objections/route.ts",
  access: "course_teacher",
  summary: `The objections to the published assessments of the assignment's works, oldest first, only of the works the caller teaches: the work, the student, the publication objected to, the text, the state and the answer. ${C23_TEACHER}`,
  request: { params: AssignmentParams },
  responses: [
    {
      status: 200,
      description: "the objections, possibly none",
      body: closed({ objections: Type.Array(TeacherAssessmentObjection) }),
      headers: ["cache-control"],
    },
  ],
  errors: [error(401, "unauthorized"), error(404, "not_found"), error(503, "unavailable")],
});

export const teacherAssessmentObjectionAnswerPost = defineRoute({
  id: "teacher.assessment-objection-answer.post",
  method: "POST",
  path: "/api/v1/teacher/assignments/{assignmentId}/assessment-objections/{objectionId}/answer",
  inventory:
    "app/api/teacher/assignments/[assignmentId]/assessment-objections/[objectionId]/answer/route.ts",
  access: "course_teacher",
  summary: `A teacher of the work answers an objection once: exactly {outcome: "answered", text} or {outcome: "corrected", text, correctedPublicationId}, at most 16 KiB, application/json. A correction is a later publication of the same work the teacher made before with teacher.assessment-publication.post; the answer only links it, and any other publication is 422. text is 1 to 2000 characters as a comment body. An objection already answered is 409 conflict. Answers {objection}; the student is told. The answer changes nothing else. ${C23_TEACHER}`,
  request: {
    params: AnswerParams,
    contentType: "application/json",
    maxBodyBytes: 16 * 1024,
    body: AssessmentObjectionAnswerInput,
  },
  responses: [
    {
      status: 200,
      description: "the answered objection",
      body: closed({ objection: TeacherAssessmentObjection }),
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

// The notifications of the kind assessment_objection. Like the other own lists, NOT a kind of
// notifications.list.get (a wider enum in a response breaks clients) and not in NOTIFICATION_KINDS
// or NOTIFICATION_KINDS_ALL: notifications.list.get leaves these out, notifications.read.post marks
// them, and archive, snooze and restore take them. Identifiers only, never the text.
const AssessmentObjectionNotification = closed({
  id: NotificationId,
  kind: Type.Literal("assessment_objection"),
  /** The objection; it carries no access to it. */
  objectionId: NotificationId,
  assignmentId: NotificationId,
  documentId: WorkId,
  /** filed: told to a teacher of the work; answered: told to the student owner. */
  event: literals(ASSESSMENT_OBJECTION_EVENTS),
  createdAt: Instant,
  readAt: nullable(Instant),
  ...NotificationState,
});
export const AssessmentObjectionNotificationsPage = closed({
  notifications: Type.Array(AssessmentObjectionNotification, {
    maxItems: NOTIFICATIONS_PAGE_SIZE,
  }),
  nextBefore: nullable(NotificationId),
});

export const notificationsAssessmentObjectionsGet = defineRoute({
  id: "notifications.assessment-objections.list.get",
  method: "GET",
  path: "/api/v1/notifications/assessment-objections",
  inventory: "app/api/notifications/assessment-objections/route.ts",
  access: "signed_in",
  summary:
    "The signed-in account's notifications of objections to published assessments, newest first: a teacher of the work is told that the student filed one (event filed), the student owner that the teacher answered (event answered). Each names the objection, the assignment and the work (identifiers only, never the text: read it with student.assessment-objections.get or teacher.assessment-objections.get). Nobody is told of their own act. Only the one told sees a notification, and only while they keep their relation to the work. Start without a cursor; pass nextBefore as before to continue (a cursor that is not the caller's own of this kind returns 404, a malformed one 422). Mark one read with notifications.read.post. notifications.list.get leaves these out.",
  request: { query: closed({ before: Type.Optional(NotificationId) }) },
  responses: [
    {
      status: 200,
      description: "one page of notifications",
      body: AssessmentObjectionNotificationsPage,
      headers: ["cache-control"],
    },
  ],
  errors: [
    error(401, "unauthorized"),
    error(404, "not_found"),
    error(422, "invalid_input"),
    error(503, "unavailable"),
  ],
});

const TrailEvent = closed({
  id: LowerUuid,
  objectionId: LowerUuid,
  assignmentId: LowerUuid,
  action: literals(ASSESSMENT_OBJECTION_TRAIL_ACTIONS),
  occurredAt: Instant,
});
export const AssessmentObjectionTrailPage = closed({
  events: Type.Array(TrailEvent, { maxItems: ASSESSMENT_OBJECTION_TRAIL_PAGE_SIZE }),
  nextBefore: nullable(LowerUuid),
});

export const institutionAssessmentObjectionTrailGet = defineRoute({
  id: "institution.assessment-objection-trail.get",
  method: "GET",
  path: "/api/v1/institution/assessment-objection-trail",
  inventory: "app/api/institution/assessment-objection-trail/route.ts",
  access: "institution_admin",
  summary:
    "The trail of the objections to published assessments in the caller's institution, for a confirmed administrator, newest first, in pages of 50: that an objection was filed, answered or answered with a correction, with the assignment and the time. The administrator sees only that objections exist and were answered, never the text, the student or the work. Start without a cursor; pass nextBefore as before to continue (a cursor that is not an event of the institution returns 404, a malformed one 422). A caller who is not an administrator is 403.",
  request: { query: closed({ before: Type.Optional(AnyCaseUuid) }) },
  responses: [
    {
      status: 200,
      description: "one page of the trail",
      body: AssessmentObjectionTrailPage,
      headers: ["cache-control"],
    },
  ],
  errors: [
    error(401, "unauthorized"),
    error(403, "forbidden"),
    error(404, "not_found"),
    error(422, "invalid_input"),
    error(503, "unavailable"),
  ],
});

export const assessmentObjectionRoutes = [
  studentAssessmentObjectionsGet,
  studentAssessmentObjectionPost,
  teacherAssessmentObjectionsGet,
  teacherAssessmentObjectionAnswerPost,
  notificationsAssessmentObjectionsGet,
  institutionAssessmentObjectionTrailGet,
] as const;
