// ED-POB-58: GET /api/v1/works/{documentId}/export/comments over a fake
// withActor: the comments come from the list of comments, a read that fails,
// one that is refused and a work without comments are different answers, and
// no other export reads them. Every value is invented.
import { afterEach, expect, it, vi } from "vitest";

import { withRefs } from "../../../test-support/work-ref/index.ts";
import {
  createWorkCommentsReader,
  createWorkExportReader,
  type WithActor,
} from "../../database/index.ts";
import { createDatabases, createLayers, startServer, type Running } from "../index.ts";
import {
  createWorkExportChoiceRoute,
  createWorkExportCommentsRoute,
  createWorkExportRoute,
  createWorkExportWithUncitedRoute,
} from "./index.ts";

const TOKEN = "E".repeat(43);
const COOKIE = `__Host-ductus_session=${TOKEN}`;
const DOCUMENT = "00000000-0000-4000-8000-0000000000d1";
const NODE = "00000000-0000-4000-8000-000000000002";
const TEXT = "Istaknuti odlomak rada.";
const FOUND = {
  outcome: "found",
  revision: "3",
  kind: "saved",
  savedAt: new Date("2026-11-27T22:41:00.000Z"),
  body: JSON.stringify({
    schemaVersion: 5,
    sources: [],
    nodes: [
      {
        type: "paragraph",
        id: NODE,
        children: [{ type: "text", text: TEXT, marks: [{ type: "highlight", color: "#ffee00" }] }],
      },
    ],
  }),
};
const ANCHOR = {
  nodeId: NODE,
  quote: "odlomak",
  prefix: "Istaknuti ",
  suffix: " rada.",
  startHint: 10,
  endHint: 17,
};
const ROW = {
  threadId: "00000000-0000-4000-8000-0000000000a1",
  commentId: "00000000-0000-4000-8000-0000000000a2",
  position: 1,
  authorRole: "teacher",
  body: "Pojasni ovaj odlomak.",
  anchor: ANCHOR,
  state: "open",
  createdWindow: new Date("2026-12-01T10:05:00.000Z"),
  deletedWindow: null,
  also: [],
  suggestionText: null,
  place: null,
};
const code = (value: string) => Object.assign(new Error("odbijeno"), { code: value });

let running: Running | undefined;
afterEach(async () => {
  await running?.close();
  running = undefined;
  vi.restoreAllMocks();
});

async function serve(comments: unknown[] | Error, work: object[] = [FOUND]) {
  await running?.close();
  const read = vi.fn(async (_values?: readonly unknown[]) => {
    if (comments instanceof Error) throw comments;
    return comments;
  });
  const withActor: WithActor = async (token, run) => {
    expect(token).toBe(TOKEN);
    return run({
      async query<Row>(sql: string, values?: readonly unknown[]) {
        const rows = sql.includes("list_comments") ? await read(values) : work;
        return { rows: rows as Row[], rowCount: rows.length };
      },
    });
  };
  const actor = withRefs(withActor);
  const deps = [
    createWorkExportReader(actor),
    async () => async () => ({
      faculty: null,
      citationStyle: "fpzg" as const,
      workCitationStyle: { id: null, family: null, confirmed: false },
      printVersion: 1,
    }),
  ] as unknown as Parameters<typeof createWorkExportRoute>;
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: "https://ductura.example.invalid" }),
    routes: [
      createWorkExportRoute(...deps),
      createWorkExportWithUncitedRoute(...deps),
      createWorkExportChoiceRoute(...deps),
      createWorkExportCommentsRoute(createWorkCommentsReader(actor), deps),
    ],
  });
  const get = async (path: string, cookie: string | null = COOKIE) => {
    const response = await fetch(
      `http://127.0.0.1:${running!.port}/api/v1/works/${DOCUMENT}/export${path}`,
      { headers: cookie === null ? {} : { cookie } },
    );
    const bytes = Buffer.from(await response.arrayBuffer());
    const error =
      response.status === 200
        ? undefined
        : (JSON.parse(bytes.toString("utf8")) as { error: string }).error;
    return { status: response.status, error, bytes, text: bytes.toString("utf8"), response };
  };
  return { get, read };
}

const ASKED = "/comments";

it("prints the comments of the list at their place, with the fingerprint of the text", async () => {
  const { get, read } = await serve([ROW]);
  const usual = await get("/choice");
  expect(read).not.toHaveBeenCalled();
  const answer = await get(ASKED);
  expect(answer.status).toBe(200);
  expect(read.mock.calls).toEqual([[[DOCUMENT]]]);
  expect(answer.text).toContain(ROW.body);
  expect(answer.text).toMatch(/commentRangeStart w:id="0"\/><w:r>.{0,300}>odlomak</u);
  const sha = "x-export-snapshot-sha256";
  expect(answer.response.headers.get(sha)).toBe(usual.response.headers.get(sha));
  expect((await get(ASKED)).bytes.equals(answer.bytes)).toBe(true);
});

it("gives the usual file for a work without comments, with the same choices", async () => {
  const { get } = await serve([]);
  for (const choice of ["", "?highlights=none"]) {
    const answer = await get(ASKED + choice);
    expect(answer.status).toBe(200);
    expect(answer.bytes.equals((await get(`/choice${choice}`)).bytes)).toBe(true);
    expect(answer.text.includes('w:fill="ffee00"')).toBe(choice === "");
  }
});

it("never reads the comments for another export", async () => {
  const { get, read } = await serve([ROW]);
  for (const path of ["?format=docx", "/choice", "/with-uncited?uncited=all"]) {
    const answer = await get(path);
    expect(answer.status).toBe(200);
    expect(answer.text).not.toContain("comment");
  }
  expect(read).not.toHaveBeenCalled();
});

it("tells a refused, a failed and an unreadable list of comments apart", async () => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  const cases: [unknown[] | Error, number, string][] = [
    [code("ZD401"), 401, "unauthorized"],
    [code("ZD403"), 404, "not_found"],
    [new Error("veza"), 503, "unavailable"],
  ];
  const broken: object[] = [
    { body: null },
    { body: 7 },
    { authorRole: "admin" },
    { state: "draft" },
    { position: 0 },
    { threadId: null },
    { createdWindow: "jučer" },
    { anchor: { ...ANCHOR, quote: 1 } },
    { also: [null] },
    { also: "x" },
    { suggestionText: 1 },
    { place: { type: "node" } },
    { place: { type: "drugo", quote: "x" } },
  ];
  for (const more of broken) cases.push([[ROW, { ...ROW, ...more }], 503, "unavailable"]);
  for (const [comments, status, error] of cases) {
    const { get } = await serve(comments);
    expect(await get(ASKED)).toMatchObject({ status, error });
  }
});

it("does not read the comments of a work the reader may not export", async () => {
  const { get, read } = await serve([ROW], [{ outcome: "not_found" }]);
  expect(await get(ASKED)).toMatchObject({ status: 404, error: "not_found" });
  expect(await get(ASKED, null)).toMatchObject({ status: 401, error: "unauthorized" });
  for (const query of ["?format=docx", "?comments=all", "?highlights=x", "?versionId=0"])
    expect(await get(`/comments${query}`)).toMatchObject({ status: 422, error: "invalid_input" });
  expect(read).not.toHaveBeenCalled();
});
