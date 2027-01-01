// NF-N-OCJENA-SRV: the database port of the working grade, without a database. Refusals of the
// RPCs become closed kinds, a row of an unexpected shape is unavailable, and the teacher's view
// is derived from the history alone: the latest entry and the latest published one.
import { describe, expect, it } from "vitest";

import type { WithActor } from "../index.ts";

import { createWorkGrade, teacherGradeOf } from "./grade.ts";
import { withRefs } from "../../../test-support/work-ref/index.ts";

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
    points: null,
    maxPoints: null,
    previousPoints: null,
    previousMaxPoints: null,
    rubricVersion: null,
    justificationVersion: overrides.justification ? 0 : null,
    ...overrides,
  };
}

function actor(answer: (text: string) => unknown[] | Error): WithActor {
  return withRefs(
    async (_token, run) =>
      run({
        async query<Row>(text: string) {
          const result = answer(text);
          if (result instanceof Error) throw result;
          return { rows: result as Row[], rowCount: result.length };
        },
      }) as never,
  );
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
        points: null,
        previousPoints: null,
        rubricVersion: null,
        justificationRubricVersion: 0,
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
        points: null,
        previousPoints: null,
        rubricVersion: 2,
        justificationRubricVersion: null,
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

  it("names the second factor a change of a published grade waits for, and no other message", async () => {
    for (const [message, kind] of [
      ["second_factor_required", "second_factor_required"],
      ["second_factor_enrolment_required", "second_factor_enrolment_required"],
      ["anything else", "unavailable"],
    ] as const) {
      const port = createWorkGrade(
        actor(() => Object.assign(new Error(message), { code: "ZD428" })),
      );
      expect(await port.put("t", "doc", { grade: "4", reason: "r", publish: true })).toEqual({
        kind,
      });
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
        {
          id: ID(1),
          grade: "4",
          previous: null,
          reason: null,
          justification: null,
          published: AT,
          points: null,
          maxPoints: null,
          previousPoints: null,
          previousMaxPoints: null,
        },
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
          points: null,
          maxPoints: null,
          previousPoints: null,
          previousMaxPoints: null,
          rubricVersion: null,
          justificationVersion: 0,
        },
        {
          id: ID(2),
          grade: "5",
          previous: "3",
          reason: "Izmišljeni ispravak.",
          justification: ID(51),
          published: AT,
          points: "17.5",
          maxPoints: "20.0",
          previousPoints: null,
          previousMaxPoints: null,
          rubricVersion: 3,
          justificationVersion: 2,
        },
      ]),
    );
    const result = await port.read("t", "doc");
    expect(result).toMatchObject({
      kind: "ok",
      value: {
        official: false,
        grade: { id: ID(2), previousGrade: "3", points: { value: 17.5, max: 20 } },
        history: [
          { rubricVersion: null, justificationRubricVersion: 0 },
          { rubricVersion: 3, justificationRubricVersion: 2 },
        ],
      },
    });
    expect(JSON.stringify(result)).not.toMatch(/author/u);
    expect(await createWorkGrade(actor(() => [])).read("t", "doc")).toEqual({
      kind: "ok",
      value: { official: false, grade: null, history: [] },
    });
  });

  // OC-7: the rubric version of a grade.
  it("fails closed on versions of an unexpected shape", async () => {
    const published = { published: true, justification: ID(50) };
    for (const bad of [
      row(1, { rubricVersion: -1 }),
      row(1, { rubricVersion: 1.5 }),
      row(1, { rubricVersion: "1" }),
      row(1, { rubricVersion: undefined }),
      row(1, { justificationVersion: 1 }),
      row(1, { ...published, justificationVersion: null }),
    ]) {
      const port = createWorkGrade(actor(() => [bad]));
      expect(await port.history("t", "doc")).toEqual({ kind: "unavailable" });
    }
  });

  it("sends a named version to the one function that compares it", async () => {
    const calls: { text: string; values: unknown[] }[] = [];
    const port = createWorkGrade(
      withRefs(
        async (_token, run) =>
          run({
            async query<Row>(text: string, values?: unknown[]) {
              if (text.includes("put_work_grade")) calls.push({ text, values: values ?? [] });
              const rows = text.includes("put_work_grade") ? [{ created: true }] : [];
              return { rows: rows as Row[], rowCount: rows.length };
            },
          }) as never,
      ),
    );
    const input = { grade: "4", reason: null, publish: false, rubricVersion: 0 } as const;
    await port.put("t", "doc", input);
    await port.put("t", "doc", { ...input, requestKey: ID(8), points: { value: 1, max: 2 } });
    await port.put("t", "doc", { ...input, requestKey: ID(8), expectedSubmissionId: ID(7) });
    // "Shown none" is compared without the key, as without a version.
    await port.put("t", "doc", { ...input, requestKey: ID(8), expectedSubmissionId: null });
    expect(calls.map(({ values }) => values)).toEqual([
      ["doc", 0, false, null, null, "4", null, false, true, null, null],
      ["doc", 0, false, null, ID(8), "4", null, false, false, "1.0", "2.0"],
      ["doc", 0, true, ID(7), ID(8), "4", null, false, true, null, null],
      ["doc", 0, true, null, null, "4", null, false, true, null, null],
    ]);
    for (const { text } of calls)
      expect(text).toContain("put_work_grade_for_rubric($1, $2::integer");
  });

  // OCJ-BODOVI-SRV: points next to the grade, only as the teacher wrote them.
  it("reads points exactly as the database stores them", async () => {
    const port = createWorkGrade(
      actor(() => [
        row(1, { points: "12.5", maxPoints: "20.0" }),
        row(2, {
          grade: "5",
          previous: "4",
          reason: "Izmišljeni razlog.",
          points: "1000.0",
          maxPoints: "1000.0",
          previousPoints: "12.5",
          previousMaxPoints: "20.0",
        }),
        row(3, {
          grade: "5",
          previous: "5",
          reason: "Bez bodova.",
          previousPoints: "1000.0",
          previousMaxPoints: "1000.0",
        }),
      ]),
    );
    const result = await port.history("t", "doc");
    expect(result).toMatchObject({
      kind: "ok",
      value: {
        history: [
          { points: { value: 12.5, max: 20 }, previousPoints: null },
          { points: { value: 1000, max: 1000 }, previousPoints: { value: 12.5, max: 20 } },
          { points: null, previousPoints: { value: 1000, max: 1000 } },
        ],
      },
    });
  });

  it("fails closed on points of an unexpected shape", async () => {
    for (const bad of [
      row(1, { points: "12.5", maxPoints: null }),
      row(1, { points: null, maxPoints: "20.0" }),
      row(1, { points: "12.55", maxPoints: "20.0" }),
      row(1, { points: "21.0", maxPoints: "20.0" }),
      row(1, { points: "0.0", maxPoints: "0.0" }),
      row(1, { points: "1.0", maxPoints: "1000.1" }),
      row(1, { points: "-1.0", maxPoints: "20.0" }),
      row(1, { points: 12.5, maxPoints: 20 }),
      row(1, { previousPoints: "3.0", previousMaxPoints: null }),
    ]) {
      const port = createWorkGrade(actor(() => [bad]));
      expect(await port.history("t", "doc")).toEqual({ kind: "unavailable" });
    }
  });

  it("writes points as exact decimal text, keeps them when absent and refuses bad ones", async () => {
    const calls: { text: string; values: unknown[] }[] = [];
    const withActor: WithActor = async (_token, run) =>
      run({
        async query<Row>(text: string, values?: unknown[]) {
          calls.push({ text, values: values ?? [] });
          const rows = text.includes("put_work_grade") ? [{ created: true }] : [];
          return { rows: rows as Row[], rowCount: rows.length };
        },
      }) as never;
    const port = createWorkGrade(withRefs(withActor));

    await port.put("t", "doc", { grade: "4", reason: null, publish: false });
    expect(calls[0]?.text).toContain("put_work_grade($1, $2, $3, $4)");
    expect(calls[0]?.values).toEqual(["doc", "4", null, false]);

    calls.length = 0;
    await port.put("t", "doc", {
      grade: "4",
      reason: null,
      publish: false,
      points: { value: 0.1 + 0.2, max: 20 },
    });
    expect(calls[0]?.text).toContain("$5::numeric, $6::numeric");
    expect(calls[0]?.values).toEqual(["doc", "4", null, false, "0.3", "20.0"]);

    calls.length = 0;
    await port.put("t", "doc", { grade: "4", reason: "Uklanjanje.", publish: false, points: null });
    expect(calls[0]?.values).toEqual(["doc", "4", "Uklanjanje.", false, null, null]);

    // ARH-C1: only a grade bound to a submission uses the function that compares it.
    calls.length = 0;
    const bound = {
      grade: "4",
      reason: null,
      publish: false,
      expectedSubmissionId: ID(7),
    } as const;
    await port.put("t", "doc", bound);
    await port.put("t", "doc", { ...bound, points: { value: 1, max: 2 } });
    await port.put("t", "doc", { ...bound, expectedSubmissionId: null }); // shown none
    const writes = calls.filter(({ text }) => text.includes("put_work_grade"));
    expect(writes.map(({ values }) => values)).toEqual([
      ["doc", ID(7), "4", null, false, true, null, null],
      ["doc", ID(7), "4", null, false, false, "1.0", "2.0"],
      ["doc", null, "4", null, false, true, null, null],
    ]);
    for (const { text } of writes)
      expect(text).toContain("put_work_grade_for_submission($1, $2::uuid");

    // "Shown none" keeps the function that refuses it: the one with a key would not compare it.
    calls.length = 0;
    await port.put("t", "doc", { ...bound, expectedSubmissionId: null, requestKey: ID(8) });
    const none = calls.filter(({ text }) => text.includes("put_work_grade"));
    expect(none.map(({ values }) => values)).toEqual([
      ["doc", null, "4", null, false, true, null, null],
    ]);
    expect(none[0]?.text).toContain("put_work_grade_for_submission(");

    // A request key comes first in the statement, with or without a submission.
    calls.length = 0;
    await port.put("t", "doc", {
      grade: "4",
      reason: null,
      publish: true,
      points: { value: 1, max: 2 },
      requestKey: ID(8),
    });
    await port.put("t", "doc", { ...bound, requestKey: ID(8) });
    // Shown none: the function with the key would not compare it, so the other one refuses it.
    await port.put("t", "doc", { ...bound, expectedSubmissionId: null, requestKey: ID(8) });
    const keyed = calls.filter(({ text }) => text.includes("put_work_grade"));
    expect(keyed.map(({ values }) => values)).toEqual([
      ["doc", ID(8), null, "4", null, true, false, "1.0", "2.0"],
      ["doc", ID(8), ID(7), "4", null, false, true, null, null],
      ["doc", null, "4", null, false, true, null, null],
    ]);
    expect(keyed[2]?.text).toContain("put_work_grade_for_submission($1, $2::uuid");
    for (const { text } of keyed.slice(0, 2))
      expect(text).toContain("put_work_grade_with_key($1, $2::uuid, $3::uuid");

    calls.length = 0;
    for (const points of [
      { value: 12.55, max: 20 },
      { value: -1, max: 20 },
      { value: 21, max: 20 },
      { value: 0, max: 0 },
      { value: 1, max: 1000.1 },
      { value: Number.NaN, max: 20 },
      { value: 1, max: Number.POSITIVE_INFINITY },
    ]) {
      expect(
        await port.put("t", "doc", { grade: "4", reason: null, publish: false, points }),
      ).toEqual({
        kind: "invalid",
      });
    }
    expect(calls).toEqual([]);
  });
});
