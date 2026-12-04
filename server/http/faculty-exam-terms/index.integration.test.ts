// GET, POST and DELETE /api/v1/institution/faculty-exam-terms
// (SRV-ED-ROK-FAKULTETA) on a real server with the real pipeline, over a fake
// store: the outcomes of the database mapped to statuses, the framing of the
// body, a day that does not exist and 503 for a throw or an answer outside the
// contract. Who may is the database's. All values are invented.
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createFacultyExamTerms,
  type WithActor,
  type ExamTerm,
  type ExamTermInput,
  type ExamTermResult,
  type ExamTermV2,
  type ExamTermV2Input,
  type StudentExamTerms,
} from "../../database/index.ts";
import { createDatabases, createLayers, type Running, startServer } from "../index.ts";

import { createFacultyExamTermRoutes, createFacultyExamTermV2Routes } from "./index.ts";

const ORIGIN = "https://ductura.example.invalid";
const PATH = "/api/v1/institution/faculty-exam-terms";
const COOKIE = "__Host-ductus_session=izmisljeni-token-administratora-00000000001";
const TERM = "00000000-0000-4000-8000-0000000e7001";
const BODY = {
  name: "Zimski ispitni rok",
  startsOn: "2027-01-25",
  sourceUrl: "https://fakultet.example.invalid/studij/ispitni-rokovi",
};
const LISTED: ExamTerm = { termId: TERM, ...BODY, addedAt: "2026-12-01T09:00:00.000Z" };

const list = vi.fn<(token: string) => Promise<ExamTermResult<ExamTerm[]>>>();
const add = vi.fn<(token: string, input: ExamTermInput) => Promise<ExamTermResult<string>>>();
const withdraw = vi.fn<(token: string, termId: string) => Promise<ExamTermResult<null>>>();
const touch = vi.fn(async () => undefined);

let running: Running | undefined;

async function start(): Promise<string> {
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: createFacultyExamTermRoutes({ store: { list, add, withdraw }, recordActivity: touch }),
  });
  return `http://127.0.0.1:${running.port}${PATH}`;
}

afterEach(async () => {
  list.mockReset();
  add.mockReset();
  withdraw.mockReset();
  touch.mockClear();
  await running?.close();
  running = undefined;
});

const writing = { cookie: COOKIE, origin: ORIGIN, "sec-fetch-site": "same-origin" };
const post = (url: string, body: string, headers: Record<string, string> = {}) =>
  fetch(url, {
    method: "POST",
    headers: { ...writing, "content-type": "application/json", ...headers },
    body,
  });
const remove = (url: string, termId: string, headers: Record<string, string> = writing) =>
  fetch(`${url}/${termId}`, { method: "DELETE", headers });
const codeOf = async (got: Response) => ((await got.json()) as { code: string }).code;

describe("the administrator's list", () => {
  it("answers the standing terms, and maps every refusal", async () => {
    const url = await start();
    list.mockResolvedValueOnce({ status: "ok", value: [LISTED] });
    const ready = await fetch(url, { headers: { cookie: COOKIE } });
    expect(ready.status).toBe(200);
    expect(ready.headers.get("cache-control")).toBe("no-store");
    expect(await ready.json()).toEqual({ terms: [LISTED] });

    list.mockResolvedValueOnce({ status: "ok", value: [] });
    expect(await (await fetch(url, { headers: { cookie: COOKIE } })).json()).toEqual({ terms: [] });

    expect((await fetch(url)).status).toBe(401);
    list.mockResolvedValueOnce({ status: "unauthenticated" });
    expect((await fetch(url, { headers: { cookie: COOKIE } })).status).toBe(401);
    list.mockResolvedValueOnce({ status: "forbidden" });
    const forbidden = await fetch(url, { headers: { cookie: COOKIE } });
    expect([forbidden.status, await codeOf(forbidden)]).toEqual([403, "forbidden"]);
  });

  it("refuses any query, and is 503 for a throw or a row outside the contract", async () => {
    const url = await start();
    const query = await fetch(`${url}?courseId=x`, { headers: { cookie: COOKIE } });
    expect([query.status, await codeOf(query)]).toEqual([422, "invalid_input"]);
    expect(list).not.toHaveBeenCalled();

    list.mockRejectedValueOnce(new Error("database down"));
    expect((await fetch(url, { headers: { cookie: COOKIE } })).status).toBe(503);
    list.mockResolvedValueOnce({
      status: "ok",
      value: [{ ...LISTED, sourceUrl: "http://fakultet.example.invalid/x" }],
    });
    expect((await fetch(url, { headers: { cookie: COOKIE } })).status).toBe(503);
  });
});

