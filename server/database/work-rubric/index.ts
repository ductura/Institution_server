// SRV-V17-RUBRIC-LEVEL (Ductus#2055, val 17): the database port of the teacher's marks of a level
// per criterion of an assignment's rubric (20261219270000). Each call is one withActor
// transaction over one RPC of schema collaboration; the RPCs decide who may (a teacher of the
// work, and only the author reads the rows). The answer is a closed status, never a database
// message or SQLSTATE: ZD401 is unauthenticated, ZD403 not_found (one answer for "not yours",
// "not there", "no relation" and "no such criterion in the latest rubric version", C-23), ZD422
// invalid, ZD409 conflict (the live submission is not the one the teacher was shown, ARH-C1),
// anything else unavailable. A row of an unexpected shape is unavailable too. Nothing
// here reads or writes the work, and no number is computed from a level.
// The work is first named by the reference of the request (../work-ref).
import type { ActorTransaction, WithActor } from "../index.ts";
import { resolveSubmissionRef, withWork } from "../work-ref/index.ts";

export {
  createWorkRubricAid,
  type WorkRubricAidEntry,
  type WorkRubricAidExample,
  type WorkRubricAidRefusal,
  type WorkRubricAidStore,
} from "./aid.ts";
export {
  createExerciseRubricPublication,
  type ExerciseRubricPublicationInput,
} from "./publication.ts";
export {
  AssessmentMalformed,
  createAssessmentPublication,
  readStudentAssessmentIn,
  type AssessmentDraftItem,
  type AssessmentPublicationInput,
  type AssessmentPublicationRecord,
  type AssessmentRefusal,
} from "./assessment.ts";
export { createCourseWorkGrades } from "./course-grades.ts";
export {
  createWorkGrade,
  readStudentGradeIn,
  WorkGradeMalformed,
  isGrade,
  pointsOf,
  type StudentWorkGrade,
  type TeacherWorkGrade,
  type WorkGradeInput,
  type WorkGradeRefusal,
  type WorkGradeValue,
  type WorkPointsValue,
} from "./grade.ts";

export type WorkRubricLevel = 0 | 1 | 2;

export type WorkRubricMark = {
  readonly criterionId: string;
  readonly level: WorkRubricLevel | null;
  readonly note: string | null;
};

export type WorkRubricMarks = {
  readonly rubricVersion: number;
  readonly marks: readonly WorkRubricMark[];
};

export type WorkRubricRefusal = {
  readonly status: "unauthenticated" | "not_found" | "conflict" | "invalid" | "unavailable";
};

export type WorkRubricStore = {
  list(
    token: string,
    documentId: string,
  ): Promise<({ readonly status: "ok" } & WorkRubricMarks) | WorkRubricRefusal>;
  save(
    token: string,
    documentId: string,
    criterionId: string,
    level: WorkRubricLevel | null,
    note: string | null,
    /** ARH-C1: the submission the teacher was shown; compared under the lock of the document; null: none. */
    expectedSubmissionId?: string | null,
    /** ARH-C1: the key of a request that may be repeated; only with expectedSubmissionId. */
    requestKey?: string,
  ): Promise<
    | {
        readonly status: "saved";
        readonly mark: WorkRubricMark;
        /** KONZ-NASTAVA-SRV: the author's level of the criterion just before, in the same transaction. */
        readonly previousLevel: WorkRubricLevel | null;
        /** ARH-C1: true when the key was already used for this content and nothing was saved. */
        readonly replayed: boolean;
      }
    | WorkRubricRefusal
  >;
};

const SQL = {
  list: "SELECT rubric_version AS version, criterion_id AS id, level, note FROM collaboration.list_work_rubric($1)",
  // KONZ-NASTAVA-SRV: two saves of the same author, work and criterion run one after the
  // other, so each reads the level the other left (the comment-delay lock, on-works.ts).
  lock: "SELECT pg_advisory_xact_lock(hashtextextended('work_rubric_level:' || app.current_user_id() || ':' || $1::text || ':' || $2::text, 0))",
  previous:
    "SELECT rubric_version AS version, criterion_id AS id, level, note FROM collaboration.list_work_rubric($1) WHERE criterion_id = $2",
  save: "SELECT rubric_version AS version, criterion_id AS id, level, note FROM collaboration.save_work_rubric_mark($1, $2, $3::smallint, $4)",
  saveForSubmission:
    "SELECT rubric_version AS version, criterion_id AS id, level, note FROM collaboration.save_work_rubric_mark_for_submission($1, $2::uuid, $3, $4::smallint, $5)",
  saveWithKey:
    "SELECT collaboration.save_work_rubric_mark_with_key($1, $2::uuid, $3::uuid, $4, $5::smallint, $6) AS written",
} as const;

const CRITERION_ID = /^[a-z0-9][a-z0-9_-]{0,31}$/u;

