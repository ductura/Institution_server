// NF-A-OBAVIJEST-SRV: notifications.institution-announcements.post and .list.get in the dev fake. As
// institution.post_institution_announcement: only an administrator posts (403 otherwise); the
// audience comes from the fake's membership (every teacher, every student of a course, the students
// of one course; the fake keeps no year of study, so a year audience holds nobody and is 422), the
// author is never told, an empty audience is 422, and at most 5 a day. E-mail is off in the fake:
// emailSentCount is always 0. Keyed by the courses array, which a reset of the state replaces.
import { randomUUID } from "node:crypto";

import { addNotificationOwnerCheck, stateOf } from "./notification-archive-routes.ts";
import { requestKeyOf } from "./request-key.ts";
import type { Handlers } from "./server.ts";
import type { State } from "./state.ts";

const PAGE = 50;
const DAILY_LIMIT = 5;
const DAY_MS = 86_400_000;

type Announcement = { id: string; title: string; body: string; createdAt: string };
type Notice = {
  id: string;
  recipientId: string;
  announcement: Announcement;
  readAt: string | null;
};
type Store = { announcements: Announcement[]; notices: Notice[] };

const stores = new WeakMap<object, Store>();
const storeOf = (state: State): Store => {
  let store = stores.get(state.courses);
  if (store === undefined) {
    store = { announcements: [], notices: [] };
    stores.set(state.courses, store);
  }
  return store;
};

const ownNotice = (state: State, accountId: string, id: string): Notice | undefined =>
  storeOf(state).notices.find((n) => n.id === id && n.recipientId === accountId);
addNotificationOwnerCheck((state, accountId, id) => ownNotice(state, accountId, id) !== undefined);

/** notifications.read.post for a notice of this kind: true when it is the caller's own. */
export function readInstitutionAnnouncementNotice(
  state: State,
  accountId: string,
  id: string,
  now: Date,
): boolean {
  const notice = ownNotice(state, accountId, id);
  if (notice === undefined) return false;
  notice.readAt ??= now.toISOString();
  return true;
}

function audienceOf(state: State, body: Record<string, unknown>): string[] | "not_found" {
  switch (body.audience) {
    case "teachers":
      return state.accounts.filter((a) => a.roles.includes("teacher")).map((a) => a.id);
    case "students":
      return [...new Set(state.courses.flatMap((c) => c.studentIds))];
    case "course": {
      const course = state.courses.find((c) => c.id === String(body.courseId).toLowerCase());
      return course === undefined ? "not_found" : [...course.studentIds];
    }
    default:
      return [];
  }
}

export const INSTITUTION_ANNOUNCEMENT_HANDLERS: Handlers = {
  "notifications.institution-announcements.post": ({ state, account, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    if (!account.roles.includes("institution_admin")) return { error: "forbidden" };
    const audience = audienceOf(state, body);
    if (audience === "not_found") return { error: "not_found" };
    const store = storeOf(state);
    // ARH-S9b: a repeated request tells nobody again and answers with what it posted.
    const key = requestKeyOf(
      state,
      account.id,
      "notifications.institution-announcements.post",
      body.requestKey,
      [
        body.audience,
        "studyYear" in body ? body.studyYear : null,
        "courseId" in body ? body.courseId : null,
        body.title,
        body.body,
      ],
    );
    if (key.use === "other") return { error: "invalid_input" };
    const posted = store.announcements.find((a) => a.id === key.outcomeId);
    if (posted !== undefined)
      return {
        status: 200,
        body: {
          announcementId: posted.id,
          recipientCount: store.notices.filter((n) => n.announcement === posted).length,
          emailSentCount: 0,
          createdAt: posted.createdAt,
        },
      };
    const since = now.getTime() - DAY_MS;
    if (store.announcements.filter((a) => Date.parse(a.createdAt) > since).length >= DAILY_LIMIT)
      return { error: "invalid_input" };
    const recipients = audience.filter((id) => id !== account.id);
    if (recipients.length === 0) return { error: "invalid_input" };
    const announcement = {
      id: randomUUID(),
      title: String(body.title),
      body: String(body.body),
      createdAt: now.toISOString(),
    };
    store.announcements.push(announcement);
    for (const recipientId of recipients)
      store.notices.push({ id: randomUUID(), recipientId, announcement, readAt: null });
    key.remember(announcement.id);
    return {
      status: 200,
      body: {
        announcementId: announcement.id,
        recipientCount: recipients.length,
        emailSentCount: 0,
        createdAt: announcement.createdAt,
      },
    };
  },
  "notifications.institution-announcements.list.get": ({ state, account, query, now }) => {
    if (account === null) return { error: "unauthorized" };
    const mine = storeOf(state)
      .notices.filter((n) => n.recipientId === account.id)
      .reverse();
    let rest = mine;
    if (query.before !== undefined) {
      const index = mine.findIndex((n) => n.id === query.before?.toLowerCase());
      if (index < 0) return { error: "not_found" };
      rest = mine.slice(index + 1);
    }
    const page = rest.slice(0, PAGE);
    return {
      status: 200,
      body: {
        notifications: page.map((n) => ({
          id: n.id,
          kind: "institution_announcement" as const,
          targetId: n.announcement.id,
          title: n.announcement.title,
          body: n.announcement.body,
          createdAt: n.announcement.createdAt,
          readAt: n.readAt,
          ...stateOf(state, n.id, now),
        })),
        nextBefore: rest.length > PAGE ? (page.at(-1)?.id ?? null) : null,
      },
    };
  },
};
