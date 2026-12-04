// GET and PUT /api/v1/me/pins (SRV-ME-PINS) on a real server with the real
// pipeline, over a fake withActor: the vectors of both contracts, the 422 codes
// before the database, the codes of the database mapped to statuses and 503
// for a throw or an answer outside the contract. Who may is the database's
// (db/main/tests/315-me-pins.sql). All values are invented.
import { readFileSync } from "node:fs";

import { afterEach, describe, expect, it } from "vitest";

import type { ActorTransaction, WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, type Running, startServer } from "../index.ts";

import { createMePinsRoutes } from "./index.ts";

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
const GET = load("me.pins.get");
const PUT = load("me.pins.put");
const ORIGIN = "https://ductura.example.invalid";
const PATH = "/api/v1/me/pins";

let running: Running | undefined;
const queries: { text: string; values: readonly unknown[] | undefined }[] = [];
let answer: (text: string, values: readonly unknown[] | undefined) => unknown = () => ({
  rows: [{ pins: [] }],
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
    routes: createMePinsRoutes({ withActor }),
  });
  return `http://127.0.0.1:${running.port}${PATH}`;
}

afterEach(async () => {
  queries.length = 0;
  answer = () => ({ rows: [{ pins: [] }] });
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
// The database answers the list it was given, as identity.set_my_pins does.
const echo = (_text: string, values: readonly unknown[] | undefined) => ({
  rows: [{ pins: JSON.parse(String(values?.[0])) as unknown }],
});

describe("me.pins.get", () => {
  it.each(["nothing-pinned", "pins-kept"])("answers vector %s", async (name) => {
    const v = GET.find((x) => x.name === name)!;
    answer = () => ({ rows: [{ pins: v.response.body.pins }] });
    const got = await send(await start(), v);
    expect(got.status).toBe(200);
    expect(got.headers.get("cache-control")).toBe("no-store");
    expect(await got.json()).toEqual(v.response.body);
    expect(queries.map((q) => q.text)).toEqual(["SELECT identity.my_pins() AS pins"]);
  });

  it("answers no cookie 401 before the database, ZD401 401, a throw 503", async () => {
    const base = await start();
    const un = GET.find((v) => v.name === "unauthorized")!;
    expect((await send(base, un)).status).toBe(401);
    expect(queries).toEqual([]);
    const v = GET.find((x) => x.name === "nothing-pinned")!;
    answer = () => {
      throw Object.assign(new Error("x"), { code: "ZD401" });
    };
    const closed = await send(base, v);
    expect([closed.status, await problem(closed)]).toEqual([401, "unauthorized"]);
    answer = () => {
      throw new Error("izmisljena greska");
    };
    expect((await send(base, v)).status).toBe(503);
  });

  it("answers a stored value outside the contract 503, never a partial list", async () => {
    const v = GET.find((x) => x.name === "nothing-pinned")!;
    answer = () => ({ rows: [{ pins: [{ href: "//izmisljeno.example.invalid", label: "x" }] }] });
    expect((await send(await start(), v)).status).toBe(503);
    answer = () => ({ rows: [{ pins: "nije popis" }] });
    expect((await send(await start(), v)).status).toBe(503);
  });
});

describe("me.pins.put", () => {
  it.each(["written", "five-places", "cleared"])(
    "writes vector %s and answers it",
    async (name) => {
      const v = PUT.find((x) => x.name === name)!;
      answer = echo;
      const got = await put(await start(), v);
      expect(got.status).toBe(200);
      expect(await got.json()).toEqual(v.response.body);
      expect(queries.map((q) => q.text)).toEqual([
        "SELECT identity.set_my_pins($1::jsonb) AS pins",
      ]);
      // Only the list goes to the database, in its order; never an identity.
      expect(JSON.parse(String(queries[0]!.values![0]))).toEqual(v.request.body!.pins);
      expect(queries[0]!.values).toHaveLength(1);
    },
  );

  const refusals = PUT.filter((v) => v.response.status === 422);
  it.each(refusals.map((v) => [v.name, v] as const))(
    "answers vector %s 422 with its code, before the database",
    async (_name, v) => {
      const got = await put(await start(), v);
      expect(got.status).toBe(422);
      expect(await got.json()).toEqual({
        ...v.response.body,
        requestId: got.headers.get("x-request-id"),
      });
      expect(queries).toEqual([]);
    },
  );

  it("names each refused field: more than five, a bad href, a bad label", () => {
    const codes = new Set(refusals.map((v) => v.code));
    expect([...codes].sort()).toEqual([
      "invalid_input",
      "invalid_pin_href",
      "invalid_pin_label",
      "too_many_pins",
    ]);
  });

  it.each([
    ["ZD401", "unauthorized", 401],
    ["ZD422", "invalid_input", 422],
    ["XX000", "unavailable", 503],
  ])("maps %s to %s", async (sqlstate, code, http) => {
    answer = () => {
      throw Object.assign(new Error("x"), { code: sqlstate });
    };
    const got = await put(
      await start(),
      PUT.find((x) => x.name === "written")!,
    );
    expect(got.status).toBe(http);
    expect(await problem(got)).toBe(code);
  });

  // U-04: a label of 60 code points outside the BMP (120 UTF-16 units) is kept and read back.
  it("writes and reads a label of 60 supplementary characters", async () => {
    const pins = [{ href: "/kolegiji", label: "\u{1D49C}".repeat(60) }];
    const v = PUT.find((x) => x.name === "written")!;
    answer = echo;
    const base = await start();
    const written = await put(base, v, { pins });
    expect([written.status, await written.json()]).toEqual([200, { pins }]);
    answer = () => ({ rows: [{ pins }] });
    const read = await send(
      base,
      GET.find((x) => x.name === "nothing-pinned")!,
    );
    expect([read.status, await read.json()]).toEqual([200, { pins }]);
    const tooLong = await put(base, v, {
      pins: [{ href: "/kolegiji", label: "\u{1D49C}".repeat(61) }],
    });
    expect([tooLong.status, await problem(tooLong)]).toEqual([422, "invalid_pin_label"]);
  });

  // A lone surrogate would fail in PostgreSQL (22P02) and answer 503; the route
  // refuses it first, 422 invalid_pin_label, wherever it stands in the label.
  it.each(["Kolegiji\ud800", "\udc00Kolegiji", "Kole\ud800\ud800giji"])(
    "answers the lone surrogate in %j 422 before the database",
    async (label) => {
      const v = PUT.find((x) => x.name === "written")!;
      const got = await put(await start(), v, { pins: [{ href: "/kolegiji", label }] });
      expect([got.status, await problem(got)]).toEqual([422, "invalid_pin_label"]);
      expect(queries).toEqual([]);
    },
  );

  it("answers no cookie 401, a wrong type 415 and broken JSON 400, before the database", async () => {
    const base = await start();
    for (const name of ["unauthorized", "unsupported-media-type", "invalid-json"]) {
      const v = PUT.find((x) => x.name === name)!;
      const got = await put(base, v);
      expect([name, got.status]).toEqual([name, v.response.status]);
    }
    expect(queries).toEqual([]);
  });
});
