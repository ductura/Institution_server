// GET /api/v1/me/upcoming-deadlines (FUN-ROKOVI-LJUSKA-SRV) on a real server
// with the real pipeline, over a fake port: the vectors as they are, the
// query refused unless it is nothing or one limit=1..5, before any read. The
// read itself is tested in server/database/upcoming-deadlines.test.ts. All
// values are invented.
import { readFileSync } from "node:fs";
import { request as httpRequest } from "node:http";

import { Value } from "@sinclair/typebox/value";
import { afterEach, describe, expect, it } from "vitest";

import { UpcomingDeadlinesBody } from "../contracts/index.ts";
import type { UpcomingDeadlinesRead } from "../database/index.ts";

import { createDatabases } from "./databases.ts";
import { createLayers } from "./pipeline.ts";
import { type Running, startServer } from "./start.ts";
import { createUpcomingDeadlinesRoute, limitOf } from "./upcoming-deadlines.ts";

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
