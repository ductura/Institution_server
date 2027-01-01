import type { WithActor } from "../database/index.ts";

const NOTE_FIELDS = 'id, text, created_at AS "createdAt"';
const READ_NOTES = `SELECT ${NOTE_FIELDS}, r.revision FROM app.submission_notes($1::uuid)
    LEFT JOIN app.source_self_reports($1::uuid) r ON r.note_id = id ORDER BY created_at, id`;
const ADD_NOTE = `SELECT ${NOTE_FIELDS} FROM app.add_submission_note($1::uuid, $2::text)`;
const ADD_NOTE_WITH_KEY = `SELECT ${NOTE_FIELDS} FROM app.add_submission_note_with_key($1::uuid, $2::uuid, $3::text)`;
// R-146: one function for both; without a request key the key is NULL.
const ADD_SELF_REPORT = `SELECT ${NOTE_FIELDS}, revision FROM app.add_source_self_report($1::uuid, $2::uuid, $3::text)`;
const LOWER_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

type SubmissionNote = {
  id: string;
  text: string;
  createdAt: string;
  /** R-146: only on a self-report of an omitted source, the submitted revision it is about. */
  selfReport?: { revision: number };
};
type SubmissionNoteRow = { id: unknown; text: unknown; createdAt: unknown; revision?: unknown };
type NoteInput = {
  assignmentId: string;
  text: string;
  /** ARH-S9b: the key of one press of the button, in lower case; absent means a new request. */
  requestKey: string | undefined;
};
type AccessRefusal = { status: "unauthorized" | "not_found" };
type ReadNotes = { status: "read"; notes: SubmissionNote[] } | AccessRefusal;
type AddNote =
  { status: "added"; note: SubmissionNote } | AccessRefusal | { status: "invalid_input" };
type ReportSource = AddNote | { status: "work_not_submitted" | "conflict" };

function isSubmissionNoteId(value: unknown): value is string {
  return typeof value === "string" && value.length === 36 && LOWER_UUID.test(value);
}

function isSubmissionNoteText(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.trim().length > 0 &&
    !/[\uD800-\uDFFF]/u.test(value) &&
    !value.includes("\u0000") &&
    Array.from(value).length <= 600
  );
}

function noteInputOf(value: unknown): NoteInput | undefined {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).length !== (Object.hasOwn(value, "requestKey") ? 3 : 2) ||
    !Object.hasOwn(value, "assignmentId") ||
    !Object.hasOwn(value, "text")
  ) {
    return undefined;
  }
  const { assignmentId, text, requestKey: sentKey } = value as Record<string, unknown>;
  if (!isSubmissionNoteId(assignmentId) || !isSubmissionNoteText(text)) return undefined;
  if (!Object.hasOwn(value, "requestKey")) return { assignmentId, text, requestKey: undefined };
  const requestKey = typeof sentKey === "string" ? sentKey.toLowerCase() : sentKey;
  if (!isSubmissionNoteId(requestKey)) return undefined;
  return { assignmentId, text, requestKey };
}

function noteOf({ id, text, createdAt, revision }: SubmissionNoteRow): SubmissionNote {
  if (
    !isSubmissionNoteId(id) ||
    !isSubmissionNoteText(text) ||
    !(createdAt instanceof Date) ||
    !Number.isFinite(createdAt.getTime())
  ) {
    throw new Error("invalid submission note row");
  }
  const instant = createdAt.toISOString();
  if (instant.length !== 24) throw new Error("invalid submission note timestamp");
  const note = { id, text, createdAt: instant };
  if (revision === undefined || revision === null) return note;
  // pg returns a bigint as a string.
  const submitted = Number(revision);
  if (!Number.isSafeInteger(submitted) || submitted < 1)
    throw new Error("invalid self-report revision");
  return { ...note, selfReport: { revision: submitted } };
}

function accessRefusal(code: unknown): AccessRefusal | undefined {
  if (code === "ZD401") return { status: "unauthorized" };
  if (code === "ZD403") return { status: "not_found" };
  return undefined;
}

function sqlState(error: unknown): unknown {
  return error !== null && typeof error === "object" && "code" in error ? error.code : undefined;
}

function addRefusal(error: unknown): AccessRefusal | { status: "invalid_input" } {
  const code = sqlState(error);
  // ZD409 is only the request key with other content; student.submission-notes.post declares no 409.
  if (code === "ZD422" || code === "ZD409") return { status: "invalid_input" };
  const refusal = accessRefusal(code);
  if (refusal !== undefined) return refusal;
  throw error;
}

/** The session alone names the student, including on reads. */
export function createStudentNotes(withActor: WithActor) {
  return {
    async read(token: string, assignmentId: string): Promise<ReadNotes> {
      if (!isSubmissionNoteId(assignmentId)) return { status: "not_found" };
      try {
        return await withActor(token, async (tx) => {
          const { rows } = await tx.query<SubmissionNoteRow>(READ_NOTES, [assignmentId]);
          return { status: "read", notes: rows.map(noteOf) };
        });
      } catch (error) {
        const refusal = accessRefusal(sqlState(error));
        if (refusal !== undefined) return refusal;
        throw error;
      }
    },
    async add(token: string, body: unknown): Promise<AddNote> {
      const input = noteInputOf(body);
      if (input === undefined) return { status: "invalid_input" };
      const { assignmentId, text, requestKey } = input;
      try {
        return await withActor(token, async (tx) => {
          const { rows } =
            requestKey === undefined
              ? await tx.query<SubmissionNoteRow>(ADD_NOTE, [assignmentId, text])
              : await tx.query<SubmissionNoteRow>(ADD_NOTE_WITH_KEY, [
                  assignmentId,
                  requestKey,
                  text,
                ]);
          const row = rows[0];
          // Confirm the saved result inside the transaction so a malformed result rolls back.
          if (rows.length !== 1 || row?.text !== text)
            throw new Error("unconfirmed submission note");
          return { status: "added", note: noteOf(row) };
        });
      } catch (error) {
        return addRefusal(error);
      }
    },
    /** R-146: a source left out of the submitted work; the submission itself does not change. */
    async report(token: string, body: unknown): Promise<ReportSource> {
      const input = noteInputOf(body);
      if (input === undefined) return { status: "invalid_input" };
      const { assignmentId, text, requestKey } = input;
      try {
        return await withActor(token, async (tx) => {
          const { rows } = await tx.query<SubmissionNoteRow>(ADD_SELF_REPORT, [
            assignmentId,
            requestKey ?? null,
            text,
          ]);
          const row = rows[0];
          if (rows.length !== 1 || row?.text !== text) throw new Error("unconfirmed self-report");
          const note = noteOf(row);
          if (note.selfReport === undefined) throw new Error("self-report without a revision");
          return { status: "added", note };
        });
      } catch (error) {
        const code = sqlState(error);
        if (code === "ZD410") return { status: "work_not_submitted" };
        if (code === "ZD409") return { status: "conflict" };
        return addRefusal(error);
      }
    },
  };
}
