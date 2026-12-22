// SRV-OCJENE-KOLEGIJ-POPIS: the database port of the course list of working grades, without a
// database. Refusals of the RPC become closed kinds, a row of an unexpected shape, two rows of one
// work and more rows than the contract allows are unavailable, and the rows keep their order.
import { describe, expect, it } from "vitest";

import type { WithActor } from "../index.ts";

import { COURSE_WORK_GRADES_MAX } from "../../contracts/routes/work-rubric.ts";

import { COURSE_WORK_GRADES_LIMIT, createCourseWorkGrades } from "./course-grades.ts";

const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const AT = new Date("2026-12-01T10:00:00.000Z");
const COURSE = ID(1);

function row(n: number, overrides: Record<string, unknown> = {}) {
  return {
    assignmentId: ID(100),
    documentId: `izmisljeni-rad-${n}`,
    studentId: ID(200 + n),
    grade: "4",
    published: false,
    recordedAt: AT,
    ...overrides,
  };
}

function actor(answer: (text: string, values: readonly unknown[]) => unknown[] | Error): WithActor {
  return async (_token, run) =>
    run({
      async query<Row>(text: string, values?: readonly unknown[]) {
        const result = answer(text, values ?? []);
        if (result instanceof Error) throw result;
        return { rows: result as Row[], rowCount: result.length };
      },
    }) as never;
}

const coded = (code: string) => Object.assign(new Error("database message"), { code });

describe("course work grades port", () => {
  it("keeps the contract's bound", () => {
    expect(COURSE_WORK_GRADES_LIMIT).toBe(COURSE_WORK_GRADES_MAX);
  });

  it("asks the one RPC with the course and answers the rows in their order, not official", async () => {
    const seen: unknown[][] = [];
    const port = createCourseWorkGrades(
      actor((text, values) => {
        seen.push([text, values]);
        return [row(2, { grade: "5", published: true }), row(1, { grade: "pass" })];
      }),
    );
    expect(await port.list("token", COURSE)).toEqual({
      kind: "ok",
      value: {
        official: false,
        grades: [
          {
            assignmentId: ID(100),
            documentId: "izmisljeni-rad-2",
            studentId: ID(202),
            grade: "5",
            published: true,
            recordedAt: "2026-12-01T10:00:00.000Z",
          },
          {
            assignmentId: ID(100),
            documentId: "izmisljeni-rad-1",
            studentId: ID(201),
            grade: "pass",
            published: false,
            recordedAt: "2026-12-01T10:00:00.000Z",
          },
        ],
      },
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]![0]).toContain("collaboration.read_course_work_grades($1::uuid)");
    expect(seen[0]![0]).toContain(`LIMIT ${COURSE_WORK_GRADES_LIMIT + 1}`);
    expect(seen[0]![1]).toEqual([COURSE]);
  });

  it("answers an empty list for a course without grades", async () => {
    const port = createCourseWorkGrades(actor(() => []));
    expect(await port.list("token", COURSE)).toEqual({
      kind: "ok",
      value: { official: false, grades: [] },
    });
  });

  it.each([
    ["ZD401", "unauthenticated"],
    ["ZD403", "forbidden"],
    ["ZD404", "not_found"],
    ["ZD422", "unavailable"],
    ["42501", "unavailable"],
  ])("turns %s into %s", async (code, kind) => {
    const port = createCourseWorkGrades(actor(() => coded(code)));
    expect(await port.list("token", COURSE)).toEqual({ kind });
  });

  it("fails closed on an error whose code cannot be read", async () => {
    const hostile = new Proxy(
      {},
      {
        has: () => true,
        get: () => {
          throw new Error("trap");
        },
      },
    );
    const port = createCourseWorkGrades(
      actor(() => {
        throw hostile;
      }),
    );
    expect(await port.list("token", COURSE)).toEqual({ kind: "unavailable" });
  });

  it.each([
    ["an assignment that is not a UUID", { assignmentId: "z1" }],
    ["a student that is not a UUID", { studentId: "ana" }],
    ["an empty work id", { documentId: "" }],
    ["a grade off every scale", { grade: "6" }],
    ["a numeric grade", { grade: 4 }],
    ["a published flag that is text", { published: "false" }],
    ["an instant that is text", { recordedAt: "2026-12-01T10:00:00.000Z" }],
    ["an invalid instant", { recordedAt: new Date(Number.NaN) }],
  ])("refuses %s", async (_what, overrides) => {
    const port = createCourseWorkGrades(actor(() => [row(1, overrides)]));
    expect(await port.list("token", COURSE)).toEqual({ kind: "unavailable" });
  });

  it("refuses two rows of one work", async () => {
    const port = createCourseWorkGrades(actor(() => [row(1), row(1, { grade: "3" })]));
    expect(await port.list("token", COURSE)).toEqual({ kind: "unavailable" });
  });

  it("refuses more rows than the contract allows, and takes exactly the bound", async () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => row(i));
    const over = createCourseWorkGrades(actor(() => many(COURSE_WORK_GRADES_LIMIT + 1)));
    expect(await over.list("token", COURSE)).toEqual({ kind: "unavailable" });
    const full = await createCourseWorkGrades(actor(() => many(COURSE_WORK_GRADES_LIMIT))).list(
      "token",
      COURSE,
    );
    expect(full.kind === "ok" && full.value.grades.length).toBe(COURSE_WORK_GRADES_LIMIT);
  });
});
