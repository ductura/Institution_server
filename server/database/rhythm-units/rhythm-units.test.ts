// RITAM-ROK-SRV: the port of the faculty's rhythm switch over a fake withActor: refusals are outcomes
// by SQLSTATE, any other error is thrown, and a row outside the expected shape throws. Everything
// below is invented.
import { describe, expect, it } from "vitest";

import type { ActorTransaction, WithActor } from "../index.ts";

import { createRhythmUnits } from "./rhythm-units.ts";

const TOKEN = "primjer-tokena-administratora-00000000001";
const AT = new Date("2026-12-01T09:30:00.000Z");
const OFF = {
  unitId: "alfa-test",
  name: "Fakultet Alfa (test)",
  enabled: false,
  changedByName: "Iva Primjer",
  changedAt: AT,
};
const REST = { unitId: null, name: null, enabled: true, changedByName: null, changedAt: null };

function port(answer: unknown) {
  const seen: { text: string; values: readonly unknown[] | undefined }[] = [];
  const withActor = (async (_token, fn) => {
    const tx: ActorTransaction = {
      async query(text, values) {
        seen.push({ text, values });
        if (answer instanceof Error) throw answer;
        return { rows: answer as never[], rowCount: 0 };
      },
    };
    return fn(tx);
  }) as WithActor;
  return { port: createRhythmUnits(withActor), seen };
}
const sqlError = (code: string) => Object.assign(new Error("primjer greske"), { code });

describe("rhythm units", () => {
  it("reads every unit in the order of the database, the row without a unit last", async () => {
    const { port: units, seen } = port([OFF, REST]);
    expect(await units.list(TOKEN)).toEqual({
      status: "ok",
      units: [{ ...OFF, changedAt: AT.toISOString() }, REST],
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]!.text).toContain("ORDER BY u.n");
    expect(seen[0]!.values).toBeUndefined();
  });

  it.each([
    ["a unit without a name", { ...OFF, name: null }],
    ["a name without a unit", { ...REST, name: "Alfa" }],
    ["an unsaid switch", { ...OFF, enabled: null }],
    ["off since never", { ...REST, enabled: false }],
    ["a name of nobody's change", { ...REST, changedByName: "Iva Primjer" }],
    ["a time that is not one", { ...OFF, changedAt: "jucer" }],
  ])("%s throws", async (_what, row) => {
    await expect(port([row]).port.list(TOKEN)).rejects.toThrow("unconfirmed");
  });

  it("sends the change as given, the row without a unit as null", async () => {
    const { port: units, seen } = port([{}]);
    expect(await units.set(TOKEN, "alfa-test", false)).toEqual({ status: "written" });
    expect(await units.set(TOKEN, null, true)).toEqual({ status: "written" });
    expect(seen.map(({ values }) => values)).toEqual([
      ["alfa-test", false],
      [null, true],
    ]);
  });

  it.each([
    ["ZD401", "unauthorized"],
    ["ZD403", "forbidden"],
    ["ZD422", "invalid_input"],
  ])("%s is %s", async (code, status) => {
    expect(await port(sqlError(code)).port.list(TOKEN)).toEqual({ status });
    expect(await port(sqlError(code)).port.set(TOKEN, null, true)).toEqual({ status });
  });

  it("any other error is thrown", async () => {
    await expect(port(sqlError("57014")).port.list(TOKEN)).rejects.toThrow();
    await expect(port(sqlError("57014")).port.set(TOKEN, null, true)).rejects.toThrow();
  });
});
