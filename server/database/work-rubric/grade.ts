// NF-N-OCJENA-SRV (Ductus#2064): the database port of the working grade of a graded work
// (20261222040000). Each call is one withActor transaction over RPCs of schema collaboration;
// the RPCs decide who may (a teacher of the work writes and reads the history, its student owner
// reads the published entries). The answer is a closed kind, never a database message or
// SQLSTATE: ZD401 is unauthenticated, ZD403 forbidden (one answer for "not yours", "not there"
// and "no relation", C-23), ZD409 conflict (not submitted, no published justification, history
// full), ZD428 the change of a published grade waits for a fresh second factor (OC-85), ZD422
// invalid (not on the course scale, a change without a reason), anything else unavailable. A row
// of an unexpected shape is unavailable too. The grade is only ever the value the teacher sent:
// nothing here reads the rubric or the evidence, and no number is computed.
// OCJ-BODOVI-SRV (20261222230000): next to the grade the teacher may write points, {value, max},
// each 0 to 1000 with at most one decimal; they are sent to the database as exact decimal text
// and read back from it the same way, never computed or summed here.
// The work is first named by the reference of the request (../work-ref).
import type { ActorTransaction, FreshSecondFactorRefusal, WithActor } from "../index.ts";
import { resolveSubmissionRef, withWork } from "../work-ref/index.ts";

export const WORK_GRADES = ["1", "2", "3", "4", "5", "pass", "fail"] as const;
export type WorkGradeValue = (typeof WORK_GRADES)[number];

export const WORK_POINTS_MAX = 1000;

/** Points the teacher wrote: value of max, never computed. */
export type WorkPointsValue = { readonly value: number; readonly max: number };

export type WorkGradeInput = {
  readonly grade: WorkGradeValue;
  readonly reason: string | null;
  readonly publish: boolean;
  /** The points, null for none; undefined keeps the points of the latest entry. */
  readonly points?: WorkPointsValue | null;
  /** ARH-C1: the submission the teacher was shown (null: none); compared under the lock of the document. */
  readonly expectedSubmissionId?: string | null;
  /** ARH-C1: the key of the request, lowercase; a repeated one writes no second entry. */
  readonly requestKey?: string;
  /** OC-7: the rubric version the teacher was shown; another one than the one in force is a conflict. */
  readonly rubricVersion?: number;
};

export type WorkGradeEntry = {
  readonly id: string;
  readonly grade: WorkGradeValue;
  readonly previousGrade: WorkGradeValue | null;
  readonly reason: string | null;
  readonly published: boolean;
  readonly justificationId: string | null;
  readonly authorId: string;
  readonly recordedAt: string;
  readonly points: WorkPointsValue | null;
  readonly previousPoints: WorkPointsValue | null;
  /** OC-7: the rubric version the grade was given by; 0 is the built-in criteria, null not recorded. */
  readonly rubricVersion: number | null;
  /** The rubric version of the justification the entry was published with; null for a draft. */
  readonly justificationRubricVersion: number | null;
};

/** The teacher's view; official is always false: the official grade is entered in ISVU. */
export type TeacherWorkGrade = {
  readonly official: false;
  readonly current: WorkGradeEntry | null;
  readonly shown: WorkGradeEntry | null;
  readonly history: readonly WorkGradeEntry[];
};

export type StudentWorkGradeEntry = {
  readonly id: string;
  readonly grade: WorkGradeValue;
  readonly previousGrade: WorkGradeValue | null;
  readonly reason: string | null;
  readonly justificationId: string;
  readonly publishedAt: string;
  readonly points: WorkPointsValue | null;
  readonly previousPoints: WorkPointsValue | null;
  /** OC-7: the rubric version the grade was given by; 0 is the built-in criteria, null not recorded. */
  readonly rubricVersion: number | null;
  readonly justificationRubricVersion: number;
};

