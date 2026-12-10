// KONZ-ZAPIS-SRV: the action record through its real store into the logs
// database itself (the fake log database is db/logs/migrations in PGlite):
// the writer appends what checkActionRecord takes, the database refuses what
// it refuses, the operator reads it back in seq order, and the chain holds.
import { createFakeLogDatabase, type FakeLogDatabase } from "@ductura/test-fakes";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  ACTION_RECORD_ACTIONS,
  ACTION_RECORD_JOB_ACTIONS,
  ACTION_RECORD_SESSION_ACTIONS,
  ACTION_RECORD_TEACHING_ACTIONS,
  actionRecordStoreFor,
  checkActionRecord,
  createActionRecorder,
  type ActionRecordRow,
} from "./index.ts";

// Invented ids only.
const ACCOUNT = "00000000-0000-4000-8000-0000000000a1";
const SUBJECT = "00000000-0000-4000-8000-0000000000b1";
const REQUEST = "00000000-0000-4000-8000-0000000000c1";
const SESSION = "00000000-0000-4000-8000-0000000000d1";

let fake: FakeLogDatabase;
/** The logs database port as the server holds it: every query as ductus_logs_writer. */
const asWriter = {
  query: (text: string, values: unknown[]) =>
    fake.db.transaction(async (tx) => {
      await tx.exec("SET LOCAL ROLE ductus_logs_writer");
      return tx.query(text, values);
    }),
};
const asReader = async <T>(sql: string): Promise<T[]> =>
  fake.db.transaction(async (tx) => {
    await tx.exec("SET LOCAL ROLE ductus_logs_reader");
    return (await tx.query<T>(sql)).rows;
  });
const window =
  "public.operator_action_records(now() - interval '1 hour', now() + interval '1 minute')";

beforeAll(async () => {
  fake = await createFakeLogDatabase();
});
afterAll(async () => {
  await fake.close();
});

/** One record the checker takes, for every action of the list. */
function recordFor(action: string): Record<string, unknown> {
  if ((ACTION_RECORD_JOB_ACTIONS as readonly string[]).includes(action)) {
    return { actorKind: "system", systemJob: "backup", action, subjectKind: "none" };
  }
  const session = (ACTION_RECORD_SESSION_ACTIONS as readonly string[]).includes(action);
  // KONZ-NASTAVA-SRV: a teaching action is a teacher's, on a work (or an assignment).
  const teaching = (ACTION_RECORD_TEACHING_ACTIONS as readonly string[]).includes(action);
  return {
    actorKind: "account",
    actorId: ACCOUNT,
    actorRole: session ? "student" : teaching ? "teacher" : "operator",
    action,
    subjectKind:
      action === "app_state_changed" ? "app_state_change" : teaching ? "work" : "account",
    subjectId: action === "app_state_changed" ? 42 : SUBJECT,
    requestId: REQUEST,
    ...(session ? { sessionId: SESSION } : {}),
  };
}

describe("public.action_record through actionRecordStoreFor", () => {
  it("the database takes every action the checker takes, and the operator reads them back in order", async () => {
    const store = actionRecordStoreFor(asWriter);
    for (const action of ACTION_RECORD_ACTIONS) {
      const checked = checkActionRecord(recordFor(action));
      expect(checked.ok).toBe(true);
      await store.append((checked as { value: ActionRecordRow }).value);
    }
    const rows = await asReader<{ action: string; subjectId: string; sessionId: string | null }>(
      `SELECT action, subject_id AS "subjectId", session_id AS "sessionId" FROM ${window} ORDER BY seq`,
    );
    expect(rows.map((row) => row.action)).toEqual([...ACTION_RECORD_ACTIONS]);
    expect(rows.find((row) => row.action === "app_state_changed")?.subjectId).toBe("42");
    expect(rows.find((row) => row.action === "login_succeeded")?.sessionId).toBe(SESSION);
    expect(await asReader("SELECT * FROM public.action_record_chain_verify()")).toEqual([]);
  });

  it("the recorder appends without the caller waiting, and the database refuses what a broken checker would let by", async () => {
    const record = createActionRecorder({ store: actionRecordStoreFor(asWriter) });
    const before = (await asReader<{ n: number }>(`SELECT count(*)::int AS n FROM ${window}`))[0]!
      .n;
    expect(record(recordFor("log_read"))).toMatchObject({ ok: true });
    await expect
      .poll(
        async () =>
          (await asReader<{ n: number }>(`SELECT count(*)::int AS n FROM ${window}`))[0]!.n,
      )
      .toBe(before + 1);
    // A row the checker never builds: a login without its session.
    const unchecked = {
      ...(checkActionRecord(recordFor("log_read")) as { value: ActionRecordRow }).value,
    };
    await expect(
      actionRecordStoreFor(asWriter).append({ ...unchecked, action: "login_succeeded" }),
    ).rejects.toThrow(/action_record_session/u);
    // KONZ-NASTAVA-SRV: a grade by the operator, and one on an account (the student).
    await expect(
      actionRecordStoreFor(asWriter).append({ ...unchecked, action: "grade_given" }),
    ).rejects.toThrow(/action_record_teaching/u);
    await expect(
      actionRecordStoreFor(asWriter).append({
        ...unchecked,
        actorRole: "teacher",
        action: "grade_given",
      }),
    ).rejects.toThrow(/action_record_teaching/u);
  });
});
