// NF-N-IZVOZ-SRV: both export routes against their contract vectors, through
// the real server and layers, with the database port replaced. The success
// bodies of the vectors are the bytes of the invented rows in
// status-export.fixture.json, so the vectors prove the file itself.
import { readFileSync } from "node:fs";

import { afterEach, describe, expect, it, vi } from "vitest";

import type { StatusExportReader, StatusExportRow } from "../../database/index.ts";

import { createDatabases, createLayers, startServer, type Running } from "../index.ts";
import {
  createAssignmentStatusExportRoute,
  createCourseStatusExportRoute,
  exportFormatOf,
} from "./index.ts";

const ORIGIN = "https://ductura.example.invalid";
type Vector = {
  name: string;
  request: {
    headers?: Record<string, string>;
    params: Record<string, string>;
    query?: Record<string, string>;
  };
  response: {
    status: number;
    contentType?: string;
    headers?: Record<string, string>;
    body: string | Record<string, unknown>;
  };
};
const vectorsOf = (id: string) =>
  (
    JSON.parse(
      readFileSync(new URL(`../../contracts/vectors/${id}.json`, import.meta.url), "utf8"),
    ) as { vectors: Vector[] }
  ).vectors;
const FIXTURE = JSON.parse(
  readFileSync(new URL("./status-export.fixture.json", import.meta.url), "utf8"),
) as { assignment: StatusExportRow[]; course: StatusExportRow[] };

let running: Running | undefined;
afterEach(async () => {
  await running?.close();
  running = undefined;
});

async function serve(route: ReturnType<typeof createAssignmentStatusExportRoute>): Promise<number> {
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: [route],
  });
  return running.port;
}

const CASES = [
  {
    id: "teacher.assignment-status-export.get",
    param: "assignmentId",
    path: "assignments",
    rows: FIXTURE.assignment,
    create: createAssignmentStatusExportRoute,
  },
  {
    id: "teacher.course-status-export.get",
    param: "courseId",
    path: "courses",
    rows: FIXTURE.course,
    create: createCourseStatusExportRoute,
  },
] as const;

describe.each(CASES)("$id", ({ id, param, path, rows, create }) => {
  it.each(vectorsOf(id).map((vector) => [vector.name, vector] as const))(
    "vector %s",
    async (_name, vector) => {
      const { status } = vector.response;
      const read = vi
        .fn<StatusExportReader>()
        .mockResolvedValue(
          status === 200
            ? { status: "ok", rows }
            : status === 403
              ? { status: "forbidden" }
              : status === 404
                ? { status: "not_found" }
                : { status: "unavailable" },
        );
      const port = await serve(create(read));
      const query = new URLSearchParams(vector.request.query ?? {}).toString();
      const response = await fetch(
        `http://127.0.0.1:${port}/api/v1/teacher/${path}/${vector.request.params[param]}/status-export?${query}`,
        { ...(vector.request.headers === undefined ? {} : { headers: vector.request.headers }) },
      );
      expect(response.status).toBe(status);
      if (status === 200) {
        expect(response.headers.get("content-type")?.split(";")[0]).toBe(
          vector.response.contentType,
        );
        expect(response.headers.get("content-disposition")).toBe(
          vector.response.headers?.["content-disposition"],
        );
        expect(response.headers.get("cache-control")).toBe("private, no-store");
        expect(response.headers.get("x-content-type-options")).toBe("nosniff");
        expect(Buffer.from(await response.arrayBuffer()).toString("base64")).toBe(
          vector.response.body,
        );
        expect(read).toHaveBeenCalledWith(
          expect.any(String),
          vector.request.params[param],
          vector.request.query?.format,
        );
      } else {
        expect(await response.json()).toEqual({
          ...(vector.response.body as Record<string, unknown>),
          requestId: response.headers.get("x-request-id"),
        });
      }
      const refusedBeforeRead =
        vector.name === "no-session" || vector.name === "cross-site" || status === 422;
      expect(read).toHaveBeenCalledTimes(refusedBeforeRead ? 0 : 1);
    },
  );

  it("a port that throws is 503, never a partial file", async () => {
    const read = vi.fn<StatusExportReader>().mockRejectedValue(new Error("boom"));
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const port = await serve(create(read));
    const response = await fetch(
      `http://127.0.0.1:${port}/api/v1/teacher/${path}/00000000-0000-4000-8000-0000000000a1/status-export?format=csv`,
      { headers: { cookie: "__Host-ductus_session=izmisljeni-token-nastavnika-000000000000001" } },
    );
    expect(response.status).toBe(503);
    error.mockRestore();
  });
});

describe("the closed query", () => {
  it.each([
    ["/x?format=csv", "csv"],
    ["/x?format=xlsx", "xlsx"],
    ["/x", "invalid"],
    ["/x?format=", "invalid"],
    ["/x?format=CSV", "invalid"],
    ["/x?format=csv&format=csv", "invalid"],
    ["/x?format=csv&order=submitted", "invalid"],
    ["/x?format=pdf", "invalid"],
  ] as const)("%s is %s", (url, expected) => {
    expect(exportFormatOf(url)).toBe(expected);
  });
});
