// RITAM-ROK-SRV: the two routes of the faculty's rhythm switch on a real server with the real
// pipeline, over a fake port: the success and refusal vectors of each contract, what reaches the port
// (nothing for a body the contract refuses) and 503 for an answer outside the contract. The framing
// vectors (origin, size, stream) belong to the shared layers and are covered by their own tests. All
// values are invented.
import { readFileSync } from "node:fs";

import { afterEach, describe, expect, it } from "vitest";

import type { RhythmUnits } from "../../database/index.ts";
import { createDatabases, createLayers, type Running, startServer } from "../index.ts";

import { createRhythmUnitRoutes } from "./index.ts";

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
const vectors = (route: string) =>
  (
    JSON.parse(
      readFileSync(new URL(`../../contracts/vectors/${route}.json`, import.meta.url), "utf8"),
    ) as { vectors: Vector[] }
  ).vectors;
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
const LIST = vectors("institution.admin-rhythm-units.get");
const SET = vectors("institution.admin-rhythm-unit.put").filter((v) => !FRAMING.has(v.name));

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
    routes: createRhythmUnitRoutes({
      list: record("list"),
      set: record("set"),
    } as unknown as RhythmUnits),
  });
  return `http://127.0.0.1:${running.port}/api/v1/institution/admin/input-rhythm`;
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

describe("institution.admin-rhythm-units.get", () => {
  it.each(LIST.map((v) => [v.name, v] as const))("vector %s", async (name, v) => {
    answer = answerFor(v, { status: "ok", ...v.response.body });
    await expectVector(await fetch(await start(), { headers: v.request.headers ?? {} }), v);
    expect(calls).toEqual(name === "unauthorized" ? [] : [["list"]]);
  });

  it("a cross-site read is 403 before the port", async () => {
    const headers = { ...LIST[0]!.request.headers, "sec-fetch-site": "cross-site" };
    expect((await fetch(await start(), { headers })).status).toBe(403);
    expect(calls).toEqual([]);
  });

  it.each([
    ["an answer outside the contract", { status: "ok", units: [{ unitId: "Alfa" }] }],
    ["a read refused as invalid", { status: "invalid_input" }],
  ])("%s is 503", async (_what, value) => {
    answer = async () => value;
    const got = await fetch(await start(), { headers: LIST[0]!.request.headers ?? {} });
    expect(got.status).toBe(503);
  });
});

describe("institution.admin-rhythm-unit.put", () => {
  const BEFORE_PORT = [
    "enabled-not-boolean",
    "enabled-missing",
    "unit-malformed",
    "extra-field",
    "invalid-json",
    "unsupported-media-type",
    "unauthorized",
  ];
  const put = (base: string, v: Vector) =>
    fetch(base, {
      method: "PUT",
      headers: v.request.headers ?? {},
      body: v.request.rawBody ?? JSON.stringify(v.request.body),
    });

  it("covers every vector but the framing ones", () => {
    expect(SET).toHaveLength(12);
  });

  it.each(SET.map((v) => [v.name, v] as const))("vector %s", async (name, v) => {
    answer = answerFor(v, { status: "written" });
    await expectVector(await put(await start(), v), v);
    const body = v.request.body as { unitId: string | null; enabled: boolean };
    expect(calls).toEqual(BEFORE_PORT.includes(name) ? [] : [["set", body.unitId, body.enabled]]);
  });
});
