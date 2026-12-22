import type { ServerResponse } from "node:http";

import { Value } from "@sinclair/typebox/value";

import {
  NotificationId,
  MessageSlotNotificationsPage,
  QuestionnaireNotificationsPage,
  NotificationsPage,
  NOTIFICATIONS_PAGE_SIZE,
  RevisionNotificationsPage,
  WorkEventNotificationsPage,
  CourseAnnouncementNotificationsPage,
  RetentionWarningNotificationsPage,
  InstitutionAnnouncementNotificationsPage,
  NotificationDigestsPage,
  notificationsDigestGet,
  DeadlineRequestNotificationsPage,
  RubricChangeNotificationsPage,
  WorkConclusionNotificationsPage,
  AssessmentObjectionNotificationsPage,
  notificationsAssessmentObjectionsGet,
  notificationsRoutes,
} from "../../contracts/index.ts";
import { createNotifications, type WithActor } from "../../database/index.ts";
import { liveSessionTokenFromCookie } from "../../session/index.ts";
import {
  readBodyWithLimit,
  refuse,
  reportServerError,
  requestIdOf,
  sendJson,
  sendProblem,
  type Route,
} from "../index.ts";

const [LIST, READ, REVISIONS, MESSAGES_AND_SLOTS, QUESTIONNAIRES] = notificationsRoutes;
const WORK_EVENTS = notificationsRoutes.find(
  (route) => route.id === "notifications.work-events.list.get",
)!;
const COURSE_ANNOUNCEMENTS = notificationsRoutes.find(
  (route) => route.id === "notifications.course-announcements.list.get",
)!;
// NF-N-PRIGOVOR-SRV: the notifications of an objection have their own list, in the contract of
// the objection routes (server/contracts/routes/assessment-objections.ts).
const ASSESSMENT_OBJECTIONS = notificationsAssessmentObjectionsGet;
const RETENTION_WARNINGS = notificationsRoutes.find(
  (route) => route.id === "notifications.retention-warnings.list.get",
)!;
const DEADLINE_REQUESTS = notificationsRoutes.find(
  (route) => route.id === "notifications.deadline-requests.list.get",
)!;
const RUBRIC_CHANGES = notificationsRoutes.find(
  (route) => route.id === "notifications.rubric-changes.list.get",
)!;
const WORK_CONCLUSIONS = notificationsRoutes.find(
  (route) => route.id === "notifications.work-conclusions.list.get",
)!;
// NF-A-OBAVIJEST-SRV: the administrator's announcements have their own list; the post is served by
// ../institution-announcements.
const INSTITUTION_ANNOUNCEMENTS = notificationsRoutes.find(
  (route) => route.id === "notifications.institution-announcements.list.get",
)!;
// POST-SRV-SAZETAK: the caller's digests have their own list.
const DIGESTS = notificationsDigestGet;
// SRV-1607: its own list (REVISIONS); a new kind in LIST would break clients.
// SRV-MENTOR-1: mentorship_opened has its own list too (notifications.mentorship-opened.list.get).
// F4-MEN-R10-SRV: message_posted, slot_requested and slot_proposed have one too (MESSAGES_AND_SLOTS).
// SRV-DS-OBAVIJESTI: questionnaire_opened has one too (QUESTIONNAIRES).
// NF-N-OBAV-SRV: the teacher's work events have one too (WORK_EVENTS).
// NF-N-OBJAVA-SRV: course_announcement has one too (COURSE_ANNOUNCEMENTS).
const OWN_LIST_KINDS = new Set([
  "returned_for_revision",
  "mentorship_opened",
  "message_posted",
  "slot_requested",
  "slot_proposed",
  "questionnaire_opened",
  // NF-N-OBAV-SRV: submission_received, revision_sent and mentorship_requested (WORK_EVENTS).
  "submission_received",
  "revision_sent",
  "mentorship_requested",
  "course_announcement",
  // NF-A-MENTOR-PRIJENOS-SRV: mentor_changed has its own list (mentorship.mentor-changes.list.get).
  "mentor_changed",
  // NF-N-PRIGOVOR-SRV: assessment_objection has one too (ASSESSMENT_OBJECTIONS).
  "assessment_objection",
  // PORUKE-SRV: conversation_message has one too (notifications.conversation-messages.list.get,
  // served by ../messages).
  "conversation_message",
  // NF-S-ROK-BRISANJA-SRV: retention_warning has one too (RETENTION_WARNINGS).
  "retention_warning",
  // NF-A-MENTOR-ZAMJENA-SRV: mentor_substitute has one too (mentorship.substitute-notices.list.get).
  "mentor_substitute",
  // NF-A-OBAVIJEST-SRV: institution_announcement has one too (INSTITUTION_ANNOUNCEMENTS).
  "institution_announcement",
  // NF-S-PRODULJ-OBAV: deadline_request_new and deadline_request_decided (DEADLINE_REQUESTS).
  "deadline_request_new",
  "deadline_request_decided",
  // POST-SRV-SAZETAK: notification_digest has one too (DIGESTS).
  "notification_digest",
  // RUBRIKA-STATISTIKA-SRV: rubric_changed has one too (RUBRIC_CHANGES).
  "rubric_changed",
  // ED-PREDANO-STUDENT-OSVRT-SRV: the closing review's two kinds have one too (WORK_CONCLUSIONS).
  "work_conclusion_published",
  "work_conclusion_withdrawn",
]);
const MIN_REMINDER_SECONDS = 300;
const BODY_TIMEOUT_MS = 5_000;

