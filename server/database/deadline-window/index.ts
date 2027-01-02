// OC-308: migration 20270102270000. The window after the deadline that an
// assignment gives everyone alike: a submission made in it is in time. The
// teacher of the assignment sets it (institution.set_assignment_deadline_window)
// and reads it back (app.teacher_assignment_deadline_window); a student of the
// assignment reads it with the deadline that holds for them
// (app.my_assignment_deadline_window). Who asks comes only from the session
// token; a refusal (ZD403, not_found) is not_found, the same as for an
// assignment that does not exist, and an id that is not a lowercase uuid is
// never sent. A change the database no longer allows (ZD409) is a conflict. A
// row the port cannot vouch for throws, so the route answers 503.

import type { WithActor } from "../index.ts";

export type DeadlineWindow = {
  /** 1 to 336; null without a window. */
  readonly windowHours: number | null;
  /** The deadline the window starts from: of everyone for the teacher, the own one for a student. */
  readonly dueAt: string;
  /** dueAt and the hours of the window; null without one. */
  readonly closesAt: string | null;
  /** Since when this stands; null when a window was never set. */
  readonly setAt: string | null;
};
export type DeadlineWindowResult =
  | { readonly status: "read"; readonly window: DeadlineWindow }
  | { readonly status: "unauthorized" | "not_found" | "invalid_input" | "conflict" };

export type DeadlineWindowPort = {
  /** The teacher of the assignment sets it; the window in force again changes nothing. */
  set(
    token: string,
    assignmentId: string,
    windowHours: number | null,
  ): Promise<DeadlineWindowResult>;
  /** A student of the assignment reads it. */
  read(token: string, assignmentId: string): Promise<DeadlineWindowResult>;
  /** The teacher of the assignment reads it back. */
  readAsTeacher(token: string, assignmentId: string): Promise<DeadlineWindowResult>;
};

const COLUMNS = `window_hours AS "windowHours", due_at AS "dueAt", set_at AS "setAt"`;
const SET_SQL = `SELECT ${COLUMNS}
  FROM institution.set_assignment_deadline_window($1::uuid, $2::integer)`;
const READ_SQL = `SELECT outcome, ${COLUMNS} FROM app.my_assignment_deadline_window($1::uuid)`;
const TEACHER_READ_SQL = `SELECT outcome, ${COLUMNS} FROM app.teacher_assignment_deadline_window($1::uuid)`;
const LOWER_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const HOUR_MS = 3_600_000;
const REFUSALS = new Map<unknown, "unauthorized" | "not_found" | "conflict" | "invalid_input">([
  ["ZD401", "unauthorized"],
  ["ZD403", "not_found"],
  ["ZD409", "conflict"],
  ["ZD422", "invalid_input"],
]);

type Row = { outcome?: unknown; windowHours?: unknown; dueAt?: unknown; setAt?: unknown };

const isTime = (value: unknown): value is Date =>
  value instanceof Date && !Number.isNaN(value.getTime());

function onlyRow(rows: readonly Row[]): Row {
  const row = rows.length === 1 ? rows[0] : undefined;
  if (row === undefined) throw new Error("Invalid deadline window response");
  return row;
}

function windowOf({ windowHours, dueAt, setAt }: Row): DeadlineWindow {
  if (
    !(windowHours === null || (Number.isInteger(windowHours) && (windowHours as number) > 0)) ||
    !isTime(dueAt) ||
    !(setAt === null || isTime(setAt)) ||
    (windowHours !== null && setAt === null)
  ) {
    throw new Error("Invalid deadline window response");
  }
  const hours = windowHours as number | null;
  return {
    windowHours: hours,
    dueAt: dueAt.toISOString(),
    closesAt: hours === null ? null : new Date(dueAt.getTime() + hours * HOUR_MS).toISOString(),
    setAt: setAt === null ? null : setAt.toISOString(),
  };
}

async function refused(run: () => Promise<DeadlineWindowResult>): Promise<DeadlineWindowResult> {
  try {
    return await run();
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code;
    const status = REFUSALS.get(code);
    if (status !== undefined) {
      return { status };
    }
    throw error;
  }
}

export function createDeadlineWindowPort(withActor: WithActor): DeadlineWindowPort {
  const readWith = async (
    sql: string,
    token: string,
    assignmentId: string,
  ): Promise<DeadlineWindowResult> => {
    if (!LOWER_UUID.test(assignmentId)) return { status: "not_found" };
    return refused(() =>
      withActor(token, async (tx) => {
        const row = onlyRow((await tx.query<Row>(sql, [assignmentId])).rows);
        if (row.outcome === "not_found") return { status: "not_found" as const };
        if (row.outcome !== "found") throw new Error("Invalid deadline window response");
        return { status: "read" as const, window: windowOf(row) };
      }),
    );
  };
  return {
    async set(token, assignmentId, windowHours) {
      if (!LOWER_UUID.test(assignmentId)) return { status: "not_found" };
      return refused(() =>
        withActor(token, async (tx) => {
          const { rows } = await tx.query<Row>(SET_SQL, [assignmentId, windowHours]);
          const window = windowOf(onlyRow(rows));
          // Confirmed inside the transaction, so another answer rolls the write back.
          if (window.windowHours !== windowHours) {
            throw new Error("Unconfirmed deadline window change");
          }
          return { status: "read" as const, window };
        }),
      );
    },
    read: (token, assignmentId) => readWith(READ_SQL, token, assignmentId),
    readAsTeacher: (token, assignmentId) => readWith(TEACHER_READ_SQL, token, assignmentId),
  };
}
