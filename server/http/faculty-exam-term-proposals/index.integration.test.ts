// The exam term proposal routes (SRV-ROK-PRIJEDLOZI) on a real server with the
// real pipeline, over a fake store: the document turned into proposals of the
// caller's faculty, everything that does not hold together refused before the
// store, the outcomes of the database mapped to statuses and 503 for a throw or
// an answer outside the contract. Who may is the database's. All values are
// invented.
import { afterEach, describe, expect, it, vi } from "vitest";

import type {
  ExamTermProposal,
  ExamTermProposalInput,
  ExamTermResult,
} from "../../database/index.ts";
import { createDatabases, createLayers, type Running, startServer } from "../index.ts";

import { createFacultyExamTermProposalRoutes } from "./index.ts";

const ORIGIN = "https://ductura.example.invalid";
const PATH = "/api/v1/institution/faculty-exam-term-proposals";
const COOKIE = "__Host-ductus_session=izmisljeni-token-administratora-00000000001";
const PROPOSAL = "5a1e0c00-7b2d-4c3e-8f40-0000000e7501";
const TERM = "3f2c9a10-5b7e-4c21-9d3a-0a1b2c3d4e75";
const PDF = "https://fakultet.example.invalid/akademski-kalendar.pdf";
const PAGE = "https://fakultet.example.invalid/ispitni-rokovi";
const SHA_PDF = "3b".repeat(32);
const SHA_PAGE = "9e".repeat(32);
const FETCHED = "2026-12-01T08:00:00.000Z";

/** A document of two faculties; "fak" is the caller's. */
function document() {
  return {
    schema: "ductura-local-calendar-proposal/1",
    academicYear: "2026/2027",
    timezone: "Europe/Zagreb",
    demoOnly: true,
    notApiPayload: true,
    faculties: [
      { key: "fak", name: "Izmišljeni fakultet", sourceUrl: PAGE, academicCalendarUrl: PDF },
      {
        key: "drugi",
        name: "Drugi izmišljeni fakultet",
        sourceUrl: "https://drugi.example.invalid/",
      },
    ],
    terms: [
      {
        faculty: "fak",
        id: "fak-winter",
        name: "Zimski ispitni rok",
        startsOn: "2027-02-01",
        endsOn: "2027-02-26",
        kind: "regular",
        granularity: "period",
        sourceUrl: PDF,
        scopeNote: "Dva termina.",
      },
      {
        faculty: "fak",
        id: "fak-winter-written-1",
        name: "Zimski ispitni rok – pisani dio, 1. termin",
        startsOn: "2027-02-01",
        endsOn: "2027-02-05",
        kind: "regular",
        granularity: "written_window",
        parentId: "fak-winter",
        sourceUrl: PAGE,
      },
      {
        faculty: "drugi",
        id: "drugi-winter",
        name: "Zimski ispitni rok",
        startsOn: "2027-01-25",
        endsOn: "2027-02-19",
        kind: "regular",
        granularity: "period",
        sourceUrl: "https://drugi.example.invalid/rokovi",
      },
    ],
    limitations: ["Nije raspored ispita pojedinačnih kolegija."],
    facultyKey: "fak",
    tool: "alat-rok-skupljac/1",
    sources: [
      { url: PDF, sha256: SHA_PDF, fetchedAt: FETCHED },
      { url: PAGE, sha256: SHA_PAGE, fetchedAt: FETCHED },
    ],
  };
}

const LOADED: ExamTermProposalInput[] = [
  {
    name: "Zimski ispitni rok",
    startsOn: "2027-02-01",
    endsOn: "2027-02-26",
    kind: "regular",
    granularity: "period",
    parent: null,
    scopeNote: "Dva termina.",
    sourceUrl: PDF,
    sourceSha256: SHA_PDF,
    fetchedAt: FETCHED,
  },
  {
    name: "Zimski ispitni rok – pisani dio, 1. termin",
    startsOn: "2027-02-01",
    endsOn: "2027-02-05",
    kind: "regular",
    granularity: "written_window",
    parent: { name: "Zimski ispitni rok", startsOn: "2027-02-01" },
    scopeNote: null,
    sourceUrl: PAGE,
    sourceSha256: SHA_PAGE,
    fetchedAt: FETCHED,
  },
];
const LISTED: ExamTermProposal = {
  ...LOADED[1]!,
  proposalId: PROPOSAL,
  tool: "alat-rok-skupljac/1",
  loadedAt: "2026-12-01T09:00:00.000Z",
};

const list = vi.fn<(token: string) => Promise<ExamTermResult<ExamTermProposal[]>>>();
const load =
  vi.fn<
    (
      token: string,
      tool: string,
      terms: readonly ExamTermProposalInput[],
    ) => Promise<ExamTermResult<{ added: number; unchanged: number; superseded: number }>>
  >();
const confirm = vi.fn<(token: string, id: string) => Promise<ExamTermResult<string>>>();
const reject = vi.fn<(token: string, id: string) => Promise<ExamTermResult<null>>>();
const touch = vi.fn(async () => undefined);

