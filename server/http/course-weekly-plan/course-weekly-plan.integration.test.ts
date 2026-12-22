// NF-KOL-TJEDNI-SRV: the weekly plan of a course on a real server with the real pipeline, over a
// fake port and an in-memory file store: the six routes (success shapes, 401, cross-site 403,
// malformed ids and week numbers 404, bodies outside the contract or the file rules 422 before the
// port or the store), the bytes of a download checked against their record, and 503 for an answer
// outside the contract. All values are invented.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { afterEach, describe, expect, it } from "vitest";

import { courseWeeklyPlanRoutes } from "../../contracts/index.ts";
import type {
  CourseWeekMaterialFile,
  CourseWeeklyPlanPort,
  CourseWeeklyPlanResult,
} from "../../database/index.ts";
import type { AttachmentStorage } from "../attachments/index.ts";
import { createDatabases, createLayers, type Running, startServer } from "../index.ts";

import { createCourseWeeklyPlanRoutes } from "./index.ts";

const ORIGIN = "https://ductura.example.invalid";
const TOKEN = "izmisljeni-token-nastavnika-000000000000001";
const COOKIE = `__Host-ductus_session=${TOKEN}`;
const WRITE = {
  cookie: COOKIE,
  origin: ORIGIN,
  "sec-fetch-site": "same-origin",
  "content-type": "application/json",
};
const COURSE = "00000000-0000-4000-8000-0000000c0001";
const MATERIAL = "00000000-0000-4000-8000-00000000f001";
const ASSIGNMENT = "00000000-0000-4000-8000-0000000000a1";

const PLAN = {
  courseId: COURSE,
  weeks: [
    {
      weekNumber: 1,
      title: "Uvod",
      startsOn: "2026-10-05",
      note: null,
      materials: [
        {
          materialId: MATERIAL,
          kind: "presentation",
          title: "Predavanje 1",
          fileName: "predavanje-1.pdf",
          mediaType: "application/pdf",
          byteSize: 38,
          url: null,
          addedAt: "2026-10-01T08:00:00.000Z",
        },
      ],
      assignments: [
        { assignmentId: ASSIGNMENT, title: "Seminar 1", dueAt: "2026-10-12T10:00:00.000Z" },
      ],
    },
  ],
};
const READ: CourseWeeklyPlanResult = { status: "read", plan: PLAN as never };

const PDF_BYTES = Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\n%%EOF\n", "latin1");
const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const REF = "00000000-0000-4000-8000-00000000aa01";

let running: Running | undefined;
let calls: unknown[][] = [];
let reply: () => Promise<unknown> = async () => READ;
let fileRecord: CourseWeekMaterialFile | { status: "not_found" } | undefined;
let stored = new Map<string, Buffer>();
let putCalls = 0;
let storeInTransaction = true;

const storage: AttachmentStorage = {
  async put(ref, bytes) {
    putCalls += 1;
    stored.set(ref, bytes);
  },
  async read(ref) {
    const bytes = stored.get(ref);
    if (bytes === undefined) throw new Error("no such file");
    return bytes;
  },
};

async function start(): Promise<string> {
  const answer = (name: string, ...args: unknown[]) => (calls.push([name, ...args]), reply());
  const port = {
    readAsTeacher: (...a: unknown[]) => answer("readAsTeacher", ...a),
    readAsStudent: (...a: unknown[]) => answer("readAsStudent", ...a),
    writeWeek: (...a: unknown[]) => answer("writeWeek", ...a),
    async addMaterial(...a: unknown[]) {
      const store = a.pop() as () => Promise<void>;
      calls.push(["addMaterial", ...a]);
      const result = (await reply()) as CourseWeeklyPlanResult;
      if (result.status === "read" && storeInTransaction) await store();
      return result;
    },
    removeMaterial: (...a: unknown[]) => answer("removeMaterial", ...a),
    async readMaterialFile(...a: unknown[]) {
      calls.push(["readMaterialFile", ...a]);
      return fileRecord === undefined
        ? { status: "not_found" }
        : "status" in fileRecord
          ? fileRecord
          : { status: "read", file: fileRecord };
    },
  } as unknown as CourseWeeklyPlanPort;
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: createCourseWeeklyPlanRoutes(port, storage),
  });
  return `http://127.0.0.1:${running.port}/api/v1`;
}

