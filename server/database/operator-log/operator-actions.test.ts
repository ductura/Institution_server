// NF-O-DNEVNIK-SRV: the log of the operator's actions over a fake withActor
// with invented tokens, ids and times. The SQL side (who may, ZD codes,
// append-only, the institution of an administrator, the alarm trigger) is
// db/main/tests/345-operator-action-log.sql.
import { describe, expect, it } from "vitest";

import {
  createOperatorActionLog,
  OPERATOR_ACTION_KINDS,
  OPERATOR_ACTION_KINDS_SECOND,
  OPERATOR_ACTION_LOG_LIMIT,
} from "./operator-actions.ts";

type Answer = { rows: unknown[] } | Error;

function fakeWithActor(answer: (sql: string) => Answer) {
  const calls: { token: string | null; sql: string; values: unknown[] }[] = [];
  const withActor = (async (token: string | null, fn: (tx: unknown) => Promise<unknown>) =>
    fn({
      async query(sql: string, values: unknown[]) {
        calls.push({ token, sql, values });
        const result = answer(sql);
        if (result instanceof Error) throw result;
        return { ...result, rowCount: result.rows.length };
      },
    })) as never;
  return { withActor, calls };
}

const TOKEN = "izmisljeni-token-operatera";
const OPERATOR = "acc00000-0000-4000-8000-0000000000f1";
const ENTRY = "e0e00000-0000-4000-8000-000000000001";
const FAK_A = "0e1f2a3b-4c5d-4e6f-8a7b-9c0d1e2f3a01";
const FAK_B = "0e1f2a3b-4c5d-4e6f-8a7b-9c0d1e2f3a02";
const AT = new Date("2026-12-10T09:00:00.123Z");
const coded = (code: string) => Object.assign(new Error(code), { code });

const row = (over: Record<string, unknown> = {}) => ({
  entryId: ENTRY,
  operatorId: OPERATOR,
  action: "support_access",
  outcome: "succeeded",
  at: AT,
  institutionId: FAK_A,
  ...over,
});

