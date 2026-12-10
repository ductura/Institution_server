// SRV-DOPUSTENJE-INFRA: the permission infrastructure over a fake withActor
// with invented tokens, ids and times. The SQL side (who may, ZD codes, the
// guards, the log) is the pgTAP test of migration 20261221910000.
import { describe, expect, it } from "vitest";

import { createInfrastructurePermissions } from "./index.ts";

type Answer = { rows: unknown[] } | Error;

function fakeWithActor(answer: (sql: string) => Answer) {
  const calls: { sql: string; values: unknown[] }[] = [];
  const withActor = (async (_token: string, fn: (tx: unknown) => Promise<unknown>) =>
    fn({
      async query(sql: string, values: unknown[]) {
        calls.push({ sql, values });
        const result = answer(sql);
        if (result instanceof Error) throw result;
        return { ...result, rowCount: result.rows.length };
      },
    })) as never;
  return { withActor, calls };
}

const TOKEN = "izmisljeni-token-operatera";
const GRANT = "1f000000-0000-4000-8000-000000000001";
const USER = "acc00000-0000-4000-8000-0000000000e1";
const OPERATOR = "acc00000-0000-4000-8000-0000000000f1";
const FAK = "0e1f2a3b-4c5d-4e6f-8a7b-9c0d1e2f3a01";
const AT = new Date("2026-12-10T09:00:00.000Z");
const coded = (code: string) => Object.assign(new Error(code), { code });

const granted = (over: Record<string, unknown> = {}) => ({
  permissionId: GRANT,
  userId: USER,
  institutionId: FAK,
  grantedAt: AT,
  changed: true,
  operatorId: OPERATOR,
  ...over,
});

const revoked = (over: Record<string, unknown> = {}) => ({
  permissionId: GRANT,
  userId: USER,
  institutionId: FAK,
  revokedAt: AT,
  changed: true,
  operatorId: OPERATOR,
  ...over,
});

const holder = (n: number) => ({
  permissionId: `1f000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
  userId: USER,
  institutionId: FAK,
  grantedAt: AT,
  inForce: n % 2 === 0,
});

const event = (n: number, over: Record<string, unknown> = {}) => ({
  eventId: `1e000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
  action: "granted",
  permissionId: GRANT,
  userId: USER,
  institutionId: FAK,
  operatorId: OPERATOR,
  at: AT,
  ...over,
});