afterEach(async () => {
  calls = [];
  reply = async () => READ;
  fileRecord = undefined;
  stored = new Map();
  putCalls = 0;
  storeInTransaction = true;
  await running?.close();
  running = undefined;
});

const teacherPlan = (base: string, id = COURSE) => `${base}/teacher/courses/${id}/weekly-plan`;
const send = (
  url: string,
  method: string,
  body?: unknown,
  headers: Record<string, string> = WRITE,
) =>
  fetch(url, {
    method,
    headers,
    ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }),
  });
const WEEK = { title: "Uvod", startsOn: "2026-10-05", note: null, assignmentIds: [ASSIGNMENT] };
const material = (patch: Record<string, unknown> = {}) => ({
  kind: "presentation",
  title: "Predavanje 1",
  fileName: "predavanje-1.pdf",
  fileBase64: PDF_BYTES.toString("base64"),
  url: null,
  ...patch,
});

describe("the six routes are mounted", () => {
  it("the factory serves exactly the six contracts", () => {
    const ids = createCourseWeeklyPlanRoutes({} as CourseWeeklyPlanPort, storage).map(
      (route) => route.contract.id,
    );
    expect(ids.toSorted()).toEqual(courseWeeklyPlanRoutes.map((route) => route.id).toSorted());
    expect(ids).toHaveLength(6);
  });

  it("the entry point mounts them over the main database", () => {
    const entry = readFileSync(new URL("../../server.ts", import.meta.url), "utf8").replace(
      /\/\*[\s\S]*?\*\/|\/\/[^\n]*/gu,
      "",
    );
    expect(entry).toContain("...createCourseWeeklyPlanRoutesFor(databases.main, process.env");
  });
});

describe("teacher.course-weekly-plan.get and student.course-weekly-plan.get", () => {
  it("the teacher reads with the token and the id in lowercase", async () => {
    const base = await start();
    const got = await fetch(teacherPlan(base, COURSE.toUpperCase()), {
      headers: { cookie: COOKIE },
    });
    expect(got.status).toBe(200);
    expect(await got.json()).toEqual(PLAN);
    expect(calls).toEqual([["readAsTeacher", TOKEN, COURSE]]);
  });

  it("the student reads on the student route, and a navigation is allowed", async () => {
    const base = await start();
    const got = await fetch(`${base}/student/courses/${COURSE}/weekly-plan`, {
      headers: { cookie: COOKIE, "sec-fetch-site": "none" },
    });
    expect(got.status).toBe(200);
    expect(await got.json()).toEqual(PLAN);
    expect(calls).toEqual([["readAsStudent", TOKEN, COURSE]]);
  });

  it.each([
    ["unauthorized", 401],
    ["forbidden", 403],
    ["not_found", 404],
  ])("the port's %s is %i", async (status, http) => {
    reply = async () => ({ status });
    const base = await start();
    expect((await fetch(teacherPlan(base), { headers: { cookie: COOKIE } })).status).toBe(http);
  });

  it("without a cookie both reads are 401 and the port is not asked", async () => {
    const base = await start();
    expect((await fetch(teacherPlan(base))).status).toBe(401);
    expect((await fetch(`${base}/student/courses/${COURSE}/weekly-plan`)).status).toBe(401);
    expect(calls).toEqual([]);
  });

  it("a cross-site read is 403 and the port is not asked", async () => {
    const base = await start();
    const headers = { cookie: COOKIE, "sec-fetch-site": "cross-site" };
    expect((await fetch(teacherPlan(base), { headers })).status).toBe(403);
    expect((await fetch(`${base}/student/courses/${COURSE}/weekly-plan`, { headers })).status).toBe(
      403,
    );
    expect(calls).toEqual([]);
  });

  it.each(["nije-uuid", `${COURSE}x`])("a malformed id %s is 404 without asking", async (id) => {
    const base = await start();
    expect((await fetch(teacherPlan(base, id), { headers: { cookie: COOKIE } })).status).toBe(404);
    expect(
      (await fetch(`${base}/student/courses/${id}/weekly-plan`, { headers: { cookie: COOKIE } }))
        .status,
    ).toBe(404);
    expect(calls).toEqual([]);
  });

  it.each([
    ["incomplete weeks", { courseId: COURSE, weeks: [{ weekNumber: 1 }] }],
    ["a week 61", { courseId: COURSE, weeks: [{ ...PLAN.weeks[0], weekNumber: 61 }] }],
    ["a course that is no uuid", { courseId: "abc", weeks: [] }],
  ])("an answer with %s is 503", async (_name, plan) => {
    reply = async () => ({ status: "read", plan });
    const base = await start();
    expect((await fetch(teacherPlan(base), { headers: { cookie: COOKIE } })).status).toBe(503);
  });

  it("an error of the port is 503", async () => {
    reply = async () => {
      throw new Error("izmišljen kvar baze");
    };
    const base = await start();
    expect((await fetch(teacherPlan(base), { headers: { cookie: COOKIE } })).status).toBe(503);
  });
});

