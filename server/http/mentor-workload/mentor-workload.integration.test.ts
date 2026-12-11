import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";

import { InstitutionMentorWorkload } from "../../contracts/index.ts";
import type { ActorTransaction, WithActor } from "../../database/index.ts";

import { createDatabases, createLayers, startServer, type Running } from "../index.ts";
import { createMentorWorkloadRouteFor } from "./index.ts";

// SRV-MENTOR-OPTEREC: GET /api/v1/institution/mentor-workload over a fake
// database. Who reads and what counts is the database's (ZD401, ZD403,
// 341-mentor-workload.sql); here the mapping to the contract, the errors and
// the refusal of any answer outside the contract. Every name, id and number
// is invented.
const PATH = "/api/v1/institution/mentor-workload";
const TOKEN = "T".repeat(43);
const COOKIE = `__Host-ductus_session=${TOKEN}`;
const AS_OF = "2026-12-11T09:30:00.123456+00:00";
const query = vi.fn();
const withActor: WithActor = (token, run) =>
  run({ query: query.bind(null, token) } as ActorTransaction);
let server: Running;

beforeAll(async () => {
  server = await startServer({
    host: "127.0.0.1",
    port: 0,
    layers: createLayers({ expectedOrigin: "https://ductura.example.invalid" }),
    databases: createDatabases(),
    routes: [createMentorWorkloadRouteFor({ withActor })],
  });
});
afterAll(async () => server.close());
beforeEach(() => {
  query.mockReset();
});

function get(path = PATH, headers: Record<string, string> = { cookie: COOKIE }) {
  return fetch(`http://127.0.0.1:${server.port}${path}`, { headers });
}

const mentor = (over: Record<string, unknown> = {}) => ({
  asOf: AS_OF,
  mentorId: "00000000-0000-4000-8000-00000000a101",
  givenName: "Vesna",
  familyName: "Zorić",
  mentees: 3,
  awaitingReview: 2,
  ...over,
});
const answer = (mentors: unknown, asOf: unknown = AS_OF) => ({
  rows: [{ workload: { asOf, mentors } }],
});

it("answers the workload in the contract's shape and the database's order, with the token of the cookie", async () => {
  query.mockResolvedValue(
    answer([
      mentor({
        mentorId: "00000000-0000-4000-8000-00000000a102",
        givenName: "Marko",
        familyName: "Anić",
        mentees: 0,
        awaitingReview: 0,
      }),
      mentor(),
      mentor({
        mentorId: "00000000-0000-4000-8000-00000000a109",
        givenName: null,
        familyName: null,
        mentees: 1,
        awaitingReview: 1,
      }),
    ]),
  );
  const response = await get();
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  const body = (await response.json()) as InstitutionMentorWorkload;
  expect(body).toEqual({
    asOf: "2026-12-11T09:30:00.123Z",
    mentors: [
      {
        mentorId: "00000000-0000-4000-8000-00000000a102",
        name: { givenName: "Marko", familyName: "Anić" },
        mentees: 0,
        awaitingReview: 0,
      },
      {
        mentorId: "00000000-0000-4000-8000-00000000a101",
        name: { givenName: "Vesna", familyName: "Zorić" },
        mentees: 3,
        awaitingReview: 2,
      },
      {
        mentorId: "00000000-0000-4000-8000-00000000a109",
        name: null,
        mentees: 1,
        awaitingReview: 1,
      },
    ],
  });
  expect(query).toHaveBeenCalledTimes(1);
  expect(query.mock.calls[0]![0]).toBe(TOKEN);
  expect(query.mock.calls[0]![1]).toContain("app.institution_mentor_workload()");
  expect(query.mock.calls[0]![1]).toContain("WITH ORDINALITY");
});

it("answers an empty list for an institution without mentors", async () => {
  query.mockResolvedValue(answer(null));
  const response = await get();
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ asOf: "2026-12-11T09:30:00.123Z", mentors: [] });
});

it("maps the database's refusals: no session 401, not an administrator 403", async () => {
  query.mockRejectedValueOnce(Object.assign(new Error("not authenticated"), { code: "ZD401" }));
  expect((await get()).status).toBe(401);
  query.mockRejectedValueOnce(Object.assign(new Error("forbidden"), { code: "ZD403" }));
  expect((await get()).status).toBe(403);
});

it("refuses without a cookie, cross-site and with any query, before the database", async () => {
  expect((await get(PATH, {})).status).toBe(401);
  expect((await get(PATH, { cookie: COOKIE, "sec-fetch-site": "cross-site" })).status).toBe(403);
  expect((await get(`${PATH}?katedra=politologija`)).status).toBe(422);
  expect(query).not.toHaveBeenCalled();
});

it.each([
  [
    "a student's id in a row",
    () => answer([mentor({ studentId: "00000000-0000-4000-8000-00000000a104" })]),
  ],
  ["a negative count", () => answer([mentor({ mentees: -1 })])],
  ["a waiting work without a mentee", () => answer([mentor({ mentees: 0 })])],
  ["half a name", () => answer([mentor({ givenName: null })])],
  ["a mentor twice", () => answer([mentor(), mentor()])],
  ["two instants", () => answer([mentor({ asOf: "2026-12-11T09:31:00+00:00" })])],
  ["no instant", () => answer([mentor()], null)],
  ["no row", () => ({ rows: [] })],
  ["two rows", () => ({ rows: [answer(null).rows[0], answer(null).rows[0]] })],
])("answers 503 for an answer outside the contract: %s", async (_name, rows) => {
  query.mockResolvedValue(rows());
  expect((await get()).status).toBe(503);
});

it("answers 503 when the database fails", async () => {
  query.mockRejectedValue(new Error("connection refused"));
  expect((await get()).status).toBe(503);
});
