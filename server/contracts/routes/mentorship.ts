// SRV-1407 (Plan M2, D-204): a mentorship comes into being only when the
// teacher a student asked approves the request. The request moves
// requested -> approved | declined | withdrawn, once; each route below is one
// of those moves on one request, named by its path. The teacher's list of open
// requests is teacher.mentorship-requests.get (SRV-27), unchanged; the older
// teacher.mentorship-request-decision.post stays for its clients.
import { type TSchema, Type } from "@sinclair/typebox";

import { closed, defineRoute, error, problemFields } from "../schema/index.ts";

import { NotificationId, NotificationState } from "./notifications.ts";
import { MUTATION_GUARD } from "./shared.ts";
import { CODE_POINT, END } from "./teacher.ts";

const PATH = "/api/v1/mentorship-requests";
const INVENTORY = "app/api/mentorship-requests";
/** A UUID in any case; the server reads it in lowercase. */
const AnyCaseUuid = Type.String({
  pattern: `^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}${END}`,
});
/** Lowercase UUID, as the database returns it. */
const Uuid = Type.String({
  pattern: `^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}${END}`,
});
const WorkType = Type.Union([
  Type.Literal("bachelor_thesis"),
  Type.Literal("master_thesis"),
  Type.Literal("specialist_thesis"),
  Type.Literal("doctoral_thesis"),
]);
/** As teacher.mentorship-request-decision.post: 1 to 600 code points, not blank. */
const DeclineReason = Type.String({
  pattern: `^(?=[\\s\\S]*\\S)(?:${CODE_POINT}|[^\\u0000\\uD800-\\uDFFF]){1,600}${END}`,
});
const params = closed({ requestId: Type.String({ minLength: 1 }) });
const json = { contentType: "application/json" } as const;
const BASE_ERRORS = [
  ...MUTATION_GUARD,
  error(401, "unauthorized"),
  error(404, "not_found"),
  error(409, "conflict"),
  error(503, "unavailable"),
] as const;
const BODY_ERRORS = [
  ...BASE_ERRORS,
  error(415, "unsupported_media_type"),
  error(400, "invalid_json"),
  error(422, "invalid_input"),
] as const;
/**
 * SRV-MENTOR-PRAVO (Daniel 12. 12. 2026.): the 404 of mentorship.requests.post
 * with an optional reason. mentorship_not_eligible: the caller is not a
 * student in the last year of an undergraduate or integrated programme, nor
 * in a graduate one (profile.me.get mentorshipEligible). A new 403 code on
 * this route would break v1 clients (scripts/check-breaking.ts).
 */
const NOT_FOUND_OR_NOT_ELIGIBLE = error(
  404,
  "not_found",
  closed({
    error: Type.Literal("not_found"),
    ...problemFields("not_found", 404),
    reason: Type.Optional(Type.Literal("mentorship_not_eligible")),
  }),
);
const answer = (state: string) => closed({ requestId: Uuid, state: Type.Literal(state) });

