// NF-N-OBJAVA-SRV: the announcement routes on a real server with the real pipeline, over a fake
// port: success shapes (201, 200 pages), 401, cross-site GET 403, malformed ids 404, malformed
// cursor 422, bodies outside the contract 422 before the port (title of 121 characters, empty text,
// wrong content type 415), refusals of the port as problems, the two sides kept apart, and 503 for
// an answer outside the contract. All values are invented.
import { afterEach, describe, expect, it } from "vitest";

import type {
  CourseAnnouncementPostResult,
  CourseAnnouncementsPort,
  CourseAnnouncementsResult,
} from "../../database/index.ts";
import { createDatabases, createLayers, type Running, startServer } from "../index.ts";

import { createCourseAnnouncementsRoutes } from "./index.ts";

const ORIGIN = "https://ductura.example.invalid";
const COOKIE = `__Host-ductus_session=izmisljeni-token-nastavnika-000000000000001`;
const WRITE = {
  cookie: COOKIE,
  origin: ORIGIN,
  "sec-fetch-site": "same-origin",
  "content-type": "application/json",
};
const COURSE = "00000000-0000-4000-8000-0000000c0001";
const GROUP = "00000000-0000-4000-8000-0000000d0001";
const AUTHOR = "00000000-0000-4000-8000-000000000101";
const KEY = "0F0F0F0F-0000-4000-8000-0000000000AB";
const ANNOUNCEMENT = {
  announcementId: "00000000-0000-4000-8000-0000000a0001",
  groupId: null,
  title: "Promjena termina",
  body: "Izmišljeni tekst obavijesti.\nDrugi redak.",
  authorId: AUTHOR,
  correctsId: null,
  createdAt: "2026-12-01T08:00:00.123Z",
};
const PAGE: CourseAnnouncementsResult = {
  status: "read",
  page: { courseId: COURSE, announcements: [ANNOUNCEMENT], nextBefore: null },
};
const CREATED: CourseAnnouncementPostResult = { status: "created", announcement: ANNOUNCEMENT };

let running: Running | undefined;
let calls: unknown[][] = [];
let page: () => Promise<CourseAnnouncementsResult> = async () => PAGE;
let created: () => Promise<CourseAnnouncementPostResult> = async () => CREATED;

async function start(): Promise<string> {
  const port: CourseAnnouncementsPort = {
    post: async (...a) => (calls.push(["post", ...a]), created()),
    readAsTeacher: async (...a) => (calls.push(["readAsTeacher", ...a]), page()),
    readAsStudent: async (...a) => (calls.push(["readAsStudent", ...a]), page()),
  };
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: createCourseAnnouncementsRoutes(port),
  });
  return `http://127.0.0.1:${running.port}/api/v1`;
}

afterEach(async () => {
  calls = [];
  page = async () => PAGE;
  created = async () => CREATED;
  await running?.close();
  running = undefined;
});

const teacherUrl = (base: string, id = COURSE, query = "") =>
  `${base}/teacher/courses/${id}/announcements${query}`;
const studentUrl = (base: string, id = COURSE, query = "") =>
  `${base}/student/courses/${id}/announcements${query}`;
const get = (url: string, headers: Record<string, string> = { cookie: COOKIE }) =>
  fetch(url, { headers });
