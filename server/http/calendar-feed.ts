// STU-KALENDAR-VEZA (Ductus#2071; Design Studio c.7630015676, owner 11. 12. 2026.):
// the HTTP edge of the student's permanent calendar link.
//
//   GET    /api/v1/student/calendar-feed        whether the caller has a live link
//   POST   /api/v1/student/calendar-feed        a new secret, shown once (rotation)
//   POST   /api/v1/student/calendar-feed/courses  the same for chosen courses only
//   DELETE /api/v1/student/calendar-feed        revoke
//   GET    /api/v1/public/calendar/{token}      the iCalendar feed behind a secret
//
// The student routes read the session cookie only (401 without one); the
// origin of POST and DELETE is checked by the pipeline (step 7), and only the
// choice of courses takes a body: whether the caller studies in each is the
// database's answer, one and the same 404 for every other course. The public route never reads the Cookie header, never sets a cookie and
// runs its read with no session, so the secret opens nothing but the feed and
// is not a way in (D-09). A malformed, unknown, revoked or replaced secret is the
// same 404. An answer outside the contract, or a throw, is 503 and reported.
import type { IncomingMessage, ServerResponse } from "node:http";

import type { Static } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";

import { messagesHr } from "../../locales/index.ts";
import {
  CALENDAR_FEED_PUBLIC_PATH,
  CalendarFeedCourses,
  CalendarFeedCreated,
  CalendarFeedState,
  publicCalendarFeedGet,
  studentCalendarFeedCoursesPost,
  studentCalendarFeedDelete,
  studentCalendarFeedGet,
  studentCalendarFeedPost,
} from "../contracts/index.ts";
import { createCalendarFeedStore } from "../database/index.ts";
import { type CalendarLinks, createCalendarLinks } from "../institution/index.ts";
import { liveSessionTokenFromCookie } from "../session/index.ts";

import type { Databases } from "./databases.ts";
import { reportServerError } from "./error-catalog.ts";
import { readBodyWithLimit } from "./mutation-request.ts";
import { sendProblem } from "./problem.ts";
import { requestIdOf } from "./request-id.ts";
import { parseJson } from "./request-json.ts";
import { type Route, sendJson } from "./router.ts";
import { refuse } from "./security-headers.ts";

const BODY_TIMEOUT_MS = 5_000;
/** The media type of the feed (RFC 5545 8.1). */
export const CALENDAR_CONTENT_TYPE = "text/calendar; charset=utf-8";

const JSON_MEDIA_TYPE = /^application\/json(?:\s*;\s*charset\s*=\s*utf-8)?$/iu;

type Contract =
  | typeof studentCalendarFeedGet
  | typeof studentCalendarFeedPost
  | typeof studentCalendarFeedCoursesPost
  | typeof studentCalendarFeedDelete;

const hasQuery = (request: IncomingMessage) => {
  const target = request.url ?? "";
  const at = target.indexOf("?");
  return at >= 0 && new URLSearchParams(target.slice(at + 1)).size > 0;
};

/** A state-changing route has no body: anything sent is refused unread. */
async function noBody(request: IncomingMessage, response: ServerResponse): Promise<boolean> {
  const raw = await readBodyWithLimit(request, 0, BODY_TIMEOUT_MS);
  if (raw.ok) return true;
  refuse(response, raw.status, raw.reason);
  return false;
}

/** The chosen courses in lower case, or undefined once a refusal was sent. */
async function chosenCourses(
  request: IncomingMessage,
  response: ServerResponse,
): Promise<readonly string[] | undefined> {
  const types = request.headersDistinct["content-type"];
  if (types?.length !== 1 || !JSON_MEDIA_TYPE.test(types[0] ?? "")) {
    refuse(response, 415, "unsupported_media_type");
    return undefined;
  }
  const { maxBodyBytes } = studentCalendarFeedCoursesPost.request;
  const raw = await readBodyWithLimit(request, maxBodyBytes, BODY_TIMEOUT_MS);
  if (!raw.ok) {
    refuse(response, raw.status, raw.reason);
    return undefined;
  }
  const json = parseJson(raw.bytes);
  if (!json.ok) {
    sendProblem(response, 400, "invalid_json");
    return undefined;
  }
  if (Value.Check(CalendarFeedCourses, json.value)) {
    const { courseIds } = json.value as Static<typeof CalendarFeedCourses>;
    const ids = courseIds.map((id) => id.toLowerCase());
    if (new Set(ids).size === ids.length) return ids;
  }
  sendProblem(response, 422, "invalid_input");
  return undefined;
}

