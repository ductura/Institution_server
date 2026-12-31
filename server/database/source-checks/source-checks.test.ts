// The port of the recorded source checks (R-8) over a scripted transaction. Every id is invented.
import { describe, expect, it } from "vitest";

import type { WithActor } from "../index.ts";

import { createSourceChecks } from "./index.ts";

const SOURCE = "00000000-0000-4000-8000-00000000c0b1";
const AT = new Date("2026-11-20T10:15:00.000Z");
// The database answers snake_case keys; built from pairs (naming-convention).
const row = (outcome: unknown, retraction: unknown, at: unknown = AT, id: unknown = SOURCE) =>
  Object.fromEntries([
    ["source_id", id],
    ["checked_at", at],
    ["outcome", outcome],
    ["retraction", retraction],
  ]);

function over(answer: readonly object[] | object) {
  const asked: unknown[][] = [];
  const withActor = (async (_token: string, run: (tx: unknown) => unknown) =>
    run({
      async query(sql: string, values: readonly unknown[]) {
        if (sql.includes("resolve_work_ref"))
          return { rows: [{ id: "pravi-rad", shown_id: values[0] }] };
        asked.push([...values]);
        if (!Array.isArray(answer)) throw answer;
        return { rows: answer };
      },
    })) as unknown as WithActor;
  return { asked, checks: createSourceChecks(withActor) };
}

describe("createSourceChecks", () => {
  it("reads the source to check under the resolved work", async () => {
    const { asked, checks } = over([{ record: { title: "Knjiga" }, doi: null }]);
    expect(await checks.subject("token", "oznaka", SOURCE)).toEqual({
      status: "ok",
      record: { title: "Knjiga" },
      doi: null,
    });
    expect(asked).toEqual([["pravi-rad", SOURCE]]);
  });

  it("records the outcome and answers the time of the database", async () => {
    const { asked, checks } = over([Object.fromEntries([["checked_at", AT]])]);
    expect(await checks.record("token", "oznaka", SOURCE, "found", "partial")).toEqual({
      status: "ok",
      check: {
        sourceId: SOURCE,
        checkedAt: "2026-11-20T10:15:00.000Z",
        outcome: "found",
        retraction: "partial",
      },
    });
    expect(asked).toEqual([["pravi-rad", SOURCE, "found", "partial"]]);
  });

  it("lists the checks with the reference the work was asked by", async () => {
    const { checks } = over([row("found", "retracted"), row("not_indexed", null)]);
    const answer = await checks.list("token", "oznaka");
    expect(answer).toMatchObject({ status: "ok", documentId: "oznaka" });
    expect(answer).toHaveProperty("checks.0.retraction", "retracted");
    expect(answer).toHaveProperty("checks.1.outcome", "not_indexed");
    expect(await over([]).checks.list("token", "rad")).toEqual({
      status: "ok",
      documentId: "rad",
      checks: [],
    });
  });

  it.each([
    [{ code: "ZD401" }, "unauthenticated"],
    [{ code: "ZD403" }, "not_found"],
    [{ code: "ZD422" }, "invalid_input"],
    [{ code: "08006" }, "unavailable"],
  ])("answers %j as %s", async (error, status) => {
    const { checks } = over(error);
    expect(await checks.subject("token", "rad", SOURCE)).toEqual({ status });
    expect(await checks.record("token", "rad", SOURCE, "weak", null)).toEqual({ status });
    expect(await checks.list("token", "rad")).toEqual({ status });
  });

  it("answers an unexpected row as unavailable", async () => {
    const unavailable = { status: "unavailable" };
    for (const rows of [[], [{ record: null, doi: null }], [{ record: [], doi: null }]]) {
      expect(await over(rows).checks.subject("token", "rad", SOURCE)).toEqual(unavailable);
    }
    expect(await over([{ record: {}, doi: 5 }]).checks.subject("token", "rad", SOURCE)).toEqual(
      unavailable,
    );
    expect(await over([]).checks.record("token", "rad", SOURCE, "weak", null)).toEqual(unavailable);
    for (const bad of [
      row("probable", null),
      row("found", "withdrawn"),
      row("found", undefined),
      row("found", null, "2026-11-20"),
      row("found", null, AT, 7),
    ]) {
      expect(await over([bad]).checks.list("token", "rad")).toEqual(unavailable);
    }
  });
});
