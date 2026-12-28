import { expect, it } from "vitest";

import type { ActorTransaction, WithActor } from "../index.ts";

import { createSubmittedUnderReader } from "./submitted-under.ts";

const TOKEN = "t".repeat(43);
const ROW = {
  submissionId: "5b1c7a90-3f42-4e6d-9a18-0c2d4e6f8a10",
  citationStyle: "apa",
  printVersion: 0,
  apiVersion: null,
  componentsSha256: null,
  holds: true,
  release: null,
  profileId: null,
};

function reader(rows: readonly object[], failure?: string) {
  const withActor = (async (_token, fn) => {
    const tx: ActorTransaction = {
      async query(sql) {
        if (sql.includes("evidence.project"))
          return { rows: [{ assignmentId: "z" }] as never[], rowCount: 1 };
        if (failure !== undefined) throw Object.assign(new Error("refused"), { code: failure });
        return { rows: rows as never[], rowCount: rows.length };
      },
    };
    return fn(tx);
  }) as WithActor;
  return createSubmittedUnderReader(withActor)(TOKEN, "rad");
}

it("tells a closed session and a refused list apart from an error", async () => {
  expect(await reader([], "ZD401")).toEqual({ status: "unauthorized" });
  expect(await reader([], "ZD403")).toEqual({ status: "not_listed" });
  await expect(reader([], "57014")).rejects.toThrow("refused");
});

it("keeps what was not recorded as null, and throws for a row it cannot vouch for", async () => {
  expect(await reader([ROW])).toEqual({
    status: "read",
    submissions: [
      {
        submissionId: ROW.submissionId,
        apiVersion: null,
        componentsSha256: null,
        citationStyle: "apa",
        printVersion: null,
        rules: { release: null, profileId: null },
      },
    ],
  });
  for (const broken of [{ citationStyle: null }, { holds: null }, { apiVersion: 1 }])
    await expect(reader([{ ...ROW, ...broken }])).rejects.toThrow("submitted under: row");
});
