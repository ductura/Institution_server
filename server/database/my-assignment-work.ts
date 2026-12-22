// The state of the student's own work per assignment (DAN-989-2a; contract
// Ductus#1836 c.6957393091), for the route student.assignment-work.get of
// DAN-989-1. One withActor transaction, one STABLE statement over
// app.student_workspace() (DAN-309) and app.my_submission_state() (SRV-20),
// nothing written. The session determines the caller. The workspace lists the
// caller's assignments and work, and SRV-20 supplies the submission state in
// the same snapshot. A document stands for
// the work: open_work writes the project and its document together. A
// submission goes through a submission_request bound to that document, at
// revision 1 or later, so a submission without a document is no row the
// function returns. One row the port cannot vouch for makes the whole answer
// row_malformed; the list is never partial. Unlike my-access-log.ts, a row is
// read only through its own keys, so an inherited or a `__proto__` column is
// none, and a row that throws is row_malformed, never a rejected promise.
//
// SRV-NF4-IZNIMKA-PREDAJA (NF-4, NZ-5 B): the same statement reads the
// caller's own latest late-submission exception per assignment through
// app.student_late_exception_until (20261219320000), the bridge the
// submission request honours; null for none. Only the caller's own record is
// ever read, so no other student's exception can reach the answer.
//
// ARH-SRV-7: a member of a team with a shared document that the team has not
// started has no document to go on with, as an opening without a start
// answers. app.team_document_not_started (20261227376500) says so, and own
// work without a submission then reads as no document: not_started. Where the
// work belongs to a team, app.my_team_work_state (20261227379500) names its
// state for the caller, and the submission state has to agree with it: a former
// member, whose submission state is not_found, has not_started.

import type { AppError, Result } from "../domain/index.ts";

import type { WithActor } from "./with-actor.ts";

const error = (code: string, messageKey: string): AppError => ({ code, messageKey });

/** No session behind the token: a malformed token, or ZD401. */
export const MY_ASSIGNMENT_WORK_UNAUTHENTICATED = error(
  "MY_ASSIGNMENT_WORK_UNAUTHENTICATED",
  "myAssignmentWork.unauthenticated",
);
/** A row inconsistent with the workspace or SRV-20 submission state. */
export const MY_ASSIGNMENT_WORK_ROW_MALFORMED = error(
  "MY_ASSIGNMENT_WORK_ROW_MALFORMED",
  "myAssignmentWork.row_malformed",
);
/** Any other error of the database or of withActor. */
export const MY_ASSIGNMENT_WORK_DATABASE_ERROR = error(
  "MY_ASSIGNMENT_WORK_DATABASE_ERROR",
  "myAssignmentWork.database_error",
);
export const MY_ASSIGNMENT_WORK_ERRORS: readonly AppError[] = [
  MY_ASSIGNMENT_WORK_UNAUTHENTICATED,
  MY_ASSIGNMENT_WORK_ROW_MALFORMED,
  MY_ASSIGNMENT_WORK_DATABASE_ERROR,
];

export type WorkState = "not_started" | "in_progress" | "submitted";
export type LateException = { untilAt: string };
export type AssignmentWork = {
  assignmentId: string;
  workState: WorkState;
  /** The caller's own latest late-submission exception; absent when there is none. */
  lateException?: LateException;
};

export type MyAssignmentWorkReader = {
  /** One row per assignment of the caller's open student courses and mentorships, by assignmentId. */
  read(token: string | undefined): Promise<Result<AssignmentWork[]>>;
};

const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// Keep the workspace row if the submission function returns no row, so the
// parser refuses an incomplete result instead of silently hiding an assignment.
// INT-31 (Ductus#2055): the assignments of the caller's open mentorships come
// from the sibling app.student_mentored_workspace() (no course), as
// student.mentored-assignments.get lists them.
const SQL = `SELECT w.assignment_id,
       CASE WHEN s.state = 'none' AND app.team_document_not_started(w.assignment_id)
            THEN NULL ELSE w.document_id END AS document_id,
       s.state,
       app.my_team_work_state(w.assignment_id) AS team_state,
       app.student_late_exception_until(w.assignment_id) AS late_until
  FROM (SELECT assignment_id, document_id FROM app.student_workspace()
        UNION ALL
        SELECT assignment_id, document_id FROM app.student_mentored_workspace()) w
  LEFT JOIN LATERAL app.my_submission_state(w.assignment_id) s ON true`;

const fail = (e: AppError): { ok: false; error: AppError } => ({ ok: false, error: e });

