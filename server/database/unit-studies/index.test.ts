// What the store makes of the answers of the RPCs: the real RPCs run in
// server/http/unit-studies/index.pg.integration.test.ts.
import { expect, it } from "vitest";

import type { WithActor } from "../index.ts";

import { createUnitStudyStore } from "./index.ts";

const NO_SESSION = { userId: null, institutionId: null };
const VIEWER = { userId: "u", institutionId: "i" };

/** Answers each query with the next rows and keeps what was asked. */
function scripted(...answers: readonly (readonly unknown[])[]) {
  const asked: (readonly unknown[])[] = [];
  const withActor: WithActor = (_token, run) =>
    run({
      async query<Row>(_text: string, values?: readonly unknown[]) {
        const rows = (answers[asked.push(values ?? []) - 1] ?? []) as Row[];
        return { rows, rowCount: rows.length };
      },
    });
  return { store: createUnitStudyStore(withActor), asked };
}

it("without a session the units of requests are refused, not empty", async () => {
  for (const actor of [[NO_SESSION], []]) {
    const { store, asked } = scripted(actor, []);
    await expect(store.requestUnits("t")).rejects.toMatchObject({ code: "ZD401" });
    expect(asked).toHaveLength(1);
  }
  await expect(scripted([VIEWER], []).store.requestUnits("t")).resolves.toEqual([]);
});

it("ends a study with three nulls and takes only a boolean for an answer", async () => {
  const { store, asked } = scripted([{ value: true }], [{ value: null }]);
  await expect(store.set("t", "u", "alfa-test", null)).resolves.toBe(true);
  expect(asked[0]).toEqual(["u", "alfa-test", null, null, null]);
  await expect(store.set("t", "u", "alfa-test", null)).rejects.toThrow("invalid unit study result");
});

it("returns whose session read the list, and the time in UTC", async () => {
  const row = { unitId: "alfa-test", recordedAt: new Date("2027-01-02T10:00:00+01:00") };
  await expect(scripted([row], [VIEWER]).store.list("t", "u")).resolves.toEqual({
    studies: [{ unitId: "alfa-test", recordedAt: "2027-01-02T09:00:00.000Z" }],
    viewer: VIEWER,
  });
  await expect(scripted([], [NO_SESSION]).store.list("t", "u")).rejects.toMatchObject({
    code: "ZD401",
  });
});
