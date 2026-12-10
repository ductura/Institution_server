// NF-N-SKUPNO-SRV (Ductus#2064): the teacher of an assignment extends its deadline for a
// hand-picked set of its students (scope some) to the same time with the same reason. No new
// database object: each student gets a record of scope one through
// institution.extend_assignment_deadline, exactly as teacher.deadline-extension.post writes it.
//
// The whole request is one transaction, so a student the command refuses (ZD403: outside the
// assignment or the teacher's boundary, or a caller that is not its teacher) rolls back every
// record of the request and the answer is not_found. A student whose deadline in force is already
// at or after dueAt (ZD422; the input is checked here first, so that is its only cause) is skipped
// with that reason. A failed statement ends a PostgreSQL transaction and withActor allows no
// SAVEPOINT, so such a student ends the attempt: it is marked skipped and the transaction runs
// again without it. The command asks the relation (ZD403) before the time (ZD422), so a skipped
// student passed the relation check. Every attempt commits or skips one more student: at most
// studentIds.length + 1 attempts. The students most likely to be skipped (a visible extension at
// or after dueAt, or none at all) go first, so a skip costs an attempt of few statements.
import type { ActorTransaction, WithActor } from "../index.ts";

import {
  ADD_SQL,
  codeOf,
  extensionOf,
  instantInput,
  isId,
  LIST_SQL,
  refusalOf,
  type DeadlineExtension,
  type Refusal,
  type Row,
} from "./deadline-extensions.ts";

/** The most students of one request. */
export const DEADLINE_EXTENSION_SOME_LIMIT = 200;

const SOME_REASONS = new Set(["justified", "technical", "agreement"]);

export type DeadlineExtensionSomeInput = {
  readonly assignmentId: string;
  /** Distinct lowercase ids, in the order of the answer. */
  readonly studentIds: readonly string[];
  /** An instant as Date.toISOString writes it. */
  readonly dueAt: string;
  readonly reasonId: string;
};

export type DeadlineExtensionSomeItem =
  | {
      readonly studentId: string;
      readonly outcome: "extended";
      readonly extension: DeadlineExtension;
      readonly existingSubmissionsUnchanged: boolean;
    }
  | { readonly studentId: string; readonly outcome: "skipped"; readonly reason: "not_later" };

export type DeadlineExtensionSomeResult =
  | { readonly status: "added"; readonly items: readonly DeadlineExtensionSomeItem[] }
  | Refusal
  | { readonly status: "invalid_input" };

/** Thrown inside the transaction: the deadline in force for this student is not earlier than dueAt. */
class NotLater extends Error {
  readonly studentId: string;
  constructor(studentId: string) {
    super("deadline in force not earlier");
    this.studentId = studentId;
  }
}

type Written = { extension: DeadlineExtension; existingSubmissionsUnchanged: boolean };

/** The students in the order to write them: the likely skips first, otherwise as sent. */
async function orderOf(
  tx: ActorTransaction,
  assignmentId: string,
  studentIds: readonly string[],
  dueAt: string,
): Promise<string[]> {
  const { rows } = await tx.query<Row>(LIST_SQL, [assignmentId]);
  // The list is in the order of writing; the last one of a key is its newest.
  const latest = new Map<string | null, { at: number; dueAt: string }>();
  rows.forEach((row, at) => {
    const extension = extensionOf(row);
    latest.set(extension.studentId, { at, dueAt: extension.dueAt });
  });
  const rank = (studentId: string): number => {
    // The newest extension of the student or of all, as institution.effective_due_at reads it.
    const own = latest.get(studentId);
    const all = latest.get(null);
    const known = own === undefined ? all : all === undefined || own.at > all.at ? own : all;
    if (known === undefined) return 1;
    return known.dueAt >= dueAt ? 0 : 2;
  };
  return [...studentIds].sort((a, b) => rank(a) - rank(b));
}

export function createDeadlineExtensionsSome(withActor: WithActor) {
  return {
    /** The teacher of the assignment records an extension for each of the named students. */
    async addForSome(
      token: string,
      input: DeadlineExtensionSomeInput,
    ): Promise<DeadlineExtensionSomeResult> {
      const dueAt = instantInput(input.dueAt);
      const ids = input.studentIds;
      if (
        !isId(input.assignmentId) ||
        ids.length < 1 ||
        ids.length > DEADLINE_EXTENSION_SOME_LIMIT ||
        !ids.every(isId) ||
        new Set(ids).size !== ids.length ||
        dueAt === undefined ||
        !SOME_REASONS.has(input.reasonId)
      ) {
        return { status: "invalid_input" };
      }
      const skipped = new Set<string>();
      for (;;) {
        try {
          const written = await withActor(token, async (tx) => {
            const done = new Map<string, Written>();
            for (const studentId of await orderOf(tx, input.assignmentId, ids, dueAt)) {
              if (skipped.has(studentId)) continue;
              let rows: Row[];
              try {
                ({ rows } = await tx.query<Row>(ADD_SQL, [
                  input.assignmentId,
                  studentId,
                  dueAt,
                  input.reasonId,
                ]));
              } catch (error) {
                if (codeOf(error) === "ZD422") throw new NotLater(studentId);
                throw error;
              }
              const row = rows[0];
              // Confirmed inside the transaction, so an answer that is not this
              // extension rolls every write of the request back.
              if (
                rows.length !== 1 ||
                row === undefined ||
                row.studentId !== studentId ||
                row.reasonId !== input.reasonId ||
                typeof row.earlierSubmissions !== "boolean"
              ) {
                throw new Error("unconfirmed deadline extension");
              }
              const extension = extensionOf(row);
              if (extension.dueAt !== dueAt) throw new Error("unconfirmed deadline extension");
              done.set(studentId, {
                extension,
                existingSubmissionsUnchanged: row.earlierSubmissions,
              });
            }
            return done;
          });
          return {
            status: "added",
            items: ids.map((studentId): DeadlineExtensionSomeItem => {
              const record = written.get(studentId);
              if (record === undefined) {
                if (!skipped.has(studentId)) throw new Error("a student without an outcome");
                return { studentId, outcome: "skipped", reason: "not_later" };
              }
              return { studentId, outcome: "extended", ...record };
            }),
          };
        } catch (error) {
          if (error instanceof NotLater && !skipped.has(error.studentId)) {
            skipped.add(error.studentId);
            continue;
          }
          const refusal = refusalOf(codeOf(error));
          if (refusal !== undefined) return refusal;
          throw error;
        }
      }
    },
  };
}

export type DeadlineExtensionsSome = ReturnType<typeof createDeadlineExtensionsSome>;
