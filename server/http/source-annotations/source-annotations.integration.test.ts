import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, startServer, type Running } from "../index.ts";

import { createSourceAnnotationRoutesFor } from "./index.ts";

// SRV-PDF-CITAC: the handler over a stand-in RPC; who may read and write is
// the database's (pgTAP db/main/tests/341-source-annotations.sql). Fictional data.
const ORIGIN = "https://ductura.example.invalid";
const TOKEN = "D".repeat(43);
const HEADERS = {
  cookie: `__Host-ductus_session=${TOKEN}`,
  origin: ORIGIN,
  "content-type": "application/json",
};
const DOCUMENT = "doc-izmisljeni-kisni-vrt";
const SOURCE = "00000000-0000-4000-8000-00000000c0a1";
const ANNOTATION = {
  id: "00000000-0000-4000-8000-00000000b001",
  page: 12,
  paragraph: 3,
  textStart: 40,
  textEnd: 58,
  quote: "Vrt upija kišu.",
  note: "Usporediti vrste tla.",
};
const rpc = vi.fn<(args: readonly unknown[] | undefined) => unknown>();
let server: Running;
let url: string;

beforeEach(async () => {
  rpc.mockReset();
  const withActor: WithActor = async (token, run) => {
    expect(token).toBe(TOKEN);
    return run({
      async query<Row>(sql: string, args?: readonly unknown[]) {
        if (!sql.includes("institution.source_annotations(")) return { rows: [], rowCount: 0 };
        return { rows: [{ result: rpc(args) } as Row], rowCount: 1 };
      },
    });
  };
  server = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: createSourceAnnotationRoutesFor({ withActor }),
  });
  url = `http://127.0.0.1:${server.port}/api/v1/works/${DOCUMENT}/sources/${SOURCE}/annotations`;
});

afterEach(async () => await server.close());

it("serves all four operations from the session-bound RPC without caching", async () => {
  const { id, ...fields } = ANNOTATION;
  rpc
    .mockReturnValueOnce([ANNOTATION])
    .mockReturnValueOnce(ANNOTATION)
    .mockReturnValueOnce(ANNOTATION)
    .mockReturnValueOnce(null);
  const read = await fetch(url, { headers: HEADERS });
  expect(read.status).toBe(200);
  expect(read.headers.get("cache-control")).toBe("no-store");
  expect(await read.json()).toEqual({ annotations: [ANNOTATION] });

  const created = await fetch(url, {
    method: "POST",
    headers: HEADERS,
    body: JSON.stringify(fields),
  });
  expect(created.status).toBe(201);
  expect(await created.json()).toEqual(ANNOTATION);

  const patch = await fetch(url, {
    method: "PATCH",
    headers: HEADERS,
    body: JSON.stringify({ annotationId: id, note: null }),
  });
  expect(patch.status).toBe(200);

  const deleted = await fetch(`${url}?annotationId=${id}`, { method: "DELETE", headers: HEADERS });
  expect(deleted.status).toBe(204);
  expect(await deleted.text()).toBe("");
  expect(rpc.mock.calls).toEqual([
    [[DOCUMENT, SOURCE, "GET", null, null]],
    [[DOCUMENT, SOURCE, "POST", null, JSON.stringify(fields)]],
    [[DOCUMENT, SOURCE, "PATCH", id, JSON.stringify({ note: null })]],
    [[DOCUMENT, SOURCE, "DELETE", id, null]],
  ]);
});

it.each([
  ["empty body", "POST", {}],
  ["no page", "POST", { quote: "Bez stranice." }],
  ["no marked text", "POST", { page: 1 }],
  ["page zero", "POST", { page: 0, quote: "x" }],
  ["fractional page", "POST", { page: 2.5, quote: "x" }],
  ["page as text", "POST", { page: "2", quote: "x" }],
  ["blank marked text", "POST", { page: 1, quote: " " }],
  ["NUL in the marked text", "POST", { page: 1, quote: "x\u0000y" }],
  ["marked text above the bound", "POST", { page: 1, quote: "🌧".repeat(4001) }],
  ["one end of the range", "POST", { page: 1, quote: "x", textEnd: 5 }],
  ["reversed range", "POST", { page: 1, quote: "x", textStart: 9, textEnd: 3 }],
  ["unknown field", "POST", { page: 1, quote: "x", studentId: ANNOTATION.id }],
  ["change without fields", "PATCH", { annotationId: ANNOTATION.id }],
  ["cleared page", "PATCH", { annotationId: ANNOTATION.id, page: null }],
  ["one end cleared", "PATCH", { annotationId: ANNOTATION.id, textStart: 2, textEnd: null }],
  ["change without id", "PATCH", { note: "x" }],
] as const)("refuses %s before the database", async (_name, method, body) => {
  const answer = await fetch(url, { method, headers: HEADERS, body: JSON.stringify(body) });
  expect(answer.status).toBe(422);
  expect(rpc).not.toHaveBeenCalled();
});

it("refuses missing sessions, malformed source ids and ambiguous annotation ids", async () => {
  expect((await fetch(url)).status).toBe(401);
  expect((await fetch(url.replace(SOURCE, "pogresan"), { headers: HEADERS })).status).toBe(404);
  const query = `?annotationId=${ANNOTATION.id}&annotationId=${ANNOTATION.id}`;
  expect((await fetch(url + query, { method: "DELETE", headers: HEADERS })).status).toBe(422);
  expect(rpc).not.toHaveBeenCalled();
});

it.each([
  ["ZD403", 404, "not_found"],
  ["ZD401", 401, "unauthorized"],
  ["ZD422", 422, "invalid_input"],
])("maps the database's %s to %i", async (code, status, problem) => {
  rpc.mockImplementation(() => {
    throw Object.assign(new Error("private"), { code });
  });
  const answer = await fetch(url, { headers: HEADERS });
  expect(answer.status).toBe(status);
  expect(await answer.json()).toMatchObject({ code: problem });
});

it("answers 503 when the database returns something outside the contract", async () => {
  rpc.mockReturnValueOnce([{ ...ANNOTATION, studentId: "izmisljeni-student" }]);
  const answer = await fetch(url, { headers: HEADERS });
  expect(answer.status).toBe(503);
});
