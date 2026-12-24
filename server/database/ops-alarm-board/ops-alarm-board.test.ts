// NF-O-ALARMI-SRV: the operator's board over a fake withActor with invented
// tokens, ids, times and texts. The SQL side (who may, ZD codes, the guards,
// the journal, the institution of a notice) is db/main/tests/336-ops-alarm-board.sql.
import { describe, expect, it } from "vitest";

import { createOpsAlarmBoard, OPS_BOARD_LIMIT } from "./index.ts";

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
const KEY = "00000000-0000-4000-8000-0000000000d1";
const OPERATOR = "acc00000-0000-4000-8000-0000000000f1";
const OTHER_OPERATOR = "acc00000-0000-4000-8000-0000000000f2";
const ALARM = "a1a10000-0000-4000-8000-000000000001";
const INCIDENT = "c0c00000-0000-4000-8000-000000000001";
const ENTRY = "e0e00000-0000-4000-8000-000000000001";
const FAK = "0e1f2a3b-4c5d-4e6f-8a7b-9c0d1e2f3a01";
const AT = new Date("2026-12-10T09:00:00.000Z");
const LATER = new Date("2026-12-10T09:30:00.000Z");
const coded = (code: string) => Object.assign(new Error(code), { code });

const alarm = (over: Record<string, unknown> = {}) => ({
  alarmId: ALARM,
  kind: "ready_storage",
  category: "operational",
  firstRaisedAt: AT,
  lastRaisedAt: LATER,
  raiseCount: 2,
  resolvedAt: null,
  acknowledgedAt: null,
  acknowledgedBy: null,
  ...over,
});

const incident = (over: Record<string, unknown> = {}) => ({
  incidentId: INCIDENT,
  institutionId: FAK,
  alarmId: ALARM,
  state: "investigating",
  publicMessage: "Predaja kasni.",
  openedAt: AT,
  updatedAt: AT,
  resolvedAt: null,
  ...over,
});

const entry = (over: Record<string, unknown> = {}) => ({
  entryId: ENTRY,
  kind: "incident_opened",
  alarmId: null,
  incidentId: INCIDENT,
  state: "investigating",
  note: "Spremište ne odgovara.",
  publicMessage: "Predaja kasni.",
  operatorId: OPERATOR,
  at: AT,
  ...over,
});

const OPEN = {
  institutionId: FAK,
  alarmId: ALARM,
  state: "investigating",
  note: "Spremište ne odgovara.",
  publicMessage: "Predaja kasni.",
};

describe("alarms", () => {
  it("asks one more than the limit and maps the rows", async () => {
    const { withActor, calls } = fakeWithActor(() => ({
      rows: [
        alarm(),
        alarm({ alarmId: "a1a10000-0000-4000-8000-000000000002", resolvedAt: LATER }),
      ],
    }));
    const result = await createOpsAlarmBoard(withActor).alarms(TOKEN, 10);
    expect(calls).toEqual([
      { token: TOKEN, sql: expect.stringContaining("app.operator_ops_alarms($1)"), values: [11] },
    ]);
    expect(result).toEqual({
      status: "ok",
      truncated: false,
      alarms: [
        {
          alarmId: ALARM,
          kind: "ready_storage",
          category: "operational",
          firstRaisedAt: "2026-12-10T09:00:00.000Z",
          lastRaisedAt: "2026-12-10T09:30:00.000Z",
          raiseCount: 2,
          resolvedAt: null,
          acknowledgedAt: null,
          acknowledgedBy: null,
        },
        expect.objectContaining({ resolvedAt: "2026-12-10T09:30:00.000Z" }),
      ],
    });
  });

  it("says truncated when the database has more than the limit", async () => {
    const { withActor } = fakeWithActor(() => ({ rows: [alarm(), alarm(), alarm()] }));
    const result = await createOpsAlarmBoard(withActor).alarms(TOKEN, 2);
    expect(result).toMatchObject({ status: "ok", truncated: true });
    expect(result.status === "ok" && result.alarms.length).toBe(2);
  });

  it.each([0, -1, 1.5, OPS_BOARD_LIMIT + 1, Number.NaN])(
    "refuses a limit of %s before the database",
    async (limit) => {
      const { withActor, calls } = fakeWithActor(() => ({ rows: [] }));
      expect(await createOpsAlarmBoard(withActor).alarms(TOKEN, limit)).toEqual({
        status: "invalid",
      });
      expect(calls).toEqual([]);
    },
  );

  it.each([
    ["an unknown kind", { kind: "user_typing_speed" }],
    ["an unknown category", { category: "behaviour" }],
    ["a raise count of 0", { raiseCount: 0 }],
    ["an acknowledgment without its operator", { acknowledgedAt: AT }],
    ["an operator without the time", { acknowledgedBy: OPERATOR }],
    ["a time that is no Date", { firstRaisedAt: "2026-12-10" }],
  ])("a row with %s is unavailable", async (_why, over) => {
    const { withActor } = fakeWithActor(() => ({ rows: [alarm(over)] }));
    expect(await createOpsAlarmBoard(withActor).alarms(TOKEN, 10)).toEqual({
      status: "unavailable",
    });
  });

  it.each([
    ["ZD401", "unauthenticated"],
    ["ZD403", "forbidden"],
    ["ZD422", "invalid"],
    ["XX000", "unavailable"],
  ])("maps %s to %s", async (code, status) => {
    const { withActor } = fakeWithActor(() => coded(code));
    expect(await createOpsAlarmBoard(withActor).alarms(TOKEN, 10)).toEqual({ status });
  });
});

