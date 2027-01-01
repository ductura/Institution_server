import { defaultOf, digestScheduleOf, reminderDays } from "../../domain/index.ts";
import type { WithActor } from "../index.ts";
import { namesWithheld, shownWorkIds } from "../work-ref/index.ts";

import { type Queryable, withStates } from "./states.ts";

const REMINDER_OFFSETS = "notifications.reminder_offsets";
const REMINDER_OFFSETS_SQL = `SELECT value FROM settings.read_values('personal', NULL)
  WHERE key = '${REMINDER_OFFSETS}'`;
// POST-SRV-SAZETAK: the caller's own rows the digest schedule reads (digestScheduleOf).
const DIGEST_SETTINGS_SQL = `SELECT key, value FROM settings.read_values('personal', NULL)
  WHERE key IN ('notifications.digest', 'notifications.digest_hour', 'locale.time_zone', 'locale.week_start')`;

// SRV-OBAV-ARHIVA (Ductus#2063; migration 20261221580000): the archive, the snooze and the muted
// kinds of the caller's own notifications, kept per account so they follow it on every device.
// Each list adds the state of its rows with withStates (./states.ts) in the same
// transaction (an id that is not the caller's own is left out there, so it reads as none). The
// changes are institution.archive_notification, snooze_notification, restore_notification and
// set_muted_notification_kinds; each checks the recipient itself (C-23) and writes the audit trail
// in the same call. ZD401 unauthorized, ZD403 not_found, ZD422 invalid_input are outcomes, never
// thrown; anything else is.
export type { NotificationState } from "./states.ts";
// Internal to the adapters (the mentorship list): not exported from server/database/index.ts.
export { withStates } from "./states.ts";
export type NotificationStateChange = "changed" | "unauthorized" | "not_found" | "invalid_input";
export type MutedKindsAnswer =
  | { readonly status: "read"; readonly kinds: string[] }
  | { readonly status: "unauthorized" | "invalid_input" };

function refusalOf(error: unknown): Exclude<NotificationStateChange, "changed"> | undefined {
  const code = (error as { code?: unknown } | null)?.code;
  if (code === "ZD401") return "unauthorized";
  if (code === "ZD403") return "not_found";
  if (code === "ZD422") return "invalid_input";
  return undefined;
}

async function outcome(run: () => Promise<unknown>): Promise<NotificationStateChange> {
  try {
    await run();
    return "changed";
  } catch (error) {
    const refusal = refusalOf(error);
    if (refusal !== undefined) return refusal;
    throw error;
  }
}

/**
 * The rows with the id of the work the caller may be shown; a row whose work the caller may not be
 * told about is left out.
 */
async function withShownWorks<T extends { documentId: string }>(
  tx: Queryable,
  rows: readonly T[],
): Promise<T[]> {
  const shown = await shownWorkIds(tx, [...new Set(rows.map((row) => row.documentId))]);
  return rows.flatMap((row) => {
    const documentId = shown.get(row.documentId);
    return documentId === undefined ? [] : [{ ...row, documentId }];
  });
}

/**
 * The rows without the student where the names of the assignment are withheld: the time of the
 * event stands beside the student, so the row gives the id of the notification instead, which
 * names nobody and is the same in no other row. A mentorship request is made by a named student.
 */
async function withShownStudents(
  tx: Queryable,
  rows: readonly WorkEventRow[],
): Promise<WorkEventRow[]> {
  const works = rows.filter((row) => row.kind !== "mentorship_requested");
  const withheld = new Set<string>();
  for (const assignmentId of new Set(works.map((row) => row.targetId)))
    if (await namesWithheld(tx, assignmentId)) withheld.add(assignmentId);
  return rows.map((row) =>
    row.kind !== "mentorship_requested" && withheld.has(row.targetId)
      ? { ...row, studentId: row.id }
      : row,
  );
}

