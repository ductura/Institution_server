import type { ActorTransaction as Tx, WithActor } from "../index.ts";
import { withStates } from "../notifications/index.ts";
import { withWork } from "../work-ref/index.ts";

// SRV-MENTOR-1 (NF-6: MK-7, MK-3, MK-10, MK-5): each call is RPCs of the main
// database in one transaction. The functions take the actor from the session
// bound to it and decide who may, refusing with ZD401, ZD403, ZD409, ZD422 or
// ZD503, which the HTTP adapter maps. A write answers what the matching read
// returns for the written row, read in the same transaction.

const OPEN_SQL = "SELECT app.open_mentorship($1::uuid, $2::text, $3::text) AS id";
const STUDENT_MENTORSHIPS_SQL = `SELECT mentorship_id, assignment_id, work_type, topic, mentor_id,
       given_name, family_name, started_at, opened_by
  FROM app.student_mentorships()`;
const NOTIFICATIONS_SQL = `SELECT id, mentorship_id, work_type, topic, given_name, family_name,
       created_at, read_at
  FROM institution.list_mentorship_notifications($1::uuid)`;
const SLOT_DETAILS_SQL = `SELECT id, starts_at, proposed_at, state, topic, closed_by, closed_reason,
       closed_at, preparation_text, preparation_changed_paragraphs, preparation_resolved_comments
  FROM institution.consultation_slot_details($1)`;
const REQUEST_SQL = `SELECT institution.request_consultation_slot_detail(
  $1, $2::timestamptz, $3::text, $4::text, $5::integer, $6::integer) AS id`;
const REQUEST_WITH_KEY_SQL = `SELECT institution.request_consultation_slot_with_key(
  $1, $7::uuid, $2::timestamptz, $3::text, $4::text, $5::integer, $6::integer) AS id`;
const CLOSE_SQL =
  "SELECT institution.close_consultation_slot($1, $2::uuid, $3::text, $4::text) AS id";
// SRV-ED-1 (NAST-5): each task with its kind and deadline, null when it has none,
// in the order list_consultation_tasks gives (a join alone would not keep it).
const TASKS_SQL = `SELECT t.id, t.record_id, t.task_position, t.body, t.done, t.marked_at, t.created_at,
       d.kind, to_char(d.due_on, 'YYYY-MM-DD') AS due_on
  FROM collaboration.list_consultation_tasks($1)
       WITH ORDINALITY AS t(id, record_id, task_position, body, done, marked_at, created_at, n)
  LEFT JOIN collaboration.list_consultation_task_details($1) d ON d.task_id = t.id
  ORDER BY t.n`;
const ADD_TASK_SQL =
  "SELECT collaboration.add_consultation_task_v2($1, $2::uuid, $3::text, $4::text, $5::date) AS id";
const ADD_TASK_WITH_KEY_SQL =
  "SELECT collaboration.add_consultation_task_with_key($1, $6::uuid, $2::uuid, $3::text, $4::text, $5::date) AS id";
const MARK_TASK_SQL =
  "SELECT collaboration.mark_consultation_task($1, $2::uuid, $3::boolean) AS id";
// IDE-R19-SRV: the student's own marks, one row for each task in the order of the tasks.
const STUDENT_MARKS_SQL = `SELECT task_id, done, marked_at, given_name, family_name
  FROM collaboration.list_consultation_task_student_marks($1)`;
const MARK_TASK_AS_STUDENT_SQL =
  "SELECT collaboration.mark_consultation_task_by_student($1, $2::uuid, $3::boolean) AS id";

type Row = Record<string, unknown>;
type Name = { readonly givenName: string; readonly familyName: string } | null;

export type StudentMentorshipRow = {
  readonly mentorshipId: string;
  readonly assignmentId: string | null;
  readonly workType: string;
  readonly topic: string | null;
  readonly mentorId: string;
  readonly mentorName: Name;
  readonly startedAt: string;
  readonly openedBy: string;
};

export type MentorshipNotificationRow = {
  readonly id: string;
  readonly targetId: string;
  readonly workType: string;
  readonly topic: string | null;
  readonly mentorName: Name;
  readonly createdAt: string;
  readonly readAt: string | null;
  /** SRV-OBAV-ARHIVA-MENTOR: when the student archived it; null: in the inbox. */
  readonly archivedAt: string | null;
  /** Until when the student put it away; null: not snoozed, or the time has passed. */
  readonly snoozedUntil: string | null;
};

export type SlotDetailRow = {
  readonly id: string;
  readonly startsAt: string;
  readonly proposedAt: string;
  readonly state: string;
  readonly topic: string | null;
  readonly closing: { by: string; reason: string | null; at: string } | null;
  readonly preparation: {
    text: string;
    changedParagraphs: number;
    resolvedComments: number;
  } | null;
};

