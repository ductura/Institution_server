// FUN-ROKOVI-LJUSKA-SRV (Ductus#2063; owner 29. 11. 2026., Design Studio
// c.7262397949): the narrow rail of the shell shows the two or three nearest
// deadlines on hover, on every page. One cheap read over
// institution.upcoming_deadlines (migration 20261221190000): one statement,
// at most `limit` items. A new route, so no existing summary changes.
import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

const Uuid = Type.String({
  pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
});
/** ISO 8601 UTC (Date.toISOString). */
const Instant = Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$" });

/** The least, default and greatest number of items. */
export const UPCOMING_DEADLINES_LIMIT = { min: 1, default: 3, max: 5 } as const;

const Common = {
  assignmentId: Uuid,
  /** The course; null for the assignment of a mentorship, which has no course. */
  courseId: Type.Union([Uuid, Type.Null()]),
  courseName: Type.Union([Type.String({ minLength: 1 }), Type.Null()]),
  title: Type.String({ minLength: 1 }),
  dueAt: Instant,
};

export const UpcomingDeadline = Type.Union([
  closed({
    kind: Type.Literal("submission"),
    ...Common,
    /** dueAt is the caller's own extension, later than the published deadline. */
    extended: Type.Boolean(),
  }),
  closed({
    kind: Type.Literal("review"),
    ...Common,
    /** Submitted works of students the caller may read, not yet marked reviewed by the caller (at least one). */
    pendingCount: Type.Integer({ minimum: 1 }),
  }),
]);

export const UpcomingDeadlinesBody = closed({
  items: Type.Array(UpcomingDeadline, { maxItems: UPCOMING_DEADLINES_LIMIT.max }),
});

export const upcomingDeadlinesGet = defineRoute({
  id: "profile.upcoming-deadlines.get",
  method: "GET",
  path: "/api/v1/me/upcoming-deadlines",
  inventory: "app/api/me/upcoming-deadlines/route.ts",
  access: "signed_in",
  summary:
    "The caller's nearest deadlines for the shell, at most limit items (1 to 5, default 3). Deadlines from the start of today (Europe/Zagreb) on come first, nearest first; then past deadlines, latest first; ties by assignment id. submission: an assignment the caller is a student of (course or open mentorship) with no live submission, at the caller's effective deadline (an extension when there is one, then extended is true), never a past one. review: an assignment of a course the caller teaches with works submitted by students the caller may read whose submitted revision the caller has not marked reviewed, pendingCount of them, at the assignment's own deadline (the model has no deadline of a review), also when it has passed. Nothing of another institution, course or person. The identity comes from the session only. Any query other than one limit=1..5 is 422. A read that is not same-origin is 403.",
  request: {
    query: closed({ limit: Type.Optional(Type.String({ pattern: "^[1-5]$" })) }),
  },
  responses: [
    {
      status: 200,
      description: "the nearest deadlines, possibly none",
      body: UpcomingDeadlinesBody,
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

export const upcomingDeadlinesRoutes = [upcomingDeadlinesGet] as const;
