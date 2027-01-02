// The live view port over a fake withActor (Ductus live-route.test.ts at
// 078c780, the database half): the statements, the ZD codes, the checks of a
// row, and that bytes are served only when they match their stored hash. All
// values are invented.
import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import { withRefs } from "../../test-support/work-ref/index.ts";
import {
  REVISION_ZERO_SHA256,
  REVISION_ZERO_V2_SHA256,
  REVISION_ZERO_V3_SHA256,
  REVISION_ZERO_V4_SHA256,
  REVISION_ZERO_V5_SHA256,
} from "../domain/index.ts";

import { createLiveStates } from "./live-state.ts";
import type { ActorTransaction, WithActor } from "./with-actor.ts";

const TOKEN = "izmisljeni-token-studenta-00000000000000001";
const DOC = "izmisljeni-rad-0001";
const WRITE = "1b2c3d4e-5f60-4718-8293-a4b5c6d7e8f9";
const TEXT = '{"izmisljeno":"č"}';
const HASH = createHash("sha256").update(TEXT, "utf8").digest("hex");

function fake(answer: unknown[] | Error) {
  const seen: { token: unknown; sql: string; values: readonly unknown[] }[] = [];
  const withActor = (async (token, fn) =>
    fn({
      async query(sql: string, values: readonly unknown[] = []) {
        seen.push({ token, sql, values });
        if (answer instanceof Error) throw answer;
        return { rows: answer, rowCount: answer.length };
      },
    } as unknown as ActorTransaction)) as WithActor;
  return { states: createLiveStates(withRefs(withActor)), seen };
}
const REVISION_ZERO_SQL = `SELECT content_hash FROM evidence.document_revision
 WHERE document_id = $1 AND revision = 0`;
const coded = (code: string) => Object.assign(new Error("izmišljeno"), { code });
const MALFORMED = { status: "unavailable", reason: "row_malformed" };

it("keeps the submitted attempt on a matching ETag and omits it for a share", async () => {
  const submitted = {
    outcome: "submitted",
    content_hash: HASH,
    body: null,
    revision: "5",
    attempt: 2,
  };
  expect(await fake([submitted]).states.readTeacher(TOKEN, DOC, HASH)).toEqual({
    status: "not_modified",
    hash: HASH,
    submitted: true,
    visibility: "submitted",
    revision: 5,
    attempt: 2,
  });
  expect(
    await fake([{ ...submitted, outcome: "shared", attempt: null }]).states.readTeacher(
      TOKEN,
      DOC,
      HASH,
    ),
  ).toEqual({
    status: "not_modified",
    hash: HASH,
    submitted: false,
    visibility: "shared",
    revision: 5,
  });
});

describe("publish", () => {
  it("passes the work, the expected token and the text; answers the written token", async () => {
    const { states, seen } = fake([{ outcome: "accepted", write_token: WRITE }]);
    expect(await states.publish(TOKEN, DOC, null, TEXT, 1)).toEqual({
      status: "accepted",
      token: WRITE,
    });
    expect(seen).toEqual([
      { token: TOKEN, sql: REVISION_ZERO_SQL, values: [DOC] },
      {
        token: TOKEN,
        sql: "SELECT outcome, write_token FROM collaboration.publish_live_state($1, $2, $3)",
        values: [DOC, null, TEXT],
      },
    ]);
  });

  it.each<[string, unknown[], unknown]>([
    [
      "unchanged",
      [{ outcome: "unchanged", write_token: WRITE }],
      { status: "unchanged", token: WRITE },
    ],
    [
      "conflict",
      [{ outcome: "conflict", write_token: WRITE }],
      { status: "conflict", token: WRITE },
    ],
    [
      "conflict, nothing published",
      [{ outcome: "conflict", write_token: null }],
      { status: "conflict", token: null },
    ],
    ["accepted without a token", [{ outcome: "accepted", write_token: null }], MALFORMED],
    ["an upper-case token", [{ outcome: "accepted", write_token: WRITE.toUpperCase() }], MALFORMED],
    ["an unknown outcome", [{ outcome: "stored", write_token: WRITE }], MALFORMED],
    [
      "two rows",
      [
        { outcome: "accepted", write_token: WRITE },
        { outcome: "accepted", write_token: WRITE },
      ],
      MALFORMED,
    ],
  ])("%s", async (_name, rows, expected) => {
    expect(await fake(rows).states.publish(TOKEN, DOC, WRITE, TEXT, 1)).toEqual(expected);
  });

  it.each([
    ["ZD401", { status: "unauthenticated" }],
    ["ZD403", { status: "not_found" }],
    ["ZD422", { status: "invalid_document" }],
    ["ZD409", { status: "unavailable", reason: "database_error" }],
  ])("%s", async (code, expected) => {
    expect(await fake(coded(code)).states.publish(TOKEN, DOC, null, TEXT, 1)).toEqual(expected);
    expect(await fake(coded(code)).states.read(TOKEN, DOC, null)).toEqual(expected);
  });
});