const KIND_ORDER = [
  "comment_posted",
  "assignment_version",
  "submission_recorded",
  "course_handover",
  "deadline_reminder",
  "returned_for_revision",
  "mentorship_opened",
  "message_posted",
  "slot_requested",
  "slot_proposed",
  "questionnaire_opened",
  // NF-N-OBAV-SRV (migration 20261221830000): the kinds of the work-events list, at the end.
  "submission_received",
  "revision_sent",
  "mentorship_requested",
];
/**
 * The kinds of notifications.muted-kinds.get and .put as published; the newer kinds go only through
 * the muted-kinds-all routes, so the old pair neither shows nor drops them.
 */
const NEWER_KINDS = new Set(["submission_received", "revision_sent", "mentorship_requested"]);
const published = (kinds: readonly string[]): string[] =>
  kinds.filter((kind) => !NEWER_KINDS.has(kind));

/** Known kinds, each once, in the fixed order; anything else is not an answer. */
function kindsOf(value: unknown): string[] {
  if (!Array.isArray(value)) throw new Error("unexpected muted kinds");
  const kinds = KIND_ORDER.filter((kind) => value.includes(kind));
  if (kinds.length !== value.length || kinds.some((kind, i) => value[i] !== kind))
    throw new Error("unexpected muted kinds");
  return kinds;
}

async function mutedKinds(run: () => Promise<unknown>): Promise<MutedKindsAnswer> {
  try {
    return { status: "read", kinds: kindsOf(await run()) };
  } catch (error) {
    const refusal = refusalOf(error);
    if (refusal === "unauthorized" || refusal === "invalid_input") return { status: refusal };
    throw error;
  }
}

type Tx = Parameters<Parameters<WithActor>[1]>[0];

async function readMutedKinds(tx: Tx): Promise<unknown> {
  const result = await tx.query<{ kinds: unknown }>(
    "SELECT institution.muted_notification_kinds() AS kinds",
  );
  if (result.rows.length !== 1) throw new Error("unexpected muted kinds");
  return result.rows[0]?.kinds;
}

async function writeMutedKinds(tx: Tx, kinds: readonly string[]): Promise<string[]> {
  const result = await tx.query<{ kinds: unknown }>(
    "SELECT institution.set_muted_notification_kinds($1::text[]) AS kinds",
    [[...kinds]],
  );
  if (result.rows.length !== 1) throw new Error("unexpected muted kinds");
  const saved = kindsOf(result.rows[0]?.kinds);
  // Confirmed inside the transaction, so another answer rolls the write back.
  if (saved.length !== kinds.length || kinds.some((kind) => !saved.includes(kind)))
    throw new Error("unconfirmed muted kinds");
  return saved;
}

type NotificationRow = {
  id: string;
  kind: string;
  targetId: string;
  createdAt: Date;
  readAt: Date | null;
};

type RevisionRow = {
  id: string;
  targetId: string;
  documentId: string;
  comment: string;
  revisionDueAt: Date | null;
  createdAt: Date;
  readAt: Date | null;
};
/** A notification whose return the caller cannot read: the LEFT JOIN found no row. */
type UnreadableRevisionRow = Omit<RevisionRow, "documentId" | "comment"> & {
  documentId: null;
  comment: null;
};

type MessageSlotRow = {
  id: string;
  kind: string;
  targetId: string;
  documentId: string;
  slotId: string | null;
  createdAt: Date;
  readAt: Date | null;
};

type WorkEventRow = {
  id: string;
  kind: string;
  targetId: string;
  studentId: string;
  createdAt: Date;
  readAt: Date | null;
};

type CourseAnnouncementRow = {
  id: string;
  kind: string;
  targetId: string;
  courseId: string;
  createdAt: Date;
  readAt: Date | null;
};

type AssessmentObjectionRow = {
  id: string;
  kind: string;
  objectionId: string;
  assignmentId: string;
  documentId: string;
  event: string;
  createdAt: Date;
  readAt: Date | null;
};

type ConversationMessageNotificationRow = {
  id: string;
  kind: string;
  targetId: string;
  messageId: string;
  createdAt: Date;
  readAt: Date | null;
};

type RetentionWarningRow = {
  id: string;
  kind: string;
  targetId: string;
  documentId: string;
  deletesAt: Date;
  createdAt: Date;
  readAt: Date | null;
};

