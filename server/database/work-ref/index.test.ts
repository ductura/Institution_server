import { describe, expect, it } from "vitest";

import type { WithActor } from "../index.ts";
import {
  namesWithheld,
  shownStudentIds,
  shownWorkIds,
  WorkRefMalformed,
  type ResolvedWorkId,
  withStudent,
  withWork,
  withWorks,
  workNamesWithheld,
} from "./index.ts";

type Call = { readonly text: string; readonly values: readonly unknown[] };

/** A withActor whose every query answers the next of `answers`. */
function fake(answers: readonly (readonly object[])[]) {
  const calls: Call[] = [];
  const tokens: unknown[] = [];
  const withActor = (async (token: unknown, fn: (tx: unknown) => Promise<unknown>) => {
    tokens.push(token);
    return fn({
      query: async (text: string, values: readonly unknown[] = []) => {
        calls.push({ text, values });
        const rows = answers[calls.length - 1] ?? [];
        return { rows, rowCount: rows.length };
      },
    });
  }) as WithActor;
  return { calls, tokens, withActor };
}

describe("withWork", () => {
  it("resolves the reference first and gives both ids to the same transaction", async () => {
    const { calls, tokens, withActor } = fake([[{ id: "work-1", shown_id: "label-1" }], []]);
    const answer = await withWork(withActor, "token", "label-1", async (tx, work) => {
      await tx.query("SELECT 1", [work.id]);
      return work.shownId;
    });
    expect(answer).toBe("label-1");
    expect(tokens).toEqual(["token"]);
    expect(calls.map((call) => call.values)).toEqual([["label-1"], ["work-1"]]);
    expect(calls[0]!.text).toContain("collaboration.resolve_work_ref($1)");
  });

  it.each([
    ["no row", []],
    [
      "two rows",
      [
        { id: "a", shown_id: "a" },
        { id: "b", shown_id: "b" },
      ],
    ],
    ["no id", [{ id: null, shown_id: "a" }]],
    ["no shown id", [{ id: "a", shown_id: null }]],
  ])("does not run the body on %s", async (_name, rows) => {
    const { withActor } = fake([rows]);
    let ran = false;
    const answer = withWork(withActor, "token", "a", async () => {
      ran = true;
    });
    await expect(answer).rejects.toBeInstanceOf(WorkRefMalformed);
    expect(ran).toBe(false);
  });

  it("leaves an error of the database as it is", async () => {
    const failure = Object.assign(new Error("lock"), { code: "55P03" });
    const withActor = (async (_token: unknown, fn: (tx: unknown) => Promise<unknown>) =>
      fn({ query: () => Promise.reject(failure) })) as WithActor;
    await expect(withWork(withActor, "token", "a", async () => 1)).rejects.toBe(failure);
  });
});

describe("withWorks", () => {
  const pairs = [
    { id: "work-2", shown_id: "label-2" },
    { id: "work-1", shown_id: "label-1" },
  ];

  it("resolves all references in one first statement and keeps their order", async () => {
    const { calls, withActor } = fake([pairs]);
    const works = await withWorks(
      withActor,
      "token",
      ["label-2", "label-1"],
      async (_tx, found) => found,
    );
    expect(works).toEqual([
      { id: "work-2", shownId: "label-2" },
      { id: "work-1", shownId: "label-1" },
    ]);
    expect(calls.map((call) => call.values)).toEqual([[["label-2", "label-1"]]]);
    expect(calls[0]!.text).toContain("collaboration.resolve_work_ref(q.ref)");
  });

  it.each([
    ["a missing row", pairs.slice(1)],
    ["a row without an id", [pairs[0]!, { id: null, shown_id: "label-1" }]],
  ])("does not run the body on %s", async (_name, rows) => {
    const { withActor } = fake([rows]);
    let ran = false;
    const answer = withWorks(withActor, "token", ["label-2", "label-1"], async () => {
      ran = true;
    });
    await expect(answer).rejects.toBeInstanceOf(WorkRefMalformed);
    expect(ran).toBe(false);
  });
});

describe("withStudent", () => {
  it("resolves the student within the assignment", async () => {
    const { calls, withActor } = fake([[{ id: "student-1", shown_id: "label-1" }]]);
    const student = await withStudent(
      withActor,
      "token",
      { assignmentId: "assignment-1", ref: "label-1" },
      async (_tx, found) => found,
    );
    expect(student).toEqual({ id: "student-1", shownId: "label-1" });
    expect(calls[0]!.values).toEqual(["assignment-1", "label-1"]);
  });
});

describe("shownWorkIds", () => {
  const read = (rows: readonly object[], ids: readonly string[]) => {
    const { calls, withActor } = fake([rows]);
    return { calls, map: withActor("token", (tx) => shownWorkIds(tx, ids)) };
  };

  it("maps each work to the id to write and leaves out what the caller may not be told", async () => {
    const { calls, map } = read([{ id: "a", shown_id: "label-a" }], ["a", "b"]);
    expect([...(await map)]).toEqual([["a", "label-a"]]);
    expect(calls[0]!.values).toEqual([["a", "b"]]);
  });

  it("asks nothing for an empty list", async () => {
    const { calls, map } = read([], []);
    expect((await map).size).toBe(0);
    expect(calls).toEqual([]);
  });

  it("refuses a row without both ids", async () => {
    await expect(read([{ id: "a", shown_id: null }], ["a"]).map).rejects.toBeInstanceOf(
      WorkRefMalformed,
    );
  });
});

describe("shownStudentIds", () => {
  it("maps the students of one assignment and asks nothing for an empty list", async () => {
    const { calls, withActor } = fake([[{ id: "a", shown_id: "label-a" }]]);
    const read = (ids: readonly string[]) =>
      withActor("token", (tx) => shownStudentIds(tx, "assignment-1", ids));
    expect([...(await read(["a", "b"]))]).toEqual([["a", "label-a"]]);
    expect(calls[0]!.values).toEqual(["assignment-1", ["a", "b"]]);
    expect((await read([])).size).toBe(0);
    expect(calls).toHaveLength(1);
  });
});

describe("namesWithheld", () => {
  const read = (rows: readonly object[]) =>
    fake([rows]).withActor("token", (tx) => namesWithheld(tx, "assignment-1"));

  it("answers whether the caller is not told the names of the assignment", async () => {
    expect(await read([{ withheld: true }])).toBe(true);
    expect(await read([{ withheld: false }])).toBe(false);
  });

  it("refuses an answer that is not one boolean", async () => {
    await expect(read([])).rejects.toBeInstanceOf(WorkRefMalformed);
    await expect(read([{ withheld: null }])).rejects.toBeInstanceOf(WorkRefMalformed);
  });
});

describe("workNamesWithheld", () => {
  const read = (rows: readonly object[]) =>
    fake([rows]).withActor("token", (tx) => workNamesWithheld(tx, "work-1" as ResolvedWorkId));

  it("tells by whether the actor may see the id of the work itself", async () => {
    await expect(read([{ id: "work-1", shown_id: "work-1" }])).resolves.toBe(false);
    await expect(read([{ id: "work-1", shown_id: "label-1" }])).resolves.toBe(true);
  });

  it("withholds the names of a work the actor has no relation to", async () => {
    await expect(read([])).resolves.toBe(true);
  });
});
