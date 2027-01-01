// EF-14: a student's reflection on a submission, on a real server with the real
// pipeline, over a fake port: the vectors of the three contracts, what is handed
// on and 503 for an answer outside the contract. All values are invented.
import { readFileSync } from "node:fs";

import { afterEach, describe, expect, it } from "vitest";

import { SECOND_FACTOR_VECTOR } from "../../contracts/index.ts";
import type { SubmissionReflectionsPort } from "../../database/index.ts";

import { createDatabases, createLayers, type Running, startServer } from "../index.ts";
import { createSubmissionReflectionRoutes } from "./index.ts";

type Vector = {
  name: string;
  request: {
    params: Record<string, string>;
    headers?: Record<string, string>;
    body?: Record<string, unknown>;
    rawBody?: string;
  };
  response: { status: number; body: Record<string, unknown> };
};
// Framing the client cannot send: covered by the raw-socket tests of server/http/body.
const RAW = new Set([
  SECOND_FACTOR_VECTOR,
  "body-too-large",
  "body-timeout",
  "content-length-invalid",
  "content-length-mismatch",
  "body-stream-error",
]);
const vectorsOf = (id: string): Vector[] =>
  (
    JSON.parse(
      readFileSync(new URL(`../../contracts/vectors/${id}.json`, import.meta.url), "utf8"),
    ) as { vectors: Vector[] }
  ).vectors.filter((v) => !RAW.has(v.name));

const TOKEN = "izmisljeni-token-studenta-00000000000000001";
const ORIGIN = "https://ductura.example.invalid";
const ASSIGNMENT = "00000000-0000-4000-8000-0000000000a1";
const STUDENT = "00000000-0000-4000-8000-0000000000b1";
const pathOf = (assignmentId: string, studentId?: string) =>
  studentId === undefined
    ? `/student/assignments/${assignmentId}/submission-reflections`
    : `/teacher/assignments/${assignmentId}/students/${studentId}/submission-reflections`;
const BODY = {
  submissionId: "00000000-0000-4000-8000-000000568001",
  text: "Preradio sam uvod.",
  threadIds: [] as string[],
  requestKey: "00000000-0000-4000-8000-000000568021",
};
const STORED = { attempt: 1, revision: 12, text: BODY.text, threadIds: [] };

let running: Running | undefined;
const calls: unknown[][] = [];
let reply: () => Promise<unknown> = async () => ({ status: "not_found" });

async function send(path: string, headers: Record<string, string> = {}, body?: string) {
  const port = {
    read: (...args: unknown[]) => (calls.push(["read", ...args]), reply()),
    add: (...args: unknown[]) => (calls.push(["add", ...args]), reply()),
    readAsTeacher: (...args: unknown[]) => (calls.push(["readAsTeacher", ...args]), reply()),
  } as unknown as SubmissionReflectionsPort;
  await running?.close();
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: createSubmissionReflectionRoutes(port),
  });
  const got = await fetch(`http://127.0.0.1:${running.port}/api/v1${path}`, {
    headers,
    ...(body === undefined ? {} : { method: "POST", body }),
  });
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
  if (status === 201) return { status: "added", reflection: body };
  if (status === 401) return { status: "unauthorized" };
  if (status === 404) return { status: "not_found" };
  if (status === 409) return { status: "conflict" };
  if (status === 422) return { status: "invalid_input" };
  throw new Error("izmišljen kvar baze");
};

describe.each([
  "student.submission-reflections.get",
  "student.submission-reflection.post",
  "teacher.submission-reflections.get",
])("%s", (id) => {
  it.each(vectorsOf(id).map((v) => [v.name, v] as const))("vector %s", async (name, v) => {
    reply = async () => portAnswer(v);
    const { params, headers, body, rawBody } = v.request;
    const sent = rawBody ?? (body === undefined ? undefined : JSON.stringify(body));
    const got = await send(pathOf(params.assignmentId!, params.studentId), headers, sent);
    expect(got.status).toBe(v.response.status);
    expect(got.body).toEqual(
      got.status < 300 ? v.response.body : { ...v.response.body, requestId: got.requestId },
    );
    // A thread of another work or named twice is for the database to refuse; the contract refuses the rest.
    const byDatabase = ["thread-of-another-work", "thread-repeated"].includes(name);
    if (got.status === 422) expect(calls.length).toBe(byDatabase ? 1 : 0);
  });
});

describe("the edge", () => {
  const cookie = `__Host-ductus_session=${TOKEN}`;
  const mutation = {
    cookie,
    origin: ORIGIN,
    "sec-fetch-site": "same-origin",
    "content-type": "application/json",
  };

  it("hands the token, the ids in lower case and the whole input to the port", async () => {
    await send(pathOf(ASSIGNMENT.toUpperCase()), { cookie });
    await send(pathOf(ASSIGNMENT.toUpperCase(), STUDENT.toUpperCase()), { cookie });
    reply = async () => ({ status: "added", reflection: STORED });
    await send(pathOf(ASSIGNMENT.toUpperCase()), mutation, JSON.stringify(BODY));
    expect(calls).toEqual([
      ["read", TOKEN, ASSIGNMENT],
      ["readAsTeacher", TOKEN, ASSIGNMENT, STUDENT],
      ["add", TOKEN, ASSIGNMENT, BODY],
    ]);
  });

  it("another site, a malformed student and a missing session never reach the port", async () => {
    const foreign = await send(pathOf(ASSIGNMENT), { cookie, "sec-fetch-site": "cross-site" });
    expect(foreign.status).toBe(403);
    expect((await send(pathOf(ASSIGNMENT, "nije-uuid"), { cookie })).status).toBe(404);
    expect(
      (await send(pathOf(ASSIGNMENT), { ...mutation, cookie: "" }, JSON.stringify(BODY))).status,
    ).toBe(401);
    expect(calls).toEqual([]);
  });

  it("the longest text with 50 threads fits the body", async () => {
    const threadIds = Array.from(
      { length: 50 },
      (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
    );
    const text = "😀".repeat(2000);
    reply = async () => ({ status: "added", reflection: { ...STORED, text, threadIds } });
    const escaped = JSON.stringify({ ...BODY, text, threadIds }).replaceAll("😀", "\\ud83d\\ude00");
    expect((await send(pathOf(ASSIGNMENT), mutation, escaped)).status).toBe(201);
    expect(calls).toEqual([["add", TOKEN, ASSIGNMENT, { ...BODY, text, threadIds }]]);
  });

  it("an answer outside the contract is 503, never sent", async () => {
    reply = async () => ({ status: "read", reflections: [{ ...STORED, authorId: STUDENT }] });
    const read = await send(pathOf(ASSIGNMENT), { cookie });
    expect([read.status, read.body.code]).toEqual([503, "unavailable"]);
    reply = async () => ({ status: "added", reflection: { ...STORED, attempt: 0 } });
    const added = await send(pathOf(ASSIGNMENT), mutation, JSON.stringify(BODY));
    expect([added.status, added.body.code]).toEqual([503, "unavailable"]);
  });
});