export type ConsultationTaskRow = {
  readonly id: string;
  readonly recordId: string;
  readonly position: number;
  readonly text: string;
  readonly done: boolean;
  readonly markedAt: string | null;
  readonly createdAt: string;
  /** SRV-ED-1: the kind of the agreed task; null when none was given. */
  readonly kind: ConsultationTaskKind | null;
  /** SRV-ED-1: the deadline, YYYY-MM-DD; null when none was given. */
  readonly dueOn: string | null;
};
export type ConsultationTaskKind = "agreement" | "student_task" | "teacher_task" | "open_question";
/** SRV-ED-1: what a new task may carry besides its text. */
export type ConsultationTaskDetail = {
  readonly kind: ConsultationTaskKind | null;
  readonly dueOn: string | null;
};

/** IDE-R19-SRV: what the student marked of an agreed task; apart from the teacher's mark. */
export type ConsultationTaskStudentMarkRow = {
  readonly taskId: string;
  readonly done: boolean;
  /** Null when the student never marked it. */
  readonly markedAt: string | null;
  /** Null when never marked, without a held name, or withheld from the teacher (anonymous grading). */
  readonly markedBy: Name;
};

export type SlotPreparation = {
  readonly text: string;
  readonly changedParagraphs: number;
  readonly resolvedComments: number;
};

const instant = (value: unknown): string => (value as Date).toISOString();
const maybeInstant = (value: unknown): string | null => (value === null ? null : instant(value));
const text = (value: unknown): string | null => (typeof value === "string" ? value : null);
const nameOf = (given: unknown, family: unknown): Name =>
  typeof given === "string" && typeof family === "string"
    ? { givenName: given, familyName: family }
    : null;

const slotOf = (row: Row): SlotDetailRow => ({
  id: row.id as string,
  startsAt: instant(row.starts_at),
  proposedAt: instant(row.proposed_at),
  state: row.state as string,
  topic: text(row.topic),
  closing:
    row.closed_by === null
      ? null
      : {
          by: row.closed_by as string,
          reason: text(row.closed_reason),
          at: instant(row.closed_at),
        },
  preparation:
    row.preparation_text === null
      ? null
      : {
          text: row.preparation_text as string,
          changedParagraphs: row.preparation_changed_paragraphs as number,
          resolvedComments: row.preparation_resolved_comments as number,
        },
});

const taskOf = (row: Row): ConsultationTaskRow => ({
  id: row.id as string,
  recordId: row.record_id as string,
  position: row.task_position as number,
  text: row.body as string,
  done: row.done as boolean,
  markedAt: maybeInstant(row.marked_at),
  createdAt: instant(row.created_at),
  kind: typeof row.kind === "string" ? (row.kind as ConsultationTaskKind) : null,
  dueOn: text(row.due_on),
});

const studentMarkOf = (row: Row): ConsultationTaskStudentMarkRow => ({
  taskId: row.task_id as string,
  done: row.done as boolean,
  markedAt: maybeInstant(row.marked_at),
  markedBy: nameOf(row.given_name, row.family_name),
});

