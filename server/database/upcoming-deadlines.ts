// FUN-ROKOVI-LJUSKA-SRV (Ductus#2063): the port of institution.upcoming_deadlines
// (20261221190000), the caller's nearest deadlines for the shell. One withActor
// transaction of one STABLE statement, nothing written; who asks comes only from
// the session token. The function takes the limit, so the database returns at
// most `limit` rows and nothing else is queried (no N+1). Every row is checked
// whole: a row the port cannot vouch for, or more rows than the limit, makes the
// whole read unavailable, never a partial list.
import type { WithActor } from "./with-actor.ts";

export type UpcomingDeadlineCommon = {
  readonly assignmentId: string;
  readonly courseId: string | null;
  readonly courseName: string | null;
  readonly title: string;
  readonly dueAt: string;
};
export type UpcomingDeadline =
  | (UpcomingDeadlineCommon & { readonly kind: "submission"; readonly extended: boolean })
  | (UpcomingDeadlineCommon & { readonly kind: "review"; readonly pendingCount: number });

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
  const common: UpcomingDeadlineCommon = {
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