type DigestRow = {
  id: string;
  kind: string;
  frequency: string;
  periodStart: Date;
  rokovi: number;
  komentari: number;
  predaje: number;
  poruke: number;
  mentorstvo: number;
  ustanova: number;
  sustav: number;
  createdAt: Date;
  readAt: Date | null;
};

type DeadlineRequestNotificationRow = {
  id: string;
  kind: string;
  targetId: string;
  requestId: string;
  requestKind: string;
  state: string;
  proposedAt: Date;
  studentId: string;
  createdAt: Date;
  readAt: Date | null;
};

type RubricChangeNotificationRow = {
  id: string;
  kind: string;
  targetId: string;
  changeId: string;
  toVersion: number;
  createdAt: Date;
  readAt: Date | null;
};

type GradeNotificationRow = {
  id: string;
  kind: string;
  targetId: string;
  documentId: string;
  createdAt: Date;
  readAt: Date | null;
};

type QuestionnaireRow = {
  id: string;
  kind: string;
  targetId: string;
  courseId: string;
  createdAt: Date;
  readAt: Date | null;
};

type InstitutionAnnouncementRow = {
  id: string;
  kind: string;
  targetId: string;
  title: string;
  body: string;
  createdAt: Date;
  readAt: Date | null;
};

/** NF-A-OBAVIJEST-SRV: who an administrator's announcement goes to. */
export type InstitutionAnnouncementAudience =
  | { readonly audience: "teachers" | "students" }
  | { readonly audience: "study_year"; readonly studyYear: number }
  | { readonly audience: "course"; readonly courseId: string };
export type InstitutionAnnouncementDraft = InstitutionAnnouncementAudience & {
  readonly title: string;
  readonly body: string;
  /** ARH-S9b: the key of one press of the button, in lower case; absent means a new request. */
  readonly requestKey?: string;
};
export type InstitutionAnnouncementPosted =
  | {
      readonly status: "sent";
      readonly announcementId: string;
      readonly recipientCount: number;
      /**
       * The accounts told, for the server's e-mail only; never sent to the client. Empty for a
       * repeated request (requestKey): those accounts had their e-mail the first time.
       */
      readonly recipientIds: readonly string[];
      readonly createdAt: string;
      /**
       * Only for a repeated request: the e-mails the first call sent, null while that number is not
       * known (the first call has not recorded it yet, or never will).
       */
      readonly repeated?: { readonly emailSentCount: number | null };
    }
  | { readonly status: "unauthorized" | "forbidden" | "not_found" | "invalid_input" };

const POST_REFUSALS = new Map<
  unknown,
  "unauthorized" | "forbidden" | "not_found" | "invalid_input"
>([
  ["ZD401", "unauthorized"],
  ["ZD403", "forbidden"],
  ["ZD404", "not_found"],
  ["ZD422", "invalid_input"],
  // Only the request key with other content; the route declares no 409.
  ["ZD409", "invalid_input"],
]);

type PostedRow = {
  id: unknown;
  recipientCount: unknown;
  recipientIds: unknown;
  createdAt: unknown;
  /** Only from the function with a key. */
  emailSentCount?: unknown;
};

/** The one row of post_institution_announcement, checked; anything else is thrown. */
function postedOf(rows: readonly PostedRow[], keyed: boolean): InstitutionAnnouncementPosted {
  const row = rows.length === 1 ? rows[0] : undefined;
  if (
    row === undefined ||
    typeof row.id !== "string" ||
    !Number.isSafeInteger(row.recipientCount) ||
    (row.recipientCount as number) < 1 ||
    !Array.isArray(row.recipientIds) ||
    !(row.recipientIds.length === row.recipientCount || (keyed && row.recipientIds.length === 0)) ||
    !row.recipientIds.every((id) => typeof id === "string") ||
    !(row.createdAt instanceof Date) ||
    !Number.isFinite(row.createdAt.getTime())
  )
    throw new Error("unexpected institution announcement result");
  // A new announcement always has somebody to tell, so no accounts means a repeat.
  const repeated = row.recipientIds.length === 0;
  const sent = row.emailSentCount ?? null;
  if (
    sent !== null &&
    !(
      repeated &&
      Number.isSafeInteger(sent) &&
      (sent as number) >= 0 &&
      sent <= row.recipientCount!
    )
  )
    throw new Error("unexpected institution announcement result");
  return {
    status: "sent",
    announcementId: row.id,
    recipientCount: row.recipientCount as number,
    recipientIds: row.recipientIds as string[],
    createdAt: row.createdAt.toISOString(),
    ...(repeated ? { repeated: { emailSentCount: sent as number | null } } : {}),
  };
}

