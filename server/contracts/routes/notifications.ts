import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";
import { MUTATION_GUARD } from "./shared.ts";
import { CODE_POINT, END } from "./teacher.ts";
import { WorkId } from "./versions.ts";
import { RequestKeyWithoutConflict } from "./request-key.ts";

export const NOTIFICATIONS_PAGE_SIZE = 50;
export const NotificationId = Type.String({
  pattern:
    "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}(?![\\s\\S])",
});
const Instant = Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$" });
// SRV-OBAV-ARHIVA (Ductus#2063, Daniel 3. 12.): the archive and the snooze of the caller's own
// notification, kept per account on the server so they follow the account on every device. Optional
// only because a new required field in a response is a breaking change (contracts:breaking); the
// server always sends both. A snooze that has passed reads as null. A list never leaves an archived
// or snoozed notification out: the page and its cursor stay as they were, the client decides.
// SRV-OBAV-ARHIVA-MENTOR: the mentorship list (notifications.mentorship-opened.list.get) uses the same
// fragment.
export const NotificationState = {
  /** When the recipient put it in the archive; null: in the inbox. */
  archivedAt: Type.Optional(Type.Union([Instant, Type.Null()])),
  /** Until when the recipient put it away; null: not snoozed (or the time has passed). */
  snoozedUntil: Type.Optional(Type.Union([Instant, Type.Null()])),
};
const Notification = closed({
  id: NotificationId,
  kind: Type.Union([
    Type.Literal("assignment_version"),
    Type.Literal("course_handover"),
    Type.Literal("comment_posted"),
    Type.Literal("submission_recorded"),
    Type.Literal("deadline_reminder"),
  ]),
  targetId: NotificationId,
  createdAt: Instant,
  readAt: Type.Union([Instant, Type.Null()]),
  ...NotificationState,
});
export const NotificationsPage = closed({
  notifications: Type.Array(Notification, { maxItems: NOTIFICATIONS_PAGE_SIZE }),
  nextBefore: Type.Union([NotificationId, Type.Null()]),
});

// SRV-1607 (Ductus#2052): the student is told when the teacher returns the work for revision
// (SRV-1606). It is NOT a sixth kind of notifications.list.get: a wider enum in a response
// breaks clients (contracts:breaking). It is its own list (a new route, a new minor version);
// notifications.list.get leaves these notifications out, notifications.read.post marks them.
const DocumentId = Type.String({
  pattern: `^(?!\\s)(?:${CODE_POINT}|[^\\u0000-\\u001f\\u007f-\\u009f\\uD800-\\uDFFF]){1,256}(?<!\\s)${END}`,
});
const RevisionNotification = closed({
  id: NotificationId,
  /** The assignment of the returned work; it carries no access to it. */
  targetId: NotificationId,
  /** The returned work. */
  documentId: DocumentId,
  /** The teacher's comment. */
  comment: Type.String({ minLength: 1, maxLength: 2000 }),
  /** The new revision due date; a reminder, it never blocks writing or submitting. */
  revisionDueAt: Type.Union([Instant, Type.Null()]),
  createdAt: Instant,
  readAt: Type.Union([Instant, Type.Null()]),
  ...NotificationState,
});
export const RevisionNotificationsPage = closed({
  notifications: Type.Array(RevisionNotification, { maxItems: NOTIFICATIONS_PAGE_SIZE }),
  nextBefore: Type.Union([NotificationId, Type.Null()]),
});

// F4-MEN-R10-SRV (MEN-05): a new message of a work and a consultation slot that waits for an
// answer. Like the two lists above, NOT kinds of notifications.list.get (a wider enum breaks
// clients, contracts:breaking): its own list; notifications.list.get leaves them out and
// notifications.read.post marks them. Only identifiers and the kind: the text of a message and
// the time of a slot are read with work.messages.get and work.consultation-slots.get.
//   message_posted  the other side of the work wrote: the student owner (a teacher wrote) or a
//                   teacher of the work (the student wrote); never the author
//   slot_requested  the student asked for a slot: a teacher of the work
//   slot_proposed   the teacher proposed another time: the student owner
const MessageSlotNotification = closed({
  id: NotificationId,
  kind: Type.Union([
    Type.Literal("message_posted"),
    Type.Literal("slot_requested"),
    Type.Literal("slot_proposed"),
  ]),
  /** The assignment of the work; it carries no access to it. */
  targetId: NotificationId,
  /** The work the message or slot belongs to. */
  documentId: DocumentId,
  /** The slot of slot_requested and slot_proposed; null for a message. */
  slotId: Type.Union([NotificationId, Type.Null()]),
  createdAt: Instant,
  readAt: Type.Union([Instant, Type.Null()]),
  ...NotificationState,
});
export const MessageSlotNotificationsPage = closed({
  notifications: Type.Array(MessageSlotNotification, { maxItems: NOTIFICATIONS_PAGE_SIZE }),
  nextBefore: Type.Union([NotificationId, Type.Null()]),
});

// SRV-DS-OBAVIJESTI: a questionnaire of the student's course opened. Like the lists above, NOT a
// kind of notifications.list.get (a wider enum breaks clients): its own list; notifications.list.get
// leaves it out and notifications.read.post marks it. Identifiers only, no title: the title is
// read with the student questionnaire routes.
const QuestionnaireNotification = closed({
  id: NotificationId,
  kind: Type.Literal("questionnaire_opened"),
  /** The questionnaire that opened; it carries no access to it. */
  targetId: NotificationId,
  /** The course of the questionnaire. */
  courseId: NotificationId,
  createdAt: Instant,
  readAt: Type.Union([Instant, Type.Null()]),
  ...NotificationState,
});
export const QuestionnaireNotificationsPage = closed({
  notifications: Type.Array(QuestionnaireNotification, { maxItems: NOTIFICATIONS_PAGE_SIZE }),
  nextBefore: Type.Union([NotificationId, Type.Null()]),
});