export const mentorshipRoutes = [
  defineRoute({
    id: "mentorship.requests.post",
    method: "POST",
    path: PATH,
    inventory: `${INVENTORY}/route.ts`,
    access: "student",
    summary:
      "The student asks a confirmed teacher of the own institution to mentor one work of a kind. Creates no mentorship. A teacher who is unknown, of another institution, unconfirmed, revoked or the caller reads 404; an open request or an open mentorship of the kind is 409.",
    request: {
      ...json,
      maxBodyBytes: 1024,
      body: closed({ teacherId: AnyCaseUuid, workType: WorkType }),
    },
    responses: [
      {
        status: 201,
        description: "the open request",
        body: answer("requested"),
        headers: ["cache-control"],
      },
    ],
    // SRV-MENTOR-PRAVO: a student who may not ask for a mentor reads the 404
    // of this route (not allowed reads as not existing) with the reason.
    errors: BODY_ERRORS.map((e) => (e.status === 404 ? NOT_FOUND_OR_NOT_ELIGIBLE : e)),
  }),
  defineRoute({
    id: "mentorship.request-approve.post",
    method: "POST",
    path: `${PATH}/{requestId}/approve`,
    inventory: `${INVENTORY}/[requestId]/approve/route.ts`,
    access: "teacher",
    summary:
      "The confirmed teacher the request was made to approves it; the mentorship, its work and the first version exist from the commit on. Approving again answers the same mentorship and writes nothing. Anyone else, the student and another institution's teacher included, and an unknown or malformed id read 404; a declined or withdrawn request is 409; a missing faculty rule for the kind is 503. No body.",
    request: { params },
    responses: [
      {
        status: 200,
        description: "the approved request and its mentorship",
        body: closed({ requestId: Uuid, state: Type.Literal("approved"), mentorshipId: Uuid }),
        headers: ["cache-control"],
      },
    ],
    errors: BASE_ERRORS,
  }),
  defineRoute({
    id: "mentorship.request-decline.post",
    method: "POST",
    path: `${PATH}/{requestId}/decline`,
    inventory: `${INVENTORY}/[requestId]/decline/route.ts`,
    access: "teacher",
    summary:
      "The confirmed teacher the request was made to declines it. The optional reason (1 to 600 code points, not blank) stays in the audit record; the student is not shown it. Declining again answers the same and writes nothing. Anyone else and an unknown or malformed id read 404; an approved or withdrawn request is 409.",
    request: {
      ...json,
      maxBodyBytes: 8192,
      params,
      body: closed({ reason: Type.Optional(DeclineReason) }),
    },
    responses: [
      {
        status: 200,
        description: "the declined request",
        body: answer("declined"),
        headers: ["cache-control"],
      },
    ],
    errors: BODY_ERRORS,
  }),
  defineRoute({
    id: "mentorship.request-withdraw.post",
    method: "POST",
    path: `${PATH}/{requestId}/withdraw`,
    inventory: `${INVENTORY}/[requestId]/withdraw/route.ts`,
    access: "student",
    summary:
      "The student withdraws the own open request. Withdrawing again answers the same and writes nothing. Anyone else and an unknown or malformed id read 404; an approved or declined request is 409. No body.",
    request: { params },
    responses: [
      {
        status: 200,
        description: "the withdrawn request",
        body: answer("withdrawn"),
        headers: ["cache-control"],
      },
    ],
    errors: BASE_ERRORS,
  }),
] as const;