export function createNotifications(withActor: WithActor) {
  return {
    // POST-SRV-OBAVIJESTI-KANALI: the deadline reminder follows the caller's own
    // notifications.reminder_offsets, read with the caller's rights in the same transaction and
    // passed as the days (migration 20261223760000); no row is the catalogue's default.
    list: (token: string, before: string | null, reminderSeconds: number) =>
      withActor(token, async (tx) => {
        const offsets = await tx.query<{ value: unknown }>(REMINDER_OFFSETS_SQL);
        const days = reminderDays(
          offsets.rows.length === 0 ? defaultOf(REMINDER_OFFSETS) : offsets.rows[0]?.value,
        );
        const result = await tx.query<NotificationRow>(
          `SELECT id, kind, target_id AS "targetId", created_at AS "createdAt", read_at AS "readAt"
           FROM institution.list_notifications($1, $2, $3::integer[]) ORDER BY created_at DESC, id DESC`,
          [before, reminderSeconds, [...days]],
        );
        return withStates(
          tx,
          result.rows.map(({ createdAt, readAt, ...row }) => ({
            ...row,
            createdAt: createdAt.toISOString(),
            readAt: readAt === null ? null : readAt.toISOString(),
          })),
        );
      }),
    // SRV-1607: the notifications of work returned for revision. The inbox rows come from
    // institution.list_revision_notifications (the caller's own); the work, the comment
    // and the due date are read from the return itself with the caller's rights, so only
    // the student owner reads them. The LEFT JOIN keeps the function in every plan: an inner
    // join over an empty table skips it, and with it the refusal of a caller who is not signed
    // in. A row whose return the caller cannot read is left out. Up to 51 rows: one more than a page.
    listReturnedForRevision: (token: string, before: string | null) =>
      withActor(token, async (tx) => {
        const result = await tx.query<RevisionRow | UnreadableRevisionRow>(
          `SELECT n.id, n.target_id AS "targetId", r.document_id AS "documentId", r.comment,
                  r.revision_due_at AS "revisionDueAt", n.created_at AS "createdAt", n.read_at AS "readAt"
             FROM institution.list_revision_notifications($1) n
             LEFT JOIN evidence.submission_return r ON r.id = n.return_id
            ORDER BY n.created_at DESC, n.id DESC`,
          [before],
        );
        const readable = result.rows.filter((row): row is RevisionRow => row.documentId !== null);
        return withStates(
          tx,
          readable.map(({ createdAt, readAt, revisionDueAt, ...row }) => ({
            ...row,
            revisionDueAt: revisionDueAt === null ? null : revisionDueAt.toISOString(),
            createdAt: createdAt.toISOString(),
            readAt: readAt === null ? null : readAt.toISOString(),
          })),
        );
      }),
    // F4-MEN-R10-SRV: the notifications of a new message and of a slot that waits for an
    // answer. Identifiers only; institution.list_message_slot_notifications leaves a row out
    // when the caller no longer has the relation to the work. Up to 51 rows: one more than a page.
    listMessagesAndSlots: (token: string, before: string | null) =>
      withActor(token, async (tx) => {
        const result = await tx.query<MessageSlotRow>(
          `SELECT id, kind, target_id AS "targetId", document_id AS "documentId", slot_id AS "slotId",
                  created_at AS "createdAt", read_at AS "readAt"
             FROM institution.list_message_slot_notifications($1) ORDER BY created_at DESC, id DESC`,
          [before],
        );
        return withStates(
          tx,
          (await withShownWorks(tx, result.rows)).map(({ createdAt, readAt, ...row }) => ({
            ...row,
            createdAt: createdAt.toISOString(),
            readAt: readAt === null ? null : readAt.toISOString(),
          })),
        );
      }),
    // SRV-DS-OBAVIJESTI: the notifications that a questionnaire of the caller's course opened.
    // Identifiers only; institution.list_questionnaire_notifications leaves a row out when the
    // caller is no longer an active student of the course. Up to 51 rows: one more than a page.
    listQuestionnaires: (token: string, before: string | null) =>
      withActor(token, async (tx) => {
        const result = await tx.query<QuestionnaireRow>(
          `SELECT id, kind, target_id AS "targetId", course_id AS "courseId",
                  created_at AS "createdAt", read_at AS "readAt"
             FROM institution.list_questionnaire_notifications($1) ORDER BY created_at DESC, id DESC`,
          [before],
        );
        return withStates(
          tx,
          result.rows.map(({ createdAt, readAt, ...row }) => ({
            ...row,
            createdAt: createdAt.toISOString(),
            readAt: readAt === null ? null : readAt.toISOString(),
          })),
        );
      }),
    // NF-N-OBAV-SRV: the notifications of a submission, a revision sent for review and a
    // mentorship request, for the teacher told. Identifiers only;
    // institution.list_work_event_notifications leaves a row out when the caller no longer has
    // the relation it was made for. Up to 51 rows: one more than a page.
    listWorkEvents: (token: string, before: string | null) =>
      withActor(token, async (tx) => {
        const result = await tx.query<WorkEventRow>(
          `SELECT id, kind, target_id AS "targetId", student_id AS "studentId",
                  created_at AS "createdAt", read_at AS "readAt"
             FROM institution.list_work_event_notifications($1) ORDER BY created_at DESC, id DESC`,
          [before],
        );
        return withStates(
          tx,
          (await withShownStudents(tx, result.rows)).map(({ createdAt, readAt, ...row }) => ({
            ...row,
            createdAt: createdAt.toISOString(),
            readAt: readAt === null ? null : readAt.toISOString(),
          })),
        );
      }),
    // NF-N-OBJAVA-SRV: the notifications of a teacher's announcement, for the student told.
    // Identifiers only (the title and text are read with the student's announcements);
    // institution.list_course_announcement_notifications leaves a row out when the caller may no
    // longer read the announcement. Up to 51 rows: one more than a page.
    listCourseAnnouncements: (token: string, before: string | null) =>
      withActor(token, async (tx) => {
        const result = await tx.query<CourseAnnouncementRow>(
          `SELECT id, kind, target_id AS "targetId", course_id AS "courseId",
                  created_at AS "createdAt", read_at AS "readAt"
             FROM institution.list_course_announcement_notifications($1) ORDER BY created_at DESC, id DESC`,
          [before],
        );
        return withStates(
          tx,
          result.rows.map(({ createdAt, readAt, ...row }) => ({
            ...row,
            createdAt: createdAt.toISOString(),
            readAt: readAt === null ? null : readAt.toISOString(),
          })),
        );
      }),
    // NF-N-PRIGOVOR-SRV: the notifications of an objection to a published assessment, for the
    // teacher of the work told of it (filed) and the student owner told of the answer (answered).
    // Identifiers only (the text is read with the objection routes);
    // institution.list_assessment_objection_notifications leaves a row out when the caller no
    // longer has the relation to the work. Up to 51 rows: one more than a page.
    listAssessmentObjections: (token: string, before: string | null) =>
      withActor(token, async (tx) => {
        const result = await tx.query<AssessmentObjectionRow>(
          `SELECT id, kind, target_id AS "objectionId", assignment_id AS "assignmentId",
                  document_id AS "documentId", event, created_at AS "createdAt", read_at AS "readAt"
             FROM institution.list_assessment_objection_notifications($1) ORDER BY created_at DESC, id DESC`,
          [before],
        );
        return withStates(
          tx,
          (await withShownWorks(tx, result.rows)).map(({ createdAt, readAt, ...row }) => ({
            ...row,
            createdAt: createdAt.toISOString(),
            readAt: readAt === null ? null : readAt.toISOString(),
          })),
        );
      }),
    // PORUKE-SRV: the notifications of a new message in one of the caller's conversations.
    // Identifiers only (the text is read with the conversation's messages);
    // institution.list_conversation_notifications leaves a row out when the caller is not a member.
    // Up to 51 rows: one more than a page.
    listConversationMessages: (token: string, before: string | null) =>
      withActor(token, async (tx) => {
        const result = await tx.query<ConversationMessageNotificationRow>(
          `SELECT id, kind, target_id AS "targetId", message_id AS "messageId",
                  created_at AS "createdAt", read_at AS "readAt"
             FROM institution.list_conversation_notifications($1) ORDER BY created_at DESC, id DESC`,
          [before],
        );
        return withStates(
          tx,
          result.rows.map(({ createdAt, readAt, ...row }) => ({
            ...row,
            conversationId: row.targetId,
            createdAt: createdAt.toISOString(),
            readAt: readAt === null ? null : readAt.toISOString(),
          })),
        );
      }),
    // NF-S-ROK-BRISANJA-SRV: the caller's notifications that an own work will be deleted under its
    // retention period within 30 days. The first page (no cursor) makes the due ones, one per work;
    // institution.list_retention_warning_notifications leaves a row out when its work no longer has
    // a date. The work and its date only. Up to 51 rows: one more than a page.
    listRetentionWarnings: (token: string, before: string | null) =>
      withActor(token, async (tx) => {
        const result = await tx.query<RetentionWarningRow>(
          `SELECT id, kind, target_id AS "targetId", document_id AS "documentId",
                  deletes_at AS "deletesAt", created_at AS "createdAt", read_at AS "readAt"
             FROM institution.list_retention_warning_notifications($1) ORDER BY created_at DESC, id DESC`,
          [before],
        );
        return withStates(
          tx,
          result.rows.map(({ deletesAt, createdAt, readAt, ...row }) => ({
            ...row,
            deletesAt: deletesAt.toISOString(),
            createdAt: createdAt.toISOString(),
            readAt: readAt === null ? null : readAt.toISOString(),
          })),
        );
      }),
    // NF-S-PRODULJ-OBAV: the caller's notifications of requests for a longer deadline or a late
    // submission (a teacher: a student asked; a student: a teacher decided). The request, its kind,
    // its state now and the proposed time; never the reason or the response.
    // institution.list_deadline_request_notifications leaves a row out when its request is gone or
    // the caller has lost the relation. Up to 51 rows: one more than a page.
    listDeadlineRequests: (token: string, before: string | null) =>
      withActor(token, async (tx) => {
        const result = await tx.query<DeadlineRequestNotificationRow>(
          `SELECT id, kind, target_id AS "targetId", request_id AS "requestId",
                  request_kind AS "requestKind", state, proposed_at AS "proposedAt",
                  student_id AS "studentId", created_at AS "createdAt", read_at AS "readAt"
             FROM institution.list_deadline_request_notifications($1) ORDER BY created_at DESC, id DESC`,
          [before],
        );
        return withStates(
          tx,
          result.rows.map(({ proposedAt, createdAt, readAt, ...row }) => ({
            ...row,
            proposedAt: proposedAt.toISOString(),
            createdAt: createdAt.toISOString(),
            readAt: readAt === null ? null : readAt.toISOString(),
          })),
        );
      }),
    // RUBRIKA-STATISTIKA-SRV: the caller's notifications that a rubric was changed after grading.
    // Identifiers only; institution.list_rubric_change_notifications leaves a row out when the
    // caller is no longer a student of the assignment. Up to 51 rows: one more than a page.
    listRubricChanges: (token: string, before: string | null) =>
      withActor(token, async (tx) => {
        const result = await tx.query<RubricChangeNotificationRow>(
          `SELECT id, kind, target_id AS "targetId", change_id AS "changeId", to_version AS "toVersion",
                  created_at AS "createdAt", read_at AS "readAt"
             FROM institution.list_rubric_change_notifications($1) ORDER BY created_at DESC, id DESC`,
          [before],
        );
        return withStates(
          tx,
          result.rows.map(({ createdAt, readAt, ...row }) => ({
            ...row,
            createdAt: createdAt.toISOString(),
            readAt: readAt === null ? null : readAt.toISOString(),
          })),
        );
      }),
    // OC-28 and OC-16: the caller's notifications of a published and of a changed grade. Identifiers
    // only; institution.list_grade_notifications leaves a row out when the caller is no longer the
    // student of the work. Up to 51 rows: one more than a page.
    listGrades: (token: string, before: string | null) =>
      withActor(token, async (tx) => {
        const result = await tx.query<GradeNotificationRow>(
          `SELECT id, kind, target_id AS "targetId", document_id AS "documentId",
                  created_at AS "createdAt", read_at AS "readAt"
             FROM institution.list_grade_notifications($1) ORDER BY created_at DESC, id DESC`,
          [before],
        );
        return withStates(
          tx,
          result.rows.map(({ createdAt, readAt, ...row }) => ({
            ...row,
            createdAt: createdAt.toISOString(),
            readAt: readAt === null ? null : readAt.toISOString(),
          })),
        );
      }),
    // POST-SRV-SAZETAK: the caller's own digests. The caller's notifications.digest,
    // notifications.digest_hour, locale.time_zone and locale.week_start are read with the caller's
    // rights in the same transaction (no row is the catalogue's default) and passed to
    // institution.list_notification_digests, whose first page makes the digest of the current
    // period when it is due and not empty. Numbers per group only. Up to 51 rows: one more than a
    // page.
    listDigests: (token: string, before: string | null) =>
      withActor(token, async (tx) => {
        const settings = await tx.query<{ key: string; value: unknown }>(DIGEST_SETTINGS_SQL);
        const schedule = digestScheduleOf(settings.rows);
        const result = await tx.query<DigestRow>(
          `SELECT id, kind, frequency, period_start AS "periodStart", rokovi, komentari, predaje,
                  poruke, mentorstvo, ustanova, sustav, created_at AS "createdAt", read_at AS "readAt"
             FROM institution.list_notification_digests($1, $2, $3, $4, $5) ORDER BY created_at DESC, id DESC`,
          [before, schedule.frequency, schedule.hour, schedule.timeZone, schedule.weekStart],
        );
        return withStates(
          tx,
          result.rows.map(
            ({
              periodStart,
              createdAt,
              readAt,
              rokovi,
              komentari,
              predaje,
              poruke,
              mentorstvo,
              ustanova,
              sustav,
              ...row
            }) => ({
              ...row,
              periodStart: periodStart.toISOString(),
              unread: { rokovi, komentari, predaje, poruke, mentorstvo, ustanova, sustav },
              createdAt: createdAt.toISOString(),
              readAt: readAt === null ? null : readAt.toISOString(),
            }),
          ),
        );
      }),
    // NF-A-OBAVIJEST-SRV: the caller's own notifications of an administrator's announcement to the
    // institution, with the title and the text (the recipient's own). Up to 51 rows: one more than a
    // page.
    listInstitutionAnnouncements: (token: string, before: string | null) =>
      withActor(token, async (tx) => {
        const result = await tx.query<InstitutionAnnouncementRow>(
          `SELECT id, kind, target_id AS "targetId", title, body,
                  created_at AS "createdAt", read_at AS "readAt"
             FROM institution.list_institution_announcement_notifications($1) ORDER BY created_at DESC, id DESC`,
          [before],
        );
        return withStates(
          tx,
          result.rows.map(({ createdAt, readAt, ...row }) => ({
            ...row,
            createdAt: createdAt.toISOString(),
            readAt: readAt === null ? null : readAt.toISOString(),
          })),
        );
      }),
    // NF-A-OBAVIJEST-SRV: an administrator's announcement (institution.post_institution_announcement:
    // the role from the session, the audience from membership, the bound, the log). ZD401, ZD403,
    // ZD404 and ZD422 are outcomes, never thrown; anything else is.
    postInstitutionAnnouncement: async (
      token: string,
      draft: InstitutionAnnouncementDraft,
    ): Promise<InstitutionAnnouncementPosted> => {
      try {
        const rows = await withActor(token, async (tx) => {
          const keyed = draft.requestKey !== undefined;
          const result = await tx.query<PostedRow>(
            `SELECT id, recipient_count AS "recipientCount", recipient_ids AS "recipientIds",
                    created_at AS "createdAt"${keyed ? ', email_sent_count AS "emailSentCount"' : ""}
               FROM institution.${
                 keyed
                   ? "post_institution_announcement_with_key($6::uuid, $1, $2, $3::uuid, $4, $5)"
                   : "post_institution_announcement($1, $2, $3::uuid, $4, $5)"
               }`,
            [
              draft.audience,
              draft.audience === "study_year" ? draft.studyYear : null,
              draft.audience === "course" ? draft.courseId : null,
              draft.title,
              draft.body,
              ...(keyed ? [draft.requestKey] : []),
            ],
          );
          // Checked inside the transaction: an answer outside the shape rolls the post back.
          return postedOf(result.rows, keyed);
        });
        return rows;
      } catch (error) {
        const refusal = POST_REFUSALS.get((error as { code?: unknown } | null)?.code);
        if (refusal !== undefined) return { status: refusal };
        throw error;
      }
    },
    // ARH-S9b: the e-mails sent for the announcement under the key, recorded once after the sending,
    // for the answer to a repeat. Every refusal is thrown: the caller only logs it.
    recordInstitutionAnnouncementEmails: (
      token: string,
      requestKey: string,
      sent: number,
    ): Promise<void> =>
      withActor(token, async (tx) => {
        await tx.query("SELECT institution.record_institution_announcement_emails($1::uuid, $2)", [
          requestKey,
          sent,
        ]);
      }),
    markRead: (token: string, id: string) =>
      withActor(token, async (tx) => {
        const result = await tx.query<{ updated: boolean }>(
          "SELECT institution.read_notification($1) AS updated",
          [id],
        );
        const updated = result.rows[0]?.updated;
        if (result.rows.length !== 1 || typeof updated !== "boolean")
          throw new Error("unexpected notification read result");
        return updated;
      }),
    archive: (token: string, id: string) =>
      outcome(() =>
        withActor(token, (tx) =>
          tx.query("SELECT institution.archive_notification($1::uuid)", [id]),
        ),
      ),
    restore: (token: string, id: string) =>
      outcome(() =>
        withActor(token, (tx) =>
          tx.query("SELECT institution.restore_notification($1::uuid)", [id]),
        ),
      ),
    /** until: an instant the caller already checked; the database checks now < until <= now + 30 days. */
    snooze: (token: string, id: string, until: Date) =>
      outcome(() =>
        withActor(token, (tx) =>
          tx.query("SELECT institution.snooze_notification($1::uuid, $2::timestamptz)", [
            id,
            until.toISOString(),
          ]),
        ),
      ),
    /** The muted kinds as published: the newer kinds are left out (see muted-kinds-all). */
    mutedKinds: (token: string) =>
      mutedKinds(() =>
        withActor(token, async (tx) => published(kindsOf(await readMutedKinds(tx)))),
      ),
    /**
     * Replaces the muted kinds as published; a newer kind already muted stays muted, read and
     * written in one transaction. The answer leaves the newer kinds out.
     */
    setMutedKinds: (token: string, kinds: readonly string[]) =>
      mutedKinds(() =>
        withActor(token, async (tx) => {
          // The lock set_muted_notification_kinds takes, taken before the read: a muted-kinds-all
          // change of another tab cannot slip between the read and the write.
          await tx.query(
            "SELECT pg_advisory_xact_lock(hashtextextended('institution.notification_muted_kinds:' || app.current_user_id(), 0))",
          );
          const kept = kindsOf(await readMutedKinds(tx)).filter((kind) => NEWER_KINDS.has(kind));
          const wanted = [...kinds.filter((kind) => !NEWER_KINDS.has(kind)), ...kept];
          return published(await writeMutedKinds(tx, wanted));
        }),
      ),
    /** NF-N-OBAV-SRV: the muted kinds over every kind. */
    mutedKindsAll: (token: string) =>
      mutedKinds(() => withActor(token, async (tx) => kindsOf(await readMutedKinds(tx)))),
    /** The database keeps the fixed order and refuses an unknown kind or one named twice. */
    setMutedKindsAll: (token: string, kinds: readonly string[]) =>
      mutedKinds(() => withActor(token, (tx) => writeMutedKinds(tx, kinds))),
  };
}