// NF-N-OBAV-SRV (Ductus#2064): the teacher and the mentor of a work are told in the application.
// Like the lists above, NOT kinds of notifications.list.get (a wider enum breaks clients): their
// own list; notifications.list.get leaves them out and notifications.read.post marks them.
// Identifiers only: never the text of the work, a title or anything about origin, AI or gaps.
//   submission_received   the student owner submitted the work: every teacher of the work
//   revision_sent         the student owner sent a revision for review: every teacher of the work
//   mentorship_requested  a student asked a teacher to be their mentor: the teacher asked
const WorkEventNotification = closed({
  id: NotificationId,
  kind: Type.Union([
    Type.Literal("submission_received"),
    Type.Literal("revision_sent"),
    Type.Literal("mentorship_requested"),
  ]),
  /** The assignment of the work, or the mentorship request; it carries no access to it. */
  targetId: NotificationId,
  /**
   * The student owner of the work, or the student who asked for the mentorship. While the names of
   * the assignment are withheld from the caller, the id of the notification: it names no student.
   */
  studentId: NotificationId,
  createdAt: Instant,
  readAt: Type.Union([Instant, Type.Null()]),
  ...NotificationState,
});
export const WorkEventNotificationsPage = closed({
  notifications: Type.Array(WorkEventNotification, { maxItems: NOTIFICATIONS_PAGE_SIZE }),
  nextBefore: Type.Union([NotificationId, Type.Null()]),
});

// NF-N-OBJAVA-SRV (Ductus#2064): the current students of a course (or of one seminar group) are told
// that a teacher posted an announcement. Like the lists above, NOT a kind of notifications.list.get
// (a wider enum breaks clients) and not in NOTIFICATION_KINDS or NOTIFICATION_KINDS_ALL: its own
// list; notifications.list.get leaves these out and notifications.read.post marks them. Identifiers
// only, no title and no text: read them with student.course-announcements.get.
const CourseAnnouncementNotification = closed({
  id: NotificationId,
  kind: Type.Literal("course_announcement"),
  /** The announcement; it carries no access to it. */
  targetId: NotificationId,
  /** The course of the announcement. */
  courseId: NotificationId,
  createdAt: Instant,
  readAt: Type.Union([Instant, Type.Null()]),
  ...NotificationState,
});
export const CourseAnnouncementNotificationsPage = closed({
  notifications: Type.Array(CourseAnnouncementNotification, { maxItems: NOTIFICATIONS_PAGE_SIZE }),
  nextBefore: Type.Union([NotificationId, Type.Null()]),
});
// NF-S-ROK-BRISANJA-SRV: retention_warning, 30 days before the caller's own work is deleted under
// its retention period. Not in notifications.list.get nor in NOTIFICATION_KINDS(_ALL): its own list,
// as course_announcement. The work and its date only: nothing of its content or of the record
// (PRODUCT §5). The client links the archive (student.archive.get) and the export of the work
// (student.evidence-export.get with documentId).
const RetentionWarningNotification = closed({
  id: NotificationId,
  kind: Type.Literal("retention_warning"),
  /** The assignment of the work. */
  targetId: NotificationId,
  /** The work: the documentId of student.evidence-export.get. */
  documentId: WorkId,
  /** When the work is deleted under its retention period, as the server reckons it now. */
  deletesAt: Instant,
  createdAt: Instant,
  readAt: Type.Union([Instant, Type.Null()]),
  ...NotificationState,
});
export const RetentionWarningNotificationsPage = closed({
  notifications: Type.Array(RetentionWarningNotification, { maxItems: NOTIFICATIONS_PAGE_SIZE }),
  nextBefore: Type.Union([NotificationId, Type.Null()]),
});

