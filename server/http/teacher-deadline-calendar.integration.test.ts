// GET /api/v1/teacher/deadline-calendar (NF-N-KAL-SRV) on a real server with the
// real pipeline, over a fake port: the vectors as they are, the query refused
// unless it is exactly one from and one to that make a range of at most 92
// days, before any read. The read itself is tested in
// server/database/teacher-deadline-calendar.test.ts. All values are invented.
import { readFileSync } from "node:fs";
import { request as httpRequest } from "node:http";

import { Value } from "@sinclair/typebox/value";
import { afterEach, describe, expect, it } from "vitest";

import { DeadlineCalendarBody } from "../contracts/index.ts";
import type { DeadlineCalendarRead } from "../database/index.ts";

import { createDatabases } from "./databases.ts";
import { createLayers } from "./pipeline.ts";
import { type Running, startServer } from "./start.ts";
import {
  calendarRangeOf,
  createTeacherDeadlineCalendarRoute,
} from "./teacher-deadline-calendar.ts";

type Vector = {
  name: string;
  kind: string;
  request: { query?: Record<string, string>; headers?: Record<string, string> };
  response: { status: number; body: Record<string, unknown> };
};
const VECTORS = (
  JSON.parse(
    readFileSync(
      new URL("../contracts/vectors/teacher.deadline-calendar.get.json", import.meta.url),
      "utf8",
    ),
  ) as { vectors: Vector[] }
).vectors;
const vector = (name: string) => VECTORS.find((v) => v.name === name)!;
const HEADERS = vector("empty").request.headers!;
const PATH = "/api/v1/teacher/deadline-calendar";

let server: Running | undefined;
const reads: [string, { from: string; to: string }][] = [];

async function start(answer: () => Promise<DeadlineCalendarRead>) {
  server = await startServer({
    host: "127.0.0.1",
    port: 0,
    layers: createLayers({ expectedOrigin: "https://ductura.example.invalid" }),
    databases: createDatabases(),
    routes: [
      createTeacherDeadlineCalendarRoute(async (token, range) => {
        reads.push([token, range]);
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
const RANGE = "?from=2027-03-10&to=2027-03-22";

describe("GET /api/v1/teacher/deadline-calendar", () => {
  it.each(["range-with-all-kinds", "empty"])(
    "answers the success vector %s with the items of the read",
    async (name) => {
      const v = vector(name);
      expect(Value.Check(DeadlineCalendarBody, v.response.body)).toBe(true);
      await start(async () => ({
        status: "ok",
        items: v.response.body["items"] as never,
      }));
      const answer = await get(pathOf(v), v.request.headers);
      expect(answer.status).toBe(200);
      expect(answer.body).toEqual(v.response.body);
      expect(reads).toEqual([[expect.any(String), v.request.query]]);
    },
  );

  it.each([
    ["unauthorized", { status: "unauthenticated" }, "unauthorized"],
    ["not-a-teacher", { status: "forbidden" }, "not-a-teacher"],
    ["unavailable", { status: "unavailable" }, "unavailable"],
  ] as const)("answers %s as its vector", async (_label, read, name) => {
    const v = vector(name);
    await start(async () => read);
    const answer = await get(pathOf(v), v.request.headers);
    expect(answer.status).toBe(v.response.status);
    expect(withoutRequestId(answer.body)).toEqual(withoutRequestId(v.response.body));
  });

  it("answers a throw as 503 without leaking it", async () => {
    await start(async () => {
      throw new Error("secret detail");
    });
    const answer = await get(`${PATH}${RANGE}`, HEADERS);
    expect(answer.status).toBe(503);
    expect(JSON.stringify(answer.body)).not.toContain("secret");
  });

  it.each(["unauthorized", "cross-site", "range-too-long", "reversed", "missing-to"])(
    "answers the error vector %s before any read",
    async (name) => {
      const v = vector(name);
      await start(async () => ({ status: "ok", items: [] }));
      const answer = await get(pathOf(v), v.request.headers);
      expect(answer.status).toBe(v.response.status);
      expect(withoutRequestId(answer.body)).toEqual(withoutRequestId(v.response.body));
      expect(reads).toEqual([]);
    },
  );

  it("refuses any other query before any read", async () => {
    await start(async () => ({ status: "ok", items: [] }));
    for (const query of [
      "",
      "?from=2027-03-10&to=2027-03-22&x=1",
      "?from=2027-03-10&from=2027-03-11&to=2027-03-22",
      "?from=2027-02-30&to=2027-03-22",
      "?from=2027-03-10&to=2027-03-22%20",
    ]) {
      expect((await get(`${PATH}${query}`, HEADERS)).status).toBe(422);
    }
    expect(reads).toEqual([]);
  });
});

describe("calendarRangeOf", () => {
  it("takes exactly one from and one to that make a range", () => {
    const of = (url: string) => calendarRangeOf({ url });
    expect(of(`${PATH}${RANGE}`)).toEqual({ from: "2027-03-10", to: "2027-03-22" });
    expect(of(`${PATH}?to=2027-03-22&from=2027-03-10`)).toEqual({
      from: "2027-03-10",
      to: "2027-03-22",
    });
    expect(of(PATH)).toBeNull();
    expect(of(`${PATH}?from=2027-03-10`)).toBeNull();
    expect(of(`${PATH}?from=2027-03-22&to=2027-03-10`)).toBeNull();
  });
});
