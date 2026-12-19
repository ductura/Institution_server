// LM-POPRAVI-SRV: the three routes of Lekta's repair in the editor on a real server with the real
// pipeline, over a fake transaction. Who may is the database's (418-lekta-editor-repair.sql);
// here: what reaches it, what is refused before it and how its answers map. Invented values.
import { afterEach, expect, it, vi } from "vitest";

import type { WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, startServer, type Running } from "../index.ts";

import { createLektaEditorRepairRoutesFor } from "./index.ts";

const TOKEN = "T".repeat(43);
const COOKIE = `__Host-ductus_session=${TOKEN}`;
const ORIGIN = "https://ductura.example.invalid";
const WRITE = { cookie: COOKIE, origin: ORIGIN, "content-type": "application/json" };
const FACULTY = {
  slug: "demo-fakultet",
  displayName: "Demo fakultet (test)",
  enabled: true,
  changedAt: "2026-12-19T10:00:00.000Z",
};

let running: Running | undefined;
afterEach(async () => {
  await running?.close();
  running = undefined;
});

const failure = (code: string) => Object.assign(new Error(code), { code });

async function serve(answer: object[] | Error) {
  const query = vi.fn(async (sql: string, values?: readonly unknown[]) => {
    void sql;
    void values;
    if (answer instanceof Error) throw answer;
    return answer;
  });
  const withActor: WithActor = (token, run) => {
    expect(token).toBe(TOKEN);
    return run({
      async query<Row>(sql: string, values?: readonly unknown[]) {
        const rows = await query(sql, values);
        return { rows: rows as Row[], rowCount: rows.length };
      },
    });
  };
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: createLektaEditorRepairRoutesFor({ withActor }),
  });
  const root = `http://127.0.0.1:${running.port}/api/v1`;
  const put = (slug: string, body: string, headers: Record<string, string> = WRITE) =>
    fetch(`${root}/app-admin/lekta-editor-repair/${slug}`, { method: "PUT", headers, body });
  const list = (headers: Record<string, string> = { cookie: COOKIE }) =>
    fetch(`${root}/app-admin/lekta-editor-repair`, { headers });
  const mine = (headers: Record<string, string> = { cookie: COOKIE }) =>
    fetch(`${root}/lekta/editor-repair`, { headers });
  // The changes only; a successful change also records the session's activity.
  const changes = () => query.mock.calls.filter(([sql]) => sql.includes("set_lekta_editor_repair"));
  return { put, list, mine, query, changes };
}

it("changes the setting through the function and answers 204 without a body", async () => {
  const { put, changes } = await serve([{}]);
  const changed = await put("demo-fakultet", JSON.stringify({ enabled: true }));
  expect(changed.status).toBe(204);
  expect(await changed.text()).toBe("");
  expect(changes()[0]).toEqual([
    "SELECT institution.set_lekta_editor_repair($1::text, $2::boolean)",
    ["demo-fakultet", true],
  ]);
  expect((await put("demo-fakultet", JSON.stringify({ enabled: false }))).status).toBe(204);
  expect(changes()[1]?.[1]).toEqual(["demo-fakultet", false]);
});

it.each([
  ["an unknown field", "demo-fakultet", { enabled: true, count: 1 }],
  ["no switch", "demo-fakultet", {}],
  ["a switch as text", "demo-fakultet", { enabled: "true" }],
  ["a slug with capitals", "Demo-Fakultet", { enabled: true }],
  ["a slug of one character", "d", { enabled: true }],
])("refuses %s with 422 before the database", async (_name, slug, body) => {
  const { put, changes } = await serve([{}]);
  const refused = await put(slug, JSON.stringify(body));
  expect(refused.status).toBe(422);
  expect(((await refused.json()) as { code: string }).code).toBe("invalid_input");
  expect(changes()).toEqual([]);
});

it("refuses a change without a session, from another origin or as another media type", async () => {
  const { put, changes } = await serve([{}]);
  expect((await put("demo-fakultet", '{"enabled":true}', { ...WRITE, cookie: "" })).status).toBe(
    401,
  );
  expect(
    (await put("demo-fakultet", '{"enabled":true}', { ...WRITE, origin: "https://x.invalid" }))
      .status,
  ).toBe(403);
  expect(
    (await put("demo-fakultet", '{"enabled":true}', { ...WRITE, "content-type": "text/plain" }))
      .status,
  ).toBe(415);
  expect((await put("demo-fakultet", '{"enabled":')).status).toBe(400);
  expect(changes()).toEqual([]);
});

it.each([
  ["ZD401", 401, "unauthorized"],
  ["ZD403", 403, "forbidden"],
  ["ZD422", 422, "invalid_input"],
])("maps %s of a change to %i", async (code, status, name) => {
  const { put } = await serve(failure(code));
  const answer = await put("demo-fakultet", JSON.stringify({ enabled: true }));
  expect(answer.status).toBe(status);
  expect(((await answer.json()) as { code: string }).code).toBe(name);
});

it("answers 503 without detail when the database throws", async () => {
  const { put, list, mine } = await serve(failure("57014"));
  for (const answer of [
    await put("demo-fakultet", '{"enabled":true}'),
    await list(),
    await mine(),
  ]) {
    expect(answer.status).toBe(503);
    expect(JSON.stringify(await answer.json())).not.toContain("57014");
  }
});

it("lists every faculty for the application administrator", async () => {
  const { list, query } = await serve([
    FACULTY,
    { ...FACULTY, slug: "drugi", enabled: false, changedAt: null },
  ]);
  const answer = await list();
  expect(answer.status).toBe(200);
  expect(answer.headers.get("cache-control")).toBe("no-store");
  expect(await answer.json()).toEqual({
    faculties: [FACULTY, { ...FACULTY, slug: "drugi", enabled: false, changedAt: null }],
  });
  expect(query.mock.calls[0]?.[0]).toContain("institution.lekta_editor_repairs()");
});

it.each([
  ["ZD401", 401],
  ["ZD403", 403],
])("maps %s of the list to %i", async (code, status) => {
  const { list } = await serve(failure(code));
  expect((await list()).status).toBe(status);
});

it("reads the caller's own faculty, off while never switched", async () => {
  const { mine, query } = await serve([{ enabled: false, changedAt: null }]);
  const answer = await mine();
  expect(answer.status).toBe(200);
  expect(await answer.json()).toEqual({ enabled: false, changedAt: null });
  expect(query.mock.calls[0]?.[0]).toContain("institution.my_lekta_editor_repair()");
});

it("refuses a read from another site and without a session, before the database", async () => {
  const { list, mine, query } = await serve([]);
  for (const read of [list, mine]) {
    expect((await read({ cookie: COOKIE, "sec-fetch-site": "cross-site" })).status).toBe(403);
    expect((await read({})).status).toBe(401);
  }
  expect(query).not.toHaveBeenCalled();
});
