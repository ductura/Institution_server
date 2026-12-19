// GET and PUT /api/v1/profile/away (POST-SRV-ODSUTNOST) on a real server with the real pipeline and
// the real away port, over a fake withActor: the vectors of both contracts, the 422 before the
// database, the codes of the database mapped to statuses, 503 for a throw or an answer outside the
// contract, the body limit and the session activity only after an accepted PUT. Who may is the
// database's (db/main/tests/410-user-away.sql). All values are invented.
import { readFileSync } from "node:fs";

import { afterEach, describe, expect, it } from "vitest";

import { createAwayPort, type ActorTransaction, type WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, type Running, startServer } from "../index.ts";

import { createProfileAwayRoutes } from "./index.ts";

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
const GET = load("profile.away.get");
const PUT = load("profile.away.put");
const ORIGIN = "https://ductura.example.invalid";
const PATH = "/api/v1/profile/away";

type Period = { startsAt: string; endsAt: string; note: string };

let running: Running | undefined;
const queries: { text: string; values: readonly unknown[] | undefined }[] = [];
const touched: string[] = [];
let answer: (text: string, values: readonly unknown[] | undefined) => unknown = () => ({
  rows: [],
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
    routes: createProfileAwayRoutes({
      port: createAwayPort(withActor),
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
  answer = () => ({ rows: [] });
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
/** The database's row for an answer body: no row for no period. */
const rowsOf = (body: Record<string, unknown>) => {
  const away = body.away as Period | null;
  return { rows: away === null ? [] : [{ ...away, active: body.active }] };
};
const written = () => PUT.find((x) => x.name === "set")!;
const PERIOD = written().request.body!.away as Period;

describe("profile.away.get", () => {
  it.each(["none", "active", "not-yet-started"])("answers vector %s", async (name) => {
    const v = GET.find((x) => x.name === name)!;
    answer = () => rowsOf(v.response.body);
    const got = await send(await start(), v);
    expect(got.status).toBe(200);
    expect(await got.json()).toEqual(v.response.body);
    expect(queries).toHaveLength(1);
    expect(queries[0]!.text).toContain("FROM identity.my_away()");
    expect(touched).toEqual([]);
  });

  it("answers no cookie 401 before the database, ZD401 401, a throw 503", async () => {
    const base = await start();
    const un = GET.find((v) => v.name === "unauthorized")!;
    expect((await send(base, un)).status).toBe(401);
    expect(queries).toEqual([]);
    const v = GET.find((x) => x.name === "none")!;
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
    const v = GET.find((x) => x.name === "none")!;
    const base = await start();
    for (const row of [
      { ...PERIOD, note: "", active: true },
      { ...PERIOD, note: "a".repeat(501), active: true },
      { ...PERIOD, active: "true" },
    ]) {
      answer = () => ({ rows: [row] });
      expect((await send(base, v)).status).toBe(503);
    }
  });
});

describe("profile.away.put", () => {
  it.each(["set", "set-ahead", "cleared"])("writes vector %s and answers it", async (name) => {
    const v = PUT.find((x) => x.name === name)!;
    answer = () => rowsOf(v.response.body);
    const got = await put(await start(), v);
    expect(got.status).toBe(200);
    expect(await got.json()).toEqual(v.response.body);
    expect(queries).toHaveLength(1);
    expect(queries[0]!.text).toContain("identity.set_my_away(");
    // Only the period goes to the database; never an identity.
    const away = v.request.body!.away as Period | null;
    expect(queries[0]!.values).toEqual(
      away === null ? [null, null, null] : [away.startsAt, away.endsAt, away.note],
    );
  });

  it("records session activity only for an accepted PUT", async () => {
    answer = () => rowsOf(written().response.body);
    const base = await start();
    expect((await put(base, written())).status).toBe(200);
    await new Promise((r) => setTimeout(r, 20));
    expect(touched).toHaveLength(1);
    const before = touched.length;
    expect((await put(base, written(), { away: { ...PERIOD, note: "" } })).status).toBe(422);
    answer = () => {
      throw Object.assign(new Error("x"), { code: "ZD422" });
    };
    expect((await put(base, written())).status).toBe(422);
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
    ["a key more", { away: PERIOD, extra: 1 }],
    ["a key more in the period", { away: { ...PERIOD, userId: "x" } }],
    ["no away key", {}],
    ["an empty note", { away: { ...PERIOD, note: "" } }],
    ["a note of 501 characters", { away: { ...PERIOD, note: "a".repeat(501) } }],
    ["a note with NUL", { away: { ...PERIOD, note: "Izmišljeno\u0000" } }],
    ["a date without milliseconds", { away: { ...PERIOD, startsAt: "2026-12-21T08:00:00Z" } }],
    ["a date with an offset", { away: { ...PERIOD, endsAt: "2026-12-28T09:00:00.000+01:00" } }],
    ["a number for a date", { away: { ...PERIOD, startsAt: 0 } }],
    ["a list", [PERIOD]],
  ])("answers %s 422 before the database", async (_what, body) => {
    const got = await put(await start(), written(), body);
    expect([got.status, await problem(got)]).toEqual([422, "invalid_input"]);
    expect(queries).toEqual([]);
  });

  it("passes a note of exactly 500 characters, with line breaks and markup as plain text", async () => {
    answer = (_text, values) => ({
      rows: [{ startsAt: values?.[0], endsAt: values?.[1], note: values?.[2], active: true }],
    });
    const note = `Izmišljeno:\n<b>${"x".repeat(481)}</b>`;
    expect(note).toHaveLength(500);
    const got = await put(await start(), written(), { away: { ...PERIOD, note } });
    expect(got.status).toBe(200);
    expect(((await got.json()) as { away: Period }).away.note).toBe(note);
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

  it("answers a body over 4096 bytes 413 before the database", async () => {
    const got = await put(await start(), written(), { away: PERIOD, pad: "x".repeat(4100) });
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
