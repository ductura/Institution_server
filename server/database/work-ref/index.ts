// ARH-S8c-3b: the one way from the id a route received to the work or the student it names
// (20261227420000, collaboration.resolve_work_ref). While an assignment is graded anonymously a
// teacher addresses a work and a student by their labels. The resolver is the first statement of
// the transaction: it takes the shared lock of the assignment, so the answer cannot change before
// the transaction ends, and only then is the caller's right to the work checked, by the RPC that
// follows, on the real id. A reference that names nothing for this caller resolves to an id that
// no work has, so the RPC gives the same answer as for an unknown work.
//
// One switch in the database, collaboration.work_refs_use_labels, decides whether labels are in
// use: on since migration 20261227480000, when the last route spoke them. Turned off, every reference
// is the id itself and no lock is taken.
//
// A resolved id belongs to its transaction. A second transaction resolves the reference again.
import type { ActorTransaction, WithActor } from "../index.ts";

declare const resolved: unique symbol;

/** The real id of a work, given only by the resolver. It never leaves the server. */
export type ResolvedWorkId = string & { readonly [resolved]: "work" };
/** The real id of a student, given only by the resolver. It never leaves the server. */
export type ResolvedStudentId = string & { readonly [resolved]: "student" };

export type ResolvedWork = {
  readonly id: ResolvedWorkId;
  /** The id to write in the answer: the label while the assignment hides the names. */
  readonly shownId: string;
};

export type ResolvedStudent = {
  readonly id: ResolvedStudentId;
  /** The id to write in the answer: the label while the assignment hides the names. */
  readonly shownId: string;
};

/** The resolver answered with something else than one pair of ids. */
export class WorkRefMalformed extends Error {
  constructor() {
    super("work reference: unexpected row");
    this.name = "WorkRefMalformed";
  }
}

const SQL_WORK = "SELECT r.document_id AS id, r.shown_id FROM collaboration.resolve_work_ref($1) r";
const SQL_WORKS =
  "SELECT r.document_id AS id, r.shown_id FROM unnest($1::text[]) WITH ORDINALITY AS q (ref, n) CROSS JOIN LATERAL collaboration.resolve_work_ref(q.ref) r ORDER BY q.n";
const SQL_STUDENT =
  "SELECT r.student_id::text AS id, r.shown_id::text AS shown_id FROM collaboration.resolve_student_ref($1::uuid, $2::uuid) r";
const SQL_SHOWN =
  "SELECT r.document_id AS id, r.shown_id FROM collaboration.shown_work_refs($1::text[]) r";
const SQL_SHOWN_STUDENTS =
  "SELECT r.student_id::text AS id, r.shown_id::text AS shown_id FROM collaboration.shown_student_refs($1::uuid, $2::uuid[]) r";

const SQL_WITHHELD = "SELECT collaboration.work_refs_hide($1::uuid) AS withheld";

type Pair = { readonly id: unknown; readonly shown_id: unknown };

function toPair(row: Pair | undefined): { id: string; shownId: string } {
  if (typeof row?.id !== "string" || typeof row.shown_id !== "string") throw new WorkRefMalformed();
  return { id: row.id, shownId: row.shown_id };
}

const SQL_SUBMISSION = "SELECT collaboration.resolve_submission_ref($1, $2::uuid)::text AS id";
const SQL_SHOWN_SUBMISSIONS =
  "SELECT r.submission_id::text AS id, r.shown_id::text AS shown_id FROM collaboration.shown_submission_refs($1::uuid, $2::uuid[]) r";

function toMap({ rows }: { readonly rows: readonly Pair[] }): ReadonlyMap<string, string> {
  return new Map(
    rows.map((row) => {
      const { id, shownId } = toPair(row);
      return [id, shownId];
    }),
  );
}

async function resolveOne(tx: ActorTransaction, sql: string, values: readonly string[]) {
  const { rows } = await tx.query<Pair>(sql, values);
  if (rows.length !== 1) throw new WorkRefMalformed();
  return toPair(rows[0]);
}

/**
 * The work that `ref` names, for a port that opens its own transaction. Call it before any other
 * statement of that transaction, as withWork does.
 */
export async function resolveWork(tx: ActorTransaction, ref: string): Promise<ResolvedWork> {
  const { id, shownId } = await resolveOne(tx, SQL_WORK, [ref]);
  return { id: id as ResolvedWorkId, shownId };
}

/**
 * Runs `fn` in one transaction in which `ref` is resolved first and stays valid until the end.
 * `fn` must not open another transaction: that one could wait for a change of the assignment that
 * itself waits for this one. Errors are those of withActor; a lock that is not free in time throws
 * 55P03, which a port answers with its `unavailable`.
 */
