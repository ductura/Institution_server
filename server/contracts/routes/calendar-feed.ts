// STU-KALENDAR-VEZA (Ductus#2071; Design Studio c.7630015676, owner 11. 12. 2026.):
// a permanent ICS link (a calendar subscription for Google or Outlook) in place
// of a one-off export. The student makes a secret link, sees whether one is
// live, makes a new one (the old one stops at once) or revokes it. The link is
// a token of 32 random bytes in base64url made by the server and shown only in
// the answer of the POST; the database keeps only its SHA-256. The public feed
// behind the link holds only the deadlines of the student's own assignments
// and no personal data: no name, no person's id, no state of a submission.
// Database: 20261223000000_student_calendar_feed.sql.
import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { MUTATION_GUARD } from "./shared.ts";

/** The secret of a feed: 32 random bytes in base64url, as a session token. */
export const CALENDAR_FEED_TOKEN_PATTERN = "^[A-Za-z0-9_-]{43}$";
/** The public path of a feed; the token is its last segment. */
export const CALENDAR_FEED_PUBLIC_PATH = "/api/v1/public/calendar";
/** Days back from now whose deadlines the feed still holds. */
export const CALENDAR_FEED_PAST_DAYS = 90;
/** The most deadlines one feed holds, nearest first. */
export const CALENDAR_FEED_MAX_EVENTS = 500;

/** Date.toISOString of a finite instant. */
const Instant = Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$" });

/** Whether the caller has a live link and since when; createdAt is null without one. */
export const CalendarFeedState = Type.Union([
  closed({ active: Type.Literal(true), createdAt: Instant }),
  closed({ active: Type.Literal(false), createdAt: Type.Null() }),
]);

export const CalendarFeedCreated = closed({
  active: Type.Literal(true),
  createdAt: Instant,
  /** The public path with the secret; shown only in this answer, never stored. */
  path: Type.String({ pattern: `^${CALENDAR_FEED_PUBLIC_PATH}/[A-Za-z0-9_-]{43}$` }),
});

const noQuery = Type.Object({}, { maxProperties: 0 });
const PATH = "/api/v1/student/calendar-feed";
const INVENTORY = "app/api/student/calendar-feed/route.ts";
const OWN =
  "Only the caller's own link; the identity comes from the session only. A link shows only the deadlines of assignments the caller is a student of.";

export const studentCalendarFeedGet = defineRoute({
  id: "student.calendar-feed.get",
  method: "GET",
  path: PATH,
  inventory: INVENTORY,
  access: "student",
  summary: `Whether the caller has a live calendar link: {active, createdAt}. The secret itself is never read back (the server keeps only its hash). No query (422). A read that is not same-origin is 403. ${OWN}`,
  request: { query: noQuery },
  responses: [
    {
      status: 200,
      description: "the state of the caller's link",
      body: CalendarFeedState,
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

export const studentCalendarFeedPost = defineRoute({
  id: "student.calendar-feed.post",
  method: "POST",
  path: PATH,
  inventory: INVENTORY,
  access: "student",
  summary: `Makes the caller a new calendar link, no body: a secret of 32 random bytes in base64url, shown only in this answer as path (${CALENDAR_FEED_PUBLIC_PATH}/{token}), with createdAt. A link the caller already had stops at once (rotation). ${OWN}`,
  request: {},
  responses: [
    {
      status: 200,
      description: "the new link, shown once",
      body: CalendarFeedCreated,
      headers: ["cache-control"],
    },
  ],
  errors: [...MUTATION_GUARD, error(401, "unauthorized"), error(503, "unavailable")],
});

/** The most courses one link may be limited to. */
export const CALENDAR_FEED_COURSES_MAX = 100;
const Uuid = Type.String({
  pattern: "^[0-9a-fA-F]{8}-(?:[0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}$",
});
export const CalendarFeedCourses = closed({
  /** The courses the link is limited to, each once and each one the caller is a student of now. */
  courseIds: Type.Array(Uuid, { minItems: 1, maxItems: CALENDAR_FEED_COURSES_MAX }),
});

// STE-KAL-1-SRV: a route of its own, since a body on the old POST would break its clients.
// Database: 20261227990000_calendar_feed_courses.sql.
export const studentCalendarFeedCoursesPost = defineRoute({
  id: "student.calendar-feed-courses.post",
  method: "POST",
  path: `${PATH}/courses`,
  inventory: "app/api/student/calendar-feed/courses/route.ts",
  access: "student",
  summary: `Makes the caller a new calendar link that holds the deadlines of the given courses only: the same answer and the same rotation as ${PATH}, which stays the way to a link for everything. courseIds is 1 to ${CALENDAR_FEED_COURSES_MAX} courses, each once (else 422), and each one the caller is a student of now: a course they left or only teach, another student's, another institution's and an unknown one are the same 404, and the link the caller has stays as it was. A course the student leaves later drops out of the link; a mentored work belongs to no course, so such a link leaves it out. ${OWN}`,
  request: {
    contentType: "application/json",
    body: CalendarFeedCourses,
    maxBodyBytes: 8192,
  },
  responses: [
    {
      status: 200,
      description: "the new link, shown once",
      body: CalendarFeedCreated,
      headers: ["cache-control"],
    },
  ],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(404, "not_found"),
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(422, "invalid_input"),
    error(503, "unavailable"),
  ],
});

export const studentCalendarFeedDelete = defineRoute({
  id: "student.calendar-feed.delete",
  method: "DELETE",
  path: PATH,
  inventory: INVENTORY,
  access: "student",
  summary: `Revokes the caller's calendar link, no body: the link stops at once and a subscribed calendar gets 404 from then on. Answers the state, {active: false, createdAt: null}, also when there was no link. ${OWN}`,
  request: {},
  responses: [
    {
      status: 200,
      description: "the state after the revocation",
      body: CalendarFeedState,
      headers: ["cache-control"],
    },
  ],
  errors: [...MUTATION_GUARD, error(401, "unauthorized"), error(503, "unavailable")],
});

export const publicCalendarFeedGet = defineRoute({
  id: "public.calendar-feed.get",
  method: "GET",
  path: `${CALENDAR_FEED_PUBLIC_PATH}/{token}`,
  inventory: "app/api/public/calendar/[token]/route.ts",
  access: "anyone",
  summary: `The calendar (iCalendar, RFC 5545) behind a secret link, for a calendar application to subscribe to. Works without a login, never reads or sets a session cookie and is not a way to sign in (D-09); the token opens nothing else. One event per assignment the owner of the link is a student of (a course or an open mentorship), at the owner's effective deadline (an extension when there is one), from ${CALENDAR_FEED_PAST_DAYS} days back on, at most ${CALENDAR_FEED_MAX_EVENTS}, nearest first: the title of the assignment and the name of its course only, never a name or id of a person or the state of a submission. A query is ignored. An unknown, revoked, replaced or malformed token is the same 404.`,
  request: { params: closed({ token: Type.String({ minLength: 1 }) }) },
  responses: [
    {
      status: 200,
      description: "the calendar",
      contentType: "text/calendar",
      headers: ["cache-control"],
    },
  ],
  errors: [error(404, "not_found"), error(503, "unavailable")],
});

export const calendarFeedRoutes = [
  studentCalendarFeedGet,
  studentCalendarFeedPost,
  studentCalendarFeedCoursesPost,
  studentCalendarFeedDelete,
  publicCalendarFeedGet,
] as const;
