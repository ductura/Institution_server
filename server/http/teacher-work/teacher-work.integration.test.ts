import { afterEach, describe, expect, it, vi } from "vitest";

import type { WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, startServer, type Running } from "../index.ts";

import { createTeacherWorkRoutesFor } from "./index.ts";

const ORIGIN = "https://ductura.example.invalid";
const TOKEN = "E".repeat(43);
const COOKIE = `__Host-ductus_session=${TOKEN}`;
const DOCUMENT = "izmisljeni-rad-0001";
const STUDENT = "aaaaaaaa-0000-4000-8000-000000000001";
const ASSIGNMENT = "bbbbbbbb-0000-4000-8000-000000000002";

let running: Running | undefined;

afterEach(async () => {
  await running?.close();
  running = undefined;
});

// What the server's own lookup of the id in the path answers: the work and the id to show.
const resolved = (id: string, shownId = id) => [
  Object.fromEntries([
    ["id", id],
    ["shown_id", shownId],
  ]),
];

type Query = (sql: string, values?: readonly unknown[]) => Promise<object[]>;

async function fixture(query: Query, work = resolved(DOCUMENT)) {
  const spy = vi.fn(query);
  const withActor: WithActor = async (token, run) => {
    expect(token).toBe(TOKEN);
    return run({
      async query<Row>(sql: string, values?: readonly unknown[]) {
        const lookup = sql.includes("collaboration.resolve_work_ref(");
        const rows = lookup ? work : await spy(sql, values);
        return { rows: rows as Row[], rowCount: rows.length };
      },
    });
  };
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: createTeacherWorkRoutesFor({ withActor }),
  });
  const url = (id: string) => `http://127.0.0.1:${running!.port}/api/v1/teacher/works/${id}`;
  return { url, spy };
}

// Database column names are snake_case; keys are built from pairs so the rows read like the RPC's.
const row = (over: Record<string, unknown> = {}) =>
  Object.fromEntries([
    ["document_id", DOCUMENT],
    ["student_id", STUDENT],
    ["given_name", "Ivana"],
    ["family_name", "Izmišljena"],
    ["assignment_id", ASSIGNMENT],
    ["state", "predano"],
    ["prev_document_id", "izmisljeni-rad-0000"],
    ["next_document_id", null],
    ...Object.entries(over),
  ]);
const refusal = (code: string) => Object.assign(new Error("refused"), { code });
const get = (url: string, cookie = true) =>
  fetch(url, cookie ? { headers: { cookie: COOKIE } } : {});

it("reads the work with its neighbours and a joined name", async () => {
  const { url, spy } = await fixture(async () => [row()]);
  const response = await get(url(DOCUMENT));
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    documentId: DOCUMENT,
    studentId: STUDENT,
    studentName: "Ivana Izmišljena",
    assignmentId: ASSIGNMENT,
    state: "predano",
    prevDocumentId: "izmisljeni-rad-0000",
    nextDocumentId: null,
  });
  expect(spy).toHaveBeenCalledWith(expect.stringContaining("app.teacher_work_shown("), [DOCUMENT]);
});

it("looks the work up by the id it stands for and answers with the id to show", async () => {
  const shown = "cccccccc-0000-4000-8000-000000000003";
  const { url, spy } = await fixture(
    async () => [row(Object.fromEntries([["document_id", shown]]))],
    resolved(DOCUMENT, shown),
  );
  const response = await get(url(shown));
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ documentId: shown });
  expect(spy.mock.calls.map(([, values]) => values)).toEqual([[DOCUMENT]]);
});

it("refuses a row that names the work by an id the caller may not be told", async () => {
  const shown = "cccccccc-0000-4000-8000-000000000003";
  const { url } = await fixture(async () => [row()], resolved(DOCUMENT, shown));
  expect((await get(url(shown))).status).toBe(503);
});

it("gives a null name when the account has none", async () => {
  const { url } = await fixture(async () => [
    row(
      Object.fromEntries([
        ["given_name", null],
        ["family_name", null],
        ["state", "nakon_roka"],
      ]),
    ),
  ]);
  expect(await (await get(url(DOCUMENT))).json()).toMatchObject({
    studentName: null,
    state: "nakon_roka",
  });
});

it("answers 404 for no row and for a refused relation, and 401 without a session", async () => {
  const { url, spy } = await fixture(async () => []);
  expect((await get(url(DOCUMENT))).status).toBe(404);
  expect((await get(url(DOCUMENT), false)).status).toBe(401);
  const calls = spy.mock.calls.length;
  expect((await get(url(`${DOCUMENT}%00`))).status).toBe(404);
  expect(spy.mock.calls.length).toBe(calls);
});

it("maps ZD401, other errors and malformed rows", async () => {
  let mode: "ZD401" | "XX000" | "state" | "other-doc" = "ZD401";
  const { url } = await fixture(async () => {
    if (mode === "ZD401" || mode === "XX000") throw refusal(mode);
    return [
      mode === "state"
        ? row(Object.fromEntries([["state", "bogus"]]))
        : row(Object.fromEntries([["document_id", "drugi-rad"]])),
    ];
  });
  expect((await get(url(DOCUMENT))).status).toBe(401);
  mode = "XX000";
  expect((await get(url(DOCUMENT))).status).toBe(503);
  mode = "state";
  expect((await get(url(DOCUMENT))).status).toBe(503);
  mode = "other-doc";
  expect((await get(url(DOCUMENT))).status).toBe(503);
});