describe("teacher.course-week.put", () => {
  const url = (base: string, week: string | number = 1) => `${teacherPlan(base)}/weeks/${week}`;

  it("writes the week as given, ids in lowercase, and answers the plan", async () => {
    const base = await start();
    const got = await send(url(base), "PUT", {
      ...WEEK,
      assignmentIds: [ASSIGNMENT],
      note: "Izmišljena bilješka",
    });
    expect(got.status).toBe(200);
    expect(await got.json()).toEqual(PLAN);
    expect(calls).toEqual([
      [
        "writeWeek",
        TOKEN,
        COURSE,
        1,
        {
          title: "Uvod",
          startsOn: "2026-10-05",
          note: "Izmišljena bilješka",
          assignmentIds: [ASSIGNMENT],
        },
      ],
    ]);
  });

  it("a week without date and title is written as nulls", async () => {
    const base = await start();
    const empty = { title: null, startsOn: null, note: null, assignmentIds: [] };
    expect((await send(url(base, 60), "PUT", empty)).status).toBe(200);
    expect(calls).toEqual([["writeWeek", TOKEN, COURSE, 60, empty]]);
  });

  it("without a cookie it is 401", async () => {
    const base = await start();
    const anonymous = Object.fromEntries(Object.entries(WRITE).filter(([key]) => key !== "cookie"));
    expect((await send(url(base), "PUT", WEEK, anonymous)).status).toBe(401);
    expect(calls).toEqual([]);
  });

  it("a write from another origin is refused by the guard before the port", async () => {
    const base = await start();
    const got = await send(url(base), "PUT", WEEK, {
      ...WRITE,
      origin: "https://drugi.example.invalid",
    });
    expect(got.status).toBeGreaterThanOrEqual(400);
    expect(got.status).toBeLessThan(500);
    expect(calls).toEqual([]);
  });

  it.each(["2026-02-30", "2026-13-01", "1999-12-31", "3000-01-01", "2026-00-10"])(
    "an impossible or out-of-range date %s is 422 and the port is not asked",
    async (startsOn) => {
      const base = await start();
      expect((await send(url(base), "PUT", { ...WEEK, startsOn })).status).toBe(422);
      expect(calls).toEqual([]);
    },
  );

  it.each([
    ["0", 404],
    ["61", 404],
    ["01", 404],
    ["x", 404],
    ["1.5", 404],
  ])("week %s is %i and the port is not asked", async (week, status) => {
    const base = await start();
    expect((await send(url(base, week), "PUT", WEEK)).status).toBe(status);
    expect(calls).toEqual([]);
  });

  it("a malformed course id is 404 without asking", async () => {
    const base = await start();
    expect((await send(`${teacherPlan(base, "nije-uuid")}/weeks/1`, "PUT", WEEK)).status).toBe(404);
    expect(calls).toEqual([]);
  });

  it.each([
    ["an unknown member", { ...WEEK, extra: 1 }],
    ["a missing member", { title: "Uvod" }],
    ["an empty title", { ...WEEK, title: "" }],
    ["a title of 201 characters", { ...WEEK, title: "a".repeat(201) }],
    ["21 assignments", { ...WEEK, assignmentIds: Array.from({ length: 21 }, () => ASSIGNMENT) }],
    ["an assignment id that is no uuid", { ...WEEK, assignmentIds: ["x"] }],
    ["a NUL in the note", { ...WEEK, note: "a\u0000b" }],
    ["a date not in YYYY-MM-DD", { ...WEEK, startsOn: "5.10.2026." }],
  ])("a body with %s is 422 and the port is not asked", async (_name, body) => {
    const base = await start();
    expect((await send(url(base), "PUT", body)).status).toBe(422);
    expect(calls).toEqual([]);
  });

  it("a body that is not JSON is 400, another content type 415", async () => {
    const base = await start();
    expect((await send(url(base), "PUT", "{")).status).toBe(400);
    expect(
      (
        await send(url(base), "PUT", JSON.stringify(WEEK), {
          ...WRITE,
          "content-type": "text/plain",
        })
      ).status,
    ).toBe(415);
    expect(calls).toEqual([]);
  });

  it("the database's refusals are 403, 404 and 422", async () => {
    const base = await start();
    for (const [status, http] of [
      ["forbidden", 403],
      ["not_found", 404],
      ["invalid_input", 422],
    ] as const) {
      reply = async () => ({ status });
      expect((await send(url(base), "PUT", WEEK)).status).toBe(http);
    }
  });

  it("an answer outside the contract is 503", async () => {
    reply = async () => ({ status: "read", plan: { courseId: "abc", weeks: [] } });
    const base = await start();
    expect((await send(url(base), "PUT", WEEK)).status).toBe(503);
  });
});

