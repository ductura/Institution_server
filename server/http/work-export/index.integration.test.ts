// GET /api/v1/works/{documentId}/export over a fake withActor: the cookie, the
// work id, the closed query (pdf is 422), the one statement and its
// parameters, the same bytes and fingerprint for the same version, and every
// refusal as the contract's. Every value is invented.
import { createHash } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";

import { withRefs } from "../../../test-support/work-ref/index.ts";
import {
  createWorkExportReader,
  type WithActor,
  type WorkPlanStore,
} from "../../database/index.ts";
import { createDatabases, createLayers, startServer, type Running } from "../index.ts";
import {
  createWorkExportChapterRoute,
  createWorkExportChoiceRoute,
  createWorkExportRoute,
  createWorkExportWithAllListsRoute,
  createWorkExportWithAbbreviationsRoute,
  createWorkExportWithListsRoute,
  createWorkExportWithUncitedRoute,
} from "./index.ts";

const TOKEN = "E".repeat(43);
const COOKIE = `__Host-ductus_session=${TOKEN}`;
const DOCUMENT = "00000000-0000-4000-8000-0000000000d1";
const SAVED = new Date("2026-11-27T22:41:00.000Z");
const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const BODY = JSON.stringify({
  schemaVersion: 4,
  sources: [],
  nodes: [
    {
      type: "heading",
      id: "00000000-0000-4000-8000-000000000001",
      level: 1,
      children: [{ type: "text", text: "Izmišljeni rad", marks: [] }],
    },
    {
      type: "paragraph",
      id: "00000000-0000-4000-8000-000000000002",
      children: [{ type: "text", text: "Izmišljeni odlomak.", marks: [] }],
    },
  ],
});
const FOUND = { outcome: "found", revision: "3", kind: "saved", body: BODY, savedAt: SAVED };

let running: Running | undefined;
afterEach(async () => {
  await running?.close();
  running = undefined;
});

type Plan = Awaited<ReturnType<WorkPlanStore["read"]>>;

async function serve(answer: object[] | Error, plan: Plan = { status: "not_found" }) {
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
  const deps = [
    createWorkExportReader(withRefs(withActor)),
    async () => async () => ({
      faculty: null,
      citationStyle: "fpzg" as const,
      workCitationStyle: { id: null, family: null, confirmed: false },
      printVersion: 1,
      fields: { title: "Demo", mentor: null },
    }),
  ] as const;
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: "https://ductura.example.invalid" }),
    routes: [
      ...[
        createWorkExportRoute,
        createWorkExportWithUncitedRoute,
        createWorkExportChoiceRoute,
        createWorkExportWithListsRoute,
        createWorkExportChapterRoute,
      ].map((create) => create(...deps)),
      createWorkExportWithAllListsRoute(...deps),
      createWorkExportWithAbbreviationsRoute({ read: async () => plan }, ...deps),
    ],
  });
  const url = (path = DOCUMENT, search = "?format=docx") =>
    `http://127.0.0.1:${running!.port}/api/v1/works/${path}/export${search}`;
  return { url, spy };
}

const get = (url: string, cookie: string | null = COOKIE) =>
  fetch(url, { headers: cookie === null ? {} : { cookie } });
const problem = async (response: Response) => [
  response.status,
  ((await response.json()) as { error?: unknown }).error,
];

it("answers the DOCX with the fingerprint of the snapshot, the same twice", async () => {
  const { url, spy } = await serve([FOUND]);
  const first = await get(url());
  expect(first.status).toBe(200);
  expect(first.headers.get("content-type")).toBe(DOCX);
  const bytes = Buffer.from(await first.arrayBuffer());
  expect(bytes.subarray(0, 4).toString("hex")).toBe("504b0304");
  expect(first.headers.get("x-export-snapshot-sha256")).toMatch(/^[0-9a-f]{64}$/);
  const second = await get(url());
  expect(Buffer.from(await second.arrayBuffer()).equals(bytes)).toBe(true);
  expect(second.headers.get("x-export-snapshot-sha256")).toBe(
    first.headers.get("x-export-snapshot-sha256"),
  );
  expect(createHash("sha256").update(bytes).digest("hex")).toHaveLength(64);
  expect(spy.mock.calls[0]?.[1]).toEqual([DOCUMENT, null]);
});

