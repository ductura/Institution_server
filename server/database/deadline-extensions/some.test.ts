// NF-N-SKUPNO-SRV: the port of the extension for hand-picked students over a fake transaction.
// A student the command refuses (ZD403) ends the whole transaction, so withActor rolls every
// record of the request back; a student whose deadline in force is not earlier (ZD422) is skipped
// and the transaction runs again without it; the likely skips go first; bad input never reaches
// the database.
import { describe, expect, it } from "vitest";

import type { WithActor } from "../index.ts";

import { createDeadlineExtensionsSome } from "./some.ts";

const A = "00000000-0000-4000-8000-0000000000a1";
const S1 = "00000000-0000-4000-8000-0000000000e1";
const S2 = "00000000-0000-4000-8000-0000000000e2";
const S3 = "00000000-0000-4000-8000-0000000000e3";
const T = "00000000-0000-4000-8000-0000000000c1";
const DUE = "2026-12-27T23:00:00.000Z";
const BEFORE = new Date("2026-12-20T23:00:00.000Z");

type ListRow = { studentId: string | null; dueAt: string };

/**
 * A fake database: `notLater` students raise ZD422, `refused` ZD403, others get a record. Each
 * withActor call is one transaction; `committed` holds the records of the transactions that
 * returned, `attempts` the students each transaction asked for, in order.
 */
function fake(options: { notLater?: string[]; refused?: string[]; list?: ListRow[] } = {}) {
  const committed: string[] = [];
  const attempts: string[][] = [];
  let seq = 0;
  const withActor: WithActor = async (_token, run) => {
    const written: string[] = [];
    const asked: string[] = [];
    attempts.push(asked);
    const result = await run({
      async query<Row>(sql: string, values?: readonly unknown[]) {
        if (sql.includes("institution.deadline_extensions(")) {
          const rows = (options.list ?? []).map((row, at) => ({
            id: `00000000-0000-4000-8000-00000000f${String(at).padStart(3, "0")}`,
            studentId: row.studentId,
            previousDueAt: BEFORE,
            dueAt: new Date(row.dueAt),
            reasonId: null,
            createdBy: T,
            createdAt: BEFORE,
          }));
          return { rows: rows as Row[], rowCount: rows.length };
        }
        const student = String(values?.[1]);
        asked.push(student);
        if (options.refused?.includes(student)) throw Object.assign(new Error(), { code: "ZD403" });
        if (options.notLater?.includes(student)) {
          throw Object.assign(new Error(), { code: "ZD422" });
        }
        written.push(student);
        seq += 1;
        const row = {
          id: `00000000-0000-4000-8000-0000000001${String(seq).padStart(2, "0")}`,
          studentId: student,
          previousDueAt: BEFORE,
          dueAt: new Date(String(values?.[2])),
          reasonId: values?.[3],
          createdBy: T,
          createdAt: BEFORE,
          earlierSubmissions: student === S1,
        };
        return { rows: [row] as Row[], rowCount: 1 };
      },
    });
    committed.push(...written);
    return result;
  };
  return { port: createDeadlineExtensionsSome(withActor), committed, attempts };
}

const input = (studentIds: string[], extra: Record<string, string> = {}) => ({
  assignmentId: A,
  studentIds,
  dueAt: DUE,
  reasonId: "technical",
  ...extra,
});

