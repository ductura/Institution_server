import { describe, expect, it } from "vitest";

import { statusExportOf } from "./status-export.ts";

type Raw = Record<string, unknown>;
/** A database row with some columns changed; the column names stay strings. */
const withColumns = (row: Raw, ...pairs: [string, unknown][]): Raw => ({
  ...row,
  ...Object.fromEntries(pairs),
});

describe("statusExportOf (the check of the database rows)", () => {
  const ok: Raw = Object.fromEntries([
    ["outcome", "ok"],
    ["assignment_id", null],
    ["assignment_title", null],
    ["student_id", "00000000-0000-4000-8000-000000000b01"],
    ["given_name", "Ana"],
    ["family_name", "Anić"],
    ["work_state", "submitted"],
    ["submitted_minute", new Date("2026-12-01T10:15:00Z")],
    ["after_deadline", false],
    ["extended_due_at", null],
    ["revision_count", 1],
    ["withheld", false],
  ]);
  const empty = Object.fromEntries(Object.keys(ok).map((k) => [k, k === "outcome" ? "ok" : null]));

  it("keeps forbidden apart from not_found and from an empty export", () => {
    expect(statusExportOf([withColumns(empty, ["outcome", "forbidden"])], false)).toEqual({
      status: "forbidden",
    });
    expect(statusExportOf([withColumns(empty, ["outcome", "not_found"])], false)).toEqual({
      status: "not_found",
    });
    expect(statusExportOf([empty], false)).toEqual({ status: "ok", rows: [] });
    expect(statusExportOf([empty], true)).toEqual({ status: "ok", rows: [] });
  });

  it("reads a row", () => {
    expect(statusExportOf([ok], false)).toEqual({
      status: "ok",
      rows: [
        {
          assignmentTitle: null,
          studentId: ok.student_id,
          givenName: "Ana",
          familyName: "Anić",
          workState: "submitted",
          submittedMinute: "2026-12-01T10:15:00.000Z",
          afterDeadline: false,
          extendedDueAt: null,
          revisionCount: 1,
        },
      ],
    });
  });

  it("reads a withheld row, and refuses one that still says when or who", () => {
    const withheld = withColumns(
      ok,
      ["withheld", true],
      ["given_name", null],
      ["family_name", null],
      ["submitted_minute", null],
      ["after_deadline", null],
    );
    expect(statusExportOf([withheld], false)).toMatchObject({
      status: "ok",
      rows: [{ workState: "submitted", submittedMinute: null, afterDeadline: null }],
    });
    for (const [column, value] of [
      ["given_name", "Ana"],
      ["family_name", "Anić"],
      ["submitted_minute", new Date("2026-12-01T10:15:00Z")],
      ["after_deadline", false],
      ["extended_due_at", new Date("2026-12-02T10:15:00Z")],
      ["withheld", false],
      ["withheld", null],
      ["student_id", null],
    ] as const) {
      expect(statusExportOf([withColumns(withheld, [column, value])], false), column).toEqual({
        status: "unavailable",
      });
    }
  });

  it("keeps the order of the rows of a course", () => {
    const a = withColumns(
      ok,
      ["assignment_id", "00000000-0000-4000-8000-0000000000a1"],
      ["assignment_title", "Esej"],
    );
    const b = withColumns(
      ok,
      ["assignment_id", "00000000-0000-4000-8000-0000000000a2"],
      ["assignment_title", "Rad"],
    );
    const read = statusExportOf([b, a], true);
    expect(read.status === "ok" && read.rows.map((r) => r.assignmentTitle)).toEqual([
      "Rad",
      "Esej",
    ]);
  });

  it.each([
    ["no rows", []],
    ["two outcomes", [ok, withColumns(empty, ["outcome", "forbidden"])]],
    ["an unknown outcome", [withColumns(ok, ["outcome", "maybe"])]],
    [
      "a refusal with rows",
      [withColumns(empty, ["outcome", "forbidden"]), withColumns(empty, ["outcome", "forbidden"])],
    ],
    ["an unknown state", [withColumns(ok, ["work_state", "late"])]],
    ["a submission without a minute", [withColumns(ok, ["submitted_minute", null])]],
    ["a minute without a submission", [withColumns(ok, ["work_state", "in_progress"])]],
    ["a negative count", [withColumns(ok, ["revision_count", -1])]],
    ["a bad student id", [withColumns(ok, ["student_id", "x"])]],
    ["a course row without an assignment", [{ ...ok }]],
    ["an empty row with a value", [withColumns(empty, ["given_name", "Ana"])]],
  ] as const)("%s is unavailable, never a partial file", (_name, rows) => {
    const course = _name === "a course row without an assignment";
    expect(statusExportOf(rows, course)).toEqual({
      status: "unavailable",
    });
  });
});
