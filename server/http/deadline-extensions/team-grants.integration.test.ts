// GET and POST /api/v1/teacher/assignments/{assignmentId}/team-deadline-grants
// (TIM-ROK-IZNIMKA-SRV) on a real server with the real pipeline, over a fake
// port: the success and refusal vectors of the contract, the 404 of a
// malformed id before the port, the ids sent in lower case and 503 for an
// answer the contract does not accept. The framing vectors (origin, size,
// stream) belong to the shared layers and are covered by their own tests. All
// values are invented.
import { readFileSync } from "node:fs";

import { afterEach, describe, expect, it, vi } from "vitest";

import { SECOND_FACTOR_VECTOR } from "../../contracts/index.ts";
import type { TeamDeadlineGrants } from "../../database/index.ts";
import {
  createDatabases,
  createLayers,
  type Running,
  startServer,
  type TeachingRecord,
} from "../index.ts";

import { createTeamDeadlineGrantRoutes } from "./team-grants.ts";

type Vector = {
  name: string;
  code?: string;
  request: {
    params: { assignmentId: string };
    headers?: Record<string, string>;
    body?: Record<string, unknown>;
    rawBody?: string;
  };
  response: { status: number; body: Record<string, unknown> };
};
const vectorsOf = (id: string): Vector[] =>
  (
    JSON.parse(
      readFileSync(new URL(`../../contracts/vectors/${id}.json`, import.meta.url), "utf8"),
    ) as { vectors: Vector[] }
  ).vectors.filter((v) => v.name !== SECOND_FACTOR_VECTOR);
const LIST = vectorsOf("teacher.team-deadline-grants.get");
const GRANT = vectorsOf("teacher.team-deadline-grant.post");
const ORIGIN = "https://ductura.example.invalid";
const A = "00000000-0000-4000-8000-0000000000a1";

let running: Running | undefined;
const recordTeaching = vi.fn<TeachingRecord>();
const recorded = () => recordTeaching.mock.calls.map((call) => call.slice(2));
const calls: unknown[][] = [];
let answer: () => Promise<unknown> = async () => ({ status: "not_found" });

async function start(): Promise<string> {
  const port = {
    listTeamDeadlineGrants: (...args: unknown[]) => (calls.push(["list", ...args]), answer()),
    grantTeamDeadline: (...args: unknown[]) => (calls.push(["grant", ...args]), answer()),
  } as unknown as TeamDeadlineGrants;
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: createTeamDeadlineGrantRoutes(port, recordTeaching),
  });
  return `http://127.0.0.1:${running.port}/api/v1/teacher/assignments`;
}

afterEach(async () => {
  recordTeaching.mockClear();
  calls.length = 0;
  answer = async () => ({ status: "not_found" });
  await running?.close();
  running = undefined;
});

async function expectAnswer(got: Response, v: Vector) {
  expect(got.status).toBe(v.response.status);
  const body = (await got.json()) as Record<string, unknown>;
  if (v.response.status < 300) expect(body).toEqual(v.response.body);
  else expect(body).toEqual({ ...v.response.body, requestId: got.headers.get("x-request-id") });
}

const refusalOf = (v: Vector) => () =>
  v.response.status === 503
    ? Promise.reject(new Error("izmisljena greska"))
    : Promise.resolve(
        v.response.status === 401
          ? { status: "unauthorized" }
          : v.code === "invalid_input"
            ? { status: "invalid_input" }
            : { status: "not_found" },
      );

describe("team deadline grant routes", () => {
  it.each(LIST.map((v) => [v.name, v] as const))("list vector %s", async (_n, v) => {
    answer = async () =>
      v.response.status === 200
        ? { status: "read", grants: v.response.body.grants }
        : refusalOf(v)();
    const base = await start();
    const got = await fetch(
      `${base}/${v.request.params.assignmentId}/team-deadline-grants`,
      v.request.headers === undefined ? {} : { headers: v.request.headers },
    );
    await expectAnswer(got, v);
    expect(recordTeaching).not.toHaveBeenCalled();
  });

  const SHAPED = GRANT.filter((v) =>
    [
      "late-exception",
      "extension",
      "reason-all-refused",
      "unknown-kind",
      "without-team",
      "unknown-reason",
      "unknown-field",
      "not-found",
      "not-later",
      "unauthorized",
      "unavailable",
      "invalid-json",
      "unsupported-media-type",
    ].includes(v.name),
  );
  it("shapes every non-framing grant vector", () => {
    expect(SHAPED).toHaveLength(13);
  });
  it.each(SHAPED.map((v) => [v.name, v] as const))("grant vector %s", async (_n, v) => {
    answer = async () =>
      v.response.status === 201
        ? { status: "granted", grant: v.response.body.grant }
        : refusalOf(v)();
    const base = await start();
    const got = await fetch(`${base}/${v.request.params.assignmentId}/team-deadline-grants`, {
      method: "POST",
      headers: v.request.headers ?? {},
      body: v.request.rawBody ?? JSON.stringify(v.request.body),
    });
    await expectAnswer(got, v);
    expect(recorded()).toEqual(
      v.response.status === 201
        ? [["deadline_changed", "assignment", v.request.params.assignmentId.toLowerCase()]]
        : [],
    );
  });

  it("a malformed assignment id is 404 before the port, on both routes", async () => {
    const base = await start();
    const listed = await fetch(`${base}/nije-uuid/team-deadline-grants`, {
      headers: LIST[0]!.request.headers!,
    });
    expect(listed.status).toBe(404);
    const grant = GRANT.find((v) => v.name === "late-exception")!;
    const got = await fetch(`${base}/nije-uuid/team-deadline-grants`, {
      method: "POST",
      headers: grant.request.headers ?? {},
      body: JSON.stringify(grant.request.body),
    });
    expect(got.status).toBe(404);
    expect(calls).toEqual([]);
    expect(recordTeaching).not.toHaveBeenCalled();
  });

  it("sends the ids in lower case and nothing but what the contract names", async () => {
    const base = await start();
    const grant = GRANT.find((v) => v.name === "extension")!;
    const teamId = String(grant.request.body!.teamId).toUpperCase();
    await fetch(`${base}/${A.toUpperCase()}/team-deadline-grants`, {
      method: "POST",
      headers: grant.request.headers ?? {},
      body: JSON.stringify({ ...grant.request.body, teamId }),
    });
    const body = grant.request.body!;
    expect(calls).toEqual([
      [
        "grant",
        expect.any(String),
        {
          assignmentId: A,
          teamId: teamId.toLowerCase(),
          kind: body.kind,
          at: body.at,
          reasonId: body.reasonId,
        },
      ],
    ]);
  });

  it("an answer outside the contract is 503 and nothing is recorded", async () => {
    answer = async () => ({ status: "granted", grant: { id: "nije-uuid" } });
    const base = await start();
    const grant = GRANT.find((v) => v.name === "late-exception")!;
    const got = await fetch(`${base}/${A}/team-deadline-grants`, {
      method: "POST",
      headers: grant.request.headers ?? {},
      body: JSON.stringify(grant.request.body),
    });
    expect(got.status).toBe(503);
    expect(recordTeaching).not.toHaveBeenCalled();
  });
});