/** The new link as the contract's body. */
const createdBody = (created: { readonly token: string; readonly createdAt: string }) => ({
  active: true,
  createdAt: created.createdAt,
  path: `${CALENDAR_FEED_PUBLIC_PATH}/${created.token}`,
});

/** The state as the contract's body. */
const stateBody = (createdAt: string | null) =>
  createdAt === null ? { active: false, createdAt: null } : { active: true, createdAt };

/** A student route: the session, then `respond`; answers outside the contract are 503. */
function studentRoute(
  contract: Contract,
  respond: (
    request: IncomingMessage,
    response: ServerResponse,
    session: string,
  ) => Promise<
    { readonly body: unknown } | { readonly status: "unauthenticated" | "unavailable" } | undefined
  >,
): Route {
  const schema =
    contract.id === "student.calendar-feed.post" ||
    contract.id === "student.calendar-feed-courses.post"
      ? CalendarFeedCreated
      : CalendarFeedState;
  return {
    contract,
    async handle(request, response) {
      try {
        const session = liveSessionTokenFromCookie(request.headers.cookie);
        if (session === undefined) return sendProblem(response, 401, "unauthorized");
        const answer = await respond(request, response, session);
        if (answer === undefined) return;
        if ("status" in answer) {
          if (answer.status === "unauthenticated") {
            return sendProblem(response, 401, "unauthorized");
          }
          return sendProblem(response, 503, "unavailable");
        }
        if (Value.Check(schema, answer.body)) return sendJson(response, 200, answer.body);
        reportServerError(
          "route",
          new Error("answer outside the contract"),
          requestIdOf(response),
          contract.id,
        );
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), contract.id);
      }
      return sendProblem(response, 503, "unavailable");
    },
  };
}

/** The five routes over one set of links. */
export function createCalendarFeedRoutes(links: CalendarLinks): Route[] {
  const read = studentRoute(studentCalendarFeedGet, async (request, response, session) => {
    const site = request.headersDistinct["sec-fetch-site"];
    if (site !== undefined && (site.length !== 1 || site[0] !== "same-origin")) {
      sendProblem(response, 403, "forbidden");
      return undefined;
    }
    if (hasQuery(request)) {
      sendProblem(response, 422, "invalid_input");
      return undefined;
    }
    const state = await links.state(session);
    return state.status === "ok" ? { body: stateBody(state.createdAt) } : state;
  });

  const create = studentRoute(studentCalendarFeedPost, async (request, response, session) => {
    if (!(await noBody(request, response))) return undefined;
    const created = await links.create(session);
    return created.status === "ok" ? { body: createdBody(created) } : created;
  });

  const createForCourses = studentRoute(
    studentCalendarFeedCoursesPost,
    async (request, response, session) => {
      const courseIds = await chosenCourses(request, response);
      if (courseIds === undefined) return undefined;
      const created = await links.createForCourses(session, courseIds);
      switch (created.status) {
        case "ok":
          return { body: createdBody(created) };
        case "not_found":
          sendProblem(response, 404, "not_found");
          return undefined;
        case "invalid":
          sendProblem(response, 422, "invalid_input");
          return undefined;
        default:
          return { status: created.status };
      }
    },
  );

  const revoke = studentRoute(studentCalendarFeedDelete, async (request, response, session) => {
    if (!(await noBody(request, response))) return undefined;
    const state = await links.revoke(session);
    return state.status === "ok" ? { body: stateBody(state.createdAt) } : state;
  });

  const feed: Route = {
    contract: publicCalendarFeedGet,
    async handle(_request, response, params) {
      try {
        const answer = await links.feed(params?.token ?? "");
        if (answer.status === "not_found") return sendProblem(response, 404, "not_found");
        if (answer.status !== "ok") return sendProblem(response, 503, "unavailable");
        const bytes = Buffer.from(answer.text, "utf8");
        response.writeHead(200, {
          "content-type": CALENDAR_CONTENT_TYPE,
          "content-length": String(bytes.byteLength),
          "content-disposition": 'inline; filename="rokovi.ics"',
          "cache-control": "private, no-store",
          "x-content-type-options": "nosniff",
          "referrer-policy": "no-referrer",
        });
        response.end(bytes);
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), publicCalendarFeedGet.id);
        sendProblem(response, 503, "unavailable");
      }
    },
  };

  return [read, create, createForCourses, revoke, feed];
}

/** The routes over main's application withActor; server/server.ts mounts them. */
export function createCalendarFeedRoutesFor(main: Pick<Databases["main"], "withActor">): Route[] {
  return createCalendarFeedRoutes(
    createCalendarLinks(createCalendarFeedStore(main.withActor), messagesHr.calendarFeed),
  );
}
