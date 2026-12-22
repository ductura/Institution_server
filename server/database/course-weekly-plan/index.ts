// NF-KOL-TJEDNI-SRV kol-tjedni-plan-srv (Ductus#2064; Daniel 7 Dec 2026): migration 20261221940000.
// The weekly plan of a course: weeks, their presentations and literature, and the assignments
// linked for the week's seminar.
//
// The database decides who may (C-23). Reading (institution.course_weekly_plan): an open student
// member of the course, its open holder or a member of its teaching team (a teacher of only a
// seminar group included), one rule for the plan and its files; the port serves one side at a time, so a teacher on the student side and a student on the teacher side read not_found.
// Writing (set_course_week, add_course_week_material, remove_course_week_material): the open
// holder or a teacher of the course itself (institution.course_rules_role). Refusals are
// outcomes, never thrown: ZD401 unauthorized, ZD403 forbidden, ZD404 not_found, ZD422
// invalid_input. Any other error, and an answer that is not what the database promises, is thrown.
import type { ActorTransaction, WithActor } from "../index.ts";

export type CourseWeekMaterialKind = "presentation" | "literature";

export type CourseWeekMaterial = {
  readonly materialId: string;
  readonly kind: CourseWeekMaterialKind;
  readonly title: string;
  readonly fileName: string | null;
  readonly mediaType: string | null;
  readonly byteSize: number | null;
  readonly url: string | null;
  readonly addedAt: string;
};

export type CourseWeek = {
  readonly weekNumber: number;
  readonly title: string | null;
  readonly startsOn: string | null;
  readonly note: string | null;
  readonly materials: readonly CourseWeekMaterial[];
  readonly assignments: readonly {
    readonly assignmentId: string;
    readonly title: string;
    readonly dueAt: string;
  }[];
};

export type CourseWeeklyPlan = { readonly courseId: string; readonly weeks: readonly CourseWeek[] };

export type CourseWeekInput = {
  readonly title: string | null;
  readonly startsOn: string | null;
  readonly note: string | null;
  readonly assignmentIds: readonly string[];
};

/** A file the server stores before the row is written, or a link. */
export type CourseWeekMaterialInput = {
  readonly kind: CourseWeekMaterialKind;
  readonly title: string;
  /** ARH-S9b: one per press of the button; a repeated request writes nothing more. */
  readonly requestKey?: string | undefined;
} & (
  | {
      readonly file: {
        readonly fileName: string;
        readonly mediaType: string;
        readonly byteSize: number;
        readonly sha256: string;
        readonly storageRef: string;
      };
      readonly url?: undefined;
    }
  | { readonly file?: undefined; readonly url: string }
);

export type CourseWeekMaterialFile = {
  readonly materialId: string;
  readonly fileName: string;
  readonly mediaType: string;
  readonly byteSize: number;
  readonly sha256: string;
  readonly storageRef: string;
};

export type Refusal = {
  readonly status: "unauthorized" | "forbidden" | "not_found" | "invalid_input";
};
export type CourseWeeklyPlanResult =
  { readonly status: "read"; readonly plan: CourseWeeklyPlan } | Refusal;
export type CourseWeekMaterialFileResult =
  | { readonly status: "read"; readonly file: CourseWeekMaterialFile }
  | { readonly status: "unauthorized" | "not_found" };

export type CourseWeeklyPlanPort = {
  /** The plan for the course's holder or a member of its teaching team; anyone else not_found. */
  readAsTeacher(token: string, courseId: string): Promise<CourseWeeklyPlanResult>;
  /** The plan of a course the caller is an open student member of; anyone else not_found. */
  readAsStudent(token: string, courseId: string): Promise<CourseWeeklyPlanResult>;
  /** Writes one week and reads the plan back. */
  writeWeek(
    token: string,
    courseId: string,
    weekNumber: number,
    week: CourseWeekInput,
  ): Promise<CourseWeeklyPlanResult>;
  /**
   * Adds a material and reads the plan back. `store` runs after the database has accepted the row
   * and before the transaction commits, so a storage error rolls the row back.
   */
  addMaterial(
    token: string,
    courseId: string,
    weekNumber: number,
    material: CourseWeekMaterialInput,
    store: () => Promise<void>,
  ): Promise<CourseWeeklyPlanResult>;
  /** Removes a material of the course and reads the plan back. */
  removeMaterial(
    token: string,
    courseId: string,
    materialId: string,
  ): Promise<CourseWeeklyPlanResult>;
  /** The record of one stored file of the plan, for the course's student or teacher. */
  readMaterialFile(
    token: string,
    courseId: string,
    materialId: string,
  ): Promise<CourseWeekMaterialFileResult>;
};

const LOWER_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const PLAN_SQL = "SELECT relation, weeks FROM institution.course_weekly_plan($1::uuid)";
const WRITE_WEEK_SQL =
  "SELECT institution.set_course_week($1::uuid, $2::integer, $3::text, $4::date, $5::text, $6::uuid[]) AS changed";
const ADD_SQL = `SELECT institution.add_course_week_material($1::uuid, $2::integer, $3::text, $4::text,
  $5::text, $6::text, $7::integer, $8::text, $9::text, $10::text) AS id`;
const ADD_WITH_KEY_SQL = `SELECT id, replayed FROM institution.add_course_week_material_with_key($1::uuid,
  $2::uuid, $3::integer, $4::text, $5::text, $6::text, $7::text, $8::integer, $9::text, $10::text,
  $11::text)`;
