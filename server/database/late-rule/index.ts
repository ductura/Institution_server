// 5-M21-SRV (MASTER-5): migration 20261231040000. The rule of an assignment
// about a submission after its deadline: whether it is allowed, what follows
// from it in the teacher's words, and since when it stands. The teacher of the
// assignment sets it (institution.set_assignment_late_rule) and reads it back
// (app.teacher_assignment_late_rule); a student of the assignment reads it
// (app.my_assignment_late_rule). Migration 20261231050000: the submissions made
// after their deadline, with how late and the rule that stood at that deadline
// (app.my_late_submissions, app.teacher_late_submissions). Who asks comes only from the session token; a
// refusal (ZD403, not_found) is not_found, the same as for an assignment that
// does not exist, and an id that is not a lowercase uuid is never sent. A row
// the port cannot vouch for throws, so the route answers 503.

import { isRevisionText } from "../../domain/index.ts";
import type { WithActor } from "../index.ts";
import { namesWithheld, withStudent } from "../work-ref/index.ts";

export type LateRuleValue = {
  readonly lateSubmissionAllowed: boolean;
  /** What follows from a late submission, only shown, never applied; null for none. */
  readonly consequence: string | null;
};
export type LateRule = LateRuleValue & {
  /** ISO time since which the rule stands. */
  readonly setAt: string;
};
export type LateRuleResult =
  | { readonly status: "read"; readonly rule: LateRule }
  | { readonly status: "unauthorized" | "not_found" | "invalid_input" };

/** A submission made after the deadline that held for it. */
export type LateSubmissionView = {
  readonly submissionId: string;
  readonly attempt: number;
  readonly requestedAt: string;
  readonly dueAt: string;
  /** Whole seconds, rounded up. */
  readonly lateBySeconds: number;
  /** The rule at dueAt; null when none was recorded by then. */
  readonly rule: LateRule | null;
};
export type StudentLateSubmissions =
  | { readonly status: "read"; readonly submissions: readonly LateSubmissionView[] }
  | { readonly status: "unauthorized" | "not_found" };
export type TeacherLateSubmissions =
  | {
      readonly status: "read";
      readonly withheld: false;
      readonly submissions: readonly LateSubmissionView[];
    }
  /** The names of the assignment are hidden: whether anything was late may not leave. */
  | { readonly status: "read"; readonly withheld: true }
  | { readonly status: "unauthorized" | "not_found" };

export type LateRulePort = {
  /** The teacher of the assignment sets it, the text trimmed and in NFC; the rule in force again changes nothing. */
  set(token: string, assignmentId: string, value: LateRuleValue): Promise<LateRuleResult>;
  /** A student of the assignment reads it. */
  read(token: string, assignmentId: string): Promise<LateRuleResult>;
  /** The teacher of the assignment reads it back. */
  readAsTeacher(token: string, assignmentId: string): Promise<LateRuleResult>;
  /** The caller's own late submissions on the assignment. */
  late(token: string, assignmentId: string): Promise<StudentLateSubmissions>;
  /** One student's late submissions, for a reader of the work. */
  lateAsTeacher(
    token: string,
    assignmentId: string,
    studentId: string,
  ): Promise<TeacherLateSubmissions>;
};

const COLUMNS = `late_submission_allowed AS "allowed", consequence, set_at AS "setAt"`;
const SET_SQL = `SELECT ${COLUMNS}
  FROM institution.set_assignment_late_rule($1::uuid, $2::boolean, $3::text)`;
const READ_SQL = `SELECT outcome, ${COLUMNS} FROM app.my_assignment_late_rule($1::uuid)`;
const TEACHER_READ_SQL = `SELECT outcome, ${COLUMNS} FROM app.teacher_assignment_late_rule($1::uuid)`;
const LATE_COLUMNS = `submission_id::text AS "submissionId", attempt, requested_at AS "requestedAt", due_at AS "dueAt",
       late_submission_allowed AS "allowed", consequence, rule_set_at AS "setAt"`;
const LATE_SQL = `SELECT ${LATE_COLUMNS} FROM app.my_late_submissions($1::uuid)`;
const TEACHER_LATE_SQL = `SELECT ${LATE_COLUMNS} FROM app.teacher_late_submissions($1::uuid, $2::uuid)`;
const LOWER_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

type Row = { outcome?: unknown; allowed?: unknown; consequence?: unknown; setAt?: unknown };

function onlyRow(rows: readonly Row[]): Row {
  const row = rows.length === 1 ? rows[0] : undefined;
  if (row === undefined) throw new Error("Invalid late rule response");
  return row;
}

function ruleOf({ allowed, consequence, setAt }: Row): LateRule {
  if (
    typeof allowed !== "boolean" ||
    (consequence !== null && typeof consequence !== "string") ||
    !(setAt instanceof Date) ||
    Number.isNaN(setAt.getTime())
  ) {
    throw new Error("Invalid late rule response");
  }
  return { lateSubmissionAllowed: allowed, consequence, setAt: setAt.toISOString() };
}

type LateRow = Row & {
  submissionId?: unknown;
  attempt?: unknown;
  requestedAt?: unknown;
  dueAt?: unknown;
};

