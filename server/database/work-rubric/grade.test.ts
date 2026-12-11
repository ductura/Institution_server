// NF-N-OCJENA-SRV: the database port of the working grade, without a database. Refusals of the
// RPCs become closed kinds, a row of an unexpected shape is unavailable, and the teacher's view
// is derived from the history alone: the latest entry and the latest published one.
import { describe, expect, it } from "vitest";

import type { WithActor } from "../index.ts";

import { createWorkGrade, teacherGradeOf } from "./grade.ts";

const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const AT = new Date("2026-12-01T10:00:00.000Z");

function row(n: number, overrides: Record<string, unknown> = {}) {
  return {
    id: ID(n),
    grade: "4",
    previous: null,
    reason: null,
    published: false,
    justification: null,
    author: ID(900),
    recorded: AT,
    ...overrides,
  };
}

function actor(answer: (text: string) => unknown[] | Error): WithActor {
  return async (_token, run) =>
    run({
      async query<Row>(text: string) {
        const result = answer(text);
        if (result instanceof Error) throw result;
        return { rows: result as Row[], rowCount: result.length };
      },
    }) as never;
}

const coded = (code: string) => Object.assign(new Error("refused"), { code });

describe("work grade port", () => {
  it("derives the current and the shown entry from the history", () => {
    expect(teacherGradeOf([])).toEqual({
      official: false,
      current: null,
      shown: null,
      history: [],
    });
    const view = teacherGradeOf([
      {
        id: ID(1),
        grade: "4",
        previousGrade: null,
        reason: null,
        published: true,
        justificationId: ID(50),
        authorId: ID(900),
        recordedAt: AT.toISOString(),
      },
      {
        id: ID(2),
        grade: "5",
        previousGrade: "4",
        reason: "Izmišljeni razlog.",
        published: false,
        justificationId: null,
        authorId: ID(900),
        recordedAt: AT.toISOString(),
      },
    ]);
    expect(view.official).toBe(false);
    expect(view.current?.id).toBe(ID(2));
    expect(view.shown?.id).toBe(ID(1));
  });

  it("maps the database refusals to closed kinds", async () => {
    for (const [code, kind] of [
      ["ZD401", "unauthenticated"],
      ["ZD403", "forbidden"],
      ["ZD409", "conflict"],
      ["ZD422", "invalid"],
      ["42501", "unavailable"],
    ] as const) {
      const port = createWorkGrade(actor(() => coded(code)));
      expect(await port.history("t", "doc")).toEqual({ kind });
      expect(await port.put("t", "doc", { grade: "4", reason: null, publish: false })).toEqual({
        kind,
      });
      expect(await port.read("t", "doc")).toEqual({ kind });
    }
  });

  it("answers the history after a write, oldest first", async () => {
    const port = createWorkGrade(
      actor((text) =>
        text.includes("put_work_grade")
          ? [{ created: true }]
          : [
              row(1),
              row(2, {
                grade: "3",
                previous: "4",
                reason: "Izmišljeni razlog.",
                published: true,
                justification: ID(50),
              }),
            ],
      ),
    );
    const result = await port.put("t", "doc", { grade: "3", reason: "x", publish: true });
    expect(result).toMatchObject({
      kind: "ok",
      value: {
        official: false,
        current: { id: ID(2), grade: "3", previousGrade: "4", justificationId: ID(50) },
        shown: { id: ID(2) },
      },
    });
  });

  it("fails closed on a row of an unexpected shape", async () => {
    for (const bad of [
      row(1, { grade: "6" }),
      row(1, { grade: 4 }),
      row(1, { previous: "7" }),
      row(1, { published: true, justification: null }),
      row(1, { published: false, justification: ID(50) }),
      row(1, { author: "nije-uuid" }),
      row(1, { reason: "" }),
      row(1, { recorded: "2026-12-01" }),
    ]) {
      const port = createWorkGrade(actor(() => [bad]));
      expect(await port.history("t", "doc")).toEqual({ kind: "unavailable" });
    }
    const missingCreated = createWorkGrade(actor(() => []));
    expect(
      await missingCreated.put("t", "doc", { grade: "4", reason: null, publish: false }),
    ).toEqual({ kind: "unavailable" });
    const studentRowWithoutJustification = createWorkGrade(
      actor(() => [
        { id: ID(1), grade: "4", previous: null, reason: null, justification: null, published: AT },
      ]),
    );
    expect(await studentRowWithoutJustification.read("t", "doc")).toEqual({ kind: "unavailable" });
  });

  it("gives the student only the published entries, the latest as the grade", async () => {
    const port = createWorkGrade(
      actor(() => [
        {
          id: ID(1),
          grade: "3",
          previous: null,
          reason: null,
          justification: ID(50),
          published: AT,
        },
        {
          id: ID(2),
          grade: "5",
          previous: "3",
          reason: "Izmišljeni ispravak.",
          justification: ID(51),
          published: AT,
        },
      ]),
    );
    const result = await port.read("t", "doc");
    expect(result).toMatchObject({
      kind: "ok",
      value: { official: false, grade: { id: ID(2), previousGrade: "3" } },
    });
    expect(JSON.stringify(result)).not.toMatch(/author/u);
    expect(await createWorkGrade(actor(() => [])).read("t", "doc")).toEqual({
      kind: "ok",
      value: { official: false, grade: null, history: [] },
    });
  });
});
