// SRV-KOD-POTVRDE (Ductus#2059, S-08): the "Kod potvrde" of the caller's own
// submission, for student.submission-confirmation-code.get. One withActor
// transaction, one STABLE statement over app.my_submission_confirmation_code,
// nothing written. The session determines the caller; another's, an unknown or
// a malformed assignment is not_found (C-23). code is null while there is no
// bound receipt. A row that is not exactly one of the two shapes, or a code
// outside the alphabet without I, L, O and U, is ROW_MALFORMED.
import type { Result } from "../domain/index.ts";

import {
  MY_SUBMISSION_STATE_DATABASE_ERROR,
  MY_SUBMISSION_STATE_NOT_FOUND,
  MY_SUBMISSION_STATE_ROW_MALFORMED,
  MY_SUBMISSION_STATE_UNAUTHENTICATED,
} from "./my-submission-state.ts";
import type { ActorTransaction, WithActor } from "./with-actor.ts";
import { namesWithheld, withStudent } from "./work-ref/index.ts";

export type MySubmissionConfirmationCodeReader = {
  /** The code, or null before the receipt is bound; not_found for anyone else's assignment. */
  read(token: string | undefined, assignmentId: string): Promise<Result<string | null>>;
  /**
   * Dizajn 27. 11., 1.1: the same code of `studentId` for a reader of that student's work
   * (app.teacher_submission_confirmation_code); every refusal (ZD403) is not_found.
   * The code names one submission for good, so it is null while the names are withheld.
   */
  teacherRead(
    token: string | undefined,
    assignmentId: string,
    studentId: string,
  ): Promise<Result<string | null>>;
};

const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CODE = /^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){3}$/;
const SQL = "SELECT outcome, code FROM app.my_submission_confirmation_code($1::uuid)";
const TEACHER_SQL =
  "SELECT 'found' AS outcome, app.teacher_submission_confirmation_code($1::uuid, $2::uuid) AS code";

function codeOf(thrown: unknown): string | undefined {
  try {
    const code = thrown && typeof thrown === "object" && "code" in thrown ? thrown.code : undefined;
    return typeof code === "string" ? code : undefined;
  } catch {
    return undefined;
  }
}

function resultOf(rows: unknown): Result<string | null> {
  const malformed = { ok: false, error: MY_SUBMISSION_STATE_ROW_MALFORMED } as const;
  if (!Array.isArray(rows) || rows.length !== 1) return malformed;
  const row: unknown = rows[0];
  if (typeof row !== "object" || row === null) return malformed;
  const outcome = Object.hasOwn(row, "outcome")
    ? (row as Record<string, unknown>)["outcome"]
    : null;
  const code = Object.hasOwn(row, "code") ? (row as Record<string, unknown>)["code"] : undefined;
  if (outcome === "not_found") {
    return code === null ? { ok: false, error: MY_SUBMISSION_STATE_NOT_FOUND } : malformed;
  }
  if (outcome !== "found") return malformed;
  if (code === null) return { ok: true, value: null };
  return typeof code === "string" && CODE.test(code) ? { ok: true, value: code } : malformed;
}

async function readCode(
  withActor: WithActor,
  token: string | undefined,
  ids: readonly string[],
  ask: (withActor: WithActor, token: string) => Promise<unknown>,
): Promise<Result<string | null>> {
  if (token === undefined || !TOKEN.test(token)) {
    return { ok: false, error: MY_SUBMISSION_STATE_UNAUTHENTICATED };
  }
  if (!ids.every((id) => UUID.test(id))) return { ok: false, error: MY_SUBMISSION_STATE_NOT_FOUND };
  let rows: unknown;
  try {
    rows = await ask(withActor, token);
  } catch (thrown) {
    const code = codeOf(thrown);
    if (code === "ZD401") return { ok: false, error: MY_SUBMISSION_STATE_UNAUTHENTICATED };
    // Only the reader's check raises ZD403; the student's read answers not_found itself.
    if (code === "ZD403" && ids.length === 2) {
      return { ok: false, error: MY_SUBMISSION_STATE_NOT_FOUND };
    }
    return { ok: false, error: MY_SUBMISSION_STATE_DATABASE_ERROR };
  }
  try {
    return resultOf(rows);
  } catch {
    return { ok: false, error: MY_SUBMISSION_STATE_ROW_MALFORMED };
  }
}

async function teacherCode(
  tx: ActorTransaction,
  assignmentId: string,
  studentId: string,
): Promise<unknown> {
  const { rows } = await tx.query(TEACHER_SQL, [assignmentId, studentId]);
  // Asked after the reader's check, so a refusal stays the same refusal.
  return (await namesWithheld(tx, assignmentId)) ? [{ outcome: "found", code: null }] : rows;
}

export function createMySubmissionConfirmationCodeReader(
  withActor: WithActor,
): MySubmissionConfirmationCodeReader {
  return {
    read: (token, assignmentId) =>
      readCode(withActor, token, [assignmentId], (actor, session) =>
        actor(session, async (tx) => (await tx.query(SQL, [assignmentId])).rows),
      ),
    teacherRead: (token, assignmentId, studentId) =>
      readCode(withActor, token, [assignmentId, studentId], (actor, session) =>
        withStudent(actor, session, { assignmentId, ref: studentId }, (tx, student) =>
          teacherCode(tx, assignmentId, student.id),
        ),
      ),
  };
}
