// GET /api/v1/me/upcoming-deadlines (profile.upcoming-deadlines.get,
// FUN-ROKOVI-LJUSKA-SRV, Ductus#2063): the caller's nearest deadlines for the
// narrow rail of the shell, read on every page. Cheap by construction: one
// withActor transaction of one STABLE statement over
// institution.upcoming_deadlines (20261221190000), which takes the limit, so
// the database returns at most `limit` rows and the server makes no further
// query (no N+1). Who asks comes only from the session token.
//
// The HTTP edge, as student-assignments.ts: Sec-Fetch-Site, when sent,
// exactly one same-origin (403); a query other than nothing or one limit=1..5
// (422); a live session cookie (401). A row the read cannot vouch for makes the
// whole answer 503, never a partial list; so does a throw.
import type { IncomingMessage } from "node:http";

import { UPCOMING_DEADLINES_LIMIT, upcomingDeadlinesGet } from "../contracts/index.ts";
import type { WithActor } from "../database/index.ts";
import { liveSessionTokenFromCookie } from "../session/index.ts";

import type { Databases } from "./databases.ts";
import { reportServerError } from "./error-catalog.ts";
import { sendProblem } from "./problem.ts";
import { requestIdOf } from "./request-id.ts";
import { type Route, sendJson } from "./router.ts";

type Common = {
  readonly assignmentId: string;
  readonly courseId: string | null;
  readonly courseName: string | null;
  readonly title: string;
  readonly dueAt: string;
};
export type UpcomingDeadline =
  | (Common & { readonly kind: "submission"; readonly extended: boolean })
  | (Common & { readonly kind: "review"; readonly pendingCount: number });

export type UpcomingDeadlinesRead =
  | { readonly status: "ok"; readonly items: readonly UpcomingDeadline[] }
  | { readonly status: "unauthenticated" | "unavailable" };
export type UpcomingDeadlinesReader = (
  token: string,
  limit: number,
) => Promise<UpcomingDeadlinesRead>;

// The one statement of the read; the order is the function's own.
export const UPCOMING_DEADLINES_SQL = `SELECT kind, assignment_id AS "assignmentId", course_id AS "courseId",
  course_name AS "courseName", title, due_at AS "dueAt", extended, pending_count AS "pendingCount"
  FROM institution.upcoming_deadlines($1::integer)`;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const text = (value: unknown): value is string => typeof value === "string" && value.length > 0;
const instant = (value: unknown): string | null =>
  value instanceof Date && !Number.isNaN(value.getTime()) ? value.toISOString() : null;

/** One row as the route sends it, or null when it is not what the function returns. */
export function upcomingDeadlineOf(row: Record<string, unknown>): UpcomingDeadline | null {
  const { kind, assignmentId, courseId, courseName, title, extended, pendingCount } = row;
  const dueAt = instant(row.dueAt);
  if (!text(assignmentId) || !UUID.test(assignmentId) || !text(title) || dueAt === null) {
    return null;
  }
  // A course row has both its id and name; a mentorship row has neither.
  const inCourse = text(courseId) && UUID.test(courseId) && text(courseName);
  if (!inCourse && !(courseId === null && courseName === null)) return null;
  const common: Common = {
    assignmentId,
    courseId: inCourse ? courseId : null,
    courseName: inCourse ? courseName : null,
    title,
    dueAt,
  };
  if (kind === "submission" && typeof extended === "boolean" && pendingCount === null) {
    return { kind, ...common, extended };
  }
  if (
    kind === "review" &&
    inCourse &&
    extended === false &&
    typeof pendingCount === "number" &&
    Number.isSafeInteger(pendingCount) &&
    pendingCount >= 1
  ) {
    return { kind, ...common, pendingCount };
  }
  return null;
}

/** The code of a database error; a getter or Proxy that throws has none. */
function codeOf(thrown: unknown): unknown {
  try {
    return thrown && typeof thrown === "object" && "code" in thrown ? thrown.code : undefined;
  } catch {
    return undefined;
  }
}

export function createUpcomingDeadlinesReader(withActor: WithActor): UpcomingDeadlinesReader {
  return async (token, limit) => {
    let rows: Record<string, unknown>[];
    try {
      rows = await withActor(
        token,
        async (tx) =>
          (await tx.query<Record<string, unknown>>(UPCOMING_DEADLINES_SQL, [limit])).rows,
      );
    } catch (thrown) {
      return { status: codeOf(thrown) === "ZD401" ? "unauthenticated" : "unavailable" };
    }
    if (rows.length > limit) return { status: "unavailable" };
    const items: UpcomingDeadline[] = [];
    for (const row of rows) {
      const checked = upcomingDeadlineOf(row);
      if (checked === null) return { status: "unavailable" };
      items.push(checked);
    }
    return { status: "ok", items };
  };
}

/** The limit of the query: the default for none, null for anything but one limit=1..5. */
export function limitOf(request: Pick<IncomingMessage, "url">): number | null {
  const query = new URL(request.url ?? "/", "http://localhost").searchParams;
  const keys = [...query.keys()];
  if (keys.length === 0) return UPCOMING_DEADLINES_LIMIT.default;
  if (keys.length !== 1 || keys[0] !== "limit") return null;
  const value = query.get("limit") ?? "";
  if (!/^[1-5]$/u.test(value)) return null;
  return Number(value);
}

export function createUpcomingDeadlinesRoute(read: UpcomingDeadlinesReader): Route {
  return {
    contract: upcomingDeadlinesGet,
    async handle(request, response) {
      const site = request.headersDistinct["sec-fetch-site"];
      if (site !== undefined && (site.length !== 1 || site[0] !== "same-origin")) {
        return sendProblem(response, 403, "forbidden");
      }
      const limit = limitOf(request);
      if (limit === null) return sendProblem(response, 422, "invalid_input");
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return sendProblem(response, 401, "unauthorized");
      try {
        const answer = await read(token, limit);
        if (answer.status === "unauthenticated") return sendProblem(response, 401, "unauthorized");
        if (answer.status !== "ok") return sendProblem(response, 503, "unavailable");
        sendJson(response, 200, { items: answer.items });
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), upcomingDeadlinesGet.id);
        sendProblem(response, 503, "unavailable");
      }
    },
  };
}

/** The route over main's application withActor. */
export function createUpcomingDeadlinesRouteFor(main: Pick<Databases["main"], "withActor">): Route {
  return createUpcomingDeadlinesRoute(createUpcomingDeadlinesReader(main.withActor));
}
