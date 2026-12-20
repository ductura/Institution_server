// SRV-PIL-UVODJENJE-PO-KOLEGIJIMA: the port of the per-course Ductura rollout
// over a fake withActor: the checks before the database, the codes of the
// database as outcomes, and a row outside its shape thrown. Values are invented.
import { describe, expect, it } from "vitest";

import type { ActorTransaction, WithActor } from "../index.ts";

import { courseRolloutOf, createCourseRollouts, isCourseRolloutInput } from "./index.ts";

const COURSE = "00000000-0000-4000-8000-0000000c0101";
const TERM = "00000000-0000-4000-8000-0000000e7001";
const INPUT = { startsOn: "2027-02-01", endsOn: null, examTermId: null };

function fake(answer: (text: string, values: readonly unknown[]) => unknown) {
  const seen: { text: string; values: readonly unknown[] }[] = [];
  const withActor = (async (_token: unknown, fn: (tx: ActorTransaction) => unknown) =>
    fn({
      async query(text: string, values: readonly unknown[] = []) {
        seen.push({ text, values });
        return answer(text, values);
      },
    } as unknown as ActorTransaction)) as unknown as WithActor;
  return { store: createCourseRollouts(withActor), seen };
}
const refusal = (code: string) => Object.assign(new Error("refused"), { code });
/** A database row: camelCase keys here, snake_case columns as the driver gives them. */
const columns = (values: Record<string, unknown>) =>
  Object.fromEntries(
    Object.entries(values).map(([key, value]) => [
      key.replace(/[A-Z]/gu, (c) => `_${c.toLowerCase()}`),
      value,
    ]),
  );
const ROW_VALUES = {
  courseId: COURSE,
  courseName: "Uvod u akademsko pisanje",
  academicYear: "2026/2027",
  startsOn: "2027-02-01",
  endsOn: null,
  examTermId: TERM,
  state: "planned",
};
const row = (changes: Record<string, unknown> = {}) => columns({ ...ROW_VALUES, ...changes });
const ROW = row();

describe("the checks of the database", () => {
  it("accepts days that exist in order, and refuses the rest", () => {
    expect(isCourseRolloutInput(INPUT)).toBe(true);
    expect(isCourseRolloutInput({ ...INPUT, endsOn: "2027-02-01", examTermId: TERM })).toBe(true);
    for (const bad of [
      { ...INPUT, startsOn: "2027-02-30" },
      { ...INPUT, startsOn: "1999-12-31" },
      { ...INPUT, endsOn: "2027-01-31" },
      { ...INPUT, endsOn: "2027-13-01" },
      { ...INPUT, examTermId: "nije-uuid" },
    ]) {
      expect(isCourseRolloutInput(bad)).toBe(false);
    }
  });
});

describe("the list", () => {
  it("maps rows, with none for a course without a date", () => {
    expect(courseRolloutOf(ROW)).toEqual({
      courseId: COURSE,
      courseName: "Uvod u akademsko pisanje",
      academicYear: "2026/2027",
      startsOn: "2027-02-01",
      endsOn: null,
      examTermId: TERM,
      state: "planned",
    });
    const none = row({ startsOn: null, examTermId: null, state: "none" });
    expect(courseRolloutOf(none).state).toBe("none");
  });

  it("throws on a row outside its shape", () => {
    for (const bad of [
      row({ state: "someday" }),
      row({ state: "none" }),
      row({ startsOn: null }),
      row({ courseId: "x" }),
      row({ academicYear: "2026" }),
      row({ courseName: "" }),
      null,
    ]) {
      expect(() => courseRolloutOf(bad)).toThrow("outside its shape");
    }
  });

  it("answers the rows, and the codes of the database as outcomes", async () => {
    const { store } = fake(() => ({ rows: [ROW] }));
    expect(await store.list("t")).toEqual({
      status: "ok",
      value: [expect.objectContaining({ courseId: COURSE })],
    });
    for (const [code, status] of [
      ["ZD401", "unauthenticated"],
      ["ZD403", "forbidden"],
    ] as const) {
      const failing = fake(() => {
        throw refusal(code);
      });
      expect(await failing.store.list("t")).toEqual({ status });
    }
    const broken = fake(() => {
      throw new Error("down");
    });
    await expect(broken.store.list("t")).rejects.toThrow("down");
  });
});

describe("setting and clearing", () => {
  it("passes the course and the date to the database", async () => {
    const { store, seen } = fake(() => ({ rows: [] }));
    expect(await store.assign("t", COURSE, { ...INPUT, examTermId: TERM })).toEqual({
      status: "ok",
      value: null,
    });
    expect(seen[0]?.values).toEqual([COURSE, "2027-02-01", null, TERM]);
  });

  it("refuses a malformed id and an invalid input before the database", async () => {
    const { store, seen } = fake(() => ({ rows: [] }));
    expect(await store.assign("t", "x", INPUT)).toEqual({ status: "not_found" });
    expect(await store.clear("t", "x")).toEqual({ status: "not_found" });
    expect(await store.assign("t", COURSE, { ...INPUT, endsOn: "2027-01-01" })).toEqual({
      status: "invalid",
    });
    expect(seen).toEqual([]);
  });

  it("maps the codes of the database", async () => {
    for (const [code, status] of [
      ["ZD403", "forbidden"],
      ["ZD404", "not_found"],
      ["ZD422", "invalid"],
    ] as const) {
      const { store } = fake(() => {
        throw refusal(code);
      });
      expect(await store.assign("t", COURSE, INPUT)).toEqual({ status });
      expect(await store.clear("t", COURSE)).toEqual({ status });
    }
  });
});
