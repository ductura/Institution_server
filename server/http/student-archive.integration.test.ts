import { readFileSync } from "node:fs";

import { afterEach, expect, it, vi } from "vitest";

import type { StudentArchiveRead } from "../database/index.ts";
import { createDatabases } from "./databases.ts";
import { createLayers } from "./pipeline.ts";
import { type Running, startServer } from "./start.ts";
import { createStudentArchiveRoute } from "./student-archive.ts";

const route = "/api/v1/student/archive";
const { vectors } = JSON.parse(
  readFileSync(new URL("../contracts/vectors/student.archive.get.json", import.meta.url), "utf8"),
) as {
  vectors: {
    name: string;
    request: { headers?: Record<string, string> };
    response: { status: number; body: Record<string, unknown> };
  }[];
};

let server: Running | undefined;
afterEach(async () => {
  await server?.close();
  server = undefined;
});

it("answers the success, authentication, same-origin and unavailable vectors", async () => {
  let answer: StudentArchiveRead = { status: "unavailable" };
  const read = vi.fn(async () => answer);
  server = await startServer({
    host: "127.0.0.1",
    port: 0,
    layers: createLayers({ expectedOrigin: "https://ductura.example.invalid" }),
    databases: createDatabases(),
    routes: [createStudentArchiveRoute(read)],
  });

  for (const vector of vectors) {
    read.mockClear();
    if (vector.response.status === 200) {
      answer = { status: "ok", works: vector.response.body.works as never };
    } else {
      answer = { status: "unavailable" };
    }
    const response = await fetch(`http://127.0.0.1:${server.port}${route}`, vector.request);
    expect(response.status, vector.name).toBe(vector.response.status);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const result = (await response.json()) as Record<string, unknown>;
    if (response.status !== 200) {
      expect(result.requestId).toBeTypeOf("string");
      delete result.requestId;
      const body = Object.fromEntries(
        Object.entries(vector.response.body).filter(([key]) => key !== "requestId"),
      );
      expect(result).toEqual(body);
    } else {
      expect(result).toEqual(vector.response.body);
    }
    expect(read).toHaveBeenCalledTimes([401, 403].includes(response.status) ? 0 : 1);
  }

  answer = { status: "unauthenticated" };
  const headers = { cookie: `__Host-ductus_session=${"D".repeat(43)}` };
  const url = `http://127.0.0.1:${server.port}${route}`;
  expect((await fetch(url, { headers })).status).toBe(401);

  const first = (vectors[0]!.response.body.works as Record<string, unknown>[])[0]!;
  answer = { status: "ok", works: [{ ...first, grade: "private" }] as never };
  const invalid = await fetch(url, { headers });
  expect(invalid.status).toBe(503);
  expect(await invalid.text()).not.toContain("private");
});

it("never sends a teacher's field, a bad deletion day or a submission without its flags", async () => {
  let answer: StudentArchiveRead = { status: "unavailable" };
  server = await startServer({
    host: "127.0.0.1",
    port: 0,
    layers: createLayers({ expectedOrigin: "https://ductura.example.invalid" }),
    databases: createDatabases(),
    routes: [createStudentArchiveRoute(async () => answer)],
  });
  const url = `http://127.0.0.1:${server.port}${route}`;
  const headers = { cookie: `__Host-ductus_session=${"D".repeat(43)}` };
  const base = (vectors[0]!.response.body.works as Record<string, unknown>[])[0]!;
  answer = { status: "ok", works: [base] as never };
  expect((await fetch(url, { headers })).status).toBe(200);
  answer = { status: "ok", works: [{ ...base, deletesOn: "2031-10-01" }] as never };
  expect((await fetch(url, { headers })).status).toBe(200);
  for (const wrong of [
    { note: "izmišljena bilješka" },
    { deletesOn: "soon" },
    { submissions: [{ submittedAt: "2026-11-02T09:15:00.000Z" }] },
  ]) {
    answer = { status: "ok", works: [{ ...base, ...wrong }] as never };
    expect((await fetch(url, { headers })).status, JSON.stringify(wrong)).toBe(503);
  }
});
