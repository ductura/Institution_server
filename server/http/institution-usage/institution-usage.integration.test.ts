import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";

import { InstitutionUsage } from "../../contracts/index.ts";
import type { ActorTransaction, WithActor } from "../../database/index.ts";

import { createDatabases, createLayers, startServer, type Running } from "../index.ts";
import { createInstitutionUsageRouteFor } from "./index.ts";

const SLUG = "demo-fakultet";
const PATH = `/api/v1/ops/institutions/${SLUG}/usage`;
const TOKEN = "T".repeat(43);
const COOKIE = `__Host-ductus_session=${TOKEN}`;
const query = vi.fn();
const withActor: WithActor = (token, run) =>
  run({ query: query.bind(null, token) } as ActorTransaction);
let server: Running;
let closed: Running;
let unconfirmed: Running;

// Step 8 is the real one. `server` lists every account as an operator with a
// confirmed second factor; `closed` has no operator list (the default) and
// `unconfirmed` lists the account without a second factor.
async function start(layers: Parameters<typeof createLayers>[0]): Promise<Running> {
  return startServer({
    host: "127.0.0.1",
    port: 0,
    layers: createLayers(layers),
    databases: createDatabases(),
    routes: [createInstitutionUsageRouteFor({ withActor })],
  });
}

beforeAll(async () => {
  const expectedOrigin = "https://ductura.example.invalid";
  server = await start({
    expectedOrigin,
    operators: async () => "listed",
    secondFactor: async () => "confirmed",
  });
  closed = await start({ expectedOrigin });
  unconfirmed = await start({ expectedOrigin, operators: async () => "listed" });
});
afterAll(async () => {
  await Promise.all([server.close(), closed.close(), unconfirmed.close()]);
});
beforeEach(() => {
  query.mockReset();
});

function get(path = PATH, headers: Record<string, string> = { cookie: COOKIE }) {
  return fetch(`http://127.0.0.1:${server.port}${path}`, { headers });
}

const SEATS = [
  { role: "student", allowed: 200, occupied: 3 },
  { role: "teacher", allowed: 20, occupied: 2 },
  { role: "network_engineer", allowed: null, occupied: 1 },
  { role: "institution_admin", allowed: 2, occupied: 1 },
];
const USAGE = {
  asOf: "2026-12-09T23:00:00+00:00",
  month: "2026-12",
  seats: SEATS,
  providers: [{ provider: "izmisljeni-a", requests: 3, costMicro: 1200 }],
  refusedRequests: 1,
  databaseBytes: 52_428_800,
  objectBytes: null,
};

it("answers only the institution's totals, with no identifier", async () => {
  // A field the database might add later never reaches the answer.
  query.mockResolvedValue({
    rows: [{ usage: { ...USAGE, student_id: "izmisljeni-student" } }],
  });
  const response = await get();
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  const body: unknown = await response.json();
  expect(body).toEqual({
    month: "2026-12",
    asOf: "2026-12-09T23:00:00.000Z",
    seats: SEATS,
    assistant: {
      providers: [{ providerId: "izmisljeni-a", requests: 3, estimatedCostMicroEur: 1200 }],
      refusedRequests: 1,
    },
    storage: { serverDatabaseBytes: 52_428_800, objectBytes: null, objectSource: "not_available" },
  });
  expect(JSON.stringify(body)).not.toMatch(/izmisljeni-student|userId|studentId/u);
  // Without a month the database takes its current one; the slug as sent.
  expect(query).toHaveBeenCalledExactlyOnceWith(
    TOKEN,
    expect.stringContaining("app.institution_usage($1::text, $2::date)"),
    [SLUG, null],
  );
});

it("reads an earlier month without seats and storage", async () => {
  query.mockResolvedValue({
    rows: [
      {
        usage: {
          ...USAGE,
          month: "2026-10",
          asOf: "2026-10-31T23:00:00+00:00",
          seats: null,
          databaseBytes: null,
          providers: [],
        },
      },
    ],
  });
  const response = await get(`${PATH}?month=2026-10`);
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    month: "2026-10",
    seats: null,
    storage: { serverDatabaseBytes: null, objectBytes: null },
  });
  expect(query).toHaveBeenCalledWith(TOKEN, expect.any(String), [SLUG, "2026-10-01"]);
});

it("an unknown institution is 404", async () => {
  query.mockResolvedValue({ rows: [{ usage: null }] });
  const response = await get("/api/v1/ops/institutions/nema-je/usage");
  expect(response.status).toBe(404);
  expect(await response.json()).toMatchObject({ code: "not_found" });
  expect(query).toHaveBeenCalledWith(TOKEN, expect.any(String), ["nema-je", null]);
});

