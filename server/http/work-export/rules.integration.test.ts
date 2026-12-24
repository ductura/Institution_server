// GET /api/v1/works/{documentId}/export/rules over a fake withActor: the cookie, the work id, the
// closed query, one statement with the asked revision, the closed answers, and a failed read that
// is 503, never known rules nor a missing record. Every value is invented.
import { afterEach, expect, it, vi } from "vitest";

import { withRefs } from "../../../test-support/work-ref/index.ts";
import { createWorkExportRulesStateReader, type WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, startServer, type Running } from "../index.ts";
import { createWorkExportRulesRoute } from "./index.ts";

const TOKEN = "F".repeat(43);
const DOCUMENT = "00000000-0000-4000-8000-0000000000f1";

let running: Running | undefined;
afterEach(async () => {
  await running?.close();
  running = undefined;
  vi.restoreAllMocks();
});

async function serve(answer: object[] | Error) {
  const spy = vi.fn(async (_sql: string, _values?: readonly unknown[]) => {
    if (answer instanceof Error) throw answer;
    return answer;
  });
  const withActor: WithActor = async (token, run) => {
    expect(token).toBe(TOKEN);
    return run({
      async query<Row>(sql: string, values?: readonly unknown[]) {
        const rows = await spy(sql, values);
        return { rows: rows as Row[], rowCount: rows.length };
      },
    });
  };
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: "https://ductura.example.invalid" }),
    routes: [createWorkExportRulesRoute(createWorkExportRulesStateReader(withRefs(withActor)))],
  });
  const base = `http://127.0.0.1:${running.port}/api/v1/works`;
  const get = (search = "", path = DOCUMENT, cookie = `__Host-ductus_session=${TOKEN}`) =>
    fetch(`${base}/${path}/export/rules${search}`, { headers: cookie === "" ? {} : { cookie } });
  return { get, spy };
}
const problem = async (response: Response) => [
  response.status,
  ((await response.json()) as { error?: unknown }).error,
];

it.each(["in_force", "found", "not_recorded"])("answers %s and nothing more", async (state) => {
  const { get, spy } = await serve([{ state }]);
  const response = await get("?versionId=3");
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.json()).toEqual({ rules: state });
  expect(spy.mock.calls.map(([, values]) => values)).toEqual([[DOCUMENT, 3]]);
  await get();
  expect(spy.mock.calls[1]?.[1]).toEqual([DOCUMENT, null]);
});

it("refuses without a cookie, a bad query and a bad work id before the database", async () => {
  const { get, spy } = await serve([{ state: "in_force" }]);
  expect(await problem(await get("", DOCUMENT, ""))).toEqual([401, "unauthorized"]);
  for (const search of [
    "?format=docx",
    "?versionId=0",
    "?versionId=-1",
    "?versionId=",
    "?versionId=1&versionId=2",
    "?versionId=99999999999999999",
  ])
    expect(await problem(await get(search))).toEqual([422, "invalid_input"]);
  expect(await problem(await get("", "%20doc"))).toEqual([404, "not_found"]);
  expect(spy).not.toHaveBeenCalled();
});

it.each([
  ["another's or an unknown work", [{ state: "not_found" }], 404, "not_found"],
  ["an unknown state", [{ state: "click" }], 503, "unavailable"],
  ["an empty state", [{ state: null }], 503, "unavailable"],
  ["no row", [], 503, "unavailable"],
  ["two rows", [{ state: "found" }, { state: "found" }], 503, "unavailable"],
  ["no session", Object.assign(new Error("x"), { code: "ZD401" }), 401, "unauthorized"],
  ["a failing database", new Error("tajni sadržaj"), 503, "unavailable"],
])("answers %s as the contract does", async (_, answer, status, error) => {
  const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const { get } = await serve(answer);
  expect(await problem(await get("?versionId=3"))).toEqual([status, error]);
  expect(JSON.stringify(quiet.mock.calls)).not.toContain("tajni");
});
