import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";

import type { ActorTransaction, WithActor } from "../../database/index.ts";

import { createDatabases, createLayers, startServer, type Running } from "../index.ts";
import { createCourseAggregateRouteFor } from "./index.ts";

const ID = "00000000-0000-4000-8000-0000000000a1";
const PATH = `/api/v1/courses/${ID}/aggregate`;
const TOKEN = "T".repeat(43);
const COOKIE = `__Host-ductus_session=${TOKEN}`;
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
    routes: [createCourseAggregateRouteFor({ withActor })],
  });
});
afterAll(async () => server.close());
beforeEach(() => {
  query.mockReset();
});

// The reader runs the aggregate query, then (for an available course) the insights query.
const insightsSql = (sql: unknown) => String(sql).includes("read_work_milestone_states");
function mockCourse(main: unknown, insights: unknown[] = []) {
  query.mockImplementation(async (_token: string, sql: string) => ({
    rows: insightsSql(sql) ? insights : [main],
  }));
}
const EMPTY_INSIGHTS = { milestones: [], timeDistribution: { status: "suppressed" } };

function get(path = PATH, headers: Record<string, string> = { cookie: COOKIE }) {
  return fetch(`http://127.0.0.1:${server.port}${path}`, { headers });
}

it.each([
  [0, 0, 0, true],
  [1, 0, 0, true],
  [2, 0, 0, true],
  [3, 0, 0, true],
  [4, 0, 0, true],
  [5, 0, 0, false],
  [0, 5, 0, false],
  [0, 0, 5, false],
  [4, 5, 5, true], // cohort minus started
  [5, 4, 5, true], // started minus submitted
  [5, 5, 4, true], // submitted alone
  [0, 1, 5, true], // started minus submitted, with empty not-started stage
  [5, 5, 5, false],
] as const)(
  "protects the partition (%i, %i, %i)",
  async (notStarted, inProgress, submitted, hidden) => {
    mockCourse({
      status: "ok",
      covered: true,
      notStarted,
      inProgress,
      submitted,
      studentId: "izmisljeni-student",
      name: "Izmišljeno ime",
    });
    const response = await get();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual(
      hidden
        ? { status: "suppressed" }
        : {
            status: "available",
            started: inProgress + submitted,
            submitted,
            stages: { notStarted, inProgress, submitted },
            insights: EMPTY_INSIGHTS,
          },
    );
    expect(query).toHaveBeenCalledWith(TOKEN, expect.any(String), [ID]);
    expect(query.mock.calls.filter(([, sql]) => insightsSql(sql))).toHaveLength(1);
  },
);

it("suppresses an incomplete course snapshot", async () => {
  query.mockResolvedValue({
    rows: [{ status: "ok", covered: false, notStarted: 8, inProgress: 6, submitted: 5 }],
  });
  expect(await (await get()).json()).toEqual({ status: "suppressed" });
});

it("decodes the course id once and passes a normalized UUID", async () => {
  query.mockResolvedValue({ rows: [{ status: "not_found" }] });
  const encoded = `%30${ID.toUpperCase().slice(1)}`;
  expect((await get(PATH.replace(ID, encoded))).status).toBe(404);
  expect(query).toHaveBeenCalledExactlyOnceWith(TOKEN, expect.any(String), [ID]);
});

it.each([
  ["unauthenticated", 401],
  ["not_found", 404],
])("maps the database decision %s", async (status, code) => {
  query.mockResolvedValue({ rows: [{ status }] });
  expect((await get()).status).toBe(code);
});

it.each(["bad-id", "%ZZ", "%2F", "%2530", `${ID}%0A`])("rejects malformed id %s", async (id) => {
  expect((await get(PATH.replace(ID, id))).status).toBe(404);
  expect(query).not.toHaveBeenCalled();
});

it.each([
  [PATH, {}, 401],
  [PATH, { cookie: COOKIE, "sec-fetch-site": "cross-site" }, 403],
  [`${PATH}?groupId=demo`, { cookie: COOKIE }, 422],
] satisfies [string, Record<string, string>, number][])(
  "rejects an invalid request to %s",
  async (path, headers, status) => {
    expect((await get(path, headers)).status).toBe(status);
    expect(query).not.toHaveBeenCalled();
  },
);

const row = (over: Record<string, unknown>) => ({
  assignmentId: "00000000-0000-4000-8000-0000000000c1",
  id: "00000000-0000-4000-8000-0000000000b1",
  position: 1,
  title: "Izmišljena kontrolna točka",
  students: 10,
  onTime: 5,
  late: 5,
  notSubmitted: 0,
  revised: 5,
  earlier: 2,
  lastTwoDays: 3,
  afterDue: 5,
  ...over,
});
const OK = { status: "ok", covered: true, notStarted: 0, inProgress: 5, submitted: 5 };

const refused = () => Object.assign(new Error("outside scope"), { code: "ZD404" });