// NF-A-MENTOR-PRIJENOS-SRV (Ductus#2071; orchestrator 6 Dec 2026): the lasting transfer of a
// leaving mentor's work by an administrator of the institution (migration
// 20261223170000_mentorship_transfer.sql). The preview lists what a person holds that needs a
// transfer: the open mentorships, the thesis committee places in force and the courses the person
// teaches or holds (a course moves with the existing course handover). The transfer moves every open
// mentorship and committee place to another confirmed teacher of the same institution in one
// transaction; from the commit on the old mentor reads nothing of the work and the new one reads it
// as its mentor, the mentor's working records stay with their author (D-130), each student is told
// (mentorship.mentor-changes.list.get) and the administrators' action log gains one entry. Who may
// is the SECURITY DEFINER RPC's; the caller and the institution come only from the session. Nothing
// here carries a text of a work, a grade or a measure of the writing (PRODUCT §5 rules 1-4, §3).
const TRANSFER_PATH = "/api/v1/institution/teachers/{teacherId}/mentorship-transfer";
const TRANSFER_INVENTORY = "app/api/institution/teachers/[teacherId]/mentorship-transfer/route.ts";
/** An instant as the server writes it: UTC with milliseconds. */
const Instant = Type.String({
  pattern: `^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z${END}`,
});
/** A work (document) id as the committee of a thesis names it. */
const DocumentId = Type.String({
  pattern: `^(?!\\s)(?:${CODE_POINT}|[^\\u0000-\\u001f\\u007f-\\u009f\\uD800-\\uDFFF]){1,256}(?<!\\s)${END}`,
});
const Count = Type.Integer({ minimum: 0, maximum: 2_147_483_647 });
/** What a person holds that needs a transfer, each list in a fixed order. */
export const MentorshipTransferPreview = closed({
  /** The open mentorships the person is the mentor of, oldest first. */
  mentorships: Type.Array(closed({ mentorshipId: Uuid, workType: WorkType, startedAt: Instant })),
  /** The thesis committees in force that name the person, by work. */
  committees: Type.Array(
    closed({
      documentId: DocumentId,
      role: Type.Union([Type.Literal("chair"), Type.Literal("member")]),
    }),
  ),
  /** The courses the person is an open teacher or the holder of; listed, not moved here. */
  courses: Type.Array(
    closed({
      courseId: Uuid,
      name: Type.String({ minLength: 1, maxLength: 200 }),
      academicYear: Type.String({ pattern: `^[0-9]{4}/[0-9]{4}${END}` }),
      holder: Type.Boolean(),
    }),
  ),
});
const teacherParams = closed({ teacherId: Type.String({ minLength: 1 }) });
const ADMIN_READ_ERRORS = [
  error(401, "unauthorized"),
  error(403, "forbidden"),
  error(404, "not_found"),
  error(422, "invalid_input"),
  error(503, "unavailable"),
] as const;
const ADMIN_WRITE_ERRORS = [
  ...MUTATION_GUARD,
  ...ADMIN_READ_ERRORS,
  error(415, "unsupported_media_type"),
  error(400, "invalid_json"),
] as const;

/** The mentor of a student's mentorship changed: the mentorship and the new mentor's name. */
const MentorChangeNotification = closed({
  id: NotificationId,
  kind: Type.Literal("mentor_changed"),
  /** The mentorship; it carries no access to anything. */
  targetId: NotificationId,
  workType: WorkType,
  /** The new mentor; null when the institution holds no name. */
  mentorName: Type.Union([
    closed({ givenName: Type.String({ minLength: 1 }), familyName: Type.String({ minLength: 1 }) }),
    Type.Null(),
  ]),
  createdAt: Instant,
  readAt: Type.Union([Instant, Type.Null()]),
  ...NotificationState,
});
export const MENTOR_CHANGES_PAGE_SIZE = 50;
export const MentorChangeNotificationsPage = closed({
  notifications: Type.Array(MentorChangeNotification, { maxItems: MENTOR_CHANGES_PAGE_SIZE }),
  nextBefore: Type.Union([NotificationId, Type.Null()]),
});