describe("addForSome", () => {
  it("writes a record of scope one for each student in one transaction, answered in the order sent", async () => {
    const run = fake();
    const result = await run.port.addForSome("t", input([S2, S1]));
    expect(result).toMatchObject({
      status: "added",
      items: [
        { studentId: S2, outcome: "extended", existingSubmissionsUnchanged: false },
        {
          studentId: S1,
          outcome: "extended",
          extension: { scope: "one", studentId: S1, dueAt: DUE, reasonId: "technical" },
          existingSubmissionsUnchanged: true,
        },
      ],
    });
    expect(run.attempts).toEqual([[S2, S1]]);
    expect(run.committed).toEqual([S2, S1]);
  });

  it("skips a student whose deadline in force is not earlier and writes the rest in a new transaction", async () => {
    const run = fake({ notLater: [S2] });
    const result = await run.port.addForSome("t", input([S1, S2, S3]));
    expect(result).toMatchObject({
      status: "added",
      items: [
        { studentId: S1, outcome: "extended" },
        { studentId: S2, outcome: "skipped", reason: "not_later" },
        { studentId: S3, outcome: "extended" },
      ],
    });
    // The first transaction failed at S2 and was rolled back: only the second one counts.
    expect(run.attempts).toEqual([
      [S1, S2],
      [S1, S3],
    ]);
    expect(run.committed).toEqual([S1, S3]);
  });

  it("asks first for the students with a visible extension at or after dueAt", async () => {
    const run = fake({
      notLater: [S3],
      list: [
        { studentId: null, dueAt: "2026-12-21T23:00:00.000Z" },
        { studentId: S3, dueAt: "2026-12-30T23:00:00.000Z" },
      ],
    });
    const result = await run.port.addForSome("t", input([S1, S2, S3]));
    expect(result).toMatchObject({ status: "added" });
    expect(run.attempts).toEqual([[S3], [S1, S2]]);
  });

  it("skips every student when none is later and commits nothing", async () => {
    const run = fake({ notLater: [S1, S2] });
    expect(await run.port.addForSome("t", input([S1, S2]))).toEqual({
      status: "added",
      items: [
        { studentId: S1, outcome: "skipped", reason: "not_later" },
        { studentId: S2, outcome: "skipped", reason: "not_later" },
      ],
    });
    expect(run.attempts).toHaveLength(3);
    expect(run.committed).toEqual([]);
  });

  it("a refused student after a written one refuses the whole request and commits nothing", async () => {
    const run = fake({ refused: [S2] });
    expect(await run.port.addForSome("t", input([S1, S2, S3]))).toEqual({ status: "not_found" });
    expect(run.attempts).toEqual([[S1, S2]]);
    expect(run.committed).toEqual([]);
  });

  it("a refusal after a skip still refuses the whole request", async () => {
    const run = fake({ notLater: [S1], refused: [S3] });
    expect(await run.port.addForSome("t", input([S1, S2, S3]))).toEqual({ status: "not_found" });
    expect(run.committed).toEqual([]);
  });

  it("no session is unauthorized", async () => {
    const withActor: WithActor = () =>
      Promise.reject(Object.assign(new Error(), { code: "ZD401" }));
    const port = createDeadlineExtensionsSome(withActor);
    expect(await port.addForSome("t", input([S1]))).toEqual({ status: "unauthorized" });
  });

  it.each([
    ["no student", input([])],
    ["a repeated student", input([S1, S1])],
    ["an upper-case id", input([S1.toUpperCase()])],
    [
      "more than 200",
      input(
        Array.from({ length: 201 }, (_, i) => `${S1.slice(0, -3)}${String(i).padStart(3, "0")}`),
      ),
    ],
    ["the reason all", input([S1], { reasonId: "all" })],
    ["a time that is not an instant", input([S1], { dueAt: "2026-12-27" })],
    ["a malformed assignment", { ...input([S1]), assignmentId: "z1" }],
  ])("%s is invalid input and reaches no database", async (_name, sent) => {
    const run = fake();
    expect(await run.port.addForSome("t", sent)).toEqual({ status: "invalid_input" });
    expect(run.attempts).toEqual([]);
  });

  it("an answer that is not the record asked for rolls back and throws", async () => {
    const withActor: WithActor = (_token, run) =>
      run({
        async query<Row>(sql: string) {
          if (sql.includes("deadline_extensions(")) return { rows: [] as Row[], rowCount: 0 };
          return { rows: [] as Row[], rowCount: 0 };
        },
      });
    await expect(
      createDeadlineExtensionsSome(withActor).addForSome("t", input([S1])),
    ).rejects.toThrow("unconfirmed deadline extension");
  });
});
