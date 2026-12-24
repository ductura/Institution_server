// NF-N-SKUPNO-SRV (Ductus#2064): the teacher of an assignment returns several submitted works of
// it for revision with the same comment and due date. No new database object: each work goes
// through app.return_work_for_revision, as work.return-for-revision.post, and gets a return
// record of its own. The whole request is one transaction:
//
//   1. requireWorksOf: app.teacher_work_get names the assignment and the state of each work for a
//      teacher of the course, and collaboration.list_comment_drafts refuses (ZD403) anybody who is
//      not the teacher of the work by collaboration.actor_role, within the boundary of a seminar
//      group (F4S-PRISTUP, 20261221010000); a work of another assignment, unknown, or of another
//      teacher is not_found and nothing is written;
//   2. lock works in document order and answer in selection order. A guarded batch is rolled
//      back on any changed selection, including a submission that appeared or disappeared.
//      Null means the teacher saw no submission and must never trigger a return.
// The work is first named by the reference of the request (../work-ref).
import type { ActorTransaction, WithActor } from "../index.ts";
import { resolveSubmissionRef, shownSubmissionIds, withWorks } from "../work-ref/index.ts";

import type { WorkReturn } from "./index.ts";

/** The most works of one request. */
export const RETURNS_FOR_REVISION_LIMIT = 200;

export type WorkReturnItem =
  | { readonly documentId: string; readonly outcome: "returned"; readonly return: WorkReturn }
  | { readonly documentId: string; readonly outcome: "skipped"; readonly reason: "not_submitted" };

