// TEH-135: the public check of a printed drawing over a fake read.
import { describe, expect, it } from "vitest";

import type { WithActor } from "../database/index.ts";

import { createPublicDrawingVerification } from "./index.ts";

const ID = "00000000-0000-4000-8000-0000000d4a11";
const HASH = "a".repeat(64);

function reader(result: readonly unknown[] | Error) {
  const calls: unknown[] = [];
  const withActor = (async (token: unknown, run: (tx: unknown) => Promise<unknown>) =>
    run({
      query: async (sql: string, values: unknown) => {
        calls.push({ token, sql, values });
        if (result instanceof Error) throw result;
        return { rows: result };
      },
    })) as unknown as WithActor;
  return { verify: createPublicDrawingVerification(withActor), calls };
}

describe("createPublicDrawingVerification", () => {
  it.each([true, false])("passes on the database's answer %s and nothing else", async (match) => {
    const { verify, calls } = reader([{ match, fileName: "tlocrt.dwg" }]);
    expect(await verify(ID, HASH)).toEqual({ status: "ok", answer: { match } });
    expect(calls).toEqual([
      {
        token: null,
        sql: `SELECT institution.public_work_drawing_match($1::uuid, $2) AS "match"`,
        values: [ID, HASH],
      },
    ]);
  });

  it.each([
    ["an id that is no UUID", "crtez-1", HASH],
    ["an upper-case hash", ID, "A".repeat(64)],
    ["a hash with a newline", ID, `${HASH}\n`],
    ["an empty hash", ID, ""],
  ])("answers match false for %s without a read", async (_name, id, hash) => {
    const { verify, calls } = reader([{ match: true }]);
    expect(await verify(id, hash)).toEqual({ status: "ok", answer: { match: false } });
    expect(calls).toEqual([]);
  });

  it.each<[string, readonly unknown[] | Error]>([
    ["a failed read", new Error("connection refused")],
    ["no row", []],
    ["two rows", [{ match: true }, { match: true }]],
    ["a NULL", [{ match: null }]],
    ["a text instead of a boolean", [{ match: "true" }]],
  ])("is unavailable after %s, never match true", async (_name, result) => {
    expect(await reader(result).verify(ID, HASH)).toEqual({ status: "unavailable" });
  });
});
