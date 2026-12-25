// FAK-15-SRV: the port of the unit of a course over a fake withActor: refusals are outcomes by
// SQLSTATE, any other error is thrown, and a row outside the expected shape throws. Everything
// below is invented.
import { describe, expect, it } from "vitest";

import type { ActorTransaction, WithActor } from "../index.ts";

import { createCourseUnits } from "./course-units.ts";

const TOKEN = "izmisljeni-token-administratora-0000000001";
const C1 = "00000000-0000-4000-8000-000000494001";
const UNIT = { unitId: "alfa-test", name: "Fakultet Alfa (test)", shared: true };
const COURSE = {
  courseId: C1,
  name: "Izmišljeni kolegij",
  unitId: "alfa-test",
  runByUniversity: false,
  changeable: true,
};

function port(units: unknown, courses: unknown = []) {
  const seen: (readonly unknown[] | undefined)[] = [];
  const withActor = (async (_token, fn) => {
    const tx: ActorTransaction = {
      async query(text, values) {
        seen.push(values);
        const answer = text.includes("admin_units") ? units : courses;
        if (answer instanceof Error) throw answer;
        return { rows: answer as never[], rowCount: 0 };
      },
    };
    return fn(tx);
  }) as WithActor;
  return { port: createCourseUnits(withActor), seen };
}
const sqlError = (code: string) => Object.assign(new Error("izmisljena greska"), { code });
const REFUSALS = [
  ["ZD401", "unauthorized"],
  ["ZD403", "forbidden"],
  ["ZD404", "not_found"],
  ["ZD409", "conflict"],
  ["ZD422", "invalid_input"],
] as const;

describe("course units", () => {
  it("reads the units and the courses of one year", async () => {
    const { port: units, seen } = port([UNIT], [COURSE]);
    expect(await units.list(TOKEN, "2026/2027")).toEqual({
      status: "ok",
      units: [{ unitId: UNIT.unitId, name: UNIT.name }],
      universityMayRun: true,
      courses: [COURSE],
    });
    expect(seen).toEqual([undefined, ["2026/2027"]]);
  });

  it("the university may not run a course of one faculty, nor of an unknown institution", async () => {
    const one = await port([{ ...UNIT, shared: false }]).port.list(TOKEN, "2026/2027");
    expect(one).toMatchObject({ universityMayRun: false });
    const none = await port([]).port.list(TOKEN, "2026/2027");
    expect(none).toMatchObject({ units: [], universityMayRun: false });
  });

  it.each([
    ["a course without an id", [UNIT], [{ ...COURSE, courseId: null }]],
    ["a unit and the university", [UNIT], [{ ...COURSE, runByUniversity: true }]],
    ["an unsaid changeable", [UNIT], [{ ...COURSE, changeable: null }]],
    ["a unit without a name", [{ ...UNIT, name: "" }], []],
  ])("%s throws", async (_what, units, courses) => {
    await expect(port(units, courses).port.list(TOKEN, "2026/2027")).rejects.toThrow("unconfirmed");
  });

  it("sends the change as given", async () => {
    const { port: units, seen } = port([], [{}]);
    expect(await units.set(TOKEN, C1, null, true)).toEqual({ status: "written" });
    expect(seen).toEqual([[C1, null, true]]);
  });

  it.each(REFUSALS)("%s is %s", async (code, status) => {
    expect(await port(sqlError(code)).port.list(TOKEN, "2026/2027")).toEqual({ status });
    expect(await port([], sqlError(code)).port.set(TOKEN, C1, null, true)).toEqual({ status });
  });

  it("any other error is thrown", async () => {
    await expect(port([], sqlError("57014")).port.set(TOKEN, C1, null, true)).rejects.toThrow();
  });
});