// NF-S-PRODULJ-OBAV: deadline_request_new (every teacher of the work inside the boundary is told
// that a student asked for a longer deadline or a late submission) and deadline_request_decided (the
// student who asked is told that a teacher approved or declined it). Not in notifications.list.get
// nor in NOTIFICATION_KINDS(_ALL) (a wider enum breaks clients): their own list, as
// course_announcement. Identifiers, the kind and the state of the request and the proposed time only:
// never the reason or the response (read them with student.deadline-requests.get or
// teacher.deadline-requests.get).
const DeadlineRequestNotification = closed({
  id: NotificationId,
  kind: Type.Union([
    Type.Literal("deadline_request_new"),
    Type.Literal("deadline_request_decided"),
  ]),
  /** The assignment of the request; it carries no access to it. */
  targetId: NotificationId,
  /** The request. */
  requestId: NotificationId,
  /** What was asked: a longer deadline or a late submission. */
  requestKind: Type.Union([Type.Literal("extension"), Type.Literal("late_exception")]),
  /** The state of the request now (a new request may since have been decided or withdrawn). */
  state: Type.Union([
    Type.Literal("pending"),
    Type.Literal("approved"),
    Type.Literal("declined"),
    Type.Literal("withdrawn"),
  ]),
  /** The time the student proposed. */
  proposedAt: Instant,
  /** The student who asked (for deadline_request_decided, the caller). */
  studentId: NotificationId,
  createdAt: Instant,
  readAt: Type.Union([Instant, Type.Null()]),
  ...NotificationState,
});
export const DeadlineRequestNotificationsPage = closed({
  notifications: Type.Array(DeadlineRequestNotification, { maxItems: NOTIFICATIONS_PAGE_SIZE }),
  nextBefore: Type.Union([NotificationId, Type.Null()]),
});
// RUBRIKA-STATISTIKA-SRV: rubric_changed (the student of a work with a published assessment is told
// that the rubric of the assignment was changed after grading). Not in notifications.list.get nor in
// NOTIFICATION_KINDS(_ALL) (a wider enum breaks clients): its own list. Identifiers only: the
// assignment and the change; the criteria are read with student.assignment-rubric-changes.get.
const RubricChangeNotification = closed({
  id: NotificationId,
  kind: Type.Literal("rubric_changed"),
  /** The assignment; it carries no access to it. */
  targetId: NotificationId,
  /** The change in the record of the rubric. */
  changeId: NotificationId,
  /** The version of the rubric the change made. */
  toVersion: Type.Integer({ minimum: 1, maximum: 2_147_483_647 }),
  createdAt: Instant,
  readAt: Type.Union([Instant, Type.Null()]),
  ...NotificationState,
});
export const RubricChangeNotificationsPage = closed({
  notifications: Type.Array(RubricChangeNotification, { maxItems: NOTIFICATIONS_PAGE_SIZE }),
  nextBefore: Type.Union([NotificationId, Type.Null()]),
});
// OC-28 and OC-16 (Ductus#2094): grade_published and grade_changed (the student of the work is told
// that a grade was published, or that a published one was changed). Not in notifications.list.get nor
// in NOTIFICATION_KINDS(_ALL) (a wider enum breaks clients): their own list. Identifiers only: the
// assignment and the work; the grade itself is read with the work.
const GradeNotification = closed({
  id: NotificationId,
  kind: Type.Union([Type.Literal("grade_published"), Type.Literal("grade_changed")]),
  /** The assignment; it carries no access to it. */
  targetId: NotificationId,
  /** The student's own work the grade is of. */
  documentId: DocumentId,
  createdAt: Instant,
  readAt: Type.Union([Instant, Type.Null()]),
  ...NotificationState,
});
export const GradeNotificationsPage = closed({
  notifications: Type.Array(GradeNotification, { maxItems: NOTIFICATIONS_PAGE_SIZE }),
  nextBefore: Type.Union([NotificationId, Type.Null()]),
});
// NF-A-OBAVIJEST-SRV (Ductus#2071): an administrator's announcement to the whole institution or to
// part of it. Text only (no attachment), at most INSTITUTION_ANNOUNCEMENTS_DAILY_LIMIT an institution
// in 24 hours; the audience is computed from membership, never from a list of addresses. The kind
// institution_announcement is not in notifications.list.get nor in NOTIFICATION_KINDS(_ALL): its own
// list, as retention_warning, with the title and the text (the recipient's own).
export const INSTITUTION_ANNOUNCEMENT_TITLE_MAX = 120;
export const INSTITUTION_ANNOUNCEMENT_BODY_MAX = 4000;
export const INSTITUTION_ANNOUNCEMENTS_DAILY_LIMIT = 5;
const InstitutionAnnouncementNotification = closed({
  id: NotificationId,
  kind: Type.Literal("institution_announcement"),
  /** The announcement. */
  targetId: NotificationId,
  title: Type.String({ minLength: 1, maxLength: INSTITUTION_ANNOUNCEMENT_TITLE_MAX }),
  body: Type.String({ minLength: 1, maxLength: INSTITUTION_ANNOUNCEMENT_BODY_MAX }),
  createdAt: Instant,
  readAt: Type.Union([Instant, Type.Null()]),
  ...NotificationState,
});
export const InstitutionAnnouncementNotificationsPage = closed({
  notifications: Type.Array(InstitutionAnnouncementNotification, {
    maxItems: NOTIFICATIONS_PAGE_SIZE,
  }),
  nextBefore: Type.Union([NotificationId, Type.Null()]),
});
// POST-SRV-SAZETAK (Daniel 12. 12. 2026., settings and sounds): the digest of the caller's
// notifications, once in a period the caller chose (personal settings notifications.digest and
// notifications.digest_hour). The kind notification_digest is not in notifications.list.get nor in
// NOTIFICATION_KINDS(_ALL) (a wider enum breaks clients): its own list. Numbers per group of the
// settings only (NOTIFICATION_GROUPS of the catalogue), never any text of a work or a message.
const UnreadCount = Type.Integer({ minimum: 0, maximum: 2_147_483_647 });
const NotificationDigest = closed({
  id: NotificationId,
  kind: Type.Literal("notification_digest"),
  /** The frequency the digest was made for. */
  frequency: Type.Union([Type.Literal("daily"), Type.Literal("weekly")]),
  /** When its period started: the chosen hour in the caller's time zone. */
  periodStart: Instant,
  /** The caller's unread notifications in each group when the digest was made; at least one. */
  unread: closed({
    rokovi: UnreadCount,
    komentari: UnreadCount,
    predaje: UnreadCount,
    poruke: UnreadCount,
    mentorstvo: UnreadCount,
    ustanova: UnreadCount,
    sustav: UnreadCount,
  }),
  createdAt: Instant,
  readAt: Type.Union([Instant, Type.Null()]),
  ...NotificationState,
});
export const NotificationDigestsPage = closed({
  notifications: Type.Array(NotificationDigest, { maxItems: NOTIFICATIONS_PAGE_SIZE }),
  nextBefore: Type.Union([NotificationId, Type.Null()]),
});
// A text without NUL and without a lone surrogate (PostgreSQL refuses both); every other refused
// character (control, invisible, a line break in the title) is the database's 422.
const AnnouncementText = (maxLength: number) =>
  Type.String({
    minLength: 1,
    maxLength,
    pattern: `^(?:${CODE_POINT}|[^\\u0000\\uD800-\\uDFFF])+${END}`,
  });
