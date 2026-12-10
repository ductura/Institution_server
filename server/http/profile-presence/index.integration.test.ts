// GET and PUT /api/v1/profile/presence (SRV-STANJE) on a real server with the
// real pipeline, over a fake withActor: the vectors of both contracts, the 422
// before the database, the codes of the database mapped to statuses, 503 for a
// throw or an answer outside the contract, the body limit and the session
// activity only after an accepted PUT. Who may is the database's
// (db/main/tests/334-user-presence.sql). All values are invented.
import { readFileSync } from "node:fs";

import { afterEach, describe, expect, it } from "vitest";

import type { ActorTransaction, WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, type Running, startServer } from "../index.ts";

import { createProfilePresenceRoutes } from "./index.ts";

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
const GET = load("profile.presence.get");
const PUT = load("profile.presence.put");
const ORIGIN = "https://ductura.example.invalid";
const PATH = "/api/v1/profile/presence";

let running: Running | undefined;
const queries: { text: string; values: readonly unknown[] | undefined }[] = [];
const touched: string[] = [];
let answer: (text: string, values: readonly unknown[] | undefined) => unknown = () => ({
  rows: [{ status: null }],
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
    routes: createProfilePresenceRoutes({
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
  answer = () => ({ rows: [{ status: null }] });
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
// The database answers the state it was given, as identity.set_my_presence does.
const echo = (_text: string, values: readonly unknown[] | undefined) => ({
  rows: [{ status: values?.[0] }],
});
const written = () => PUT.find((x) => x.name === "set-busy")!;

describe("profile.presence.get", () => {
  it.each(["none-set", "busy"])("answers vector %s", async (name) => {
    const v = GET.find((x) => x.name === name)!;
    answer = () => ({ rows: [{ status: v.response.body.status }] });
    const got = await send(await start(), v);
    expect(got.status).toBe(200);
    expect(await got.json()).toEqual(v.response.body);
    expect(queries.map((q) => q.text)).toEqual(["SELECT identity.my_presence() AS status"]);
    expect(touched).toEqual([]);
  });

  it("answers no cookie 401 before the database, ZD401 401, a throw 503", async () => {
    const base = await start();
    const un = GET.find((v) => v.name === "unauthorized")!;
    expect((await send(base, un)).status).toBe(401);
    expect(queries).toEqual([]);
    const v = GET.find((x) => x.name === "none-set")!;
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

  it("answers a stored value outside the contract 503", async () => {
    const v = GET.find((x) => x.name === "none-set")!;
    const base = await start();
    for (const status of ["offline", 1, {}]) {
      answer = () => ({ rows: [{ status }] });
      expect((await send(base, v)).status).toBe(503);
    }
  });
});

describe("profile.presence.put", () => {
  it.each(["set-busy", "set-away", "set-online", "cleared"])(
    "writes vector %s and answers it",
    async (name) => {
      const v = PUT.find((x) => x.name === name)!;
      answer = echo;
      const got = await put(await start(), v);
      expect(got.status).toBe(200);
      expect(await got.json()).toEqual(v.response.body);
      expect(queries.map((q) => q.text)).toEqual([
        "SELECT identity.set_my_presence($1::text) AS status",
      ]);
      // Only the state goes to the database; never an identity.
      expect(queries[0]!.values).toEqual([v.request.body!.status]);
    },
  );

  it("records session activity only for an accepted PUT", async () => {
    answer = echo;
    const base = await start();
    const ok = await put(base, written());
    expect(ok.status).toBe(200);
    await new Promise((r) => setTimeout(r, 20));
    expect(touched).toHaveLength(1);
    const before = touched.length;
    const bad = await put(base, written(), { status: "offline" });
    expect(bad.status).toBe(422);
    answer = () => {
      throw new Error("x");
    };
    expect((await put(base, written())).status).toBe(503);
    await new Promise((r) => setTimeout(r, 20));
    expect(touched).toHaveLength(before);
  });

  const refusals = PUT.filter((v) => v.response.status === 422);
  it.each(refusals.map((v) => [v.name, v] as const))(
    "answers vector %s 422, before the database",
    async (_name, v) => {
      const got = await put(await start(), v);
      expect(got.status).toBe(422);
      expect(await problem(got)).toBe("invalid_input");
      expect(queries).toEqual([]);
    },
  );

  it.each([
    ["a key more", { status: "busy", extra: 1 }],
    ["another word", { status: "offline" }],
    ["upper case", { status: "BUSY" }],
    ["a missing key", {}],
    ["a wrong key", { state: "busy" }],
    ["a number", { status: 0 }],
    ["a list", ["busy"]],
  ])("answers %s 422 before the database", async (_what, body) => {
    const got = await put(await start(), written(), body);
    expect([got.status, await problem(got)]).toEqual([422, "invalid_input"]);
    expect(queries).toEqual([]);
  });

  it.each([
    ["ZD401", "unauthorized", 401],
    ["ZD422", "invalid_input", 422],
    ["XX000", "unavailable", 503],
  ])("maps %s to %s", async (sqlstate, code, http) => {
    answer = () => {
      throw Object.assign(new Error("x"), { code: sqlstate });
    };
    const got = await put(await start(), written());
    expect(got.status).toBe(http);
    expect(await problem(got)).toBe(code);
  });

  it("answers a state of the database outside the contract 503", async () => {
    answer = () => ({ rows: [{ status: "offline" }] });
    expect((await put(await start(), written())).status).toBe(503);
  });

  it("answers a body over 256 bytes 413 before the database", async () => {
    const got = await put(await start(), written(), { status: "busy", pad: "x".repeat(300) });
    expect(got.status).toBe(413);
    expect(queries).toEqual([]);
  });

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