it("passes versionId as the revision and refuses a row of another revision", async () => {
  const { url, spy } = await serve([FOUND]);
  expect((await get(url(DOCUMENT, "?format=docx&versionId=3"))).status).toBe(200);
  expect(spy.mock.calls[0]?.[1]).toEqual([DOCUMENT, 3]);
  expect(await problem(await get(url(DOCUMENT, "?format=docx&versionId=4")))).toEqual([
    503,
    "unavailable",
  ]);
});

it("refuses without a cookie, a bad query, pdf and a bad work id before the database", async () => {
  const { url, spy } = await serve([FOUND]);
  expect(await problem(await get(url(), null))).toEqual([401, "unauthorized"]);
  for (const search of [
    "",
    "?format=pdf",
    "?format=docx&versionId=0",
    "?format=docx&versionId=03",
    "?format=docx&role=teacher",
    "?format=docx&format=docx",
    "?format=docx&versionId=1&versionId=2",
  ]) {
    expect(await problem(await get(url(DOCUMENT, search)))).toEqual([422, "invalid_input"]);
  }
  expect(await problem(await get(url("%20doc")))).toEqual([404, "not_found"]);
  expect(spy).not.toHaveBeenCalled();
});

it("answers the database's refusals and failures as the contract's", async () => {
  const cases: [object[] | Error, [number, string]][] = [
    [[{ outcome: "not_found" }], [404, "not_found"]],
    [Object.assign(new Error("izmišljeno"), { code: "ZD401" }), [401, "unauthorized"]],
    [new Error("izmišljeno"), [503, "unavailable"]],
    [[], [503, "unavailable"]],
    [[{ ...FOUND, body: "nije json" }], [503, "unavailable"]],
    [
      [{ ...FOUND, body: JSON.stringify({ schemaVersion: 4, sources: [], nodes: "x" }) }],
      [503, "unavailable"],
    ],
  ];
  const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
  for (const [answer, expected] of cases) {
    await running?.close();
    const { url } = await serve(answer);
    expect(await problem(await get(url()))).toEqual(expected);
  }
  quiet.mockRestore();
});

it("keeps the fingerprint of a version when it is submitted afterwards", async () => {
  const sha = async (kind: string) => {
    await running?.close();
    const { url } = await serve([{ ...FOUND, kind }]);
    const response = await get(url());
    return [
      response.headers.get("x-export-snapshot-sha256"),
      await response.arrayBuffer(),
    ] as const;
  };
  const saved = await sha("saved");
  const submitted = await sha("submitted");
  expect(saved[0]).toBe(submitted[0]);
  expect(Buffer.from(saved[1]).equals(Buffer.from(submitted[1]))).toBe(true);
});

// ED-POB-106: the route whose literature also lists uncited sources.
const SOURCE = "0000000a-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const WITH_SOURCE = JSON.stringify({
  ...(JSON.parse(BODY) as object),
  sources: [
    {
      id: SOURCE,
      type: "book",
      authors: [{ kind: "person", family: "Izmišljeni", given: "Ivo" }],
      year: 2021,
      title: "Nenavedena knjiga",
      place: "Zagreb",
      publisher: "Ogledna naklada",
    },
  ],
});

it("lists the uncited sources only on their own route", async () => {
  const { url, spy } = await serve([{ ...FOUND, body: WITH_SOURCE }]);
  const plain = await get(url());
  const plainBytes = Buffer.from(await plain.arrayBuffer());
  expect(plainBytes.includes("Nenavedena knjiga")).toBe(false);
  for (const search of ["?uncited=all", `?uncited=${SOURCE}&versionId=3`]) {
    const answer = await get(
      url(`${DOCUMENT}`, "").replace(/export$/u, `export/with-uncited${search}`),
    );
    expect(answer.status).toBe(200);
    expect(answer.headers.get("content-type")).toBe(DOCX);
    expect(answer.headers.get("x-export-snapshot-sha256")).not.toBe(
      plain.headers.get("x-export-snapshot-sha256"),
    );
    expect(Buffer.from(await answer.arrayBuffer()).includes("Nenavedena knjiga")).toBe(true);
  }
  expect(spy.mock.calls.map(([, values]) => values)).toEqual([
    [DOCUMENT, null],
    [DOCUMENT, null],
    [DOCUMENT, 3],
  ]);
});

