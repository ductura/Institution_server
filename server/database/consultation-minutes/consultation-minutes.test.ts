// The consultation minutes port over a fake withActor: the statements and their
// parameters, the refusals as outcomes, every row and every copy checked.
// Every value is invented.
import { describe, expect, it } from "vitest";

import type { ActorTransaction, WithActor } from "../index.ts";
import { copyOf, createConsultationMinutes } from "./consultation-minutes.ts";
import { withRefs } from "../../../test-support/work-ref/index.ts";

const TOKEN = "izmisljeni-token-nastavnika-0000000000000001";
const DOCUMENT = "izmisljeni-rad-0001";
const R1 = "6a5b4c3d-2e1f-4a0b-9c8d-7e6f5a4b3c11";
const R2 = "6a5b4c3d-2e1f-4a0b-9c8d-7e6f5a4b3c12";
const MINUTE = new Date("2026-12-10T09:30:00.000Z");
const coded = (code: string) => Object.assign(new Error("izmišljeno"), { code });

function fake(answer: unknown[] | Error) {
  const seen: { token: unknown; sql: string; values: readonly unknown[] }[] = [];
  const withActor = (async (token, fn) =>
    fn({
      async query(sql: string, values: readonly unknown[] = []) {
        seen.push({ token, sql, values });
        if (answer instanceof Error) throw answer;
        return { rows: answer, rowCount: answer.length };
      },
    } as unknown as ActorTransaction)) as WithActor;
  return { port: createConsultationMinutes(withRefs(withActor)), seen };
}

const copy = () => ({
  heldOn: "2026-12-10",
  heldAt: "2026-12-10T09:00:00.000Z",
  revision: 3,
  topic: "Izmišljena tema",
  agreement: "Dogovor.",
  additions: [{ text: "Dopuna.", createdAt: "2026-12-10T09:20:00.000Z" }],
  tasks: [
    { text: "Zadatak", kind: "student_task", dueOn: "2026-12-20" },
    { text: "Bez vrste", kind: null, dueOn: null },
  ],
});
const confirmRow = { confirmedAt: MINUTE, additionCount: 1, taskCount: 2 };
const minutesRow = (over: Record<string, unknown> = {}) => ({
  minutes: copy(),
  confirmedAt: MINUTE,
  answerState: null,
  answerObjection: null,
  answeredAt: null,
  ...over,
});