export type WorkReturnsResult =
  | { readonly status: "returned"; readonly items: readonly WorkReturnItem[] }
  | { readonly status: "unauthorized" | "invalid" | "not_found" | "conflict" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const WORK_SQL =
  'SELECT assignment_id::text AS "assignmentId", state FROM app.teacher_work_get($1)';
// The relation probe: raises ZD403 unless the caller is the teacher of the work (actor_role).
const TEACHER_SQL = "SELECT count(*)::int AS drafts FROM collaboration.list_comment_drafts($1)";
const RETURN_SQL = `SELECT outcome, return_id AS id, attempt, comment, revision_due_at AS "revisionDueAt",
        returned_at AS "returnedAt"
   FROM app.return_work_for_revision($1, $2, $3)`;
const GUARDED_RETURN_SQL = `SELECT outcome, return_id AS id, attempt, comment, revision_due_at AS "revisionDueAt",
        returned_at AS "returnedAt"
   FROM app.return_work_for_revision($1, $2, $3, $4)`;
const SUBMISSIONS_SQL = `SELECT document_id AS "documentId", submission_id AS "submissionId", revision::text
   FROM app.assignment_submission_ids($1::uuid) WHERE document_id = ANY($2::text[])`;

type SubmissionRow = { documentId: string; submissionId: string | null; revision: string | null };
type SubmissionSelection =
  | {
      status: "ready";
      items: { documentId: string; submissionId: string | null; revision: number | null }[];
    }
  | { status: "unauthorized" | "not_found" | "conflict" | "invalid" };

class ChangedSelection extends Error {}

type Row = {
  outcome: string;
  id: string | null;
  attempt: number | null;
  comment: string | null;
  revisionDueAt: Date | null;
  returnedAt: Date | null;
};

/** Thrown inside the transaction to roll the whole request back with this answer. */
export class WorkBatchRefused extends Error {
  readonly status: "unauthorized" | "invalid" | "not_found";
  constructor(status: "unauthorized" | "invalid" | "not_found") {
    super(status);
    this.status = status;
  }
}

export function codeOf(thrown: unknown): unknown {
  try {
    return thrown && typeof thrown === "object" && "code" in thrown ? thrown.code : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Every work is of the assignment and the caller is its teacher, or the request is refused
 * (ZD403 from the probe, or not_found). Answers the state of each work as teacher_work_get reads
 * it (nije_predano: never submitted, or the submission withdrawn).
 */
export async function requireWorksOf(
  tx: ActorTransaction,
  assignmentId: string,
  documentIds: readonly string[],
): Promise<Map<string, string>> {
  const states = new Map<string, string>();
  for (const documentId of documentIds) {
    const { rows } = await tx.query<{ assignmentId: unknown; state: unknown }>(WORK_SQL, [
      documentId,
    ]);
    const row = rows[0];
    if (rows.length !== 1 || row?.assignmentId !== assignmentId) {
      throw new WorkBatchRefused("not_found");
    }
    if (typeof row.state !== "string") throw new Error("A work without its state");
    await tx.query(TEACHER_SQL, [documentId]);
    states.set(documentId, row.state);
  }
  return states;
}

/** The ids are 1 to limit distinct, and the assignment a lowercase UUID. */
export function validBatch(assignmentId: string, ids: readonly string[], limit: number): boolean {
  return (
    UUID.test(assignmentId) &&
    ids.length >= 1 &&
    ids.length <= limit &&
    ids.every((id) => typeof id === "string" && id.length > 0) &&
    new Set(ids).size === ids.length
  );
}

function returnOf(row: Row): WorkReturn {
  if (row.id === null || row.attempt === null || row.comment === null || row.returnedAt === null) {
    throw new Error("A return without its fields");
  }
  return {
    id: row.id,
    round: row.attempt,
    comment: row.comment,
    revisionDueAt: row.revisionDueAt?.toISOString() ?? null,
    returnedAt: row.returnedAt.toISOString(),
  };
}

export function createReturnsForRevision(withActor: WithActor) {
  return {
    /** One snapshot of the selected works. Missing or ambiguous rows refuse the whole read. */
    async readSubmissions(
      token: string,
      assignmentId: string,
      documentIds: readonly string[],
    ): Promise<SubmissionSelection> {
      if (!validBatch(assignmentId, documentIds, RETURNS_FOR_REVISION_LIMIT)) {
        return { status: "invalid" };
      }
      try {
        const { rows, works, shown } = await withWorks(
          withActor,
          token,
          documentIds,
          async (tx, found) => {
            const ids = found.map((work) => work.id);
            const read = await tx.query<SubmissionRow>(SUBMISSIONS_SQL, [assignmentId, ids]);
            const submitted = read.rows.flatMap((row) => row.submissionId ?? []);
            const shown = await shownSubmissionIds(tx, assignmentId, submitted);
            return { rows: read.rows, works: found, shown };
          },
        );
        const byId = new Map(rows.map((row) => [row.documentId, row]));
        if (
          rows.length !== works.length ||
          byId.size !== works.length ||
          works.some((work) => !byId.has(work.id))
        )
          return { status: "not_found" };
        const items = works.map(({ id, shownId: documentId }) => {
          const { submissionId, revision } = byId.get(id)!;
          if ((submissionId === null) !== (revision === null)) throw new ChangedSelection();
          const shownSubmissionId = submissionId === null ? null : shown.get(submissionId);
          if (shownSubmissionId === undefined) throw new ChangedSelection();
          return {
            documentId,
            submissionId: shownSubmissionId,
            revision: revision === null ? null : Number(revision),
          };
        });
        return { status: "ready", items };
      } catch (error) {
        const code = codeOf(error);
        if (code === "ZD401") return { status: "unauthorized" };
        if (code === "ZD403" || code === "ZD404") return { status: "not_found" };
        if (error instanceof ChangedSelection || code === "ZD409") return { status: "conflict" };
        throw error;
      }
    },
    /** The teacher of the assignment returns each of the named works for revision. */
    async returnWorks(
      token: string,
      assignmentId: string,
      documentIds: readonly string[],
      comment: string,
      revisionDueAt: string | undefined,
      expectedSubmissionIds?: readonly (string | null)[],
    ): Promise<WorkReturnsResult> {
      if (!validBatch(assignmentId, documentIds, RETURNS_FOR_REVISION_LIMIT)) {
        return { status: "not_found" };
      }
      if (
        expectedSubmissionIds !== undefined &&
        (expectedSubmissionIds.length !== documentIds.length ||
          documentIds.some((_, i) => {
            const id = expectedSubmissionIds[i];
            return id !== null && (typeof id !== "string" || !UUID.test(id));
          }))
      ) {
        return { status: "invalid" };
      }
      try {
        const items = await withWorks(withActor, token, documentIds, async (tx, works) => {
          const ids: string[] = works.map(({ id }) => id);
          const positions = new Map(ids.map((id, i) => [id, i]));
          // Two references of one work would return it twice.
          if (positions.size !== ids.length) throw new WorkBatchRefused("not_found");
          const ordered = [...ids].sort();
          const states = await requireWorksOf(tx, assignmentId, ordered);
          if (expectedSubmissionIds !== undefined) {
            // At READ COMMITTED, individual membership probes can see different
            // snapshots. Check every skipped work together before the first write.
            const skipped = ids.filter((_, i) => expectedSubmissionIds[i] === null);
            if (skipped.length > 0) {
              const { rows } = await tx.query<SubmissionRow>(SUBMISSIONS_SQL, [
                assignmentId,
                skipped,
              ]);
              const unseen = new Set(skipped);
              for (const row of rows) {
                if (
                  !unseen.delete(row.documentId) ||
                  row.submissionId !== null ||
                  row.revision !== null
                )
                  throw new ChangedSelection();
              }
              if (unseen.size !== 0) throw new ChangedSelection();
            }
            // Submitted works must still match their expected ID under the RPC's locks.
            for (const [i, id] of ids.entries()) {
              if (expectedSubmissionIds[i] !== null && states.get(id) === "nije_predano")
                throw new ChangedSelection();
            }
          }
          const out: WorkReturnItem[] = [];
          for (const id of ordered) {
            const i = positions.get(id)!;
            const documentId = works[i]!.shownId;
            const expected = expectedSubmissionIds?.[i];
            const empty =
              expectedSubmissionIds === undefined
                ? states.get(id) === "nije_predano"
                : expected === null;
            if (empty) {
              out[i] = { documentId, outcome: "skipped", reason: "not_submitted" };
              continue;
            }
            const values = [id, comment, revisionDueAt ?? null];
            const { rows } =
              expected === undefined
                ? await tx.query<Row>(RETURN_SQL, values)
                : await tx.query<Row>(GUARDED_RETURN_SQL, [
                    ...values,
                    await resolveSubmissionRef(tx, id, expected),
                  ]);
            const [row] = rows;
            if (rows.length !== 1 || row === undefined) throw new Error("Expected one outcome");
            switch (row.outcome) {
              case "returned":
                out[i] = { documentId, outcome: "returned", return: returnOf(row) };
                break;
              case "not_submitted":
                if (expectedSubmissionIds !== undefined) throw new ChangedSelection();
                out[i] = { documentId, outcome: "skipped", reason: "not_submitted" };
                break;
              case "unauthorized":
              case "invalid":
              case "not_found":
                throw new WorkBatchRefused(row.outcome);
              case "forbidden":
                throw new WorkBatchRefused("not_found");
              default:
                throw new Error(`Unknown outcome ${row.outcome}`);
            }
          }
          return out;
        });
        return { status: "returned", items };
      } catch (error) {
        if (error instanceof WorkBatchRefused) return { status: error.status };
        if (error instanceof ChangedSelection || codeOf(error) === "ZD409") {
          return { status: "conflict" };
        }
        if (codeOf(error) === "ZD401") return { status: "unauthorized" };
        if (codeOf(error) === "ZD403") return { status: "not_found" };
        throw error;
      }
    },
  };
}

export type ReturnsForRevision = ReturnType<typeof createReturnsForRevision>;
