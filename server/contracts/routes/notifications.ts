import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";
import { MUTATION_GUARD } from "./shared.ts";
import { CODE_POINT, END } from "./teacher.ts";

export const NOTIFICATIONS_PAGE_SIZE = 50;
export const NotificationId = Type.String({
  pattern:
    "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}(?![\\s\\S])",
});
const Instant = Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$" });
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
});
export const QuestionnaireNotificationsPage = closed({
  notifications: Type.Array(QuestionnaireNotification, { maxItems: NOTIFICATIONS_PAGE_SIZE }),
  nextBefore: Type.Union([NotificationId, Type.Null()]),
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

export const notificationsRoutes = [
  notificationsGet,
  notificationReadPost,
  notificationsRevisionsGet,
  notificationsMessagesAndSlotsGet,
  notificationsQuestionnairesGet,
] as const;