/** Thrown inside the transaction for a row of an unexpected shape. */
class Malformed extends Error {}

/** The code of a database error; a getter or Proxy that throws has none. */
function codeOf(thrown: unknown): unknown {
  try {
    return thrown && typeof thrown === "object" && "code" in thrown ? thrown.code : undefined;
  } catch {
    return undefined;
  }
}

function refusal(thrown: unknown): WorkRubricRefusal {
  const code = codeOf(thrown);
  if (code === "ZD401") return { status: "unauthenticated" };
  if (code === "ZD403") return { status: "not_found" };
  if (code === "ZD409") return { status: "conflict" };
  if (code === "ZD422") return { status: "invalid" };
  return { status: "unavailable" };
}

type Row = { version: number; mark: WorkRubricMark };

function toRow(row: Record<string, unknown>): Row {
  const { version, id: criterionId, level, note } = row;
  if (typeof version !== "number" || !Number.isInteger(version) || version < 0) {
    throw new Malformed();
  }
  if (typeof criterionId !== "string" || !CRITERION_ID.test(criterionId)) throw new Malformed();
  if (level !== null && level !== 0 && level !== 1 && level !== 2) throw new Malformed();
  if (note !== null && typeof note !== "string") throw new Malformed();
  return { version, mark: { criterionId, level, note } };
}

export function createWorkRubric(withActor: WithActor): WorkRubricStore {
  async function run<T>(
    token: string,
    documentId: string,
    fn: (tx: ActorTransaction, workId: string) => Promise<T>,
  ): Promise<T | WorkRubricRefusal> {
    try {
      return await withWork(withActor, token, documentId, (tx, { id }) => fn(tx, id));
    } catch (thrown) {
      return thrown instanceof Malformed ? { status: "unavailable" } : refusal(thrown);
    }
  }
  const rowsOf = async (tx: ActorTransaction, sql: string, params: unknown[]) =>
    (await tx.query<Record<string, unknown>>(sql, params)).rows;

  return {
    list: (token, documentId) =>
      run(token, documentId, async (tx, workId) => {
        const rows = (await rowsOf(tx, SQL.list, [workId])).map(toRow);
        const first = rows[0];
        if (first === undefined) throw new Malformed();
        if (rows.some((row) => row.version !== first.version)) throw new Malformed();
        const ids = rows.map((row) => row.mark.criterionId);
        if (new Set(ids).size !== ids.length) throw new Malformed();
        return {
          status: "ok" as const,
          rubricVersion: first.version,
          marks: rows.map((row) => row.mark),
        };
      }),
    save: (token, documentId, criterionId, level, note, expectedSubmissionId, requestKey) =>
      run(token, documentId, async (tx, workId) => {
        // The level before this save, for the action record: a first level is a grade given,
        // a later change or removal a grade changed (http/work-rubric).
        await tx.query(SQL.lock, [workId, criterionId]);
        const before = (await rowsOf(tx, SQL.previous, [workId, criterionId])).map(toRow);
        if (before.length > 1) throw new Malformed();
        const previousLevel = before[0]?.mark.level ?? null;
        if (requestKey !== undefined) {
          const kept = await rowsOf(tx, SQL.saveWithKey, [
            workId,
            requestKey,
            await resolveSubmissionRef(tx, workId, expectedSubmissionId ?? null),
            criterionId,
            level,
            note,
          ]);
          const written = kept[0]?.written;
          if (kept.length !== 1 || typeof written !== "boolean") throw new Malformed();
          if (written) {
            return {
              status: "saved" as const,
              mark: { criterionId, level, note },
              previousLevel,
              replayed: false,
            };
          }
          // A repeat answers with the mark stored now: another key may have changed it since.
          // The save has waited for the locks, so this statement sees the last committed one.
          const stored = (await rowsOf(tx, SQL.previous, [workId, criterionId])).map(toRow);
          // The criterion has left the rubric since: the same answer as a new save of it gives.
          if (stored.length === 0) return { status: "not_found" as const };
          if (stored.length !== 1) throw new Malformed();
          const { mark } = stored[0]!;
          if (mark.criterionId !== criterionId) throw new Malformed();
          return { status: "saved" as const, mark, previousLevel, replayed: true };
        }
        const rows =
          expectedSubmissionId === undefined
            ? await rowsOf(tx, SQL.save, [workId, criterionId, level, note])
            : await rowsOf(tx, SQL.saveForSubmission, [
                workId,
                await resolveSubmissionRef(tx, workId, expectedSubmissionId),
                criterionId,
                level,
                note,
              ]);
        if (rows.length !== 1) throw new Malformed();
        const { mark } = toRow(rows[0]!);
        if (mark.criterionId !== criterionId) throw new Malformed();
        return { status: "saved" as const, mark, previousLevel, replayed: false };
      }),
  };
}
