// GET /api/v1/me/upcoming-deadlines (FUN-ROKOVI-LJUSKA-SRV) on a real server
// with the real pipeline, over a fake port: the vectors as they are, the
// query refused unless it is nothing or one limit=1..5, and the read itself
// over a fake withActor: exactly one SQL statement with the limit, every row
// checked whole. All values are invented.
import { readFileSync } from "node:fs";
import { request as httpRequest } from "node:http";

import { Value } from "@sinclair/typebox/value";
import { afterEach, describe, expect, it } from "vitest";

import { UpcomingDeadlinesBody } from "../contracts/index.ts";
import type { WithActor } from "../database/index.ts";

import { createDatabases } from "./databases.ts";
import { createLayers } from "./pipeline.ts";
import { type Running, startServer } from "./start.ts";
import {
  createUpcomingDeadlinesReader,
  createUpcomingDeadlinesRoute,
  limitOf,
  UPCOMING_DEADLINES_SQL,
  type UpcomingDeadlinesRead,
} from "./upcoming-deadlines.ts";

type Vector = {
  name: string;
  request: { query?: Record<string, string>; headers?: Record<string, string> };
  response: { status: number; body: Record<string, unknown> };
};
const VECTORS = (
  JSON.parse(
    readFileSync(
      new URL("../contracts/vectors/profile.upcoming-deadlines.get.json", import.meta.url),
      "utf8",
    ),
  ) as { vectors: Vector[] }
).vectors;
const vector = (name: string) => VECTORS.find((v) => v.name === name)!;
const HEADERS = vector("empty").request.headers!;
const PATH = "/api/v1/me/upcoming-deadlines";

let server: Running | undefined;
const reads: [string, number][] = [];

async function start(answer: () => Promise<UpcomingDeadlinesRead>) {
  server = await startServer({
    host: "127.0.0.1",
    port: 0,
    layers: createLayers({ expectedOrigin: "https://ductura.example.invalid" }),
    databases: createDatabases(),
    routes: [
      createUpcomingDeadlinesRoute(async (token, limit) => {
        reads.push([token, limit]);
        return answer();
      }),
    ],
  });
}
afterEach(async () => {
  reads.length = 0;
  await server?.close();
  server = undefined;
});

function get(path: string, headers: Record<string, string> = {}) {
  return new Promise<{ status: number; body: Record<string, unknown> }>((resolve, reject) => {
    const req = httpRequest({ host: "127.0.0.1", port: server!.port, path, headers }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => (text += chunk));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: JSON.parse(text) }));
    });
    req.on("error", reject);
    req.end();
  });
}
const withoutRequestId = (body: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(body).filter(([k]) => k !== "requestId"));
const pathOf = (v: Vector) =>
  v.request.query === undefined ? PATH : `${PATH}?${new URLSearchParams(v.request.query)}`;

describe("GET /api/v1/me/upcoming-deadlines", () => {
  it.each(["student-and-teacher", "default-limit", "empty"])(
    "answers the success vector %s with the items of the read",
    async (name) => {
      const v = vector(name);
      const items = v.response.body.items as never;
      await start(async () => ({ status: "ok", items }));
      expect(await get(pathOf(v), v.request.headers)).toEqual({
        status: 200,
        body: v.response.body,
      });
      expect(Value.Check(UpcomingDeadlinesBody, v.response.body)).toBe(true);
      expect(reads).toEqual([[HEADERS.cookie!.split("=")[1], Number(v.request.query?.limit ?? 3)]]);
    },
  );

  it.each([
    ["unauthorized", async (): Promise<UpcomingDeadlinesRead> => ({ status: "ok", items: [] })],
    ["cross-site", async (): Promise<UpcomingDeadlinesRead> => ({ status: "ok", items: [] })],
    [
      "limit-out-of-range",
      async (): Promise<UpcomingDeadlinesRead> => ({ status: "ok", items: [] }),
    ],
    ["unavailable", async (): Promise<UpcomingDeadlinesRead> => ({ status: "unavailable" })],
  ] as const)("answers the error vector %s", async (name, answer) => {
    const v = vector(name);
    await start(answer);
    const got = await get(pathOf(v), v.request.headers);
    expect(got.status).toBe(v.response.status);
    expect(withoutRequestId(got.body)).toEqual(withoutRequestId(v.response.body));
    // Refused at the edge: the read is never made.
    if (name !== "unavailable") expect(reads).toEqual([]);
  });

  it("is 401 when the session the cookie names is no longer live, and 503 when the read throws", async () => {
    await start(async () => ({ status: "unauthenticated" }));
    expect((await get(PATH, HEADERS)).status).toBe(401);
    await server!.close();
    await start(async () => {
      throw new Error("izmišljeni kvar");
    });
    expect((await get(PATH, HEADERS)).status).toBe(503);
  });

  it.each([
    "limit=0",
    "limit=6",
    "limit=",
    "limit=2.0",
    "limit=%202",
    "limit=abc",
    "limit=1&limit=2",
    "limit=2&other=1",
    "other=1",
  ])("refuses the query %s with 422 before any read", async (query) => {
    await start(async () => ({ status: "ok", items: [] }));
    const got = await get(`${PATH}?${query}`, HEADERS);
    expect(got.status).toBe(422);
    expect(got.body.code).toBe("invalid_input");
    expect(reads).toEqual([]);
  });

  it("takes every limit from 1 to 5", async () => {
    await start(async () => ({ status: "ok", items: [] }));
    for (const limit of [1, 2, 3, 4, 5]) {
      expect((await get(`${PATH}?limit=${limit}`, HEADERS)).status).toBe(200);
    }
    expect(reads.map(([, limit]) => limit)).toEqual([1, 2, 3, 4, 5]);
  });
});