export const mentorshipTransferRoutes = [
  defineRoute({
    id: "mentorship.transfer-preview.get",
    method: "GET",
    path: TRANSFER_PATH,
    inventory: TRANSFER_INVENTORY,
    access: "institution_admin",
    summary:
      "A confirmed administrator of the institution reads what one person holds that needs a transfer before leaving: the open mentorships (id, kind of work, start), the thesis committee places in force (work, role) and the courses the person teaches or holds (a course moves with the course handover). No text of a work, grade or measure of the writing. A caller who is not an administrator is 403; a person of another institution and a missing one are 404; a malformed id is 422.",
    request: { params: teacherParams },
    responses: [
      {
        status: 200,
        description: "what the person holds",
        body: MentorshipTransferPreview,
        headers: ["cache-control"],
      },
    ],
    errors: ADMIN_READ_ERRORS,
  }),
  defineRoute({
    id: "mentorship.transfer.post",
    method: "POST",
    path: TRANSFER_PATH,
    inventory: TRANSFER_INVENTORY,
    access: "institution_admin",
    summary:
      "A confirmed administrator of the institution moves every open mentorship and every thesis committee place in force of the person in the path to toTeacherId, a teacher confirmed in the same institution and not revoked, in one transaction: from then on the previous mentor has no access to those works and the new one has it; the previous mentor's working notes stay with their author and do not pass on. Each student is told (mentorship.mentor-changes.list.get) and the administrators' action log gains one entry. Nothing to move answers transferId null and writes nothing, so a retry changes nothing. A caller who is not an administrator is 403; a person or a new teacher of another institution, missing, unconfirmed or revoked is 404; the same person, the administrator themself or the student of a moved work as the new teacher is 422.",
    request: {
      ...json,
      maxBodyBytes: 1024,
      params: teacherParams,
      body: closed({ toTeacherId: AnyCaseUuid }),
    },
    responses: [
      {
        status: 200,
        description: "the transfer, or none when there was nothing to move",
        body: closed({
          transferId: Type.Union([Uuid, Type.Null()]),
          mentorships: Count,
          committees: Count,
        }),
        headers: ["cache-control"],
      },
    ],
    errors: ADMIN_WRITE_ERRORS,
  }),
  defineRoute({
    id: "mentorship.mentor-changes.list.get",
    method: "GET",
    path: "/api/v1/notifications/mentor-changes",
    inventory: "app/api/notifications/mentor-changes/route.ts",
    access: "signed_in",
    summary:
      "The signed-in student's notifications that an administrator moved one of their mentorships to another mentor, newest first, each with the mentorship, its kind of work and the new mentor's name. Only the student of the mentorship is told. Start without a cursor; pass nextBefore as before to continue (a cursor that is not the caller's own of this kind returns 404, a malformed one 422). Mark one read with notifications.read.post; archive, snooze and restore it with the notification routes. notifications.list.get leaves these out.",
    request: { query: closed({ before: Type.Optional(NotificationId) }) },
    responses: [
      {
        status: 200,
        description: "one page of notifications",
        body: MentorChangeNotificationsPage,
        headers: ["cache-control"],
      },
    ],
    errors: [
      error(401, "unauthorized"),
      error(404, "not_found"),
      error(422, "invalid_input"),
      error(503, "unavailable"),
    ],
  }),
] as const;

// NF-A-MENTOR-ZAMJENA-SRV (Ductus#2071; orchestrator 6 Dec 2026): a mentor's temporary substitute
// (sick leave, absence; migration 20261223600000_mentor_substitution.sql). The mentor of an open
// mentorship proposes another confirmed teacher of the institution for a period; an administrator
// confirms or declines it; while the period runs the substitute holds the mentor's rights on that
// work and when it ends they end by themselves. The mentor's private notes never pass to the
// substitute (D-130). The student is told on a confirmation (mentorship.substitute-notices.list.get)
// and sees each opening by the substitute in the access log (§5 rule 17). Who may is the SECURITY
// DEFINER RPC's; the caller and the institution come only from the session. Nothing here carries a
// reason for the absence, a text of a work, a grade or a measure of the writing (PRODUCT §5 rules
// 1-4, §3).
const SUBSTITUTIONS_PATH = "/api/v1/mentor-substitutions";
const SUBSTITUTIONS_INVENTORY = "app/api/mentor-substitutions";
/** The state of a substitution now: proposed, confirmed for later, running, over or refused. */
export const MentorSubstitutionStatus = Type.Union([
  Type.Literal("pending"),
  Type.Literal("scheduled"),
  Type.Literal("active"),
  Type.Literal("expired"),
  Type.Literal("declined"),
  Type.Literal("ended"),
]);
/** A person's name as the institution holds it; null when it holds none. */
const PersonName = Type.Union([
  closed({ givenName: Type.String({ minLength: 1 }), familyName: Type.String({ minLength: 1 }) }),
  Type.Null(),
]);
/** The longest list the server gives, newest proposal first. */
export const MENTOR_SUBSTITUTIONS_MAX = 200;
/** One substitution as the caller may see it; part says why. */
export const MentorSubstitution = closed({
  substitutionId: Uuid,
  /** The caller's part: the proposing mentor, the substitute, the student or an administrator. */
  part: Type.Union([
    Type.Literal("mentor"),
    Type.Literal("substitute"),
    Type.Literal("student"),
    Type.Literal("admin"),
  ]),
  mentorshipId: Uuid,
  /** The work of the mentorship; null for an administrator (§3) and for one without a work yet. */
  assignmentId: Type.Union([Uuid, Type.Null()]),
  /** The student; null for an administrator (§3). */
  studentId: Type.Union([Uuid, Type.Null()]),
  workType: WorkType,
  mentorId: Uuid,
  mentorName: PersonName,
  substituteId: Uuid,
  substituteName: PersonName,
  /** The period: from startsAt (included) to endsAt (excluded). */
  startsAt: Instant,
  endsAt: Instant,
  status: MentorSubstitutionStatus,
  proposedAt: Instant,
  decidedAt: Type.Union([Instant, Type.Null()]),
  endedAt: Type.Union([Instant, Type.Null()]),
});
export const MentorSubstitutionList = closed({
  substitutions: Type.Array(MentorSubstitution, { maxItems: MENTOR_SUBSTITUTIONS_MAX }),
});
const substitutionAnswer = (status: TSchema) => closed({ substitutionId: Uuid, status });
const substitutionParams = closed({ substitutionId: Type.String({ minLength: 1 }) });

