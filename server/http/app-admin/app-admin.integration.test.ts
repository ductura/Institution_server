import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";

import type { ActorTransaction, WithActor } from "../../database/index.ts";
import { ACTIONS, scopeOf } from "../../roles/index.ts";

import { createDatabases, createLayers, startServer, type Running } from "../index.ts";
import { createAppAdminRouteFor } from "./index.ts";

// APP-ADMIN-PRIJAVA. The database is a fake that answers app.my_app_admin() as
// the real one does: the account named in identity.app_admin with a row in
// force gets its time, any other account ZD403, no session ZD401. All ids and
// times are invented. The SQL side is the pgTAP test 350-app-admin-login.sql.
const PATH = "/api/v1/app-admin";
const ORIGIN = "https://ductura.example.invalid";
const ADMIN_TOKEN = "A".repeat(43);
const PLAIN_TOKEN = "P".repeat(43);
const SINCE = new Date("2026-12-12T08:00:00.000Z");

/** identity.app_admin as the owner writes it: token of the named account → time. */
const appAdminRows = new Map<string, Date>();
const statements: string[] = [];
const coded = (code: string) => Object.assign(new Error(code), { code });
const failure = vi.fn<() => Error | undefined>();

const withActor: WithActor = (token, work) =>
  work({
    query: async (text: string) => {
      statements.push(text);
      const refused = failure();
      if (refused !== undefined) throw refused;
      const since = token === null || token === undefined ? undefined : appAdminRows.get(token);
      if (since === undefined) throw coded("ZD403");
      return { rows: [{ since }] } as never;
    },
  } as ActorTransaction);

let server: Running;

beforeAll(async () => {
  server = await startServer({
    host: "127.0.0.1",
    port: 0,
    layers: createLayers({ expectedOrigin: ORIGIN }),
    databases: createDatabases(),
    routes: [createAppAdminRouteFor({ withActor })],
  });
});
afterAll(async () => {
  await server.close();
});
beforeEach(() => {
  appAdminRows.clear();
  statements.length = 0;
  failure.mockReset();
});

const cookie = (token: string) => ({ cookie: `__Host-ductus_session=${token}` });
const get = (headers: Record<string, string>, path = PATH) =>
  fetch(`http://127.0.0.1:${server.port}${path}`, { headers });
const errorOf = async (response: Response) => ((await response.json()) as { error: string }).error;

it("refuses a request without a session as 401 before the database", async () => {
  const response = await get({});
  expect(response.status).toBe(401);
  expect(await errorOf(response)).toBe("unauthorized");
  expect(statements).toEqual([]);
});

it("refuses an ordinary account as 403 (the database's ZD403)", async () => {
  appAdminRows.set(ADMIN_TOKEN, SINCE);
  const response = await get(cookie(PLAIN_TOKEN));
  expect(response.status).toBe(403);
  expect(await errorOf(response)).toBe("forbidden");
  expect(statements).toEqual(["SELECT since FROM app.my_app_admin()"]);
});

it("answers the application administrator with kind, since and the rights of table v2", async () => {
  appAdminRows.set(ADMIN_TOKEN, SINCE);
  const response = await get(cookie(ADMIN_TOKEN));
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  const body = (await response.json()) as {
    kind: string;
    since: string;
    rights: { action: string; scope: string }[];
  };
  expect(body.kind).toBe("app_admin");
  expect(body.since).toBe("2026-12-12T08:00:00.000Z");
  const expected = ACTIONS.filter((action) => scopeOf("app_admin", action) !== "none").map(
    (action) => ({ action, scope: scopeOf("app_admin", action) }),
  );
  expect(body.rights).toEqual(expected);
  expect(body.rights).toContainEqual({ action: "change_system_settings", scope: "all" });
});

it("refuses the same account as 403 once its row is revoked", async () => {
  appAdminRows.set(ADMIN_TOKEN, SINCE);
  expect((await get(cookie(ADMIN_TOKEN))).status).toBe(200);
  appAdminRows.delete(ADMIN_TOKEN);
  expect((await get(cookie(ADMIN_TOKEN))).status).toBe(403);
});

it.each([
  ["a cross-site read", { "sec-fetch-site": "cross-site" }, PATH, 403, "forbidden"],
  ["a query", {}, `${PATH}?x=1`, 422, "invalid_input"],
])("refuses %s before the database", async (_, extra, path, status, error) => {
  appAdminRows.set(ADMIN_TOKEN, SINCE);
  const response = await get({ ...cookie(ADMIN_TOKEN), ...extra }, path);
  expect(response.status).toBe(status);
  expect(await errorOf(response)).toBe(error);
  expect(statements).toEqual([]);
});

it.each([
  ["ZD401", 401, "unauthorized"],
  ["ZD404", 503, "unavailable"],
  ["XX000", 503, "unavailable"],
])("answers the database's %s as %i", async (code, status, error) => {
  failure.mockReturnValue(coded(code));
  const response = await get(cookie(ADMIN_TOKEN));
  expect(response.status).toBe(status);
  expect(await errorOf(response)).toBe(error);
});

it("answers 503 when the database answers outside its class", async () => {
  const wrong: WithActor = (_token, work) =>
    work({ query: async () => ({ rows: [] }) } as unknown as ActorTransaction);
  const other = await startServer({
    host: "127.0.0.1",
    port: 0,
    layers: createLayers({ expectedOrigin: ORIGIN }),
    databases: createDatabases(),
    routes: [createAppAdminRouteFor({ withActor: wrong })],
  });
  try {
    const response = await fetch(`http://127.0.0.1:${other.port}${PATH}`, {
      headers: cookie(ADMIN_TOKEN),
    });
    expect(response.status).toBe(503);
  } finally {
    await other.close();
  }
});
