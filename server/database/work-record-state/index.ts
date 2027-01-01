// R-203: whether the record of a work could be confirmed, and from when to when
// it could not (app.read_work_record_state, 20270102130000). The database
// decides on every request who reads; no access and an unknown work are one
// not_found (C-23). Times leave only to the minute.
import type { WithActor } from "../index.ts";
import { withWork } from "../work-ref/index.ts";

const STATES = ["not_submitted", "checking", "complete", "incomplete", "unreadable"] as const;
export type WorkRecordStateName = (typeof STATES)[number];

export type WorkRecordState = (
  token: string,
  documentRef: string,
) => Promise<
  | {
      readonly status: "ok";
      readonly state: WorkRecordStateName;
      /** The part that is not confirmed; present exactly when the record is incomplete. */
      readonly affected: { readonly from: string; readonly to: string } | null;
    }
  | { readonly status: "unauthenticated" | "not_found" | "unavailable" }
>;

const READ = `SELECT state, affected_from AS "from", affected_to AS "to"
  FROM app.read_work_record_state($1)`;
const MINUTE_MS = 60_000;

const minuteOf = (time: Date) =>
  new Date(Math.floor(time.getTime() / MINUTE_MS) * MINUTE_MS).toISOString();

function stateOf(rows: readonly Record<string, unknown>[]) {
  const [row, ...others] = rows;
  const state = STATES.find((name) => name === row?.state);
  if (row === undefined || others.length > 0 || state === undefined) {
    throw new Error("Unexpected record state");
  }
  const { from, to } = row;
  if (state !== "incomplete") return { state, affected: null };
  if (!(from instanceof Date) || !(to instanceof Date)) throw new Error("Unexpected record state");
  return { state, affected: { from: minuteOf(from), to: minuteOf(to) } };
}

export function createWorkRecordState(withActor: WithActor): WorkRecordState {
  return async (token, documentRef) => {
    try {
      return await withWork(withActor, token, documentRef, async (tx, { id }) => {
        const { rows } = await tx.query<Record<string, unknown>>(READ, [id]);
        return { status: "ok" as const, ...stateOf(rows) };
      });
    } catch (error) {
      const code = error && typeof error === "object" ? Reflect.get(error, "code") : undefined;
      if (code === "ZD401") return { status: "unauthenticated" };
      if (code === "ZD403") return { status: "not_found" };
      return { status: "unavailable" };
    }
  };
}
