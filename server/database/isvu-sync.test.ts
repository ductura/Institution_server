import { describe, expect, it, vi } from "vitest";

import { withRefs } from "../../test-support/work-ref/index.ts";

import { createIsvuGradeExports, createMyIsvuSyncReader, myIsvuSyncOf } from "./isvu-sync.ts";
import type { WithActor } from "./with-actor.ts";

// SRV-DS-ISVU-SINK: the reader over app.my_isvu_sync(); synthetic rows only.
const AT = new Date("2026-11-21T09:30:00.000Z");

function withRows(rows: unknown[] | Error): WithActor {
  return vi.fn(async (_token, fn) =>
    fn({
      query: async () => {
        if (rows instanceof Error) throw rows;
        return { rows: rows as never[], rowCount: rows.length };
      },
    }),
  ) as unknown as WithActor;
}

describe("myIsvuSyncOf", () => {
  it("a synced member reads the time of the latest counted import", () => {
    expect(myIsvuSyncOf([{ syncedAt: AT, unrecognized: false }])).toStrictEqual({
      syncedAt: "2026-11-21T09:30:00.000Z",
      unrecognized: false,
    });
  });

  it("without a counted import the time is null; unrecognized is passed on as is", () => {
    expect(myIsvuSyncOf([{ syncedAt: null, unrecognized: true }])).toStrictEqual({
      syncedAt: null,
      unrecognized: true,
    });
    expect(myIsvuSyncOf([{ syncedAt: null, unrecognized: false }])).toStrictEqual({
      syncedAt: null,
      unrecognized: false,
    });
  });

  it.each([
    ["no row", []],
    [
      "two rows",
      [
        { syncedAt: AT, unrecognized: false },
        { syncedAt: AT, unrecognized: false },
      ],
    ],
    ["a null unrecognized", [{ syncedAt: null, unrecognized: null }]],
    ["a text unrecognized", [{ syncedAt: null, unrecognized: "false" }]],
    ["a text time", [{ syncedAt: "2026-11-21", unrecognized: false }]],
    ["an invalid time", [{ syncedAt: new Date(Number.NaN), unrecognized: false }]],
    ["a missing time", [{ unrecognized: false }]],
  ])("throws on %s", (ignoredLabel, rows) => {
    expect(() => myIsvuSyncOf(rows as Parameters<typeof myIsvuSyncOf>[0])).toThrow(
      "myIsvuSync: malformed row",
    );
  });
});

describe("createMyIsvuSyncReader", () => {
  it("reads one statement in withActor with the token", async () => {
    const withActor = withRows([{ syncedAt: AT, unrecognized: false }]);
    const token = "a".repeat(43);
    await expect(createMyIsvuSyncReader(withActor)(token)).resolves.toStrictEqual({
      ok: true,
      value: { syncedAt: AT.toISOString(), unrecognized: false },
    });
    expect(vi.mocked(withActor).mock.calls[0]![0]).toBe(token);
  });

  it("ZD401 is unauthenticated, anything else is thrown on", async () => {
    const zd401 = Object.assign(new Error("not authenticated"), { code: "ZD401" });
    await expect(createMyIsvuSyncReader(withRows(zd401))("t")).resolves.toStrictEqual({
      ok: false,
      reason: "unauthenticated",
    });
    const other = Object.assign(new Error("down"), { code: "08006" });
    await expect(createMyIsvuSyncReader(withRows(other))("t")).rejects.toBe(other);
  });
});

describe("createIsvuGradeExports.preview", () => {
  const ID = "00000000-0000-4000-8000-0000000000a1";
  const previewed = Object.fromEntries([
    ["outcome", "previewed"],
    ["export_id", ID],
    ["expires_at", "2026-11-21T09:30:00.000Z"],
    ["students", []],
  ]);
  const preview = async (assignmentId: string | null, withheld: boolean) => {
    const withActor = withRows([{ answer: previewed, slug: "fak-a" }]);
    const within = vi.fn(async () => "sent");
    const step = await createIsvuGradeExports(withRefs(withActor, {}, withheld)).preview(
      "t".repeat(43),
      { courseId: ID, assignmentId, studentIds: [] },
      within,
    );
    return { step, calls: within.mock.calls.length };
  };

  it("gives no form of an assignment whose works go without a name", async () => {
    expect(await preview(ID, true)).toEqual({ step: { status: "not_found" }, calls: 0 });
    expect(await preview(ID, false)).toEqual({
      step: { status: "done", value: "sent" },
      calls: 1,
    });
  });

  it("gives the form of the course grades, which belongs to no assignment", async () => {
    expect(await preview(null, true)).toEqual({
      step: { status: "done", value: "sent" },
      calls: 1,
    });
  });
});
