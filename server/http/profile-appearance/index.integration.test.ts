// Real HTTP pipeline over a fake transaction. Row ownership is tested in pgTAP 551.
import { readFileSync } from "node:fs";

import { afterEach, describe, expect, it } from "vitest";

import type { ActorTransaction, WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, type Running, startServer } from "../index.ts";

import { createProfileAppearanceRoutes } from "./index.ts";

type Vector = {
  name: string;
  kind: string;
  code?: string;
  request: { headers?: Record<string, string>; body?: Record<string, unknown>; rawBody?: string };
  response: { status: number; body: Record<string, unknown> };
};
const load = (id: string) =>
  (
    JSON.parse(
      readFileSync(new URL(`../../contracts/vectors/${id}.json`, import.meta.url), "utf8"),
    ) as { vectors: Vector[] }
  ).vectors;
const GET = load("profile.appearance.get");
const PUT = load("profile.appearance.put");
const ORIGIN = "https://ductura.example.invalid";
const PATH = "/api/v1/profile/appearance";

let running: Running | undefined;
const queries: { text: string; values: readonly unknown[] | undefined }[] = [];
const touched: string[] = [];
let answer: (text: string, values: readonly unknown[] | undefined) => unknown = () => ({
  rows: [{ revision: 0, data: "" }],
});

async function start(): Promise<string> {
  const withActor = (async (
    _token: string | null | undefined,
    fn: (tx: ActorTransaction) => unknown,
  ) =>
    fn({
      async query(text: string, values?: readonly unknown[]) {
        queries.push({ text, values });
        return answer(text, values);
      },
    } as unknown as ActorTransaction)) as unknown as WithActor;
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: createProfileAppearanceRoutes({
      withActor,
      recordActivity: async (token) => {
        touched.push(token);
      },
    }),
  });
  return `http://127.0.0.1:${running.port}${PATH}`;
}

afterEach(async () => {
  queries.length = 0;
  touched.length = 0;
  answer = () => ({ rows: [{ revision: 0, data: "" }] });
  await running?.close();
  running = undefined;
});

const send = (url: string, v: Vector, init: RequestInit = {}) =>
  fetch(url, { headers: v.request.headers ?? {}, ...init });
const put = (url: string, v: Vector, body?: unknown) =>
  send(url, v, {
    method: "PUT",
    body:
      body === undefined
        ? (v.request.rawBody ?? JSON.stringify(v.request.body))
        : JSON.stringify(body),
  });
const problem = async (got: Response) => ((await got.json()) as { code: string }).code;

const saved = PUT.find((v) => v.name === "saved")!;
const blank = GET.find((v) => v.name === "none-set")!;
const echo = (_text: string, values: readonly unknown[] | undefined) => ({
  rows: [{ revision: Number(values?.[0]) + 1, data: values?.[1] }],
});

describe("profile.appearance", () => {
  it("reads only through the session and increments the expected revision on write", async () => {
    const base = await start();
    const empty = await send(base, blank);
    expect(empty.status).toBe(200);
    expect(await empty.json()).toEqual(blank.response.body);
    expect(empty.headers.get("cache-control")).toContain("no-store");
    answer = echo;
    const result = await put(base, saved);
    expect(result.status).toBe(200);
    expect(await result.json()).toEqual(saved.response.body);
    expect(touched).toHaveLength(1);
    expect(queries).toEqual([
      { text: "SELECT * FROM identity.my_appearance()", values: [] },
      {
        text: "SELECT * FROM identity.set_my_appearance($1::integer, $2::text)",
        values: [0, '{"version":1}'],
      },
    ]);
  });

  it("rejects unauthenticated or foreign writes and invalid documents before any query", async () => {
    const base = await start();
    expect(
      (
        await send(
          base,
          GET.find((v) => v.name === "unauthorized")!,
        )
      ).status,
    ).toBe(401);
    for (const v of PUT.filter(
      (row) =>
        [
          "unauthorized",
          "origin-mismatch",
          "origin-missing",
          "cross-site",
          "invalid_json",
          "invalid_input",
          "unsupported_media_type",
        ].includes(row.code ?? "") ||
        ["origin-missing", "origin-mismatch", "cross-site"].includes(row.name),
    )) {
      expect((await put(base, v)).status, v.name).toBe(v.response.status);
    }
    for (const data of [
      "",
      "[]",
      "false",
      "{}",
      "bad",
      '{"version":"1"}',
      '{"version":1,"x":"' + "č".repeat(262144) + '"}',
    ]) {
      expect((await put(base, saved, { revision: 0, data })).status).toBe(422);
    }
    expect(queries).toEqual([]);
    expect(touched).toEqual([]);
  });

  it("accepts exactly 512 KiB after UTF-8 encoding", async () => {
    const prefix = '{"version":1,"x":"';
    const data = prefix + "a".repeat(524288 - prefix.length - 2) + '"}';
    answer = echo;
    const got = await put(await start(), saved, { revision: 7, data });
    expect(got.status).toBe(200);
    expect(await got.json()).toEqual({ revision: 8, data });
  });

  it.each([
    ["ZD401", "unauthorized", 401],
    ["ZD409", "conflict", 409],
    ["ZD422", "invalid_input", 422],
    ["OTHER", "unavailable", 503],
  ] as const)("maps %s without extending the session", async (code, name, status) => {
    answer = () => {
      throw Object.assign(new Error("test"), { code });
    };
    const got = await put(await start(), saved);
    expect([got.status, await problem(got)]).toEqual([status, name]);
    expect(touched).toEqual([]);
  });

  it("refuses a response with an invalid revision or document", async () => {
    const base = await start();
    answer = () => ({ rows: [{ revision: 1, data: "broken" }] });
    expect((await send(base, blank)).status).toBe(503);
    answer = () => ({ rows: [{ revision: 7, data: '{"version":1}' }] });
    expect((await put(base, saved)).status).toBe(503);
    expect(touched).toEqual([]);
  });
});