describe("createInfrastructurePermissions", () => {
  it("grants through the operator's RPC and gives the grant", async () => {
    const { withActor, calls } = fakeWithActor(() => ({ rows: [granted()] }));
    expect(await createInfrastructurePermissions(withActor).grant(TOKEN, USER)).toEqual({
      status: "ok",
      permissionId: GRANT,
      userId: USER,
      institutionId: FAK,
      grantedAt: "2026-12-10T09:00:00.000Z",
      changed: true,
      operatorId: OPERATOR,
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.sql).toContain("app.operator_infrastructure_grant($1)");
    expect(calls[0]!.values).toEqual([USER]);
  });

  it("refuses an id that is no lowercase UUID before the database", async () => {
    const { withActor, calls } = fakeWithActor(() => ({ rows: [granted()] }));
    const store = createInfrastructurePermissions(withActor);
    expect(await store.grant(TOKEN, "ivana.horvat")).toEqual({ status: "invalid" });
    expect(await store.revoke(TOKEN, USER.toUpperCase())).toEqual({ status: "invalid" });
    expect(calls).toEqual([]);
  });

  it.each([
    ["ZD401", "unauthenticated"],
    ["ZD403", "forbidden"],
    ["ZD404", "not_found"],
    ["ZD409", "conflict"],
    ["ZD422", "invalid"],
    ["XX000", "unavailable"],
  ])("maps %s to %s", async (code, status) => {
    const { withActor } = fakeWithActor(() => coded(code));
    const store = createInfrastructurePermissions(withActor);
    expect(await store.grant(TOKEN, USER)).toEqual({ status });
    expect(await store.revoke(TOKEN, USER)).toEqual({ status });
    expect(await store.list(TOKEN, 10)).toEqual({ status });
    expect(await store.mine(TOKEN)).toEqual({ status });
  });

  it.each([
    ["another account than asked", granted({ userId: OPERATOR })],
    ["no operator", granted({ operatorId: null })],
    ["a time that is no Date", granted({ grantedAt: "2026-12-10" })],
    ["changed that is no boolean", granted({ changed: "true" })],
  ])("a grant row with %s is unavailable", async (_, row) => {
    const { withActor } = fakeWithActor(() => ({ rows: [row] }));
    expect(await createInfrastructurePermissions(withActor).grant(TOKEN, USER)).toEqual({
      status: "unavailable",
    });
  });

  it("gives a revocation, and no change as nulls", async () => {
    const { withActor } = fakeWithActor((sql) =>
      sql.includes("revoke") ? { rows: [revoked()] } : { rows: [] },
    );
    expect(await createInfrastructurePermissions(withActor).revoke(TOKEN, USER)).toMatchObject({
      status: "ok",
      permissionId: GRANT,
      revokedAt: "2026-12-10T09:00:00.000Z",
      changed: true,
    });
    const none = fakeWithActor(() => ({
      rows: [revoked({ permissionId: null, revokedAt: null, changed: false })],
    }));
    expect(await createInfrastructurePermissions(none.withActor).revoke(TOKEN, USER)).toMatchObject(
      { status: "ok", permissionId: null, revokedAt: null, changed: false },
    );
  });

  it.each([
    ["a change without a time", revoked({ revokedAt: null })],
    ["no change with a grant", revoked({ changed: false })],
    ["two rows", null],
  ])("a revocation with %s is unavailable", async (_, row) => {
    const { withActor } = fakeWithActor(() => ({
      rows: row === null ? [revoked(), revoked()] : [row],
    }));
    expect(await createInfrastructurePermissions(withActor).revoke(TOKEN, USER)).toEqual({
      status: "unavailable",
    });
  });

  it("lists one more than the limit and says when more exist", async () => {
    const { withActor, calls } = fakeWithActor((sql) =>
      sql.includes("holders") ? { rows: [holder(1), holder(2), holder(3)] } : { rows: [event(1)] },
    );
    const result = await createInfrastructurePermissions(withActor).list(TOKEN, 2);
    expect(result).toMatchObject({ status: "ok", truncated: true });
    if (result.status !== "ok") throw new Error("not ok");
    expect(result.grants.map((g) => g.inForce)).toEqual([false, true]);
    expect(result.events).toEqual([
      {
        eventId: "1e000000-0000-4000-8000-000000000001",
        action: "granted",
        permissionId: GRANT,
        userId: USER,
        institutionId: FAK,
        operatorId: OPERATOR,
        at: "2026-12-10T09:00:00.000Z",
      },
    ]);
    expect(calls.map((c) => c.values)).toEqual([[3], [3]]);
  });

  it("refuses a list limit outside 1 to 1000 and a log row of an unknown action", async () => {
    const { withActor, calls } = fakeWithActor((sql) =>
      sql.includes("holders") ? { rows: [] } : { rows: [event(1, { action: "deleted" })] },
    );
    const store = createInfrastructurePermissions(withActor);
    expect(await store.list(TOKEN, 0)).toEqual({ status: "invalid" });
    expect(await store.list(TOKEN, 1001)).toEqual({ status: "invalid" });
    expect(calls).toEqual([]);
    expect(await store.list(TOKEN, 5)).toEqual({ status: "unavailable" });
  });

  it("gives the holder the time of the grant and nothing else", async () => {
    const { withActor, calls } = fakeWithActor(() => ({ rows: [{ grantedAt: AT }] }));
    expect(await createInfrastructurePermissions(withActor).mine(TOKEN)).toEqual({
      status: "ok",
      grantedAt: "2026-12-10T09:00:00.000Z",
    });
    expect(calls[0]!.sql).toContain("app.my_infrastructure_permission()");
    const empty = fakeWithActor(() => ({ rows: [] }));
    expect(await createInfrastructurePermissions(empty.withActor).mine(TOKEN)).toEqual({
      status: "unavailable",
    });
  });
});
