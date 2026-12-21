// SRV-OCJENE-KOLEGIJ-POPIS: the database port of the working grades of one course, without a
// database: the batches, the closed kinds, and that nothing but a whole list is ever answered.
import { describe, expect, it } from "vitest";

import type { WithActor } from "../index.ts";

import { createCourseWorkGrades, GRADE_BATCH } from "./course-grades.ts";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const COURSE = uuid(1);
const work = (n: number, assignment = 10, overrides: Record<string, unknown> = {}) => ({
  hidden: [uuid(99)],
  assignmentId: uuid(assignment),
  title: "Izmišljeni zadatak",
  documentId: `doc-${n}`,
  studentId: uuid(1000 + n),
  givenName: "Ana",
  familyName: "Izmišljena",
  groupName: null,
  ...overrides,
});
const grade = (documentId: string, overrides: Record<string, unknown> = {}) => ({
  documentId,
  grade: "4",
  points: "17.5",
  maxPoints: "20.0",
  published: true,
  recorded: new Date("2026-12-01T10:00:00.000Z"),
  ...overrides,
});
const coded = (code: string) => Object.assign(new Error("refused"), { code });

/** The works of the first call, then the grades of each batch; `batches` records the ids. */
function port(
  works: unknown[] | Error,
  grades: (ids: string[]) => unknown[] | Error = (ids) => ids.map((id) => grade(id)),
) {
  const batches: string[][] = [];
  let transactions = 0;
  const withActor: WithActor = async (_token, run) => {
    transactions++;
    return run({
      async query<Row>(text: string, values?: readonly unknown[]) {
        const history = text.includes("read_work_grade_history");
        if (history) batches.push(values?.[0] as string[]);
        const result = history ? grades(values?.[0] as string[]) : works;
        if (result instanceof Error) throw result;
        return { rows: result as Row[], rowCount: result.length };
      },
    }) as never;
  };
  return { read: createCourseWorkGrades(withActor), batches, transactions: () => transactions };
}

describe("course work grades port", () => {
  it("keeps the order of the works, whatever the order of the grades", async () => {
    const { read } = port([work(2), work(1)], (ids) => ids.toReversed().map((id) => grade(id)));
    const result = await read("t", COURSE);
    expect(result).toMatchObject({
      kind: "ok",
      value: { official: false, anonymousAssignmentIds: [uuid(99)] },
    });
    const rows = result.kind === "ok" ? result.value.grades : [];
    expect(rows.map(({ documentId }) => documentId)).toEqual(["doc-2", "doc-1"]);
    expect(rows[0]).toEqual({
      assignmentId: uuid(10),
      assignmentTitle: "Izmišljeni zadatak",
      documentId: "doc-2",
      studentId: uuid(1002),
      givenName: "Ana",
      familyName: "Izmišljena",
      groupName: null,
      grade: "4",
      points: { value: 17.5, max: 20 },
      published: true,
      recordedAt: "2026-12-01T10:00:00.000Z",
    });
  });

  it("reads the grades of one assignment at a time, in batches", async () => {
    const works = Array.from({ length: GRADE_BATCH + 1 }, (_, n) => work(n));
    const { read, batches, transactions } = port([work(900, 11), ...works, work(901, 11)]);
    const result = await read("t", COURSE);
    expect(result.kind === "ok" ? result.value.grades.length : 0).toBe(GRADE_BATCH + 3);
    expect(batches.map((ids) => ids.length)).toEqual([2, GRADE_BATCH, 1]);
    expect(batches[0]).toEqual(["doc-900", "doc-901"]);
    expect(transactions()).toBe(4);
  });

  it("answers an empty list for a course without a grade and not_found for no course", async () => {
    const empty = {
      ...work(1),
      assignmentId: null,
      documentId: null,
      studentId: null,
      title: null,
    };
    const none = port([empty]);
    expect(await none.read("t", COURSE)).toEqual({
      kind: "ok",
      value: { official: false, grades: [], anonymousAssignmentIds: [uuid(99)] },
    });
    expect(none.batches).toEqual([]);
    expect(await port([]).read("t", COURSE)).toEqual({ kind: "not_found" });
    const malformed = port([]);
    expect(await malformed.read("t", "k1")).toEqual({ kind: "not_found" });
    expect(malformed.transactions()).toBe(0);
  });

  it("never answers a partial list", async () => {
    const unavailable = { kind: "unavailable" };
    const works = [work(1), work(2)];
    // The right to a work ended, or the work was erased, after the list.
    expect(await port(works, () => coded("ZD403")).read("t", COURSE)).toEqual(unavailable);
    expect(await port(works, () => [grade("doc-1")]).read("t", COURSE)).toEqual(unavailable);
    for (const bad of [
      { grade: "6" },
      { published: null },
      { recorded: "2026-12-01" },
      { points: "21.0" },
      { maxPoints: null },
    ]) {
      const rows = (ids: string[]) => ids.map((id) => grade(id, bad));
      expect(await port(works, rows).read("t", COURSE), JSON.stringify(bad)).toEqual(unavailable);
    }
    for (const bad of [
      { documentId: null },
      { studentId: "ana" },
      { givenName: null },
      { title: "" },
      { hidden: ["z1"] },
      { hidden: null },
    ]) {
      const rows = [work(1, 10, bad), work(2, 10, bad)];
      expect(await port(rows).read("t", COURSE), JSON.stringify(bad)).toEqual(unavailable);
    }
    expect(await port([work(1), work(1)]).read("t", COURSE)).toEqual(unavailable);
  });

  it("maps a missing session and any other failure to closed kinds", async () => {
    expect(await port(coded("ZD401")).read("t", COURSE)).toEqual({ kind: "unauthenticated" });
    expect(await port([work(1)], () => coded("ZD401")).read("t", COURSE)).toEqual({
      kind: "unauthenticated",
    });
    expect(await port(coded("57014")).read("t", COURSE)).toEqual({ kind: "unavailable" });
  });
});
