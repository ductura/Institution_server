// NTE-PLO-1-SRV (Ductus#2077): what waits for the caller as a teacher, for
// "Što danas" (NTE-PLO-1). One read of four lists: submitted works without a
// published grade, pending requests for a longer deadline, open mentorship
// requests and unanswered questions next to a work. A new route, so no
// existing summary changes. No text of a work or a message, no account id of a
// student, no score and no ranking: a list is ordered by time alone.
import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { Name } from "./teacher.ts";
import { WorkId } from "./comments.ts";

const Uuid = Type.String({
  pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
});
/** ISO 8601 UTC (Date.toISOString). */
const Instant = Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$" });
const Text = Type.String({ minLength: 1 });
/** Null without a name pair, and while the assignment is graded anonymously. */
const StudentName = Type.Union([closed({ givenName: Name, familyName: Name }), Type.Null()]);

/** The most items of each list; `total` counts them all. */
export const PENDING_SUMMARY_LIMITS = { maxItems: 50 } as const;

/** The assignment of an item; courseName is null for the work of a mentorship. */
const ASSIGNMENT = {
  assignmentId: Uuid,
  title: Text,
  courseName: Type.Union([Text, Type.Null()]),
} as const;
const list = <T extends Parameters<typeof Type.Array>[0]>(item: T) =>
  Type.Array(item, { maxItems: PENDING_SUMMARY_LIMITS.maxItems });
const Total = Type.Integer({ minimum: 0 });

export const PendingSummaryBody = closed({
  works: closed({
    total: Total,
    /** How many of all the waiting works were submitted after their deadline. */
    late: Total,
    items: list(
      closed({
        ...ASSIGNMENT,
        documentId: WorkId,
        student: StudentName,
        /** A whole UTC minute. */
        submittedAt: Instant,
        afterDeadline: Type.Boolean(),
        /** A grade is recorded that the student does not see yet. */
        gradeDraft: Type.Boolean(),
      }),
    ),
  }),
  deadlineRequests: closed({
    total: Total,
    items: list(
      closed({
        ...ASSIGNMENT,
        requestId: Uuid,
        kind: Type.Union([Type.Literal("extension"), Type.Literal("late_exception")]),
        student: StudentName,
        proposedAt: Instant,
        requestedAt: Instant,
      }),
    ),
  }),
  mentorshipRequests: closed({
    total: Total,
    items: list(
      closed({
        requestId: Uuid,
        student: StudentName,
        workType: Type.Union([
          Type.Literal("bachelor_thesis"),
          Type.Literal("master_thesis"),
          Type.Literal("specialist_thesis"),
          Type.Literal("doctoral_thesis"),
        ]),
        requestedAt: Instant,
      }),
    ),
  }),
  questions: closed({
    total: Total,
    items: list(
      closed({
        ...ASSIGNMENT,
        documentId: WorkId,
        student: StudentName,
        /** The first of the student's messages that no teacher has answered. */
        waitingSince: Instant,
      }),
    ),
  }),
});

export const teacherPendingSummaryGet = defineRoute({
  id: "teacher.pending-summary.get",
  method: "GET",
  path: "/api/v1/teacher/pending-summary",
  inventory: "app/api/teacher/pending-summary/route.ts",
  access: "teacher",
  summary: `What waits for the caller as a teacher and mentor, each list oldest first with at most ${PENDING_SUMMARY_LIMITS.maxItems} items and the total of all. works: submitted, not withdrawn works of graded assignments without a published grade, that the caller may grade; late counts those submitted after their deadline, gradeDraft marks a recorded grade not yet published. deadlineRequests: pending requests for a longer deadline or a late submission (decided with teacher.deadline-request-decision.post), of the assignments the caller teaches or mentors. mentorshipRequests: open mentorship requests made to the caller. questions: conversations next to a work whose latest message is the student's. Items come from the caller's relation to the work only, never the role alone. While an assignment is graded anonymously student is null; no account id of a student is returned. No text, score or ranking; nothing is written. A caller that is not a teacher is 403, as is a read that is not same-origin; any query is 422.`,
  request: {},
  responses: [
    {
      status: 200,
      description: "the four lists, possibly empty",
      body: PendingSummaryBody,
      headers: ["cache-control"],
    },
  ],
  errors: [
    error(401, "unauthorized"),
    error(403, "forbidden"),
    error(422, "invalid_input"),
    error(503, "unavailable"),
  ],
});

export const teacherPendingSummaryRoutes = [teacherPendingSummaryGet] as const;