function reminderSeconds(raw: string | undefined): number {
  const value = Number(raw);
  return /^\d{1,10}$/u.test(raw ?? "") && value >= MIN_REMINDER_SECONDS && value <= 2_147_483_647
    ? value
    : MIN_REMINDER_SECONDS;
}

function databaseFailure(response: ServerResponse, error: unknown, operation: string): void {
  const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
  if (code === "ZD401") return sendProblem(response, 401, "unauthorized");
  if (code === "ZD403") return sendProblem(response, 404, "not_found");
  reportServerError("route", error, requestIdOf(response), operation);
  sendProblem(response, 503, "unavailable");
}

export function createNotificationsRoutesFor(
  main: { withActor: WithActor },
  configuredCooldown?: string,
): Route[] {
  const notifications = createNotifications(main.withActor);
  const cooldown = reminderSeconds(configuredCooldown);
  return [
    {
      contract: LIST,
      async handle(request, response) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return sendProblem(response, 401, "unauthorized");
        const query = new URLSearchParams((request.url ?? "").split("?").slice(1).join("?"));
        const before = query.get("before");
        if (
          query.size > Number(before !== null) ||
          (before !== null && !Value.Check(NotificationId, before))
        )
          return sendProblem(response, 422, "invalid_input");
        try {
          const rows = await notifications.list(token, before, cooldown);
          const page = rows.slice(0, NOTIFICATIONS_PAGE_SIZE);
          const nextBefore = rows.length > page.length ? page.at(-1)?.id : null;
          // The page and its cursor are counted over every kind; the kinds with a list of
          // their own are left out of the answer (the page may be short, even empty).
          const body = {
            notifications: page.filter((row) => !OWN_LIST_KINDS.has(row.kind)),
            nextBefore,
          };
          if (!Value.Check(NotificationsPage, body))
            throw new Error("inbox response outside its contract");
          return sendJson(response, 200, body);
        } catch (error) {
          return databaseFailure(response, error, LIST.id);
        }
      },
    },
    {
      contract: REVISIONS,
      async handle(request, response) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return sendProblem(response, 401, "unauthorized");
        const query = new URLSearchParams((request.url ?? "").split("?").slice(1).join("?"));
        const before = query.get("before");
        if (
          query.size > Number(before !== null) ||
          (before !== null && !Value.Check(NotificationId, before))
        )
          return sendProblem(response, 422, "invalid_input");
        try {
          const rows = await notifications.listReturnedForRevision(token, before);
          const page = rows.slice(0, NOTIFICATIONS_PAGE_SIZE);
          const nextBefore = rows.length > page.length ? page.at(-1)?.id : null;
          const body = { notifications: page, nextBefore };
          if (!Value.Check(RevisionNotificationsPage, body))
            throw new Error("revision inbox response outside its contract");
          return sendJson(response, 200, body);
        } catch (error) {
          return databaseFailure(response, error, REVISIONS.id);
        }
      },
    },
    {
      contract: MESSAGES_AND_SLOTS,
      async handle(request, response) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return sendProblem(response, 401, "unauthorized");
        const query = new URLSearchParams((request.url ?? "").split("?").slice(1).join("?"));
        const before = query.get("before");
        if (
          query.size > Number(before !== null) ||
          (before !== null && !Value.Check(NotificationId, before))
        )
          return sendProblem(response, 422, "invalid_input");
        try {
          const rows = await notifications.listMessagesAndSlots(token, before);
          const page = rows.slice(0, NOTIFICATIONS_PAGE_SIZE);
          const nextBefore = rows.length > page.length ? page.at(-1)?.id : null;
          const body = { notifications: page, nextBefore };
          if (!Value.Check(MessageSlotNotificationsPage, body))
            throw new Error("message and slot inbox response outside its contract");
          return sendJson(response, 200, body);
        } catch (error) {
          return databaseFailure(response, error, MESSAGES_AND_SLOTS.id);
        }
      },
    },
    {
      contract: QUESTIONNAIRES,
      async handle(request, response) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return sendProblem(response, 401, "unauthorized");
        const query = new URLSearchParams((request.url ?? "").split("?").slice(1).join("?"));
        const before = query.get("before");
        if (
          query.size > Number(before !== null) ||
          (before !== null && !Value.Check(NotificationId, before))
        )
          return sendProblem(response, 422, "invalid_input");
        try {
          const rows = await notifications.listQuestionnaires(token, before);
          const page = rows.slice(0, NOTIFICATIONS_PAGE_SIZE);
          const nextBefore = rows.length > page.length ? page.at(-1)?.id : null;
          const body = { notifications: page, nextBefore };
          if (!Value.Check(QuestionnaireNotificationsPage, body))
            throw new Error("questionnaire inbox response outside its contract");
          return sendJson(response, 200, body);
        } catch (error) {
          return databaseFailure(response, error, QUESTIONNAIRES.id);
        }
      },
    },
    {
      contract: WORK_EVENTS,
      async handle(request, response) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return sendProblem(response, 401, "unauthorized");
        const query = new URLSearchParams((request.url ?? "").split("?").slice(1).join("?"));
        const before = query.get("before");
        if (
          query.size > Number(before !== null) ||
          (before !== null && !Value.Check(NotificationId, before))
        )
          return sendProblem(response, 422, "invalid_input");
        try {
          const rows = await notifications.listWorkEvents(token, before);
          const page = rows.slice(0, NOTIFICATIONS_PAGE_SIZE);
          const nextBefore = rows.length > page.length ? page.at(-1)?.id : null;
          const body = { notifications: page, nextBefore };
          if (!Value.Check(WorkEventNotificationsPage, body))
            throw new Error("work event inbox response outside its contract");
          return sendJson(response, 200, body);
        } catch (error) {
          return databaseFailure(response, error, WORK_EVENTS.id);
        }
      },
    },
    {
      contract: COURSE_ANNOUNCEMENTS,
      async handle(request, response) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return sendProblem(response, 401, "unauthorized");
        const query = new URLSearchParams((request.url ?? "").split("?").slice(1).join("?"));
        const before = query.get("before");
        if (
          query.size > Number(before !== null) ||
          (before !== null && !Value.Check(NotificationId, before))
        )
          return sendProblem(response, 422, "invalid_input");
        try {
          const rows = await notifications.listCourseAnnouncements(token, before);
          const page = rows.slice(0, NOTIFICATIONS_PAGE_SIZE);
          const nextBefore = rows.length > page.length ? page.at(-1)?.id : null;
          const body = { notifications: page, nextBefore };
          if (!Value.Check(CourseAnnouncementNotificationsPage, body))
            throw new Error("course announcement inbox response outside its contract");
          return sendJson(response, 200, body);
        } catch (error) {
          return databaseFailure(response, error, COURSE_ANNOUNCEMENTS.id);
        }
      },
    },
    {
      contract: ASSESSMENT_OBJECTIONS,
      async handle(request, response) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return sendProblem(response, 401, "unauthorized");
        const query = new URLSearchParams((request.url ?? "").split("?").slice(1).join("?"));
        const before = query.get("before");
        if (
          query.size > Number(before !== null) ||
          (before !== null && !Value.Check(NotificationId, before))
        )
          return sendProblem(response, 422, "invalid_input");
        try {
          const rows = await notifications.listAssessmentObjections(token, before);
          const page = rows.slice(0, NOTIFICATIONS_PAGE_SIZE);
          const nextBefore = rows.length > page.length ? page.at(-1)?.id : null;
          const body = { notifications: page, nextBefore };
          if (!Value.Check(AssessmentObjectionNotificationsPage, body))
            throw new Error("assessment objection inbox response outside its contract");
          return sendJson(response, 200, body);
        } catch (error) {
          return databaseFailure(response, error, ASSESSMENT_OBJECTIONS.id);
        }
      },
    },
    {
      contract: RETENTION_WARNINGS,
      async handle(request, response) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return sendProblem(response, 401, "unauthorized");
        const query = new URLSearchParams((request.url ?? "").split("?").slice(1).join("?"));
        const before = query.get("before");
        if (
          query.size > Number(before !== null) ||
          (before !== null && !Value.Check(NotificationId, before))
        )
          return sendProblem(response, 422, "invalid_input");
        try {
          const rows = await notifications.listRetentionWarnings(token, before);
          const page = rows.slice(0, NOTIFICATIONS_PAGE_SIZE);
          const nextBefore = rows.length > page.length ? page.at(-1)?.id : null;
          const body = { notifications: page, nextBefore };
          if (!Value.Check(RetentionWarningNotificationsPage, body))
            throw new Error("retention warning inbox response outside its contract");
          return sendJson(response, 200, body);
        } catch (error) {
          return databaseFailure(response, error, RETENTION_WARNINGS.id);
        }
      },
    },
    {
      contract: DEADLINE_REQUESTS,
      async handle(request, response) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return sendProblem(response, 401, "unauthorized");
        const query = new URLSearchParams((request.url ?? "").split("?").slice(1).join("?"));
        const before = query.get("before");
        if (
          query.size > Number(before !== null) ||
          (before !== null && !Value.Check(NotificationId, before))
        )
          return sendProblem(response, 422, "invalid_input");
        try {
          const rows = await notifications.listDeadlineRequests(token, before);
          const page = rows.slice(0, NOTIFICATIONS_PAGE_SIZE);
          const nextBefore = rows.length > page.length ? page.at(-1)?.id : null;
          const body = { notifications: page, nextBefore };
          if (!Value.Check(DeadlineRequestNotificationsPage, body))
            throw new Error("deadline request inbox response outside its contract");
          return sendJson(response, 200, body);
        } catch (error) {
          return databaseFailure(response, error, DEADLINE_REQUESTS.id);
        }
      },
    },
    {
      contract: RUBRIC_CHANGES,
      async handle(request, response) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return sendProblem(response, 401, "unauthorized");
        const query = new URLSearchParams((request.url ?? "").split("?").slice(1).join("?"));
        const before = query.get("before");
        if (
          query.size > Number(before !== null) ||
          (before !== null && !Value.Check(NotificationId, before))
        )
          return sendProblem(response, 422, "invalid_input");
        try {
          const rows = await notifications.listRubricChanges(token, before);
          const page = rows.slice(0, NOTIFICATIONS_PAGE_SIZE);
          const nextBefore = rows.length > page.length ? page.at(-1)?.id : null;
          const body = { notifications: page, nextBefore };
          if (!Value.Check(RubricChangeNotificationsPage, body))
            throw new Error("rubric change inbox response outside its contract");
          return sendJson(response, 200, body);
        } catch (error) {
          return databaseFailure(response, error, RUBRIC_CHANGES.id);
        }
      },
    },
    {
      contract: WORK_CONCLUSIONS,
      async handle(request, response) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return sendProblem(response, 401, "unauthorized");
        const query = new URLSearchParams((request.url ?? "").split("?").slice(1).join("?"));
        const before = query.get("before");
        if (
          query.size > Number(before !== null) ||
          (before !== null && !Value.Check(NotificationId, before))
        )
          return sendProblem(response, 422, "invalid_input");
        try {
          const rows = await notifications.listWorkConclusions(token, before);
          const page = rows.slice(0, NOTIFICATIONS_PAGE_SIZE);
          const nextBefore = rows.length > page.length ? page.at(-1)?.id : null;
          const body = { notifications: page, nextBefore };
          if (!Value.Check(WorkConclusionNotificationsPage, body))
            throw new Error("work conclusion inbox response outside its contract");
          return sendJson(response, 200, body);
        } catch (error) {
          return databaseFailure(response, error, WORK_CONCLUSIONS.id);
        }
      },
    },
    {
      contract: INSTITUTION_ANNOUNCEMENTS,
      async handle(request, response) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return sendProblem(response, 401, "unauthorized");
        const query = new URLSearchParams((request.url ?? "").split("?").slice(1).join("?"));
        const before = query.get("before");
        if (
          query.size > Number(before !== null) ||
          (before !== null && !Value.Check(NotificationId, before))
        )
          return sendProblem(response, 422, "invalid_input");
        try {
          const rows = await notifications.listInstitutionAnnouncements(token, before);
          const page = rows.slice(0, NOTIFICATIONS_PAGE_SIZE);
          const nextBefore = rows.length > page.length ? page.at(-1)?.id : null;
          const body = { notifications: page, nextBefore };
          if (!Value.Check(InstitutionAnnouncementNotificationsPage, body))
            throw new Error("institution announcement inbox response outside its contract");
          return sendJson(response, 200, body);
        } catch (error) {
          return databaseFailure(response, error, INSTITUTION_ANNOUNCEMENTS.id);
        }
      },
    },
    {
      contract: DIGESTS,
      async handle(request, response) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return sendProblem(response, 401, "unauthorized");
        const query = new URLSearchParams((request.url ?? "").split("?").slice(1).join("?"));
        const before = query.get("before");
        if (
          query.size > Number(before !== null) ||
          (before !== null && !Value.Check(NotificationId, before))
        )
          return sendProblem(response, 422, "invalid_input");
        try {
          const rows = await notifications.listDigests(token, before);
          const page = rows.slice(0, NOTIFICATIONS_PAGE_SIZE);
          const nextBefore = rows.length > page.length ? page.at(-1)?.id : null;
          const body = { notifications: page, nextBefore };
          if (!Value.Check(NotificationDigestsPage, body))
            throw new Error("notification digest response outside its contract");
          return sendJson(response, 200, body);
        } catch (error) {
          return databaseFailure(response, error, DIGESTS.id);
        }
      },
    },
    {
      contract: READ,
      async handle(request, response, params) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return refuse(response, 401, "unauthorized");
        const id = params?.id;
        if (!Value.Check(NotificationId, id)) return refuse(response, 404, "not_found");
        const raw = await readBodyWithLimit(request, READ.request.maxBodyBytes!, BODY_TIMEOUT_MS);
        if (!raw.ok) return refuse(response, raw.status, raw.reason);
        try {
          if (!(await notifications.markRead(token, id)))
            return sendProblem(response, 404, "not_found");
          response.writeHead(204, { "cache-control": "no-store" });
          response.end();
        } catch (error) {
          return databaseFailure(response, error, READ.id);
        }
      },
    },
  ];
}
