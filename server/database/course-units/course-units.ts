// FAK-15-SRV: which faculty (unit) runs a course, for the institution's administrator: the read of
// one academic year (institution.admin_units, institution.admin_course_units, 20261227494000) and
// the change (institution.admin_set_course_unit, 20261227493000). Who may and what is a unit of the
// institution is the database's; a row outside the expected shape throws.
import type { WithActor } from "../index.ts";

export type CourseUnit = {
  readonly courseId: string;
  readonly name: string;
  /** Null with runByUniversity false: nobody has decided yet. */
  readonly unitId: string | null;
  readonly runByUniversity: boolean;
  readonly changeable: boolean;
};

export type CourseUnitsResult =
  | {
      readonly status: "ok";
      readonly units: readonly { readonly unitId: string; readonly name: string }[];
      readonly universityMayRun: boolean;
      readonly courses: readonly CourseUnit[];
    }
  | Refusal;

export type CourseUnitChange = { readonly status: "written" } | Refusal;

type Refusal = {
  readonly status: "unauthorized" | "forbidden" | "not_found" | "conflict" | "invalid_input";
};

const UNITS_SQL = `SELECT u.unit_id AS "unitId", u.unit_name AS "name", u.shares_home_org AS "shared"
  FROM institution.admin_units() WITH ORDINALITY AS u(unit_id, unit_name, shares_home_org, n) ORDER BY u.n`;
const COURSES_SQL = `SELECT c.course_id AS "courseId", c.course_name AS "name", c.unit_id AS "unitId",
       c.run_by_university AS "runByUniversity", c.changeable
  FROM institution.admin_course_units($1::text) WITH ORDINALITY
       AS c(course_id, course_name, unit_id, run_by_university, changeable, n) ORDER BY c.n`;
const SET_SQL = "SELECT institution.admin_set_course_unit($1::uuid, $2::text, $3::boolean)";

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
    const code =
      error !== null && typeof error === "object" && "code" in error ? error.code : undefined;
    const refusal = REFUSALS.get(code);
    if (refusal !== undefined) return refusal;
    throw error;
  }
}

const isText = (value: unknown): value is string => typeof value === "string" && value !== "";

function courseOf(row: Record<string, unknown>): CourseUnit {
  const { courseId, name, unitId, runByUniversity, changeable } = row;
  if (
    !isText(courseId) ||
    !isText(name) ||
    !(unitId === null || isText(unitId)) ||
    typeof runByUniversity !== "boolean" ||
    typeof changeable !== "boolean" ||
    (runByUniversity && unitId !== null)
  ) {
    throw new Error("unconfirmed course unit");
  }
  return { courseId, name, unitId, runByUniversity, changeable };
}

export function createCourseUnits(withActor: WithActor) {
  return {
    /** The courses of one academic year and the units to choose from. */
    list(token: string, academicYear: string): Promise<CourseUnitsResult> {
      return refusing(() =>
        withActor(token, async (tx) => {
          const units = (await tx.query<Record<string, unknown>>(UNITS_SQL)).rows.map((row) => {
            if (!isText(row.unitId) || !isText(row.name) || typeof row.shared !== "boolean") {
              throw new Error("unconfirmed unit");
            }
            return { unitId: row.unitId, name: row.name, shared: row.shared };
          });
          const { rows } = await tx.query<Record<string, unknown>>(COURSES_SQL, [academicYear]);
          return {
            status: "ok",
            units: units.map(({ unitId, name }) => ({ unitId, name })),
            universityMayRun: units.some((unit) => unit.shared),
            courses: rows.map(courseOf),
          } as const;
        }),
      );
    },

    /** Sets or corrects who runs the course; the same value again is no second record. */
    set(
      token: string,
      courseId: string,
      unitId: string | null,
      runByUniversity: boolean,
    ): Promise<CourseUnitChange> {
      return refusing(() =>
        withActor(token, async (tx) => {
          await tx.query(SET_SQL, [courseId, unitId, runByUniversity]);
          return { status: "written" } as const;
        }),
      );
    },
  };
}

export type CourseUnits = ReturnType<typeof createCourseUnits>;