const announcementText = {
  title: AnnouncementText(INSTITUTION_ANNOUNCEMENT_TITLE_MAX),
  body: AnnouncementText(INSTITUTION_ANNOUNCEMENT_BODY_MAX),
  requestKey: RequestKeyWithoutConflict,
};
/** Who is told: every teacher, every student, the students of one year or of one course. */
export const InstitutionAnnouncementInput = Type.Union([
  closed({ audience: Type.Literal("teachers"), ...announcementText }),
  closed({ audience: Type.Literal("students"), ...announcementText }),
  closed({
    audience: Type.Literal("study_year"),
    studyYear: Type.Integer({ minimum: 1, maximum: 8 }),
    ...announcementText,
  }),
  closed({
    audience: Type.Literal("course"),
    courseId: Type.String({
      pattern: `^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}${END}`,
    }),
    ...announcementText,
  }),
]);
const RecipientCount = Type.Integer({ minimum: 1, maximum: 2_147_483_647 });
export const InstitutionAnnouncementSent = closed({
  announcementId: NotificationId,
  /** The accounts told in the application; the administrators' log records the same number. */
  recipientCount: RecipientCount,
  /**
   * The accounts an e-mail was handed to the mail service for; 0 while e-mail is off. A repeated
   * request (requestKey) sends nothing and answers the number of the first one.
   */
  emailSentCount: Type.Integer({ minimum: 0, maximum: 2_147_483_647 }),
  emailCountUnknown: Type.Optional(
    Type.Literal(true, {
      description:
        "Only in the answer to a repeated request (requestKey): how many e-mails the first request sent is not known (it is still sending, or stopped before recording it), so emailSentCount is 0 without meaning that none were sent. Nothing is sent again.",
    }),
  ),
  createdAt: Instant,
});

const unauthorized = error(401, "unauthorized");
const notFound = error(404, "not_found");
const unavailable = error(503, "unavailable");

export const notificationsGet = defineRoute({
  id: "notifications.list.get",
  method: "GET",
  path: "/api/v1/notifications",
  inventory: "app/api/notifications/route.ts",
  access: "signed_in",
  summary:
    "The signed-in account's inbox, newest first. Start without a cursor; pass nextBefore as before to continue. The first page may materialize a deadline reminder for the caller. A target identifier carries no access to the target.",
  request: { query: closed({ before: Type.Optional(NotificationId) }) },
  responses: [
    {
      status: 200,
      description: "one inbox page",
      body: NotificationsPage,
      headers: ["cache-control"],
    },
  ],
  errors: [unauthorized, notFound, error(422, "invalid_input"), unavailable],
});

export const notificationReadPost = defineRoute({
  id: "notifications.read.post",
  method: "POST",
  path: "/api/v1/notifications/{id}/read",
  inventory: "app/api/notifications/[id]/read/route.ts",
  access: "signed_in",
  summary:
    "Marks the caller's own notification as read. A retry preserves the first read time. Unknown and inaccessible identifiers return the same 404.",
  request: { params: closed({ id: NotificationId }), maxBodyBytes: 0 },
  responses: [{ status: 204, description: "notification marked read" }],
  errors: [unauthorized, notFound, unavailable, ...MUTATION_GUARD],
});

export const notificationsRevisionsGet = defineRoute({
  id: "notifications.returned-for-revision.list.get",
  method: "GET",
  path: "/api/v1/notifications/returned-for-revision",
  inventory: "app/api/notifications/returned-for-revision/route.ts",
  access: "signed_in",
  summary:
    "The signed-in student's notifications that a teacher returned a work for revision, newest first, each with the work, the teacher's comment and the new revision due date. Only the student owner of the work sees one. Start without a cursor; pass nextBefore as before to continue. Mark one read with notifications.read.post.",
  request: { query: closed({ before: Type.Optional(NotificationId) }) },
  responses: [
    {
      status: 200,
      description: "one page of notifications",
      body: RevisionNotificationsPage,
      headers: ["cache-control"],
    },
  ],
  errors: [unauthorized, notFound, error(422, "invalid_input"), unavailable],
});

export const notificationsMessagesAndSlotsGet = defineRoute({
  id: "notifications.messages-and-slots.list.get",
  method: "GET",
  path: "/api/v1/notifications/messages-and-slots",
  inventory: "app/api/notifications/messages-and-slots/route.ts",
  access: "signed_in",
  summary:
    "The signed-in account's notifications of a new message of a work and of a consultation slot that waits for its answer, newest first, each with the kind, the work and (for a slot) the slot. A student is told when a teacher writes or proposes another time; a teacher of the work is told when the student writes or asks for a slot; nobody is told of their own act. Only the one told sees a notification, and only while they keep their relation to the work. Start without a cursor; pass nextBefore as before to continue. Mark one read with notifications.read.post. notifications.list.get leaves these out.",
  request: { query: closed({ before: Type.Optional(NotificationId) }) },
  responses: [
    {
      status: 200,
      description: "one page of notifications",
      body: MessageSlotNotificationsPage,
      headers: ["cache-control"],
    },
  ],
  errors: [unauthorized, notFound, error(422, "invalid_input"), unavailable],
});