describe("teacher.course-week-materials.post", () => {
  const url = (base: string, week: string | number = 2) =>
    `${teacherPlan(base)}/weeks/${week}/materials`;

  it("a file: the port gets its type, size and SHA-256 and the callback stores the bytes", async () => {
    const base = await start();
    const got = await send(url(base), "POST", material());
    expect(got.status).toBe(200);
    expect(await got.json()).toEqual(PLAN);
    expect(calls).toHaveLength(1);
    const [name, token, course, week, input] = calls[0] as [
      string,
      string,
      string,
      number,
      { file: { storageRef: string } },
    ];
    expect([name, token, course, week]).toEqual(["addMaterial", TOKEN, COURSE, 2]);
    expect(input).toEqual({
      kind: "presentation",
      title: "Predavanje 1",
      file: {
        fileName: "predavanje-1.pdf",
        mediaType: "application/pdf",
        byteSize: PDF_BYTES.length,
        sha256: sha256(PDF_BYTES),
        storageRef: expect.stringMatching(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u),
      },
    });
    expect(stored.get(input.file.storageRef)).toEqual(PDF_BYTES);
    expect(putCalls).toBe(1);
  });

  it("a link: no file is stored", async () => {
    const base = await start();
    const got = await send(
      url(base),
      "POST",
      material({
        kind: "literature",
        title: "Izmišljeni članak",
        fileName: null,
        fileBase64: null,
        url: "https://izmisljeno.example.invalid/clanak",
      }),
    );
    expect(got.status).toBe(200);
    expect(calls).toEqual([
      [
        "addMaterial",
        TOKEN,
        COURSE,
        2,
        {
          kind: "literature",
          title: "Izmišljeni članak",
          url: "https://izmisljeno.example.invalid/clanak",
        },
      ],
    ]);
    expect(putCalls).toBe(0);
  });

  it("a refusal of the database stores nothing", async () => {
    reply = async () => ({ status: "invalid_input" });
    const base = await start();
    expect((await send(url(base), "POST", material())).status).toBe(422);
    expect(putCalls).toBe(0);
  });

  it("a file and a link together are 422 before the port", async () => {
    const base = await start();
    const got = await send(
      url(base),
      "POST",
      material({ url: "https://izmisljeno.example.invalid/x" }),
    );
    expect(got.status).toBe(422);
    expect(calls).toEqual([]);
    expect(putCalls).toBe(0);
  });

  it.each([
    ["neither a file nor a link", material({ fileName: null, fileBase64: null })],
    ["a name without bytes", material({ fileBase64: null })],
    ["bytes without a name", material({ fileName: null })],
    [
      "a link that is not https",
      material({ fileName: null, fileBase64: null, url: "http://x.example.invalid/a" }),
    ],
    ["a kind outside the set", material({ kind: "video" })],
    ["a title that is empty", material({ title: "" })],
    ["bytes that are not base64", material({ fileBase64: "***nije***" })],
    [
      "base64 that is not canonical",
      material({ fileBase64: `${PDF_BYTES.toString("base64")}A===`.slice(0, -2) }),
    ],
  ])("a body with %s is 422 and nothing is stored", async (_name, body) => {
    const base = await start();
    expect((await send(url(base), "POST", body)).status).toBe(422);
    expect(calls).toEqual([]);
    expect(putCalls).toBe(0);
  });

  it.each([
    ["a name and bytes that disagree", material({ fileName: "predavanje.pptx" })],
    ["a type that is not recognised", material({ fileName: "program.exe" })],
    [
      "a PDF name over text",
      material({ fileBase64: Buffer.from("<script>alert(1)</script>").toString("base64") }),
    ],
  ])("%s is 422 and the port and the store are untouched", async (_name, body) => {
    const base = await start();
    expect((await send(url(base), "POST", body)).status).toBe(422);
    expect(calls).toEqual([]);
    expect(putCalls).toBe(0);
    expect(stored.size).toBe(0);
  });

  it("a file over 10 MiB is refused and nothing is stored", async () => {
    const base = await start();
    const big = Buffer.concat([Buffer.from("%PDF-"), Buffer.alloc(10 * 1024 * 1024)]);
    const got = await send(url(base), "POST", material({ fileBase64: big.toString("base64") }));
    expect([413, 422]).toContain(got.status);
    expect(calls).toEqual([]);
    expect(putCalls).toBe(0);
  });

  it("week 61 and a malformed course are 404 without asking", async () => {
    const base = await start();
    expect((await send(url(base, 61), "POST", material())).status).toBe(404);
    expect(
      (await send(`${teacherPlan(base, "nije-uuid")}/weeks/1/materials`, "POST", material()))
        .status,
    ).toBe(404);
    expect(calls).toEqual([]);
    expect(putCalls).toBe(0);
  });

  it("without a cookie it is 401", async () => {
    const base = await start();
    const anonymous = Object.fromEntries(Object.entries(WRITE).filter(([key]) => key !== "cookie"));
    expect((await send(url(base), "POST", material(), anonymous)).status).toBe(401);
    expect(calls).toEqual([]);
  });

  it("an error of the store is 503", async () => {
    const failing = { ...storage, put: async () => Promise.reject(new Error("pohrana")) };
    await running?.close();
    running = await startServer({
      host: "127.0.0.1",
      port: 0,
      databases: createDatabases(),
      layers: createLayers({ expectedOrigin: ORIGIN }),
      routes: createCourseWeeklyPlanRoutes(
        {
          addMaterial: async (
            _t: string,
            _c: string,
            _w: number,
            _m: unknown,
            store: () => Promise<void>,
          ) => {
            await store();
            return READ;
          },
        } as unknown as CourseWeeklyPlanPort,
        failing,
      ),
    });
    const got = await send(
      `http://127.0.0.1:${running.port}/api/v1/teacher/courses/${COURSE}/weekly-plan/weeks/1/materials`,
      "POST",
      material(),
    );
    expect(got.status).toBe(503);
  });
});

