// NTE-PLO-1-SRV (Ductus#2077): the port of what waits for a teacher. One
// withActor transaction of four reads, nothing written; who asks comes only
// from the session token. Who may read a row is decided by the functions of
// migration 20261227100000 and app.teacher_mentorship_requests. Every row is
// checked whole: a row the port cannot vouch for makes the whole read
// unavailable, never a part of it. A work whose teacher does not see the
// student's name comes with its label for an id and without a name or a time.
import type { ActorTransaction, WithActor } from "./with-actor.ts";

/** The most items of each list; the total counts them all. */
export const PENDING_SUMMARY_MAX_ITEMS = 50;

type Student = { readonly givenName: string; readonly familyName: string } | null;
type OfAssignment = {
  readonly assignmentId: string;
  readonly title: string;
  readonly courseName: string | null;
};

export type PendingWork = OfAssignment & {
  readonly documentId: string;
  readonly student: Student;
  /** Null together with `afterDeadline` and `student` while the name is withheld. */
  readonly submittedAt: string | null;
  readonly afterDeadline: boolean | null;
  readonly gradeDraft: boolean;
};
export type PendingDeadlineRequest = OfAssignment & {
  readonly requestId: string;
  readonly kind: "extension" | "late_exception";
  readonly student: Student;
  readonly proposedAt: string;
  readonly requestedAt: string;
};
export type PendingMentorshipRequest = {
  readonly requestId: string;
  readonly student: Student;
  readonly workType: "bachelor_thesis" | "master_thesis" | "specialist_thesis" | "doctoral_thesis";
  readonly requestedAt: string;
};
export type PendingQuestion = OfAssignment & {
  readonly documentId: string;
  readonly student: Student;
  /** Null together with `student` while the name is withheld. */
  readonly waitingSince: string | null;
};

type List<T> = { readonly total: number; readonly items: readonly T[] };
export type PendingSummary = {
  readonly works: List<PendingWork> & { readonly late: number };
  readonly deadlineRequests: List<PendingDeadlineRequest>;
  readonly mentorshipRequests: List<PendingMentorshipRequest>;
  readonly questions: List<PendingQuestion>;
};

export type PendingSummaryRead =
  /** `withheld`: a waiting work has its name withheld, also one beyond the items. */
  | { readonly status: "ok"; readonly summary: PendingSummary; readonly withheld: boolean }
  | { readonly status: "unauthenticated" | "forbidden" | "unavailable" };
export type PendingSummaryReader = (token: string) => Promise<PendingSummaryRead>;

// Each statement gives at most PENDING_SUMMARY_MAX_ITEMS rows, oldest first,
// each with the count of all of them.
const limited = (columns: string, from: string, order: string) =>
  `SELECT ${columns}, count(*) OVER ()::integer AS total FROM ${from} ORDER BY ${order} LIMIT ${PENDING_SUMMARY_MAX_ITEMS}`;
const OF_ASSIGNMENT = `assignment_id AS "assignmentId", title, course_name AS "courseName"`;
const NAME = `given_name AS "givenName", family_name AS "familyName"`;

/**
 * The rows of one function with whether each has its name withheld. A withheld
 * row carries the label instead of the id, and nulls for the name and `times`.
 * One statement, so that the name, the label and the decision share a snapshot.
 */
const shown = (source: string, times: readonly string[], rest: readonly string[]) => `(
  WITH pending AS MATERIALIZED (SELECT * FROM ${source}),
  assignment AS MATERIALIZED (
    SELECT a.id, collaboration.work_refs_hide(a.id) AS withheld
    FROM (SELECT DISTINCT assignment_id AS id FROM pending) a
  ),
  label AS (
    SELECT r.document_id, r.shown_id
    FROM (SELECT array_agg(p.document_id) AS ids
          FROM pending p JOIN assignment a ON a.id = p.assignment_id WHERE a.withheld) g
    CROSS JOIN LATERAL collaboration.shown_work_refs(g.ids) r
  )
  SELECT ${["assignment_id", "title", "course_name", ...rest].map((name) => `p.${name}`).join(", ")},
    CASE WHEN a.withheld THEN l.shown_id ELSE p.document_id END AS document_id,
    ${["given_name", "family_name", ...times]
      .map((name) => `CASE WHEN NOT a.withheld THEN p.${name} END AS ${name}`)
      .join(", ")},
    a.withheld
  FROM pending p
  JOIN assignment a ON a.id = p.assignment_id
  LEFT JOIN label l ON l.document_id = p.document_id
) AS shown`;
const WITHHELD = `withheld, bool_or(withheld) OVER () AS "anyWithheld"`;