/** A substitute was confirmed for the student's mentorship: who, for which period, and its state. */
const MentorSubstituteNotification = closed({
  id: NotificationId,
  kind: Type.Literal("mentor_substitute"),
  /** The mentorship; it carries no access to anything. */
  targetId: NotificationId,
  workType: WorkType,
  /** The substitute; null when the institution holds no name. */
  substituteName: PersonName,
  startsAt: Instant,
  endsAt: Instant,
  status: MentorSubstitutionStatus,
  createdAt: Instant,
  readAt: Type.Union([Instant, Type.Null()]),
  ...NotificationState,
});
export const MENTOR_SUBSTITUTE_NOTICES_PAGE_SIZE = 50;
export const MentorSubstituteNotificationsPage = closed({
  notifications: Type.Array(MentorSubstituteNotification, {
    maxItems: MENTOR_SUBSTITUTE_NOTICES_PAGE_SIZE,
  }),
  nextBefore: Type.Union([NotificationId, Type.Null()]),
});

export const mentorSubstitutionRoutes = [
  defineRoute({
    id: "mentorship.substitution.post",
    method: "POST",
    path: "/api/v1/mentorships/{mentorshipId}/substitutions",
    inventory: "app/api/mentorships/[mentorshipId]/substitutions/route.ts",
    access: "mentor_teacher",
    summary:
      "The mentor of an open mentorship, with the confirmed teacher role, proposes substituteId, a teacher confirmed in the same institution and not revoked, as the temporary substitute from startsAt (included) to endsAt (excluded). Nothing changes until an administrator confirms it. No reason is asked. Another person's, an ended and a missing mentorship and a substitute of another institution, missing, unconfirmed or revoked are 404; the mentor themself or the student as the substitute, a period that does not end after its start, ends in the past, is longer than 366 days or starts more than 366 days ahead is 422; another open or confirmed substitution of the mentorship overlapping the period is 409.",
    request: {
      ...json,
      maxBodyBytes: 1024,
      params: closed({ mentorshipId: Type.String({ minLength: 1 }) }),
      body: closed({ substituteId: AnyCaseUuid, startsAt: Instant, endsAt: Instant }),
    },
    responses: [
      {
        status: 201,
        description: "the proposal, waiting for an administrator",
        body: substitutionAnswer(Type.Literal("pending")),
        headers: ["cache-control"],
      },
    ],
    errors: BODY_ERRORS,
  }),
  defineRoute({
    id: "mentorship.substitutions.get",
    method: "GET",
    path: SUBSTITUTIONS_PATH,
    inventory: `${SUBSTITUTIONS_INVENTORY}/route.ts`,
    access: "signed_in",
    summary:
      "The substitutions the signed-in person has a part in, newest proposal first, at most 200: as the proposing mentor every proposal; as the substitute every confirmed one naming them, with the work to open; as the student every confirmed one of their mentorships; as an administrator every one of the institution, without the student or the work (§3). Each with both teachers' names, the period and its state now. Anyone else gets an empty list.",
    request: {},
    responses: [
      {
        status: 200,
        description: "the caller's substitutions",
        body: MentorSubstitutionList,
        headers: ["cache-control"],
      },
    ],
    errors: [error(401, "unauthorized"), error(503, "unavailable")],
  }),
  defineRoute({
    id: "mentorship.substitution-decision.post",
    method: "POST",
    path: "/api/v1/institution/mentor-substitutions/{substitutionId}/decision",
    inventory: "app/api/institution/mentor-substitutions/[substitutionId]/decision/route.ts",
    access: "institution_admin",
    summary:
      "A confirmed administrator of the institution confirms or declines a pending proposal. On a confirmation the substitute holds the mentor's rights on the work for the period (status scheduled or active) and the student is told (mentorship.substitute-notices.list.get). A caller who is not an administrator is 403; a proposal of another institution, a missing one and a substitute no longer a confirmed teacher are 404; the administrator as its mentor or substitute is 422; a proposal no longer pending, or one overlapping another confirmed substitution, is 409.",
    request: {
      ...json,
      maxBodyBytes: 1024,
      params: substitutionParams,
      body: closed({ decision: Type.Union([Type.Literal("confirm"), Type.Literal("decline")]) }),
    },
    responses: [
      {
        status: 200,
        description: "the decided proposal and its state now",
        body: substitutionAnswer(
          Type.Union([Type.Literal("scheduled"), Type.Literal("active"), Type.Literal("declined")]),
        ),
        headers: ["cache-control"],
      },
    ],
    errors: [...ADMIN_WRITE_ERRORS, error(409, "conflict")],
  }),
  defineRoute({
    id: "mentorship.substitution-end.post",
    method: "POST",
    path: `${SUBSTITUTIONS_PATH}/{substitutionId}/end`,
    inventory: `${SUBSTITUTIONS_INVENTORY}/[substitutionId]/end/route.ts`,
    access: "signed_in",
    summary:
      "The mentor who proposed it (still the mentor, with the confirmed teacher role) or an administrator of the institution ends a pending, scheduled or active substitution now; from then on the substitute has no rights on the work. Anyone else, the substitute and the student included, and an unknown or malformed id read 404; one already over, declined or ended is 409. No body.",
    request: { params: substitutionParams },
    responses: [
      {
        status: 200,
        description: "the ended substitution",
        body: substitutionAnswer(Type.Literal("ended")),
        headers: ["cache-control"],
      },
    ],
    errors: BASE_ERRORS,
  }),
  defineRoute({
    id: "mentorship.substitute-notices.list.get",
    method: "GET",
    path: "/api/v1/notifications/mentor-substitutes",
    inventory: "app/api/notifications/mentor-substitutes/route.ts",
    access: "signed_in",
    summary:
      "The signed-in student's notifications that an administrator confirmed a temporary substitute for one of their mentorships, newest first, each with the mentorship, its kind of work, the substitute's name, the period and its state now. Only the student of the mentorship is told. Start without a cursor; pass nextBefore as before to continue (a cursor that is not the caller's own of this kind returns 404, a malformed one 422). Mark one read with notifications.read.post; archive, snooze and restore it with the notification routes. notifications.list.get leaves these out.",
    request: { query: closed({ before: Type.Optional(NotificationId) }) },
    responses: [
      {
        status: 200,
        description: "one page of notifications",
        body: MentorSubstituteNotificationsPage,
        headers: ["cache-control"],
      },
    ],
    errors: [
      error(401, "unauthorized"),
      error(404, "not_found"),
      error(422, "invalid_input"),
      error(503, "unavailable"),
    ],
  }),
] as const;