// SRV-ED-SHEMA-V4-SPREMANJE (document-schema-v4.md §10): the live state of a
// work is kept at the version of its revision 0, read in the same transaction.
describe("publish: the version of the work", () => {
  const ZERO: Record<number, string> = {
    1: REVISION_ZERO_SHA256,
    2: REVISION_ZERO_V2_SHA256,
    3: REVISION_ZERO_V3_SHA256,
    4: REVISION_ZERO_V4_SHA256,
    // ED-OGL-POPISI-SRV-2: a v5 work takes v5 only, as a v4 work takes v4.
    5: REVISION_ZERO_V5_SHA256,
  };
  /** A transaction whose revision 0 has `hash` (or none), and which publishes when asked. */
  function work(revisionZero: unknown[]) {
    const seen: string[] = [];
    const withActor = (async (_token, fn) =>
      fn({
        async query(sql: string) {
          seen.push(sql);
          const rows =
            sql === REVISION_ZERO_SQL
              ? revisionZero
              : [{ outcome: "accepted", write_token: WRITE }];
          return { rows, rowCount: rows.length };
        },
      } as unknown as ActorTransaction)) as WithActor;
    return { states: createLiveStates(withRefs(withActor)), seen };
  }
  const VERSIONS = [1, 2, 3, 4, 5] as const;

  it.each(VERSIONS)("a v%i work takes a document of its own version", async (version) => {
    const { states, seen } = work([{ content_hash: ZERO[version] }]);
    expect(await states.publish(TOKEN, DOC, null, TEXT, version)).toEqual({
      status: "accepted",
      token: WRITE,
    });
    expect(seen).toHaveLength(2);
  });

  it.each(
    VERSIONS.flatMap((work) => VERSIONS.filter((doc) => doc !== work).map((doc) => [work, doc])),
  )("a v%i work refuses a v%i document, and nothing is published", async (version, other) => {
    const { states, seen } = work([{ content_hash: ZERO[version] }]);
    expect(await states.publish(TOKEN, DOC, WRITE, TEXT, other as 1 | 2 | 3 | 4 | 5)).toEqual({
      status: "invalid_document",
    });
    expect(seen).toEqual([REVISION_ZERO_SQL]);
  });

  it.each<[string, unknown[]]>([
    ["no revision 0 the caller sees", []],
    ["an unknown revision 0", [{ content_hash: "a".repeat(64) }]],
    ["two rows", [{ content_hash: ZERO[4] }, { content_hash: ZERO[4] }]],
  ])("%s: only v1 goes on to the database, as before", async (_name, rows) => {
    const v1 = work(rows);
    expect(await v1.states.publish(TOKEN, DOC, null, TEXT, 1)).toMatchObject({
      status: "accepted",
    });
    for (const version of [2, 3, 4, 5] as const) {
      const later = work(rows);
      expect(await later.states.publish(TOKEN, DOC, null, TEXT, version)).toEqual({
        status: "invalid_document",
      });
      expect(later.seen).toEqual([REVISION_ZERO_SQL]);
    }
  });
});

describe("read", () => {
  it("serves the stored bytes when they match their hash, marked when submitted", async () => {
    for (const outcome of ["state", "submitted"]) {
      const { states, seen } = fake([{ outcome, content_hash: HASH, body: TEXT }]);
      const read = await states.read(TOKEN, DOC, null);
      expect(read).toEqual({
        status: "state",
        hash: HASH,
        bytes: new Uint8Array(Buffer.from(TEXT, "utf8")),
        submitted: outcome === "submitted",
      });
      expect(seen[0]!.sql).toBe(
        "SELECT outcome, content_hash, body FROM collaboration.read_live_state($1, $2)",
      );
      expect(seen[0]!.values).toEqual([DOC, null]);
    }
  });

  it.each<[string, unknown[], string | null, unknown]>([
    ["empty", [{ outcome: "empty", content_hash: null, body: null }], null, { status: "empty" }],
    [
      "unchanged",
      [{ outcome: "unchanged", content_hash: HASH, body: null }],
      HASH,
      { status: "not_modified", hash: HASH, submitted: false },
    ],
    [
      "submitted, unchanged",
      [{ outcome: "submitted", content_hash: HASH, body: null }],
      HASH,
      { status: "not_modified", hash: HASH, submitted: true },
    ],
    [
      "unchanged for another ETag",
      [{ outcome: "unchanged", content_hash: HASH, body: null }],
      "0".repeat(64),
      MALFORMED,
    ],
    [
      "bytes that do not match their hash",
      [{ outcome: "state", content_hash: HASH, body: `${TEXT} ` }],
      null,
      MALFORMED,
    ],
    [
      "an upper-case hash",
      [{ outcome: "state", content_hash: HASH.toUpperCase(), body: TEXT }],
      null,
      MALFORMED,
    ],
    [
      "the submitted text unavailable",
      [{ outcome: "unavailable", content_hash: null, body: null }],
      null,
      { status: "unavailable", reason: "submitted_unavailable" },
    ],
    ["no row", [], null, MALFORMED],
  ])("%s", async (_name, rows, known, expected) => {
    expect(await fake(rows).states.read(TOKEN, DOC, known)).toEqual(expected);
  });
});