const post = (url: string, body: unknown, headers: Record<string, string> = WRITE) =>
  fetch(url, {
    method: "POST",
    headers,
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
const INPUT = { title: "Promjena termina", body: "Izmišljeni tekst obavijesti." };

describe("POST teacher announcements", () => {
  it("posts to the whole course and answers 201 with the announcement", async () => {
    const base = await start();
    const response = await post(teacherUrl(base), INPUT);
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ announcement: ANNOUNCEMENT });
    expect(calls).toEqual([
      [
        "post",
        "izmisljeni-token-nastavnika-000000000000001",
        COURSE,
        { title: INPUT.title, body: INPUT.body, groupId: null, correctsId: null },
      ],
    ]);
  });

  it("passes a group and a correction, lower-cased", async () => {
    const base = await start();
    const correction = "00000000-0000-4000-8000-0000000A0001".toLowerCase();
    expect(
      (await post(teacherUrl(base), { ...INPUT, groupId: GROUP, correctsId: correction })).status,
    ).toBe(201);
    expect(calls[0]?.[3]).toEqual({
      ...INPUT,
      groupId: GROUP,
      correctsId: correction,
    });
  });

  it("ARH-S9b: passes the request key lower-cased; a malformed one is 422 before the port", async () => {
    const base = await start();
    expect((await post(teacherUrl(base), { ...INPUT, requestKey: KEY })).status).toBe(201);
    expect(calls[0]?.[3]).toEqual({
      ...INPUT,
      groupId: null,
      correctsId: null,
      requestKey: KEY.toLowerCase(),
    });
    calls = [];
    for (const requestKey of ["nije-uuid", "", null, 5])
      expect((await post(teacherUrl(base), { ...INPUT, requestKey })).status).toBe(422);
    expect(calls).toEqual([]);
  });

  it("accepts the longest title and text, refuses one more character before the port", async () => {
    const base = await start();
    expect(
      (await post(teacherUrl(base), { title: "a".repeat(120), body: "b".repeat(4000) })).status,
    ).toBe(201);
    calls = [];
    expect((await post(teacherUrl(base), { ...INPUT, title: "a".repeat(121) })).status).toBe(422);
    expect((await post(teacherUrl(base), { ...INPUT, body: "b".repeat(4001) })).status).toBe(422);
    expect(calls).toEqual([]);
  });

  it.each([
    ["an empty text", { title: "T", body: "" }],
    ["an empty title", { title: "", body: "x" }],
    ["a missing text", { title: "T" }],
    ["an unknown field", { ...INPUT, authorId: AUTHOR }],
    ["a malformed group", { ...INPUT, groupId: "nije-uuid" }],
    ["a malformed correction", { ...INPUT, correctsId: 5 }],
    ["an escaped NUL", { title: "T\u0000", body: "x" }],
    ["a number as the text", { title: "T", body: 5 }],
  ])("refuses %s with 422 before the port", async (_name, body) => {
    const base = await start();
    expect((await post(teacherUrl(base), body)).status).toBe(422);
    expect(calls).toEqual([]);
  });

  it("refuses a wrong content type 415, broken JSON 400, a foreign origin 403, no session 401", async () => {
    const base = await start();
    expect(
      (
        await post(teacherUrl(base), JSON.stringify(INPUT), {
          ...WRITE,
          "content-type": "text/plain",
        })
      ).status,
    ).toBe(415);
    expect((await post(teacherUrl(base), "{oops")).status).toBe(400);
    expect(
      (await post(teacherUrl(base), INPUT, { ...WRITE, origin: "https://other.example.invalid" }))
        .status,
    ).toBe(403);
    const anonymous = { ...WRITE, cookie: "" };
    expect((await post(teacherUrl(base), INPUT, anonymous)).status).toBe(401);
    expect(calls).toEqual([]);
  });

  it("a malformed course id is 404 before the port", async () => {
    const base = await start();
    expect((await post(teacherUrl(base, "nije-uuid"), INPUT)).status).toBe(404);
    expect(calls).toEqual([]);
  });

  it.each([
    [{ status: "unauthorized" }, 401],
    [{ status: "forbidden" }, 403],
    [{ status: "not_found" }, 404],
    [{ status: "invalid_input" }, 422],
  ] as const)(
    "a refusal %j of the port is %i and writes no announcement body",
    async (result, status) => {
      const base = await start();
      created = async () => result;
      const response = await post(teacherUrl(base), INPUT);
      expect(response.status).toBe(status);
      expect(JSON.stringify(await response.json())).not.toContain("announcement");
    },
  );

  it("503 when the port throws or the row is outside the contract", async () => {
    const base = await start();
    created = async () => {
      throw new Error("down");
    };
    expect((await post(teacherUrl(base), INPUT)).status).toBe(503);
    created = async () =>
      ({
        status: "created",
        announcement: { ...ANNOUNCEMENT, createdAt: "jučer" },
      }) as never;
    expect((await post(teacherUrl(base), INPUT)).status).toBe(503);
  });
});