export const notificationsQuestionnairesGet = defineRoute({
  id: "notifications.questionnaires.list.get",
  method: "GET",
  path: "/api/v1/notifications/questionnaires",
  inventory: "app/api/notifications/questionnaires/route.ts",
  access: "signed_in",
  summary:
    "The signed-in student's notifications that a questionnaire of their course opened, newest first, each with the questionnaire and the course (identifiers only, no title). A questionnaire that has since closed stays listed, but student.questionnaires.get gives a title only for an open one, so a closed one shows no title. Only an active student of the course is told, never the author, and only while they stay a student of the course; a questionnaire that opens again after closing does not notify twice. Start without a cursor; pass nextBefore as before to continue. Mark one read with notifications.read.post. notifications.list.get leaves these out.",
  request: { query: closed({ before: Type.Optional(NotificationId) }) },
  responses: [
    {
      status: 200,
      description: "one page of notifications",
      body: QuestionnaireNotificationsPage,
      headers: ["cache-control"],
    },
  ],
  errors: [unauthorized, notFound, error(422, "invalid_input"), unavailable],
});

export const notificationsWorkEventsGet = defineRoute({
  id: "notifications.work-events.list.get",
  method: "GET",
  path: "/api/v1/notifications/work-events",
  inventory: "app/api/notifications/work-events/route.ts",
  access: "signed_in",
  summary:
    "The signed-in teacher's notifications that a student submitted a work or sent a revision for review (every teacher of the work is told) or asked them to be a mentor (only the teacher asked), newest first, each with the kind, the target (the assignment, or the mentorship request) and the student (identifiers only, never the text of the work). The student is never told of their own act. Only the one told sees a notification, and only while they keep the relation it was made for: a teacher of the work, or the teacher the request names with a confirmed teacher role while the student has not withdrawn it. Start without a cursor; pass nextBefore as before to continue. Mark one read with notifications.read.post. notifications.list.get leaves these out.",
  request: { query: closed({ before: Type.Optional(NotificationId) }) },
  responses: [
    {
      status: 200,
      description: "one page of notifications",
      body: WorkEventNotificationsPage,
      headers: ["cache-control"],
    },
  ],
  errors: [unauthorized, notFound, error(422, "invalid_input"), unavailable],
});

export const notificationsCourseAnnouncementsGet = defineRoute({
  id: "notifications.course-announcements.list.get",
  method: "GET",
  path: "/api/v1/notifications/course-announcements",
  inventory: "app/api/notifications/course-announcements/route.ts",
  access: "signed_in",
  summary:
    "The signed-in student's notifications that a teacher posted an announcement to their course or to their seminar group, newest first, each with the announcement and the course (identifiers only, no title and no text: read them with student.course-announcements.get). Only a current student of the course (or of the group the announcement is for) is told, never the author, and a student who has since left the course or the group no longer sees it. Only the one told sees a notification. Start without a cursor; pass nextBefore as before to continue (a cursor that is not the caller's own of this kind returns 404, a malformed one 422). Mark one read with notifications.read.post. notifications.list.get leaves these out.",
  request: { query: closed({ before: Type.Optional(NotificationId) }) },
  responses: [
    {
      status: 200,
      description: "one page of notifications",
      body: CourseAnnouncementNotificationsPage,
      headers: ["cache-control"],
    },
  ],
  errors: [unauthorized, notFound, error(422, "invalid_input"), unavailable],
});

export const notificationsDeadlineRequestsGet = defineRoute({
  id: "notifications.deadline-requests.list.get",
  method: "GET",
  path: "/api/v1/notifications/deadline-requests",
  inventory: "app/api/notifications/deadline-requests/route.ts",
  access: "signed_in",
  summary:
    "The signed-in user's notifications of requests for a longer deadline or a late submission, newest first: a teacher is told that a student of their work asked (deadline_request_new; every teacher of the work inside the teacher's boundary, never the student), a student that a teacher approved or declined their request (deadline_request_decided; never on a withdrawal). Each with the assignment, the request, what was asked, its state now, the proposed time and the student; never the reason or the response. Only the one told sees a notification, and only while the request exists and they keep the relation it was made for: a teacher of the work, or the student who asked, still a student of the assignment. Start without a cursor; pass nextBefore as before to continue (a cursor that is not the caller's own of these kinds returns 404, a malformed one 422). Mark one read with notifications.read.post. notifications.list.get leaves these out.",
  request: { query: closed({ before: Type.Optional(NotificationId) }) },
  responses: [
    {
      status: 200,
      description: "one page of notifications",
      body: DeadlineRequestNotificationsPage,
      headers: ["cache-control"],
    },
  ],
  errors: [unauthorized, notFound, error(422, "invalid_input"), unavailable],
});

export const notificationsRubricChangesGet = defineRoute({
  id: "notifications.rubric-changes.list.get",
  method: "GET",
  path: "/api/v1/notifications/rubric-changes",
  inventory: "app/api/notifications/rubric-changes/route.ts",
  access: "signed_in",
  summary:
    "The signed-in student's notifications that the rubric of an assignment was changed after grading, newest first: each with the assignment, the change and the version it made; never a criterion, a mark or a name (read the change with student.assignment-rubric-changes.get). Only a student whose work in the assignment has a published assessment is told, and only while they are a student of it. Start without a cursor; pass nextBefore as before to continue (a cursor that is not the caller's own of this kind returns 404, a malformed one 422). Mark one read with notifications.read.post. notifications.list.get leaves these out.",
  request: { query: closed({ before: Type.Optional(NotificationId) }) },
  responses: [
    {
      status: 200,
      description: "one page of notifications",
      body: RubricChangeNotificationsPage,
      headers: ["cache-control"],
    },
  ],
  errors: [unauthorized, notFound, error(422, "invalid_input"), unavailable],
});

