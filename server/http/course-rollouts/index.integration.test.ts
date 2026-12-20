// GET /api/v1/institution/course-rollouts and PUT, DELETE
// /api/v1/institution/course-rollouts/{courseId}
// (SRV-PIL-UVODJENJE-PO-KOLEGIJIMA) on a real server with the real pipeline,
// over a fake store: the outcomes of the database mapped to statuses, the
// framing of the body, days that do not exist, an end before the start and 503
// for a throw or an answer outside the contract. Who may is the database's.
// All values are invented.
import { afterEach, describe, expect, it, vi } from "vitest";

import type {
  CourseRollout,
  CourseRolloutInput,
  CourseRolloutResult,
} from "../../database/index.ts";
import { createDatabases, createLayers, type Running, startServer } from "../index.ts";

import { createCourseRolloutRoutes } from "./index.ts";

const ORIGIN = "https://ductura.example.invalid";
const PATH = "/api/v1/institution/course-rollouts";
const COOKIE = "__Host-ductus_session=izmisljeni-token-administratora-00000000001";
const COURSE = "00000000-0000-4000-8000-0000000c0101";
const TERM = "00000000-0000-4000-8000-0000000e7001";
const BODY: CourseRolloutInput = { startsOn: "2027-02-01", endsOn: null, examTermId: TERM };
const LISTED: CourseRollout = {
  courseId: COURSE,
  courseName: "Uvod u izmišljeno pisanje",
  academicYear: "2026/2027",
  startsOn: "2027-02-01",
  endsOn: null,
  examTermId: TERM,
  state: "planned",
};

const list = vi.fn<(token: string) => Promise<CourseRolloutResult<CourseRollout[]>>>();
const assign =
  vi.fn<
    (token: string, id: string, input: CourseRolloutInput) => Promise<CourseRolloutResult<null>>
  >();
const clear = vi.fn<(token: string, id: string) => Promise<CourseRolloutResult<null>>>();
const touch = vi.fn(async () => undefined);

let running: Running | undefined;

async function start(): Promise<string> {
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: createCourseRolloutRoutes({ store: { list, assign, clear }, recordActivity: touch }),
  });
  return `http://127.0.0.1:${running.port}${PATH}`;
}

afterEach(async () => {
  list.mockReset();
  assign.mockReset();
  clear.mockReset();
  touch.mockClear();
  await running?.close();
  running = undefined;
});

const writing = { cookie: COOKIE, origin: ORIGIN, "sec-fetch-site": "same-origin" };
const put = (url: string, id: string, body: string, headers: Record<string, string> = {}) =>
  fetch(`${url}/${id}`, {
    method: "PUT",
    headers: { ...writing, "content-type": "application/json", ...headers },
    body,
  });
const remove = (url: string, id: string, headers: Record<string, string> = writing) =>
  fetch(`${url}/${id}`, { method: "DELETE", headers });
const codeOf = async (got: Response) => ((await got.json()) as { code: string }).code;

describe("the administrator's list", () => {
  it("answers the courses with their state, and maps every refusal", async () => {
    const url = await start();
    list.mockResolvedValueOnce({ status: "ok", value: [LISTED] });
    const ready = await fetch(url, { headers: { cookie: COOKIE } });
    expect(ready.status).toBe(200);
    expect(ready.headers.get("cache-control")).toBe("no-store");
    expect(await ready.json()).toEqual({ courses: [LISTED] });

    expect((await fetch(url)).status).toBe(401);
    list.mockResolvedValueOnce({ status: "forbidden" });
    const forbidden = await fetch(url, { headers: { cookie: COOKIE } });
    expect([forbidden.status, await codeOf(forbidden)]).toEqual([403, "forbidden"]);
  });

  it("refuses any query, and is 503 for a throw or a row outside the contract", async () => {
    const url = await start();
    const query = await fetch(`${url}?x=1`, { headers: { cookie: COOKIE } });
    expect([query.status, await codeOf(query)]).toEqual([422, "invalid_input"]);
    expect(list).not.toHaveBeenCalled();

    list.mockRejectedValueOnce(new Error("database down"));
    expect((await fetch(url, { headers: { cookie: COOKIE } })).status).toBe(503);
    list.mockResolvedValueOnce({
      status: "ok",
      value: [{ ...LISTED, state: "someday" as unknown as CourseRollout["state"] }],
    });
    expect((await fetch(url, { headers: { cookie: COOKIE } })).status).toBe(503);
  });
});

