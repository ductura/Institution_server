// NTE-PLO-1-SRV (Ductus#2077): the port of what waits for a teacher. One
// withActor transaction of four reads, nothing written; who asks comes only
// from the session token. Who may read a row is decided by the functions of
// migration 20261227100000 and app.teacher_mentorship_requests. Every row is
// checked whole: a row the port cannot vouch for makes the whole read
// unavailable, never a part of it.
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
  readonly submittedAt: string;
  readonly afterDeadline: boolean;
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
  readonly waitingSince: string;
};

type List<T> = { readonly total: number; readonly items: readonly T[] };
export type PendingSummary = {
  readonly works: List<PendingWork> & { readonly late: number };
  readonly deadlineRequests: List<PendingDeadlineRequest>;
  readonly mentorshipRequests: List<PendingMentorshipRequest>;
  readonly questions: List<PendingQuestion>;
};

export type PendingSummaryRead =
  | { readonly status: "ok"; readonly summary: PendingSummary }
  | { readonly status: "unauthenticated" | "forbidden" | "unavailable" };
export type PendingSummaryReader = (token: string) => Promise<PendingSummaryRead>;

// Each statement gives at most PENDING_SUMMARY_MAX_ITEMS rows, oldest first,
// each with the count of all of them.
const limited = (columns: string, from: string, order: string) =>
  `SELECT ${columns}, count(*) OVER ()::integer AS total FROM ${from} ORDER BY ${order} LIMIT ${PENDING_SUMMARY_MAX_ITEMS}`;
const OF_ASSIGNMENT = `assignment_id AS "assignmentId", title, course_name AS "courseName"`;
const NAME = `given_name AS "givenName", family_name AS "familyName"`;

export const PENDING_SUMMARY_SQL = {
  works: limited(
    `${OF_ASSIGNMENT}, document_id AS "documentId", ${NAME}, submitted_at AS "submittedAt",
     after_deadline AS "afterDeadline", grade_draft AS "gradeDraft",
     count(*) FILTER (WHERE after_deadline) OVER ()::integer AS late`,
    "app.teacher_pending_works()",
    "submitted_at, document_id",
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
    `${OF_ASSIGNMENT}, document_id AS "documentId", ${NAME}, waiting_since AS "waitingSince"`,
    "app.teacher_pending_questions()",
    "waiting_since, document_id",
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
  const { documentId, afterDeadline, gradeDraft } = row;
  if (assignment === null || student === undefined || submittedAt === null) return null;
  if (!text(documentId) || typeof afterDeadline !== "boolean" || typeof gradeDraft !== "boolean") {
    return null;
  }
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
  const { documentId } = row;
  if (assignment === null || student === undefined || waitingSince === null) return null;
  return text(documentId) ? { ...assignment, documentId, student, waitingSince } : null;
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
    return {
      status: "ok",
      summary: {
        works: { ...works, late },
        deadlineRequests,
        mentorshipRequests,
        questions,
      },
    };
  };
}