it("answers the same bytes as the plain export when nothing is uncited", async () => {
  const { url } = await serve([FOUND]);
  const plain = await get(url());
  const same = await get(url(DOCUMENT, "").replace(/export$/u, "export/with-uncited?uncited=all"));
  expect(same.headers.get("x-export-snapshot-sha256")).toBe(
    plain.headers.get("x-export-snapshot-sha256"),
  );
  expect(await same.arrayBuffer()).toEqual(await plain.arrayBuffer());
});

it("refuses a bad choice of sources before the database, and an unknown source after it", async () => {
  const { url, spy } = await serve([{ ...FOUND, body: WITH_SOURCE }]);
  const at = (search: string) =>
    url(DOCUMENT, "").replace(/export$/u, `export/with-uncited${search}`);
  expect(await problem(await get(at("?uncited=all"), null))).toEqual([401, "unauthorized"]);
  for (const search of [
    "",
    "?uncited=",
    "?uncited=all&uncited=all",
    "?uncited=all&format=docx",
    "?uncited=all&versionId=0",
    "?uncited=nije-id",
  ])
    expect(await problem(await get(at(search))), search).toEqual([422, "invalid_input"]);
  expect(await problem(await get(url(DOCUMENT, "?format=docx&uncited=all")))).toEqual([
    422,
    "invalid_input",
  ]);
  expect(spy).not.toHaveBeenCalled();
  expect(await problem(await get(at("?uncited=0000000c-bbbb-4bbb-8bbb-bbbbbbbbbbbb")))).toEqual([
    422,
    "invalid_input",
  ]);
});

it("does not tell a stranger whether a source is in the work", async () => {
  const { url } = await serve([{ outcome: "not_found" }]);
  const at = url(DOCUMENT, "").replace(/export$/u, `export/with-uncited?uncited=${SOURCE}`);
  expect(await problem(await get(at))).toEqual([404, "not_found"]);
});

it("keeps or leaves out the marker colors on the choice route only (ED-POB-115)", async () => {
  const marked = BODY.replace('"marks":[]', '"marks":[{"type":"highlight","color":"#ffee00"}]');
  const { url, spy } = await serve([{ ...FOUND, body: marked }]);
  const at = (search: string) => url(DOCUMENT, "").replace(/export$/u, `export/choice${search}`);
  const bytes = async (address: string) => Buffer.from(await (await get(address)).arrayBuffer());
  const plain = await bytes(url());
  expect(plain.includes('w:fill="ffee00"')).toBe(true);
  for (const search of ["", "?highlights=keep"])
    expect((await bytes(at(search))).equals(plain), search).toBe(true);
  expect((await bytes(at("?highlights=none"))).includes('w:fill="ffee00"')).toBe(false);
  const calls = spy.mock.calls.length;
  for (const search of ["?highlights=no", "?highlights=none&highlights=none", "?format=docx"])
    expect((await get(at(search))).status, search).toBe(422);
  expect(spy).toHaveBeenCalledTimes(calls);
});

it("ED-POB-129-SRV: serves DOCX and ODT with lists under the snapshot of the plain export", async () => {
  const { url } = await serve([FOUND]);
  const plain = await get(url(DOCUMENT, "?format=docx"));
  const at = (search: string) =>
    url(DOCUMENT, "").replace(/export$/u, `export/with-lists${search}`);
  for (const [format, type] of [
    ["docx", "wordprocessingml"],
    ["odt", "opendocument.text"],
  ]) {
    const listed = await get(at(`?format=${format}&lists=tables,figures`));
    expect(listed.status, format).toBe(200);
    expect(listed.headers.get("content-type")).toContain(type);
    expect(listed.headers.get("x-export-snapshot-sha256")).toBe(
      plain.headers.get("x-export-snapshot-sha256"),
    );
  }
  for (const search of [
    "",
    "?format=docx",
    "?lists=tables",
    "?format=pdf&lists=tables",
    "?format=docx&lists=all",
    "?format=docx&lists=tables,tables",
    "?format=docx&lists=tables&lists=figures",
    "?format=odt&lists=tables&uncited=all",
  ])
    expect(await problem(await get(at(search))), search).toEqual([422, "invalid_input"]);
  expect(await problem(await get(at("?format=docx&lists=tables"), null))).toEqual([
    401,
    "unauthorized",
  ]);
});

