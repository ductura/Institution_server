// STU-KALENDAR-VEZA (Ductus#2071): the permanent calendar link of a student on
// the dev fake server. A student makes a link (a new secret every time; the old
// one stops), reads whether one is live and revokes it. The public feed answers
// a small invented ICS for the current secret and the same 404 for any other.
// Kept in memory as long as the fake runs; all values are invented.
import { randomBytes } from "node:crypto";

import { CALENDAR_FEED_PUBLIC_PATH } from "../../../server/contracts/index.ts";
import type { Handlers } from "./server.ts";
import { IDS, type State } from "./state.ts";

type Feed = {
  token: string;
  createdAt: string;
  /** STE-KAL-1-SRV: the chosen courses; absent is everything. */
  courseIds?: readonly string[];
};
/** Account id -> that student's live link. */
const FEEDS = new WeakMap<State, Map<string, Feed>>();
const feedsOf = (state: State): Map<string, Feed> => {
  let feeds = FEEDS.get(state);
  if (feeds === undefined) {
    feeds = new Map();
    FEEDS.set(state, feeds);
  }
  return feeds;
};

/** Plants a live link of an account with a known secret (the dev scenario of the public feed). */
export function plantCalendarFeed(state: State, accountId: string, token: string): void {
  feedsOf(state).set(accountId, { token, createdAt: "2026-12-11T09:00:00.000Z" });
}

const stateOf = (feed: Feed | undefined) =>
  feed === undefined
    ? ({ active: false, createdAt: null } as const)
    : ({ active: true, createdAt: feed.createdAt } as const);

/** Makes the account's link anew and answers it as the contract does. */
function madeLink(state: State, accountId: string, now: Date, courseIds?: readonly string[]) {
  const feed: Feed = {
    token: randomBytes(32).toString("base64url"),
    createdAt: now.toISOString(),
    ...(courseIds === undefined ? {} : { courseIds }),
  };
  feedsOf(state).set(accountId, feed);
  return {
    status: 200,
    body: {
      active: true,
      createdAt: feed.createdAt,
      path: `${CALENDAR_FEED_PUBLIC_PATH}/${feed.token}`,
    },
  } as const;
}

/** One invented deadline (of the seeded course), as the real feed writes an event. */
const ICS = [
  "BEGIN:VCALENDAR",
  "VERSION:2.0",
  "PRODID:-//Ductura//Rokovi//HR",
  "CALSCALE:GREGORIAN",
  "METHOD:PUBLISH",
  "X-WR-CALNAME:Ductura: rokovi",
  "BEGIN:VEVENT",
  "UID:rok-00000000-0000-4000-8000-0000000001a1@ductura",
  "DTSTAMP:20261211T090000Z",
  "DTSTART:20261218T225900Z",
  "SUMMARY:Rok: Demo esej",
  "DESCRIPTION:Demo kolegij",
  "TRANSP:TRANSPARENT",
  "END:VEVENT",
  "END:VCALENDAR",
  "",
].join("\r\n");

/** The same calendar without the deadline: a link for other courses. */
const NO_DEADLINES = ICS.replace(/BEGIN:VEVENT[\s\S]*END:VEVENT\r\n/u, "");

export const CALENDAR_FEED_HANDLERS: Handlers = {
  "student.calendar-feed.get": ({ state, account }) => {
    if (account === null) return { error: "unauthorized" };
    return { status: 200, body: stateOf(feedsOf(state).get(account.id)) };
  },
  "student.calendar-feed.post": ({ state, account, now }) => {
    if (account === null) return { error: "unauthorized" };
    return madeLink(state, account.id, now);
  },
  "student.calendar-feed-courses.post": ({ state, account, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    const ids = (body as { courseIds: string[] }).courseIds.map((id) => id.toLowerCase());
    if (new Set(ids).size !== ids.length) return { error: "invalid_input" };
    const studies = (id: string) =>
      state.courses.some((course) => course.id === id && course.studentIds.includes(account.id));
    if (!ids.every(studies)) return { error: "not_found" };
    return madeLink(state, account.id, now, ids);
  },
  "student.calendar-feed.delete": ({ state, account }) => {
    if (account === null) return { error: "unauthorized" };
    feedsOf(state).delete(account.id);
    return { status: 200, body: stateOf(undefined) };
  },
  "public.calendar-feed.get": ({ state, params }) => {
    const live = [...feedsOf(state).values()].find((feed) => feed.token === params.token);
    if (live === undefined) return { error: "not_found" };
    const shown = live.courseIds === undefined || live.courseIds.includes(IDS.course);
    return {
      status: 200,
      headers: { "cache-control": "private, no-store" },
      body: new Blob([shown ? ICS : NO_DEADLINES], { type: "text/calendar" }),
    };
  },
};