/** An own column of the row, or undefined; never one from the prototype. */
const own = (row: object, key: string): unknown =>
  Object.hasOwn(row, key) ? (row as Record<string, unknown>)[key] : undefined;

/**
 * A document id: 1 to 256 code points as `length()` counts, trimmed, no control characters.
 * Stricter than the CHECK of `evidence.document` (JS trim and C1 controls); ids are
 * generated uuids, so no real id is refused.
 */
function isDocumentId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length >= 1 &&
    [...value].length <= 256 &&
    value === value.trim() &&
    !/[\u0000-\u001f\u007f-\u009f]/.test(value)
  );
}

type SubmissionState = "none" | "ceka" | "potvrdeno";

const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/**
 * The exception time as Date.toISOString writes it: null for none, undefined
 * for a value the port cannot vouch for (not a Date, not finite, or outside
 * the years 1000 to 9999 the contract's Instant pattern admits).
 */
function lateUntilOf(value: unknown): string | null | undefined {
  if (value === null) return null;
  if (!(value instanceof Date) || !Number.isFinite(value.getTime())) return undefined;
  const iso = value.toISOString();
  return INSTANT.test(iso) && iso >= "1000" ? iso : undefined;
}

type Work = [string, WorkState, SubmissionState, string | null];

/** The work of a team for the caller, or null when the two answers of the database disagree. */
function teamWorkOf(team: unknown, submission: unknown): [WorkState, SubmissionState] | null {
  if (team === "not_started") return submission === "not_found" ? [team, "none"] : null;
  if (team === "submitted") {
    return submission === "ceka" || submission === "potvrdeno" ? [team, submission] : null;
  }
  return (team === "in_progress" || team === "returned") && submission === "none"
    ? ["in_progress", submission]
    : null;
}

/** One validated row, including the submission state for duplicate checks. */
function workOf(row: unknown): Work | null {
  if (typeof row !== "object" || row === null) return null;
  const id = own(row, "assignment_id");
  const document = own(row, "document_id");
  const submission = own(row, "state");
  const team = own(row, "team_state");
  const until = lateUntilOf(own(row, "late_until"));
  if (typeof id !== "string" || !UUID.test(id)) return null;
  if (document !== null && !isDocumentId(document)) return null;
  if (until === undefined) return null;
  if (team !== null) {
    const work = teamWorkOf(team, submission);
    return work === null ? null : [id, ...work, until];
  }
  if (submission === "none") {
    return [id, document === null ? "not_started" : "in_progress", submission, until];
  }
  return document !== null && (submission === "ceka" || submission === "potvrdeno")
    ? [id, "submitted", submission, until]
    : null;
}

function codeOf(thrown: unknown): string | undefined {
  try {
    const code = thrown && typeof thrown === "object" && "code" in thrown ? thrown.code : undefined;
    return typeof code === "string" ? code : undefined;
  } catch {
    return undefined;
  }
}

/** The state per assignment; repeated rows (several documents) must agree, else null. */
function statesOf(rows: unknown): AssignmentWork[] | null {
  if (!Array.isArray(rows)) return null;
  const states = new Map<
    string,
    { state: WorkState; submission: SubmissionState; until: string | null }
  >();
  for (const row of rows) {
    const work = workOf(row);
    if (work === null) return null;
    const [id, state, submission, until] = work;
    const seen = states.get(id);
    if (
      seen !== undefined &&
      (seen.state !== state || seen.submission !== submission || seen.until !== until)
    ) {
      return null;
    }
    states.set(id, { state, submission, until });
  }
  return [...states]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([assignmentId, { state, until }]) =>
      until === null
        ? { assignmentId, workState: state }
        : { assignmentId, workState: state, lateException: { untilAt: until } },
    );
}

export function createMyAssignmentWorkReader(withActor: WithActor): MyAssignmentWorkReader {
  return {
    async read(token) {
      if (token === undefined || !TOKEN.test(token))
        return fail(MY_ASSIGNMENT_WORK_UNAUTHENTICATED);
      let rows: unknown;
      try {
        rows = await withActor(token, async (tx) => (await tx.query(SQL, [])).rows);
      } catch (thrown) {
        return fail(
          codeOf(thrown) === "ZD401"
            ? MY_ASSIGNMENT_WORK_UNAUTHENTICATED
            : MY_ASSIGNMENT_WORK_DATABASE_ERROR,
        );
      }
      let states: AssignmentWork[] | null;
      try {
        states = statesOf(rows);
      } catch {
        states = null;
      }
      return states === null ? fail(MY_ASSIGNMENT_WORK_ROW_MALFORMED) : { ok: true, value: states };
    },
  };
}
