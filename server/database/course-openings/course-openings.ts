// The port of a teacher opening a course as a fallback (NAS-KOLEGIJ-SRV, Ductus#2063; migration
// 20261221280000): institution.teacher_open_course for the teacher, and for the institution's
// administrator institution.admin_teacher_courses (the list) and
// institution.admin_resolve_teacher_course (keep or merge). Who may is the database's; the caller
// and the institution come only from the session. Each call is one withActor transaction, so a
// refusal writes nothing, and every answer is confirmed inside it, so an answer of the wrong form
// rolls the opening back.
//
// Refusals are outcomes, never thrown: ZD401 unauthorized, ZD403 forbidden, ZD404 not_found,
// ZD409 conflict, ZD422 invalid_input. Anything else is thrown.
import type { WithActor } from "../index.ts";

export type CourseOpeningInput = {
  readonly name: string;
  readonly academicYear: string;
  readonly aiPolicy: string;
  /** One of the institution's AI levels (AI-RAZINE-KOLEGIJ-SRV); absent is NULL. */
  readonly aiLevelKey?: string;
};

export type CourseOpeningResult =
  | {
      readonly status: "created";
      readonly courseId: string;
      readonly name: string;
      readonly academicYear: string;
      readonly enrollmentCode: string;
      readonly enrollmentCodeValidUntil: string;
    }
  | {
      readonly status: "existing";
      readonly courseId: string;
      readonly name: string;
      readonly academicYear: string;
      readonly isMember: boolean;
    }
  | Refusal;

export type CourseOpeningState = "pending" | "kept" | "merged";

export type OpenedCourse = {
  readonly courseId: string;
  readonly name: string;
  readonly academicYear: string;
  readonly aiPolicy: string;
  readonly openedBy: string;
  readonly openedAt: string;
  readonly state: CourseOpeningState;
  readonly resolvedAt: string | null;
  readonly mergedInto: string | null;
  readonly similarCourseId: string | null;
};

export type OpenedCoursesResult =
  | {
      readonly status: "ok";
      readonly courses: readonly OpenedCourse[];
      readonly truncated: boolean;
    }
  | Refusal;

export type CourseOpeningResolution = "kept" | "merged";

export type ResolutionResult =
  { readonly status: "resolved"; readonly resolution: CourseOpeningResolution } | Refusal;

export type HandoverResult = { readonly status: "handed_over" | "already_holder" } | Refusal;

type Refusal = {
  readonly status: "unauthorized" | "forbidden" | "not_found" | "conflict" | "invalid_input";
};

const OPEN_SQL = `SELECT outcome, course_id AS "courseId", course_name AS "courseName",
       academic_year AS "academicYear", is_member AS "isMember", enrollment_code AS "enrollmentCode",
       code_valid_until AS "codeValidUntil"
  FROM institution.teacher_open_course($1::text, $2::text, $3::text, $4::text)`;
// The function answers newest first; ORDINALITY keeps its order under the limit.
const LIST_SQL = `SELECT t.course_id AS "courseId", t.course_name AS "courseName",
       t.academic_year AS "academicYear", t.ai_policy AS "aiPolicy", t.opened_by AS "openedBy",
       t.opened_at AS "openedAt", t.state, t.resolved_at AS "resolvedAt",
       t.merged_into AS "mergedInto", t.similar_course_id AS "similarCourseId"
  FROM institution.admin_teacher_courses() WITH ORDINALITY AS t(course_id, course_name, academic_year,
       ai_policy, opened_by, opened_at, state, resolved_at, merged_into, similar_course_id, n)
 ORDER BY t.n LIMIT $1::integer`;
const RESOLVE_SQL =
  "SELECT institution.admin_resolve_teacher_course($1::uuid, $2::text, $3::uuid) AS resolution";

// Who is asking, read first in the same transaction: hand_over_course answers ZD403 alike for an
// actor who is not an administrator, for a handover to themself and for a course outside their
// institution, and the route tells these apart (403, 422, 404).
const HANDOVER_ACTOR_SQL = `SELECT a.user_id IS NOT NULL AS authenticated,
       institution.actor_has_role('admin') AS admin,
       a.user_id = $1::uuid AS self
  FROM app.current_actor() a`;
