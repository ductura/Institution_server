// The agreed tasks of the mentorship consultation store over a fake withActor
// (SRV-ED-1): the statements and parameters, the kind and deadline read with
// the task, a day that does not exist refused before the database. Every value is invented.
import { describe, expect, it } from "vitest";

import { withRefs } from "../../../test-support/work-ref/index.ts";
import type { ActorTransaction, WithActor } from "../index.ts";
import { createMentorshipConsultationStore } from "./index.ts";

const TOKEN = "izmisljeni-token-nastavnika-000000000000001";
const DOCUMENT = "izmisljeni-rad-0001";
const RECORD = "6a5b4c3d-2e1f-4a0b-9c8d-7e6f5a4b3c11";
const TASK = "6a5b4c3d-2e1f-4a0b-9c8d-7e6f5a4b3c41";
const AT = new Date("2026-12-04T12:00:00.000Z");

/** A database row: the camelCase keys of the test become the snake_case columns. */
const dbRow = (values: Record<string, unknown>) =>
  Object.fromEntries(
    Object.entries(values).map(([key, value]) => [
      key.replace(/[A-Z]/gu, (c) => `_${c.toLowerCase()}`),
      value,
    ]),
  );
const taskRow = (extra: Record<string, unknown> = {}) =>
  dbRow({
    id: TASK,
    recordId: RECORD,
    taskPosition: 1,
    body: "Izmišljeni zadatak.",
    done: false,
    markedAt: null,
    createdAt: AT,
    kind: null,
    dueOn: null,
    ...extra,
  });