describe("entering a term", () => {
  it("answers 201 with the term id and records the activity", async () => {
    const url = await start();
    add.mockResolvedValueOnce({ status: "ok", value: TERM });
    const created = await post(url, JSON.stringify(BODY));
    expect(created.status).toBe(201);
    expect(await created.json()).toEqual({ termId: TERM });
    expect(add).toHaveBeenCalledWith(expect.any(String), BODY);
    expect(touch).toHaveBeenCalledTimes(1);
  });

  it("refuses a day that does not exist before the database", async () => {
    const url = await start();
    for (const startsOn of ["2027-02-30", "2027-02-29", "2027-04-31", "2100-01-01", "1999-12-31"]) {
      const got = await post(url, JSON.stringify({ ...BODY, startsOn }));
      expect([startsOn, got.status, await codeOf(got)]).toEqual([startsOn, 422, "invalid_input"]);
    }
    const leap = { ...BODY, startsOn: "2028-02-29" };
    add.mockResolvedValueOnce({ status: "ok", value: TERM });
    expect((await post(url, JSON.stringify(leap))).status).toBe(201);
    expect(add).toHaveBeenCalledTimes(1);
  });

  it("refuses a body outside the closed contract", async () => {
    const url = await start();
    for (const body of [
      { ...BODY, endsOn: "2027-02-05" },
      { ...BODY, sourceUrl: "http://fakultet.example.invalid/x" },
      { ...BODY, sourceUrl: "https://user:secret@fakultet.example.invalid/x" },
      { ...BODY, sourceUrl: "javascript:alert(1)" },
      { ...BODY, name: "" },
      { ...BODY, name: "r".repeat(121) },
      { name: BODY.name, startsOn: BODY.startsOn },
    ]) {
      const got = await post(url, JSON.stringify(body));
      expect([got.status, await codeOf(got)]).toEqual([422, "invalid_input"]);
    }
    expect(add).not.toHaveBeenCalled();
  });

  it("maps the database's outcomes and the framing", async () => {
    const url = await start();
    const cases: [ExamTermResult<string>, number, string][] = [
      [{ status: "unauthenticated" }, 401, "unauthorized"],
      [{ status: "forbidden" }, 403, "forbidden"],
      [{ status: "conflict" }, 409, "conflict"],
      [{ status: "invalid" }, 422, "invalid_input"],
      [{ status: "unavailable" }, 503, "unavailable"],
    ];
    for (const [result, status, code] of cases) {
      add.mockResolvedValueOnce(result);
      const got = await post(url, JSON.stringify(BODY));
      expect([got.status, await codeOf(got)]).toEqual([status, code]);
    }
    add.mockResolvedValueOnce({ status: "ok", value: "not-a-uuid" });
    expect((await post(url, JSON.stringify(BODY))).status).toBe(503);
    add.mockRejectedValueOnce(new Error("database down"));
    expect((await post(url, JSON.stringify(BODY))).status).toBe(503);
    expect(touch).not.toHaveBeenCalled();

    expect((await post(url, "{")).status).toBe(400);
    expect((await post(url, JSON.stringify(BODY), { "content-type": "text/plain" })).status).toBe(
      415,
    );
    expect((await post(url, JSON.stringify(BODY), { cookie: "" })).status).toBe(401);
    expect((await post(url, JSON.stringify(BODY), { "sec-fetch-site": "cross-site" })).status).toBe(
      403,
    );
  });
});