describe("setting a date", () => {
  it("answers 204, passes the course from the path and records the activity", async () => {
    const url = await start();
    assign.mockResolvedValueOnce({ status: "ok", value: null });
    const got = await put(url, COURSE, JSON.stringify(BODY));
    expect(got.status).toBe(204);
    expect(got.headers.get("cache-control")).toBe("no-store");
    expect(assign).toHaveBeenCalledWith(expect.any(String), COURSE, BODY);
    expect(touch).toHaveBeenCalledTimes(1);
  });

  it("maps the refusals of the database", async () => {
    const url = await start();
    for (const [status, code, outcome] of [
      [401, "unauthorized", "unauthenticated"],
      [403, "forbidden", "forbidden"],
      [404, "not_found", "not_found"],
      [422, "invalid_input", "invalid"],
    ] as const) {
      assign.mockResolvedValueOnce({ status: outcome });
      const got = await put(url, COURSE, JSON.stringify(BODY));
      expect([got.status, await codeOf(got)]).toEqual([status, code]);
    }
    expect(touch).not.toHaveBeenCalled();
  });

  it("refuses a body the contract refuses, without asking the database", async () => {
    const url = await start();
    const bad = [
      JSON.stringify({ ...BODY, extra: 1 }),
      JSON.stringify({ ...BODY, startsOn: "2027-02-30" }),
      JSON.stringify({ ...BODY, endsOn: "2027-13-01" }),
      JSON.stringify({ ...BODY, endsOn: "2027-01-31" }),
      JSON.stringify({ startsOn: BODY.startsOn, endsOn: null }),
      JSON.stringify({ ...BODY, examTermId: "nije-uuid" }),
    ];
    for (const body of bad) {
      const got = await put(url, COURSE, body);
      expect([got.status, await codeOf(got)]).toEqual([422, "invalid_input"]);
    }
    expect((await put(url, COURSE, "{")).status).toBe(400);
    expect(
      (await put(url, COURSE, JSON.stringify(BODY), { "content-type": "text/plain" })).status,
    ).toBe(415);
    expect(assign).not.toHaveBeenCalled();
  });

  it("needs a session and the origin check, and is 503 for a throw", async () => {
    const url = await start();
    const noCookie = await fetch(`${url}/${COURSE}`, {
      method: "PUT",
      headers: {
        origin: ORIGIN,
        "sec-fetch-site": "same-origin",
        "content-type": "application/json",
      },
      body: JSON.stringify(BODY),
    });
    expect(noCookie.status).toBe(401);
    const crossSite = await put(url, COURSE, JSON.stringify(BODY), {
      "sec-fetch-site": "cross-site",
    });
    expect(crossSite.status).toBe(403);
    assign.mockRejectedValueOnce(new Error("database down"));
    expect((await put(url, COURSE, JSON.stringify(BODY))).status).toBe(503);
  });
});

describe("clearing a date", () => {
  it("answers 204 and records the activity", async () => {
    const url = await start();
    clear.mockResolvedValueOnce({ status: "ok", value: null });
    const got = await remove(url, COURSE);
    expect(got.status).toBe(204);
    expect(clear).toHaveBeenCalledWith(expect.any(String), COURSE);
    expect(touch).toHaveBeenCalledTimes(1);
  });

  it("maps the refusals, needs a session, and is 503 for a throw", async () => {
    const url = await start();
    clear.mockResolvedValueOnce({ status: "not_found" });
    const missing = await remove(url, COURSE);
    expect([missing.status, await codeOf(missing)]).toEqual([404, "not_found"]);
    clear.mockResolvedValueOnce({ status: "forbidden" });
    expect((await remove(url, COURSE)).status).toBe(403);
    expect(
      (await remove(url, COURSE, { origin: ORIGIN, "sec-fetch-site": "same-origin" })).status,
    ).toBe(401);
    clear.mockRejectedValueOnce(new Error("database down"));
    expect((await remove(url, COURSE)).status).toBe(503);
  });
});
