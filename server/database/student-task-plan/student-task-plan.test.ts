import { expect, it, vi } from "vitest";

import type { WithActor } from "../index.ts";

import { createStudentTaskPlanPort } from "./index.ts";

const token = "D".repeat(43);
const id = "00000000-0000-4000-8000-0000000000a1";
const steps = [
  { id: "s1", text: "Izmišljeni korak", done: false, day: "2027-01-05" },
  { id: "s2", text: "Drugi korak", done: true },
];

function port(rows: Record<string, unknown>[] | Error) {
  const query = vi.fn(async (_sql: string, _params?: unknown[]) => {
    if (rows instanceof Error) throw rows;
    return { rows, rowCount: rows.length };
  });
  const withActor: WithActor = (provided, run) => {
    expect(provided).toBe(token);
    return run({ query } as never);
  };
  return { port: createStudentTaskPlanPort(withActor), query };
}

const coded = (code: string) => Object.assign(new Error("izmišljena greška"), { code });

it("reads the plan and its version, and asks only with the assignment id", async () => {
  const { port: p, query } = port([{ steps, stateVersion: "3" }]);
  expect(await p.read(token, id)).toEqual({ status: "ok", plan: { steps, stateVersion: "3" } });
  expect(query).toHaveBeenCalledOnce();
  expect(query.mock.calls[0]?.[1]).toEqual([id]);
});

it("is not_found for no row and for a malformed id, without asking", async () => {
  const none = port([]);
  expect(await none.port.read(token, id)).toEqual({ status: "not_found" });
  expect(await none.port.read(token, "nije-id")).toEqual({ status: "not_found" });
  expect(await none.port.write(token, "nije-id", "0", [])).toEqual({ status: "not_found" });
  expect(await none.port.suggest(token, "nije-id", null)).toEqual({ status: "not_found" });
  expect(none.query).toHaveBeenCalledOnce();
});

it.each([
  [
    "more than one row",
    [
      { steps: [], stateVersion: "0" },
      { steps: [], stateVersion: "0" },
    ],
  ],
  ["a version as a number", [{ steps: [], stateVersion: 3 }]],
  ["a version past 2^63 - 1", [{ steps: [], stateVersion: "9223372036854775808" }]],
  ["steps that are no list", [{ steps: {}, stateVersion: "0" }]],
  ["a step with an extra key", [{ steps: [{ ...steps[0], x: 1 }], stateVersion: "1" }]],
  ["a step with a bad day", [{ steps: [{ ...steps[0], day: "5.1.2027" }], stateVersion: "1" }]],
  ["a repeated step id", [{ steps: [steps[0], steps[0]], stateVersion: "1" }]],
  [
    "21 steps",
    [
      {
        steps: Array.from({ length: 21 }, (_, i) => ({ id: `s${i}`, text: "T", done: false })),
        stateVersion: "1",
      },
    ],
  ],
])("makes the read unavailable for %s", async (_name, rows) => {
  expect(await port(rows).port.read(token, id)).toEqual({ status: "unavailable" });
});

it("maps a database error to the status it means, and never leaks it", async () => {
  expect(await port(coded("ZD401")).port.read(token, id)).toEqual({ status: "unauthenticated" });
  expect(await port(coded("ZD422")).port.read(token, id)).toEqual({ status: "unavailable" });
  expect(await port(coded("08006")).port.read(token, id)).toEqual({ status: "unavailable" });
  expect(await port(new Error("x")).port.read(token, id)).toEqual({ status: "unavailable" });
  const hostile = new Proxy(new Error("x"), {
    get() {
      throw new Error("getter");
    },
  });
  expect(await port(hostile).port.read(token, id)).toEqual({ status: "unavailable" });
});

it("writes at the version given, with the steps as JSON, and answers the plan kept", async () => {
  const { port: p, query } = port([{ status: "ok", steps, stateVersion: "4" }]);
  expect(await p.write(token, id, "3", steps)).toEqual({
    status: "ok",
    plan: { steps, stateVersion: "4" },
  });
  expect(query.mock.calls[0]?.[1]).toEqual([id, "3", JSON.stringify(steps)]);
});

