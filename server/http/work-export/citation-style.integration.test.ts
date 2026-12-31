// GET /api/v1/works/{documentId}/citation-style over a fake reader: refusals before the database,
// one 404 for every refusal of the database, and a failed read that is 503, never "no style".
import { afterEach, expect, it, vi } from "vitest";

import type { WorkFacultyStyleReader } from "../../database/index.ts";
import { createDatabases, createLayers, startServer, type Running } from "../index.ts";
import { createWorkCitationStyleRoute } from "./index.ts";

const TOKEN = "F".repeat(43);
const DOCUMENT = "00000000-0000-4000-8000-0000000000f1";

let running: Running | undefined;
afterEach(async () => {
  await running?.close();
  running = undefined;
  vi.restoreAllMocks();
});

async function serve(answer: Awaited<ReturnType<WorkFacultyStyleReader>> | Error) {
  const read = vi.fn<WorkFacultyStyleReader>(async () => {
    if (answer instanceof Error) throw answer;
    return answer;
  });
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: "https://ductura.example.invalid" }),
    routes: [createWorkCitationStyleRoute(read)],
  });
  const base = `http://127.0.0.1:${running.port}/api/v1/works`;
  const get = (path = DOCUMENT, cookie = `__Host-ductus_session=${TOKEN}`) =>
    fetch(`${base}/${path}/citation-style`, { headers: cookie === "" ? {} : { cookie } });
  return { get, read };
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