describe("teacher.course-week-materials.delete", () => {
  const url = (base: string, id = MATERIAL) => `${teacherPlan(base)}/materials/${id}`;

  it("removes and answers the plan", async () => {
    const base = await start();
    const got = await send(url(base), "DELETE");
    expect(got.status).toBe(200);
    expect(await got.json()).toEqual(PLAN);
    expect(calls).toEqual([["removeMaterial", TOKEN, COURSE, MATERIAL]]);
  });

  it("without a cookie it is 401; a malformed id is 404; the port is not asked", async () => {
    const base = await start();
    const anonymous = Object.fromEntries(Object.entries(WRITE).filter(([key]) => key !== "cookie"));
    expect((await send(url(base), "DELETE", undefined, anonymous)).status).toBe(401);
    expect((await send(url(base, "nije-uuid"), "DELETE")).status).toBe(404);
    expect(
      (await send(`${teacherPlan(base, "nije-uuid")}/materials/${MATERIAL}`, "DELETE")).status,
    ).toBe(404);
    expect(calls).toEqual([]);
  });

  it("the database's 403 and 404 pass through", async () => {
    const base = await start();
    reply = async () => ({ status: "forbidden" });
    expect((await send(url(base), "DELETE")).status).toBe(403);
    reply = async () => ({ status: "not_found" });
    expect((await send(url(base), "DELETE")).status).toBe(404);
  });
});