describe("withdrawing a term", () => {
  it("answers 204 with no body and records the activity", async () => {
    const url = await start();
    withdraw.mockResolvedValueOnce({ status: "ok", value: null });
    const got = await remove(url, TERM);
    expect([got.status, await got.text()]).toEqual([204, ""]);
    expect(withdraw).toHaveBeenCalledWith(expect.any(String), TERM);
    expect(touch).toHaveBeenCalledTimes(1);
  });

  it("maps 404, 403, 401 and 503, and the origin layer guards the write", async () => {
    const url = await start();
    const cases: [ExamTermResult<null>, number, string][] = [
      [{ status: "not_found" }, 404, "not_found"],
      [{ status: "forbidden" }, 403, "forbidden"],
      [{ status: "unauthenticated" }, 401, "unauthorized"],
      [{ status: "unavailable" }, 503, "unavailable"],
    ];
    for (const [result, status, code] of cases) {
      withdraw.mockResolvedValueOnce(result);
      const got = await remove(url, TERM);
      expect([got.status, await codeOf(got)]).toEqual([status, code]);
    }
    withdraw.mockRejectedValueOnce(new Error("database down"));
    expect((await remove(url, TERM)).status).toBe(503);
    expect(
      (await remove(url, TERM, { origin: ORIGIN, "sec-fetch-site": "same-origin" })).status,
    ).toBe(401);
    expect((await remove(url, TERM, { ...writing, "sec-fetch-site": "cross-site" })).status).toBe(
      403,
    );
    expect(touch).not.toHaveBeenCalled();
  });
});

// SRV-ROK-V2: the three v2 routes over a fake store.
const V2_PATH = `${PATH}-v2`;
const STUDENT_PATH = `${PATH}-v2/student`;
const PARENT = "00000000-0000-4000-8000-0000000e7002";
const V2_BODY = {
  name: "Zimski ispitni predrok",
  startsOn: "2027-01-18",
  endsOn: "2027-01-22",
  kind: "preterm",
  sourceUrl: BODY.sourceUrl,
};
const LISTED_V2: ExamTermV2 = {
  termId: TERM,
  parentTermId: null,
  name: V2_BODY.name,
  startsOn: V2_BODY.startsOn,
  endsOn: V2_BODY.endsOn,
  kind: "preterm",
  granularity: "period",
  sourceUrl: BODY.sourceUrl,
  scopeNote: null,
  addedAt: "2026-12-01T09:00:00.000Z",
};
const VIEW: StudentExamTerms = {
  primary: {
    name: V2_BODY.name,
    startsOn: V2_BODY.startsOn,
    endsOn: V2_BODY.endsOn,
    kind: "preterm",
    state: "current",
    sourceUrl: BODY.sourceUrl,
    scopeNote: "Svi studiji.",
    writtenWindows: [
      {
        name: "Pisani dio",
        startsOn: "2027-01-18",
        endsOn: "2027-01-19",
        state: "current",
        sourceUrl: BODY.sourceUrl,
        scopeNote: null,
      },
    ],
  },
  alsoCurrent: [],
};

const listV2 = vi.fn<(token: string) => Promise<ExamTermResult<ExamTermV2[]>>>();
const addV2 = vi.fn<(token: string, input: ExamTermV2Input) => Promise<ExamTermResult<string>>>();
const studentV2 = vi.fn<(token: string) => Promise<ExamTermResult<StudentExamTerms>>>();

async function startV2(): Promise<string> {
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: createFacultyExamTermV2Routes({
      store: { listV2, addV2, studentV2 },
      recordActivity: touch,
    }),
  });
  return `http://127.0.0.1:${running.port}`;
}

afterEach(() => {
  listV2.mockReset();
  addV2.mockReset();
  studentV2.mockReset();
});

const read = (url: string, headers: Record<string, string> = { cookie: COOKIE }) =>
  fetch(url, { headers });

