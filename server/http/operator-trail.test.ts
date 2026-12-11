// SIG-OPERATER-TRAG: the trail of the operator paths over a fake session and log.
import { readFileSync } from "node:fs";

import { describe, expect, it, vi } from "vitest";

import { createOperatorTrail, type OperatorTrailOptions } from "./operator-trail.ts";
import { requestIdOf } from "./request-id.ts";

// Invented ids only.
const USER = "0b1c2d3e-4f50-4617-8293-a4b5c6d7e8f9";
const INSTITUTION = "5d6e7f80-91a2-4b3c-8d4e-5f60718293a4";
const AT = new Date("2026-12-11T09:30:00.000Z");

type Actor = { userId: string | null; institutionId: string | null };

function setup(actor: Actor, write?: OperatorTrailOptions["write"]) {
  const log = vi.fn(write ?? (async (_record: unknown) => ({ ok: true }) as never));
  const trail = createOperatorTrail({
    actors: {
      currentActor: async () => actor,
      currentActorWithInstitution: () => Promise.reject(new Error("not read")),
    } as never,
    write: log as never,
    now: () => AT,
  });
  const response = { headersSent: false, setHeader: vi.fn() } as never;
  const records = () =>
    log.mock.calls.map(([record]) => record as unknown as Record<string, unknown>);
  return { trail, log, response, records };
}

const operator = { accountKind: "operator", action: "change_app_state" } as const;
const OPERATOR = { userId: USER, institutionId: INSTITUTION };

describe("createOperatorTrail", () => {
  it("runs the action and records it as succeeded, with the request id", async () => {
    const { trail, response, records } = setup(OPERATOR);
    const run = vi.fn(async () => "done");
    const out = await trail("token", response, operator, run, () => true);
    expect(out).toEqual({ ran: "done" });
    expect(run).toHaveBeenCalledTimes(1);
    const [record] = records();
    expect(records()).toHaveLength(1);
    expect(record).toMatchObject({
      event: "admin.action",
      accountKind: "operator",
      fields: { action: "change_app_state", outcome: "succeeded", userId: USER },
    });
    expect(record?.requestId).toBe(requestIdOf(response));
  });

  it("records a result that is not a success as failed and still returns it", async () => {
    const { trail, response, records } = setup(OPERATOR);
    const out = await trail(
      "token",
      response,
      operator,
      async () => 409,
      () => false,
    );
    expect(out).toEqual({ ran: 409 });
    expect(records()).toHaveLength(1);
    expect(records()[0]).toMatchObject({ fields: { outcome: "failed" } });
  });

  it("records a thrown action as failed and lets the error through", async () => {
    const { trail, response, records } = setup(OPERATOR);
    const failing = async () => {
      throw new Error("store down");
    };
    await expect(trail("token", response, operator, failing, () => true)).rejects.toThrow(
      "store down",
    );
    expect(records()[0]).toMatchObject({ fields: { outcome: "failed" } });
  });

  it("answers 401 without a user and runs and records nothing", async () => {
    const { trail, response, log } = setup({ userId: null, institutionId: null });
    const run = vi.fn(async () => "done");
    expect(await trail("token", response, operator, run, () => true)).toEqual({ refused: 401 });
    expect(run).not.toHaveBeenCalled();
    expect(log).not.toHaveBeenCalled();
  });

  it("answers 503 without an institution and runs and records nothing", async () => {
    const { trail, response, log } = setup({ userId: USER, institutionId: null });
    const run = vi.fn(async () => "done");
    expect(await trail("token", response, operator, run, () => true)).toEqual({ refused: 503 });
    expect(run).not.toHaveBeenCalled();
    expect(log).not.toHaveBeenCalled();
  });

  it("runs nothing when the catalog refuses the record", async () => {
    const { trail, response, log } = setup(OPERATOR);
    const run = vi.fn(async () => "done");
    // An administrator's action is not on the operator's closed list.
    const refused = { accountKind: "operator", action: "assign_student_teacher_roles" } as const;
    expect(await trail("token", response, refused, run, () => true)).toEqual({ refused: 503 });
    expect(run).not.toHaveBeenCalled();
    expect(log).not.toHaveBeenCalled();
  });

  it("keeps the action's answer when the log store fails", async () => {
    const rejecting = setup(OPERATOR, async () => {
      throw new Error("log down");
    });
    expect(
      await rejecting.trail(
        "token",
        rejecting.response,
        operator,
        async () => 1,
        () => true,
      ),
    ).toEqual({ ran: 1 });
    const throwing = setup(OPERATOR, (() => {
      throw new Error("log down");
    }) as never);
    expect(
      await throwing.trail(
        "token",
        throwing.response,
        operator,
        async () => 2,
        () => true,
      ),
    ).toEqual({ ran: 2 });
  });

  it("leaves the request id header to the answer", async () => {
    const { trail, response } = setup(OPERATOR);
    await trail(
      "token",
      response,
      operator,
      async () => 1,
      () => true,
    );
    expect((response as { setHeader: ReturnType<typeof vi.fn> }).setHeader).not.toHaveBeenCalled();
  });
});

