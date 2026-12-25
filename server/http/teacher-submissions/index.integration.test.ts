import { readFileSync } from "node:fs";

import { afterEach, expect, it, vi } from "vitest";

import type { TeacherSubmissionReader } from "../../database/index.ts";

import { createDatabases, createLayers, startServer, type Running } from "../index.ts";
import { createTeacherSubmissionDetailRoute } from "./index.ts";

const ORIGIN = "https://ductura.example.invalid";
type Vector = {
  name: string;
  request: {
    headers?: Record<string, string>;
    params: { assignmentId: string; studentId: string };
  };
  response: { status: number; body: Record<string, unknown> };
};
const vectorsOf = (id: string): Vector[] =>
  (
    JSON.parse(
      readFileSync(new URL(`../../contracts/vectors/${id}.json`, import.meta.url), "utf8"),
    ) as { vectors: Vector[] }
  ).vectors;
const bothRoutes = (read: TeacherSubmissionReader) => [
  createTeacherSubmissionDetailRoute("teacher.submission-detail.get", read),
  createTeacherSubmissionDetailRoute("teacher.submission-detail-second.get", read),
];
const VERSIONS = [
  { version: "first", suffix: "", vectors: vectorsOf("teacher.submission-detail.get") },
  {
    version: "second",
    suffix: "/detail-v2",
    vectors: vectorsOf("teacher.submission-detail-second.get"),
  },
];
let running: Running | undefined;

afterEach(async () => {
  await running?.close();
  running = undefined;
});

it.each(
  VERSIONS.flatMap(({ version, suffix, vectors }) =>
    vectors.map((vector) => [version, vector.name, suffix, vector] as const),
  ),
)("%s version, vector %s", async (_version, _name, suffix, vector) => {
  const { status, body } = vector.response;
  const read = vi.fn<TeacherSubmissionReader>().mockResolvedValue(
    status === 200
      ? {
          status: "ok",
          body: body as Extract<
            Awaited<ReturnType<TeacherSubmissionReader>>,
            { status: "ok" }
          >["body"],
        }
      : { status: status === 404 ? "not_found" : "unavailable" },
  );
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: bothRoutes(read),
  });
  const { assignmentId, studentId } = vector.request.params;
  const response = await fetch(
    `http://127.0.0.1:${running.port}/api/v1/teacher/assignments/${assignmentId}/submissions/${studentId}${suffix}`,
    { ...(vector.request.headers === undefined ? {} : { headers: vector.request.headers }) },
  );
  expect(response.status).toBe(status);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.json()).toEqual(
    status === 200 ? body : { ...body, requestId: response.headers.get("x-request-id") },
  );
  expect(read).toHaveBeenCalledTimes(status === 401 || status === 403 ? 0 : 1);
  if (status === 200)
    expect(read).toHaveBeenCalledWith(expect.any(String), assignmentId, studentId);
});

it("answers 503 on the first version when the server withholds whether the work was late", async () => {
  const second = VERSIONS[1]?.vectors.find((vector) => vector.name === "names-hidden");
  if (second === undefined) throw new Error("The vector is missing.");
  const read = vi.fn<TeacherSubmissionReader>().mockResolvedValue({
    status: "ok",
    body: second.response.body as Extract<
      Awaited<ReturnType<TeacherSubmissionReader>>,
      { status: "ok" }
    >["body"],
  });
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: bothRoutes(read),
  });
  const { assignmentId, studentId } = second.request.params;
  const response = await fetch(
    `http://127.0.0.1:${running.port}/api/v1/teacher/assignments/${assignmentId}/submissions/${studentId}`,
    { headers: second.request.headers ?? {} },
  );
  expect(response.status).toBe(503);
  expect(await response.text()).not.toContain(studentId);
});