it("answers a conflict with nothing of the plan kept", async () => {
  const out = await port([{ status: "conflict", steps, stateVersion: "5" }]).port.write(
    token,
    id,
    "3",
    steps,
  );
  expect(out).toEqual({ status: "conflict" });
});

it("refuses steps and versions outside the shape before the database", async () => {
  const { port: p, query } = port([]);
  expect(await p.write(token, id, "-1", [])).toEqual({ status: "invalid" });
  expect(await p.write(token, id, "9223372036854775808", [])).toEqual({ status: "invalid" });
  expect(await p.write(token, id, "0", [{ id: "a b", text: "T", done: false }])).toEqual({
    status: "invalid",
  });
  expect(query).not.toHaveBeenCalled();
});

it("maps the codes of the write", async () => {
  expect(await port(coded("ZD422")).port.write(token, id, "0", [])).toEqual({ status: "invalid" });
  expect(await port(coded("ZD401")).port.write(token, id, "0", [])).toEqual({
    status: "unauthenticated",
  });
  expect(
    await port([{ status: "ok", steps: {}, stateVersion: "1" }]).port.write(token, id, "0", []),
  ).toEqual({
    status: "unavailable",
  });
  expect(
    await port([{ status: "other", steps: [], stateVersion: "1" }]).port.write(token, id, "0", []),
  ).toEqual({
    status: "unavailable",
  });
});

const pace = (over: Record<string, unknown> = {}) => [
  {
    wordMin: 1000,
    wordMax: 2000,
    // 23:30 in Zagreb on 3 Jan 2027: the deadline day is the 3rd.
    dueAt: new Date("2027-01-03T22:30:00Z"),
    today: "2026-12-31",
    ...over,
  },
];

it("works the plan backwards from the deadline and the word range minimum", async () => {
  const out = await port(pace()).port.suggest(token, id, null);
  expect(out).toEqual({
    status: "ok",
    suggestion: {
      status: "planned",
      wordGoal: 1000,
      today: "2026-12-31",
      deadlineDay: "2027-01-03",
      steps: [
        { day: "2026-12-31", words: 250 },
        { day: "2027-01-01", words: 500 },
        { day: "2027-01-02", words: 750 },
        { day: "2027-01-03", words: 1000 },
      ],
    },
  });
});

it("takes the maximum when there is no minimum, and the query goal before both", async () => {
  const max = await port(pace({ wordMin: null })).port.suggest(token, id, null);
  expect(max).toMatchObject({ status: "ok", suggestion: { wordGoal: 2000 } });
  const given = await port(pace()).port.suggest(token, id, 400);
  expect(given).toMatchObject({ status: "ok", suggestion: { wordGoal: 400 } });
});

it("says no_goal without a goal and deadline_passed after the deadline", async () => {
  expect(await port(pace({ wordMin: null, wordMax: null })).port.suggest(token, id, null)).toEqual({
    status: "ok",
    suggestion: { status: "no_goal", today: "2026-12-31", deadlineDay: "2027-01-03" },
  });
  expect(await port(pace({ today: "2027-01-04" })).port.suggest(token, id, 500)).toEqual({
    status: "ok",
    suggestion: { status: "deadline_passed", today: "2027-01-04", deadlineDay: "2027-01-03" },
  });
});

it.each([
  ["a word minimum of 0", pace({ wordMin: 0 })],
  ["a due date that is no date", pace({ dueAt: "2027-01-03" })],
  ["a day written otherwise", pace({ today: "31.12.2026" })],
  ["two rows", [...pace(), ...pace()]],
])("makes the suggestion unavailable for %s", async (_name, rows) => {
  expect(await port(rows).port.suggest(token, id, null)).toEqual({ status: "unavailable" });
});

it("refuses a goal outside the range before the database", async () => {
  const { port: p, query } = port(pace());
  expect(await p.suggest(token, id, 0)).toEqual({ status: "unavailable" });
  expect(await p.suggest(token, id, 1_000_001)).toEqual({ status: "unavailable" });
  expect(query).not.toHaveBeenCalled();
});
