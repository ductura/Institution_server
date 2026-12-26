// STU-KALENDAR-VEZA (Ductus#2071): the port of the student's calendar link
// (migrations 20261223000000_student_calendar_feed.sql and
// 20261227990000_calendar_feed_courses.sql). Five functions, one statement each in one withActor transaction:
//
//   state   institution.calendar_feed_state()        the caller's link, if any
//   rotate  institution.calendar_feed_rotate(hash)   a new link; the old one stops
//   rotateCourses  institution.calendar_feed_rotate_courses(hash, courses)
//                                                    the same for chosen courses only
//   revoke  institution.calendar_feed_revoke()       no link from now on
//   events  institution.calendar_feed_events(hash)   the deadlines behind a link,
//                                                    read with no session at all
//
// The caller's identity comes only from the session token; the feed's only
// from the hash of its secret, which is all the database ever sees. Every
// answer is checked whole: a row the port cannot vouch for makes the read
// unavailable, never a partial calendar.
import type { WithActor } from "./with-actor.ts";

export type CalendarFeedEvent = {
  readonly assignmentId: string;
  readonly courseName: string | null;
  readonly title: string;
  /** Date.toISOString of the effective deadline. */
  readonly dueAt: string;
};

type Refused = { readonly status: "unauthenticated" | "unavailable" };
export type CalendarFeedStateRead =
  { readonly status: "ok"; readonly createdAt: string | null } | Refused;
export type CalendarFeedRotated = { readonly status: "ok"; readonly createdAt: string } | Refused;
/** not_found: a course the caller is not a student of now; invalid: not a list of different courses. */
export type CalendarFeedCoursesRotated =
  CalendarFeedRotated | { readonly status: "not_found" | "invalid" };
export type CalendarFeedRevoked = { readonly status: "ok"; readonly revoked: boolean } | Refused;
export type CalendarFeedEventsRead =
  | { readonly status: "ok"; readonly events: readonly CalendarFeedEvent[] }
  | { readonly status: "not_found" | "unavailable" };

export type CalendarFeedStore = {
  readonly state: (token: string) => Promise<CalendarFeedStateRead>;
  readonly rotate: (token: string, hash: Uint8Array) => Promise<CalendarFeedRotated>;
  readonly rotateCourses: (
    token: string,
    hash: Uint8Array,
    courseIds: readonly string[],
  ) => Promise<CalendarFeedCoursesRotated>;
  readonly revoke: (token: string) => Promise<CalendarFeedRevoked>;
  readonly events: (hash: Uint8Array) => Promise<CalendarFeedEventsRead>;
};

export const CALENDAR_FEED_STATE_SQL = `SELECT created_at AS "createdAt" FROM institution.calendar_feed_state()`;
export const CALENDAR_FEED_ROTATE_SQL = `SELECT institution.calendar_feed_rotate($1::bytea) AS "createdAt"`;
export const CALENDAR_FEED_ROTATE_COURSES_SQL = `SELECT institution.calendar_feed_rotate_courses($1::bytea, $2::uuid[]) AS "createdAt"`;
export const CALENDAR_FEED_REVOKE_SQL = `SELECT institution.calendar_feed_revoke() AS "revoked"`;
export const CALENDAR_FEED_EVENTS_SQL = `SELECT institution.calendar_feed_events($1::bytea) AS "feed"`;

/** The most events the database gives (the function's own limit). */
export const CALENDAR_FEED_EVENTS_MAX = 500;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const EVENT_KEYS = ["assignmentId", "courseName", "dueAt", "title"].join();

const text = (value: unknown): value is string => typeof value === "string" && value.length > 0;

/** An instant from a Date (a column) or a string (a jsonb value), as Date.toISOString. */
function instantOf(value: unknown): string | null {
  const date =
    value instanceof Date ? value : typeof value === "string" ? new Date(value) : undefined;
  return date === undefined || Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/** One event of the jsonb answer, or null when it is not exactly what the function returns. */
export function calendarFeedEventOf(value: unknown): CalendarFeedEvent | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (Object.keys(row).sort().join() !== EVENT_KEYS) return null;
  const { assignmentId, courseName, title } = row;
  const dueAt = instantOf(row.dueAt);
  if (!text(assignmentId) || !UUID.test(assignmentId) || !text(title) || dueAt === null) {
    return null;
  }
  if (courseName !== null && !text(courseName)) return null;
  return { assignmentId, courseName, title, dueAt };
}

