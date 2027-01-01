// NF-PORTFELJ (prenosivi-portfelj-procesa, Daniel 8. 12. 2026.): the source of
// the student's process portfolio across the whole study. The student names
// the works (by assignment) that go in; for each one this reads, in ONE
// withActor transaction, so the session decides every row:
//
//   institution.student_archive()   the caller's own works with course,
//                                   academic year and assignment title, also
//                                   of a course left (NF-S-ARHIVA-SRV)
//   app.my_submission_state(a)      the caller's current confirmed submission
//                                   of that assignment and its receipt
//   readPortableRecordIn            the three reads of the portable record
//                                   (SRV-1312), exactly as that route reads
//
// Only the caller's own works can be named: a work that is not in the
// caller's archive, has no confirmed submission, or whose portable record
// does not exist, makes the WHOLE answer not_found, never a shorter
// portfolio (nothing is dropped silently), and another's work reads exactly
// as an unknown one (C-23). Nothing here writes and nothing is kept: the
// portfolio exists only in the answer, so neither a teacher nor the
// institution has anything of it to read.
import type { ActorTransaction, WithActor } from "../index.ts";

import {
  codeOf,
  readPortableRecordIn,
  type PortableRecordRead,
  type PortableRecordRows,
} from "./portable-record.ts";

/** At most this many works in one portfolio (each one is a portable record with its PDF). */
export const MAX_PORTFOLIO_WORKS = 30;

export type PortfolioWorkKind = "text" | "slides" | "spreadsheet";

/** One work of the portfolio: what the archive says of it and the rows of its portable record. */
export type PortfolioItemRows = {
  readonly assignmentId: string;
  readonly workId: string;
  readonly workKind: PortfolioWorkKind;
  readonly assignmentTitle: string;
  readonly courseName: string;
  /** As `2026/2027`. */
  readonly academicYear: string;
  readonly submissionId: string;
  readonly record: PortableRecordRows;
};

export type PortfolioRead =
  /** In the archive's order (academic year newest first, course, title, work). */
  | { readonly status: "found"; readonly items: readonly PortfolioItemRows[] }
  | { readonly status: "not_found" }
  | { readonly status: "unauthenticated" }
  | { readonly status: "invalid" }
  /** A closed code for the server's own record, never for the answer. */
  | {
      readonly status: "unavailable";
      readonly reason:
        | "archive_malformed"
        | "state_malformed"
        | Extract<PortableRecordRead, { status: "unavailable" }>["reason"];
    };

/** The portfolio of the named assignments for the session `token`. */
export type PortfolioReader = (
  token: string,
  assignmentIds: readonly string[],
) => Promise<PortfolioRead>;

type Row = Record<string, unknown>;

const ARCHIVE_SQL = `SELECT assignment_id::text AS "assignmentId", document_id AS "workId",
  document_kind AS "workKind", title AS "assignmentTitle", course_name AS "courseName",
  academic_year AS "academicYear"
  FROM institution.student_archive()
  ORDER BY academic_year DESC, course_name, title, document_id`;
const STATE_SQL = `SELECT state, receipt_payload AS "payload" FROM app.my_submission_state($1::uuid)`;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const YEAR = /^\d{4}\/\d{4}$/u;
const KINDS: ReadonlySet<unknown> = new Set(["text", "slides", "spreadsheet"]);
const NOT_FOUND = { status: "not_found" } as const;
const NO_RECORD = Symbol("no_record");

const text = (value: unknown): value is string => typeof value === "string" && value.length > 0;

type ArchiveWork = Omit<PortfolioItemRows, "submissionId" | "record">;

/** The caller's own works as the archive lists them, or null when a row is not of its form. */
export async function readArchiveWorksIn(tx: ActorTransaction): Promise<ArchiveWork[] | null> {
  const works: ArchiveWork[] = [];
  for (const row of (await tx.query<Row>(ARCHIVE_SQL)).rows) {
    const work = archiveWorkOf(row);
    if (work === null) return null;
    works.push(work);
  }
  return works;
}

