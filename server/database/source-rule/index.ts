// ED-NOV-16-SRV: migration 20261231090000. The types of sources the
// instructions of an assignment allow, with a note, and since when they stand:
// the teacher of the assignment sets them
// (institution.set_assignment_source_rule) and reads them back
// (app.teacher_assignment_source_rule); a student of the assignment reads them
// (app.my_assignment_source_rule). Only shown: nothing about a work or a
// submission reads them here. Who asks comes only from the session token; a
// refusal (ZD403, not_found) is not_found, the same as for an assignment that
// does not exist, and an id that is not a lowercase uuid is never sent. A row
// the port cannot vouch for throws, so the route answers 503.

import { isRevisionText } from "../../domain/index.ts";
import type { WithActor } from "../index.ts";

export type SourceRuleValue = {
  /** Names of source types of document v5; empty for every type. */
  readonly allowedTypes: readonly string[];
  readonly note: string | null;
};
export type SourceRule = SourceRuleValue & {
  /** ISO time since which the rule stands; null when none was ever set. */
  readonly setAt: string | null;
};
export type SourceRuleResult =
  | { readonly status: "read"; readonly rule: SourceRule }
  | { readonly status: "unauthorized" | "not_found" | "invalid_input" };

export type SourceRulePort = {
  /** The teacher of the assignment sets it, the note trimmed and in NFC; the rule in force again changes nothing. */
  set(token: string, assignmentId: string, value: SourceRuleValue): Promise<SourceRuleResult>;
  /** A student of the assignment reads it. */
  read(token: string, assignmentId: string): Promise<SourceRuleResult>;
  /** The teacher of the assignment reads it back. */
  readAsTeacher(token: string, assignmentId: string): Promise<SourceRuleResult>;
};

const COLUMNS = `allowed_types AS "allowedTypes", note, set_at AS "setAt"`;
const SET_SQL = `SELECT ${COLUMNS}
  FROM institution.set_assignment_source_rule($1::uuid, $2::text[], $3::text)`;
const READ_SQL = `SELECT outcome, ${COLUMNS} FROM app.my_assignment_source_rule($1::uuid)`;
const TEACHER_READ_SQL = `SELECT outcome, ${COLUMNS} FROM app.teacher_assignment_source_rule($1::uuid)`;
const LOWER_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

type Row = { outcome?: unknown; allowedTypes?: unknown; note?: unknown; setAt?: unknown };

function onlyRow(rows: readonly Row[]): Row {
  const row = rows.length === 1 ? rows[0] : undefined;
  if (row === undefined) throw new Error("Invalid source rule response");
  return row;
}

function ruleOf({ allowedTypes, note, setAt }: Row): SourceRule {
  if (
    !Array.isArray(allowedTypes) ||
    !allowedTypes.every((type) => typeof type === "string") ||
    (note !== null && typeof note !== "string") ||
    (setAt !== null && (!(setAt instanceof Date) || Number.isNaN(setAt.getTime()))) ||
    (setAt === null && (allowedTypes.length > 0 || note !== null))
  ) {
    throw new Error("Invalid source rule response");
  }
  return { allowedTypes, note, setAt: setAt === null ? null : setAt.toISOString() };
}

/** The note in NFC without outer blanks; undefined when it has no visible character. */
function noteOf(given: string | null): string | null | undefined {
  if (given === null) return null;
  const note = given.normalize("NFC").trim();
  return isRevisionText(note) ? note : undefined;
}

async function refused(run: () => Promise<SourceRuleResult>): Promise<SourceRuleResult> {
  try {
    return await run();
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code;
    if (code === "ZD401") return { status: "unauthorized" };
    if (code === "ZD403") return { status: "not_found" };
    if (code === "ZD422") return { status: "invalid_input" };
    throw error;
  }
}

export function createSourceRulePort(withActor: WithActor): SourceRulePort {
  const readWith = async (
    sql: string,
    token: string,
    assignmentId: string,
  ): Promise<SourceRuleResult> => {
    if (!LOWER_UUID.test(assignmentId)) return { status: "not_found" };
    return refused(() =>
      withActor(token, async (tx) => {
        const row = onlyRow((await tx.query<Row>(sql, [assignmentId])).rows);
        if (row.outcome === "not_found") return { status: "not_found" };
        if (row.outcome !== "found") throw new Error("Invalid source rule response");
        return { status: "read", rule: ruleOf(row) };
      }),
    );
  };
  return {
    async set(token, assignmentId, { allowedTypes, note: given }) {
      if (!LOWER_UUID.test(assignmentId)) return { status: "not_found" };
      const note = noteOf(given);
      if (note === undefined) return { status: "invalid_input" };
      return refused(() =>
        withActor(token, async (tx) => {
          const { rows } = await tx.query<Row>(SET_SQL, [assignmentId, allowedTypes, note]);
          const rule = ruleOf(onlyRow(rows));
          // Confirmed inside the transaction, so another answer rolls the write back.
          if (rule.note !== note || rule.allowedTypes.join() !== allowedTypes.join()) {
            throw new Error("Unconfirmed source rule change");
          }
          return { status: "read", rule };
        }),
      );
    },
    read: (token, assignmentId) => readWith(READ_SQL, token, assignmentId),
    readAsTeacher: (token, assignmentId) => readWith(TEACHER_READ_SQL, token, assignmentId),
  };
}