export const notificationsGradesGet = defineRoute({
  id: "notifications.grades.list.get",
  method: "GET",
  path: "/api/v1/notifications/grades",
  inventory: "app/api/notifications/grades/route.ts",
  access: "signed_in",
  summary:
    "The signed-in student's notifications that a grade of their work was published (grade_published) or that a published grade was changed (grade_changed), newest first: each with the assignment and the work it opens; never the grade, the points, the reason, a comment or a name. One notification for each published grade or change of it; a working grade and publishing the same grade again tell nobody. Only the owner of the work is told, and only while they are its student. Start without a cursor; pass nextBefore as before to continue (a cursor that is not the caller's own of these kinds returns 404, a malformed one 422). Mark one read with notifications.read.post. notifications.list.get leaves these out.",
  request: { query: closed({ before: Type.Optional(NotificationId) }) },
  responses: [
    {
      status: 200,
      description: "one page of notifications",
      body: GradeNotificationsPage,
      headers: ["cache-control"],
    },
  ],
  errors: [unauthorized, notFound, error(422, "invalid_input"), unavailable],
});

export const notificationsRetentionWarningsGet = defineRoute({
  id: "notifications.retention-warnings.list.get",
  method: "GET",
  path: "/api/v1/notifications/retention-warnings",
  inventory: "app/api/notifications/retention-warnings/route.ts",
  access: "signed_in",
  summary:
    "The signed-in student's notifications that one of their own works will be deleted under its retention period within 30 days, newest first, each with the assignment, the work (documentId, for student.evidence-export.get; the archive is student.archive.get) and the date of deletion. Reading the first page makes the due ones, one per work; in the application only, never by e-mail. A work with no date of deletion has none: while no retention period for works is set, the list is empty. A row whose work is gone, no longer has a live submission or whose date has passed is left out. Only the owner of the work sees it. Start without a cursor; pass nextBefore as before to continue (a cursor that is not the caller's own of this kind returns 404, a malformed one 422). Mark one read with notifications.read.post. notifications.list.get leaves these out.",
  request: { query: closed({ before: Type.Optional(NotificationId) }) },
  responses: [
    {
      status: 200,
      description: "one page of notifications",
      body: RetentionWarningNotificationsPage,
      headers: ["cache-control"],
    },
  ],
  errors: [unauthorized, notFound, error(422, "invalid_input"), unavailable],
});

export const notificationsInstitutionAnnouncementsGet = defineRoute({
  id: "notifications.institution-announcements.list.get",
  method: "GET",
  path: "/api/v1/notifications/institution-announcements",
  inventory: "app/api/notifications/institution-announcements/route.ts",
  access: "signed_in",
  summary:
    "The signed-in account's notifications of an announcement an administrator sent to its institution (to every teacher, every student, the students of a year of study or of a course), newest first, each with the announcement, its title and its text. Only the account told sees one; it stays after the account leaves the course. The administrator who sent it is not told. Start without a cursor; pass nextBefore as before to continue (a cursor that is not the caller's own of this kind returns 404, a malformed one 422). Mark one read with notifications.read.post; archive, snooze and restore it with the notification routes. notifications.list.get leaves these out.",
  request: { query: closed({ before: Type.Optional(NotificationId) }) },
  responses: [
    {
      status: 200,
      description: "one page of notifications",
      body: InstitutionAnnouncementNotificationsPage,
      headers: ["cache-control"],
    },
  ],
  errors: [unauthorized, notFound, error(422, "invalid_input"), unavailable],
});

export const notificationsDigestGet = defineRoute({
  id: "notifications.digest.list.get",
  method: "GET",
  path: "/api/v1/notifications/digest",
  inventory: "app/api/notifications/digest/route.ts",
  access: "signed_in",
  summary:
    "The signed-in account's notification digests, newest first. A digest is made at most once in each period the account chose in its personal settings (notifications.digest daily or weekly, from the hour notifications.digest_hour in its time zone locale.time_zone; a week starts on locale.week_start), when the first page is read; it carries only the number of the account's unread notifications in each group (not archived, not snoozed, not of a muted kind) at that moment, never any text. A period with nothing unread has no digest, and with notifications.digest off none is made. In the application only, never by e-mail. Only the account itself sees its digests. Start without a cursor; pass nextBefore as before to continue (a cursor that is not the caller's own digest returns 404, a malformed one 422). Mark one read with notifications.read.post; archive, snooze and restore it with the notification routes. notifications.list.get leaves these out.",
  request: { query: closed({ before: Type.Optional(NotificationId) }) },
  responses: [
    {
      status: 200,
      description: "one page of digests",
      body: NotificationDigestsPage,
      headers: ["cache-control"],
    },
  ],
  errors: [unauthorized, notFound, error(422, "invalid_input"), unavailable],
});

export const institutionAnnouncementPost = defineRoute({
  id: "notifications.institution-announcements.post",
  method: "POST",
  path: "/api/v1/institution/admin/announcements",
  inventory: "app/api/institution/admin/announcements/route.ts",
  access: "institution_admin",
  summary: `A confirmed administrator of the institution sends an announcement, text only (title 1 to ${INSTITUTION_ANNOUNCEMENT_TITLE_MAX} characters without a line break, text 1 to ${INSTITUTION_ANNOUNCEMENT_BODY_MAX}, line breaks allowed), to an audience computed from membership in the institution: every confirmed teacher (teachers), every student with an open course membership (students), those students in one year of study 1 to 8 (study_year with studyYear) or the open students of one course (course with courseId). Every account of the audience but the sender is told in the application (notifications.institution-announcements.list.get), and by e-mail only where the server has an address and e-mail is on (emailSentCount). The administrators' action log records the sending and recipientCount. At most ${INSTITUTION_ANNOUNCEMENTS_DAILY_LIMIT} announcements an institution in 24 hours. An announcement cannot be changed or removed. Answers 200 with the announcement and the counts. 422 for a body outside this shape, a text with control or invisible characters, an audience that holds nobody and the limit reached; 403 for anyone but an administrator; 404 for a course of another institution or an unknown one.`,
  request: {
    contentType: "application/json",
    maxBodyBytes: 32_768,
    body: InstitutionAnnouncementInput,
  },
  responses: [
    {
      status: 200,
      description: "the announcement as sent and how many were told",
      body: InstitutionAnnouncementSent,
      headers: ["cache-control"],
    },
  ],
  errors: [
    ...MUTATION_GUARD,
    unauthorized,
    error(403, "forbidden"),
    notFound,
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(422, "invalid_input"),
    unavailable,
  ],
});