const HANDOVER_SQL =
  "SELECT institution.hand_over_course($1::uuid, $2::uuid, $3::uuid) AS handover";

const LOWER_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const CODE = /^[0-9A-F]{4}(?:-[0-9A-F]{4}){3}$/u;
const POLICIES = new Set(["prohibited", "partially_allowed", "encouraged"]);
const STATES = new Set<unknown>(["pending", "kept", "merged"]);

const isId = (value: unknown): value is string =>
  typeof value === "string" && LOWER_UUID.test(value);
const isText = (value: unknown): value is string => typeof value === "string" && value !== "";

/** A timestamptz as the driver gives it (a Date, or text), as ISO 8601 UTC; null when it is not one. */
function instant(value: unknown): string | null {
  const date =
    value instanceof Date ? value : typeof value === "string" ? new Date(value) : undefined;
  return date === undefined || Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function codeOf(error: unknown): unknown {
  try {
    return error !== null && typeof error === "object" && "code" in error ? error.code : undefined;
  } catch {
    return undefined;
  }
}

const REFUSALS = new Map<unknown, Refusal>([
  ["ZD401", { status: "unauthorized" }],
  ["ZD403", { status: "forbidden" }],
  ["ZD404", { status: "not_found" }],
  ["ZD409", { status: "conflict" }],
  ["ZD422", { status: "invalid_input" }],
]);

async function refusing<T>(work: () => Promise<T>): Promise<T | Refusal> {
  try {
    return await work();
  } catch (error) {
    const refusal = REFUSALS.get(codeOf(error));
    if (refusal !== undefined) return refusal;
    throw error;
  }
}

const malformed = (what: string) => new Error(`unconfirmed ${what}`);

function openedCourse(row: Record<string, unknown>): OpenedCourse | null {
  const openedAt = instant(row["openedAt"]);
  const resolvedAt = row["resolvedAt"] === null ? null : instant(row["resolvedAt"]);
  const state = row["state"];
  const mergedInto = row["mergedInto"];
  const similar = row["similarCourseId"];
  if (
    !isId(row["courseId"]) ||
    !isText(row["courseName"]) ||
    !isText(row["academicYear"]) ||
    !POLICIES.has(row["aiPolicy"] as string) ||
    !isId(row["openedBy"]) ||
    openedAt === null ||
    !STATES.has(state) ||
    (state === "pending") !== (row["resolvedAt"] === null) ||
    (row["resolvedAt"] !== null && resolvedAt === null) ||
    (state === "merged") !== isId(mergedInto) ||
    (mergedInto !== null && !isId(mergedInto)) ||
    (similar !== null && !isId(similar))
  ) {
    return null;
  }
  return {
    courseId: row["courseId"],
    name: row["courseName"],
    academicYear: row["academicYear"],
    aiPolicy: row["aiPolicy"] as string,
    openedBy: row["openedBy"],
    openedAt,
    state: state as CourseOpeningState,
    resolvedAt,
    mergedInto: mergedInto as string | null,
    similarCourseId: similar as string | null,
  };
}

export function createCourseOpenings(withActor: WithActor) {
  return {
    /** The teacher opens a course, or is offered an existing one of the same name and year. */
    open(token: string, input: CourseOpeningInput): Promise<CourseOpeningResult> {
      return refusing(() =>
        withActor(token, async (tx) => {
          const { rows } = await tx.query<Record<string, unknown>>(OPEN_SQL, [
            input.name,
            input.academicYear,
            input.aiPolicy,
            input.aiLevelKey ?? null,
          ]);
          const row = rows.length === 1 ? rows[0]! : undefined;
          if (
            row === undefined ||
            !isId(row["courseId"]) ||
            !isText(row["courseName"]) ||
            !isText(row["academicYear"]) ||
            typeof row["isMember"] !== "boolean"
          ) {
            throw malformed("course opening");
          }
          const base = {
            courseId: row["courseId"],
            name: row["courseName"],
            academicYear: row["academicYear"],
          };
          if (row["outcome"] === "existing" && row["enrollmentCode"] === null) {
            return { status: "existing", ...base, isMember: row["isMember"] } as const;
          }
          const until = instant(row["codeValidUntil"]);
          const code = row["enrollmentCode"];
          if (
            row["outcome"] !== "created" ||
            row["isMember"] !== true ||
            typeof code !== "string" ||
            !CODE.test(code) ||
            until === null
          ) {
            throw malformed("course opening");
          }
          return {
            status: "created",
            ...base,
            enrollmentCode: code,
            enrollmentCodeValidUntil: until,
          } as const;
        }),
      );
    },

    /** The administrator's list, newest first, at most `limit` and whether more exist. */
    list(token: string, limit: number): Promise<OpenedCoursesResult> {
      return refusing(() =>
        withActor(token, async (tx) => {
          const { rows } = await tx.query<Record<string, unknown>>(LIST_SQL, [limit + 1]);
          const courses: OpenedCourse[] = [];
          for (const row of rows.slice(0, limit)) {
            const course = openedCourse(row);
            if (course === null) throw malformed("opened course");
            courses.push(course);
          }
          return { status: "ok", courses, truncated: rows.length > limit } as const;
        }),
      );
    },

    /** The administrator keeps the course (target null) or merges it into the target. */
    resolve(
      token: string,
      courseId: string,
      resolution: CourseOpeningResolution,
      targetCourseId: string | null,
    ): Promise<ResolutionResult> {
      if (!isId(courseId)) return Promise.resolve({ status: "not_found" });
      if ((resolution === "kept") !== (targetCourseId === null)) {
        return Promise.resolve({ status: "invalid_input" });
      }
      if (targetCourseId !== null && !isId(targetCourseId)) {
        return Promise.resolve({ status: "invalid_input" });
      }
      return refusing(() =>
        withActor(token, async (tx) => {
          const { rows } = await tx.query<{ resolution: unknown }>(RESOLVE_SQL, [
            courseId,
            resolution,
            targetCourseId,
          ]);
          if (rows.length !== 1 || rows[0]!.resolution !== resolution) {
            throw malformed("course resolution");
          }
          return { status: "resolved", resolution } as const;
        }),
      );
    },

    /**
     * ARH-D4 (O8): the administrator hands the course over to holderId, any teacher of the
     * institution. expectedHolderId is the holder they were shown (null: none); another one now is
     * a conflict.
     */
    handOver(
      token: string,
      courseId: string,
      holderId: string,
      expectedHolderId: string | null,
    ): Promise<HandoverResult> {
      if (!isId(courseId)) return Promise.resolve({ status: "not_found" });
      if (!isId(holderId) || (expectedHolderId !== null && !isId(expectedHolderId))) {
        return Promise.resolve({ status: "invalid_input" });
      }
      const work = withActor(token, async (tx) => {
        const actor = await tx.query<{ authenticated: unknown; admin: unknown; self: unknown }>(
          HANDOVER_ACTOR_SQL,
          [holderId],
        );
        const who = actor.rows[0];
        if (
          actor.rows.length !== 1 ||
          typeof who!.authenticated !== "boolean" ||
          typeof who!.admin !== "boolean"
        ) {
          throw malformed("handover actor");
        }
        // No live session (one closed by logout included) is 401, as require_actor in the RPCs.
        if (!who!.authenticated) return { status: "unauthorized" } as const;
        if (!who!.admin) return { status: "forbidden" } as const;
        if (who!.self === true) return { status: "invalid_input" } as const;
        const { rows } = await tx.query<{ handover: unknown }>(HANDOVER_SQL, [
          courseId,
          holderId,
          expectedHolderId,
        ]);
        const handover = rows[0]?.handover;
        if (rows.length !== 1 || (handover !== null && !isId(handover))) {
          throw malformed("course handover");
        }
        return { status: handover === null ? "already_holder" : "handed_over" } as const;
      });
      // The actor was an administrator when asked, so a ZD403 from hand_over_course is a course
      // outside their institution (or a role revoked meanwhile): the same 404 (C-23).
      return work.catch((error: unknown) => {
        if (codeOf(error) === "ZD403") return { status: "not_found" } as const;
        const refusal = REFUSALS.get(codeOf(error));
        if (refusal !== undefined) return refusal;
        throw error;
      });
    },
  };
}

export type CourseOpenings = ReturnType<typeof createCourseOpenings>;
