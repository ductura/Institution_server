// NF-N-OCJENA-SRV (Ductus#2064): the database port of the working grade of a graded work
// (20261222040000). Each call is one withActor transaction over RPCs of schema collaboration;
// the RPCs decide who may (a teacher of the work writes and reads the history, its student owner
// reads the published entries). The answer is a closed kind, never a database message or
// SQLSTATE: ZD401 is unauthenticated, ZD403 forbidden (one answer for "not yours", "not there"
// and "no relation", C-23), ZD409 conflict (not submitted, no published justification, history
// full), ZD422 invalid (not on the course scale, a change without a reason), anything else
// unavailable. A row of an unexpected shape is unavailable too. The grade is only ever the value
// the teacher sent: nothing here reads the rubric or the evidence, and no number is computed.
import type { ActorTransaction, WithActor } from "../index.ts";

export const WORK_GRADES = ["1", "2", "3", "4", "5", "pass", "fail"] as const;
export type WorkGradeValue = (typeof WORK_GRADES)[number];

export type WorkGradeInput = {
  readonly grade: WorkGradeValue;
  readonly reason: string | null;
  readonly publish: boolean;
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
};

export type StudentWorkGrade = {
  readonly official: false;
  readonly grade: StudentWorkGradeEntry | null;
  readonly history: readonly StudentWorkGradeEntry[];
};

export type WorkGradeRefusal =
  "unauthenticated" | "forbidden" | "conflict" | "invalid" | "unavailable";
type Result<T> = { readonly kind: "ok"; readonly value: T } | { readonly kind: WorkGradeRefusal };

const refusals = new Map<string, WorkGradeRefusal>([
  ["ZD401", "unauthenticated"],
  ["ZD403", "forbidden"],
  ["ZD409", "conflict"],
  ["ZD422", "invalid"],
]);

function refusal(error: unknown): WorkGradeRefusal {
  try {
    if (error && typeof error === "object" && "code" in error && typeof error.code === "string")
      return refusals.get(error.code) ?? "unavailable";
  } catch {
    // Error objects with inaccessible properties also fail closed.
  }
  return "unavailable";
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const HISTORY_MAX = 100;

/** Thrown inside the transaction for a row of an unexpected shape; rolls the call back. */
class Malformed extends Error {}

type Row = Record<string, unknown>;

function isGrade(value: unknown): value is WorkGradeValue {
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

function entryOf(row: Row): WorkGradeEntry {
  const { id, grade, previous, reason, published, justification, author, recorded } = row;
  if (
    !isId(id) ||
    !isGrade(grade) ||
    (previous !== null && !isGrade(previous)) ||
    !isReason(reason) ||
    typeof published !== "boolean" ||
    (published ? !isId(justification) : justification !== null) ||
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
  };
}

function studentEntryOf(row: Row): StudentWorkGradeEntry {
  const { id, grade, previous, reason, justification, published } = row;
  if (
    !isId(id) ||
    !isGrade(grade) ||
    (previous !== null && !isGrade(previous)) ||
    !isReason(reason) ||
    !isId(justification) ||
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

const TEACHER_COLUMNS =
  "id, grade, previous_grade AS previous, reason, published, assessment_publication_id AS justification, author_id AS author, recorded_at AS recorded";

async function readHistory(tx: ActorTransaction, documentId: string) {
  const { rows } = await tx.query<Row>(
    `SELECT ${TEACHER_COLUMNS} FROM collaboration.read_work_grade_history($1)`,
    [documentId],
  );
  return teacherGradeOf(rows.map(entryOf));
}

export function createWorkGrade(withActor: WithActor) {
  async function run<T>(
    token: string,
    action: (tx: ActorTransaction) => Promise<T>,
  ): Promise<Result<T>> {
    try {
      return { kind: "ok", value: await withActor(token, action) };
    } catch (error) {
      return { kind: error instanceof Malformed ? "unavailable" : refusal(error) };
    }
  }

  return {
    /** A teacher of the work: the grade and its whole history. */
    history(token: string, documentId: string) {
      return run(token, (tx) => readHistory(tx, documentId));
    },
    /** A teacher of the work sets (and may publish) the grade; answers the history after it. */
    put(token: string, documentId: string, input: WorkGradeInput) {
      return run(token, async (tx) => {
        const { rows } = await tx.query<Row>(
          "SELECT collaboration.put_work_grade($1, $2, $3, $4) AS created",
          [documentId, input.grade, input.reason, input.publish],
        );
        if (rows.length !== 1 || typeof rows[0]?.created !== "boolean") throw new Malformed();
        return readHistory(tx, documentId);
      });
    },
    /** The student owner: the published entries only, or none before the first publication. */
    read(token: string, documentId: string) {
      return run(token, async (tx): Promise<StudentWorkGrade> => {
        const { rows } = await tx.query<Row>(
          "SELECT id, grade, previous_grade AS previous, reason, assessment_publication_id AS justification, published_at AS published FROM collaboration.read_work_grade($1)",
          [documentId],
        );
        if (rows.length > HISTORY_MAX) throw new Malformed();
        const history = rows.map(studentEntryOf);
        return { official: false, grade: history.at(-1) ?? null, history };
      });
    },
  };
}
