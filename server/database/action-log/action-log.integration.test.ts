// KONZ-CITANJE-SRV: the scoped reads of the action record through the real
// reader into the logs database itself (db/logs/migrations in PGlite): the
// rows the writer appended come back per view as the database filters and
// masks them, and the reader takes every one of them. The scope that
// app.action_log_scope would give is passed by hand here (db/main/tests/
// 336-action-log-scope.sql holds the main side).
import { createFakeLogDatabase, type FakeLogDatabase } from "@ductura/test-fakes";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  ACTION_RECORD_ACTIONS,
  ACTION_RECORD_ACTOR_ROLES,
  ACTION_RECORD_SUBJECT_KINDS,
  ACTION_RECORD_SYSTEM_JOBS,
  actionRecordStoreFor,
  checkActionRecord,
  type ActionRecordRow,
} from "../../log/index.ts";

import {
  ACTION_LOG_ROW_ACTIONS,
  ACTION_LOG_ROW_ACTOR_ROLES,
  ACTION_LOG_ROW_SUBJECT_KINDS,
  ACTION_LOG_ROW_SYSTEM_JOBS,
  createActionLogReader,
  type ActionLogScope,
  type ActionLogView,
} from "./index.ts";

// Invented ids only.
const id = (suffix: string) => `00000000-0000-4000-8000-0000000000${suffix}`;
const ME = id("b1");
const PEER = id("b2");
const TEACHER = id("b3");
const ADMIN = id("b4");
const OTHER_ADMIN = id("b5");
const INSTITUTION = id("e1");
const COURSE = id("f1");
const WORK = id("f2");
const MY_SESSION = id("d1");

let fake: FakeLogDatabase;
const asWriter = {
  query: (text: string, values: unknown[]) =>
    fake.db.transaction(async (tx) => {
      await tx.exec("SET LOCAL ROLE ductus_logs_writer");
      return tx.query(text, values);
    }),
};
const asReader = (text: string, values: readonly unknown[]) =>
  fake.db.transaction(async (tx) => {
    await tx.exec("SET LOCAL ROLE ductus_logs_reader");
    return tx.query(text, [...values]);
  });
const noMain = () => Promise.reject(new Error("main is not asked here"));
const reader = createActionLogReader(noMain, asReader);

const account = (
  actorId: string,
  actorRole: string,
  action: string,
  subjectKind: string,
  subjectId: string,
  sessionId?: string,
) => ({
  actorKind: "account",
  actorId,
  actorRole,
  action,
  subjectKind,
  subjectId,
  requestId: id("c1"),
  ...(sessionId === undefined ? {} : { sessionId }),
});

beforeAll(async () => {
  fake = await createFakeLogDatabase();
  const store = actionRecordStoreFor(asWriter);
  for (const input of [
    account(ME, "student", "login_succeeded", "session", MY_SESSION, MY_SESSION),
    account(ME, "student", "access_denied", "work", WORK, MY_SESSION),
    account(TEACHER, "teacher", "work_read", "work", WORK, id("d3")),
    account(PEER, "student", "work_read", "work", WORK, id("d2")),
    account(ADMIN, "institution_admin", "session_revoked", "session", MY_SESSION, id("d4")),
    account(TEACHER, "teacher", "log_read", "course", COURSE),
    account(ADMIN, "institution_admin", "log_read", "institution", INSTITUTION),
    account(OTHER_ADMIN, "institution_admin", "log_read", "institution", id("e2")),
    { actorKind: "system", systemJob: "daily_root", action: "job_completed", subjectKind: "none" },
  ]) {
    const checked = checkActionRecord(input);
    expect(checked.ok).toBe(true);
    await store.append((checked as { value: ActionRecordRow }).value);
  }
});
afterAll(async () => {
  await fake.close();
});

const window = () => ({
  from: new Date(Date.now() - 60 * 60 * 1000),
  to: new Date(Date.now() + 60 * 1000),
  after: 0,
});
const scope = (
  viewerRole: ActionLogScope["viewerRole"],
  viewerId: string,
  accounts: string[],
  subjects: string[],
): ActionLogScope => ({ viewerId, viewerRole, institutionId: INSTITUTION, accounts, subjects });
const read = async (view: ActionLogView, s: ActionLogScope) =>
  (await reader.rows(view, s, window())).map(
    (row) =>
      `${row.action} ${row.actorId ?? "-"} ${row.subjectKind} r${row.requestId === null ? "-" : "+"} ` +
      `s${row.sessionId ?? "-"}`,
  );

describe("the reader's closed lists", () => {
  it("are the record's own", () => {
    expect([...ACTION_LOG_ROW_ACTIONS]).toEqual([...ACTION_RECORD_ACTIONS]);
    expect([...ACTION_LOG_ROW_ACTOR_ROLES]).toEqual([...ACTION_RECORD_ACTOR_ROLES]);
    expect([...ACTION_LOG_ROW_SYSTEM_JOBS]).toEqual([...ACTION_RECORD_SYSTEM_JOBS]);
    expect([...ACTION_LOG_ROW_SUBJECT_KINDS]).toEqual([...ACTION_RECORD_SUBJECT_KINDS]);
  });
});

describe("createActionLogReader over public.scoped_action_records", () => {
  it("the institution's view: staff and the system, no student, no other institution", async () => {
    const accounts = [ME, PEER, TEACHER, ADMIN];
    const s = scope("institution_admin", ADMIN, accounts, [INSTITUTION]);
    const expected = [
      `work_read ${TEACHER} work r+ s${id("d3")}`,
      `session_revoked ${ADMIN} session r+ s${id("d4")}`,
      `log_read ${TEACHER} course r+ s-`,
      `log_read ${ADMIN} institution r+ s-`,
      "job_completed - none r- s-",
    ];
    expect(await read("institution", s)).toEqual(expected);
    // The operator reads the same scope as the institution's.
    expect(await read("operator", { ...s, viewerRole: "operator" })).toEqual(expected);
  });

  it("the course's view: staff on the course and its works, without request or session", async () => {
    expect(await read("course", scope("teacher", TEACHER, [], [COURSE, WORK]))).toEqual([
      `work_read ${TEACHER} work r- s-`,
      `log_read ${TEACHER} course r- s-`,
    ]);
  });

  it("the own view: own login, who opened the work (another student unnamed), who revoked a session", async () => {
    expect(await read("own", scope("own", ME, [ME], [MY_SESSION, WORK]))).toEqual([
      `login_succeeded ${ME} session r- s${MY_SESSION}`,
      `work_read ${TEACHER} work r- s-`,
      "work_read - work r- s-",
      `session_revoked ${ADMIN} session r- s-`,
    ]);
  });

  it("an empty scope reads nothing, and the page goes on after the last seq", async () => {
    expect(await read("course", scope("teacher", TEACHER, [], []))).toEqual([]);
    const all = await reader.rows("own", scope("own", ME, [ME], [MY_SESSION, WORK]), window());
    const after = await reader.rows("own", scope("own", ME, [ME], [MY_SESSION, WORK]), {
      ...window(),
      after: all[1]!.seq,
    });
    expect(after.map((row) => row.seq)).toEqual(all.slice(2).map((row) => row.seq));
  });

  it("the database refuses a window of more than 31 days", async () => {
    const long = {
      from: new Date(Date.now() - 32 * 24 * 60 * 60 * 1000),
      to: new Date(),
      after: 0,
    };
    await expect(reader.rows("own", scope("own", ME, [ME], []), long)).rejects.toThrow();
  });
});