/** An archive row, or null when any column is not of its form. */
function archiveWorkOf(row: Row): ArchiveWork | null {
  const { assignmentId, workId, workKind, assignmentTitle, courseName, academicYear } = row;
  if (
    typeof assignmentId !== "string" ||
    !UUID.test(assignmentId) ||
    !text(workId) ||
    !KINDS.has(workKind) ||
    !text(assignmentTitle) ||
    !text(courseName) ||
    typeof academicYear !== "string" ||
    !YEAR.test(academicYear)
  ) {
    return null;
  }
  return {
    assignmentId,
    workId,
    workKind: workKind as PortfolioWorkKind,
    assignmentTitle,
    courseName,
    academicYear,
  };
}

/**
 * The selection as the reader takes it: 1 to MAX_PORTFOLIO_WORKS lowercase
 * UUIDs, none twice. Anything else is null (the route's 422).
 */
export function portfolioSelectionOf(ids: readonly unknown[]): readonly string[] | null {
  if (ids.length === 0 || ids.length > MAX_PORTFOLIO_WORKS) return null;
  if (!ids.every((id): id is string => typeof id === "string" && UUID.test(id))) return null;
  return new Set(ids).size === ids.length ? ids : null;
}

/** The submission id of the caller's current confirmed submission, NO_RECORD, or null. */
async function confirmedSubmissionOf(
  tx: ActorTransaction,
  assignmentId: string,
): Promise<string | typeof NO_RECORD | null> {
  const rows = (await tx.query<Row>(STATE_SQL, [assignmentId])).rows;
  if (rows.length !== 1) return null;
  const { state, payload } = rows[0]!;
  // Not a student of it (not_found), never submitted (none), still without a
  // receipt (ceka): no portable record to put in.
  if (state === "not_found" || state === "none" || state === "ceka") return NO_RECORD;
  if (state !== "potvrdeno" || typeof payload !== "string") return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(payload);
  } catch {
    return null;
  }
  const id =
    typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Row).submissionId
      : undefined;
  // readPortableRecordIn checks the whole receipt again, against this very id.
  return typeof id === "string" && UUID.test(id) ? id : null;
}

type Answer = PortfolioRead;

async function readPortfolioIn(
  tx: ActorTransaction,
  selection: readonly string[],
): Promise<Answer> {
  const works = new Map<string, ArchiveWork>();
  const order: string[] = [];
  const archive = await readArchiveWorksIn(tx);
  if (archive === null) return { status: "unavailable", reason: "archive_malformed" };
  for (const work of archive) {
    // One project per assignment and person: an assignment twice is not the archive's form.
    if (works.has(work.assignmentId)) return { status: "unavailable", reason: "archive_malformed" };
    works.set(work.assignmentId, work);
    order.push(work.assignmentId);
  }
  const wanted = new Set(selection);
  if (selection.some((id) => !works.has(id))) return NOT_FOUND;

  const items: PortfolioItemRows[] = [];
  for (const assignmentId of order) {
    if (!wanted.has(assignmentId)) continue;
    const submissionId = await confirmedSubmissionOf(tx, assignmentId);
    if (submissionId === NO_RECORD) return NOT_FOUND;
    if (submissionId === null) return { status: "unavailable", reason: "state_malformed" };
    const record = await readPortableRecordIn(tx, submissionId);
    if (record.status !== "found") return record;
    items.push({ ...works.get(assignmentId)!, submissionId, record: record.rows });
  }
  return { status: "found", items };
}

/** The reader over main's application withActor; the token is only presented, never a parameter. */
export function createPortfolioReader(withActor: WithActor): PortfolioReader {
  return async (token, assignmentIds) => {
    const selection = portfolioSelectionOf(assignmentIds);
    if (selection === null) return { status: "invalid" };
    try {
      return await withActor<Answer>(token, (tx) => readPortfolioIn(tx, selection));
    } catch (error) {
      // ZD401: no open session (DAN-85). Anything else is the route's 503.
      if (codeOf(error) === "ZD401") return { status: "unauthenticated" };
      throw error;
    }
  };
}