it.each(["A-veliko", "x", "a".repeat(33), "fak_a", "%C5%BE"])(
  "a malformed slug %s is 404 without the database",
  async (slug) => {
    expect((await get(`/api/v1/ops/institutions/${slug}/usage`)).status).toBe(404);
    expect(query).not.toHaveBeenCalled();
  },
);

it("maps ZD401 to 401 and ZD422 to 422", async () => {
  query.mockRejectedValueOnce(Object.assign(new Error("not authenticated"), { code: "ZD401" }));
  expect((await get()).status).toBe(401);
  // A month after the current one: the database's clock decides.
  query.mockRejectedValueOnce(Object.assign(new Error("invalid month"), { code: "ZD422" }));
  expect((await get(`${PATH}?month=2027-01`)).status).toBe(422);
  expect(query).toHaveBeenLastCalledWith(TOKEN, expect.any(String), [SLUG, "2027-01-01"]);
});

it.each([
  ["no rows", { rows: [] }],
  ["two rows", { rows: [{ usage: USAGE }, { usage: USAGE }] }],
  ["a negative total", { rows: [{ usage: { ...USAGE, refusedRequests: -1 } }] }],
  ["a malformed month", { rows: [{ usage: { ...USAGE, month: "2026-1" } }] }],
  ["object bytes", { rows: [{ usage: { ...USAGE, objectBytes: 1 } }] }],
])("refuses an invalid answer of the database: %s", async (_name, result) => {
  query.mockResolvedValue(result);
  expect((await get()).status).toBe(503);
});

it("refuses an answer for another month than the one asked", async () => {
  query.mockResolvedValue({ rows: [{ usage: { ...USAGE, month: "2026-11" } }] });
  expect((await get(`${PATH}?month=2026-12`)).status).toBe(503);
});

it.each([
  ["ZD401", 401],
  ["ZD403", 403],
  ["ZD422", 422],
] as const)("maps the database's %s to %i", async (code, status) => {
  query.mockRejectedValue(Object.assign(new Error("izmišljeno odbijanje"), { code }));
  const response = await get();
  expect(response.status).toBe(status);
  expect(query).toHaveBeenCalledTimes(1);
});

it("an account the database does not hold as an operator gets 403, even past step 8", async () => {
  query.mockRejectedValue(Object.assign(new Error("forbidden"), { code: "ZD403" }));
  const response = await get();
  expect(response.status).toBe(403);
  expect(await response.text()).not.toContain("seats");
});

it("a failing database is 503", async () => {
  query.mockRejectedValue(new Error("izmišljeni pad"));
  expect((await get()).status).toBe(503);
});

it.each([
  [PATH, {}, 401],
  [PATH, { cookie: COOKIE, "sec-fetch-site": "cross-site" }, 403],
  [`${PATH}?month=2026-13`, { cookie: COOKIE }, 422],
  [`${PATH}?month=1999-12`, { cookie: COOKIE }, 422],
  [`${PATH}?month=`, { cookie: COOKIE }, 422],
  [`${PATH}?month=2026-10&month=2026-11`, { cookie: COOKIE }, 422],
  [`${PATH}?studentId=izmisljeni`, { cookie: COOKIE }, 422],
] satisfies [string, Record<string, string>, number][])(
  "rejects an invalid request to %s",
  async (path, headers, status) => {
    expect((await get(path, headers)).status).toBe(status);
    expect(query).not.toHaveBeenCalled();
  },
);

it.each([
  ["no operator list", () => closed],
  ["no confirmed second factor", () => unconfirmed],
] as const)("only an operator reaches the usage: %s gets 403", async (_name, which) => {
  query.mockResolvedValue({ rows: [{ usage: USAGE }] });
  const response = await fetch(`http://127.0.0.1:${which().port}${PATH}`, {
    headers: { cookie: COOKIE },
  });
  expect(response.status).toBe(403);
  expect(query).not.toHaveBeenCalled();
});

it("the contract schema refuses a field per person and object bytes", async () => {
  const { Value } = await import("@sinclair/typebox/value");
  const { seats, storage } = InstitutionUsage.properties;
  expect(Value.Check(seats, [...SEATS.slice(0, 3), { ...SEATS[3], userIds: [] }])).toBe(false);
  expect(
    Value.Check(storage, {
      serverDatabaseBytes: null,
      objectBytes: 1,
      objectSource: "not_available",
    }),
  ).toBe(false);
  expect(InstitutionUsage.additionalProperties).toBe(false);
});
