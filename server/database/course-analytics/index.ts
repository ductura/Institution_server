// EF-217: the database port of the switches of a course's analytics
// (20270101150000). The teacher of the course reads and switches them, the
// student of an assignment reads which are shown, and a route that computes an
// analytic outside the database asks workAnalyticsShown first. Every refusal
// of access is one not_found (C-23).
import type { ActorTransaction, WithActor } from "../index.ts";
import { withWork } from "../work-ref/index.ts";

export const COURSE_ANALYTICS = ["origin_composition", "review_flags", "autotyper_flag"] as const;
export type CourseAnalytic = (typeof COURSE_ANALYTICS)[number];
const STUDENT_ANALYTICS = [...COURSE_ANALYTICS, "input_rhythm"] as const;
export type StudentAnalytic = (typeof STUDENT_ANALYTICS)[number];

export type CourseAnalyticSwitch = {
  readonly kind: CourseAnalytic;
  readonly enabled: boolean;
  /** What holds: also false while what the analytic is computed from is off. */
  readonly shown: boolean;
  readonly changedBy: string | null;
  readonly changedAt: string | null;
};
export type StudentAnalyticState = { readonly kind: StudentAnalytic; readonly shown: boolean };

type Failure = {
  readonly status: "unauthenticated" | "not_found" | "invalid" | "conflict" | "unavailable";
};
export type CourseAnalyticsOutcome =
  { readonly status: "ok"; readonly analytics: readonly CourseAnalyticSwitch[] } | Failure;
export type StudentAnalyticsOutcome =
  { readonly status: "ok"; readonly analytics: readonly StudentAnalyticState[] } | Failure;

export type CourseAnalytics = {
  read(token: string, courseId: string): Promise<CourseAnalyticsOutcome>;
  /** conflict: a student already read or confirmed a notice while the kind was off. */
  setEnabled(
    token: string,
    courseId: string,
    kind: CourseAnalytic,
    enabled: boolean,
  ): Promise<CourseAnalyticsOutcome>;
  readForStudent(token: string, assignmentId: string): Promise<StudentAnalyticsOutcome>;
};

class Malformed extends Error {}

function failureOf(thrown: unknown): Failure {
  if (thrown instanceof Malformed) return { status: "unavailable" };
  const code =
    thrown !== null && typeof thrown === "object" && "code" in thrown ? thrown.code : undefined;
  if (code === "ZD401") return { status: "unauthenticated" };
  if (code === "ZD403") return { status: "not_found" };
  if (code === "ZD409") return { status: "conflict" };
  if (code === "ZD422") return { status: "invalid" };
  return { status: "unavailable" };
}

/** The rows, exactly one per kind in the fixed order; anything else is a fault, never a guess. */
function inOrder<Kind extends string>(
  kinds: readonly Kind[],
  rows: readonly Record<string, unknown>[],
): { kind: Kind; shown: boolean; row: Record<string, unknown> }[] {
  if (rows.length !== kinds.length) throw new Malformed();
  return kinds.map((kind, i) => {
    const row = rows[i]!;
    if (row.kind !== kind || typeof row.shown !== "boolean") throw new Malformed();
    return { kind, shown: row.shown, row };
  });
}

function toSwitches(rows: readonly Record<string, unknown>[]): CourseAnalyticSwitch[] {
  return inOrder(COURSE_ANALYTICS, rows).map(({ kind, shown, row }) => {
    const { enabled, changed_by_name: name, changed_at: at } = row;
    if (
      typeof enabled !== "boolean" ||
      (shown && !enabled) ||
      (name !== null && typeof name !== "string") ||
      (at !== null && !(at instanceof Date)) ||
      (at === null && (name !== null || !enabled))
    ) {
      throw new Malformed();
    }
    return { kind, enabled, shown, changedBy: name, changedAt: at?.toISOString() ?? null };
  });
}

const COLUMNS = "kind, enabled, shown, changed_by_name, changed_at";

export function createCourseAnalytics(withActor: WithActor): CourseAnalytics {
  async function rowsOf(token: string, text: string, values: readonly unknown[]) {
    return withActor(
      token,
      async (tx) => (await tx.query<Record<string, unknown>>(text, [...values])).rows,
    );
  }
  async function switches(
    token: string,
    text: string,
    values: readonly unknown[],
  ): Promise<CourseAnalyticsOutcome> {
    try {
      return { status: "ok", analytics: toSwitches(await rowsOf(token, text, values)) };
    } catch (thrown) {
      return failureOf(thrown);
    }
  }
  return {
    read: (token, courseId) =>
      switches(token, `SELECT ${COLUMNS} FROM app.course_analytics_read($1)`, [courseId]),
    setEnabled: (token, courseId, kind, enabled) =>
      switches(token, `SELECT ${COLUMNS} FROM app.course_analytics_switch($1, $2, $3)`, [
        courseId,
        kind,
        enabled,
      ]),
    async readForStudent(token, assignmentId) {
      try {
        const rows = await rowsOf(
          token,
          "SELECT kind, shown FROM app.student_assignment_analytics($1)",
          [assignmentId],
        );
        return {
          status: "ok",
          analytics: inOrder(STUDENT_ANALYTICS, rows).map(({ kind, shown }) => ({ kind, shown })),
        };
      } catch (thrown) {
        return failureOf(thrown);
      }
    },
  };
}

/** Whether the course of a work shows the analytic, asked in the reader's own transaction. */
export async function workAnalyticsShown(
  tx: Pick<ActorTransaction, "query">,
  workId: string,
  kind: CourseAnalytic,
): Promise<boolean> {
  const rows = (
    await tx.query<{ shown: unknown }>("SELECT app.work_analytics_shown($1, $2) AS shown", [
      workId,
      kind,
    ])
  ).rows;
  const shown = rows[0]?.shown;
  if (rows.length !== 1 || typeof shown !== "boolean") throw new Malformed();
  return shown;
}

/** The same for a route that computes the analytic itself (the autotyper flag). */
export function createWorkAnalyticsShown(withActor: WithActor) {
  return async (
    token: string,
    documentId: string,
    kind: CourseAnalytic,
  ): Promise<boolean | "unavailable"> => {
    try {
      return await withWork(withActor, token, documentId, (tx, { id }) =>
        workAnalyticsShown(tx, id, kind),
      );
    } catch {
      return "unavailable";
    }
  };
}
