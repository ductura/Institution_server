// GET /api/v1/works/{documentId}/export/odt over a fake withActor: the cookie, the work id,
// the closed query, the one statement and its parameters, the same ODT bytes and the same
// snapshot hash as the DOCX of the same version, another's work as the same 404, and every
// failure as the contract's. Every value is invented.
import { afterEach, expect, it, vi } from "vitest";

import { withRefs } from "../../../test-support/work-ref/index.ts";
import {
  createWorkExportReader,
  type WithActor,
  type WorkExportFormatReader,
} from "../../database/index.ts";
import { createDatabases, createLayers, startServer, type Running } from "../index.ts";
import { createWorkExportOdtRoute, createWorkExportRoute } from "./index.ts";

const TOKEN = "F".repeat(43);
const COOKIE = `__Host-ductus_session=${TOKEN}`;
const DOCUMENT = "00000000-0000-4000-8000-0000000000f1";
const SAVED = new Date("2026-12-01T10:00:00.000Z");
const ODT = "application/vnd.oasis.opendocument.text";
const id = (n: number): string => `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
const t = (text: string, marks: unknown[] = []) => ({ type: "text", text, marks });

const BODY = JSON.stringify({
  schemaVersion: 4,
  sources: [],
  nodes: [
    { type: "heading", id: id(1), level: 1, children: [t("Izmišljeni rad")] },
    {
      type: "paragraph",
      id: id(2),
      children: [
        t("Odlomak "),
        t("podebljan", ["bold"]),
        { type: "footnote", text: "Izmišljena bilješka" },
      ],
    },
  ],
});
const found = (body: string) => ({
  outcome: "found",
  revision: "3",
  kind: "saved",
  body,
  savedAt: SAVED,
});

let running: Running | undefined;
afterEach(async () => {
  await running?.close();
  running = undefined;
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
  const reader = createWorkExportReader(withRefs(withActor));
  const format: WorkExportFormatReader = async () => async () => ({
    faculty: null,
    citationStyle: "fpzg",
    workCitationStyle: { id: null, family: null, confirmed: false },
    printVersion: 1,
    fields: { title: "Demo", mentor: null },
  });
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: "https://ductura.example.invalid" }),
    routes: [createWorkExportOdtRoute(reader, format), createWorkExportRoute(reader, format)],
  });
  const base = `http://127.0.0.1:${running.port}/api/v1/works`;
  const url = (path = DOCUMENT, search = "") => `${base}/${path}/export/odt${search}`;
  const docx = () => `${base}/${DOCUMENT}/export?format=docx`;
  return { url, docx, spy };
}

const get = (url: string, cookie: string | null = COOKIE) =>
  fetch(url, { headers: cookie === null ? {} : { cookie } });
const problem = async (response: Response) => [
  response.status,
  ((await response.json()) as { error?: unknown }).error,
];

it("answers the ODT of the saved version, the same bytes twice, with the DOCX's snapshot hash", async () => {
  const { url, docx, spy } = await serve([found(BODY)]);
  const first = await get(url());
  expect(first.status).toBe(200);
  expect(first.headers.get("content-type")).toBe(ODT);
  expect(first.headers.get("content-disposition")).toBe('attachment; filename="rad.odt"');
  expect(first.headers.get("cache-control")).toBe("private, no-store");
  const bytes = Buffer.from(await first.arrayBuffer());
  // A ZIP whose first entry is the stored mimetype, then the content with the text and the note.
  expect(bytes.subarray(0, 4).toString("hex")).toBe("504b0304");
  expect(bytes.subarray(30, 38).toString("latin1")).toBe("mimetype");
  expect(bytes.toString("latin1")).toContain(`${ODT}`);
  expect(bytes.toString("utf8")).toContain("Izmišljeni rad");
  expect(bytes.toString("utf8")).toContain("Izmišljena bilješka");
  const second = await get(url());
  expect(Buffer.from(await second.arrayBuffer()).equals(bytes)).toBe(true);
  const word = await get(docx());
  expect(first.headers.get("x-export-snapshot-sha256")).toMatch(/^[0-9a-f]{64}$/);
  expect(first.headers.get("x-export-snapshot-sha256")).toBe(
    word.headers.get("x-export-snapshot-sha256"),
  );
  expect(spy.mock.calls[0]?.[1]).toEqual([DOCUMENT, null]);
});

it("passes versionId as the revision and refuses a row of another revision", async () => {
  const { url, spy } = await serve([found(BODY)]);
  expect((await get(url(DOCUMENT, "?versionId=3"))).status).toBe(200);
  expect(spy.mock.calls[0]?.[1]).toEqual([DOCUMENT, 3]);
  const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
  expect(await problem(await get(url(DOCUMENT, "?versionId=4")))).toEqual([503, "unavailable"]);
  quiet.mockRestore();
});

it("refuses without a cookie, a bad query and a bad work id before the database", async () => {
  const { url, spy } = await serve([found(BODY)]);
  expect(await problem(await get(url(), null))).toEqual([401, "unauthorized"]);
  for (const search of [
    "?format=odt",
    "?format=docx",
    "?versionId=0",
    "?versionId=03",
    "?versionId=1&versionId=2",
    "?role=teacher",
    "?versionId=99999999999999999",
  ]) {
    expect(await problem(await get(url(DOCUMENT, search)))).toEqual([422, "invalid_input"]);
  }
  expect(await problem(await get(url("%20doc")))).toEqual([404, "not_found"]);
  expect(spy).not.toHaveBeenCalled();
});

it("answers another's, an unknown and an unauthenticated work as the contract does", async () => {
  expect(await problem(await get((await serve([{ outcome: "not_found" }])).url()))).toEqual([
    404,
    "not_found",
  ]);
  await running?.close();
  expect(
    await problem(
      await get(
        (await serve(Object.assign(new Error("izmisljena sesija"), { code: "ZD401" }))).url(),
      ),
    ),
  ).toEqual([401, "unauthorized"]);
});

it("is a 503 for a text it cannot read and for a failing database, without the text", async () => {
  const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
  for (const [answer, reason] of [
    [[found("not json")], "body_not_json"],
    [[found('{"schemaVersion":4,"nodes":"x"}')], "body_invalid"],
  ] as const) {
    await running?.close();
    const { url } = await serve([...answer]);
    const response = await get(url());
    expect(await problem(response)).toEqual([503, "unavailable"]);
    expect(quiet.mock.lastCall?.[0]).toContain(`"reason":"${reason}"`);
  }
  await running?.close();
  const { url } = await serve(new Error("izmisljena pogreska s tajnim sadrzajem"));
  const response = await get(url());
  expect(response.status).toBe(503);
  expect(JSON.stringify(await response.json())).not.toContain("tajnim");
  quiet.mockRestore();
});
