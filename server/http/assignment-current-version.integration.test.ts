import { readFileSync } from "node:fs";

import { afterAll, beforeAll, expect, it, vi } from "vitest";

import type { WithActor } from "../database/index.ts";
import { SESSION_COOKIE_NAME } from "../session/index.ts";

import {
  createAssignmentCurrentVersionRouteFor,
  createDatabases,
  createLayers,
  createMentorshipAssignmentRouteFor,
  startServer,
} from "./index.ts";

const { vectors } = JSON.parse(
  readFileSync(
    new URL("../contracts/vectors/institution.assignment.get.json", import.meta.url),
    "utf8",
  ),
) as {
  vectors: {
    name: string;
    response: {
      body: { assignmentId: string; opensAt: string; dueAt: string; [field: string]: unknown };
    };
  }[];
};
const BODY = vectors.find(({ name }) => name === "current")!.response.body;
const ID = BODY.assignmentId;
const ROW = { ...BODY, opensAt: new Date(BODY.opensAt), dueAt: new Date(BODY.dueAt) };
// The groups come from their own statement (assignment_groups, F4 wave 2 #5).
const WITH_GROUPS = vectors.find(({ name }) => name === "current-with-setup")!.response.body;
const { groupIds: GROUP_IDS, ...GROUPS_ROW_BODY } = WITH_GROUPS as typeof WITH_GROUPS & {
  groupIds: string[];
};
const GROUPS_ROW = {
  ...GROUPS_ROW_BODY,
  opensAt: new Date(WITH_GROUPS.opensAt),
  dueAt: new Date(WITH_GROUPS.dueAt),
};
const GROUP_ROWS = GROUP_IDS.map((id) => ({ group_id: id, name: "Izmišljena grupa" }));
const TOKEN = "A".repeat(43);
// Any statement without its own answer reads no rows.
const query = vi.fn().mockResolvedValue({ rows: [], rowCount: 0 });
const withActor: WithActor = (token, run) => {
  expect(token).toBe(TOKEN);
  return run({ query });
};
let server: Awaited<ReturnType<typeof startServer>>;

beforeAll(async () => {
  server = await startServer({
    host: "127.0.0.1",
    port: 0,
    layers: createLayers({ expectedOrigin: "https://ductura.example.invalid" }),
    databases: createDatabases(),
    routes: [
      createAssignmentCurrentVersionRouteFor({ withActor }),
      createMentorshipAssignmentRouteFor({ withActor }),
    ],
  });
});
afterAll(async () => server?.close());

function get(id: string, headers: Record<string, string> = {}) {
  return fetch(`http://127.0.0.1:${server.port}/api/v1/institution/assignments/${id}`, {
    headers: { cookie: `${SESSION_COOKIE_NAME}=${TOKEN}`, ...headers },
  });
}

it("returns exactly the published response for the current assignment", async () => {
  query.mockClear();
  query.mockResolvedValueOnce({ rows: [ROW], rowCount: 1 });
  const response = await get(ID.toUpperCase(), { "sec-fetch-site": "same-origin" });
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.json()).toEqual(BODY);
  // The whole course: the groups are asked for and there are none.
  expect(query).toHaveBeenCalledTimes(2);
  expect(query).toHaveBeenNthCalledWith(1, expect.any(String), [ID]);
  expect(query).toHaveBeenNthCalledWith(
    2,
    expect.stringContaining("institution.assignment_groups($1::uuid)"),
    [ID],
  );
});

it("returns the groups of an assignment for groups", async () => {
  const id = WITH_GROUPS.assignmentId;
  query.mockResolvedValueOnce({ rows: [GROUPS_ROW], rowCount: 1 });
  query.mockResolvedValueOnce({ rows: GROUP_ROWS, rowCount: GROUP_ROWS.length });
  const response = await get(id);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual(WITH_GROUPS);
});
it.each([
  { name: "an unknown assignment", rows: [{ assignmentId: null }] },
  { name: "a mentorship's assignment", rows: [{ ...ROW, courseId: null }] },
])("does not ask for the groups of $name", async ({ rows }) => {
  query.mockClear();
  query.mockResolvedValueOnce({ rows, rowCount: rows.length });
  await get(ID);
  expect(query).toHaveBeenCalledTimes(1);
});

it.each([
  { name: "an upper-case id", groups: [{ group_id: GROUP_IDS[0]!.toUpperCase() }] },
  { name: "no id", groups: [{}] },
  {
    name: "more than 20",
    groups: Array.from({ length: 21 }, (_, i) => ({
      group_id: `5b6c7d8e-9f0a-4b1c-8d2e-3f4a5b6c7e${String(i).padStart(2, "0")}`,
    })),
  },
])("answers 503 for a group row with $name", async ({ groups }) => {
  query.mockResolvedValueOnce({ rows: [GROUPS_ROW], rowCount: 1 });
  query.mockResolvedValueOnce({ rows: groups, rowCount: groups.length });
  const response = await get(WITH_GROUPS.assignmentId);
  expect(response.status).toBe(503);
  expect(await response.json()).toMatchObject({ code: "unavailable" });
});

