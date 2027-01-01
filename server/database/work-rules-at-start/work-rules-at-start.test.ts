// The port of the rules at the start (R-155) over a scripted transaction. Every id is invented.
import { describe, expect, it } from "vitest";

import type { WithActor } from "../index.ts";

import { createWorkRulesAtStart } from "./index.ts";

// The database answers snake_case keys; built from pairs (naming-convention).
const row = (version: unknown, profile: unknown) =>
  Object.fromEntries([
    ["faculty_rule_version", version],
    ["evidence_profile", profile],
  ]);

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
  return { asked, read: createWorkRulesAtStart(withActor) };
}

describe("createWorkRulesAtStart", () => {
  it("reads the resolved work and answers with the reference it was asked by", async () => {
    const { asked, read } = reading([row(3, "extended")]);
    expect(await read("token", "oznaka")).toEqual({
      status: "ok",
      documentId: "oznaka",
      rulesVersion: 3,
      evidenceProfile: "extended",
    });
    expect(asked).toEqual(["pravi-rad"]);
    expect(await reading([row(null, "basic")]).read("token", "rad")).toEqual({
      status: "ok",
      documentId: "rad",
      rulesVersion: null,
      evidenceProfile: "basic",
    });
  });

  it.each([
    [{ code: "ZD401" }, "unauthenticated"],
    [{ code: "ZD403" }, "not_found"],
    [{ code: "08006" }, "unavailable"],
    [[], "unavailable"],
    [[row(1, "basic"), row(1, "basic")], "unavailable"],
    [[row(0, "basic")], "unavailable"],
    [[row("1", "basic")], "unavailable"],
    [[row(undefined, "basic")], "unavailable"],
    [[row(1, "full")], "unavailable"],
    [[row(1, null)], "unavailable"],
  ])("answers %j as %s", async (answer, status) => {
    expect(await reading(answer).read("token", "rad")).toEqual({ status });
  });
});
