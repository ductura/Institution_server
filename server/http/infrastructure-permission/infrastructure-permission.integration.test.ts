import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";

import type { ActorTransaction, WithActor } from "../../database/index.ts";
import { createActionRecorder } from "../../log/index.ts";
import { deviceLabel } from "../../session/index.ts";

import { createDatabases, createLayers, startServer, type Running } from "../index.ts";
import { createInfrastructurePermissionRoutesFor } from "./index.ts";

// SRV-DOPUSTENJE-INFRA. Step 8 is the real one: `server` lists every account as
// an operator with a confirmed second factor, `closed` has no operator list.
// The database is a fake that answers by the function a statement calls, as
// the database would for an operator; `coded` makes it refuse. All ids and
// times are invented.
const LIST = "/api/v1/ops/infrastructure-permissions";
const GRANT = "/api/v1/ops/infrastructure-permissions";
const REVOKE = "/api/v1/ops/infrastructure-permissions/revocations";
const MINE = "/api/v1/infrastructure/permission";
const ORIGIN = "https://ductura.example.invalid";
const TOKEN = "I".repeat(43);
const COOKIE = `__Host-ductus_session=${TOKEN}`;
const ENGINEER = "acc00000-0000-4000-8000-0000000000e1";
const OPERATOR = "acc00000-0000-4000-8000-0000000000f1";
const FAK_A = "0e1f2a3b-4c5d-4e6f-8a7b-9c0d1e2f3a01";
const GRANT_ID = "1f000000-0000-4000-8000-000000000001";
const EVENT_ID = "1e000000-0000-4000-8000-000000000001";
const GRANTED = new Date("2026-12-10T09:00:00.000Z");
const REVOKED = new Date("2026-12-10T10:00:00.000Z");
const NOW = new Date("2026-12-10T10:00:01.000Z");

type Statement = { text: string; values: unknown[] | undefined };
const statements: Statement[] = [];
const answer = vi.fn<(text: string, values: unknown[] | undefined) => unknown>();
const withActor: WithActor = (token, work) => {
  expect(token).toBe(TOKEN);
  return work({
    query: async (text: string, values?: unknown[]) => {
      statements.push({ text, values });
      const result = answer(text, values);
      if (result instanceof Error) throw result;
      return { rows: result } as never;
    },
  } as ActorTransaction);
};
const log = vi.fn(async (_record: unknown) => ({ ok: true }) as never);
// KONZ-ZAPIS-SRV: the real check of the action record over a fake store.
const appended: unknown[] = [];
const recordAction = createActionRecorder({ store: { append: (row) => appended.push(row) } });
const REQUEST_ID = expect.stringMatching(
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u,
);
let server: Running;
let closed: Running;

const coded = (code: string) => Object.assign(new Error(code), { code });
const called = (fn: string) => statements.filter((s) => s.text.includes(fn));

type Refusals = Partial<Record<"grant" | "revoke" | "holders" | "events" | "mine", Error>>;

/** The operator's database: every call passes; `refuse` makes one function throw. */
function database(refuse: Refusals = {}, changed = true) {
  answer.mockImplementation((text, values) => {
    if (text.includes("app.operator_infrastructure_grant(")) {
      return (
        refuse.grant ?? [
          {
            permissionId: GRANT_ID,
            userId: values?.[0],
            institutionId: FAK_A,
            grantedAt: GRANTED,
            changed,
            operatorId: OPERATOR,
          },
        ]
      );
    }
    if (text.includes("app.operator_infrastructure_revoke(")) {
      return (
        refuse.revoke ?? [
          {
            permissionId: changed ? GRANT_ID : null,
            userId: values?.[0],
            institutionId: FAK_A,
            revokedAt: changed ? REVOKED : null,
            changed,
            operatorId: OPERATOR,
          },
        ]
      );
    }
    if (text.includes("app.operator_infrastructure_holders(")) {
      return (
        refuse.holders ?? [
          {
            permissionId: GRANT_ID,
            userId: ENGINEER,
            institutionId: FAK_A,
            grantedAt: GRANTED,
            inForce: true,
          },
        ]
      );
    }
    if (text.includes("app.operator_infrastructure_events(")) {
      return (
        refuse.events ?? [
          {
            eventId: EVENT_ID,
            action: "granted",
            permissionId: GRANT_ID,
            userId: ENGINEER,
            institutionId: FAK_A,
            operatorId: OPERATOR,
            at: GRANTED,
          },
        ]
      );
    }
    if (text.includes("app.my_infrastructure_permission()")) {
      return refuse.mine ?? [{ grantedAt: GRANTED }];
    }
    return new Error(`unexpected statement: ${text}`);
  });
}

async function start(layers: Parameters<typeof createLayers>[0]): Promise<Running> {
  return startServer({
    host: "127.0.0.1",
    port: 0,
    layers: createLayers(layers),
    databases: createDatabases(),
    routes: createInfrastructurePermissionRoutesFor(
      { withActor },
      { log, record: recordAction, now: () => NOW },
    ),
  });
}

