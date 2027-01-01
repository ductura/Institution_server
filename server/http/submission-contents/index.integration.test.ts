// TEH-54: what a submission was made of, on a real server with the real
// pipeline, over a fake port: the vectors of both contracts, the ids handed on
// and 503 for an answer outside the contract. All values are invented.
import { readFileSync } from "node:fs";

import { afterEach, describe, expect, it } from "vitest";

import { SECOND_FACTOR_VECTOR } from "../../contracts/index.ts";
import type { SubmissionContentsPort } from "../../database/index.ts";

import { createDatabases, createLayers, type Running, startServer } from "../index.ts";
import { createSubmissionContentsRoutes } from "./index.ts";

type Vector = {
  name: string;
  request: { params: Record<string, string>; headers?: Record<string, string> };
  response: { status: number; body: Record<string, unknown> };
};
const vectorsOf = (id: string): Vector[] =>
  (
    JSON.parse(
      readFileSync(new URL(`../../contracts/vectors/${id}.json`, import.meta.url), "utf8"),
    ) as { vectors: Vector[] }
  ).vectors.filter((v) => v.name !== SECOND_FACTOR_VECTOR);

const TOKEN = "izmisljeni-token-predaje-000000000000000000";
const ASSIGNMENT = "00000000-0000-4000-8000-0000000000a1";
const STUDENT = "00000000-0000-4000-8000-0000000000b1";
const pathOf = (assignmentId: string, studentId?: string) =>
  studentId === undefined
    ? `/student/assignments/${assignmentId}/submission-contents`
    : `/teacher/assignments/${assignmentId}/students/${studentId}/submission-contents`;

let running: Running | undefined;
const calls: unknown[][] = [];
let reply: () => Promise<unknown> = async () => ({ status: "not_found" });

async function get(path: string, headers: Record<string, string> = {}) {
  const port = {
    read: (...args: unknown[]) => (calls.push(["read", ...args]), reply()),
    readAsTeacher: (...args: unknown[]) => (calls.push(["readAsTeacher", ...args]), reply()),
  } as unknown as SubmissionContentsPort;
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: "https://ductura.example.invalid" }),
    routes: createSubmissionContentsRoutes(port),
  });
  const got = await fetch(`http://127.0.0.1:${running.port}/api/v1${path}`, { headers });
  return {
    status: got.status,
    requestId: got.headers.get("x-request-id"),
    body: (await got.json()) as Record<string, unknown>,
  };
}

afterEach(async () => {
  calls.length = 0;
  reply = async () => ({ status: "not_found" });
  await running?.close();
  running = undefined;
});

const portAnswer = ({ response: { status, body } }: Vector): unknown => {
  if (status === 200) return { status: "read", ...body };
  if (status === 401) return { status: "unauthorized" };
  if (status === 404) return { status: "not_found" };
  throw new Error("izmišljen kvar baze");
};

describe.each(["student.submission-contents.get", "teacher.submission-contents.get"])(
  "%s",
  (id) => {
    it.each(vectorsOf(id).map((v) => [v.name, v] as const))("vector %s", async (_name, v) => {
      reply = async () => portAnswer(v);
      const { assignmentId, studentId } = v.request.params;
      const got = await get(pathOf(assignmentId!, studentId), v.request.headers);
      expect(got.status).toBe(v.response.status);
      expect(got.body).toEqual(
        got.status === 200 ? v.response.body : { ...v.response.body, requestId: got.requestId },
      );
    });
  },
);

describe("the edge", () => {
  const cookie = `__Host-ductus_session=${TOKEN}`;

  it("hands the token and the ids in lower case to the port of each route", async () => {
    await get(pathOf(ASSIGNMENT.toUpperCase()), { cookie });
    await running?.close();
    await get(pathOf(ASSIGNMENT.toUpperCase(), STUDENT.toUpperCase()), { cookie });
    expect(calls).toEqual([
      ["read", TOKEN, ASSIGNMENT],
      ["readAsTeacher", TOKEN, ASSIGNMENT, STUDENT],
    ]);
  });

  it("another site and a malformed student never reach the port", async () => {
    const foreign = await get(pathOf(ASSIGNMENT), { cookie, "sec-fetch-site": "cross-site" });
    expect(foreign.status).toBe(403);
    await running?.close();
    expect((await get(pathOf(ASSIGNMENT, "nije-uuid"), { cookie })).status).toBe(404);
    expect(calls).toEqual([]);
  });

  it.each([
    ["an unknown member", { attempt: 1, revision: 1, contents: null, by: "ana" }],
    ["a list without its digest", { attempt: 1, revision: 1, contents: { elements: [] } }],
  ])("%s is 503, never sent", async (_name, submission) => {
    reply = async () => ({ status: "read", submissions: [submission] });
    const got = await get(pathOf(ASSIGNMENT), { cookie });
    expect([got.status, got.body.code]).toEqual([503, "unavailable"]);
  });
});