function lateOf(row: LateRow): LateSubmissionView {
  const { submissionId, attempt, requestedAt, dueAt } = row;
  if (
    typeof submissionId !== "string" ||
    !LOWER_UUID.test(submissionId) ||
    typeof attempt !== "number" ||
    !(requestedAt instanceof Date) ||
    !(dueAt instanceof Date) ||
    !(requestedAt.getTime() >= dueAt.getTime())
  ) {
    throw new Error("Invalid late submission response");
  }
  return {
    submissionId,
    attempt,
    requestedAt: requestedAt.toISOString(),
    dueAt: dueAt.toISOString(),
    // The database keeps microseconds: a click in the same millisecond is still late.
    lateBySeconds: Math.max(1, Math.ceil((requestedAt.getTime() - dueAt.getTime()) / 1000)),
    rule: row.setAt === null ? null : ruleOf(row),
  };
}

/** The text in NFC without outer blanks; undefined when it has no visible character. */
function textOf(consequence: string | null): string | null | undefined {
  if (consequence === null) return null;
  const text = consequence.normalize("NFC").trim();
  return isRevisionText(text) ? text : undefined;
}

type Refused = { readonly status: "unauthorized" | "not_found" | "invalid_input" };

function refusalOf(error: unknown): Refused | undefined {
  const code = (error as { code?: unknown } | null)?.code;
  if (code === "ZD401") return { status: "unauthorized" };
  if (code === "ZD403") return { status: "not_found" };
  if (code === "ZD422") return { status: "invalid_input" };
  return undefined;
}

async function refused<T>(run: () => Promise<T>): Promise<T | Refused> {
  try {
    return await run();
  } catch (error) {
    const refusal = refusalOf(error);
    if (refusal !== undefined) return refusal;
    throw error;
  }
}

/** As refused, for a read, which has no input of its own to refuse. */
async function refusedRead<T>(
  run: () => Promise<T>,
): Promise<T | { readonly status: "unauthorized" | "not_found" }> {
  try {
    return await run();
  } catch (error) {
    const status = refusalOf(error)?.status;
    if (status === "unauthorized" || status === "not_found") return { status };
    throw error;
  }
}

export function createLateRulePort(withActor: WithActor): LateRulePort {
  /** One read of the rule: found with its value, or not_found. */
  const readWith = async (
    sql: string,
    token: string,
    assignmentId: string,
  ): Promise<LateRuleResult> => {
    if (!LOWER_UUID.test(assignmentId)) return { status: "not_found" };
    return refused(() =>
      withActor(token, async (tx) => {
        const row = onlyRow((await tx.query<Row>(sql, [assignmentId])).rows);
        if (row.outcome === "not_found") return { status: "not_found" as const };
        if (row.outcome !== "found") throw new Error("Invalid late rule response");
        return { status: "read" as const, rule: ruleOf(row) };
      }),
    );
  };
  return {
    async set(token, assignmentId, { lateSubmissionAllowed, consequence: given }) {
      if (!LOWER_UUID.test(assignmentId)) return { status: "not_found" };
      const consequence = textOf(given);
      if (consequence === undefined) return { status: "invalid_input" };
      return refused(() =>
        withActor(token, async (tx) => {
          const { rows } = await tx.query<Row>(SET_SQL, [
            assignmentId,
            lateSubmissionAllowed,
            consequence,
          ]);
          const rule = ruleOf(onlyRow(rows));
          // Confirmed inside the transaction, so another answer rolls the write back.
          if (
            rule.lateSubmissionAllowed !== lateSubmissionAllowed ||
            rule.consequence !== consequence
          ) {
            throw new Error("Unconfirmed late rule change");
          }
          return { status: "read" as const, rule };
        }),
      );
    },
    read: (token, assignmentId) => readWith(READ_SQL, token, assignmentId),
    readAsTeacher: (token, assignmentId) => readWith(TEACHER_READ_SQL, token, assignmentId),
    async late(token, assignmentId) {
      if (!LOWER_UUID.test(assignmentId)) return { status: "not_found" };
      return refusedRead(() =>
        withActor(token, async (tx) => {
          const { rows } = await tx.query<LateRow>(LATE_SQL, [assignmentId]);
          return { status: "read" as const, submissions: rows.map(lateOf) };
        }),
      );
    },
    async lateAsTeacher(token, assignmentId, studentId) {
      if (!LOWER_UUID.test(assignmentId) || !LOWER_UUID.test(studentId)) {
        return { status: "not_found" };
      }
      return refusedRead(() =>
        withStudent(withActor, token, { assignmentId, ref: studentId }, async (tx, student) => {
          const { rows } = await tx.query<LateRow>(TEACHER_LATE_SQL, [assignmentId, student.id]);
          // Read after the submissions, so names hidden meanwhile are never given.
          return (await namesWithheld(tx, assignmentId))
            ? { status: "read" as const, withheld: true as const }
            : {
                status: "read" as const,
                withheld: false as const,
                submissions: rows.map(lateOf),
              };
        }),
      );
    },
  };
}