export const PENDING_SUMMARY_SQL = {
  works: limited(
    `${OF_ASSIGNMENT}, document_id AS "documentId", ${NAME}, submitted_at AS "submittedAt",
     after_deadline AS "afterDeadline", grade_draft AS "gradeDraft",
     count(*) FILTER (WHERE after_deadline) OVER ()::integer AS late, ${WITHHELD}`,
    shown("app.teacher_pending_works()", ["submitted_at", "after_deadline"], ["grade_draft"]),
    "submitted_at NULLS LAST, document_id",
  ),
  deadlineRequests: limited(
    `${OF_ASSIGNMENT}, request_id AS "requestId", kind, ${NAME}, proposed_at AS "proposedAt",
     requested_at AS "requestedAt"`,
    "institution.teacher_pending_deadline_requests()",
    "requested_at, request_id",
  ),
  mentorshipRequests: limited(
    `request_id AS "requestId", ${NAME}, work_type AS "workType", requested_at AS "requestedAt"`,
    "app.teacher_mentorship_requests()",
    "requested_at, request_id",
  ),
  questions: limited(
    `${OF_ASSIGNMENT}, document_id AS "documentId", ${NAME}, waiting_since AS "waitingSince",
     ${WITHHELD}`,
    shown("app.teacher_pending_questions()", ["waiting_since"], []),
    "waiting_since NULLS LAST, document_id",
  ),
} as const;

type Row = Record<string, unknown>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const text = (value: unknown): value is string => typeof value === "string" && value.length > 0;
const uuid = (value: unknown): value is string => typeof value === "string" && UUID.test(value);
const instant = (value: unknown): string | null =>
  value instanceof Date && !Number.isNaN(value.getTime()) ? value.toISOString() : null;
const count = (value: unknown): value is number =>
  Number.isSafeInteger(value) && Number(value) >= 0;
const WORK_TYPES = new Set<unknown>([
  "bachelor_thesis",
  "master_thesis",
  "specialist_thesis",
  "doctoral_thesis",
]);

/** The name pair, null for none; undefined when only a half of it is there. */
function studentOf({ givenName, familyName }: Row): Student | undefined {
  if (givenName === null && familyName === null) return null;
  return text(givenName) && text(familyName) ? { givenName, familyName } : undefined;
}

function assignmentOf({ assignmentId, title, courseName }: Row): OfAssignment | null {
  if (!uuid(assignmentId) || !text(title) || (courseName !== null && !text(courseName))) {
    return null;
  }
  return { assignmentId, title, courseName };
}

export function pendingWorkOf(row: Row): PendingWork | null {
  const assignment = assignmentOf(row);
  const student = studentOf(row);
  const submittedAt = instant(row.submittedAt);
  const { documentId, afterDeadline, gradeDraft, withheld } = row;
  if (assignment === null || student === undefined || typeof withheld !== "boolean") return null;
  if (!text(documentId) || typeof gradeDraft !== "boolean") return null;
  if (withheld) {
    if (student !== null || row.submittedAt !== null || afterDeadline !== null) return null;
    if (!uuid(documentId)) return null;
    return { ...assignment, documentId, student, submittedAt: null, afterDeadline, gradeDraft };
  }
  if (submittedAt === null || typeof afterDeadline !== "boolean") return null;
  return { ...assignment, documentId, student, submittedAt, afterDeadline, gradeDraft };
}

export function pendingDeadlineRequestOf(row: Row): PendingDeadlineRequest | null {
  const assignment = assignmentOf(row);
  const student = studentOf(row);
  const proposedAt = instant(row.proposedAt);
  const requestedAt = instant(row.requestedAt);
  const { requestId, kind } = row;
  if (assignment === null || student === undefined || proposedAt === null) return null;
  if (requestedAt === null || !uuid(requestId)) return null;
  if (kind !== "extension" && kind !== "late_exception") return null;
  return { ...assignment, requestId, kind, student, proposedAt, requestedAt };
}

