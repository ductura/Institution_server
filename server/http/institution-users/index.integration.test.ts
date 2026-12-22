import { Value } from "@sinclair/typebox/value";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";

import { institutionUsersGet } from "../../contracts/index.ts";
import type { ActorTransaction, WithActor } from "../../database/index.ts";

import { createDatabases, createLayers, startServer, type Running } from "../index.ts";
import { createInstitutionUsersRoutesFor } from "./index.ts";

// ADM-KOR-1-SRV: GET /api/v1/institution/users over the real HTTP stack, with
// the database answer stubbed. Who is an administrator, which institution is
// read and who is in it are the database's (pgTAP 433); here ZD401 and ZD403
// must become 401 and 403, the query must be checked before the database is
// asked, and only a success may be recorded. Every name is invented.
const USERS = "/api/v1/institution/users";
const TOKEN = "A".repeat(43);
const COOKIE = `__Host-ductus_session=${TOKEN}`;
const FAK_A = "00000000-0000-4000-8000-00000000000a";
const IVA = "00000000-0000-4000-8000-0000000000a1";
const VESNA = "00000000-0000-4000-8000-0000000000a2";

const list = vi.fn();
const record = vi.fn(() => ({ ok: true as const, value: {} as never }));
const withActor: WithActor = (token, run) =>
  run({
    query: (text: string, values?: readonly unknown[]) =>
      text.includes("app.current_actor()")
        ? Promise.resolve({ rows: [{ userId: IVA, institutionId: FAK_A }] })
        : list(token, values),
  } as ActorTransaction);
let server: Running;

beforeAll(async () => {
  server = await startServer({
    host: "127.0.0.1",
    port: 0,
    layers: createLayers({ expectedOrigin: "https://ductura.example.invalid" }),
    databases: createDatabases(),
    routes: createInstitutionUsersRoutesFor({ withActor }, { record }),
  });
});
afterAll(async () => server.close());
beforeEach(() => {
  list.mockReset();
  record.mockClear();
});

function get(search = "", headers: Record<string, string> = { cookie: COOKIE }) {
  return fetch(`http://127.0.0.1:${server.port}${USERS}${search}`, { headers });
}

const ROWS = [
  {
    total: 102,
    userId: IVA,
    givenName: "Iva",
    familyName: "Upravić",
    roles: ["admin", "teacher"],
    state: "active",
  },
  { total: 102, userId: VESNA, givenName: null, familyName: null, roles: [], state: "left" },
];
const dbError = (code: string) => Object.assign(new Error(code), { code });

it("answers the page of the contract and records the read once", async () => {
  list.mockResolvedValue({ rows: ROWS });
  const response = await get();
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  const body: unknown = await response.json();
  expect(Value.Check(institutionUsersGet.responses[0]!.body!, body)).toBe(true);
  // The last sign-in is null for everybody (DAN-581); nothing else is there.
  expect(body).toEqual({
    users: [
      {
        personId: IVA,
        name: { givenName: "Iva", familyName: "Upravić" },
        roles: ["admin", "teacher"],
        state: "active",
        lastSignInAt: null,
      },
      { personId: VESNA, name: null, roles: [], state: "left", lastSignInAt: null },
    ],
    page: 1,
    total: 102,
  });
  expect(list).toHaveBeenCalledWith(TOKEN, [1, null, null]);
  expect(record).toHaveBeenCalledTimes(1);
  expect(record).toHaveBeenCalledWith(
    expect.objectContaining({
      actorKind: "account",
      actorId: IVA,
      actorRole: "institution_admin",
      action: "log_read",
      subjectKind: "institution",
      subjectId: FAK_A,
    }),
  );
  // The record names nobody from the page.
  expect(JSON.stringify(record.mock.calls)).not.toContain(VESNA);
});

it("passes the page and the filters on, and answers a page past the end with the total", async () => {
  list.mockResolvedValue({
    rows: [{ total: 7, userId: null, givenName: null, familyName: null, roles: null, state: null }],
  });
  const response = await get("?page=4&role=teacher&state=active");
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ users: [], page: 4, total: 7 });
  expect(list).toHaveBeenCalledWith(TOKEN, [4, "teacher", "active"]);
});

it("refuses without a session, across sites and to an account that is no administrator", async () => {
  expect((await get("", {})).status).toBe(401);
  expect((await get("", { cookie: COOKIE, "sec-fetch-site": "cross-site" })).status).toBe(403);
  expect(list).not.toHaveBeenCalled();
  list.mockRejectedValue(dbError("ZD403"));
  expect((await get()).status).toBe(403);
  list.mockRejectedValue(dbError("ZD401"));
  expect((await get()).status).toBe(401);
  expect(record).not.toHaveBeenCalled();
});

it("refuses a query outside the contract before the database is asked", async () => {
  for (const search of [
    "?page=0",
    "?page=x",
    "?page=1&page=2",
    "?role=owner",
    "?state=closed",
    "?role=",
    "?institutionId=1",
    "?email=a",
  ]) {
    expect((await get(search)).status, search).toBe(422);
  }
  expect(list).not.toHaveBeenCalled();
  expect(record).not.toHaveBeenCalled();
});

it("is 503 for a row it cannot vouch for, never a shorter page", async () => {
  for (const bad of [
    { ...ROWS[1]!, roles: ["owner"] },
    { ...ROWS[1]!, userId: "not-a-uuid" },
    { ...ROWS[1]!, givenName: "Vesna" },
    { ...ROWS[1]!, state: "active" },
  ]) {
    list.mockResolvedValue({ rows: [ROWS[0]!, bad] });
    expect((await get()).status).toBe(503);
  }
  list.mockRejectedValue(new Error("connection lost"));
  expect((await get()).status).toBe(503);
  expect(record).not.toHaveBeenCalled();
});
