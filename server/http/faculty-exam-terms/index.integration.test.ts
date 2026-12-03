// GET, POST and DELETE /api/v1/institution/faculty-exam-terms
// (SRV-ED-ROK-FAKULTETA) on a real server with the real pipeline, over a fake
// store: the outcomes of the database mapped to statuses, the framing of the
// body, a day that does not exist and 503 for a throw or an answer outside the
// contract. Who may is the database's. All values are invented.
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ExamTerm, ExamTermInput, ExamTermResult } from "../../database/index.ts";
import { createDatabases, createLayers, type Running, startServer } from "../index.ts";

import { createFacultyExamTermRoutes } from "./index.ts";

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