describe("record", () => {
  it("passes the action, the institution and the outcome, never an operator", async () => {
    const { withActor, calls } = fakeWithActor(() => ({
      rows: [{ entryId: ENTRY, operatorId: OPERATOR, at: AT }],
    }));
    const log = createOperatorActionLog(withActor);
    await expect(
      log.record(TOKEN, { action: "first_admin", institutionId: FAK_A, outcome: "refused" }),
    ).resolves.toEqual({
      status: "ok",
      entryId: ENTRY,
      operatorId: OPERATOR,
      at: "2026-12-10T09:00:00.123Z",
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.token).toBe(TOKEN);
    expect(calls[0]!.sql).toContain("app.operator_action_record($1, $2, $3)");
    expect(calls[0]!.values).toEqual(["first_admin", FAK_A, "refused"]);
  });

  it("takes an action that concerned no institution", async () => {
    const { withActor, calls } = fakeWithActor(() => ({
      rows: [{ entryId: ENTRY, operatorId: OPERATOR, at: AT }],
    }));
    const result = await createOperatorActionLog(withActor).record(TOKEN, {
      action: "sign_in",
      institutionId: null,
      outcome: "failed",
    });
    expect(result.status).toBe("ok");
    expect(calls[0]!.values).toEqual(["sign_in", null, "failed"]);
  });

  it.each([
    ["an unknown action", { action: "reboot", institutionId: null, outcome: "succeeded" }],
    ["an action in capitals", { action: "SIGN_IN", institutionId: null, outcome: "succeeded" }],
    ["an unknown outcome", { action: "sign_in", institutionId: null, outcome: "maybe" }],
    [
      "an institution that is no UUID",
      { action: "sign_in", institutionId: "fak-a", outcome: "failed" },
    ],
    [
      "an uppercase institution",
      { action: "alarm", institutionId: FAK_A.toUpperCase(), outcome: "failed" },
    ],
  ])("refuses %s before the database", async (_why, input) => {
    const { withActor, calls } = fakeWithActor(() => ({ rows: [] }));
    await expect(createOperatorActionLog(withActor).record(TOKEN, input)).resolves.toEqual({
      status: "invalid",
    });
    expect(calls).toEqual([]);
  });

  it.each([
    [[], "unavailable"],
    [[{ entryId: ENTRY, operatorId: "lea", at: AT }], "unavailable"],
    [[{ entryId: ENTRY, operatorId: OPERATOR, at: "2026-12-10" }], "unavailable"],
  ])("an answer outside its shape is unavailable", async (rows, status) => {
    const { withActor } = fakeWithActor(() => ({ rows }));
    await expect(
      createOperatorActionLog(withActor).record(TOKEN, {
        action: "sign_in",
        institutionId: null,
        outcome: "succeeded",
      }),
    ).resolves.toEqual({ status });
  });
});

describe("read", () => {
  it("asks one more than the limit and maps every row", async () => {
    const { withActor, calls } = fakeWithActor(() => ({
      rows: [row({ institutionId: null, action: "alarm" }), row({ institutionId: FAK_B })],
    }));
    const result = await createOperatorActionLog(withActor).read(TOKEN, null, 10);
    expect(result).toEqual({
      status: "ok",
      truncated: false,
      entries: [
        { ...row({ institutionId: null, action: "alarm" }), at: "2026-12-10T09:00:00.123Z" },
        { ...row({ institutionId: FAK_B }), at: "2026-12-10T09:00:00.123Z" },
      ],
    });
    expect(calls[0]!.sql).toContain("app.operator_action_log($1, $2, $3)");
    expect(calls[0]!.values).toEqual([null, 11, [...OPERATOR_ACTION_KINDS]]);
  });

  it("says truncated when the database has one more", async () => {
    const { withActor } = fakeWithActor(() => ({ rows: [row(), row(), row()] }));
    const result = await createOperatorActionLog(withActor).read(TOKEN, FAK_A, 2);
    expect(result).toMatchObject({ status: "ok", truncated: true });
    expect(result.status === "ok" && result.entries).toHaveLength(2);
  });

  it("a row of another institution in a filtered read is unavailable", async () => {
    const { withActor } = fakeWithActor(() => ({ rows: [row({ institutionId: FAK_B })] }));
    await expect(createOperatorActionLog(withActor).read(TOKEN, FAK_A, 10)).resolves.toEqual({
      status: "unavailable",
    });
  });

  it.each([0, -1, 1.5, OPERATOR_ACTION_LOG_LIMIT + 1, Number.NaN])(
    "refuses the limit %s before the database",
    async (limit) => {
      const { withActor, calls } = fakeWithActor(() => ({ rows: [] }));
      await expect(createOperatorActionLog(withActor).read(TOKEN, null, limit)).resolves.toEqual({
        status: "invalid",
      });
      expect(calls).toEqual([]);
    },
  );

  it("refuses an institution that is no UUID before the database", async () => {
    const { withActor, calls } = fakeWithActor(() => ({ rows: [] }));
    await expect(createOperatorActionLog(withActor).read(TOKEN, "fak-a", 10)).resolves.toEqual({
      status: "invalid",
    });
    expect(calls).toEqual([]);
  });

  it.each([
    ["ZD401", "unauthenticated"],
    ["ZD403", "forbidden"],
    ["ZD404", "not_found"],
    ["ZD422", "invalid"],
    ["XX000", "unavailable"],
    ["42501", "unavailable"],
  ])("maps %s to %s", async (code, status) => {
    const { withActor } = fakeWithActor(() => coded(code));
    await expect(createOperatorActionLog(withActor).read(TOKEN, null, 10)).resolves.toEqual({
      status,
    });
  });

  it("an error without a code, or one whose code throws, is unavailable", async () => {
    const hostile = Object.defineProperty(new Error("x"), "code", {
      get() {
        throw new Error("no");
      },
    });
    for (const error of [new Error("reset"), hostile]) {
      const { withActor } = fakeWithActor(() => error);
      await expect(createOperatorActionLog(withActor).read(TOKEN, null, 10)).resolves.toEqual({
        status: "unavailable",
      });
    }
  });

  it.each([
    ["an unknown action", { action: "deleted_everything" }],
    ["an unknown outcome", { outcome: "maybe" }],
    ["an entry that is no UUID", { entryId: "1" }],
    ["an operator that is no UUID", { operatorId: null }],
    ["a time that is no Date", { at: "2026-12-10T09:00:00Z" }],
    ["an invalid Date", { at: new Date(Number.NaN) }],
    ["an institution that is no UUID", { institutionId: "fak-a" }],
  ])("a row with %s is unavailable", async (_why, over) => {
    const { withActor } = fakeWithActor(() => ({ rows: [row(over)] }));
    await expect(createOperatorActionLog(withActor).read(TOKEN, null, 10)).resolves.toEqual({
      status: "unavailable",
    });
  });
});

describe("readInstitution", () => {
  it("reads the rows of the caller's institution, the institution never an input", async () => {
    const { withActor, calls } = fakeWithActor(() => ({
      rows: [row(), row({ action: "institution_onboarding" })],
    }));
    const result = await createOperatorActionLog(withActor).readInstitution(TOKEN, 10);
    expect(result).toMatchObject({ status: "ok", truncated: false });
    expect(result.status === "ok" && result.entries.map((e) => e.action)).toEqual([
      "support_access",
      "institution_onboarding",
    ]);
    expect(calls[0]!.sql).toContain("app.institution_operator_action_log($1, $2)");
    expect(calls[0]!.values).toEqual([11, [...OPERATOR_ACTION_KINDS]]);
  });

  it.each([
    ["a row without an institution", [row({ institutionId: null })]],
    ["rows of two institutions", [row(), row({ institutionId: FAK_B })]],
  ])("%s is unavailable", async (_why, rows) => {
    const { withActor } = fakeWithActor(() => ({ rows }));
    await expect(createOperatorActionLog(withActor).readInstitution(TOKEN, 10)).resolves.toEqual({
      status: "unavailable",
    });
  });

  it("maps a non-administrator to forbidden and refuses a bad limit", async () => {
    const { withActor, calls } = fakeWithActor(() => coded("ZD403"));
    const log = createOperatorActionLog(withActor);
    await expect(log.readInstitution(TOKEN, 10)).resolves.toEqual({ status: "forbidden" });
    await expect(log.readInstitution(TOKEN, 0)).resolves.toEqual({ status: "invalid" });
    expect(calls).toHaveLength(1);
  });
});

describe("the second version (ARH-S9d)", () => {
  it("asks for every kind the log holds, in both reads", async () => {
    const { withActor, calls } = fakeWithActor(() => ({ rows: [] }));
    const log = createOperatorActionLog(withActor);
    await log.readSecond(TOKEN, null, 5);
    await log.readInstitutionSecond(TOKEN, 5);
    expect(calls.map((call) => call.values)).toEqual([
      [null, 6, [...OPERATOR_ACTION_KINDS_SECOND]],
      [6, [...OPERATOR_ACTION_KINDS_SECOND]],
    ]);
  });

  it("reads a kind the first version treats as unavailable", async () => {
    const { withActor } = fakeWithActor(() => ({ rows: [row({ action: "app_state" })] }));
    const log = createOperatorActionLog(withActor);
    expect((await log.readInstitutionSecond(TOKEN, 5)).status).toBe("ok");
    expect((await log.readInstitution(TOKEN, 5)).status).toBe("unavailable");
  });
});
