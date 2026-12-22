// IDE-2FA-SRV-NASTAVNIK: the port of the teacher setting over a fake withActor.
import { describe, expect, it } from "vitest";

import {
  createTeacherSecondFactorSetting,
  TEACHER_SECOND_FACTOR_SQL,
} from "./teacher-second-factor.ts";
import type { ActorTransaction, WithActor } from "./with-actor.ts";

// An invented token only.
const TOKEN = "izmisljeni_token_sesije_0123456789abcdefghi";

function fake(answer: (text: string, values: readonly unknown[]) => unknown[]) {
  const calls: { token: string | null | undefined; text: string; values: readonly unknown[] }[] =
    [];
  const withActor = (async (token, fn) => {
    const tx: ActorTransaction = {
      query: async (text, values = []) => {
        calls.push({ token, text, values });
        const rows = answer(text, values) as never[];
        return { rows, rowCount: rows.length };
      },
    };
    return fn(tx);
  }) as WithActor;
  return { setting: createTeacherSecondFactorSetting(withActor), calls };
}
const thrown = (code: string) => () => {
  throw Object.assign(new Error("refused"), { code });
};

describe("createTeacherSecondFactorSetting", () => {
  it("reads the setting through the one RPC, under the session", async () => {
    const { setting, calls } = fake(() => [{ required: true }]);
    expect(await setting.read(TOKEN)).toEqual({ status: "ok", required: true });
    expect(calls).toEqual([{ token: TOKEN, text: TEACHER_SECOND_FACTOR_SQL.read, values: [] }]);
  });

  it("writes the value and answers whether it changed", async () => {
    const { setting, calls } = fake(() => [{ changed: false }]);
    expect(await setting.put(TOKEN, true)).toEqual({ status: "ok", changed: false });
    expect(calls).toEqual([{ token: TOKEN, text: TEACHER_SECOND_FACTOR_SQL.put, values: [true] }]);
  });

  it("maps the database's refusals", async () => {
    for (const [code, status] of [
      ["ZD401", "unauthenticated"],
      ["ZD403", "forbidden"],
      ["ZD422", "invalid"],
      ["57P01", "unavailable"],
    ] as const) {
      const { setting } = fake(thrown(code));
      expect(await setting.read(TOKEN), code).toEqual({ status });
      expect(await setting.put(TOKEN, false), code).toEqual({ status });
    }
  });

  it("answers unavailable to a row of an unexpected shape", async () => {
    for (const rows of [[], [{ required: "true" }], [{ required: true }, { required: false }]]) {
      const { setting } = fake(() => rows);
      expect(await setting.read(TOKEN)).toEqual({ status: "unavailable" });
    }
    for (const rows of [[], [{ changed: 1 }], [{ required: true }]]) {
      const { setting } = fake(() => rows);
      expect(await setting.put(TOKEN, true)).toEqual({ status: "unavailable" });
    }
  });
});