export function withWork<T>(
  withActor: WithActor,
  token: string | null | undefined,
  ref: string,
  fn: (tx: ActorTransaction, work: ResolvedWork) => Promise<T>,
): Promise<T> {
  return withActor(token, async (tx) => fn(tx, await resolveWork(tx, ref)));
}

/** As withWork, for several works. They are resolved, and given to `fn`, in the order of `refs`. */
export function withWorks<T>(
  withActor: WithActor,
  token: string | null | undefined,
  refs: readonly string[],
  fn: (tx: ActorTransaction, works: readonly ResolvedWork[]) => Promise<T>,
): Promise<T> {
  return withActor(token, async (tx) => {
    const { rows } = await tx.query<Pair>(SQL_WORKS, [refs]);
    if (rows.length !== refs.length) throw new WorkRefMalformed();
    const works = rows.map((row) => {
      const { id, shownId } = toPair(row);
      return { id: id as ResolvedWorkId, shownId };
    });
    return fn(tx, works);
  });
}

/** As withWork, for a student named within an assignment. */
export function withStudent<T>(
  withActor: WithActor,
  token: string | null | undefined,
  { assignmentId, ref }: { readonly assignmentId: string; readonly ref: string },
  fn: (tx: ActorTransaction, student: ResolvedStudent) => Promise<T>,
): Promise<T> {
  return withActor(token, async (tx) => {
    const { id, shownId } = await resolveOne(tx, SQL_STUDENT, [assignmentId, ref]);
    return fn(tx, { id: id as ResolvedStudentId, shownId });
  });
}

/**
 * The ids to write for works that a query of this transaction read, also from several assignments.
 * A work the caller may not be told about is missing from the map: leave it out of the answer.
 * Never pass ids that came from the client: a label is given only for what the server found.
 */
export async function shownWorkIds(
  tx: ActorTransaction,
  ids: readonly string[],
): Promise<ReadonlyMap<string, string>> {
  if (ids.length === 0) return new Map();
  return toMap(await tx.query<Pair>(SQL_SHOWN, [ids]));
}

/**
 * The submission of `workId` (a resolved id) that the teacher was shown as `shown`. A reference
 * that names no submission the caller may name gives an id no submission has, so the comparison
 * that follows refuses it as a changed submission. null, no submission shown, stays null.
 */
export async function resolveSubmissionRef(
  tx: ActorTransaction,
  workId: string,
  shown: string | null,
): Promise<string | null> {
  if (shown === null) return null;
  const { rows } = await tx.query<{ readonly id: unknown }>(SQL_SUBMISSION, [workId, shown]);
  const id = rows[0]?.id;
  if (rows.length !== 1 || typeof id !== "string") throw new WorkRefMalformed();
  return id;
}

/** As shownWorkIds, for submissions of one assignment. */
export async function shownSubmissionIds(
  tx: ActorTransaction,
  assignmentId: string,
  ids: readonly string[],
): Promise<ReadonlyMap<string, string>> {
  if (ids.length === 0) return new Map();
  return toMap(await tx.query<Pair>(SQL_SHOWN_SUBMISSIONS, [assignmentId, ids]));
}

/** As shownWorkIds, for students of one assignment. */
export async function shownStudentIds(
  tx: ActorTransaction,
  assignmentId: string,
  ids: readonly string[],
): Promise<ReadonlyMap<string, string>> {
  if (ids.length === 0) return new Map();
  return toMap(await tx.query<Pair>(SQL_SHOWN_STUDENTS, [assignmentId, ids]));
}

/**
 * Whether this caller may not be told who wrote the works of the assignment. A route whose answer
 * would name the author, and that has no form without a name, answers with its `not_found` then.
 * Ask after the data was read, in a statement of its own: the answer then holds for what was read.
 * Always false for the student of the work and while the labels are not in use.
 */
export async function namesWithheld(tx: ActorTransaction, assignmentId: string): Promise<boolean> {
  const { rows } = await tx.query<{ readonly withheld: unknown }>(SQL_WITHHELD, [assignmentId]);
  const withheld = rows[0]?.withheld;
  if (rows.length !== 1 || typeof withheld !== "boolean") throw new WorkRefMalformed();
  return withheld;
}

/**
 * As namesWithheld, for a work the caller was already allowed to read in this transaction. For a
 * port that knows the work and not its assignment, and has to leave out what may name the author.
 */
export async function workNamesWithheld(
  tx: ActorTransaction,
  id: ResolvedWorkId,
): Promise<boolean> {
  return (await shownWorkIds(tx, [id])).get(id) !== id;
}
