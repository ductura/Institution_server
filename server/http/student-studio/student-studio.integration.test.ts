// STUDIO-UGR-S7 (docs/contracts/student-studio-v1.md): the student's notebook
// routes over a fake database, after teacher-studio.integration.test.ts, and
// every vector of both routes. Every person, work and text is invented.
import { readFileSync } from "node:fs";

import { Value } from "@sinclair/typebox/value";
import { afterEach, expect, it, vi } from "vitest";

import {
  STUDIO_STATE_BYTES,
  studentStudioGet,
  studentStudioPut,
  type VectorFile,
} from "../../contracts/index.ts";
import type { WithActor } from "../../database/index.ts";
import { principalScope } from "../../session/index.ts";
import { createDatabases, createLayers, startServer, type Running } from "../index.ts";

import { createStudentStudioRoutesFor } from "./index.ts";

const ORIGIN = "https://ductura.example.invalid";
const TOKEN = "E".repeat(43);
const COOKIE = `__Host-ductus_session=${TOKEN}`;
const DOCUMENT = "izmisljeni-rad-0001";
const HEADERS = { cookie: COOKIE, origin: ORIGIN, "content-type": "application/json" };
const ACTOR = {
  userId: "3f2b77f9-75eb-4a08-82e7-9dead1f54043",
  institutionId: "8c41d0e2-5b7a-4f19-9a3e-1d2c3b4a5f60",
};
const EMPTY = {
  revision: 0,
  state: "{}",
  scope: principalScope(ACTOR.userId, ACTOR.institutionId),
};

let running: Running | undefined;
afterEach(async () => {
  await running?.close();
  running = undefined;
});

type Query = (sql: string, values?: readonly unknown[]) => Promise<object[]>;
/** The row app.current_actor() gives, in the database's column names. */
const rowOf = (actor: { userId?: string | null; institutionId?: string | null }) =>
  Object.fromEntries([
    ["user_id", actor.userId],
    ["institution_id", actor.institutionId],
  ]);

async function fixture(
  query: Query,
  actor: { userId?: string | null; institutionId?: string | null } = ACTOR,
) {
  const operation = vi.fn(query);
  const identity = vi.fn(() => [rowOf(actor)]);
  const withActor: WithActor = async (token, run) => {
    expect(token).toBe(TOKEN);
    return run({
      async query<Row>(sql: string, values?: readonly unknown[]) {
        if (sql.includes("touch_current_session")) return { rows: [] as Row[], rowCount: 0 };
        const rows = sql.includes("current_actor()") ? identity() : await operation(sql, values);
        return { rows: rows as Row[], rowCount: rows.length };
      },
    });
  };
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: createStudentStudioRoutesFor({ withActor }),
  });
  const url = `http://127.0.0.1:${running.port}/api/v1/works/${DOCUMENT}/studio`;
  return { url, operation, identity };
}

const get = (url: string) => fetch(url, { headers: { cookie: COOKIE } });
const put = (url: string, body: unknown, headers: Record<string, string> = HEADERS) =>
  fetch(url, { method: "PUT", headers, body: JSON.stringify(body) });
const refusal = (code: string) => Object.assign(new Error("refused"), { code });

it("round-trips an object privately and rejects a stale second save (T1)", async () => {
  let snapshot = { state: "{}", revision: "0" };
  const { url, operation } = await fixture(async (sql, values) => {
    if (sql.includes("save_student_studio(")) {
      if (Number(snapshot.revision) !== values?.[1]) throw refusal("ZD409");
      snapshot = { state: String(values?.[2]), revision: String(Number(snapshot.revision) + 1) };
    }
    return [snapshot];
  });
  const first = await get(url);
  expect(first.headers.get("cache-control")).toContain("no-store");
  expect(await first.json()).toEqual(EMPTY);
  const change = { ...EMPTY, state: JSON.stringify({ dnevnik: ["Odabrati temu."] }) };
  const saved = await put(url, change);
  expect(saved.status).toBe(200);
  expect(await saved.json()).toEqual({ ...change, revision: 1 });
  expect(operation).toHaveBeenCalledWith(expect.stringContaining("get_student_studio("), [
    DOCUMENT,
  ]);
  expect(operation).toHaveBeenCalledWith(expect.stringContaining("save_student_studio("), [
    DOCUMENT,
    0,
    change.state,
  ]);
  expect((await put(url, EMPTY)).status).toBe(409);
  const second = await put(url, { ...EMPTY, revision: 1 });
  expect(await second.json()).toEqual({ ...EMPTY, revision: 2 });
  expect(operation).not.toHaveBeenCalledWith(
    expect.stringContaining("teacher_studio"),
    expect.anything(),
  );
});

it("a changed account is 409 on the own work and never reaches the save (T5)", async () => {
  const { url, operation } = await fixture(async () => [{ revision: "3", state: "{}" }]);
  const answer = await put(url, { ...EMPTY, scope: "b".repeat(64) });
  expect(answer.status).toBe(409);
  expect(await answer.json()).toMatchObject({ code: "conflict" });
  expect(operation).toHaveBeenCalledTimes(1);
  expect(operation).toHaveBeenCalledWith(expect.stringContaining("get_student_studio("), [
    DOCUMENT,
  ]);
});

