// SRV-2003 (Ductus#2052): the database port of the teacher's read of one work
// by the id the caller gave (app.teacher_work_shown, 20261227440000). One transaction:
// withWork finds the work the id stands for, then one RPC decides whether the caller may read the work:
// a work it does not name (not yours, not there, no relation) gives no row and
// the answer is one not_found (C-23). ZD401 is unauthenticated, anything else
// unavailable. A row of an unexpected shape is unavailable too. Nothing here
// reads the text of the work or writes anything.
import type { WithActor } from "../index.ts";
import { withWork } from "../work-ref/index.ts";

export const TEACHER_WORK_STATES = ["predano", "nije_predano", "nakon_roka", "ceka"] as const;
export type TeacherWorkState = (typeof TEACHER_WORK_STATES)[number];

export type TeacherWorkRead = {
  readonly documentId: string;
  readonly studentId: string;
  /** Given and family name; null when the account has no name pair. */
  readonly studentName: string | null;
  readonly assignmentId: string;
  readonly state: TeacherWorkState;
  readonly prevDocumentId: string | null;
  readonly nextDocumentId: string | null;
};

export type TeacherWorkOutcome =
  | { readonly status: "ok"; readonly work: TeacherWorkRead }
  | { readonly status: "unauthenticated" | "not_found" | "unavailable" };

export type TeacherWork = {
  get(token: string, documentId: string): Promise<TeacherWorkOutcome>;
};

// ANON-OCJENJIVANJE-SRV: app.teacher_work_shown answers with no name, and with the ids the
// caller may be told, while the work's assignment hides its students. Only the assistant's
// masking of personal names reads app.teacher_work_get (anonymousGrading "keep"): it needs
// the name to hide it from the provider and never shows it.
const readFrom = (source: "app.teacher_work_shown" | "app.teacher_work_get") =>
  "SELECT w.document_id, w.student_id::text AS student_id, w.given_name, w.family_name, " +
  "w.assignment_id::text AS assignment_id, w.state, w.prev_document_id, w.next_document_id " +
  `FROM ${source}($1) w`;
const SQL_HIDE = readFrom("app.teacher_work_shown");
const SQL_KEEP = readFrom("app.teacher_work_get");

export type TeacherWorkOptions = {
  /** "hide" (default): no name while graded anonymously; "keep": the name always. */
  readonly anonymousGrading?: "hide" | "keep";
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Thrown inside the transaction for a row of an unexpected shape. */
class Malformed extends Error {}

function codeOf(thrown: unknown): unknown {
  try {
    return thrown && typeof thrown === "object" && "code" in thrown ? thrown.code : undefined;
  } catch {
    return undefined;
  }
}

function idOrNull(value: unknown): string | null {
  if (value === null) return null;
  if (typeof value === "string" && value.length >= 1 && value.length <= 256) return value;
  throw new Malformed();
}

function nameOf(given: unknown, family: unknown): string | null {
  if (given === null && family === null) return null;
  if (typeof given !== "string" || typeof family !== "string") throw new Malformed();
  const name = `${given} ${family}`.trim();
  return name === "" ? null : name.slice(0, 256);
}

function toWork(row: Record<string, unknown>): TeacherWorkRead {
  const { student_id: studentId, assignment_id: assignmentId, state } = row;
  const known = TEACHER_WORK_STATES.find((candidate) => candidate === state);
  const documentId = idOrNull(row.document_id);
  if (
    documentId === null ||
    known === undefined ||
    typeof studentId !== "string" ||
    !UUID.test(studentId) ||
    typeof assignmentId !== "string" ||
    !UUID.test(assignmentId)
  ) {
    throw new Malformed();
  }
  return {
    documentId,
    studentId,
    studentName: nameOf(row.given_name, row.family_name),
    assignmentId,
    state: known,
    prevDocumentId: idOrNull(row.prev_document_id),
    nextDocumentId: idOrNull(row.next_document_id),
  };
}

export function createTeacherWork(
  withActor: WithActor,
  options: TeacherWorkOptions = {},
): TeacherWork {
  const keep = options.anonymousGrading === "keep";
  return {
    async get(token, documentId) {
      try {
        return await withWork(
          withActor,
          token,
          documentId,
          async (tx, { id, shownId }): Promise<TeacherWorkOutcome> => {
            const sql = keep ? SQL_KEEP : SQL_HIDE;
            const rows = (await tx.query<Record<string, unknown>>(sql, [id])).rows;
            if (rows.length === 0) return { status: "not_found" };
            if (rows.length !== 1) throw new Malformed();
            const work = toWork(rows[0]!);
            if (work.documentId !== (keep ? id : shownId)) throw new Malformed();
            return { status: "ok", work };
          },
        );
      } catch (thrown) {
        return codeOf(thrown) === "ZD401"
          ? { status: "unauthenticated" }
          : { status: "unavailable" };
      }
    },
  };
}
