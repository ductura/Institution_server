// FAK-10-SRV: the three routes of the faculties' AI records on a real server with the real pipeline,
// over a fake port: the success and refusal vectors of each contract, what reaches the port (nothing
// for a body the contract refuses or a word outside a quote) and 503 for an answer outside the
// contract. The framing vectors belong to the shared layers and their own tests. All made up.
import { readFileSync } from "node:fs";

import { afterEach, describe, expect, it } from "vitest";

import type { AiRecords } from "../../database/index.ts";
import { createDatabases, createLayers, type Running, startServer } from "../index.ts";

import { createAiRecordRoutes } from "./index.ts";

type Vector = {
  name: string;
  code?: string;
  request: {
    headers?: Record<string, string>;
    body?: Record<string, unknown>;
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
]);
const vectors = (route: string) =>
  (
    JSON.parse(
      readFileSync(new URL(`../../contracts/vectors/${route}.json`, import.meta.url), "utf8"),
    ) as { vectors: Vector[] }
  ).vectors.filter((v) => !FRAMING.has(v.name));
const LIST = vectors("institution.admin-ai-records.get");
const PUBLISH = vectors("institution.admin-ai-record.put");
const CHECK = vectors("institution.admin-ai-record-check.post");
/** The refusals of the database; every other one is given before it. */
const FROM_PORT = new Set([
  "unavailable",
  "not-an-administrator",
  "unit-of-another-institution",
  "published-by-somebody-else",
  "not-the-version-in-force",
]);

let running: Running | undefined;
const calls: unknown[][] = [];
let answer: () => Promise<unknown> = async () => ({ status: "forbidden" });

async function start(): Promise<string> {
  const record =
    (fn: string) =>
    (_token: string, ...args: unknown[]) => (calls.push([fn, ...args]), answer());
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: "https://ductura.example.invalid" }),
    routes: createAiRecordRoutes({
      list: record("list"),
      publish: record("publish"),
      check: record("check"),
    } as unknown as AiRecords),
  });
  return `http://127.0.0.1:${running.port}/api/v1/institution/admin/ai-records`;
}

afterEach(async () => {
  calls.length = 0;
  answer = async () => ({ status: "forbidden" });
  await running?.close();
  running = undefined;
});

/** The port's answer for a vector: its success, else its refusal. */
const answerFor = (v: Vector, success: unknown) => async () => {
  if (v.response.status === 503) throw new Error("primjer greske");
  return v.response.status < 300 ? success : { status: v.code };
};

async function expectVector(got: Response, v: Vector) {
  expect(got.status).toBe(v.response.status);
  const body = (await got.json()) as Record<string, unknown>;
  if (v.response.status < 300) {
    expect(body).toEqual(v.response.body);
    expect(got.headers.get("cache-control")).toBe("no-store");
  } else {
    expect(body).toEqual({ ...v.response.body, requestId: got.headers.get("x-request-id") });
  }
}
const send = (url: string, method: string, v: Vector) =>
  fetch(url, {
    method,
    headers: v.request.headers ?? {},
    body: v.request.rawBody ?? JSON.stringify(v.request.body),
  });
const reachesPort = (v: Vector) => v.response.status < 300 || FROM_PORT.has(v.name);

/** The units of a vector as the port gives them: the text of a record under content. */
const fromPort = (body: Record<string, unknown>) => ({
  status: "ok",
  units: (body["units"] as { record: Record<string, unknown> | null }[]).map((unit) => {
    if (unit.record === null) return unit;
    const { documents, items, ...rest } = unit.record;
    return { ...unit, record: { ...rest, content: { documents, items } } };
  }),
});

describe("institution.admin-ai-records.get", () => {
  it.each(LIST.map((v) => [v.name, v] as const))("vector %s", async (name, v) => {
    answer = async () =>
      v.response.status < 300 ? fromPort(v.response.body) : answerFor(v, undefined)();
    await expectVector(await fetch(await start(), { headers: v.request.headers ?? {} }), v);
    expect(calls).toEqual(name === "unauthorized" ? [] : [["list"]]);
  });

  it("a cross-site read is 403 before the port", async () => {
    const headers = { ...LIST[0]!.request.headers, "sec-fetch-site": "cross-site" };
    expect((await fetch(await start(), { headers })).status).toBe(403);
    expect(calls).toEqual([]);
  });

  it.each([
    ["an answer outside the contract", { status: "ok", units: [{ unitId: "Alfa", record: null }] }],
    ["a read refused as invalid", { status: "invalid_input" }],
    ["a read refused as a conflict", { status: "conflict" }],
  ])("%s is 503", async (_what, value) => {
    answer = async () => value;
    const got = await fetch(await start(), { headers: LIST[0]!.request.headers ?? {} });
    expect(got.status).toBe(503);
  });
});

describe("institution.admin-ai-record.put", () => {
  it.each(PUBLISH.map((v) => [v.name, v] as const))("vector %s", async (_name, v) => {
    answer = answerFor(v, { status: "written", version: v.response.body["version"] });
    await expectVector(await send(await start(), "PUT", v), v);
    const { unitId, expectedVersion, documents, items } = v.request.body ?? {};
    expect(calls).toEqual(
      reachesPort(v) ? [["publish", unitId, expectedVersion, { documents, items }]] : [],
    );
  });

  it("takes the largest record the contract allows, in letters of two bytes", async () => {
    const [first] = PUBLISH;
    const items = first!.request.body!["items"] as object[];
    const body = {
      ...first!.request.body,
      items: Array.from({ length: 100 }, () => ({ ...items[0], text: "č".repeat(2000) })),
    };
    answer = async () => ({ status: "written", version: 1 });
    const got = await send(await start(), "PUT", {
      ...first!,
      request: { ...first!.request, body },
    });
    expect(got.status).toBe(200);
  });
});

describe("institution.admin-ai-record-check.post", () => {
  it.each(CHECK.map((v) => [v.name, v] as const))("vector %s", async (_name, v) => {
    answer = answerFor(v, { status: "written", checkedAt: v.response.body["checkedAt"] });
    await expectVector(await send(`${await start()}/check`, "POST", v), v);
    const { unitId, version } = v.request.body ?? {};
    expect(calls).toEqual(reachesPort(v) ? [["check", unitId, version]] : []);
  });
});