/** The code of a database error; a getter or Proxy that throws has none. */
function codeOf(thrown: unknown): unknown {
  try {
    return thrown && typeof thrown === "object" && "code" in thrown ? thrown.code : undefined;
  } catch {
    return undefined;
  }
}

const refusalOf = (thrown: unknown): Refused => ({
  status: codeOf(thrown) === "ZD401" ? "unauthenticated" : "unavailable",
});

export function createCalendarFeedStore(withActor: WithActor): CalendarFeedStore {
  async function rows(
    token: string | null,
    sql: string,
    values: readonly unknown[],
  ): Promise<Record<string, unknown>[]> {
    return withActor(
      token,
      async (tx) => (await tx.query<Record<string, unknown>>(sql, [...values])).rows,
    );
  }

  return {
    async state(token) {
      let found: Record<string, unknown>[];
      try {
        found = await rows(token, CALENDAR_FEED_STATE_SQL, []);
      } catch (thrown) {
        return refusalOf(thrown);
      }
      if (found.length === 0) return { status: "ok", createdAt: null };
      const createdAt = found.length === 1 ? instantOf(found[0]?.createdAt) : null;
      return createdAt === null ? { status: "unavailable" } : { status: "ok", createdAt };
    },

    async rotate(token, hash) {
      let found: Record<string, unknown>[];
      try {
        found = await rows(token, CALENDAR_FEED_ROTATE_SQL, [Buffer.from(hash)]);
      } catch (thrown) {
        return refusalOf(thrown);
      }
      const createdAt = found.length === 1 ? instantOf(found[0]?.createdAt) : null;
      return createdAt === null ? { status: "unavailable" } : { status: "ok", createdAt };
    },

    async rotateCourses(token, hash, courseIds) {
      let found: Record<string, unknown>[];
      try {
        found = await rows(token, CALENDAR_FEED_ROTATE_COURSES_SQL, [
          Buffer.from(hash),
          [...courseIds],
        ]);
      } catch (thrown) {
        const code = codeOf(thrown);
        if (code === "ZD404") return { status: "not_found" };
        return code === "ZD422" ? { status: "invalid" } : refusalOf(thrown);
      }
      const createdAt = found.length === 1 ? instantOf(found[0]?.createdAt) : null;
      return createdAt === null ? { status: "unavailable" } : { status: "ok", createdAt };
    },

    async revoke(token) {
      let found: Record<string, unknown>[];
      try {
        found = await rows(token, CALENDAR_FEED_REVOKE_SQL, []);
      } catch (thrown) {
        return refusalOf(thrown);
      }
      const revoked = found.length === 1 ? found[0]?.revoked : undefined;
      return typeof revoked === "boolean" ? { status: "ok", revoked } : { status: "unavailable" };
    },

    async events(hash) {
      let found: Record<string, unknown>[];
      try {
        // No session: the feed is read by a calendar application.
        found = await rows(null, CALENDAR_FEED_EVENTS_SQL, [Buffer.from(hash)]);
      } catch {
        return { status: "unavailable" };
      }
      if (found.length !== 1) return { status: "unavailable" };
      const feed = found[0]?.feed;
      if (feed === null) return { status: "not_found" };
      if (feed === undefined || typeof feed !== "object" || Array.isArray(feed)) {
        return { status: "unavailable" };
      }
      const { events, ...rest } = feed as Record<string, unknown>;
      if (Object.keys(rest).length > 0 || !Array.isArray(events)) return { status: "unavailable" };
      if (events.length > CALENDAR_FEED_EVENTS_MAX) return { status: "unavailable" };
      const checked: CalendarFeedEvent[] = [];
      for (const event of events) {
        const one = calendarFeedEventOf(event);
        if (one === null) return { status: "unavailable" };
        checked.push(one);
      }
      return { status: "ok", events: checked };
    },
  };
}
