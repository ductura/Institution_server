import { afterEach, expect, it, vi } from "vitest";

import { ROUTES, STUDIO_STATE_BYTES } from "../../contracts/index.ts";
import type { WithActor } from "../../database/index.ts";
import { principalScope } from "../../session/index.ts";
import { createDatabases, createLayers, startServer, type Running } from "../index.ts";

import { createTeacherStudioRoutesFor } from "./index.ts";
import { withRefs } from "../../../test-support/work-ref/index.ts";

const ORIGIN = "https://ductura.example.invalid";
const TOKEN = "E".repeat(43);
const COOKIE = `__Host-ductus_session=${TOKEN}`;
const DOCUMENT = "izmisljeni-rad-0001";
const HEADERS = { cookie: COOKIE, origin: ORIGIN, "content-type": "application/json" };
const ACTOR = {
  userId: "3f2b77f9-75eb-4a08-82e7-9dead1f54043",
  institutionId: "8c41d0e2-5b7a-4f19-9a3e-1d2c3b4a5f60",
  allowed: true,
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
async function fixture(query: Query, actor: object = ACTOR) {
  const operation = vi.fn(query);
  const identity = vi.fn(() => [actor]);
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
    routes: createTeacherStudioRoutesFor({ withActor: withRefs(withActor) }),
  });
  const url = `http://127.0.0.1:${running.port}/api/v1/teacher/works/${DOCUMENT}/studio`;
  return { url, operation, identity };
}

const get = (url: string) => fetch(url, { headers: { cookie: COOKIE } });
const put = (url: string, body: unknown, headers: Record<string, string> = HEADERS) =>
  fetch(url, { method: "PUT", headers, body: JSON.stringify(body) });
const refusal = (code: string) => Object.assign(new Error("refused"), { code });

it("round-trips an object privately and rejects a stale second save", async () => {
  let snapshot = { state: "{}", revision: "0" };
  const { url, operation } = await fixture(async (sql, values) => {
    if (sql.includes("save_teacher_studio(")) {
      if (Number(snapshot.revision) !== values?.[1]) throw refusal("ZD409");
      snapshot = { state: String(values?.[2]), revision: "1" };
    }
    return [snapshot];
  });
  const first = await get(url);
  expect(first.headers.get("cache-control")).toContain("no-store");
  expect(await first.json()).toEqual(EMPTY);
  const change = { ...EMPTY, state: JSON.stringify({ notes: ["Prva bilješka."] }) };
  const saved = await put(url, change);
  expect(saved.status).toBe(200);
  expect(await saved.json()).toEqual({ ...change, revision: 1 });
  expect(operation).toHaveBeenCalledWith(expect.stringContaining("get_teacher_studio("), [
    DOCUMENT,
  ]);
  expect(operation).toHaveBeenCalledWith(expect.stringContaining("save_teacher_studio("), [
    DOCUMENT,
    0,
    change.state,
  ]);
  expect((await put(url, EMPTY)).status).toBe(409);
  expect(await (await get(url)).json()).toEqual({ ...change, revision: 1 });
});

it("refuses a change of account before attempting to save", async () => {
  const { url, operation } = await fixture(async () => [], {
    ...ACTOR,
    userId: "7e000000-0000-4000-8000-000000000001",
  });
  const answer = await put(url, EMPTY);
  expect(answer.status).toBe(409);
  expect(await answer.json()).toMatchObject({ code: "conflict" });
  expect(operation).not.toHaveBeenCalled();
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

it("rejects malformed, oversized or non-object state and invalid revision or scope", async () => {
  const { url, identity } = await fixture(async () => []);
  for (const body of [
    null,
    [],
    {},
    { revision: 0, state: "{}" },
    { ...EMPTY, author: "other" },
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
    ].map((state) => ({ ...EMPTY, state })),
  ]) {
    expect((await put(url, body)).status).toBe(422);
  }
  expect(identity).not.toHaveBeenCalled();
});

it("accepts exactly 256 KiB measured in UTF-8 bytes", async () => {
  const state = JSON.stringify({ a: "č".repeat((STUDIO_STATE_BYTES - 8) / 2) });
  expect(Buffer.byteLength(state)).toBe(STUDIO_STATE_BYTES);
  const { url } = await fixture(async () => [{ revision: "1", state }]);
  expect((await put(url, { ...EMPTY, state })).status).toBe(200);
});

it.each([
  [{ allowed: false, userId: null, institutionId: null }, 401],
  [{ ...ACTOR, allowed: false }, 404],
  [{}, 503],
] as const)("checks the actor before work access %#", async (actor, status) => {
  const { url, operation } = await fixture(async () => [], actor);
  expect((await get(url)).status).toBe(status);
  expect((await put(url, EMPTY)).status).toBe(status);
  expect(operation).not.toHaveBeenCalled();
});

it("maps work refusals and never returns a malformed row", async () => {
  const codes = ["ZD401", "ZD403", "ZD403", "ZD422", "XX000"];
  const { url } = await fixture(async () => {
    const code = codes.shift();
    if (code) throw refusal(code);
    return [{ revision: "1", state: "[]" }];
  });
  expect((await get(url)).status).toBe(401);
  expect((await get(url)).status).toBe(404);
  expect((await put(url, EMPTY)).status).toBe(404);
  expect((await put(url, EMPTY)).status).toBe(422);
  expect((await put(url, EMPTY)).status).toBe(503);
  expect((await get(url)).status).toBe(503);
});

it("separates the two private teacher routes from explicit sharing", () => {
  expect(
    ROUTES.filter((route) => route.id.includes("studio")).map(({ id, access }) => [id, access]),
  ).toEqual([
    ["teacher.studio.get", "course_teacher"],
    ["teacher.studio.put", "course_teacher"],
    // STUDIO-UGR-S7: the student's own private notebook, never the teacher's.
    ["student.studio.get", "student_owner"],
    ["student.studio.put", "student_owner"],
    ["work.studio-exchange.get", "owner_or_course_teacher"],
    ["work.studio-exchange.post", "owner_or_course_teacher"],
    // STUDIO-09-SRV: sealed rounds between the author and the teacher who opened them.
    ["work.studio-assessments.get", "owner_or_course_teacher"],
    ["work.studio-assessments.post", "owner_or_course_teacher"],
    // Import receipts and optional history are private to the student owner.
    ["work.imports.studio.post", "student_owner"],
    ["work.imports.studio.get", "student_owner"],
  ]);
});