// A route that learns the account kind only from the result (settings levels).
describe("createOperatorTrail with recordWhen", () => {
  const admin = (proven: boolean) =>
    ({
      accountKind: "institution_admin",
      action: "change_institution_settings",
      recordWhen: () => proven,
    }) as const;

  it("writes the record when the result proves the account kind", async () => {
    const { trail, response, records } = setup(OPERATOR);
    expect(
      await trail(
        "token",
        response,
        admin(true),
        async () => "x",
        () => false,
      ),
    ).toEqual({
      ran: "x",
    });
    expect(records()).toEqual([
      expect.objectContaining({
        accountKind: "institution_admin",
        fields: expect.objectContaining({
          action: "change_institution_settings",
          outcome: "failed",
        }),
      }),
    ]);
  });

  it("writes nothing when the result proves no account kind, and still returns it", async () => {
    const { trail, response, log } = setup(OPERATOR);
    expect(
      await trail(
        "token",
        response,
        admin(false),
        async () => "x",
        () => true,
      ),
    ).toEqual({
      ran: "x",
    });
    expect(log).not.toHaveBeenCalled();
  });

  it("writes nothing for a thrown action and lets the error through", async () => {
    const { trail, response, log } = setup(OPERATOR);
    const failing = async () => {
      throw new Error("store down");
    };
    await expect(trail("token", response, admin(true), failing, () => true)).rejects.toThrow(
      "store down",
    );
    expect(log).not.toHaveBeenCalled();
  });

  it("still runs nothing when the catalog refuses the record", async () => {
    const { trail, response, log } = setup(OPERATOR);
    const run = vi.fn(async () => "x");
    const wrong = { ...admin(true), action: "change_app_state" } as const;
    expect(await trail("token", response, wrong, run, () => true)).toEqual({ refused: 503 });
    expect([run.mock.calls.length, log.mock.calls.length]).toEqual([0, 0]);
  });
});

// The composition: server.ts hands the one trail to every route it guards.
describe("server.ts", () => {
  const entry = readFileSync(new URL("../server.ts", import.meta.url), "utf8").replace(
    /\/\*[\s\S]*?\*\/|\/\/[^\n]*/gu,
    "",
  );

  it.each([
    "const operatorTrail = operatorTrailFor(databases.main, consoleLog.log);",
    "createSettingsValuesPutRoute({ writer: databases.main.settingsWriter, trail: operatorTrail })",
    "...createOpsAlarmBoardRoutesFor(databases.main, { trail: operatorTrail })",
    "...createAppStateRoutesFor(databases.main, { ...consoleLog, trail: operatorTrail })",
  ])("mounts %s", (call) => {
    expect(entry).toContain(call);
  });
});