describe("course.weekly-plan-material.get", () => {
  const url = (base: string, course = COURSE, id = MATERIAL) =>
    `${base}/courses/${course}/weekly-plan/materials/${id}`;
  const record = (bytes: Buffer = PDF_BYTES, patch: Partial<CourseWeekMaterialFile> = {}) => ({
    materialId: MATERIAL,
    fileName: "predavanje-1.pdf",
    mediaType: "application/pdf",
    byteSize: bytes.length,
    sha256: sha256(bytes),
    storageRef: REF,
    ...patch,
  });

  it("serves the bytes with their type, a download name and no caching", async () => {
    stored.set(REF, PDF_BYTES);
    fileRecord = record();
    const base = await start();
    const got = await fetch(url(base), { headers: { cookie: COOKIE } });
    expect(got.status).toBe(200);
    expect(Buffer.from(await got.arrayBuffer())).toEqual(PDF_BYTES);
    expect(got.headers.get("content-type")).toBe("application/pdf");
    expect(got.headers.get("content-disposition")).toBe('attachment; filename="predavanje-1.pdf"');
    expect(got.headers.get("cache-control")).toBe("private, no-store");
    expect(got.headers.get("x-content-type-options")).toBe("nosniff");
    expect(calls).toEqual([["readMaterialFile", TOKEN, COURSE, MATERIAL]]);
  });

  it("a name with other characters carries the exact name too", async () => {
    stored.set(REF, PDF_BYTES);
    fileRecord = record(PDF_BYTES, { fileName: "Predavanje č.pdf" });
    const base = await start();
    const got = await fetch(url(base), { headers: { cookie: COOKIE } });
    expect(got.headers.get("content-disposition")).toContain(
      "filename*=UTF-8''Predavanje%20%C4%8D.pdf",
    );
  });

  it("a file posted through the route is served back byte for byte", async () => {
    const base = await start();
    await send(`${teacherPlan(base)}/weeks/1/materials`, "POST", material());
    const input = (calls[0] as unknown[])[4] as { file: CourseWeekMaterialFile };
    fileRecord = { ...input.file, materialId: MATERIAL };
    const got = await fetch(url(base), { headers: { cookie: COOKIE } });
    expect(got.status).toBe(200);
    expect(Buffer.from(await got.arrayBuffer())).toEqual(PDF_BYTES);
  });

  it("bytes that do not match their record are 503, never served", async () => {
    stored.set(REF, Buffer.from("%PDF-1.4 promijenjeno\n"));
    fileRecord = record();
    const base = await start();
    const got = await fetch(url(base), { headers: { cookie: COOKIE } });
    expect(got.status).toBe(503);
    expect(got.headers.get("content-type")).not.toBe("application/pdf");
  });

  it("a record of the same size but another hash is 503", async () => {
    stored.set(REF, PDF_BYTES);
    fileRecord = record(PDF_BYTES, { sha256: "b".repeat(64) });
    const base = await start();
    expect((await fetch(url(base), { headers: { cookie: COOKIE } })).status).toBe(503);
  });

  it("a file missing from the store is 503", async () => {
    fileRecord = record();
    const base = await start();
    expect((await fetch(url(base), { headers: { cookie: COOKIE } })).status).toBe(503);
  });

  it("no relation to the course is 404", async () => {
    fileRecord = { status: "not_found" };
    const base = await start();
    expect((await fetch(url(base), { headers: { cookie: COOKIE } })).status).toBe(404);
  });

  it("without a cookie 401, cross-site 403, malformed ids 404; the port is not asked", async () => {
    const base = await start();
    expect((await fetch(url(base))).status).toBe(401);
    expect(
      (await fetch(url(base), { headers: { cookie: COOKIE, "sec-fetch-site": "cross-site" } }))
        .status,
    ).toBe(403);
    expect((await fetch(url(base, "nije-uuid"), { headers: { cookie: COOKIE } })).status).toBe(404);
    expect(
      (await fetch(url(base, COURSE, "nije-uuid"), { headers: { cookie: COOKIE } })).status,
    ).toBe(404);
    expect(calls).toEqual([]);
  });
});

describe("the request key of a material (ARH-S9b)", () => {
  const KEY = "0F0F0F0F-0000-4000-8000-0000000000AB";
  const url = (base: string) => `${base}/teacher/courses/${COURSE}/weekly-plan/weeks/2/materials`;

  it("reaches the port in lower case", async () => {
    const got = await send(url(await start()), "POST", material({ requestKey: KEY }));
    expect(got.status).toBe(200);
    expect(calls[0]?.at(-1)).toMatchObject({ requestKey: KEY.toLowerCase() });
  });

  it("a key that is not one is 422 before the port", async () => {
    const got = await send(url(await start()), "POST", material({ requestKey: "nije-uuid" }));
    expect(got.status).toBe(422);
    expect(calls).toEqual([]);
    expect(putCalls).toBe(0);
  });
});
