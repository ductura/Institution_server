// GET /api/v1/works/{documentId}/page-shape over fake readers: refusals before the database, the
// access decided before the rules are read, and a failed read that is 503, never the usual page.
import { afterEach, expect, it, vi } from "vitest";

import type { WorkExportFormatReader, WorkExportRulesStateReader } from "../../database/index.ts";
import { createDatabases, createLayers, startServer, type Running } from "../index.ts";
import { createWorkPageShapeRoute } from "./index.ts";

const TOKEN = "F".repeat(43);
const DOCUMENT = "00000000-0000-4000-8000-0000000000f1";
type Format = Awaited<ReturnType<Awaited<ReturnType<WorkExportFormatReader>>>>;
const FACULTY: NonNullable<Format["faculty"]> = {
  profileId: "demo-profil",
  packageVersion: "1.0.0",
  font: "Demo Font",
  size: 11,
  spacing: 2,
  citationStyle: null,
  titlePageTemplateId: null,
  declarationId: null,
  tableLines: "grid",
  tableWhole: null,
  rules: [],
};

let running: Running | undefined;
afterEach(async () => {
  await running?.close();
  running = undefined;
  vi.restoreAllMocks();
});

async function serve(
  state: Awaited<ReturnType<WorkExportRulesStateReader>> | Error,
  faculty: Format["faculty"] | Error = FACULTY,
) {
  const readState = vi.fn<WorkExportRulesStateReader>(async () => {
    if (state instanceof Error) throw state;
    return state;
  });
  const readFormat = vi.fn<WorkExportFormatReader>(async () => async () => {
    if (faculty instanceof Error) throw faculty;
    return {
      faculty,
      citationStyle: "fpzg",
      printVersion: 1,
      fields: { title: "Demo", mentor: null },
      workCitationStyle: { id: null, family: null, confirmed: false },
    };
  });
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: "https://ductura.example.invalid" }),
    routes: [createWorkPageShapeRoute(readState, readFormat)],
  });
  const base = `http://127.0.0.1:${running.port}/api/v1/works`;
  const get = (search = "", path = DOCUMENT, cookie = `__Host-ductus_session=${TOKEN}`) =>
    fetch(`${base}/${path}/page-shape${search}`, { headers: cookie === "" ? {} : { cookie } });
  return { get, readState, readFormat };
}
const problem = async (response: Response) => [
  response.status,
  ((await response.json()) as { error?: unknown }).error,
];

it("answers the page of the asked version and names no profile or rule", async () => {
  const { get, readState, readFormat } = await serve("in_force");
  const response = await get("?versionId=3");
  expect([response.status, response.headers.get("cache-control")]).toEqual([200, "no-store"]);
  expect(await response.json()).toEqual({
    page: {
      font: "Demo Font",
      size: 11,
      spacing: 2,
      margins: { top: 2.5, right: 2.5, bottom: 2.5, left: 2.5 },
      numberStart: "body",
      numberPosition: "center",
      romanFront: false,
    },
  });
  expect(readState.mock.calls).toEqual([[TOKEN, DOCUMENT, 3]]);
  expect(readFormat.mock.calls).toEqual([[TOKEN, DOCUMENT, 3]]);
});

it("answers no page without faculty rules, and without a record of them", async () => {
  const free = await serve("in_force", null);
  expect(await (await free.get()).json()).toEqual({ page: null });
  await running?.close();
  const lost = await serve("not_recorded", new Error("must not be read"));
  expect(await (await lost.get()).json()).toEqual({ page: null });
  expect(lost.readFormat).not.toHaveBeenCalled();
});

it("refuses without a cookie, a bad query and a bad work id before the database", async () => {
  const { get, readState } = await serve("in_force");
  expect(await problem(await get("", DOCUMENT, ""))).toEqual([401, "unauthorized"]);
  for (const search of ["?format=docx", "?versionId=0", "?versionId=1&versionId=2"])
    expect(await problem(await get(search))).toEqual([422, "invalid_input"]);
  expect(await problem(await get("", "%20doc"))).toEqual([404, "not_found"]);
  expect(readState).not.toHaveBeenCalled();
});

it.each([
  ["another's or an unknown work", "not_found", 404, "not_found"],
  ["no session", "unauthenticated", 401, "unauthorized"],
  ["a failing database", new Error("tajni sadržaj"), 503, "unavailable"],
] as const)("reads no rules for %s", async (_, state, status, error) => {
  const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const { get, readFormat } = await serve(state);
  expect(await problem(await get())).toEqual([status, error]);
  expect(readFormat).not.toHaveBeenCalled();
  expect(JSON.stringify(quiet.mock.calls)).not.toContain("tajni");
});

it("answers unavailable, never the usual page, when the rules cannot be read", async () => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  const { get } = await serve("in_force", new Error("x"));
  expect(await problem(await get())).toEqual([503, "unavailable"]);
});
