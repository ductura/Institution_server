import { describe, expect, it } from "vitest";

import { withRefs } from "../../../test-support/work-ref/index.ts";
import type { ActorTransaction, WithActor } from "../index.ts";
import { CHANGE_CRITERIA_LIMIT, createChangeCriteria } from "./index.ts";

const LABELS = { oznaka: "work" };
function portFor(rows: unknown[]) {
  const calls: unknown[] = [];
  const withActor: WithActor = (token, work) =>
    work({
      async query(sql: string, values: readonly unknown[]) {
        calls.push({ token, sql, values });
        return { rows, rowCount: rows.length };
      },
    } as ActorTransaction);
  return { port: createChangeCriteria(withRefs(withActor, LABELS)), calls };
}
// The database answers snake_case keys; built from pairs (naming-convention).
const answer = (rubricVersion: unknown) => Object.fromEntries([["rubric_version", rubricVersion]]);
const row = (blockId: unknown, criterionId: unknown = "sources", rubricVersion: unknown = 2) => ({
  ...answer(rubricVersion),
  ...Object.fromEntries([
    ["block_id", blockId],
    ["criterion_id", criterionId],
  ]),
});
const LINK = { fromRevision: 2, toRevision: 5, blockId: "blok-1", criterionId: "sources" };

describe("change criteria", () => {
  it("reads the links of one pair with the caller's session", async () => {
    const { port, calls } = portFor([row("blok-1"), row("blok-2", "method")]);
    expect(await port.list("session", "work", 2, 5)).toEqual({
      status: "ok",
      documentId: "work",
      rubricVersion: 2,
      links: [
        { blockId: "blok-1", criterionId: "sources" },
        { blockId: "blok-2", criterionId: "method" },
      ],
    });
    expect(calls).toEqual([
      {
        token: "session",
        sql: expect.stringContaining("list_change_criteria($1, $2, $3)"),
        values: ["work", 2, 5],
      },
    ]);
  });

  it("asks for the work itself and answers with the label the teacher used", async () => {
    const { port, calls } = portFor([row("blok-1")]);
    expect(await port.list("session", "oznaka", 2, 5)).toMatchObject({ documentId: "oznaka" });
    expect(await port.set("session", "oznaka", LINK)).toMatchObject({ status: "ok" });
    expect(calls).toMatchObject([
      { values: ["work", 2, 5] },
      { values: ["work", 2, 5, "blok-1", "sources"] },
    ]);
  });

  it("one row without a block is the version and no link", async () => {
    expect(await portFor([row(null, null, 0)]).port.list("session", "work", 2, 5)).toEqual({
      status: "ok",
      documentId: "work",
      rubricVersion: 0,
      links: [],
    });
  });

  it.each([
    ["no row", []],
    ["a version as text", [row("blok-1", "sources", "2")]],
    ["a negative version", [row("blok-1", "sources", -1)]],
    ["two versions", [row("blok-1"), row("blok-2", "method", 3)]],
    ["a block twice", [row("blok-1"), row("blok-1", "method")]],
    ["a wrong order", [row("blok-2"), row("blok-1")]],
    ["a link without a criterion", [row("blok-1", null)]],
    ["an empty row beside a link", [row("blok-1"), row(null, null)]],
    [
      "more than the limit",
      Array.from({ length: CHANGE_CRITERIA_LIMIT + 1 }, (_, i) =>
        row(`b${String(i).padStart(4, "0")}`),
      ),
    ],
  ])("refuses an answer with %s", async (_name, rows) => {
    expect(await portFor(rows).port.list("session", "work", 2, 5)).toEqual({
      status: "unavailable",
    });
  });

  it("links and unlinks one block, and answers the rubric version", async () => {
    const { port, calls } = portFor([answer(2)]);
    expect(await port.set("session", "work", LINK)).toEqual({ status: "ok", rubricVersion: 2 });
    expect(await port.set("session", "work", { ...LINK, criterionId: null })).toEqual({
      status: "ok",
      rubricVersion: 2,
    });
    expect(calls).toEqual(
      ["sources", null].map((criterionId) => ({
        token: "session",
        sql: expect.stringContaining("save_change_criterion($1, $2, $3, $4, $5)"),
        values: ["work", 2, 5, "blok-1", criterionId],
      })),
    );
    for (const rows of [[], [answer(null)], [answer(1), {}]]) {
      expect(await portFor(rows).port.set("session", "work", LINK)).toEqual({
        status: "unavailable",
      });
    }
  });

  it.each([
    ["ZD401", "unauthenticated"],
    ["ZD403", "not_found"],
    ["ZD422", "invalid"],
    ["XX000", "unavailable"],
  ])("returns a closed status for %s", async (code, status) => {
    const port = createChangeCriteria(async () => {
      throw Object.assign(new Error("private"), { code });
    });
    expect(await port.list("session", "work", 2, 5)).toEqual({ status });
    expect(await port.set("session", "work", LINK)).toEqual({ status });
  });
});