describe("v2: the administrator's list and the student's view", () => {
  it("answers 200 with the shapes of the contract and no-store", async () => {
    const base = await startV2();
    listV2.mockResolvedValueOnce({ status: "ok", value: [LISTED_V2] });
    const listed = await read(base + V2_PATH);
    expect(listed.status).toBe(200);
    expect(listed.headers.get("cache-control")).toBe("no-store");
    expect(await listed.json()).toEqual({ terms: [LISTED_V2] });

    studentV2.mockResolvedValueOnce({ status: "ok", value: VIEW });
    const view = await read(base + STUDENT_PATH);
    expect(view.status).toBe(200);
    expect(view.headers.get("cache-control")).toBe("no-store");
    expect(await view.json()).toEqual(VIEW);

    studentV2.mockResolvedValueOnce({ status: "ok", value: { primary: null, alsoCurrent: [] } });
    expect(await (await read(base + STUDENT_PATH)).json()).toEqual({
      primary: null,
      alsoCurrent: [],
    });
  });

  it("is 401 without a session and 422 for any query, before the store", async () => {
    const base = await startV2();
    for (const path of [V2_PATH, STUDENT_PATH]) {
      expect((await read(base + path, {})).status).toBe(401);
      const query = await read(`${base}${path}?courseId=x`);
      expect([query.status, await codeOf(query)]).toEqual([422, "invalid_input"]);
    }
    expect(listV2).not.toHaveBeenCalled();
    expect(studentV2).not.toHaveBeenCalled();
  });

  it("maps every refusal of the store", async () => {
    const base = await startV2();
    const cases: [ExamTermResult<never>, number, string][] = [
      [{ status: "unauthenticated" }, 401, "unauthorized"],
      [{ status: "forbidden" }, 403, "forbidden"],
      [{ status: "not_found" }, 404, "not_found"],
      [{ status: "unavailable" }, 503, "unavailable"],
    ];
    for (const [result, status, code] of cases) {
      listV2.mockResolvedValueOnce(result);
      const listed = await read(base + V2_PATH);
      expect([listed.status, await codeOf(listed)]).toEqual([status, code]);
      studentV2.mockResolvedValueOnce(result);
      const view = await read(base + STUDENT_PATH);
      expect([view.status, await codeOf(view)]).toEqual([status, code]);
    }
  });

  it("is 503 for a throw or an answer outside the contract", async () => {
    const base = await startV2();
    listV2.mockRejectedValueOnce(new Error("database down"));
    expect((await read(base + V2_PATH)).status).toBe(503);
    listV2.mockResolvedValueOnce({
      status: "ok",
      value: [{ ...LISTED_V2, kind: "weekly" as ExamTermV2["kind"] }],
    });
    expect((await read(base + V2_PATH)).status).toBe(503);
    studentV2.mockRejectedValueOnce(new Error("database down"));
    expect((await read(base + STUDENT_PATH)).status).toBe(503);
    studentV2.mockResolvedValueOnce({
      status: "ok",
      value: { primary: { ...VIEW.primary!, state: "ended" as "current" }, alsoCurrent: [] },
    });
    expect((await read(base + STUDENT_PATH)).status).toBe(503);
    studentV2.mockResolvedValueOnce({
      status: "ok",
      value: { primary: null, alsoCurrent: [], extra: 1 } as unknown as StudentExamTerms,
    });
    expect((await read(base + STUDENT_PATH)).status).toBe(503);
  });
});