it("a changed account on someone else's work keeps the 404 of an unknown work", async () => {
  const { url, operation } = await fixture(async () => {
    throw refusal("ZD403");
  });
  const answer = await put(url, { ...EMPTY, scope: "b".repeat(64) });
  expect(answer.status).toBe(404);
  expect(operation).not.toHaveBeenCalledWith(
    expect.stringContaining("save_student_studio("),
    expect.anything(),
  );
});

it("checks session, origin, content type, path and JSON framing before querying", async () => {
  const { url, identity } = await fixture(async () => []);
  expect((await fetch(url)).status).toBe(401);
  expect(
    (await put(url, EMPTY, { origin: ORIGIN, "content-type": "application/json" })).status,
  ).toBe(401);
  expect((await put(url, EMPTY, { ...HEADERS, origin: "https://other.invalid" })).status).toBe(403);
  expect((await put(url, EMPTY, { ...HEADERS, "content-type": "text/plain" })).status).toBe(415);
  expect((await fetch(url, { method: "PUT", headers: HEADERS, body: "{" })).status).toBe(400);
  expect((await get(url.replace(DOCUMENT, "%20razmak"))).status).toBe(404);
  expect(identity).not.toHaveBeenCalled();
});

it("rejects malformed, oversized, non-object or media-carrying state (T4)", async () => {
  const { url, identity } = await fixture(async () => []);
  for (const body of [
    null,
    [],
    {},
    { revision: 0, state: "{}" },
    { ...EMPTY, owner: "other" },
    { ...EMPTY, scope: "A".repeat(64) },
    { ...EMPTY, scope: "a".repeat(63) },
    ...[-1, 0.5, Number.MAX_SAFE_INTEGER, "0"].map((revision) => ({ ...EMPTY, revision })),
    ...[
      null,
      {},
      "null",
      "[]",
      "false",
      "42",
      '"text"',
      "{x}",
      JSON.stringify({ a: "č".repeat(STUDIO_STATE_BYTES / 2) }),
      JSON.stringify({ creative: { voice: [{ clip: "data:audio/webm;base64,GkXfo59C" }] } }),
      JSON.stringify({ slika: "DATA:image/png;BASE64,iVBORw0KGgo=" }),
      '{"zvuk":"data\\u003aaudio/webm\\u003bbase64,GkXf"}',
      '{"a":"\\u0000"}',
    ].map((state) => ({ ...EMPTY, state })),
  ]) {
    expect((await put(url, body)).status).toBe(422);
  }
  expect(identity).not.toHaveBeenCalled();
});

it("accepts exactly 256 KiB in UTF-8 and the words data: and base64 as text", async () => {
  const state = JSON.stringify({ a: "č".repeat((STUDIO_STATE_BYTES - 8) / 2) });
  expect(Buffer.byteLength(state)).toBe(STUDIO_STATE_BYTES);
  const text = JSON.stringify({ izvor: "data: tablica 2", kodiranje: "base64" });
  let last = "{}";
  const { url } = await fixture(async (_sql, values) => {
    if (values?.[2] !== undefined) last = String(values[2]);
    return [{ revision: "1", state: last }];
  });
  expect((await put(url, { ...EMPTY, state })).status).toBe(200);
  expect((await put(url, { ...EMPTY, state: text })).status).toBe(200);
});

it.each([
  [{ userId: null, institutionId: null }, 401],
  [{}, 401],
] as const)("an actor without a session is 401 before the notebook %#", async (actor, status) => {
  const { url, operation } = await fixture(async () => [], actor);
  expect((await get(url)).status).toBe(status);
  expect((await put(url, EMPTY)).status).toBe(status);
  expect(operation).not.toHaveBeenCalled();
});

it("an actor that cannot be read is 503", async () => {
  const { url, identity, operation } = await fixture(async () => []);
  identity.mockImplementation(() => {
    throw new Error("down");
  });
  expect((await get(url)).status).toBe(503);
  expect((await put(url, EMPTY)).status).toBe(503);
  expect(operation).not.toHaveBeenCalled();
});

it("maps work refusals and never returns a malformed row", async () => {
  const codes = ["ZD401", "ZD403", "ZD403", "ZD422", "ZD409", "XX000"];
  const { url } = await fixture(async () => {
    const code = codes.shift();
    if (code) throw refusal(code);
    return [{ revision: "1", state: "[]" }];
  });
  expect((await get(url)).status).toBe(401);
  expect((await get(url)).status).toBe(404);
  expect((await put(url, EMPTY)).status).toBe(404);
  expect((await put(url, EMPTY)).status).toBe(422);
  expect((await put(url, EMPTY)).status).toBe(409);
  expect((await put(url, EMPTY)).status).toBe(503);
  expect((await get(url)).status).toBe(503);
});

it("every vector answer of both routes matches its contract (T9)", () => {
  for (const route of [studentStudioGet, studentStudioPut]) {
    const file = JSON.parse(
      readFileSync(new URL(`../../contracts/vectors/${route.id}.json`, import.meta.url), "utf8"),
    ) as VectorFile;
    const codes = new Set(file.vectors.filter((v) => v.kind === "error").map((v) => v.code));
    for (const spec of route.errors) expect(codes).toContain(spec.code);
    for (const vector of file.vectors.filter((v) => v.kind === "success")) {
      expect(Value.Check(route.responses[0]!.body!, vector.response.body)).toBe(true);
    }
  }
});
