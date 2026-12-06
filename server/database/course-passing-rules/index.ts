// KOL-SRV-PRAVILA (Ductus#2064 c.7464877770; Daniel 6 Dec 2026, "Stranica kolegija"): migration
// 20261221730000. The teacher reads and enters how a course is passed, the rules of the course page
// (KOL-SRV-MODEL, ../course-page).
//
// The database decides who may (C-23): institution.course_rules_editor and
// institution.set_course_passing_rules let only the open holder or a member of the teaching team
// of the course through, within the caller's institution. The rules are read back through
// institution.course_page in the same transaction, so the teacher reads exactly what the student
// does. Refusals are outcomes, never thrown: ZD401 unauthorized, ZD403 forbidden, ZD404 not_found,
// ZD422 invalid_input. Any other error, and an answer that is not what the database promises, is
// thrown.
import {
  type ActorTransaction,
  COURSE_PAGE_SQL,
  type PassingRules,
  passingRulesOf,
  type WithActor,
} from "../index.ts";

export type PassingRulesInput = {
  readonly elements: readonly {
    readonly name: string | null;
    readonly points: number | null;
    readonly sharePercent: number | null;
    readonly threshold: number | null;
    readonly thresholdUnit: "points" | "percent" | null;
    readonly week: number | null;
    readonly date: string | null;
  }[];
  readonly passThreshold: number | null;
  readonly passThresholdUnit: "points" | "percent" | null;
  readonly signatureCondition: string | null;
  readonly examCondition: string | null;
  readonly partialValidity: string | null;
  readonly gradeScale: readonly { readonly grade: string; readonly minPoints: number | null }[];
};

export type CoursePassingRulesResult =
  | {
      readonly status: "read";
      readonly courseId: string;
      readonly passingRules: PassingRules | null;
    }
  | { readonly status: "unauthorized" | "forbidden" | "not_found" | "invalid_input" };

export type CoursePassingRulesPort = {
  /** The rules of a course the caller holds or teaches, or null while it has none. */
  read(token: string, courseId: string): Promise<CoursePassingRulesResult>;
  /** Replaces the rules of the course with `rules` and reads them back. */
  write(
    token: string,
    courseId: string,
    rules: PassingRulesInput,
  ): Promise<CoursePassingRulesResult>;
};

const LOWER_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const EDITOR_SQL = "SELECT institution.course_rules_editor($1::uuid) AS role";
const WRITE_SQL = "SELECT institution.set_course_passing_rules($1::uuid, $2::jsonb) AS changed";

type Row = Readonly<Record<string, unknown>>;
type Tx = ActorTransaction;

const invalid = () => new Error("Invalid course passing rules response");

// An escaped NUL (22P05) or a lone surrogate (22P02) in a text of the rules: PostgreSQL refuses
// both in jsonb. The contract keeps them out; the write maps them to 422 should one get through.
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

/** The rules as the teacher reads them; the page's relation must be the teacher's. */
async function rulesOf(tx: Tx, courseId: string): Promise<CoursePassingRulesResult> {
  const { rows } = await tx.query<Row>(COURSE_PAGE_SQL, [courseId]);
  const row = rows.length === 1 ? rows[0] : undefined;
  if (row === undefined || row.relation !== "teacher" || row.courseId !== courseId) throw invalid();
  return { status: "read", courseId, passingRules: passingRulesOf(row) };
}

export function createCoursePassingRulesPort(withActor: WithActor): CoursePassingRulesPort {
  const run = async (
    token: string,
    courseId: string,
    writing: boolean,
    step: (tx: Tx) => Promise<void>,
  ) => {
    if (!LOWER_UUID.test(courseId)) return { status: "not_found" as const };
    try {
      return await withActor(token, async (tx) => {
        await step(tx);
        return rulesOf(tx, courseId);
      });
    } catch (error) {
      const refusal = refusalOf(error, writing);
      if (refusal !== undefined) return refusal;
      throw error;
    }
  };
  return {
    read: (token, courseId) =>
      run(token, courseId, false, async (tx) => {
        const { rows } = await tx.query<Row>(EDITOR_SQL, [courseId]);
        const role = rows.length === 1 ? rows[0]?.role : undefined;
        if (role !== "holder" && role !== "teacher") throw invalid();
      }),
    write: (token, courseId, rules) =>
      run(token, courseId, true, async (tx) => {
        const { rows } = await tx.query<Row>(WRITE_SQL, [courseId, JSON.stringify(rules)]);
        const changed = rows.length === 1 ? rows[0]?.changed : undefined;
        if (typeof changed !== "boolean") throw invalid();
      }),
  };
}