/** A day that exists in the calendar, as YYYY-MM-DD (PostgreSQL would refuse another with 22008). */
function isDay(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(value);
  if (match === null) return false;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    year >= 1 &&
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

async function idOf(tx: Tx, sql: string, values: readonly unknown[]): Promise<string> {
  const { rows } = await tx.query<{ id: string }>(sql, values);
  if (rows.length !== 1 || typeof rows[0]!.id !== "string") throw new Error("expected one id");
  return rows[0]!.id;
}

async function slot(tx: Tx, documentId: string, id: string): Promise<SlotDetailRow> {
  const { rows } = await tx.query<Row>(SLOT_DETAILS_SQL, [documentId]);
  const row = rows.find((candidate) => candidate.id === id);
  if (row === undefined) throw new Error("written consultation slot not readable");
  return slotOf(row);
}

async function task(tx: Tx, documentId: string, id: string): Promise<ConsultationTaskRow> {
  const { rows } = await tx.query<Row>(TASKS_SQL, [documentId]);
  const row = rows.find((candidate) => candidate.id === id);
  if (row === undefined) throw new Error("written consultation task not readable");
  return taskOf(row);
}

export function createMentorshipConsultationStore(withActor: WithActor) {
  return {
    /** MK-7: the teacher opens a mentorship; the id of the new mentorship. */
    open: (token: string, studentId: string, workType: string, topic: string | null) =>
      withActor(token, (tx) => idOf(tx, OPEN_SQL, [studentId, workType, topic])),
    /** The caller's open mentorships as their student, newest first. */
    studentMentorships: (token: string) =>
      withActor(token, async (tx) => {
        const { rows } = await tx.query<Row>(STUDENT_MENTORSHIPS_SQL);
        return rows.map((row): StudentMentorshipRow => ({
          mentorshipId: row.mentorship_id as string,
          assignmentId: text(row.assignment_id),
          workType: row.work_type as string,
          topic: text(row.topic),
          mentorId: row.mentor_id as string,
          mentorName: nameOf(row.given_name, row.family_name),
          startedAt: instant(row.started_at),
          openedBy: row.opened_by as string,
        }));
      }),
    /**
     * The caller's own notices of an opening; up to 51 rows, one more than a page. SRV-OBAV-ARHIVA-
     * MENTOR: each with its archive and snooze, read by notification id in one call in the same
     * transaction (withStates); an archived or snoozed notice stays in the page, the client decides.
     */
    notifications: (token: string, before: string | null) =>
      withActor(token, async (tx): Promise<MentorshipNotificationRow[]> => {
        const { rows } = await tx.query<Row>(NOTIFICATIONS_SQL, [before]);
        const page = rows.map((row) => ({
          id: row.id as string,
          targetId: row.mentorship_id as string,
          workType: row.work_type as string,
          topic: text(row.topic),
          mentorName: nameOf(row.given_name, row.family_name),
          createdAt: instant(row.created_at),
          readAt: maybeInstant(row.read_at),
        }));
        // A failed state read is the server's (503), never a refusal and never an empty inbox.
        return withStates(tx, page).catch((error: unknown) => {
          throw new Error("notification states unavailable", { cause: error });
        });
      }),
    /** MK-3, MK-10: every slot of the work with topic, closing and preparation. */
    slots: (token: string, documentId: string) =>
      withWork(withActor, token, documentId, async (tx, { id }) => {
        const { rows } = await tx.query<Row>(SLOT_DETAILS_SQL, [id]);
        return rows.map(slotOf);
      }),
    request: (
      token: string,
      documentId: string,
      startsAt: string,
      topic: string | null,
      preparation: SlotPreparation | null,
      requestKey?: string,
    ) =>
      withWork(withActor, token, documentId, async (tx, work) => {
        const values = [
          work.id,
          startsAt,
          topic,
          preparation?.text ?? null,
          preparation?.changedParagraphs ?? null,
          preparation?.resolvedComments ?? null,
        ];
        const id =
          requestKey === undefined
            ? await idOf(tx, REQUEST_SQL, values)
            : await idOf(tx, REQUEST_WITH_KEY_SQL, [...values, requestKey]);
        return slot(tx, work.id, id);
      }),
    close: (
      token: string,
      documentId: string,
      slotId: string,
      action: string,
      reason: string | null,
    ) =>
      withWork(withActor, token, documentId, async (tx, work) => {
        const id = await idOf(tx, CLOSE_SQL, [work.id, slotId, action, reason]);
        return slot(tx, work.id, id);
      }),
    /** MK-5: the agreed tasks of the work's records. */
    tasks: (token: string, documentId: string) =>
      withWork(withActor, token, documentId, async (tx, { id }) => {
        const { rows } = await tx.query<Row>(TASKS_SQL, [id]);
        return rows.map(taskOf);
      }),
    addTask: (
      token: string,
      documentId: string,
      recordId: string,
      body: string,
      detail: ConsultationTaskDetail = { kind: null, dueOn: null },
      requestKey?: string,
    ) =>
      withWork(withActor, token, documentId, async (tx, work) => {
        // A day that does not exist is the same invalid input as one out of range.
        if (detail.dueOn !== null && !isDay(detail.dueOn)) {
          throw Object.assign(new Error("invalid input"), { code: "ZD422" });
        }
        const values = [work.id, recordId, body, detail.kind, detail.dueOn];
        const id =
          requestKey === undefined
            ? await idOf(tx, ADD_TASK_SQL, values)
            : await idOf(tx, ADD_TASK_WITH_KEY_SQL, [...values, requestKey]);
        return task(tx, work.id, id);
      }),
    markTask: (token: string, documentId: string, taskId: string, done: boolean) =>
      withWork(withActor, token, documentId, async (tx, work) => {
        const id = await idOf(tx, MARK_TASK_SQL, [work.id, taskId, done]);
        return task(tx, work.id, id);
      }),
    /** IDE-R19-SRV: the student's own mark of every agreed task, for either side of the work. */
    studentMarks: (token: string, documentId: string) =>
      withWork(withActor, token, documentId, async (tx, { id }) => {
        const { rows } = await tx.query<Row>(STUDENT_MARKS_SQL, [id]);
        return rows.map(studentMarkOf);
      }),
    markTaskAsStudent: (token: string, documentId: string, taskId: string, done: boolean) =>
      withWork(withActor, token, documentId, async (tx, work) => {
        const id = await idOf(tx, MARK_TASK_AS_STUDENT_SQL, [work.id, taskId, done]);
        const { rows } = await tx.query<Row>(STUDENT_MARKS_SQL, [work.id]);
        const row = rows.find((candidate) => candidate.task_id === id);
        if (row === undefined) throw new Error("written student mark not readable");
        return studentMarkOf(row);
      }),
  };
}