beforeAll(async () => {
  server = await start({
    expectedOrigin: ORIGIN,
    operators: async () => "listed",
    secondFactor: async () => "confirmed",
  });
  closed = await start({ expectedOrigin: ORIGIN });
});
afterAll(async () => {
  await server.close();
  await closed.close();
});
beforeEach(() => {
  answer.mockReset();
  log.mockClear();
  appended.length = 0;
  statements.length = 0;
});

function get(path: string, headers: Record<string, string> = { cookie: COOKIE }, at = server) {
  return fetch(`http://127.0.0.1:${at.port}${path}`, { headers });
}

function post(path: string, body: unknown, at = server, cookie = COOKIE) {
  return fetch(`http://127.0.0.1:${at.port}${path}`, {
    method: "POST",
    headers: {
      ...(cookie === "" ? {} : { cookie }),
      origin: ORIGIN,
      "sec-fetch-site": "same-origin",
      "content-type": "application/json",
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

/** Lets the never-awaited log write run. */
const settle = () => new Promise((resolve) => setImmediate(resolve));

it("grants the permission, answers the grant and logs who granted it", async () => {
  database();
  const response = await post(GRANT, { userId: ENGINEER });
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.json()).toEqual({
    permission: "infrastructure",
    permissionId: GRANT_ID,
    userId: ENGINEER,
    institutionId: FAK_A,
    grantedAt: "2026-12-10T09:00:00.000Z",
    changed: true,
  });
  expect(called("app.operator_infrastructure_grant(").map((s) => s.values)).toEqual([[ENGINEER]]);
  await settle();
  expect(log).toHaveBeenCalledTimes(1);
  expect(log.mock.calls[0]![0]).toMatchObject({
    time: NOW.toISOString(),
    event: "operator.infrastructure_permission_changed",
    accountKind: "anonymous",
    fields: {
      action: "granted",
      institutionId: FAK_A,
      userId: ENGINEER,
      operatorId: OPERATOR,
      permissionId: GRANT_ID,
    },
  });
  expect(appended).toEqual([
    {
      actorKind: "account",
      actorId: OPERATOR,
      actorRole: "operator",
      systemJob: null,
      action: "infrastructure_permission_granted",
      subjectKind: "infrastructure_permission",
      subjectId: GRANT_ID,
      requestId: REQUEST_ID,
      sessionId: null,
      // KONZ-UREDJAJ-SRV: the device of the presented session, issued by the server.
      deviceLabel: deviceLabel(TOKEN),
    },
  ]);
});

it("a grant already in force answers changed false and logs nothing again", async () => {
  database({}, false);
  const response = await post(GRANT, { userId: ENGINEER });
  expect(response.status).toBe(200);
  expect(((await response.json()) as { changed: boolean }).changed).toBe(false);
  await settle();
  expect(log).not.toHaveBeenCalled();
  expect(appended).toEqual([]);
});

it("revokes the permission and logs the revocation", async () => {
  database();
  const response = await post(REVOKE, { userId: ENGINEER });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    permission: "infrastructure",
    permissionId: GRANT_ID,
    userId: ENGINEER,
    institutionId: FAK_A,
    revokedAt: "2026-12-10T10:00:00.000Z",
    changed: true,
  });
  await settle();
  expect(log).toHaveBeenCalledTimes(1);
  expect(log.mock.calls[0]![0]).toMatchObject({
    event: "operator.infrastructure_permission_changed",
    fields: { action: "revoked", userId: ENGINEER, operatorId: OPERATOR },
  });
  expect(appended).toMatchObject([
    { actorId: OPERATOR, action: "infrastructure_permission_revoked", subjectId: GRANT_ID },
  ]);
});

it("a revocation without a grant in force changes nothing and logs nothing", async () => {
  database({}, false);
  const response = await post(REVOKE, { userId: ENGINEER });
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    permissionId: null,
    revokedAt: null,
    changed: false,
  });
  await settle();
  expect(log).not.toHaveBeenCalled();
});

it("lists the grants in force and the log for the operator", async () => {
  database();
  const response = await get(LIST);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    permission: "infrastructure",
    grants: [
      {
        permissionId: GRANT_ID,
        userId: ENGINEER,
        institutionId: FAK_A,
        grantedAt: "2026-12-10T09:00:00.000Z",
        inForce: true,
      },
    ],
    events: [
      {
        eventId: EVENT_ID,
        action: "granted",
        permissionId: GRANT_ID,
        userId: ENGINEER,
        institutionId: FAK_A,
        operatorId: OPERATOR,
        at: "2026-12-10T09:00:00.000Z",
      },
    ],
    truncated: false,
  });
  // One more than a page is asked, so a full page can say more exist.
  expect(called("app.operator_infrastructure_holders(")[0]!.values).toEqual([1001]);
  expect(called("app.operator_infrastructure_events(")[0]!.values).toEqual([1001]);
});

