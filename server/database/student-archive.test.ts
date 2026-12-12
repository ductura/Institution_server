import { expect, it, vi } from "vitest";

import { RETENTION_CATALOG } from "../domain/index.ts";

import { archiveDeletesOn, createStudentArchiveReader } from "./student-archive.ts";
import type { WithActor } from "./with-actor.ts";

const token = "D".repeat(43);
const row = {
  workId: "doc-synthetic-1",
  workKind: "text",
  assignmentId: "00000000-0000-4000-8000-0000000000a1",
  assignmentTitle: "Izmišljeni zadatak",
  courseId: "00000000-0000-4000-8000-0000000000c1",
  courseName: "Izmišljeni kolegij",
  academicYear: "2026/2027",
  submittedAt: [new Date("2026-11-02T09:15:00Z"), new Date("2026-11-03T21:40:00Z")],
  afterDeadline: [false, true],
  withdrawn: [true, false],
};

function reader(rows: Record<string, unknown>[] | Error) {
  const query = vi.fn(async (_sql: string) => {
    if (rows instanceof Error) throw rows;
    return { rows, rowCount: rows.length };
  });
  const withActor: WithActor = (provided, run) => {
    expect(provided).toBe(token);
    return run({ query } as never);
  };
  return { read: createStudentArchiveReader(withActor), query };
}

it("answers the own works with every submission, oldest first, and no deletion day", async () => {
  const { read, query } = reader([
    row,
    { ...row, workId: "doc-synthetic-2", submittedAt: [], afterDeadline: [], withdrawn: [] },
  ]);
  expect(await read(token)).toEqual({
    status: "ok",
    works: [
      {
        workId: "doc-synthetic-1",
        workKind: "text",
        assignmentId: row.assignmentId,
        assignmentTitle: row.assignmentTitle,
        courseId: row.courseId,
        courseName: row.courseName,
        academicYear: "2026/2027",
        submissions: [
          { submittedAt: "2026-11-02T09:15:00.000Z", afterDeadline: false, withdrawn: true },
          { submittedAt: "2026-11-03T21:40:00.000Z", afterDeadline: true, withdrawn: false },
        ],
        deletesOn: null,
      },
      expect.objectContaining({ workId: "doc-synthetic-2", submissions: [], deletesOn: null }),
    ],
  });
  expect(query).toHaveBeenCalledTimes(1);
  expect(query.mock.calls[0]?.[0]).toContain("institution.student_archive()");
});

it("answers an empty list when the caller has no work", async () => {
  expect(await read0()).toEqual({ status: "ok", works: [] });
  async function read0() {
    return reader([]).read(token);
  }
});

it.each([
  ["a bad kind", { workKind: "docx" }],
  ["an upper case id", { assignmentId: row.assignmentId.toUpperCase() }],
  ["an empty title", { assignmentTitle: "" }],
  ["a year not as 2026/2027", { academicYear: "2026" }],
  ["arrays of unequal length", { afterDeadline: [false] }],
  ["a submission time that is no date", { submittedAt: ["2026-11-02", new Date()] }],
  ["a null deadline flag", { afterDeadline: [null, true] }],
  ["a work id too long", { workId: "x".repeat(257) }],
])("makes the whole answer unavailable for a row with %s", async (_name, change) => {
  expect(
    await reader([
      { ...row, workId: "doc-ok" },
      { ...row, ...change },
    ]).read(token),
  ).toEqual({
    status: "unavailable",
  });
});

it("makes a repeated work unavailable, never a list with it twice", async () => {
  expect(await reader([row, row]).read(token)).toEqual({ status: "unavailable" });
});

it("answers unauthenticated for ZD401 and unavailable for any other failure", async () => {
  const signedOut = Object.assign(new Error("not authenticated"), { code: "ZD401" });
  expect(await reader(signedOut).read(token)).toEqual({ status: "unauthenticated" });
  expect(await reader(new Error("down")).read(token)).toEqual({ status: "unavailable" });
});

it("ties deletesOn to the catalogue: null while the period of versions waits for D-30", () => {
  // When D-30 decides the period, the day it counts from must be decided too;
  // until then this read would refuse to guess (undefined -> unavailable).
  const versions = RETENTION_CATALOG.find((entry) => entry.key === "versions");
  expect(versions?.retentionDays).toBeNull();
  expect(archiveDeletesOn()).toBeNull();
});