export function pendingMentorshipRequestOf(row: Row): PendingMentorshipRequest | null {
  const student = studentOf(row);
  const requestedAt = instant(row.requestedAt);
  const { requestId, workType } = row;
  if (student === undefined || requestedAt === null || !uuid(requestId)) return null;
  if (!WORK_TYPES.has(workType)) return null;
  return {
    requestId,
    student,
    workType: workType as PendingMentorshipRequest["workType"],
    requestedAt,
  };
}

export function pendingQuestionOf(row: Row): PendingQuestion | null {
  const assignment = assignmentOf(row);
  const student = studentOf(row);
  const waitingSince = instant(row.waitingSince);
  const { documentId, withheld } = row;
  if (assignment === null || student === undefined || typeof withheld !== "boolean") return null;
  if (!text(documentId)) return null;
  if (withheld) {
    if (student !== null || row.waitingSince !== null || !uuid(documentId)) return null;
    return { ...assignment, documentId, student, waitingSince: null };
  }
  return waitingSince === null ? null : { ...assignment, documentId, student, waitingSince };
}

/** The list of the rows, or null when a row or the total is not what the statement returns. */
function listOf<T>(rows: readonly Row[], item: (row: Row) => T | null): List<T> | null {
  const total = rows.length === 0 ? 0 : rows[0]!.total;
  if (!count(total) || total < rows.length || rows.length > PENDING_SUMMARY_MAX_ITEMS) return null;
  const items: T[] = [];
  for (const row of rows) {
    const checked = item(row);
    if (checked === null) return null;
    items.push(checked);
  }
  return { total, items };
}

/** Whether a row of the list is withheld; undefined when the statement did not say. */
function anyWithheld(rows: readonly Row[]): boolean | undefined {
  if (rows.length === 0) return false;
  const any = rows[0]!.anyWithheld;
  return typeof any === "boolean" ? any : undefined;
}

async function readRows(tx: ActorTransaction) {
  const rows = async (statement: string) => (await tx.query<Row>(statement)).rows;
  return {
    works: await rows(PENDING_SUMMARY_SQL.works),
    deadlineRequests: await rows(PENDING_SUMMARY_SQL.deadlineRequests),
    mentorshipRequests: await rows(PENDING_SUMMARY_SQL.mentorshipRequests),
    questions: await rows(PENDING_SUMMARY_SQL.questions),
  };
}

/** The code of a database error; a getter or Proxy that throws has none. */
function codeOf(thrown: unknown): unknown {
  try {
    return thrown && typeof thrown === "object" && "code" in thrown ? thrown.code : undefined;
  } catch {
    return undefined;
  }
}

export function createPendingSummaryReader(withActor: WithActor): PendingSummaryReader {
  return async (token) => {
    let read: Awaited<ReturnType<typeof readRows>>;
    try {
      read = await withActor(token, readRows);
    } catch (thrown) {
      const code = codeOf(thrown);
      if (code === "ZD401") return { status: "unauthenticated" };
      return { status: code === "ZD403" ? "forbidden" : "unavailable" };
    }
    const works = listOf(read.works, pendingWorkOf);
    const late = read.works.length === 0 ? 0 : read.works[0]!.late;
    const deadlineRequests = listOf(read.deadlineRequests, pendingDeadlineRequestOf);
    const mentorshipRequests = listOf(read.mentorshipRequests, pendingMentorshipRequestOf);
    const questions = listOf(read.questions, pendingQuestionOf);
    if (!works || !count(late) || late > works.total) return { status: "unavailable" };
    if (!deadlineRequests || !mentorshipRequests || !questions) return { status: "unavailable" };
    const withheld = [anyWithheld(read.works), anyWithheld(read.questions)];
    if (withheld.includes(undefined)) return { status: "unavailable" };
    return {
      status: "ok",
      summary: { works: { ...works, late }, deadlineRequests, mentorshipRequests, questions },
      withheld: withheld.includes(true),
    };
  };
}
