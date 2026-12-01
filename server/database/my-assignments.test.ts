import { expect, it, vi } from "vitest";

import { createMyAssignmentsReader } from "./my-assignments.ts";
import type { WithActor } from "./with-actor.ts";

const token = "D".repeat(43);
const row = {
  assignmentId: "00000000-0000-4000-8000-0000000000a1",
  courseId: "00000000-0000-4000-8000-0000000000c1",
  title: "Synthetic assignment",
  courseName: "Synthetic course",
  opensAt: new Date("2026-10-01T10:00:00Z"),
  dueAt: new Date("2026-10-31T22:59:00Z"),
  workState: "returned",
};

function reader(rows: Record<string, unknown>[]) {
  const query = vi.fn(async (_sql: string) => ({ rows, rowCount: rows.length }));
  const withActor: WithActor = (provided, run) => {
    expect(provided).toBe(token);
    return run({ query } as never);
  };
  return { read: createMyAssignmentsReader(withActor), query };
}

it("reads the caller's scope in one statement and projects only the public fields", async () => {
  const { read, query } = reader([{ ...row, privateComment: "Synthetic private text" }]);
  expect(await read(token)).toEqual({
    status: "ok",
    assignments: [{ ...row, opensAt: row.opensAt.toISOString(), dueAt: row.dueAt.toISOString() }],
  });
  const sql = query.mock.calls[0];
  expect(query).toHaveBeenCalledOnce();
  expect(sql).toHaveLength(1);
});

it.each([
  { rows: [{ ...row, opensAt: new Date(NaN) }] },
  { rows: [{ ...row, dueAt: new Date("2020-01-01T00:00:00Z") }] },
  { rows: [{ ...row, workState: null }] },
  { rows: [row, row] },
])("rejects a malformed or duplicate projection as a whole", async ({ rows }) => {
  expect(await reader(rows).read(token)).toEqual({ status: "unavailable" });
});

it("separates authentication failure from an unavailable query", async () => {
  const withError = (code: string) =>
    createMyAssignmentsReader(async () => {
      throw Object.assign(new Error("synthetic"), { code });
    });
  expect(await withError("ZD401")(token)).toEqual({ status: "unauthenticated" });
  expect(await withError("42501")(token)).toEqual({ status: "unavailable" });
});
