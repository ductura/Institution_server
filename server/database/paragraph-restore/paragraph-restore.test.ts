// The port of the restored paragraphs (R-205) over a scripted transaction: the
// statements and their parameters, every outcome, every refusal and every
// malformed answer. Every value is invented.
import { describe, expect, it } from "vitest";

import type { WithActor } from "../index.ts";

import { createParagraphRestores } from "./index.ts";

const BLOCK = "00000000-0000-4000-8000-000000205001";
const ASKED = { fromRevision: 2, revision: 4, blockId: BLOCK };
const HASH = "a".repeat(64);
const ROW = { segmentHash: HASH, revision: "4", blockId: BLOCK, fromRevision: "2" };
const found = [{ outcome: "found" }];

function scripted(answers: (object[] | object)[], shown = (asked: unknown): unknown => asked) {
  const seen: { sql: string; values: readonly unknown[] }[] = [];
  const withActor = (async (_token: string, run: (tx: unknown) => unknown) =>
    run({
      async query(sql: string, values: readonly unknown[]) {
        if (sql.includes("resolve_work_ref"))
          return { rows: [{ id: "pravi-rad", shown_id: shown("pravi-rad") }] };
        seen.push({ sql, values });
        const answer = answers.shift();
        if (!Array.isArray(answer)) throw answer;
        return { rows: answer };
      },
    })) as unknown as WithActor;
  return { seen, port: createParagraphRestores(withActor) };
}

describe("record", () => {
  it("asks once for exactly the named paragraph and revisions", async () => {
    const { seen, port } = scripted([[{ outcome: "recorded", revision: "4" }]]);
    expect(await port.record("token", "rad", ASKED)).toEqual({
      status: "ok",
      outcome: "recorded",
      revision: 4,
    });
    expect(seen).toEqual([
      {
        sql: "SELECT outcome, revision::text AS revision FROM app.record_paragraph_restore($1, $2::bigint, $3::bigint, $4::uuid)",
        values: ["rad", 2, 4, BLOCK],
      },
    ]);
  });

  it.each([
    [
      [{ outcome: "already_recorded", revision: "4" }],
      { status: "ok", outcome: "already_recorded", revision: 4 },
    ],
    [
      [{ outcome: "no_matching_revision", revision: null }],
      { status: "ok", outcome: "no_matching_revision" },
    ],
    [[{ outcome: "not_found", revision: null }], { status: "not_found" }],
    [{ code: "ZD401" }, { status: "unauthenticated" }],
    [{ code: "ZD422" }, { status: "invalid" }],
    [{ code: "40001" }, { status: "unavailable" }],
    [[], { status: "unavailable" }],
    [[{ outcome: "recorded", revision: "3" }], { status: "unavailable" }],
    [[{ outcome: "recorded", revision: null }], { status: "unavailable" }],
    [[{ outcome: "nepoznato", revision: "4" }], { status: "unavailable" }],
    [
      [
        { outcome: "recorded", revision: "4" },
        { outcome: "recorded", revision: "4" },
      ],
      { status: "unavailable" },
    ],
  ])("turns %j into %j", async (answer, expected) => {
    expect(await scripted([answer]).port.record("token", "rad", ASKED)).toEqual(expected);
  });
});

describe("read", () => {
  it("asks for the access first, then for the paragraphs of the resolved work", async () => {
    const { seen, port } = scripted([found, [ROW]]);
    expect(await port.read("token", "pravi-rad")).toEqual({
      status: "ok",
      restores: [{ segmentHash: HASH, revision: 4, blockId: BLOCK, restoredFromRevision: 2 }],
    });
    expect(seen.map(({ sql }) => /app\.\w+/u.exec(sql)?.[0])).toEqual([
      "app.read_replay_source",
      "app.read_replay_paragraph_restores",
    ]);
    expect(seen.map(({ values }) => values)).toEqual([["pravi-rad"], ["pravi-rad"]]);
    expect(await scripted([found, []]).port.read("token", "pravi-rad")).toEqual({
      status: "ok",
      restores: [],
    });
  });

  it("says not_found without access and never reads the paragraphs", async () => {
    const { seen, port } = scripted([[{ outcome: "not_found" }]]);
    expect(await port.read("token", "pravi-rad")).toEqual({ status: "not_found" });
    expect(seen).toHaveLength(1);
  });

  it("stays closed while the names of the works are hidden", async () => {
    const { seen, port } = scripted([found, [ROW]], () => "oznaka");
    expect(await port.read("token", "oznaka")).toEqual({ status: "not_found" });
    expect(seen).toHaveLength(1);
  });

  it.each([
    ["an unreadable record", [[{ outcome: "unavailable" }]]],
    ["no access row", [[]]],
    ["a failed read", [found, { code: "40001" }]],
    ["a malformed hash", [found, [{ ...ROW, segmentHash: "A" }]]],
    ["a malformed revision", [found, [{ ...ROW, revision: "0" }]]],
    ["a source that is not earlier", [found, [{ ...ROW, fromRevision: "4" }]]],
    ["a missing paragraph", [found, [{ ...ROW, blockId: null }]]],
  ])("is unavailable for %s", async (_name, answers) => {
    expect(await scripted([...answers]).port.read("token", "pravi-rad")).toEqual({
      status: "unavailable",
    });
  });

  it("is unauthenticated without a live session", async () => {
    expect(await scripted([{ code: "ZD401" }]).port.read("token", "pravi-rad")).toEqual({
      status: "unauthenticated",
    });
  });
});
