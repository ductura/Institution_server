// APP-ADMIN-PRIJAVA: the application administrator's check over a fake
// withActor with invented tokens and times. The SQL side (who is one, the ZD
// codes) is the pgTAP test of migration 20261223250000.
import { describe, expect, it } from "vitest";

import { createAppAdminReader } from "./index.ts";

type Answer = { rows: unknown[] } | Error;

function fakeWithActor(answer: Answer) {
  const calls: { token: string; sql: string; values: unknown[] }[] = [];
  const withActor = (async (token: string, fn: (tx: unknown) => Promise<unknown>) =>
    fn({
      async query(sql: string, values: unknown[]) {
        calls.push({ token, sql, values });
        if (answer instanceof Error) throw answer;
        return { ...answer, rowCount: answer.rows.length };
      },
    })) as never;
  return { withActor, calls };
}

const TOKEN = "izmisljeni-token-app-admina";
const SINCE = new Date("2026-12-12T08:00:00.000Z");
const coded = (code: string) => Object.assign(new Error(code), { code });

describe("createAppAdminReader", () => {
  it("asks app.my_app_admin() once with the caller's token and returns the time", async () => {
    const { withActor, calls } = fakeWithActor({ rows: [{ since: SINCE }] });
    expect(await createAppAdminReader(withActor)(TOKEN)).toEqual({ ok: true, since: SINCE });
    expect(calls).toEqual([
      { token: TOKEN, sql: "SELECT since FROM app.my_app_admin()", values: [] },
    ]);
  });

  it.each([
    ["ZD401", "unauthenticated"],
    ["ZD403", "forbidden"],
  ] as const)("maps %s to %s", async (code, reason) => {
    const { withActor } = fakeWithActor(coded(code));
    expect(await createAppAdminReader(withActor)(TOKEN)).toEqual({ ok: false, reason });
  });

  it("throws any other error", async () => {
    const { withActor } = fakeWithActor(coded("XX000"));
    await expect(createAppAdminReader(withActor)(TOKEN)).rejects.toThrow("XX000");
    const plain = fakeWithActor(new Error("connection lost"));
    await expect(createAppAdminReader(plain.withActor)(TOKEN)).rejects.toThrow("connection lost");
  });

  it.each([
    ["no row", []],
    ["two rows", [{ since: SINCE }, { since: SINCE }]],
    ["a time that is not a date", [{ since: "2026-12-12" }]],
    ["an invalid date", [{ since: new Date("x") }]],
    ["no time", [{}]],
  ])("throws on %s", async (_, rows) => {
    const { withActor } = fakeWithActor({ rows });
    await expect(createAppAdminReader(withActor)(TOKEN)).rejects.toThrow("outside its class");
  });
});