it("rechecks the course after a milestone refusal without publishing stale counts", async () => {
  query
    .mockResolvedValueOnce({ rows: [OK] })
    .mockRejectedValueOnce(refused())
    .mockResolvedValueOnce({ rows: [{ ...OK, inProgress: 10 }] });
  const result = await get();
  expect(result.status).toBe(200);
  expect(await result.json()).toMatchObject({
    stages: { notStarted: 0, inProgress: 10, submitted: 5 },
    insights: EMPTY_INSIGHTS,
  });
  expect(query.mock.calls.map(([, sql]) => insightsSql(sql))).toEqual([false, true, false]);
  for (const [token, , args] of query.mock.calls) {
    expect([token, args]).toEqual([TOKEN, [ID]]);
  }
});

it("respects lost course access when recovering from a milestone refusal", async () => {
  query
    .mockResolvedValueOnce({ rows: [OK] })
    .mockRejectedValueOnce(refused())
    .mockResolvedValueOnce({ rows: [{ status: "not_found" }] });
  expect((await get()).status).toBe(404);
});

it("does not recover from a course error or an unrelated milestone error", async () => {
  query.mockRejectedValueOnce(refused());
  expect((await get()).status).toBe(503);
  query.mockResolvedValueOnce({ rows: [OK] }).mockRejectedValueOnce(new Error("offline"));
  expect((await get()).status).toBe(503);
  expect(query).toHaveBeenCalledTimes(3);
});

it("publishes milestone sums and the time distribution without any student field", async () => {
  mockCourse(OK, [
    row({ earlier: 5, lastTwoDays: 0 }),
    row({ position: 2, earlier: 5, lastTwoDays: 0 }),
  ]);
  const body = (await (await get()).json()) as { insights: unknown };
  expect(body.insights).toEqual({
    milestones: [1, 2].map((position) => ({
      assignmentId: "00000000-0000-4000-8000-0000000000c1",
      position,
      title: "Izmišljena kontrolna točka",
      timing: { status: "available", onTime: 5, late: 5, notSubmitted: 0 },
      revision: { status: "available", students: 5, ofStudents: 10 },
    })),
    timeDistribution: { status: "available", earlier: 10, lastTwoDays: 0, afterDue: 10 },
  });
});

it("suppresses a milestone block with a small nonempty cell and keeps it out of the total", async () => {
  mockCourse(OK, [
    row({ onTime: 7, late: 3, revised: 2, earlier: 5, lastTwoDays: 2, afterDue: 3 }),
    row({ position: 2, earlier: 5, lastTwoDays: 0 }),
  ]);
  const { insights } = (await (await get()).json()) as {
    insights: { milestones: { timing: unknown; revision: unknown }[]; timeDistribution: unknown };
  };
  expect(insights.milestones[0]!.timing).toEqual({ status: "suppressed" });
  expect(insights.milestones[0]!.revision).toEqual({ status: "suppressed" });
  expect(insights.timeDistribution).toEqual({
    status: "available",
    earlier: 5,
    lastTwoDays: 0,
    afterDue: 5,
  });
});

it("hides a milestone whose cohort differs from the course by one to four students", async () => {
  mockCourse(OK, [row({ students: 8, onTime: 8, late: 0, notSubmitted: 0, revised: 0 })]);
  const { insights } = (await (await get()).json()) as {
    insights: { milestones: { timing: unknown; revision: unknown }[] };
  };
  expect(insights.milestones[0]).toMatchObject({
    timing: { status: "suppressed" },
    revision: { status: "suppressed" },
  });
});

it("keeps the basic counts when the milestone reader leaves no insights", async () => {
  mockCourse(OK, []);
  const response = await get();
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ status: "available", insights: EMPTY_INSIGHTS });
});

it("hides a milestone whose cohort is a small step below the started count", async () => {
  // Started 15 of 20; the only milestone covers 13: two students started elsewhere.
  mockCourse({ status: "ok", covered: true, notStarted: 5, inProgress: 5, submitted: 10 }, [
    row({ students: 13, onTime: 13, late: 0, notSubmitted: 0, revised: 0 }),
  ]);
  const { insights } = (await (await get()).json()) as {
    insights: { milestones: { timing: unknown }[] };
  };
  expect(insights.milestones[0]!.timing).toEqual({ status: "suppressed" });
});

it("hides revisions that would leave one to four submitted students without one", async () => {
  mockCourse({ status: "ok", covered: true, notStarted: 0, inProgress: 15, submitted: 0 }, [
    row({
      students: 15,
      onTime: 5,
      late: 5,
      notSubmitted: 5,
      revised: 7,
      earlier: 0,
      lastTwoDays: 5,
      afterDue: 5,
    }),
  ]);
  const { insights } = (await (await get()).json()) as {
    insights: { milestones: { timing: unknown; revision: unknown }[] };
  };
  expect(insights.milestones[0]).toMatchObject({
    timing: { status: "available", onTime: 5, late: 5, notSubmitted: 5 },
    revision: { status: "suppressed" }, // 10 submitted, 7 revised: 3 without
  });
});
