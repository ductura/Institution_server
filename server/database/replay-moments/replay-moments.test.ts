// The port of the replay moments (R-13-SRV) over a scripted transaction. Every id is invented.
import { describe, expect, it } from "vitest";

import type { WithActor } from "../index.ts";

import { createReplayMoments } from "./index.ts";

const T = "00000000-0000-4000-8000-000000000a01";
const C = "00000000-0000-4000-8000-000000000a02";
// The database answers snake_case keys; built from pairs (naming-convention).
const row = (
  kind: string,
  thread: string | null,
  id: string | null,
  attempt: number | null,
  revision: unknown,
) =>
  Object.fromEntries([
    ["kind", kind],
    ["thread_id", thread],
    ["comment_id", id],
    ["attempt", attempt],
    ["revision", revision],
  ]);
const comment = row("comment", T, C, null, "0");
const declaration = row("declaration", null, null, 2, "7");

function reading(answer: readonly object[] | object) {
  const asked: unknown[] = [];
  const withActor = (async (_token: string, run: (tx: unknown) => unknown) =>
    run({
      async query(sql: string, values: readonly unknown[]) {
        if (sql.includes("resolve_work_ref"))
          return { rows: [{ id: "pravi-rad", shown_id: values[0] }] };
        asked.push(...values);
        if (!Array.isArray(answer)) throw answer;
        return { rows: answer };
      },
    })) as unknown as WithActor;
  return { asked, read: createReplayMoments(withActor) };
}

describe("createReplayMoments", () => {
  it("reads the resolved work and sorts the rows into two lists", async () => {
    const { asked, read } = reading([comment, declaration]);
    expect(await read("token", "oznaka")).toEqual({
      status: "ok",
      comments: [{ threadId: T, commentId: C, revision: 0 }],
      declarations: [{ attempt: 2, revision: 7 }],
    });
    expect(asked).toEqual(["pravi-rad"]);
    expect(await reading([]).read("token", "rad")).toEqual({
      status: "ok",
      comments: [],
      declarations: [],
    });
  });

  it.each([
    [{ code: "ZD401" }, "unauthenticated"],
    [{ code: "ZD403" }, "not_found"],
    [{ code: "08006" }, "unavailable"],
    [[{ ...comment, revision: "-1" }], "unavailable"],
    [[{ ...comment, revision: 3 }], "unavailable"],
    [[{ ...comment, revision: "9007199254740993" }], "unavailable"],
    [[row("comment", T, null, null, "0")], "unavailable"],
    [[{ ...declaration, attempt: null }], "unavailable"],
    [[{ ...comment, kind: "note" }], "unavailable"],
  ])("answers %j as %s", async (answer, status) => {
    expect(await reading(answer).read("token", "rad")).toEqual({ status });
  });
});