// ARH-E5: the style for one work, for a teacher or mentor of it: the current one of the
// institution, and in v2 (D-332) the one of the work, frozen by its submission.
describe.each([
  ["citation-style", "app.work_citation_style(", {}],
  ["citation-style/v2", "app.work_submitted_citation_style(", { printVersion: 4 }],
])("GET …/%s", (path, call, printed) => {
  const styleUrl = (url: (id: string) => string, id = DOCUMENT) => `${url(id)}/${path}`;

  it("gives the name of the style and nothing else, whatever else the row holds", async () => {
    const { url, spy } = await fixture(async () => [row({ style: "apa", printVersion: 4 })]);
    const response = await get(styleUrl(url));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ citationStyle: "apa", ...printed });
    expect(spy.mock.calls).toEqual([[expect.stringContaining(call), [DOCUMENT]]]);
  });

  it("answers one and the same 404 for a work without a relation and a malformed id", async () => {
    const { url, spy } = await fixture(async () => [{ style: null }]);
    expect((await get(styleUrl(url))).status).toBe(404);
    expect(spy).toHaveBeenCalledTimes(1);
    expect((await get(styleUrl(url, `${DOCUMENT}%00`))).status).toBe(404);
    expect((await get(styleUrl(url), false)).status).toBe(401);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("maps ZD401, ZD403, other errors and a value outside the list", async () => {
    let answer: () => object[] = () => {
      throw refusal("ZD401");
    };
    const { url } = await fixture(async () => answer());
    const status = async () => (await get(styleUrl(url))).status;
    expect(await status()).toBe(401);
    answer = () => {
      throw refusal("ZD403");
    };
    expect(await status()).toBe(404);
    answer = () => {
      throw refusal("XX000");
    };
    expect(await status()).toBe(503);
    for (const rows of [[], [{ style: 7 }], [{ style: "bogus", printVersion: 1 }]]) {
      answer = () => rows;
      expect(await status()).toBe(503);
    }
  });
});

// D-332: the style of every submission of the work, each frozen at its own moment.
describe("GET …/submissions/citation-styles", () => {
  const FIRST = "dddddddd-0000-4000-8000-000000000004";
  const SECOND = "dddddddd-0000-4000-8000-000000000005";
  const stylesUrl = (url: (id: string) => string, id = DOCUMENT) =>
    `${url(id)}/submissions/citation-styles`;
  const submitted = (submissionId: string | null, style: string | null) => ({
    assignmentId: ASSIGNMENT,
    submissionId,
    style,
    printVersion: 2,
  });
  // R-189: the build that took a submission; none for one from before the record.
  const BUILD = { apiVersion: "1.480.0", componentsSha256: "a".repeat(64) };
  const UNRECORDED = { apiVersion: null, componentsSha256: null };
  // The lookup of the ids to show is its own statement; here every id is shown as it is.
  const answering = (rows: object[]) => async (sql: string, values?: readonly unknown[]) => {
    if (sql.includes("app.work_submission_citation_styles(")) return rows;
    if (sql.includes("collaboration.work_refs_hide(")) return [{ withheld: false }];
    return (values?.[1] as string[]).flatMap((id) => resolved(id));
  };

  it("gives the id, the style and the version of every submission and nothing else", async () => {
    const { url } = await fixture(
      answering([
        {
          ...submitted(FIRST, "apa"),
          ...BUILD,
          buildCommit: "0123456",
          requestedAt: "2026-10-01T10:00:00.000Z",
        },
        submitted(SECOND, "ieee"),
      ]),
    );
    const response = await get(stylesUrl(url));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      submissions: [
        { submissionId: FIRST, citationStyle: "apa", printVersion: 2, ...BUILD },
        { submissionId: SECOND, citationStyle: "ieee", printVersion: 2, ...UNRECORDED },
      ],
    });
  });

  it("gives an empty list for a work without a submission", async () => {
    const { url } = await fixture(answering([submitted(null, null)]));
    const response = await get(stylesUrl(url));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ submissions: [] });
  });

  it("answers one and the same 404 for a work without a relation and a malformed id", async () => {
    const { url, spy } = await fixture(answering([]));
    expect((await get(stylesUrl(url))).status).toBe(404);
    const calls = spy.mock.calls.length;
    expect((await get(stylesUrl(url, `${DOCUMENT}%00`))).status).toBe(404);
    expect((await get(stylesUrl(url), false)).status).toBe(401);
    expect(spy).toHaveBeenCalledTimes(calls);
  });

  it.each([
    ["ZD401", 401],
    ["ZD403", 404],
    ["XX000", 503],
  ])("maps %s to %i", async (code, status) => {
    const { url } = await fixture(async () => {
      throw refusal(code);
    });
    expect((await get(stylesUrl(url))).status).toBe(status);
  });

  it("answers 503 for a style outside the list", async () => {
    const { url } = await fixture(answering([submitted(FIRST, "bogus")]));
    expect((await get(stylesUrl(url))).status).toBe(503);
  });
});
