// R-122: which kinds a course compares, on a real server with the real pipeline over a fake
// withActor: the vectors of both contracts, no database for a request refused before it, 404
// for everyone who does not teach the course, and 503 for an answer outside the contract. The framing
// vectors belong to the shared layers. All values are invented.
import { readFileSync } from "node:fs";

import { afterEach, describe, expect, it } from "vitest";

import { SECOND_FACTOR_VECTOR } from "../../contracts/index.ts";
import type { ActorTransaction, WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, type Running, startServer } from "../index.ts";

import { createFacultyThresholdRoutes } from "./index.ts";

type Vector = {
  name: string;
  request: {
    params: { courseId: string };
    headers?: Record<string, string>;
    body?: { kinds: string[] | null };
    rawBody?: string;
  };
  response: { status: number; body: Record<string, unknown> };
};
const FRAMING = new Set([
  "origin-missing",
  "origin-mismatch",
  "cross-site",
  "body-too-large",
  "body-timeout",
  "content-length-invalid",
  "content-length-mismatch",
  "body-stream-error",
  SECOND_FACTOR_VECTOR,
]);
const vectorsOf = (method: "get" | "put"): Vector[] =>
  (
    JSON.parse(
      readFileSync(
        new URL(
          `../../contracts/vectors/teacher.course-origin-threshold-kinds.${method}.json`,
          import.meta.url,
        ),
        "utf8",
      ),
    ) as { vectors: Vector[] }
  ).vectors.filter((vector) => !FRAMING.has(vector.name));

let running: Running | undefined;
const seen: { text: string; values: readonly unknown[] | undefined }[] = [];
let touched = 0;
const sqlError = (code: string) => Object.assign(new Error("izmisljena greska"), { code });

async function call(
  method: "GET" | "PUT",
  { params, headers, body, rawBody }: Vector["request"],
  answer: unknown,
): Promise<Response> {
  const withActor = (async (_token, fn) => {
    const tx: ActorTransaction = {
      async query(text, values) {
        seen.push({ text, values });
        if (answer instanceof Error) throw answer;
        return { rows: answer as never[], rowCount: 0 };
      },
    };
    return fn(tx);
  }) as WithActor;
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: "https://ductura.example.invalid" }),
    routes: createFacultyThresholdRoutes({
      withActor,
      recordActivity: async () => {
        touched += 1;
      },
    }),
  });
  return fetch(
    `http://127.0.0.1:${running.port}/api/v1/teacher/courses/${params.courseId}/origin-threshold-kinds`,
    {
      method,
      ...(headers && { headers }),
      ...(method === "PUT" && { body: rawBody ?? JSON.stringify(body) }),
    },
  );
}

afterEach(async () => {
  seen.length = 0;
  touched = 0;
  await running?.close();
  running = undefined;
});

const answerOf = ({ response }: Vector): unknown => {
  if (response.status === 200) return [{ kinds: response.body.kinds }];
  return sqlError(response.status === 404 ? "ZD403" : "XX000");
};
/** Refused before the database is asked. */
const EARLY = new Set([401, 415, 400, 422]);

describe.each([
  ["GET" as const, vectorsOf("get")],
  ["PUT" as const, vectorsOf("put")],
])("%s the kinds of a course", (method, vectors) => {
  it.each(vectors.map((vector) => [vector.name, vector] as const))("%s", async (_name, vector) => {
    const response = await call(method, vector.request, answerOf(vector));
    const body = (await response.json()) as Record<string, unknown>;
    expect(response.status).toBe(vector.response.status);
    if (response.status === 200) expect(body).toEqual(vector.response.body);
    else expect(body.code).toBe(vector.response.body.code);
    const { courseId } = vector.request.params;
    expect(seen.map(({ values }) => values)).toEqual(
      EARLY.has(response.status)
        ? []
        : [method === "GET" ? [courseId] : [courseId, vector.request.body!.kinds]],
    );
    expect(touched).toBe(method === "PUT" && response.status === 200 ? 1 : 0);
  });

  it("answers 404 for a malformed course and never asks the database", async () => {
    const [{ request }] = vectors as [Vector];
    const response = await call(method, { ...request, params: { courseId: "nije-uuid" } }, []);
    expect(response.status).toBe(404);
    expect(seen).toEqual([]);
  });

  it("answers 401 for a session the database refuses", async () => {
    const [{ request }] = vectors as [Vector];
    expect((await call(method, request, sqlError("ZD401"))).status).toBe(401);
  });

  it("answers 503 for a row outside the contract", async () => {
    const [{ request }] = vectors as [Vector];
    expect((await call(method, request, [{ kinds: ["typed"] }])).status).toBe(503);
    expect(touched).toBe(0);
  });
});

it("passes on the 422 of the database", async () => {
  const [{ request }] = vectorsOf("put") as [Vector];
  expect((await call("PUT", request, sqlError("ZD422"))).status).toBe(422);
});