describe("confirm", () => {
  it("passes the work and the record and returns the minute and the counts", async () => {
    const { port, seen } = fake([confirmRow]);
    expect(await port.confirm(TOKEN, DOCUMENT, R1)).toEqual({
      status: "ok",
      confirmedAt: "2026-12-10T09:30:00.000Z",
      additionCount: 1,
      taskCount: 2,
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.token).toBe(TOKEN);
    expect(seen[0]?.sql).toContain("collaboration.confirm_consultation_record");
    expect(seen[0]?.values).toEqual([DOCUMENT, R1]);
  });

  it.each([
    ["no row", []],
    ["two rows", [confirmRow, confirmRow]],
    [
      "a minute with seconds",
      [{ ...confirmRow, confirmedAt: new Date("2026-12-10T09:30:05.000Z") }],
    ],
    ["a text minute", [{ ...confirmRow, confirmedAt: "2026-12-10T09:30:00.000Z" }]],
    ["a negative count", [{ ...confirmRow, additionCount: -1 }]],
    ["a fractional count", [{ ...confirmRow, taskCount: 1.5 }]],
    ["a count as text", [{ ...confirmRow, taskCount: "2" }]],
  ])("is unavailable for %s", async (_name, rows) => {
    expect(await fake(rows).port.confirm(TOKEN, DOCUMENT, R1)).toEqual({ status: "unavailable" });
  });

  it.each([
    ["ZD401", "unauthenticated"],
    ["ZD403", "not_found"],
    ["ZD409", "conflict"],
    ["ZD422", "invalid_input"],
  ])("maps %s to %s", async (code, status) => {
    expect(await fake(coded(code)).port.confirm(TOKEN, DOCUMENT, R1)).toEqual({ status });
  });

  it("throws any other error", async () => {
    await expect(fake(coded("XX000")).port.confirm(TOKEN, DOCUMENT, R1)).rejects.toThrow();
    await expect(fake(new Error("no code")).port.confirm(TOKEN, DOCUMENT, R1)).rejects.toThrow();
  });
});

describe("listConfirmations", () => {
  it("returns the confirmations in the order the function gives them", async () => {
    const { port, seen } = fake([
      { recordId: R1, ...confirmRow },
      { recordId: R2, confirmedAt: MINUTE, additionCount: 0, taskCount: 0 },
    ]);
    expect(await port.listConfirmations(TOKEN, DOCUMENT)).toEqual({
      status: "ok",
      confirmations: [
        { recordId: R1, confirmedAt: "2026-12-10T09:30:00.000Z", additionCount: 1, taskCount: 2 },
        { recordId: R2, confirmedAt: "2026-12-10T09:30:00.000Z", additionCount: 0, taskCount: 0 },
      ],
    });
    expect(seen[0]?.sql).toContain("collaboration.list_consultation_teacher_confirmations");
    expect(seen[0]?.values).toEqual([DOCUMENT]);
  });

  it("returns none for no rows", async () => {
    expect(await fake([]).port.listConfirmations(TOKEN, DOCUMENT)).toEqual({
      status: "ok",
      confirmations: [],
    });
  });

  it.each([
    ["a record id that is not a uuid", [{ recordId: "x", ...confirmRow }]],
    ["no record id", [confirmRow]],
    [
      "the same record twice",
      [
        { recordId: R1, ...confirmRow },
        { recordId: R1, ...confirmRow },
      ],
    ],
    ["a bad minute", [{ recordId: R1, ...confirmRow, confirmedAt: null }]],
  ])("is unavailable for %s", async (_name, rows) => {
    expect(await fake(rows).port.listConfirmations(TOKEN, DOCUMENT)).toEqual({
      status: "unavailable",
    });
  });

  it.each([
    ["ZD401", "unauthenticated"],
    ["ZD403", "not_found"],
  ])("maps %s to %s", async (code, status) => {
    expect(await fake(coded(code)).port.listConfirmations(TOKEN, DOCUMENT)).toEqual({ status });
  });
});

describe("minutes", () => {
  it("returns the copy, the minute and no answer", async () => {
    const { port, seen } = fake([minutesRow()]);
    expect(await port.minutes(TOKEN, DOCUMENT, R1)).toEqual({
      status: "ok",
      copy: copy(),
      confirmedAt: "2026-12-10T09:30:00.000Z",
      answer: null,
    });
    expect(seen[0]?.sql).toContain("collaboration.consultation_minutes");
    expect(seen[0]?.values).toEqual([DOCUMENT, R1]);
  });

  it("returns the answer of the student", async () => {
    const answered = await fake([
      minutesRow({
        answerState: "objected",
        answerObjection: "Ne slažem se.",
        answeredAt: new Date("2026-12-11T08:00:00.000Z"),
      }),
    ]).port.minutes(TOKEN, DOCUMENT, R1);
    expect(answered).toMatchObject({
      answer: {
        state: "objected",
        objection: "Ne slažem se.",
        answeredAt: "2026-12-11T08:00:00.000Z",
      },
    });
    const confirmed = await fake([
      minutesRow({ answerState: "confirmed", answeredAt: new Date("2026-12-11T08:00:00.000Z") }),
    ]).port.minutes(TOKEN, DOCUMENT, R1);
    expect(confirmed).toMatchObject({ answer: { state: "confirmed", objection: null } });
  });

  it.each([
    ["no row", []],
    ["two rows", [minutesRow(), minutesRow()]],
    ["a copy that is not an object", [minutesRow({ minutes: "text" })]],
    ["no confirmation minute", [minutesRow({ confirmedAt: null })]],
    ["an unknown answer state", [minutesRow({ answerState: "maybe", answeredAt: MINUTE })]],
    [
      "a confirmation with a text",
      [minutesRow({ answerState: "confirmed", answerObjection: "x", answeredAt: MINUTE })],
    ],
    ["an objection without a text", [minutesRow({ answerState: "objected", answeredAt: MINUTE })]],
    ["an answer without a minute", [minutesRow({ answerState: "confirmed" })]],
    ["an answer minute without an answer", [minutesRow({ answeredAt: MINUTE })]],
  ])("is unavailable for %s", async (_name, rows) => {
    expect(await fake(rows).port.minutes(TOKEN, DOCUMENT, R1)).toEqual({ status: "unavailable" });
  });

  it.each([
    ["ZD401", "unauthenticated"],
    ["ZD403", "not_found"],
  ])("maps %s to %s", async (code, status) => {
    expect(await fake(coded(code)).port.minutes(TOKEN, DOCUMENT, R1)).toEqual({ status });
  });
});

describe("copyOf", () => {
  it("takes a well-formed copy and a copy with no time, additions or tasks", () => {
    expect(copyOf(copy())).toEqual(copy());
    expect(copyOf({ ...copy(), heldAt: null, additions: [], tasks: [] })).not.toBeNull();
  });

  it.each([
    ["an array", []],
    ["a key that is not part of the copy", { ...copy(), author: "x" }],
    [
      "an addition with an author",
      { ...copy(), additions: [{ text: "x", createdAt: "2026-12-10T09:20:00.000Z", author: "y" }] },
    ],
    ["null", null],
    ["a bad day", { ...copy(), heldOn: "10.12.2026" }],
    ["a heldAt with seconds", { ...copy(), heldAt: "2026-12-10T09:00:05.000Z" }],
    ["a revision of 0", { ...copy(), revision: 0 }],
    ["a revision as text", { ...copy(), revision: "3" }],
    ["no topic", { ...copy(), topic: undefined }],
    ["additions that are not a list", { ...copy(), additions: {} }],
    ["an addition without a minute", { ...copy(), additions: [{ text: "x" }] }],
    [
      "a task of an unknown kind",
      { ...copy(), tasks: [{ text: "x", kind: "grade", dueOn: null }] },
    ],
    ["a task without a kind key", { ...copy(), tasks: [{ text: "x", dueOn: null }] }],
    [
      "a task with a bad deadline",
      { ...copy(), tasks: [{ text: "x", kind: null, dueOn: "soon" }] },
    ],
  ])("refuses %s", (_name, value) => {
    expect(copyOf(value)).toBeNull();
  });
});