let running: Running | undefined;

async function start(): Promise<string> {
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: createFacultyExamTermProposalRoutes({
      store: { list, load, confirm, reject },
      recordActivity: touch,
    }),
  });
  return `http://127.0.0.1:${running.port}${PATH}`;
}

afterEach(async () => {
  for (const mock of [list, load, confirm, reject]) mock.mockReset();
  touch.mockClear();
  await running?.close();
  running = undefined;
});

const writing = { cookie: COOKIE, origin: ORIGIN, "sec-fetch-site": "same-origin" };
const post = (url: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(url, {
    method: "POST",
    headers: { ...writing, "content-type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
const decide = (url: string, id: string, what: "confirm" | "reject", headers = writing) =>
  fetch(`${url}/${id}/${what}`, { method: "POST", headers });
const codeOf = async (got: Response) => ((await got.json()) as { code: string }).code;

describe("the list of pending proposals", () => {
  it("answers the proposals, refuses a query and maps every refusal", async () => {
    const url = await start();
    list.mockResolvedValueOnce({ status: "ok", value: [LISTED] });
    const ready = await fetch(url, { headers: { cookie: COOKIE } });
    expect([ready.status, ready.headers.get("cache-control")]).toEqual([200, "no-store"]);
    expect(await ready.json()).toEqual({ proposals: [LISTED] });

    expect((await fetch(url)).status).toBe(401);
    const query = await fetch(`${url}?status=rejected`, { headers: { cookie: COOKIE } });
    expect([query.status, await codeOf(query)]).toEqual([422, "invalid_input"]);
    expect(list).toHaveBeenCalledTimes(1);

    list.mockResolvedValueOnce({ status: "forbidden" });
    expect((await fetch(url, { headers: { cookie: COOKIE } })).status).toBe(403);
    list.mockRejectedValueOnce(new Error("database down"));
    expect((await fetch(url, { headers: { cookie: COOKIE } })).status).toBe(503);
    list.mockResolvedValueOnce({
      status: "ok",
      value: [{ ...LISTED, sourceSha256: "XYZ" }],
    });
    expect((await fetch(url, { headers: { cookie: COOKIE } })).status).toBe(503);
  });
});

describe("loading a document", () => {
  it("hands the store only the caller's faculty, with each source's hash and fetch, and the period of a window", async () => {
    const url = await start();
    load.mockResolvedValueOnce({ status: "ok", value: { added: 2, unchanged: 0, superseded: 0 } });
    const got = await post(url, document());
    expect([got.status, got.headers.get("cache-control")]).toEqual([200, "no-store"]);
    expect(await got.json()).toEqual({ added: 2, unchanged: 0, superseded: 0 });
    expect(load).toHaveBeenCalledWith(expect.any(String), "alat-rok-skupljac/1", LOADED);
    expect(touch).toHaveBeenCalledTimes(1);
  });

  const refused: [string, (doc: ReturnType<typeof document>) => unknown][] = [
    [
      "an unknown key",
      (doc) => ({ ...doc, institutionId: "00000000-0000-4000-8000-000000000001" }),
    ],
    ["another schema", (doc) => ({ ...doc, schema: "ductura-local-calendar-proposal/2" })],
    ["another time zone", (doc) => ({ ...doc, timezone: "UTC" })],
    ["a faculty not in the document", (doc) => ({ ...doc, facultyKey: "treci" })],
    ["a faculty without terms of its own", (doc) => ({ ...doc, terms: doc.terms.slice(2) })],
    [
      "a term of a faculty not in the document",
      (doc) => {
        doc.terms[2]!.faculty = "treci";
        return doc;
      },
    ],
    [
      "two faculties of one key",
      (doc) => ({ ...doc, faculties: [doc.faculties[0], doc.faculties[0]] }),
    ],
    [
      "two terms of one id",
      (doc) => {
        doc.terms[1]!.id = "fak-winter";
        return doc;
      },
    ],
    ["a source fetched twice", (doc) => ({ ...doc, sources: [...doc.sources, doc.sources[0]] })],
    ["a source the tool did not fetch", (doc) => ({ ...doc, sources: doc.sources.slice(0, 1) })],
    [
      "a day that does not exist",
      (doc) => {
        doc.terms[0]!.endsOn = "2027-02-30";
        return doc;
      },
    ],
    [
      "a window without a period",
      (doc) => {
        delete (doc.terms[1] as { parentId?: string }).parentId;
        return doc;
      },
    ],
    [
      "a window under another window",
      (doc) => {
        doc.terms[0]!.granularity = "written_window";
        return doc;
      },
    ],
    [
      "a window under the period of another faculty",
      (doc) => {
        doc.terms[1]!.parentId = "drugi-winter";
        return doc;
      },
    ],
    [
      "a period with a parent",
      (doc) => {
        (doc.terms[0] as { parentId?: string }).parentId = "fak-winter";
        return doc;
      },
    ],
    [
      "an upper-case hash",
      (doc) => {
        doc.sources[0]!.sha256 = SHA_PDF.toUpperCase();
        return doc;
      },
    ],
    ["a tool label with a space", (doc) => ({ ...doc, tool: "alat rok" })],
    [
      "a fetch time without milliseconds",
      (doc) => {
        doc.sources[0]!.fetchedAt = "2026-12-01T08:00:00Z";
        return doc;
      },
    ],
    [
      "a fetch time that is no instant",
      (doc) => {
        doc.sources[0]!.fetchedAt = "2026-12-01T25:00:00.000Z";
        return doc;
      },
    ],
    [
      "a name with a space at the end",
      (doc) => {
        doc.terms[0]!.name = "Zimski ispitni rok ";
        return doc;
      },
    ],
  ];
  it.each(refused)("refuses %s with 422 before the store", async (_what, change) => {
    const url = await start();
    const got = await post(url, change(document()));
    expect([got.status, await codeOf(got)]).toEqual([422, "invalid_input"]);
    expect(load).not.toHaveBeenCalled();
  });

  it("frames the body and maps the store's refusals", async () => {
    const url = await start();
    expect((await post(url, document(), { "content-type": "text/plain" })).status).toBe(415);
    expect((await post(url, '{"facultyKey": ')).status).toBe(400);
    expect(
      (
        await fetch(url, {
          method: "POST",
          headers: {
            origin: ORIGIN,
            "sec-fetch-site": "same-origin",
            "content-type": "application/json",
          },
          body: JSON.stringify(document()),
        })
      ).status,
    ).toBe(401);
    for (const [status, code] of [
      ["forbidden", 403],
      ["conflict", 409],
      ["invalid", 422],
    ] as const) {
      load.mockResolvedValueOnce({ status });
      expect((await post(url, document())).status).toBe(code);
    }
    load.mockRejectedValueOnce(new Error("database down"));
    expect((await post(url, document())).status).toBe(503);
    load.mockResolvedValueOnce({ status: "ok", value: { added: -1, unchanged: 0, superseded: 0 } });
    expect((await post(url, document())).status).toBe(503);
    expect(touch).not.toHaveBeenCalled();
  });
});

describe("one click", () => {
  it("confirms a proposal as its term, and maps every refusal", async () => {
    const url = await start();
    confirm.mockResolvedValueOnce({ status: "ok", value: TERM });
    const got = await decide(url, PROPOSAL, "confirm");
    expect([got.status, got.headers.get("cache-control")]).toEqual([200, "no-store"]);
    expect(await got.json()).toEqual({ termId: TERM });
    expect(confirm).toHaveBeenCalledWith(expect.any(String), PROPOSAL);
    expect(touch).toHaveBeenCalledTimes(1);

    for (const [status, code] of [
      ["forbidden", 403],
      ["not_found", 404],
      ["conflict", 409],
    ] as const) {
      confirm.mockResolvedValueOnce({ status });
      const refusedAnswer = await decide(url, PROPOSAL, "confirm");
      expect(refusedAnswer.status).toBe(code);
    }
    expect((await decide(url, PROPOSAL, "confirm", { ...writing, cookie: "" })).status).toBe(401);
    confirm.mockRejectedValueOnce(new Error("database down"));
    expect((await decide(url, PROPOSAL, "confirm")).status).toBe(503);
    confirm.mockResolvedValueOnce({ status: "ok", value: "not-a-uuid" });
    expect((await decide(url, PROPOSAL, "confirm")).status).toBe(503);
  });

  it("refuses a body and a cross-site request before the store", async () => {
    const url = await start();
    const withBody = await fetch(`${url}/${PROPOSAL}/confirm`, {
      method: "POST",
      headers: { ...writing, "content-type": "application/json" },
      body: "{}",
    });
    expect(withBody.status).toBe(413);
    const crossSite = await decide(url, PROPOSAL, "confirm", {
      ...writing,
      "sec-fetch-site": "cross-site",
    });
    expect([crossSite.status, await codeOf(crossSite)]).toEqual([403, "cross_site"]);
    expect(confirm).not.toHaveBeenCalled();
  });

  it("rejects a proposal with 204, and maps every refusal", async () => {
    const url = await start();
    reject.mockResolvedValueOnce({ status: "ok", value: null });
    const got = await decide(url, PROPOSAL, "reject");
    expect([got.status, got.headers.get("cache-control")]).toEqual([204, "no-store"]);
    expect(reject).toHaveBeenCalledWith(expect.any(String), PROPOSAL);
    for (const [status, code] of [
      ["forbidden", 403],
      ["not_found", 404],
      ["conflict", 409],
    ] as const) {
      reject.mockResolvedValueOnce({ status });
      expect((await decide(url, PROPOSAL, "reject")).status).toBe(code);
    }
    reject.mockRejectedValueOnce(new Error("database down"));
    expect((await decide(url, PROPOSAL, "reject")).status).toBe(503);
  });
});