describe("GET announcements, both sides", () => {
  it("each side reads through its own port function", async () => {
    const base = await start();
    const teacher = await get(teacherUrl(base));
    expect(teacher.status).toBe(200);
    expect(teacher.headers.get("cache-control")).toBe("no-store");
    expect(await teacher.json()).toEqual({
      courseId: COURSE,
      announcements: [ANNOUNCEMENT],
      nextBefore: null,
    });
    expect((await get(studentUrl(base))).status).toBe(200);
    expect(calls.map((c) => [c[0], c[2], c[3]])).toEqual([
      ["readAsTeacher", COURSE, null],
      ["readAsStudent", COURSE, null],
    ]);
  });

  it("a student on the teacher side and a teacher on the student side read 404", async () => {
    const base = await start();
    page = async () => ({ status: "not_found" });
    expect((await get(teacherUrl(base))).status).toBe(404);
    expect((await get(studentUrl(base))).status).toBe(404);
    expect(await (await get(studentUrl(base))).json()).not.toHaveProperty("announcements");
  });

  it("passes a cursor, lower-cased", async () => {
    const base = await start();
    const cursor = "00000000-0000-4000-8000-0000000A0001";
    await get(studentUrl(base, COURSE, `?before=${cursor}`));
    expect(calls[0]?.[3]).toBe(cursor.toLowerCase());
  });

  it.each(["?before=", "?before=nije-uuid", "?before=1&before=2", "?limit=5", "?x=1"])(
    "refuses the query %s with 422 before the port",
    async (query) => {
      const base = await start();
      expect((await get(teacherUrl(base, COURSE, query))).status).toBe(422);
      expect(calls).toEqual([]);
    },
  );

  it("a cursor outside the course is the port's 404", async () => {
    const base = await start();
    page = async () => ({ status: "not_found" });
    expect(
      (await get(teacherUrl(base, COURSE, "?before=00000000-0000-4000-8000-0000000a0009"))).status,
    ).toBe(404);
  });

  it("a malformed course id is 404, no session 401, a cross-site GET 403, all before the port", async () => {
    const base = await start();
    expect((await get(teacherUrl(base, "nije-uuid"))).status).toBe(404);
    expect((await get(studentUrl(base), {})).status).toBe(401);
    for (const site of ["cross-site", "same-site"]) {
      expect((await get(studentUrl(base), { cookie: COOKIE, "sec-fetch-site": site })).status).toBe(
        403,
      );
      expect((await get(teacherUrl(base), { cookie: COOKIE, "sec-fetch-site": site })).status).toBe(
        403,
      );
    }
    expect(
      (await get(teacherUrl(base), { cookie: COOKIE, "sec-fetch-site": "same-origin" })).status,
    ).toBe(200);
    expect((await get(teacherUrl(base), { cookie: COOKIE, "sec-fetch-site": "none" })).status).toBe(
      200,
    );
    expect(calls).toHaveLength(2);
  });

  it("503 for a page outside the contract (51 announcements) and for a port that throws", async () => {
    const base = await start();
    page = async () => ({
      status: "read",
      page: {
        courseId: COURSE,
        announcements: Array.from({ length: 51 }, () => ANNOUNCEMENT),
        nextBefore: null,
      },
    });
    expect((await get(studentUrl(base))).status).toBe(503);
    page = async () => {
      throw new Error("down");
    };
    expect((await get(teacherUrl(base))).status).toBe(503);
  });

  it("a page of 50 with a cursor passes the contract", async () => {
    const base = await start();
    page = async () => ({
      status: "read",
      page: {
        courseId: COURSE,
        announcements: Array.from({ length: 50 }, () => ANNOUNCEMENT),
        nextBefore: ANNOUNCEMENT.announcementId,
      },
    });
    const body = (await (await get(studentUrl(base))).json()) as { announcements: unknown[] };
    expect(body.announcements).toHaveLength(50);
  });
});