/** The write answers its id; the list statement answers `rows`. */
function fake(rows: Record<string, unknown>[]) {
  const seen: { sql: string; values: readonly unknown[] }[] = [];
  const withActor = (async (_token, fn) =>
    fn({
      async query(sql: string, values: readonly unknown[] = []) {
        seen.push({ sql, values });
        const answer = /list_consultation_task(?:s|_student_marks)\(/u.test(sql)
          ? rows
          : [{ id: TASK }];
        return { rows: answer, rowCount: answer.length };
      },
    } as unknown as ActorTransaction)) as WithActor;
  return { store: createMentorshipConsultationStore(withRefs(withActor)), seen };
}

describe("tasks", () => {
  it("reads each task with its kind and deadline, null where it has none", async () => {
    const { store, seen } = fake([
      taskRow(),
      taskRow({ id: RECORD, kind: "agreement", dueOn: "2026-12-20" }),
      taskRow({ id: DOCUMENT, kind: null, dueOn: "2026-12-21" }),
    ]);
    const tasks = await store.tasks(TOKEN, DOCUMENT);
    expect(tasks.map((t) => [t.kind, t.dueOn])).toEqual([
      [null, null],
      ["agreement", "2026-12-20"],
      [null, "2026-12-21"],
    ]);
    expect(seen[0]?.sql).toContain("list_consultation_task_details($1)");
    expect(seen[0]?.sql).toContain("LEFT JOIN");
    expect(seen[0]?.values).toEqual([DOCUMENT]);
  });
});

describe("the student's own mark (IDE-R19-SRV)", () => {
  const markRow = (extra: Record<string, unknown> = {}) =>
    dbRow({
      taskId: TASK,
      done: true,
      markedAt: AT,
      givenName: "Ana",
      familyName: "Izmišljena",
      ...extra,
    });

  it("reads who and when, and null for both where the student marked nothing", async () => {
    const { store, seen } = fake([
      markRow(),
      markRow({ done: false, markedAt: null, givenName: null, familyName: null }),
    ]);
    expect(await store.studentMarks(TOKEN, DOCUMENT)).toEqual([
      {
        taskId: TASK,
        done: true,
        markedAt: "2026-12-04T12:00:00.000Z",
        markedBy: { givenName: "Ana", familyName: "Izmišljena" },
      },
      { taskId: TASK, done: false, markedAt: null, markedBy: null },
    ]);
    expect(seen[0]?.sql).toContain("collaboration.list_consultation_task_student_marks($1)");
    expect(seen[0]?.values).toEqual([DOCUMENT]);
  });

  it("keeps the time of a mark whose name the reader does not get", async () => {
    const { store } = fake([markRow({ givenName: null, familyName: null })]);
    expect(await store.studentMarks(TOKEN, DOCUMENT)).toEqual([
      { taskId: TASK, done: true, markedAt: "2026-12-04T12:00:00.000Z", markedBy: null },
    ]);
  });

  it("marks through the student's function and answers the mark as listed", async () => {
    const { store, seen } = fake([markRow({ taskId: RECORD, done: false }), markRow()]);
    const mark = await store.markTaskAsStudent(TOKEN, DOCUMENT, TASK, true);
    expect(seen[0]?.sql).toContain(
      "collaboration.mark_consultation_task_by_student($1, $2::uuid, $3::boolean)",
    );
    expect(seen[0]?.values).toEqual([DOCUMENT, TASK, true]);
    expect(mark).toMatchObject({ taskId: TASK, done: true });
  });

  it("fails when the written mark cannot be read back", async () => {
    const { store } = fake([]);
    await expect(store.markTaskAsStudent(TOKEN, DOCUMENT, TASK, true)).rejects.toThrow(
      "written student mark not readable",
    );
  });
});

describe("addTask", () => {
  it("calls the v2 function with the kind and the deadline and answers the task as listed", async () => {
    const { store, seen } = fake([taskRow({ kind: "teacher_task", dueOn: "2026-12-20" })]);
    const task = await store.addTask(TOKEN, DOCUMENT, RECORD, "Izmišljeni zadatak.", {
      kind: "teacher_task",
      dueOn: "2026-12-20",
    });
    expect(seen[0]?.sql).toContain(
      "collaboration.add_consultation_task_v2($1, $2::uuid, $3::text, $4::text, $5::date)",
    );
    expect(seen[0]?.values).toEqual([
      DOCUMENT,
      RECORD,
      "Izmišljeni zadatak.",
      "teacher_task",
      "2026-12-20",
    ]);
    expect(task).toMatchObject({ id: TASK, kind: "teacher_task", dueOn: "2026-12-20" });
  });

  it("sends the request key last to the function that takes it (ARH-S9b)", async () => {
    const requestKey = "6a5b4c3d-2e1f-4a0b-9c8d-7e6f5a4b3c99";
    const { store, seen } = fake([taskRow()]);
    await store.addTask(TOKEN, DOCUMENT, RECORD, "Zadatak.", undefined, requestKey);
    expect(seen[0]?.sql).toContain("collaboration.add_consultation_task_with_key(");
    expect(seen[0]?.values).toEqual([DOCUMENT, RECORD, "Zadatak.", null, null, requestKey]);
  });

  it("sends nulls for a plain task", async () => {
    const { store, seen } = fake([taskRow()]);
    const task = await store.addTask(TOKEN, DOCUMENT, RECORD, "Zadatak.");
    expect(seen[0]?.values).toEqual([DOCUMENT, RECORD, "Zadatak.", null, null]);
    expect(task).toMatchObject({ kind: null, dueOn: null });
  });

  it("refuses a day that does not exist with ZD422 before any statement", async () => {
    for (const dueOn of [
      "2026-02-30",
      "2026-13-01",
      "2026-00-10",
      "2026-04-31",
      "2027-02-29",
      "0000-01-01",
      "20.12.2026",
      "2026-1-1",
      "",
    ]) {
      const { store, seen } = fake([taskRow()]);
      await expect(
        store.addTask(TOKEN, DOCUMENT, RECORD, "Zadatak.", { kind: null, dueOn }),
      ).rejects.toMatchObject({ code: "ZD422" });
      expect(seen).toEqual([]);
    }
  });

  it("accepts a leap day and the last day of a month", async () => {
    for (const dueOn of ["2028-02-29", "2026-12-31", "2026-04-30"]) {
      const { store } = fake([taskRow({ dueOn: dueOn })]);
      await expect(
        store.addTask(TOKEN, DOCUMENT, RECORD, "Zadatak.", { kind: null, dueOn }),
      ).resolves.toMatchObject({ dueOn });
    }
  });
});
