import { readFileSync } from "node:fs";

import { afterEach, expect, it, vi } from "vitest";

import type { StudentMaterialsRead } from "../../database/index.ts";
import { createDatabases, createLayers, type Running, startServer } from "../index.ts";
import { createStudentMaterialsRoute } from "./index.ts";

// SRV-STU-GRADIVO-SVE: the HTTP edge of student.materials.list.get over a stub read. All values
// are invented.
const route = "/api/v1/student/materials";
const { vectors } = JSON.parse(
  readFileSync(
    new URL("../../contracts/vectors/student.materials.list.get.json", import.meta.url),
    "utf8",
  ),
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
  let answer: StudentMaterialsRead = { kind: "unavailable" };
  const read = vi.fn(async () => answer);
  server = await startServer({
    host: "127.0.0.1",
    port: 0,
    layers: createLayers({ expectedOrigin: "https://ductura.example.invalid" }),
    databases: createDatabases(),
    routes: [createStudentMaterialsRoute(read)],
  });
  const url = `http://127.0.0.1:${server.port}${route}`;

  for (const vector of vectors) {
    read.mockClear();
    answer =
      vector.response.status === 200
        ? { kind: "ok", courses: vector.response.body.courses as never }
        : { kind: "unavailable" };
    const response = await fetch(url, vector.request);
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
    expect(read, vector.name).toHaveBeenCalledTimes([401, 403].includes(response.status) ? 0 : 1);
  }

  const headers = { cookie: `__Host-ductus_session=${"D".repeat(43)}` };
  // A cookie whose session the database does not know: 401, never an empty list.
  answer = { kind: "unauthorized" };
  expect((await fetch(url, { headers })).status).toBe(401);

  // Two Sec-Fetch-Site values, and a same-site one, are refused before the session is read.
  read.mockClear();
  for (const site of [
    [
      ["sec-fetch-site", "same-origin"],
      ["sec-fetch-site", "same-origin"],
    ],
    [["sec-fetch-site", "same-site"]],
  ]) {
    const refused = await fetch(url, { headers: [["cookie", headers.cookie], ...site] as never });
    expect(refused.status).toBe(403);
  }
  expect(read).not.toHaveBeenCalled();

  // A material outside the contract is 503 and does not leak.
  const courses = vectors[0]!.response.body.courses as {
    courseId: string;
    materials: Record<string, unknown>[];
  }[];
  const first = courses[0]!.materials[0]!;
  for (const wrong of [
    { storageRef: "private" },
    { url: "javascript:private" },
    { url: "/api/v1/private" },
    { kind: "video" },
  ]) {
    answer = {
      kind: "ok",
      courses: [{ courseId: courses[0]!.courseId, materials: [{ ...first, ...wrong }] }] as never,
    };
    const extra = await fetch(url, { headers });
    expect(extra.status, JSON.stringify(wrong)).toBe(503);
    expect(await extra.text()).not.toContain("private");
  }
  // A thrown read is 503 as well.
  read.mockImplementationOnce(async () => {
    throw new Error("izmišljeni kvar");
  });
  expect((await fetch(url, { headers })).status).toBe(503);
});