describe("acknowledge", () => {
  it("maps a new acknowledgment", async () => {
    const { withActor, calls } = fakeWithActor(() => ({
      rows: [
        {
          alarmId: ALARM,
          acknowledgedAt: AT,
          acknowledgedBy: OPERATOR,
          changed: true,
          operatorId: OPERATOR,
        },
      ],
    }));
    expect(await createOpsAlarmBoard(withActor).acknowledge(TOKEN, ALARM)).toEqual({
      status: "ok",
      alarmId: ALARM,
      acknowledgedAt: "2026-12-10T09:00:00.000Z",
      acknowledgedBy: OPERATOR,
      changed: true,
      operatorId: OPERATOR,
    });
    expect(calls[0]!.values).toEqual([ALARM]);
  });

  it("keeps another operator's earlier acknowledgment", async () => {
    const { withActor } = fakeWithActor(() => ({
      rows: [
        {
          alarmId: ALARM,
          acknowledgedAt: AT,
          acknowledgedBy: OTHER_OPERATOR,
          changed: false,
          operatorId: OPERATOR,
        },
      ],
    }));
    expect(await createOpsAlarmBoard(withActor).acknowledge(TOKEN, ALARM)).toMatchObject({
      status: "ok",
      acknowledgedBy: OTHER_OPERATOR,
      changed: false,
    });
  });

  it("a new acknowledgment named for another operator is unavailable", async () => {
    const { withActor } = fakeWithActor(() => ({
      rows: [
        {
          alarmId: ALARM,
          acknowledgedAt: AT,
          acknowledgedBy: OTHER_OPERATOR,
          changed: true,
          operatorId: OPERATOR,
        },
      ],
    }));
    expect(await createOpsAlarmBoard(withActor).acknowledge(TOKEN, ALARM)).toEqual({
      status: "unavailable",
    });
  });

  it("a row of another alarm is unavailable", async () => {
    const { withActor } = fakeWithActor(() => ({
      rows: [
        {
          alarmId: INCIDENT,
          acknowledgedAt: AT,
          acknowledgedBy: OPERATOR,
          changed: true,
          operatorId: OPERATOR,
        },
      ],
    }));
    expect(await createOpsAlarmBoard(withActor).acknowledge(TOKEN, ALARM)).toEqual({
      status: "unavailable",
    });
  });

  it("refuses an id that is no UUID before the database", async () => {
    const { withActor, calls } = fakeWithActor(() => ({ rows: [] }));
    expect(await createOpsAlarmBoard(withActor).acknowledge(TOKEN, "ALARM")).toEqual({
      status: "invalid",
    });
    expect(calls).toEqual([]);
  });

  it("an unknown alarm is not_found", async () => {
    const { withActor } = fakeWithActor(() => coded("ZD404"));
    expect(await createOpsAlarmBoard(withActor).acknowledge(TOKEN, ALARM)).toEqual({
      status: "not_found",
    });
  });
});

