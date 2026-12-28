// STUDIO-07-SRV (Ductura Studio 60, functions 11, 12 and 19): the database port of the teacher's
// own aids on a criterion of a work, the passages linked to it and the reasoned examples kept
// beside it (20261224020000). Each call is one withActor transaction over RPCs of schema
// collaboration; the RPCs decide who may (a teacher of the work, and only the author reads the
// rows). The answer is a closed status, never a database message or SQLSTATE: ZD401 is
// unauthenticated, ZD403 not_found (one answer for "not yours", "not there", "no relation" and
// "no such criterion in the latest rubric version", C-23), ZD409 conflict (another submission
// or rubric version than the shown one, ARH-C1 and OC-50), ZD422 invalid, anything else unavailable. A row of an unexpected
// shape is unavailable too. Nothing here reads or writes the work, and no number is computed from
// an aid.
// The work is first named by the reference of the request (../work-ref).
import type { ActorTransaction, WithActor } from "../index.ts";
import { holdShownSubmission } from "../shown-submission/index.ts";
import { withWork } from "../work-ref/index.ts";

export type WorkRubricAidExample = {
  readonly kind: "good" | "problem";
  readonly title: string;
  readonly text: string;
  readonly why: string;
};

export type WorkRubricAidEntry = {
  readonly criterionId: string;
  readonly passages: readonly string[];
  readonly examples: readonly WorkRubricAidExample[];
};

export type WorkRubricAidRefusal = {
  readonly status: "unauthenticated" | "not_found" | "conflict" | "invalid" | "unavailable";
};

export type WorkRubricAidStore = {
  list(
    token: string,
    documentId: string,
  ): Promise<
    | {
        readonly status: "ok";
        readonly rubricVersion: number;
        readonly criteria: readonly WorkRubricAidEntry[];
      }
    | WorkRubricAidRefusal
  >;
  /** Replaces the passages or the examples of one criterion; the other list stays. */
  save(
    token: string,
    documentId: string,
    criterionId: string,
    change:
      | { readonly kind: "passages"; readonly list: readonly string[] }
      | { readonly kind: "examples"; readonly list: readonly WorkRubricAidExample[] },
    /** ARH-C1: the submission the teacher was shown (null: none), if given. */
    expectedSubmissionId?: string | null,
    expectedRubricVersion?: number,
  ): Promise<{ readonly status: "saved"; readonly aid: WorkRubricAidEntry } | WorkRubricAidRefusal>;
};

const SQL = {
  list: "SELECT rubric_version AS version, criterion_id AS id, passages, examples FROM collaboration.list_work_rubric_aid($1)",
  save: "SELECT rubric_version AS version, criterion_id AS id, passages, examples FROM collaboration.save_work_rubric_aid($1, $2, $3, $4::jsonb)",
} as const;

const CRITERION_ID = /^[a-z0-9][a-z0-9_-]{0,31}$/u;
const PASSAGE_ID = /^[A-Za-z0-9_.:-]{1,128}$/u;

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

function refusal(thrown: unknown): WorkRubricAidRefusal {
  const code = codeOf(thrown);
  if (code === "ZD401") return { status: "unauthenticated" };
  if (code === "ZD403") return { status: "not_found" };
  if (code === "ZD409") return { status: "conflict" };
  if (code === "ZD422") return { status: "invalid" };
  return { status: "unavailable" };
}

function toExample(value: unknown): WorkRubricAidExample {
  if (typeof value !== "object" || value === null) throw new Malformed();
  const { kind, title, text, why } = value as Record<string, unknown>;
  if (kind !== "good" && kind !== "problem") throw new Malformed();
  if (typeof title !== "string" || typeof text !== "string" || typeof why !== "string") {
    throw new Malformed();
  }
  return { kind, title, text, why };
}

type Row = { version: number; entry: WorkRubricAidEntry };

function toRow(row: Record<string, unknown>): Row {
  const { version, id: criterionId, passages, examples } = row;
  if (typeof version !== "number" || !Number.isInteger(version) || version < 0) {
    throw new Malformed();
  }
  if (typeof criterionId !== "string" || !CRITERION_ID.test(criterionId)) throw new Malformed();
  if (!Array.isArray(passages) || !Array.isArray(examples)) throw new Malformed();
  const ids = (passages as unknown[]).map((id) => {
    if (typeof id !== "string" || !PASSAGE_ID.test(id)) throw new Malformed();
    return id;
  });
  return {
    version,
    entry: { criterionId, passages: ids, examples: (examples as unknown[]).map(toExample) },
  };
}

export function createWorkRubricAid(withActor: WithActor): WorkRubricAidStore {
  async function run<T>(
    token: string,
    documentId: string,
    fn: (tx: ActorTransaction, workId: string) => Promise<T>,
  ): Promise<T | WorkRubricAidRefusal> {
    try {
      return await withWork(withActor, token, documentId, (tx, { id }) => fn(tx, id));
    } catch (thrown) {
      return thrown instanceof Malformed ? { status: "unavailable" } : refusal(thrown);
    }
  }
  const rowsOf = async (tx: ActorTransaction, sql: string, params: unknown[]) =>
    (await tx.query<Record<string, unknown>>(sql, params)).rows;

  const readAids = async (tx: ActorTransaction, workId: string) => {
    const rows = (await rowsOf(tx, SQL.list, [workId])).map(toRow);
    const first = rows[0];
    if (first === undefined) throw new Malformed();
    if (rows.some((row) => row.version !== first.version)) throw new Malformed();
    const ids = rows.map((row) => row.entry.criterionId);
    if (new Set(ids).size !== ids.length) throw new Malformed();
    return {
      status: "ok" as const,
      rubricVersion: first.version,
      criteria: rows.map((row) => row.entry),
    };
  };

  return {
    list: (token, documentId) => run(token, documentId, readAids),
    save: (token, documentId, criterionId, change, expectedSubmissionId, expectedRubricVersion) =>
      run(token, documentId, async (tx, workId) => {
        await holdShownSubmission(tx, workId, expectedSubmissionId);
        // OC-50: hold_shown_submission holds the assignment until commit. Publishing a rubric
        // needs FOR UPDATE on that same row. Read in a fresh statement after any wait.
        if (expectedRubricVersion !== undefined) {
          if (expectedSubmissionId === undefined || change.kind !== "passages")
            return { status: "invalid" as const };
          const current = await readAids(tx, workId);
          if (current.rubricVersion !== expectedRubricVersion)
            return { status: "conflict" as const };
        }
        const rows = await rowsOf(tx, SQL.save, [
          workId,
          criterionId,
          change.kind,
          JSON.stringify(change.list),
        ]);
        if (rows.length !== 1) throw new Malformed();
        const { entry } = toRow(rows[0]!);
        if (entry.criterionId !== criterionId) throw new Malformed();
        return { status: "saved" as const, aid: entry };
      }),
  };
}
