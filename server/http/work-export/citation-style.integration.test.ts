// GET /api/v1/works/{documentId}/citation-style over a fake reader: refusals before the database,
// one 404 for every refusal of the database, and a failed read that is 503, never "no style".
import { afterEach, expect, it, vi } from "vitest";

import type {
  WithActor,
  WorkCitationStyleWriter,
  WorkFacultyStyleReader,
} from "../../database/index.ts";
import { createDatabases, createLayers, startServer, type Running } from "../index.ts";
import { createWorkCitationStylePutRoute, createWorkCitationStyleRoute } from "./index.ts";

const TOKEN = "F".repeat(43);
const DOCUMENT = "00000000-0000-4000-8000-0000000000f1";

let running: Running | undefined;
afterEach(async () => {
  await running?.close();
  running = undefined;
  vi.restoreAllMocks();
});

const ORIGIN = "https://ductura.example.invalid";

async function serve(answer: Awaited<ReturnType<WorkCitationStyleWriter>> | Error) {
  const read = vi.fn<WorkFacultyStyleReader>(async () => {
    if (answer instanceof Error) throw answer;
    if (answer === "conflict") throw new Error("only a choice");
    return answer;
  });
  const write = vi.fn<WorkCitationStyleWriter>(async () => {
    if (answer instanceof Error) throw answer;
    return answer;
  });
  const withActor = vi.fn(async () => undefined);
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: [
      createWorkCitationStyleRoute(read),
      createWorkCitationStylePutRoute(write, withActor as unknown as WithActor),
    ],
  });
  const base = `http://127.0.0.1:${running.port}/api/v1/works`;
  const get = (path = DOCUMENT, cookie = `__Host-ductus_session=${TOKEN}`) =>
    fetch(`${base}/${path}/citation-style`, { headers: cookie === "" ? {} : { cookie } });
  const put = (body: string, over: Record<string, string> = {}, path = DOCUMENT) =>
    fetch(`${base}/${path}/citation-style`, {
      method: "PUT",
      body,
      headers: {
        cookie: `__Host-ductus_session=${TOKEN}`,
        origin: ORIGIN,
        "sec-fetch-site": "same-origin",
        "content-type": "application/json",
        ...over,
      },
    });
  return { get, put, read, write, withActor };
}
const problem = async (response: Response) => [
  response.status,
  ((await response.json()) as { error?: unknown }).error,
];

it.each([
  { id: "hr:efos", family: "apa", confirmed: true },
  { id: "hr:ffzg-apa7", family: "apa", confirmed: false },
  { id: null, family: null, confirmed: false },
] as const)("answers the style as it was read, and keeps it out of caches: %o", async (style) => {
  const { get, read } = await serve(style);
  const response = await get();
  expect([response.status, response.headers.get("cache-control")]).toEqual([200, "no-store"]);
  expect(await response.json()).toEqual(style);
  expect(read.mock.calls).toEqual([[TOKEN, DOCUMENT]]);
});

it("refuses without a session and for a malformed work before the database", async () => {
  const { get, read } = await serve("not_found");
  expect(await problem(await get(DOCUMENT, ""))).toEqual([401, "unauthorized"]);
  expect(await problem(await get("%20doc"))).toEqual([404, "not_found"]);
  expect(read).not.toHaveBeenCalled();
});

it("tells an ended session and a refused work apart, and nothing more", async () => {
  expect(await problem(await (await serve("unauthenticated")).get())).toEqual([
    401,
    "unauthorized",
  ]);
  await running?.close();
  expect(await problem(await (await serve("not_found")).get())).toEqual([404, "not_found"]);
});

it.each([
  ["a failed read", new Error("db")],
  ["an answer outside the contract", { id: "fpzg", family: "fpzg", confirmed: true } as const],
])("answers 503 for %s", async (_, answer) => {
  const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
  expect(await problem(await (await serve(answer)).get())).toEqual([503, "unavailable"]);
  expect(quiet).toHaveBeenCalled();
});

const CHOICE = JSON.stringify({ style: "chicago" });
const OF_STUDENT = { id: null, family: "chicago", confirmed: false } as const;

it("stores the student's choice and answers the style of the work", async () => {
  const { put, write, withActor } = await serve(OF_STUDENT);
  const response = await put(CHOICE);
  expect([response.status, response.headers.get("cache-control")]).toEqual([200, "no-store"]);
  expect(await response.json()).toEqual(OF_STUDENT);
  expect((await put(JSON.stringify({ style: null }))).status).toBe(200);
  expect(write.mock.calls).toEqual([
    [TOKEN, DOCUMENT, "chicago"],
    [TOKEN, DOCUMENT, null],
  ]);
  expect(withActor).toHaveBeenCalled();
});

it("refuses a choice before the database", async () => {
  const { put, write } = await serve(OF_STUDENT);
  expect(await problem(await put(CHOICE, { cookie: "" }))).toEqual([401, "unauthorized"]);
  expect(await problem(await put(CHOICE, { origin: "https://drugo.example.invalid" }))).toEqual([
    403,
    "origin_mismatch",
  ]);
  expect(await problem(await put(CHOICE, { "content-type": "text/plain" }))).toEqual([
    415,
    "unsupported_media_type",
  ]);
  expect(await problem(await put('{"style":'))).toEqual([400, "invalid_json"]);
  expect(await problem(await put(" ".repeat(1025)))).toEqual([413, "body_too_large"]);
  expect(await problem(await put(CHOICE, {}, "%20doc"))).toEqual([404, "not_found"]);
  for (const body of [
    {},
    { style: "mla" },
    { style: "APA" },
    { style: "apa", confirmed: true },
    [],
  ])
    expect(await problem(await put(JSON.stringify(body)))).toEqual([422, "invalid_input"]);
  expect(write).not.toHaveBeenCalled();
});

it.each([
  ["unauthenticated", 401, "unauthorized"],
  ["not_found", 404, "not_found"],
  ["conflict", 409, "conflict"],
] as const)("answers a choice refused as %s with %i", async (answer, status, code) => {
  const { put, withActor } = await serve(answer);
  expect(await problem(await put(CHOICE))).toEqual([status, code]);
  expect(withActor).not.toHaveBeenCalled();
});

it.each([
  ["a failed choice", new Error("db")],
  ["an answer outside the contract", { id: "fpzg", family: "fpzg", confirmed: true } as const],
])("answers 503 for %s", async (_, answer) => {
  const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
  expect(await problem(await (await serve(answer)).put(CHOICE))).toEqual([503, "unavailable"]);
  expect(quiet).toHaveBeenCalled();
});