export type StudentWorkGrade = {
  readonly official: false;
  readonly grade: StudentWorkGradeEntry | null;
  readonly history: readonly StudentWorkGradeEntry[];
};

export type WorkGradeRefusal =
  | "unauthenticated"
  | "forbidden"
  | "conflict"
  | "invalid"
  | "unavailable"
  | FreshSecondFactorRefusal;
type Result<T> = { readonly kind: "ok"; readonly value: T } | { readonly kind: WorkGradeRefusal };

const refusals = new Map<string, WorkGradeRefusal>([
  ["ZD401", "unauthenticated"],
  ["ZD403", "forbidden"],
  ["ZD409", "conflict"],
  ["ZD422", "invalid"],
]);

// OC-85: the change of a published grade waits for a fresh second factor; the message is the reason.
const confirmations: readonly FreshSecondFactorRefusal[] = [
  "second_factor_required",
  "second_factor_enrolment_required",
];
function confirmation(error: object): WorkGradeRefusal {
  const message = "message" in error ? error.message : undefined;
  return confirmations.find((reason) => reason === message) ?? "unavailable";
}

function refusal(error: unknown): WorkGradeRefusal {
  try {
    if (error && typeof error === "object" && "code" in error && typeof error.code === "string") {
      if (error.code === "ZD428") return confirmation(error);
      return refusals.get(error.code) ?? "unavailable";
    }
  } catch {
    // Error objects with inaccessible properties also fail closed.
  }
  return "unavailable";
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const HISTORY_MAX = 100;

/** Thrown inside the transaction for a row of an unexpected shape; rolls the call back. */
class Malformed extends Error {}
export { Malformed as WorkGradeMalformed };

type Row = Record<string, unknown>;

export function isGrade(value: unknown): value is WorkGradeValue {
  return typeof value === "string" && (WORK_GRADES as readonly string[]).includes(value);
}

function isReason(value: unknown): value is string | null {
  return (
    value === null ||
    (typeof value === "string" && value.length > 0 && Array.from(value).length <= 2000)
  );
}

function isId(value: unknown): value is string {
  return typeof value === "string" && UUID.test(value);
}

function isVersion(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

/** The database's numeric(5,1) as text: 0 to 1000 with at most one decimal. */
const DECIMAL = /^(?:0|[1-9]\d{0,3})(?:\.\d)?$/u;

function tenthsOf(value: unknown): number | null {
  if (typeof value !== "string" || !DECIMAL.test(value)) return null;
  const [whole = "", fraction = "0"] = value.split(".");
  const tenths = Number(whole) * 10 + Number(fraction);
  return tenths <= WORK_POINTS_MAX * 10 ? tenths : null;
}

/** Two numeric columns as points: both null for none; anything else malformed. */
export function pointsOf(value: unknown, max: unknown): WorkPointsValue | null {
  if (value === null && max === null) return null;
  const v = tenthsOf(value);
  const m = tenthsOf(max);
  if (v === null || m === null || m === 0 || v > m) throw new Malformed();
  return { value: v / 10, max: m / 10 };
}

/** Points as exact decimal text for the database, or null when not 0 to 1000 in tenths. */
export function pointsText(points: WorkPointsValue): { value: string; max: string } | null {
  const tenths = (x: number) => {
    if (!Number.isFinite(x) || x < 0 || x > WORK_POINTS_MAX) return null;
    const scaled = Math.round(x * 10);
    return Math.abs(scaled - x * 10) < 1e-6 ? scaled : null;
  };
  const v = tenths(points.value);
  const m = tenths(points.max);
  if (v === null || m === null || m === 0 || v > m) return null;
  const text = (n: number) => `${Math.trunc(n / 10)}.${n % 10}`;
  return { value: text(v), max: text(m) };
}

function entryOf(row: Row): WorkGradeEntry {
  const { id, grade, previous, reason, published, justification, author, recorded } = row;
  const { rubricVersion, justificationVersion } = row;
  if (
    !isId(id) ||
    !isGrade(grade) ||
    (previous !== null && !isGrade(previous)) ||
    !isReason(reason) ||
    typeof published !== "boolean" ||
    (published
      ? !isId(justification) || !isVersion(justificationVersion)
      : justification !== null || justificationVersion !== null) ||
    (rubricVersion !== null && !isVersion(rubricVersion)) ||
    !isId(author) ||
    !(recorded instanceof Date)
  ) {
    throw new Malformed();
  }
  return {
    id,
    grade,
    previousGrade: previous,
    reason,
    published,
    justificationId: published ? (justification as string) : null,
    authorId: author,
    recordedAt: recorded.toISOString(),
    points: pointsOf(row.points, row.maxPoints),
    previousPoints: pointsOf(row.previousPoints, row.previousMaxPoints),
    rubricVersion,
    justificationRubricVersion: published ? (justificationVersion as number) : null,
  };
}

function studentEntryOf(row: Row): StudentWorkGradeEntry {
  const { id, grade, previous, reason, justification, published } = row;
  const { rubricVersion, justificationVersion } = row;
  if (
    !isId(id) ||
    !isGrade(grade) ||
    (previous !== null && !isGrade(previous)) ||
    !isReason(reason) ||
    !isId(justification) ||
    !isVersion(justificationVersion) ||
    (rubricVersion !== null && !isVersion(rubricVersion)) ||
    !(published instanceof Date)
  ) {
    throw new Malformed();
  }
  return {
    id,
    grade,
    previousGrade: previous,
    reason,
    justificationId: justification,
    publishedAt: published.toISOString(),
    points: pointsOf(row.points, row.maxPoints),
    previousPoints: pointsOf(row.previousPoints, row.previousMaxPoints),
    rubricVersion,
    justificationRubricVersion: justificationVersion,
  };
}

/** The teacher's view of the rows in chain order: the latest, the latest published, all. */
export function teacherGradeOf(history: readonly WorkGradeEntry[]): TeacherWorkGrade {
  if (history.length > HISTORY_MAX) throw new Malformed();
  return {
    official: false,
    current: history.at(-1) ?? null,
    shown: history.findLast(({ published }) => published) ?? null,
    history,
  };
}

// numeric as text, so the exact decimal reaches pointsOf whatever the driver's type parsers.
const POINT_COLUMNS =
  'points::text AS points, max_points::text AS "maxPoints", previous_points::text AS "previousPoints", previous_max_points::text AS "previousMaxPoints"';
const VERSION_COLUMNS =
  'rubric_version AS "rubricVersion", justification_rubric_version AS "justificationVersion"';
const TEACHER_COLUMNS = `id, grade, previous_grade AS previous, reason, published, assessment_publication_id AS justification, author_id AS author, recorded_at AS recorded, ${POINT_COLUMNS}, ${VERSION_COLUMNS}`;

async function readHistory(tx: ActorTransaction, documentId: string) {
  const { rows } = await tx.query<Row>(
    `SELECT ${TEACHER_COLUMNS} FROM collaboration.read_work_grade_history($1)`,
    [documentId],
  );
  return teacherGradeOf(rows.map(entryOf));
}

/** The student owner's read within the caller's transaction; also for the grade record (OC-83). */
export async function readStudentGradeIn(
  tx: ActorTransaction,
  workId: string,
): Promise<StudentWorkGrade> {
  const { rows } = await tx.query<Row>(
    `SELECT id, grade, previous_grade AS previous, reason, assessment_publication_id AS justification, published_at AS published, ${POINT_COLUMNS}, ${VERSION_COLUMNS} FROM collaboration.read_work_grade($1)`,
    [workId],
  );
  if (rows.length > HISTORY_MAX) throw new Malformed();
  const history = rows.map(studentEntryOf);
  return { official: false, grade: history.at(-1) ?? null, history };
}

export function createWorkGrade(withActor: WithActor) {
  async function run<T>(
    token: string,
    documentId: string,
    action: (tx: ActorTransaction, workId: string) => Promise<T>,
  ): Promise<Result<T>> {
    try {
      return {
        kind: "ok",
        value: await withWork(withActor, token, documentId, (tx, { id }) => action(tx, id)),
      };
    } catch (error) {
      return { kind: error instanceof Malformed ? "unavailable" : refusal(error) };
    }
  }

  return {
    /** A teacher of the work: the grade and its whole history. */
    history(token: string, documentId: string) {
      return run(token, documentId, (tx, workId) => readHistory(tx, workId));
    },
    /** A teacher of the work sets (and may publish) the grade; answers the history after it. */
    put(
      token: string,
      documentId: string,
      input: WorkGradeInput,
    ): Promise<Result<TeacherWorkGrade>> {
      // Points that are not 0 to 1000 in tenths never reach the database.
      const points =
        input.points === undefined || input.points === null
          ? input.points
          : pointsText(input.points);
      if (points === null && input.points !== null && input.points !== undefined) {
        return Promise.resolve({ kind: "invalid" });
      }
      return run(token, documentId, async (tx, workId) => {
        const expected =
          input.expectedSubmissionId === undefined
            ? undefined
            : await resolveSubmissionRef(tx, workId, input.expectedSubmissionId);
        const { rows } =
          // OC-7: the rubric version the teacher was shown. A teacher shown no submission is
          // compared without the key, as below.
          input.rubricVersion !== undefined
            ? await tx.query<Row>(
                "SELECT collaboration.put_work_grade_for_rubric($1, $2::integer, $3, $4::uuid, $5::uuid, $6, $7, $8, $9, $10::numeric, $11::numeric) AS created",
                [
                  workId,
                  input.rubricVersion,
                  expected !== undefined,
                  expected ?? null,
                  expected === null ? null : (input.requestKey ?? null),
                  input.grade,
                  input.reason,
                  input.publish,
                  points === undefined,
                  points?.value ?? null,
                  points?.max ?? null,
                ],
              )
            : // A key without a submission compares none, so a teacher shown none (null) is compared
              // first, without the key: that answer is always a conflict and leaves the key free.
              input.requestKey !== undefined && expected !== null
              ? await tx.query<Row>(
                  "SELECT collaboration.put_work_grade_with_key($1, $2::uuid, $3::uuid, $4, $5, $6, $7, $8::numeric, $9::numeric) AS created",
                  [
                    workId,
                    input.requestKey,
                    expected ?? null,
                    input.grade,
                    input.reason,
                    input.publish,
                    points === undefined,
                    points?.value ?? null,
                    points?.max ?? null,
                  ],
                )
              : expected !== undefined
                ? await tx.query<Row>(
                    "SELECT collaboration.put_work_grade_for_submission($1, $2::uuid, $3, $4, $5, $6, $7::numeric, $8::numeric) AS created",
                    [
                      workId,
                      expected,
                      input.grade,
                      input.reason,
                      input.publish,
                      points === undefined,
                      points?.value ?? null,
                      points?.max ?? null,
                    ],
                  )
                : points === undefined
                  ? await tx.query<Row>(
                      "SELECT collaboration.put_work_grade($1, $2, $3, $4) AS created",
                      [workId, input.grade, input.reason, input.publish],
                    )
                  : await tx.query<Row>(
                      "SELECT collaboration.put_work_grade($1, $2, $3, $4, $5::numeric, $6::numeric) AS created",
                      [
                        workId,
                        input.grade,
                        input.reason,
                        input.publish,
                        points?.value ?? null,
                        points?.max ?? null,
                      ],
                    );
        if (rows.length !== 1 || typeof rows[0]?.created !== "boolean") throw new Malformed();
        return readHistory(tx, workId);
      });
    },
    /** The student owner: the published entries only, or none before the first publication. */
    read(token: string, documentId: string) {
      return run(token, documentId, readStudentGradeIn);
    },
  };
}