// SRV-OBAV-ARHIVA (Ductus#2063, Daniel 3. 12.): archive, snooze and muted kinds per account,
// replacing the browser's localStorage of the bell (WEB#1453). Only the recipient changes the state
// of a notification; an account reads and sets only its own muted kinds (C-23). Every change is
// written to the audit trail in the same transaction; a repeat that changes nothing writes nothing.

/** Every kind of notification, in the order the server keeps muted kinds. */
export const NOTIFICATION_KINDS = [
  "comment_posted",
  "assignment_version",
  "submission_recorded",
  "course_handover",
  "deadline_reminder",
  "returned_for_revision",
  "mentorship_opened",
  "message_posted",
  "slot_requested",
  "slot_proposed",
  "questionnaire_opened",
] as const;
/**
 * NF-N-OBAV-SRV: every kind, the three kinds of notifications.work-events.list.get included, in
 * the order the server keeps muted kinds. NOTIFICATION_KINDS stays as published (a wider enum in
 * notifications.muted-kinds.* would break clients); notifications.muted-kinds-all.* takes these.
 */
export const NOTIFICATION_KINDS_ALL = [
  ...NOTIFICATION_KINDS,
  "submission_received",
  "revision_sent",
  "mentorship_requested",
] as const;
/** How far ahead a notification can be snoozed. */
export const NOTIFICATION_SNOOZE_MAX_DAYS = 30;
const NotificationKind = Type.Union(NOTIFICATION_KINDS.map((kind) => Type.Literal(kind)));
/** What the client sends: an instant with its offset, never a local time or a word. */
const InstantIn = Type.String({
  pattern: `^\\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\\d|3[01])T(?:[01]\\d|2[0-3]):[0-5]\\d:[0-5]\\d(?:\\.\\d{1,3})?(?:Z|[+-](?:[01]\\d|2[0-3]):[0-5]\\d)${END}`,
});
export const NotificationSnoozeInput = closed({ until: InstantIn });
/** The muted kinds of the account, each once, in the order of NOTIFICATION_KINDS. */
export const MutedNotificationKinds = closed({
  kinds: Type.Array(NotificationKind, { maxItems: NOTIFICATION_KINDS.length }),
});
/** The muted kinds of the account over every kind, each once, in the order of NOTIFICATION_KINDS_ALL. */
export const MutedNotificationKindsAll = closed({
  kinds: Type.Array(Type.Union(NOTIFICATION_KINDS_ALL.map((kind) => Type.Literal(kind))), {
    maxItems: NOTIFICATION_KINDS_ALL.length,
  }),
});
const ownOnly =
  "Only the recipient of the notification: somebody else's, an unknown and a malformed identifier return the same 404. A notice of an opened mentorship is 404 too: its list (notifications.mentorship-opened.list.get) gives no archive or snooze, so it stays in the inbox.";
// SRV-OBAV-ARHIVA-MENTOR (Ductus#2063, Daniel 4. 12.): the notice of an opened mentorship now has its
// archive and snooze too. contracts:breaking counts a changed summary as breaking, so the summary
// above stays as published and the description, an annotation, states the rule in force.
const ownOnlyNow =
  "Only the recipient of the notification: somebody else's, an unknown and a malformed identifier return the same 404. Since 1.236.0 every kind is accepted, the notice of an opened mentorship too (this replaces the summary's sentence about it): each list gives archivedAt and snoozedUntil, notifications.mentorship-opened.list.get included. Since 1.260.0 the three kinds of notifications.work-events.list.get (submission_received, revision_sent, mentorship_requested) are accepted too: that list gives archivedAt and snoozedUntil. A kind added later is refused with the same 404 until its list gives the state.";

export const notificationArchivePost = defineRoute({
  id: "notifications.archive.post",
  method: "POST",
  path: "/api/v1/notifications/{id}/archive",
  inventory: "app/api/notifications/[id]/archive/route.ts",
  access: "signed_in",
  summary: `Puts the caller's own notification in the archive, on every device of the account; the lists then give its archivedAt. A retry keeps the first time. ${ownOnly}`,
  description: ownOnlyNow,
  request: { params: closed({ id: NotificationId }), maxBodyBytes: 0 },
  responses: [{ status: 204, description: "notification archived" }],
  errors: [unauthorized, notFound, unavailable, ...MUTATION_GUARD],
});

export const notificationRestorePost = defineRoute({
  id: "notifications.restore.post",
  method: "POST",
  path: "/api/v1/notifications/{id}/restore",
  inventory: "app/api/notifications/[id]/restore/route.ts",
  access: "signed_in",
  summary: `Takes the caller's own notification back into the inbox: out of the archive and no longer snoozed. One that is neither stays as it is. ${ownOnly}`,
  description: ownOnlyNow,
  request: { params: closed({ id: NotificationId }), maxBodyBytes: 0 },
  responses: [{ status: 204, description: "notification back in the inbox" }],
  errors: [unauthorized, notFound, unavailable, ...MUTATION_GUARD],
});

