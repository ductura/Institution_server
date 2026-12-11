// KOL-SILABUS-SRV: the syllabus adapter reads through institution.read_course_syllabus, gates the
// teacher's read with institution.course_rules_editor, writes with institution.set_course_syllabus
// and reads back in the same transaction; a refusal of the database is an outcome; anything the
// database does not promise is an error. All values are invented.
import { describe, expect, it } from "vitest";

import type { WithActor } from "../index.ts";

import { createCourseSyllabusPort, type SyllabusInput } from "./index.ts";

const ID = "00000000-0000-4000-8000-0000000c0001";
const ROW = {
  relation: "student",
  hasSyllabus: true,
  summary: "Izmišljeni sažetak.",
  gradingNote: null,
  outcomes: ["Ishod 1."],
  units: [{ title: "Uvod", week: 1, hours: 2, description: null }],
  source: "teacher",
  enteredByRole: "holder",
  enteredAt: new Date("2026-12-06T10:00:00.000Z"),
};
const INPUT: SyllabusInput = {
  summary: null,
  outcomes: [],
  units: [],
  gradingNote: null,
};

type Script = (sql: string, params: unknown[]) => unknown[] | Error;
function portOf(script: Script) {
  const seen: string[] = [];
  const withActor: WithActor = (async (_token: string, run: (tx: unknown) => Promise<unknown>) =>
    run({
      query: async (sql: string, params: unknown[]) => {
        seen.push(
          sql.includes("set_course_syllabus")
            ? "write"
            : sql.includes("editor")
              ? "editor"
              : "read",
        );
        const out = script(sql, params);
        if (out instanceof Error) throw out;
        return { rows: out };
      },
    })) as never;
  return { port: createCourseSyllabusPort(withActor), seen };
}
const refusal = (code: string) => Object.assign(new Error("x"), { code });

describe("course syllabus port", () => {
  it("a student reads the syllabus in the shape of the contract", async () => {
    const { port, seen } = portOf(() => [ROW]);
    expect(await port.readAsStudent("t", ID)).toEqual({
      status: "read",
      courseId: ID,
      syllabus: {
        summary: "Izmišljeni sažetak.",
        outcomes: ["Ishod 1."],
        units: [{ title: "Uvod", week: 1, hours: 2, description: null }],
        gradingNote: null,
        source: "teacher",
        enteredByRole: "holder",
        enteredAt: "2026-12-06T10:00:00.000Z",
      },
    });
    expect(seen).toEqual(["read"]);
  });

  it("a course without a syllabus reads null", async () => {
    const { port } = portOf(() => [{ ...ROW, hasSyllabus: false, outcomes: null, units: null }]);
    expect(await port.readAsStudent("t", ID)).toEqual({
      status: "read",
      courseId: ID,
      syllabus: null,
    });
  });

  it("another relation than the route's reads as not found", async () => {
    const student = portOf(() => [{ ...ROW, relation: "teacher" }]);
    expect(await student.port.readAsStudent("t", ID)).toEqual({ status: "not_found" });
    const teacher = portOf((sql) => (sql.includes("editor") ? [{ role: "teacher" }] : [ROW]));
    expect(await teacher.port.readAsTeacher("t", ID)).toEqual({ status: "not_found" });
  });

  it("the teacher's read asks the gate first, then reads", async () => {
    const { port, seen } = portOf((sql) =>
      sql.includes("editor") ? [{ role: "holder" }] : [{ ...ROW, relation: "teacher" }],
    );
    expect((await port.readAsTeacher("t", ID)).status).toBe("read");
    expect(seen).toEqual(["editor", "read"]);
  });

  it("a write sends the syllabus as JSON and reads back as the teacher", async () => {
    let sent: unknown[] = [];
    const { port, seen } = portOf((sql, params) => {
      if (sql.includes("set_course_syllabus")) {
        sent = params;
        return [{ changed: true }];
      }
      return [{ ...ROW, relation: "teacher" }];
    });
    expect((await port.write("t", ID, INPUT)).status).toBe("read");
    expect(sent).toEqual([ID, JSON.stringify(INPUT)]);
    expect(seen).toEqual(["write", "read"]);
  });

  it.each([
    ["ZD401", "unauthorized"],
    ["ZD403", "forbidden"],
    ["ZD404", "not_found"],
    ["ZD422", "invalid_input"],
  ])("%s is the outcome %s", async (code, status) => {
    const { port } = portOf(() => refusal(code));
    expect(await port.write("t", ID, INPUT)).toEqual({ status });
  });

  it("a jsonb text refusal is 422 on a write only", async () => {
    const { port } = portOf(() => refusal("22P05"));
    expect(await port.write("t", ID, INPUT)).toEqual({ status: "invalid_input" });
    await expect(port.readAsStudent("t", ID)).rejects.toMatchObject({ code: "22P05" });
  });

  it("a malformed id is not found and asks nothing", async () => {
    const { port, seen } = portOf(() => [ROW]);
    expect(await port.readAsStudent("t", "nije-uuid")).toEqual({ status: "not_found" });
    expect(seen).toEqual([]);
  });

  it.each([
    ["no row", []],
    ["a source it does not know", [{ ...ROW, source: "x" }]],
    ["a date that is not a date", [{ ...ROW, enteredAt: "2026" }]],
    ["an outcome that is not text", [{ ...ROW, outcomes: [1] }]],
    ["a unit without a title", [{ ...ROW, units: [{ week: 1 }] }]],
  ])("%s is an error", async (_name, rows) => {
    const { port } = portOf(() => rows);
    await expect(port.readAsStudent("t", ID)).rejects.toThrow("Invalid course syllabus response");
  });

  it("another database error is thrown", async () => {
    const { port } = portOf(() => refusal("57014"));
    await expect(port.write("t", ID, INPUT)).rejects.toMatchObject({ code: "57014" });
  });
});
