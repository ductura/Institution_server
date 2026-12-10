// KOL-SILABUS-SRV (Ductus#2064, order "NALOG wnfkol-silabus-srv"): the syllabus of a course,
// migration 20261221920000. A student of the course reads it; the holder or a member of the teaching
// team reads and enters it.
//
// The database decides who may (C-23): institution.read_course_syllabus returns the caller's relation
// (ZD404 for anyone without one), institution.course_rules_editor gates the teacher's read and
// institution.set_course_syllabus the write. Refusals are outcomes, never thrown: ZD401 unauthorized,
// ZD403 forbidden, ZD404 not_found, ZD422 invalid_input. Any other error, and an answer that is not
// what the database promises, is thrown.
import type { ActorTransaction, WithActor } from "../index.ts";

export type Syllabus = {
  readonly summary: string | null;
  readonly outcomes: readonly string[];
  readonly units: readonly {
    readonly title: string;
    readonly week: number | null;
    readonly hours: number | null;
    readonly description: string | null;
  }[];
  readonly gradingNote: string | null;
  readonly source: "teacher" | "isvu_public";
  readonly enteredByRole: "holder" | "teacher" | null;
  readonly enteredAt: string;
};

/** What the teacher enters; every member is required, unstated is null or []. */
export type SyllabusInput = Pick<Syllabus, "summary" | "outcomes" | "units" | "gradingNote">;

export type CourseSyllabusResult =
  | { readonly status: "read"; readonly courseId: string; readonly syllabus: Syllabus | null }
  | { readonly status: "unauthorized" | "forbidden" | "not_found" | "invalid_input" };

export type CourseSyllabusPort = {
  /** The syllabus of a course the caller is an open student member of, or null while it has none. */
  readAsStudent(token: string, courseId: string): Promise<CourseSyllabusResult>;
  /** The syllabus of a course the caller holds or teaches. */
  readAsTeacher(token: string, courseId: string): Promise<CourseSyllabusResult>;
  /** Replaces the syllabus of the course with `syllabus` and reads it back. */
  write(token: string, courseId: string, syllabus: SyllabusInput): Promise<CourseSyllabusResult>;
};

const LOWER_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const EDITOR_SQL = "SELECT institution.course_rules_editor($1::uuid) AS role";
const READ_SQL = `SELECT relation, has_syllabus AS "hasSyllabus", summary,
  grading_note AS "gradingNote", outcomes, units, source, entered_by_role AS "enteredByRole",
  entered_at AS "enteredAt" FROM institution.read_course_syllabus($1::uuid)`;
const WRITE_SQL = "SELECT institution.set_course_syllabus($1::uuid, $2::jsonb) AS changed";

type Row = Readonly<Record<string, unknown>>;
type Tx = ActorTransaction;

const invalid = () => new Error("Invalid course syllabus response");

// An escaped NUL (22P05) or a lone surrogate (22P02) in a text: PostgreSQL refuses both in jsonb. The
// contract keeps them out; the write maps them to 422 should one get through.
const JSONB_TEXT_REFUSALS = new Set(["22P05", "22P02"]);

function refusalOf(
  error: unknown,
  writing: boolean,
): { status: "unauthorized" | "forbidden" | "not_found" | "invalid_input" } | undefined {
  const code = (error as { code?: unknown } | null)?.code;
  if (code === "ZD401") return { status: "unauthorized" };
  if (code === "ZD403") return { status: "forbidden" };
  if (code === "ZD404") return { status: "not_found" };
  if (code === "ZD422") return { status: "invalid_input" };
  if (writing && typeof code === "string" && JSONB_TEXT_REFUSALS.has(code)) {
    return { status: "invalid_input" };
  }
  return undefined;
}

const textOrNull = (value: unknown): string | null => {
  if (value === null) return null;
  if (typeof value === "string") return value;
  throw invalid();
};
const numberOrNull = (value: unknown): number | null => {
  if (value === null) return null;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  throw invalid();
};

function syllabusOf(row: Row): Syllabus | null {
  if (row.hasSyllabus === false) return null;
  const { outcomes, units, source, enteredByRole, enteredAt } = row;
  if (
    row.hasSyllabus !== true ||
    !Array.isArray(outcomes) ||
    !Array.isArray(units) ||
    (source !== "teacher" && source !== "isvu_public") ||
    (enteredByRole !== null && enteredByRole !== "holder" && enteredByRole !== "teacher") ||
    !(enteredAt instanceof Date)
  ) {
    throw invalid();
  }
  return {
    summary: textOrNull(row.summary),
    outcomes: outcomes.map((outcome) => {
      if (typeof outcome !== "string") throw invalid();
      return outcome;
    }),
    units: units.map((unit: unknown) => {
      const u = unit as Row | null;
      if (u === null || typeof u !== "object" || typeof u.title !== "string") throw invalid();
      return {
        title: u.title,
        week: numberOrNull(u.week),
        hours: numberOrNull(u.hours),
        description: textOrNull(u.description),
      };
    }),
    gradingNote: textOrNull(row.gradingNote),
    source,
    enteredByRole,
    enteredAt: enteredAt.toISOString(),
  };
}

/** The syllabus as the caller's relation reads it; `relation` is the one the route admits. */
async function read(tx: Tx, courseId: string, relation: "student" | "teacher") {
  const { rows } = await tx.query<Row>(READ_SQL, [courseId]);
  const row = rows.length === 1 ? rows[0] : undefined;
  if (row === undefined) throw invalid();
  // Another relation reads the same as no relation: the route admits one.
  if (row.relation !== relation) return { status: "not_found" as const };
  return { status: "read" as const, courseId, syllabus: syllabusOf(row) };
}

export function createCourseSyllabusPort(withActor: WithActor): CourseSyllabusPort {
  const run = async (
    token: string,
    courseId: string,
    writing: boolean,
    step: (tx: Tx) => Promise<CourseSyllabusResult>,
  ): Promise<CourseSyllabusResult> => {
    if (!LOWER_UUID.test(courseId)) return { status: "not_found" };
    try {
      return await withActor(token, step);
    } catch (error) {
      const refusal = refusalOf(error, writing);
      if (refusal !== undefined) return refusal;
      throw error;
    }
  };
  const gated = async (tx: Tx, courseId: string) => {
    const { rows } = await tx.query<Row>(EDITOR_SQL, [courseId]);
    const role = rows.length === 1 ? rows[0]?.role : undefined;
    if (role !== "holder" && role !== "teacher") throw invalid();
  };
  return {
    readAsStudent: (token, courseId) =>
      run(token, courseId, false, (tx) => read(tx, courseId, "student")),
    readAsTeacher: (token, courseId) =>
      run(token, courseId, false, async (tx) => {
        await gated(tx, courseId);
        return read(tx, courseId, "teacher");
      }),
    write: (token, courseId, syllabus) =>
      run(token, courseId, true, async (tx) => {
        const { rows } = await tx.query<Row>(WRITE_SQL, [courseId, JSON.stringify(syllabus)]);
        const changed = rows.length === 1 ? rows[0]?.changed : undefined;
        if (typeof changed !== "boolean") throw invalid();
        return read(tx, courseId, "teacher");
      }),
  };
}