it.each<{ id: string; headers: Record<string, string>; status: number; code: string }>([
  { id: ID, headers: { cookie: "" }, status: 401, code: "unauthorized" },
  { id: ID, headers: { "sec-fetch-site": "cross-site" }, status: 403, code: "forbidden" },
  { id: ID, headers: { "sec-fetch-site": "same-site" }, status: 403, code: "forbidden" },
  { id: "%zz", headers: {}, status: 422, code: "invalid_input" },
  { id: "nije-uuid", headers: {}, status: 422, code: "invalid_input" },
])("answers $status for $id without querying", async ({ id, headers, status, code }) => {
  const calls = query.mock.calls.length;
  const response = await get(id, headers);
  expect(response.status).toBe(status);
  expect(await response.json()).toMatchObject({ code });
  expect(query).toHaveBeenCalledTimes(calls);
});

it.each([
  { rows: [], status: 401, code: "unauthorized" },
  { rows: [{ assignmentId: null }], status: 404, code: "not_found" },
  { rows: [ROW, ROW], status: 503, code: "unavailable" },
  { rows: [{ ...ROW, assignmentId: "other" }], status: 503, code: "unavailable" },
  { rows: [{ ...ROW, opensAt: null, dueAt: null }], status: 503, code: "unavailable" },
  { rows: [{ ...ROW, dueAt: new Date(NaN) }], status: 503, code: "unavailable" },
  { rows: [{ ...ROW, versionNo: 0 }], status: 503, code: "unavailable" },
  { rows: [{ ...ROW, internal: "unexpected" }], status: 503, code: "unavailable" },
])("answers $status for the reader outcome", async ({ rows, status, code }) => {
  query.mockResolvedValueOnce({ rows, rowCount: rows.length });
  const response = await get(ID);
  expect(response.status).toBe(status);
  expect(await response.json()).toMatchObject({ code });
});

// ARH-S9a: the same handler for a mentorship's assignment, without a course and groups.
const MENTORSHIP_BODY: Partial<typeof BODY> = { ...BODY };
delete MENTORSHIP_BODY.courseId;
const MENTORSHIP_ROW = { ...ROW, courseId: null };

function getMentorship(id: string, headers: Record<string, string> = {}) {
  return fetch(`http://127.0.0.1:${server.port}/api/v1/mentorship-assignments/${id}`, {
    headers: { cookie: `${SESSION_COOKIE_NAME}=${TOKEN}`, ...headers },
  });
}

it("returns a mentorship's assignment without a course, in one query", async () => {
  query.mockClear();
  query.mockResolvedValueOnce({ rows: [MENTORSHIP_ROW], rowCount: 1 });
  const response = await getMentorship(ID.toUpperCase());
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.json()).toEqual(MENTORSHIP_BODY);
  expect(query).toHaveBeenCalledTimes(1);
  expect(query).toHaveBeenCalledWith(expect.stringContaining("a.mentorship_id IS NOT NULL"), [ID]);
});

it.each([
  { name: "no session", rows: [], status: 401, code: "unauthorized" },
  { name: "no assignment", rows: [{ assignmentId: null }], status: 404, code: "not_found" },
  { name: "a row with a course", rows: [ROW], status: 503, code: "unavailable" },
  {
    name: "another id",
    rows: [{ ...MENTORSHIP_ROW, assignmentId: "a04d5e6f-7081-4c93-9da4-e5f607182999" }],
    status: 503,
    code: "unavailable",
  },
  {
    name: "content outside the contract",
    rows: [{ ...MENTORSHIP_ROW, versionNo: 0 }],
    status: 503,
    code: "unavailable",
  },
])("answers $status for a mentorship's assignment: $name", async ({ rows, status, code }) => {
  query.mockResolvedValueOnce({ rows, rowCount: rows.length });
  const response = await getMentorship(ID);
  expect(response.status).toBe(status);
  expect(await response.json()).toMatchObject({ code });
});

it.each<{ id: string; headers: Record<string, string>; status: number }>([
  { id: ID, headers: { "sec-fetch-site": "cross-site" }, status: 403 },
  { id: ID, headers: { cookie: "" }, status: 401 },
  { id: "nije-uuid", headers: {}, status: 422 },
])(
  "refuses a mentorship read with $status before the database",
  async ({ id, headers, status }) => {
    query.mockClear();
    expect((await getMentorship(id, headers)).status).toBe(status);
    expect(query).not.toHaveBeenCalled();
  },
);