describe("limitOf", () => {
  it("is the default without a query and null for anything but one limit=1..5", () => {
    expect(limitOf({ url: PATH })).toBe(3);
    expect(limitOf({ url: `${PATH}?limit=5` })).toBe(5);
    expect(limitOf({ url: `${PATH}?limit=05` })).toBeNull();
    expect(limitOf({ url: `${PATH}?LIMIT=2` })).toBeNull();
  });
});

const ROW = {
  kind: "submission",
  assignmentId: "00000000-0000-4000-8000-0000000019a2",
  courseId: "00000000-0000-4000-8000-0000000019c2",
  courseName: "Izmišljeni kolegij B",
  title: "Izmišljeni seminar o rijekama",
  dueAt: new Date("2027-03-12T22:59:00.000Z"),
  extended: false,
  pendingCount: null,
};
const REVIEW = {
  ...ROW,
  kind: "review",
  assignmentId: "00000000-0000-4000-8000-0000000019a1",
  pendingCount: 2,
};

/** A fake withActor that answers rows (or throws) and records every statement. */
function fakeWithActor(rows: () => Record<string, unknown>[]) {
  const statements: { token: unknown; sql: string; args: readonly unknown[] }[] = [];
  const withActor: WithActor = async (token, run) =>
    run({
      async query<Row>(sql: string, args: readonly unknown[] = []) {
        statements.push({ token, sql, args });
        const answer = rows() as Row[];
        return { rows: answer, rowCount: answer.length };
      },
    });
  return { withActor, statements };
}

describe("createUpcomingDeadlinesReader", () => {
  it("makes exactly one SQL statement, with the limit, whatever the number of rows", async () => {
    const { withActor, statements } = fakeWithActor(() => [
      REVIEW,
      ROW,
      { ...ROW, courseId: null, courseName: null },
    ]);
    const read = await createUpcomingDeadlinesReader(withActor)("izmisljeni-token", 3);
    expect(statements).toEqual([
      { token: "izmisljeni-token", sql: UPCOMING_DEADLINES_SQL, args: [3] },
    ]);
    expect(read).toEqual({
      status: "ok",
      items: [
        {
          kind: "review",
          assignmentId: REVIEW.assignmentId,
          courseId: ROW.courseId,
          courseName: ROW.courseName,
          title: ROW.title,
          dueAt: "2027-03-12T22:59:00.000Z",
          pendingCount: 2,
        },
        {
          kind: "submission",
          assignmentId: ROW.assignmentId,
          courseId: ROW.courseId,
          courseName: ROW.courseName,
          title: ROW.title,
          dueAt: "2027-03-12T22:59:00.000Z",
          extended: false,
        },
        expect.objectContaining({ kind: "submission", courseId: null, courseName: null }),
      ],
    });
    expect(Value.Check(UpcomingDeadlinesBody, { items: (read as { items: unknown }).items })).toBe(
      true,
    );
  });

  it.each([
    ["an unknown kind", { ...ROW, kind: "grade" }],
    ["a malformed assignment id", { ...ROW, assignmentId: "nije-uuid" }],
    ["an empty title", { ...ROW, title: "" }],
    ["a due time that is no date", { ...ROW, dueAt: "2027-03-12" }],
    ["a course id without a name", { ...ROW, courseName: null }],
    ["a submission with a pending count", { ...ROW, pendingCount: 1 }],
    ["a submission without extended", { ...ROW, extended: null }],
    ["a review with no work waiting", { ...REVIEW, pendingCount: 0 }],
    ["a review without a course", { ...REVIEW, courseId: null, courseName: null }],
    ["a review marked extended", { ...REVIEW, extended: true }],
  ])("makes the whole read unavailable for %s, never a partial list", async (_, bad) => {
    const { withActor } = fakeWithActor(() => [ROW, bad]);
    expect(await createUpcomingDeadlinesReader(withActor)("t", 5)).toEqual({
      status: "unavailable",
    });
  });

  it("is unavailable when the database returns more rows than the limit", async () => {
    const { withActor } = fakeWithActor(() => [ROW, ROW]);
    expect(await createUpcomingDeadlinesReader(withActor)("t", 1)).toEqual({
      status: "unavailable",
    });
  });

  it("is unauthenticated on ZD401 and unavailable on any other failure", async () => {
    const zd401 = Object.assign(new Error("not authenticated"), { code: "ZD401" });
    const fail = (thrown: unknown) =>
      createUpcomingDeadlinesReader(
        fakeWithActor(() => {
          throw thrown;
        }).withActor,
      )("t", 3);
    expect(await fail(zd401)).toEqual({ status: "unauthenticated" });
    expect(await fail(Object.assign(new Error("limit"), { code: "22023" }))).toEqual({
      status: "unavailable",
    });
  });
});