describe("incidents", () => {
  it("reads the incidents and the journal, one more than the limit each", async () => {
    const { withActor, calls } = fakeWithActor((sql) =>
      sql.includes("operator_ops_journal")
        ? {
            rows: [
              entry(),
              entry({
                kind: "alarm_acknowledged",
                alarmId: ALARM,
                incidentId: null,
                state: null,
                note: null,
                publicMessage: null,
              }),
            ],
          }
        : { rows: [incident()] },
    );
    const result = await createOpsAlarmBoard(withActor).incidents(TOKEN, 5);
    expect(calls.map((c) => c.values)).toEqual([[6], [6]]);
    expect(result).toMatchObject({ status: "ok", truncated: false });
    expect(result.status === "ok" && result.journal.map((j) => j.kind)).toEqual([
      "incident_opened",
      "alarm_acknowledged",
    ]);
    expect(result.status === "ok" && result.incidents[0]).toEqual({
      incidentId: INCIDENT,
      institutionId: FAK,
      alarmId: ALARM,
      state: "investigating",
      publicMessage: "Predaja kasni.",
      openedAt: "2026-12-10T09:00:00.000Z",
      updatedAt: "2026-12-10T09:00:00.000Z",
      resolvedAt: null,
    });
  });

  it.each([
    ["a resolved incident without its time", incident({ state: "resolved" }), entry()],
    ["an open incident with a time of resolution", incident({ resolvedAt: LATER }), entry()],
    ["a message with a tab", incident({ publicMessage: "a\tb" }), entry()],
    [
      "an acknowledgment with a note",
      incident(),
      entry({ kind: "alarm_acknowledged", alarmId: ALARM, incidentId: null, state: null }),
    ],
    ["an update without a note", incident(), entry({ kind: "incident_updated", note: null })],
    ["an unknown journal kind", incident(), entry({ kind: "incident_deleted" })],
  ])("%s is unavailable", async (_why, incidentRow, entryRow) => {
    const { withActor } = fakeWithActor((sql) =>
      sql.includes("operator_ops_journal") ? { rows: [entryRow] } : { rows: [incidentRow] },
    );
    expect(await createOpsAlarmBoard(withActor).incidents(TOKEN, 5)).toEqual({
      status: "unavailable",
    });
  });

  it("refuses the journal when the incidents are refused", async () => {
    const { withActor, calls } = fakeWithActor(() => coded("ZD403"));
    expect(await createOpsAlarmBoard(withActor).incidents(TOKEN, 5)).toEqual({
      status: "forbidden",
    });
    expect(calls).toHaveLength(1);
  });
});

describe("open", () => {
  it("ARH-S9b: with a request key asks the function with the key", async () => {
    const { withActor, calls } = fakeWithActor(() => ({
      rows: [{ ...incident(), operatorId: OPERATOR, replayed: false }],
    }));
    const result = await createOpsAlarmBoard(withActor).open(TOKEN, { ...OPEN, requestKey: KEY });
    expect(result).toMatchObject({ status: "ok", incident: { incidentId: INCIDENT } });
    expect(calls[0]!.sql).toContain("app.operator_ops_incident_open_with_key(");
    expect(calls[0]!.values).toEqual([
      KEY,
      FAK,
      ALARM,
      "investigating",
      "Spremište ne odgovara.",
      "Predaja kasni.",
    ]);
  });

  it("ARH-S9b: a repeat answers with the incident as it is now, a first write must match", async () => {
    const open = (replayed: boolean) =>
      createOpsAlarmBoard(
        fakeWithActor(() => ({
          rows: [{ ...incident({ state: "monitoring" }), operatorId: OPERATOR, replayed }],
        })).withActor,
      ).open(TOKEN, { ...OPEN, requestKey: KEY });
    await expect(open(true)).resolves.toMatchObject({
      status: "ok",
      incident: { state: "monitoring" },
    });
    await expect(open(false)).resolves.toEqual({ status: "unavailable" });
  });

  it("ARH-S9b: a key with other content (ZD409) is invalid; the route declares no 409", async () => {
    const { withActor } = fakeWithActor(() => {
      throw coded("ZD409");
    });
    await expect(
      createOpsAlarmBoard(withActor).open(TOKEN, { ...OPEN, requestKey: KEY }),
    ).resolves.toEqual({ status: "invalid" });
  });

  it("passes the input in order and maps the incident", async () => {
    const { withActor, calls } = fakeWithActor(() => ({
      rows: [{ ...incident(), operatorId: OPERATOR }],
    }));
    const result = await createOpsAlarmBoard(withActor).open(TOKEN, OPEN);
    expect(calls[0]!.values).toEqual([
      FAK,
      ALARM,
      "investigating",
      "Spremište ne odgovara.",
      "Predaja kasni.",
    ]);
    expect(result).toMatchObject({
      status: "ok",
      operatorId: OPERATOR,
      incident: { incidentId: INCIDENT },
    });
  });

  it.each([
    ["state resolved", { state: "resolved" }],
    ["an unknown state", { state: "closed" }],
    ["an empty note", { note: "" }],
    ["a note with a trailing space", { note: "n " }],
    ["a note too long", { note: "x".repeat(2001) }],
    ["a message too long", { publicMessage: "x".repeat(501) }],
    ["an empty message", { publicMessage: "" }],
    ["an institution that is no UUID", { institutionId: "fak-a" }],
    ["an alarm that is no UUID", { alarmId: "1" }],
  ])("refuses %s before the database", async (_why, over) => {
    const { withActor, calls } = fakeWithActor(() => ({ rows: [] }));
    expect(await createOpsAlarmBoard(withActor).open(TOKEN, { ...OPEN, ...over })).toEqual({
      status: "invalid",
    });
    expect(calls).toEqual([]);
  });

  it("an incident of another institution than asked is unavailable", async () => {
    const { withActor } = fakeWithActor(() => ({
      rows: [{ ...incident({ institutionId: null }), operatorId: OPERATOR }],
    }));
    expect(await createOpsAlarmBoard(withActor).open(TOKEN, OPEN)).toEqual({
      status: "unavailable",
    });
  });

  it("an unknown institution or alarm is not_found", async () => {
    const { withActor } = fakeWithActor(() => coded("ZD404"));
    expect(await createOpsAlarmBoard(withActor).open(TOKEN, OPEN)).toEqual({ status: "not_found" });
  });
});

