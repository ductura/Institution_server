// NF-N-KAL-SRV (Ductus#2064): the deadline calendar of a teacher and mentor.
// One read of a range of days: the deadlines of the assignments of the
// teacher's courses, their milestones, the individual extensions and
// exceptions (never the reason), the consultation slots and the key dates of
// the mentorships the caller mentors. A new route, so no existing summary
// changes. The calendar counts no lateness and marks no student (PRODUCT §5,
// §6.4): an item names its target (assignment, course, mentorship), never a
// person.
import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

const Uuid = Type.String({
  pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
});
/** ISO 8601 UTC (Date.toISOString). */
const Instant = Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$" });
/** A calendar day, YYYY-MM-DD. */
const Day = Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}$" });

/** The longest range of days (both ends included) and the most items of one answer. */
export const DEADLINE_CALENDAR_LIMITS = { maxDays: 92, maxItems: 1000 } as const;

/** The kinds of an item, in the order the calendar sorts equal instants. */
export const DEADLINE_CALENDAR_KINDS = [
  "assignment_due",
  "milestone_due",
  "extension",
  "late_exception",
  "consultation",
  "mentorship_due",
  "mentorship_milestone",
] as const;

export const DeadlineCalendarItem = closed({
  kind: Type.Union(DEADLINE_CALENDAR_KINDS.map((kind) => Type.Literal(kind))),
  /** The moment of the item. */
  at: Instant,
  /** The day of `at` in Europe/Zagreb. */
  day: Day,
  /** The title of the assignment (a mentorship's work included). */
  title: Type.String({ minLength: 1 }),
  /** The title of the milestone for the two milestone kinds, otherwise null. */
  label: Type.Union([Type.String({ minLength: 1 }), Type.Null()]),
  /** The state of the slot for a consultation, otherwise null. */
  state: Type.Union([
    Type.Literal("requested"),
    Type.Literal("countered"),
    Type.Literal("confirmed"),
    Type.Null(),
  ]),
  assignmentId: Uuid,
  /** The course; null for the item of a mentorship, which has no course. */
  courseId: Type.Union([Uuid, Type.Null()]),
  courseName: Type.Union([Type.String({ minLength: 1 }), Type.Null()]),
  /** The mentorship of a mentorship item (an extension or exception of a mentored work too), otherwise null. */
  mentorshipId: Type.Union([Uuid, Type.Null()]),
});

export const DeadlineCalendarBody = closed({
  items: Type.Array(DeadlineCalendarItem, { maxItems: DEADLINE_CALENDAR_LIMITS.maxItems }),
});

export const teacherDeadlineCalendarGet = defineRoute({
  id: "teacher.deadline-calendar.get",
  method: "GET",
  path: "/api/v1/teacher/deadline-calendar",
  inventory: "app/api/teacher/deadline-calendar/route.ts",
  access: "teacher",
  summary:
    "The deadline calendar of the caller as a teacher and mentor, for the days from to (YYYY-MM-DD, both included, Europe/Zagreb; at most 92 days; to not before from). Items, earliest first, then by kind and assignment id: assignment_due (the deadline of an assignment of a course the caller teaches), milestone_due (the deadline of a milestone of such an assignment, label is its title), extension (the current deadline of an individual extension, or of one for the whole assignment, of a course assignment or of a mentored work), late_exception (the end of a late-submission exception, of a course assignment or of a mentored work), consultation (a requested, countered or confirmed slot of a mentorship the caller mentors, state tells which), mentorship_due (the deadline in force of the work of such a mentorship: the later of the published one and its latest extension) and mentorship_milestone (the deadline of a milestone of that work). Items of the same kind, instant and target are one. Only courses the caller teaches and mentorships the caller mentors; nothing of another institution, course or person. The calendar never carries the reason of an extension or exception, a person or a count of late works. The identity comes from the session only. A missing, malformed or reversed from or to, a range of more than 92 days and any other query is 422. A caller that is not a teacher is 403, as is a read that is not same-origin. More than 1000 items is 503, never a part of them.",
  request: {
    query: closed({ from: Day, to: Day }),
  },
  responses: [
    {
      status: 200,
      description: "the items of the range, possibly none",
      body: DeadlineCalendarBody,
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

export const teacherDeadlineCalendarRoutes = [teacherDeadlineCalendarGet] as const;