const REMOVE_SQL = "SELECT institution.remove_course_week_material($1::uuid, $2::uuid)";
const FILE_SQL = `SELECT id AS "materialId", file_name AS "fileName", media_type AS "mediaType",
  byte_size AS "byteSize", sha256, storage_ref AS "storageRef"
  FROM institution.read_course_week_material($1::uuid, $2::uuid)`;

type Row = Readonly<Record<string, unknown>>;
type Tx = ActorTransaction;
type Side = "teacher" | "student";

const invalid = () => new Error("Invalid course weekly plan response");

// An escaped NUL (22P05) or a lone surrogate (22P02) in a text: PostgreSQL refuses both. The
// contract keeps them out; a write maps them to 422 should one get through. 22008 is a date out
// of range, 22007 a malformed one.
const INPUT_REFUSALS = new Set(["22P05", "22P02", "22008", "22007"]);

function refusalOf(error: unknown, writing: boolean): Refusal | undefined {
  const code = (error as { code?: unknown } | null)?.code;
  if (code === "ZD401") return { status: "unauthorized" };
  if (code === "ZD403") return { status: "forbidden" };
  if (code === "ZD404") return { status: "not_found" };
  if (code === "ZD422") return { status: "invalid_input" };
  // ZD409 is only the request key with other content; the route declares no 409.
  if (writing && code === "ZD409") return { status: "invalid_input" };
  if (writing && typeof code === "string" && INPUT_REFUSALS.has(code)) {
    return { status: "invalid_input" };
  }
  return undefined;
}

async function planOf(tx: Tx, courseId: string, side: Side): Promise<CourseWeeklyPlanResult> {
  const { rows } = await tx.query<Row>(PLAN_SQL, [courseId]);
  const row = rows.length === 1 ? rows[0] : undefined;
  if (row === undefined || !Array.isArray(row.weeks)) throw invalid();
  if (row.relation !== "teacher" && row.relation !== "student") throw invalid();
  if (row.relation !== side) return { status: "not_found" };
  return { status: "read", plan: { courseId, weeks: row.weeks as CourseWeek[] } };
}

export function createCourseWeeklyPlanPort(withActor: WithActor): CourseWeeklyPlanPort {
  const run = async (
    token: string,
    courseId: string,
    side: Side,
    writing: boolean,
    step: (tx: Tx) => Promise<void>,
  ): Promise<CourseWeeklyPlanResult> => {
    if (!LOWER_UUID.test(courseId)) return { status: "not_found" };
    try {
      return await withActor(token, async (tx) => {
        await step(tx);
        return planOf(tx, courseId, side);
      });
    } catch (error) {
      const refusal = refusalOf(error, writing);
      if (refusal !== undefined) return refusal;
      throw error;
    }
  };
  return {
    readAsTeacher: (token, courseId) => run(token, courseId, "teacher", false, async () => {}),
    readAsStudent: (token, courseId) => run(token, courseId, "student", false, async () => {}),
    writeWeek: (token, courseId, weekNumber, week) =>
      run(token, courseId, "teacher", true, async (tx) => {
        const { rows } = await tx.query<Row>(WRITE_WEEK_SQL, [
          courseId,
          weekNumber,
          week.title,
          week.startsOn,
          week.note,
          week.assignmentIds,
        ]);
        if (typeof rows[0]?.changed !== "boolean") throw invalid();
      }),
    addMaterial: (token, courseId, weekNumber, material, store) =>
      run(token, courseId, "teacher", true, async (tx) => {
        const file = material.file;
        const key = material.requestKey;
        const content = [
          weekNumber,
          material.kind,
          material.title,
          file?.fileName ?? null,
          file?.mediaType ?? null,
          file?.byteSize ?? null,
          file?.sha256 ?? null,
          file?.storageRef ?? null,
          material.url ?? null,
        ];
        const { rows } =
          key === undefined
            ? await tx.query<Row>(ADD_SQL, [courseId, ...content])
            : await tx.query<Row>(ADD_WITH_KEY_SQL, [courseId, key, ...content]);
        const id = rows[0]?.id;
        if (typeof id !== "string" || !LOWER_UUID.test(id)) throw invalid();
        const replayed = key === undefined ? false : rows[0]?.replayed;
        if (typeof replayed !== "boolean") throw invalid();
        // The bytes of a repeated request are already stored under the first one's reference.
        if (file !== undefined && !replayed) await store();
      }),
    removeMaterial: (token, courseId, materialId) => {
      if (!LOWER_UUID.test(materialId)) return Promise.resolve({ status: "not_found" });
      return run(token, courseId, "teacher", true, async (tx) => {
        await tx.query(REMOVE_SQL, [courseId, materialId]);
      });
    },
    async readMaterialFile(token, courseId, materialId) {
      if (!LOWER_UUID.test(courseId) || !LOWER_UUID.test(materialId))
        return { status: "not_found" };
      try {
        return await withActor(token, async (tx) => {
          const { rows } = await tx.query<Row>(FILE_SQL, [courseId, materialId]);
          const row = rows.length === 1 ? rows[0] : undefined;
          if (
            row === undefined ||
            row.materialId !== materialId ||
            typeof row.fileName !== "string" ||
            typeof row.mediaType !== "string" ||
            typeof row.byteSize !== "number" ||
            typeof row.sha256 !== "string" ||
            typeof row.storageRef !== "string"
          ) {
            throw invalid();
          }
          return { status: "read", file: row as unknown as CourseWeekMaterialFile } as const;
        });
      } catch (error) {
        const refusal = refusalOf(error, false);
        if (refusal?.status === "unauthorized") return { status: "unauthorized" };
        if (refusal !== undefined) return { status: "not_found" };
        throw error;
      }
    },
  };
}
