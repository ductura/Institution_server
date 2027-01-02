// OC-225, OC-226 and OC-309: the five routes on a real server with the real pipeline, over a fake
// withActor: the vectors of the contracts, a malformed id read as 404 and 503 for an answer
// outside the contract. The framing vectors belong to the shared layers and are covered by their
// own tests. All values are invented.
import { readFileSync } from "node:fs";

import { afterEach, describe, expect, it, vi } from "vitest";

import { rubricVariantRoutes, SECOND_FACTOR_VECTOR } from "../../contracts/index.ts";
import type { WithActor } from "../../database/index.ts";
import {
  createDatabases,
  createLayers,
  type Running,
  startServer,
  type TeachingRecord,
} from "../index.ts";
import { createRubricVariantRoutesFor } from "./index.ts";

type Vector = {
  name: string;
  request: {
    params: Record<string, string>;
    headers?: Record<string, string>;
    body?: unknown;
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
const vectorsOf = (id: string): Vector[] =>
  (
    JSON.parse(
      readFileSync(new URL(`../../contracts/vectors/${id}.json`, import.meta.url), "utf8"),
    ) as { vectors: Vector[] }
  ).vectors.filter((v) => !FRAMING.has(v.name));

const ORIGIN = "https://ductura.example.invalid";
const ID = "00000000-0000-4000-8000-0000000000a1";
const HEADERS = {
  cookie: "__Host-ductus_session=izmisljeni-token-nastavnika-000000000000001",
  origin: ORIGIN,
  "sec-fetch-site": "same-origin",
  "content-type": "application/json",
};
const CODES: Record<number, string> = { 401: "ZD401", 404: "ZD404", 409: "ZD409", 422: "ZD422" };

let running: Running | undefined;
const recordTeaching = vi.fn<TeachingRecord>();
const statements: string[] = [];
/** What the read answers, or the SQLSTATE every statement raises. */
let answer: { row?: unknown; code?: string } = {};

const withActor = (async (_token: string, run: (tx: unknown) => Promise<unknown>) =>
  run({
    async query(sql: string) {
      if (sql.includes("touch_current_session")) return { rows: [{ touched: true }] };
      statements.push(sql);
      if (answer.code !== undefined) {
        throw Object.assign(new Error(answer.code), { code: answer.code });
      }
      return { rows: sql.includes("read_assignment_rubric_variants") ? [answer.row] : [{}] };
    },
  })) as unknown as WithActor;

async function start(): Promise<string> {
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: createRubricVariantRoutesFor({ withActor }, recordTeaching),
  });
  return `http://127.0.0.1:${running.port}`;
}
const at = (path: string, id: string) => path.replace("{assignmentId}", id);

afterEach(async () => {
  recordTeaching.mockClear();
  statements.length = 0;
  answer = {};
  await running?.close();
  running = undefined;
});

describe.each(rubricVariantRoutes.map((route) => [route.id, route] as const))(
  "%s",
  (id, { method, path }) => {
    const valid = vectorsOf(id)[0]!;
    const sent =
      valid.request.body === undefined ? {} : { body: JSON.stringify(valid.request.body) };

    it.each(vectorsOf(id).map((v) => [v.name, v] as const))("vector %s", async (_name, v) => {
      const { status, body } = v.response;
      answer = status === 200 ? { row: body } : { code: CODES[status] ?? "08006" };
      const got = await fetch((await start()) + at(path, v.request.params.assignmentId!), {
        method,
        headers: v.request.headers ?? {},
        ...(v.request.rawBody !== undefined || v.request.body !== undefined
          ? { body: v.request.rawBody ?? JSON.stringify(v.request.body) }
          : {}),
      });
      expect(got.status).toBe(status);
      const json = (await got.json()) as Record<string, unknown>;
      if (status === 200) expect(json).toEqual(body);
      else expect(json).toMatchObject({ error: body.error, code: body.code });
      expect(recordTeaching).toHaveBeenCalledTimes(status === 200 && method !== "GET" ? 1 : 0);
    });

    it("reads a malformed id as 404 and asks the database nothing", async () => {
      const got = await fetch((await start()) + at(path, "nije-uuid"), {
        method,
        headers: HEADERS,
        ...sent,
      });
      expect(got.status).toBe(404);
      expect(statements).toEqual([]);
    });

    it("answers 503 for what the contract does not know", async () => {
      answer = { row: { ...valid.response.body, createdBy: "izmišljeno" } };
      vi.spyOn(process.stderr, "write").mockReturnValue(true);
      const got = await fetch((await start()) + at(path, ID), {
        method,
        headers: HEADERS,
        ...sent,
      });
      vi.restoreAllMocks();
      expect(got.status).toBe(503);
      expect(recordTeaching).not.toHaveBeenCalled();
    });
  },
);

it("refuses a text with U+0000 before the database", async () => {
  const body = structuredClone(
    vectorsOf("teacher.assignment-rubric-variant.put")[0]!.request.body,
  ) as {
    criteria: { title: string }[];
  };
  body.criteria[0]!.title = "a\u0000b";
  const got = await fetch(`${await start()}/api/v1/teacher/assignments/${ID}/rubric/variants`, {
    method: "PUT",
    headers: HEADERS,
    body: JSON.stringify(body),
  });
  expect(got.status).toBe(422);
  expect(statements).toEqual([]);
});