export const notificationSnoozePost = defineRoute({
  id: "notifications.snooze.post",
  method: "POST",
  path: "/api/v1/notifications/{id}/snooze",
  inventory: "app/api/notifications/[id]/snooze/route.ts",
  access: "signed_in",
  summary: `Puts the caller's own notification away until a time: exactly {until}, an instant with its offset, later than now and at most ${NOTIFICATION_SNOOZE_MAX_DAYS} days ahead (422 otherwise), sent as application/json. Another time replaces the one in force; the lists give snoozedUntil until it passes. Snoozing hides nothing from anybody else, sends nothing and never blocks writing or submitting. ${ownOnly}`,
  description: ownOnlyNow,
  request: {
    params: closed({ id: NotificationId }),
    contentType: "application/json",
    maxBodyBytes: 1024,
    body: NotificationSnoozeInput,
  },
  responses: [{ status: 204, description: "notification snoozed" }],
  errors: [
    ...MUTATION_GUARD,
    unauthorized,
    notFound,
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(422, "invalid_input"),
    unavailable,
  ],
});

export const notificationsMutedKindsGet = defineRoute({
  id: "notifications.muted-kinds.get",
  method: "GET",
  path: "/api/v1/notifications/muted-kinds",
  inventory: "app/api/notifications/muted-kinds/route.ts",
  access: "signed_in",
  summary:
    "The kinds of notifications the signed-in account does not want shown, on every device: {kinds}, each once, in a fixed order; an empty list when none is muted. Muting only hides them in the bell: the lists still give them. A read from another site is 403.",
  request: {},
  responses: [
    {
      status: 200,
      description: "the muted kinds",
      body: MutedNotificationKinds,
      headers: ["cache-control"],
    },
  ],
  errors: [unauthorized, error(403, "forbidden"), unavailable],
});

export const notificationsMutedKindsPut = defineRoute({
  id: "notifications.muted-kinds.put",
  method: "PUT",
  path: "/api/v1/notifications/muted-kinds",
  inventory: "app/api/notifications/muted-kinds/route.ts",
  access: "signed_in",
  summary:
    "Replaces the signed-in account's muted kinds: exactly {kinds}, known kinds in any order, each once (an unknown kind or one named twice is 422), sent as application/json. The answer is the new set in the fixed order. The set in force again changes nothing.",
  request: {
    contentType: "application/json",
    maxBodyBytes: 4096,
    body: MutedNotificationKinds,
  },
  responses: [
    {
      status: 200,
      description: "the new muted kinds",
      body: MutedNotificationKinds,
      headers: ["cache-control"],
    },
  ],
  errors: [
    ...MUTATION_GUARD,
    unauthorized,
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(422, "invalid_input"),
    unavailable,
  ],
});

// NF-N-OBAV-SRV: the muted kinds over every kind. notifications.muted-kinds.get and .put stay as
// published: the get leaves the newer kinds out and the put keeps the newer kinds already muted.
export const notificationsMutedKindsAllGet = defineRoute({
  id: "notifications.muted-kinds-all.get",
  method: "GET",
  path: "/api/v1/notifications/muted-kinds/all",
  inventory: "app/api/notifications/muted-kinds/all/route.ts",
  access: "signed_in",
  summary:
    "The kinds of notifications the signed-in account does not want shown, over every kind (the kinds of notifications.work-events.list.get included), on every device: {kinds}, each once, in a fixed order; an empty list when none is muted. Muting only hides them in the bell: the lists still give them. notifications.muted-kinds.get gives the same set without the newer kinds. A read from another site is 403.",
  request: {},
  responses: [
    {
      status: 200,
      description: "the muted kinds",
      body: MutedNotificationKindsAll,
      headers: ["cache-control"],
    },
  ],
  errors: [unauthorized, error(403, "forbidden"), unavailable],
});

export const notificationsMutedKindsAllPut = defineRoute({
  id: "notifications.muted-kinds-all.put",
  method: "PUT",
  path: "/api/v1/notifications/muted-kinds/all",
  inventory: "app/api/notifications/muted-kinds/all/route.ts",
  access: "signed_in",
  summary:
    "Replaces the signed-in account's muted kinds over every kind: exactly {kinds}, known kinds in any order, each once (an unknown kind or one named twice is 422), sent as application/json. The answer is the new set in the fixed order. The set in force again changes nothing.",
  request: {
    contentType: "application/json",
    maxBodyBytes: 4096,
    body: MutedNotificationKindsAll,
  },
  responses: [
    {
      status: 200,
      description: "the new muted kinds",
      body: MutedNotificationKindsAll,
      headers: ["cache-control"],
    },
  ],
  errors: [
    ...MUTATION_GUARD,
    unauthorized,
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(422, "invalid_input"),
    unavailable,
  ],
});

export const notificationsRoutes = [
  notificationsGet,
  notificationReadPost,
  notificationsRevisionsGet,
  notificationsMessagesAndSlotsGet,
  notificationsQuestionnairesGet,
  notificationArchivePost,
  notificationRestorePost,
  notificationSnoozePost,
  notificationsMutedKindsGet,
  notificationsMutedKindsPut,
  notificationsWorkEventsGet,
  notificationsCourseAnnouncementsGet,
  notificationsMutedKindsAllGet,
  notificationsMutedKindsAllPut,
  notificationsRetentionWarningsGet,
  notificationsDeadlineRequestsGet,
  notificationsRubricChangesGet,
  notificationsGradesGet,
  notificationsInstitutionAnnouncementsGet,
  institutionAnnouncementPost,
  notificationsDigestGet,
] as const;
