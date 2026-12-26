// STU-KALENDAR-VEZA (Ductus#2071): the student's calendar link, composed from
// the pure parts (server/domain/calendar: the secret, its hash, the iCalendar
// text) and the database port (server/database/calendar-feed.ts), which the
// HTTP edge creates and hands in. The secret
// is made here, handed back once and never stored: only its SHA-256 reaches
// the database. The HTTP edge (server/http/calendar-feed.ts) only maps these
// outcomes to the contract.
import type { CalendarFeedStore } from "../database/index.ts";
import {
  calendarFeedTokenHash,
  isCalendarFeedToken,
  newCalendarFeedToken,
  renderDeadlineCalendar,
  type CalendarWords,
} from "../domain/index.ts";

export type { CalendarWords } from "../domain/index.ts";

type Refused = { readonly status: "unauthenticated" | "unavailable" };
export type CalendarLinkState =
  { readonly status: "ok"; readonly createdAt: string | null } | Refused;
export type CalendarLinkCreated =
  { readonly status: "ok"; readonly token: string; readonly createdAt: string } | Refused;
/** not_found: a course the caller is not a student of now; invalid: not a list of different courses. */
export type CalendarCourseLinkCreated =
  CalendarLinkCreated | { readonly status: "not_found" | "invalid" };
export type CalendarFeedText =
  | { readonly status: "ok"; readonly text: string }
  | { readonly status: "not_found" | "unavailable" };

export type CalendarLinks = {
  /** Whether the caller has a live link, and since when. */
  readonly state: (session: string) => Promise<CalendarLinkState>;
  /** A new secret for the caller; a link the caller had stops at once. */
  readonly create: (session: string) => Promise<CalendarLinkCreated>;
  /** The same, for the given courses only. */
  readonly createForCourses: (
    session: string,
    courseIds: readonly string[],
  ) => Promise<CalendarCourseLinkCreated>;
  /** No link for the caller from now on (none is fine). */
  readonly revoke: (session: string) => Promise<CalendarLinkState>;
  /** The calendar behind a secret; any secret that opens nothing is not_found. */
  readonly feed: (token: string) => Promise<CalendarFeedText>;
};

export function createCalendarLinks(
  store: CalendarFeedStore,
  words: CalendarWords,
  options: { readonly now?: () => Date; readonly newToken?: () => string } = {},
): CalendarLinks {
  const now = options.now ?? (() => new Date());
  const newToken = options.newToken ?? newCalendarFeedToken;
  return {
    state: (session) => store.state(session),

    async create(session) {
      const token = newToken();
      if (!isCalendarFeedToken(token)) return { status: "unavailable" };
      const rotated = await store.rotate(session, calendarFeedTokenHash(token));
      if (rotated.status !== "ok") return rotated;
      return { status: "ok", token, createdAt: rotated.createdAt };
    },

    async createForCourses(session, courseIds) {
      const token = newToken();
      if (!isCalendarFeedToken(token)) return { status: "unavailable" };
      const rotated = await store.rotateCourses(session, calendarFeedTokenHash(token), courseIds);
      if (rotated.status !== "ok") return rotated;
      return { status: "ok", token, createdAt: rotated.createdAt };
    },

    async revoke(session) {
      const revoked = await store.revoke(session);
      return revoked.status === "ok" ? { status: "ok", createdAt: null } : revoked;
    },

    async feed(token) {
      // A malformed secret is the same answer as an unknown one, unread.
      if (!isCalendarFeedToken(token)) return { status: "not_found" };
      const read = await store.events(calendarFeedTokenHash(token));
      if (read.status !== "ok") return read;
      return { status: "ok", text: renderDeadlineCalendar(read.events, words, now()) };
    },
  };
}
