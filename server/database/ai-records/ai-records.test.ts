// FAK-10-SRV: the port of the faculties' AI records over a fake withActor: refusals are outcomes by
// SQLSTATE, any other error is thrown, and a row outside the expected shape throws. All made up.
import { describe, expect, it } from "vitest";

import type { ActorTransaction, WithActor } from "../index.ts";

import { createAiRecords } from "./ai-records.ts";

const TOKEN = "primjer-tokena-administratora-00000000001";
const AT = new Date("2026-12-01T09:30:00.000Z");
const CHECKED = new Date("2026-12-15T10:00:00.000Z");
const CONTENT = { documents: [], items: [] };
const ALFA = {
  unitId: "alfa-test",
  name: "Fakultet Alfa (test)",
  version: 2,
  content: CONTENT,
  publishedByName: "Iva Primjer",
  publishedAt: AT,
  checkedByName: null,
  checkedAt: CHECKED,
};
const NONE = {
  unitId: "beta-test",
  name: "Fakultet Beta (test)",
  version: null,
  content: null,
  publishedByName: null,
  publishedAt: null,
  checkedByName: null,
  checkedAt: null,
};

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
  return { port: createAiRecords(withActor), seen };
}
const sqlError = (code: string) => Object.assign(new Error("primjer greske"), { code });

describe("AI records", () => {
  it("reads every unit in the order of the database, one without a record as null", async () => {
    const { port: records, seen } = port([ALFA, NONE]);
    const { unitId, name, ...record } = ALFA;
    expect(await records.list(TOKEN)).toEqual({
      status: "ok",
      units: [
        {
          unitId,
          name,
          record: {
            ...record,
            publishedAt: AT.toISOString(),
            checkedAt: CHECKED.toISOString(),
          },
        },
        { unitId: NONE.unitId, name: NONE.name, record: null },
      ],
    });
    expect(seen[0]!.text).toContain("ORDER BY r.n");
  });

  it.each([
    ["a unit without a name", { ...ALFA, name: null }],
    ["a record without a text", { ...ALFA, content: null }],
    ["a text without a version", { ...NONE, content: CONTENT }],
    ["version zero", { ...ALFA, version: 0 }],
    ["no time of publishing", { ...ALFA, publishedAt: null }],
    ["a time that is not one", { ...ALFA, checkedAt: "jucer" }],
  ])("%s throws", async (_what, row) => {
    await expect(port([row]).port.list(TOKEN)).rejects.toThrow("unconfirmed");
  });

  it("sends the text as JSON and answers the version the database gave", async () => {
    const { port: records, seen } = port([{ version: 3 }]);
    expect(await records.publish(TOKEN, "alfa-test", 2, CONTENT)).toEqual({
      status: "written",
      version: 3,
    });
    expect(seen[0]!.values).toEqual(["alfa-test", 2, JSON.stringify(CONTENT)]);
    await expect(port([{}]).port.publish(TOKEN, "alfa-test", 2, CONTENT)).rejects.toThrow();
  });

  it("answers when the source was compared", async () => {
    const { port: records, seen } = port([{ checkedAt: CHECKED }]);
    expect(await records.check(TOKEN, "alfa-test", 2)).toEqual({
      status: "written",
      checkedAt: CHECKED.toISOString(),
    });
    expect(seen[0]!.values).toEqual(["alfa-test", 2]);
    await expect(port([{}]).port.check(TOKEN, "alfa-test", 2)).rejects.toThrow("unconfirmed");
  });

  it.each([
    ["ZD401", "unauthorized"],
    ["ZD403", "forbidden"],
    ["ZD409", "conflict"],
    ["ZD422", "invalid_input"],
  ])("%s is %s", async (code, status) => {
    const { port: records } = port(sqlError(code));
    expect(await records.list(TOKEN)).toEqual({ status });
    expect(await records.publish(TOKEN, "alfa-test", 0, CONTENT)).toEqual({ status });
    expect(await records.check(TOKEN, "alfa-test", 1)).toEqual({ status });
  });

  it("any other error is thrown", async () => {
    const { port: records } = port(sqlError("57014"));
    await expect(records.list(TOKEN)).rejects.toThrow();
    await expect(records.publish(TOKEN, "alfa-test", 0, CONTENT)).rejects.toThrow();
    await expect(records.check(TOKEN, "alfa-test", 1)).rejects.toThrow();
  });
});