it.each([
  ["the list", () => get(LIST, { cookie: COOKIE }, closed)],
  ["a grant", () => post(GRANT, { userId: ENGINEER }, closed)],
  ["a revocation", () => post(REVOKE, { userId: ENGINEER }, closed)],
])("keeps %s closed without the operator list (step 8), touching nothing", async (_, send) => {
  database();
  const response = await send();
  expect(response.status).toBe(403);
  expect(answer).not.toHaveBeenCalled();
  expect(log).not.toHaveBeenCalled();
});

it.each([
  ["list", () => get(LIST)],
  ["grant", () => post(GRANT, { userId: ENGINEER })],
  ["revoke", () => post(REVOKE, { userId: ENGINEER })],
])("an account the database does not take as an operator gets 403 on the %s", async (_, send) => {
  database({
    grant: coded("ZD403"),
    revoke: coded("ZD403"),
    holders: coded("ZD403"),
    events: coded("ZD403"),
  });
  const response = await send();
  expect(response.status).toBe(403);
  expect(((await response.json()) as { error: string }).error).toBe("forbidden");
  await settle();
  expect(log).not.toHaveBeenCalled();
});

it.each([
  ["ZD404", 404, "not_found"],
  ["ZD409", 409, "conflict"],
  ["ZD422", 422, "invalid_input"],
  ["ZD401", 401, "unauthenticated"],
  ["XX000", 503, "unavailable"],
])("answers the database's %s on a grant as %i", async (code, status, error) => {
  database({ grant: coded(code) });
  const response = await post(GRANT, { userId: ENGINEER });
  expect(response.status).toBe(status);
  expect(((await response.json()) as { error: string }).error).toBe(error);
  await settle();
  expect(log).not.toHaveBeenCalled();
});

it("a revocation knows no conflict: a ZD409 there is 503", async () => {
  database({ revoke: coded("ZD409") });
  expect((await post(REVOKE, { userId: ENGINEER })).status).toBe(503);
});

it.each([
  ["a name in place of an id", { userId: "ivana.horvat" }],
  ["an upper-case id", { userId: ENGINEER.toUpperCase() }],
  ["an extra field", { userId: ENGINEER, institutionId: FAK_A }],
  ["no field", {}],
  ["an array", [ENGINEER]],
])("refuses %s as 422 before the database", async (_, body) => {
  database();
  const response = await post(GRANT, body);
  expect(response.status).toBe(422);
  expect(called("app.operator_infrastructure_grant(")).toEqual([]);
});

it("refuses a query on the list as 422 before the database", async () => {
  database();
  expect((await get(`${LIST}?ustanova=fak-a`)).status).toBe(422);
  expect(answer).not.toHaveBeenCalled();
});

it("refuses a row outside the contract as 503", async () => {
  answer.mockImplementation((text) =>
    text.includes("app.operator_infrastructure_grant(")
      ? [
          {
            permissionId: GRANT_ID,
            userId: OPERATOR,
            institutionId: FAK_A,
            grantedAt: GRANTED,
            changed: true,
            operatorId: OPERATOR,
          },
        ]
      : [],
  );
  // The database answered for another account than the one asked for.
  expect((await post(GRANT, { userId: ENGINEER })).status).toBe(503);
  await settle();
  expect(log).not.toHaveBeenCalled();
});

it("gives the holder the time of the grant", async () => {
  database();
  const response = await get(MINE);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    permission: "infrastructure",
    grantedAt: "2026-12-10T09:00:00.000Z",
  });
});

it("refuses an account without a grant in force as 403 (the database's ZD403)", async () => {
  database({ mine: coded("ZD403") });
  const response = await get(MINE);
  expect(response.status).toBe(403);
  expect(((await response.json()) as { error: string }).error).toBe("forbidden");
});

it.each([
  ["no cookie", {}, 401, "unauthorized"],
  ["a cross-site read", { cookie: COOKIE, "sec-fetch-site": "cross-site" }, 403, "forbidden"],
])("the holder's check refuses %s before the database", async (_, headers, status, error) => {
  database();
  const response = await get(MINE, headers);
  expect(response.status).toBe(status);
  expect(((await response.json()) as { error: string }).error).toBe(error);
  expect(answer).not.toHaveBeenCalled();
});

it.each([
  ["ZD401", 401, "unauthorized"],
  ["ZD404", 503, "unavailable"],
  ["XX000", 503, "unavailable"],
])("the holder's check answers the database's %s as %i", async (code, status, error) => {
  database({ mine: coded(code) });
  const response = await get(MINE);
  expect(response.status).toBe(status);
  expect(((await response.json()) as { error: string }).error).toBe(error);
});