it("ED-POB-130: only the route with all lists takes the list of appendices", async () => {
  const { url } = await serve([FOUND]);
  const at = (route: string, search: string) =>
    url(DOCUMENT, "").replace(/export$/u, `export/${route}${search}`);
  for (const format of ["docx", "odt"]) {
    const search = `?format=${format}&lists=tables,appendices`;
    expect((await get(at("with-all-lists", search))).status, format).toBe(200);
    expect(await problem(await get(at("with-lists", search))), format).toEqual([
      422,
      "invalid_input",
    ]);
  }
  expect(await problem(await get(at("with-all-lists", "?format=docx&lists=all")))).toEqual([
    422,
    "invalid_input",
  ]);
});

it("prints the abbreviations of the plan for its owner, and none for another reader", async () => {
  const kept: Plan = {
    status: "ok",
    plan: {
      question: null,
      purposes: [],
      terms: [
        { term: "IZM", definition: "izmišljena kratica", kind: "abbreviation" },
        { term: "pojam", definition: "nije kratica", kind: "term" },
      ],
      updatedAt: "2026-11-27T10:00:00.000Z",
    },
  };
  const path = `${DOCUMENT}/export/with-abbreviations`;
  const exported = async (plan?: Plan) => {
    const { url } = await serve([FOUND], plan);
    const response = await get(url().replace(`${DOCUMENT}/export`, path));
    const bytes = Buffer.from(await response.arrayBuffer());
    const plain = Buffer.from(await (await get(url())).arrayBuffer());
    await running?.close();
    running = undefined;
    return { status: response.status, bytes, plain };
  };

  const owner = await exported(kept);
  expect(owner.status).toBe(200);
  for (const text of ["Popis kratica", "izmišljena kratica"])
    expect(owner.bytes.includes(Buffer.from(text))).toBe(true);
  expect(owner.bytes.includes(Buffer.from("nije kratica"))).toBe(false);

  const other = await exported();
  expect(other.status).toBe(200);
  expect(other.bytes.equals(other.plain)).toBe(true);

  expect((await exported({ status: "unavailable" })).status).toBe(503);
});

// ED-POB-53-SRV: one chapter of the same work.
const CHAPTER = "00000000-0000-4000-8000-000000000001";
const chapterSearch = (chapter: string) => `/chapter?format=docx&chapter=${chapter}`;

it("answers the DOCX of one chapter with the fingerprint of the whole version", async () => {
  const { url } = await serve([FOUND]);
  const whole = await get(url());
  const one = await get(url(DOCUMENT, "").concat(chapterSearch(CHAPTER)));
  expect(one.status).toBe(200);
  expect(one.headers.get("content-type")).toBe(DOCX);
  expect(one.headers.get("x-export-snapshot-sha256")).toBe(
    whole.headers.get("x-export-snapshot-sha256"),
  );
});

it("refuses a chapter the work has not, a bad query, and another's work", async () => {
  const { url } = await serve([FOUND]);
  const chapter = (search: string) => get(url(DOCUMENT, "").concat(search));
  // A paragraph and an id that is nowhere are no chapter.
  for (const wrong of [
    "00000000-0000-4000-8000-000000000002",
    "00000000-0000-4000-8000-000000000099",
  ])
    expect(await problem(await chapter(chapterSearch(wrong)))).toEqual([422, "invalid_input"]);
  for (const search of [
    "/chapter?format=docx",
    "/chapter?chapter=" + CHAPTER,
    "/chapter?format=odt&chapter=" + CHAPTER,
    "/chapter?format=docx&chapter=uvod",
    chapterSearch(CHAPTER) + "&uncited=all",
  ])
    expect(await problem(await chapter(search))).toEqual([422, "invalid_input"]);
  await running?.close();
  const other = await serve([{ outcome: "not_found" }]);
  expect(await problem(await get(other.url(DOCUMENT, "").concat(chapterSearch(CHAPTER))))).toEqual([
    404,
    "not_found",
  ]);
});
