import { expect, it } from "vitest";

import { withRefs } from "../../../test-support/work-ref/index.ts";
import type { WithActor } from "../index.ts";
import { createSimilarityWorkReader } from "./index.ts";

// PODUDARNOST-SRV: whose text leaves the port. Fictional data.
const VERSION = {
  outcome: "found",
  revision: "3",
  kind: "saved",
  body: '{"type":"doc"}',
  savedAt: new Date("2026-12-26T09:00:00.000Z"),
};

function reader(isOwner: boolean | string, version: object = VERSION, labels = {}) {
  const asked: unknown[] = [];
  const inner: WithActor = async (_token, run) =>
    run({
      async query<Row>(sql: string, args?: readonly unknown[]) {
        asked.push(args?.[0]);
        if (!sql.includes("origin_work_access")) return { rows: [version as Row], rowCount: 1 };
        if (typeof isOwner === "string") throw Object.assign(new Error("x"), { code: isOwner });
        return { rows: [{ isOwner } as Row], rowCount: 1 };
      },
    });
  return { read: createSimilarityWorkReader(withRefs(inner, labels)), asked };
}

it("gives the owner the newest text before and after submission", async () => {
  expect(await reader(true).read("t", "rad")).toMatchObject({
    status: "ok",
    relation: "owner",
    submitted: false,
    revision: 3,
  });
  expect(await reader(true, { ...VERSION, kind: "submitted" }).read("t", "rad")).toMatchObject({
    submitted: true,
  });
});

it("gives a teacher only a submitted text, and nothing else of the work", async () => {
  expect(await reader(false).read("t", "rad")).toEqual({ status: "not_submitted" });
  expect(await reader(false, { outcome: "not_found" }).read("t", "rad")).toEqual({
    status: "not_submitted",
  });
  expect(await reader(false, { ...VERSION, kind: "submitted" }).read("t", "rad")).toMatchObject({
    status: "ok",
    relation: "teacher",
    submitted: true,
  });
});

it("reads the work a label names", async () => {
  const { read, asked } = reader(true, VERSION, { "rad-07": "stvarni-rad" });
  expect(await read("t", "rad-07")).toMatchObject({ workId: "stvarni-rad" });
  expect(asked).toEqual(["stvarni-rad", "stvarni-rad"]);
});

it("answers a refused relation as an unknown work", async () => {
  expect(await reader("ZD403").read("t", "rad")).toEqual({ status: "not_found" });
  expect(await reader("ZD404").read("t", "rad")).toEqual({ status: "not_found" });
  expect(await reader("ZD401").read("t", "rad")).toEqual({ status: "unauthenticated" });
  await expect(reader("53300").read("t", "rad")).rejects.toThrow();
});

it("does not vouch for a malformed row", async () => {
  expect(await reader(true, { ...VERSION, body: "" }).read("t", "rad")).toEqual({
    status: "unavailable",
  });
});