describe("v2: entering a term", () => {
  it("answers 201, defaults the granularity and turns absent fields into null", async () => {
    const base = await startV2();
    addV2.mockResolvedValueOnce({ status: "ok", value: TERM });
    const created = await post(base + V2_PATH, JSON.stringify(V2_BODY));
    expect(created.status).toBe(201);
    expect(await created.json()).toEqual({ termId: TERM });
    expect(addV2).toHaveBeenLastCalledWith(expect.any(String), {
      ...V2_BODY,
      granularity: "period",
      parentTermId: null,
      scopeNote: null,
    });
    expect(touch).toHaveBeenCalledTimes(1);

    addV2.mockResolvedValueOnce({ status: "ok", value: TERM });
    const full = {
      ...V2_BODY,
      name: "Pisani dio",
      endsOn: "2027-01-19",
      granularity: "written_window",
      parentTermId: PARENT,
      scopeNote: "Svi studiji.",
    };
    expect((await post(base + V2_PATH, JSON.stringify(full))).status).toBe(201);
    expect(addV2).toHaveBeenLastCalledWith(expect.any(String), full);
  });

  it("refuses a body outside the closed contract or with a day that does not exist", async () => {
    const base = await startV2();
    for (const body of [
      { ...V2_BODY, extra: 1 },
      { ...V2_BODY, endsOn: "2027-02-29", startsOn: "2027-02-01" },
      { ...V2_BODY, startsOn: "2027-02-29", endsOn: "2027-03-01" },
      { ...V2_BODY, kind: "weekly" },
      { ...V2_BODY, granularity: "day" },
      { ...V2_BODY, parentTermId: "not-a-uuid" },
      { ...V2_BODY, scopeNote: "" },
      { ...V2_BODY, scopeNote: "n".repeat(501) },
      {
        name: V2_BODY.name,
        startsOn: V2_BODY.startsOn,
        kind: "preterm",
        sourceUrl: BODY.sourceUrl,
      },
    ]) {
      const got = await post(base + V2_PATH, JSON.stringify(body));
      expect([body, got.status, await codeOf(got)]).toEqual([body, 422, "invalid_input"]);
    }
    expect(addV2).not.toHaveBeenCalled();
  });

  it("answers 422 for a reversed interval before the database (the port's check)", async () => {
    // The route hands the interval on; the port refuses it without a query.
    const store = createFacultyExamTerms((async () => {
      throw new Error("the database must not be reached");
    }) as unknown as WithActor);
    running = await startServer({
      host: "127.0.0.1",
      port: 0,
      databases: createDatabases(),
      layers: createLayers({ expectedOrigin: ORIGIN }),
      routes: createFacultyExamTermV2Routes({ store, recordActivity: touch }),
    });
    const url = `http://127.0.0.1:${running.port}${V2_PATH}`;
    const got = await post(url, JSON.stringify({ ...V2_BODY, startsOn: "2027-01-23" }));
    expect([got.status, await codeOf(got)]).toEqual([422, "invalid_input"]);
    expect(touch).not.toHaveBeenCalled();
  });

  it("maps the framing and the store's outcomes", async () => {
    const base = await startV2();
    const text = JSON.stringify(V2_BODY);
    expect((await post(base + V2_PATH, "{")).status).toBe(400);
    expect((await post(base + V2_PATH, text, { "content-type": "text/plain" })).status).toBe(415);
    expect((await post(base + V2_PATH, text, { cookie: "" })).status).toBe(401);
    expect((await post(base + V2_PATH, text, { "sec-fetch-site": "cross-site" })).status).toBe(403);
    const cases: [ExamTermResult<string>, number, string][] = [
      [{ status: "unauthenticated" }, 401, "unauthorized"],
      [{ status: "forbidden" }, 403, "forbidden"],
      [{ status: "not_found" }, 404, "not_found"],
      [{ status: "conflict" }, 409, "conflict"],
      [{ status: "invalid" }, 422, "invalid_input"],
      [{ status: "unavailable" }, 503, "unavailable"],
    ];
    for (const [result, status, code] of cases) {
      addV2.mockResolvedValueOnce(result);
      const got = await post(base + V2_PATH, text);
      expect([got.status, await codeOf(got)]).toEqual([status, code]);
    }
    addV2.mockResolvedValueOnce({ status: "ok", value: "not-a-uuid" });
    expect((await post(base + V2_PATH, text)).status).toBe(503);
    addV2.mockRejectedValueOnce(new Error("database down"));
    expect((await post(base + V2_PATH, text)).status).toBe(503);
    expect(touch).not.toHaveBeenCalled();
  });
});
