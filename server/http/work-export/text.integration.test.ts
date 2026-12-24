// GET /api/v1/works/{documentId}/export/text over a fake withActor: the cookie, the work id, the
// closed query, one statement with the asked revision, the exact text with its hash, and every
// failure as the contract's, without the text. Every value is invented.
import { createHash } from "node:crypto";

import { afterEach, expect, it, vi } from "vitest";

import { withRefs } from "../../../test-support/work-ref/index.ts";
import { createWorkExportReader, type WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, startServer, type Running } from "../index.ts";
import { createWorkExportTextRoute } from "./index.ts";

const TOKEN = "F".repeat(43);
const DOCUMENT = "00000000-0000-4000-8000-0000000000f1";
const BODY =
  '{"nodes":[{"children":[{"marks":[],"text":"Izmišljeni tekst.","type":"text"}],"id":"00000000-0000-4000-8000-000000000001","type":"paragraph"}],"schemaVersion":1}';
const FOUND = {
  outcome: "found",
  revision: "3",
  kind: "saved",
  body: BODY,
  savedAt: new Date("2026-12-01T10:00:00.000Z"),
};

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
    routes: [createWorkExportTextRoute(createWorkExportReader(withRefs(withActor)))],
  });
  const base = `http://127.0.0.1:${running.port}/api/v1/works`;
  const get = (search = "", path = DOCUMENT, cookie = `__Host-ductus_session=${TOKEN}`) =>
    fetch(`${base}/${path}/export/text${search}`, { headers: cookie === "" ? {} : { cookie } });
  return { get, spy };
}
const problem = async (response: Response) => [
  response.status,
  ((await response.json()) as { error?: unknown }).error,
];

it("answers the exact text of the asked version, the same bytes twice", async () => {
  const { get, spy } = await serve([FOUND]);
  const first = await get("?versionId=3");
  expect(first.status).toBe(200);
  expect(first.headers.get("content-type")).toBe("application/zip");
  expect(first.headers.get("content-disposition")).toBe('attachment; filename="rad-tekst.zip"');
  expect(first.headers.get("cache-control")).toBe("private, no-store");
  expect(first.headers.get("x-text-sha256")).toBe(createHash("sha256").update(BODY).digest("hex"));
  const bytes = Buffer.from(await first.arrayBuffer());
  expect(bytes.includes(Buffer.from(BODY, "utf8"))).toBe(true);
  expect(spy.mock.calls).toHaveLength(1);
  expect(spy.mock.calls[0]?.[1]).toEqual([DOCUMENT, 3]);
  expect(Buffer.from(await (await get()).arrayBuffer()).equals(bytes)).toBe(true);
  expect(spy.mock.calls[1]?.[1]).toEqual([DOCUMENT, null]);
});

it("refuses without a cookie, a bad query and a bad work id before the database", async () => {
  const { get, spy } = await serve([FOUND]);
  expect(await problem(await get("", DOCUMENT, ""))).toEqual([401, "unauthorized"]);
  for (const search of [
    "?format=txt",
    "?versionId=0",
    "?versionId=-1",
    "?versionId=1&versionId=2",
    "?versionId=99999999999999999",
  ])
    expect(await problem(await get(search))).toEqual([422, "invalid_input"]);
  expect(await problem(await get("", "%20doc"))).toEqual([404, "not_found"]);
  expect(spy).not.toHaveBeenCalled();
});

it.each([
  ["another's or an unknown work", [{ outcome: "not_found" }], 404, "not_found"],
  ["a row of another version", [{ ...FOUND, revision: "4" }], 503, "unavailable"],
  ["no session", Object.assign(new Error("x"), { code: "ZD401" }), 401, "unauthorized"],
  ["a failing database", new Error("tajni sadržaj"), 503, "unavailable"],
])("answers %s as the contract does", async (_, answer, status, error) => {
  const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const { get } = await serve(answer);
  expect(await problem(await get("?versionId=3"))).toEqual([status, error]);
  expect(JSON.stringify(quiet.mock.calls)).not.toContain("tajni");
});