describe("update", () => {
  const UPDATE = {
    incidentId: INCIDENT,
    state: "resolved",
    note: "Riješeno.",
    publicMessage: null,
  };

  it("ARH-S9b: with a request key asks the function with the key", async () => {
    const { withActor, calls } = fakeWithActor(() => ({
      rows: [{ ...incident(), operatorId: OPERATOR, replayed: true }],
    }));
    const board = createOpsAlarmBoard(withActor);
    const result = await board.update(TOKEN, { ...UPDATE, requestKey: KEY });
    expect(result).toMatchObject({ status: "ok", incident: { state: "investigating" } });
    expect(calls[0]!.sql).toContain("app.operator_ops_incident_update_with_key(");
    expect(calls[0]!.values).toEqual([INCIDENT, KEY, "resolved", "Riješeno.", null]);
  });

  it("resolves an incident", async () => {
    const { withActor, calls } = fakeWithActor(() => ({
      rows: [
        {
          ...incident({
            state: "resolved",
            publicMessage: null,
            updatedAt: LATER,
            resolvedAt: LATER,
          }),
          operatorId: OPERATOR,
        },
      ],
    }));
    const result = await createOpsAlarmBoard(withActor).update(TOKEN, UPDATE);
    expect(calls[0]!.values).toEqual([INCIDENT, "resolved", "Riješeno.", null]);
    expect(result).toMatchObject({
      status: "ok",
      incident: { state: "resolved", resolvedAt: "2026-12-10T09:30:00.000Z", publicMessage: null },
    });
  });

  it("a resolved incident is a conflict", async () => {
    const { withActor } = fakeWithActor(() => coded("ZD409"));
    expect(await createOpsAlarmBoard(withActor).update(TOKEN, UPDATE)).toEqual({
      status: "conflict",
    });
  });

  it("refuses a note with a control character before the database", async () => {
    const { withActor, calls } = fakeWithActor(() => ({ rows: [] }));
    expect(
      await createOpsAlarmBoard(withActor).update(TOKEN, { ...UPDATE, note: "a\u0007b" }),
    ).toEqual({
      status: "invalid",
    });
    expect(calls).toEqual([]);
  });

  it("an answer in another state than asked is unavailable", async () => {
    const { withActor } = fakeWithActor(() => ({
      rows: [{ ...incident(), operatorId: OPERATOR }],
    }));
    expect(await createOpsAlarmBoard(withActor).update(TOKEN, UPDATE)).toEqual({
      status: "unavailable",
    });
  });
});

describe("notices", () => {
  const notice = (over: Record<string, unknown> = {}) => ({
    incidentId: INCIDENT,
    everyone: false,
    state: "monitoring",
    message: "Predaja kasni.",
    openedAt: AT,
    updatedAt: LATER,
    resolvedAt: null,
    ...over,
  });

  it("maps the notices of the caller's institution", async () => {
    const { withActor, calls } = fakeWithActor(() => ({
      rows: [notice(), notice({ everyone: true })],
    }));
    const result = await createOpsAlarmBoard(withActor).notices(TOKEN);
    expect(calls[0]).toEqual({
      token: TOKEN,
      sql: expect.stringContaining("app.my_ops_notices()"),
      values: [],
    });
    expect(result).toEqual({
      status: "ok",
      notices: [
        {
          incidentId: INCIDENT,
          everyone: false,
          state: "monitoring",
          message: "Predaja kasni.",
          openedAt: "2026-12-10T09:00:00.000Z",
          updatedAt: "2026-12-10T09:30:00.000Z",
          resolvedAt: null,
        },
        expect.objectContaining({ everyone: true }),
      ],
    });
  });

  it.each([
    ["no message", notice({ message: null })],
    ["an unknown state", notice({ state: "suspicious" })],
    ["everyone that is no boolean", notice({ everyone: "yes" })],
  ])("a notice with %s is unavailable", async (_why, row) => {
    const { withActor } = fakeWithActor(() => ({ rows: [row] }));
    expect(await createOpsAlarmBoard(withActor).notices(TOKEN)).toEqual({ status: "unavailable" });
  });

  it("without a session is unauthenticated", async () => {
    const { withActor } = fakeWithActor(() => coded("ZD401"));
    expect(await createOpsAlarmBoard(withActor).notices(TOKEN)).toEqual({
      status: "unauthenticated",
    });
  });
});
