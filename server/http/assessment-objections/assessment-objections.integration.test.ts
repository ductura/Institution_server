// NF-N-PRIGOVOR-SRV: the objection routes on a real server with the real pipeline, over a fake
// port: success shapes (200, 201), 401, cross-site GET 403, malformed ids 404 before the port,
// bodies outside the contract 422 before the port, the port's refusals as problems (409 conflict
// and not_open, 422, 404, the trail's 403), ids lowercased on the way in, and 503 for an answer
// outside the contract or a throw. All values are invented.
import { afterEach, describe, expect, it } from "vitest";

import type { AssessmentObjections } from "../../database/index.ts";
import { createDatabases, createLayers, type Running, startServer } from "../index.ts";

import { createAssessmentObjectionRoutes } from "./index.ts";

const ORIGIN = "https://ductura.example.invalid";
const STUDENT = "__Host-ductus_session=izmisljeni-token-studenta-00000000000000001";
const TEACHER = "__Host-ductus_session=izmisljeni-token-nastavnika-000000000000001";
const DOC = "izmisljeni-rad-prigovor";
const PUB = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a01";
const LATER = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a06";
const OBJ = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a02";
const ASSIGNMENT = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a03";
const STUDENT_ID = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a04";
const TEACHER_ID = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a05";
const NODE = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b";
const TEXT = "Izmišljeni prigovor.\nDrugi redak.";
const OWN = {
  id: OBJ,
  publicationId: PUB,
  criterionId: "sources",
  nodeId: NODE,
  text: TEXT,
  state: "received" as const,
  answer: null,
  correctedPublicationId: null,
  createdAt: "2026-12-10T09:15:00.123Z",
  answeredAt: null,
};
const TEACHER_ROW = {
  ...OWN,
  state: "answered" as const,
  answer: "Izmišljeni odgovor.",
  answeredAt: "2026-12-10T12:00:00.000Z",
  documentId: DOC,
  studentId: STUDENT_ID,
  answeredBy: TEACHER_ID,
};
const WINDOW = { publicationId: PUB, openUntil: "2026-12-18T23:00:00.000Z", open: true };
const EVENT = {
  id: "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a07",
  objectionId: OBJ,
  assignmentId: ASSIGNMENT,
  action: "filed" as const,
  occurredAt: "2026-12-10T09:15:00.123Z",
};

type Port = AssessmentObjections;
let running: Running | undefined;
let calls: unknown[][] = [];
let answers: { [K in keyof Port]?: () => ReturnType<Port[K]> } = {};

async function start(): Promise<string> {
  const port: Port = {
    readOwn: async (...a) => (
      calls.push(["readOwn", ...a]),
      answers.readOwn?.() ?? { status: "read", window: WINDOW, objections: [OWN] }
    ),
    file: async (...a) => (
      calls.push(["file", ...a]),
      answers.file?.() ?? { status: "filed", objection: OWN }
    ),
    listForTeacher: async (...a) => (
      calls.push(["listForTeacher", ...a]),
      answers.listForTeacher?.() ?? { status: "read", objections: [TEACHER_ROW] }
    ),
    answer: async (...a) => (
      calls.push(["answer", ...a]),
      answers.answer?.() ?? { status: "answered", objection: TEACHER_ROW }
    ),
    trail: async (...a) => (
      calls.push(["trail", ...a]),
      answers.trail?.() ?? { status: "read", events: [EVENT], nextBefore: null }
    ),
  };
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: createAssessmentObjectionRoutes(port),
  });
  return `http://127.0.0.1:${running.port}/api/v1`;
}

afterEach(async () => {
  calls = [];
  answers = {};
  await running?.close();
  running = undefined;
});

const write = (cookie: string) => ({
  cookie,
  origin: ORIGIN,
  "sec-fetch-site": "same-origin",
  "content-type": "application/json",
});
const get = (url: string, cookie?: string, extra: Record<string, string> = {}) =>
  fetch(url, { headers: { ...(cookie === undefined ? {} : { cookie }), ...extra } });
const post = (url: string, body: unknown, headers: Record<string, string>) =>
  fetch(url, {
    method: "POST",
    headers,
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
const own = (base: string, doc = DOC) =>
  `${base}/works/${encodeURIComponent(doc)}/assessment-objections`;
const teacherList = (base: string, id = ASSIGNMENT) =>
  `${base}/teacher/assignments/${id}/assessment-objections`;
const answerUrl = (base: string, assignment = ASSIGNMENT, objection = OBJ) =>
  `${base}/teacher/assignments/${assignment}/assessment-objections/${objection}/answer`;
const INPUT = { publicationId: PUB, text: TEXT, criterionId: "sources", nodeId: NODE };

describe("the student's objections", () => {
  it("reads the window and the own objections", async () => {
    const base = await start();
    const response = await get(own(base), STUDENT);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ window: WINDOW, objections: [OWN] });
    expect(calls).toEqual([["readOwn", "izmisljeni-token-studenta-00000000000000001", DOC]]);
  });

  it("refuses without a session, cross-site, a malformed work and a refusal of the port", async () => {
    const base = await start();
    expect((await get(own(base))).status).toBe(401);
    expect((await get(own(base), STUDENT, { "sec-fetch-site": "cross-site" })).status).toBe(403);
    expect((await get(own(base, " rad"), STUDENT)).status).toBe(404);
    expect((await get(`${base}/works/%E0%A4%A/assessment-objections`, STUDENT)).status).toBe(404);
    expect(calls).toEqual([]);
    answers.readOwn = async () => ({ status: "not_found" });
    expect((await get(own(base), STUDENT)).status).toBe(404);
    answers.readOwn = async () => ({ status: "unauthorized" });
    expect((await get(own(base), STUDENT)).status).toBe(401);
  });

  it("files an objection with the ids lowercased and answers 201", async () => {
    const base = await start();
    const response = await post(
      own(base),
      { ...INPUT, publicationId: PUB.toUpperCase(), nodeId: NODE.toUpperCase() },
      write(STUDENT),
    );
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ objection: OWN });
    expect(calls[0]?.[2]).toEqual({
      documentId: DOC,
      publicationId: PUB,
      text: TEXT,
      criterionId: "sources",
      nodeId: NODE,
    });
    expect((await post(own(base), { publicationId: PUB, text: TEXT }, write(STUDENT))).status).toBe(
      201,
    );
    expect(calls[1]?.[2]).toMatchObject({ criterionId: null, nodeId: null });
  });

  it("refuses a body outside the contract before the port", async () => {
    const base = await start();
    for (const body of [
      { ...INPUT, text: "" },
      { ...INPUT, text: "   " },
      { ...INPUT, text: "a".repeat(2001) },
      { ...INPUT, criterionId: "Tema!" },
      { ...INPUT, nodeId: "nije-uuid" },
      { ...INPUT, publicationId: "nije-uuid" },
      { ...INPUT, grade: "5" },
      { text: TEXT },
    ]) {
      expect((await post(own(base), body, write(STUDENT))).status).toBe(422);
    }
    expect((await post(own(base), "{", write(STUDENT))).status).toBe(400);
    expect(
      (await post(own(base), INPUT, { ...write(STUDENT), "content-type": "text/plain" })).status,
    ).toBe(415);
    expect(
      (await post(own(base), INPUT, { ...write(STUDENT), origin: "https://drugo.example.invalid" }))
        .status,
    ).toBe(403);
    expect((await post(own(base), INPUT, { ...write(STUDENT), cookie: "" })).status).toBe(401);
    expect(calls).toEqual([]);
  });

  it.each([
    ["conflict", 409, "conflict"],
    ["not_open", 409, "not_open"],
    ["invalid_input", 422, "invalid_input"],
    ["not_found", 404, "not_found"],
    ["unauthorized", 401, "unauthorized"],
  ] as const)("the port's %s is %i %s", async (status, http, code) => {
    const base = await start();
    answers.file = async () => ({ status });
    const response = await post(own(base), INPUT, write(STUDENT));
    expect(response.status).toBe(http);
    expect(await response.json()).toMatchObject({ code });
  });

  it("an answer outside the contract or a throw is 503", async () => {
    const base = await start();
    answers.file = async () => ({
      status: "filed",
      objection: { ...OWN, state: "rejected" as never },
    });
    expect((await post(own(base), INPUT, write(STUDENT))).status).toBe(503);
    answers.readOwn = async () => {
      throw new Error("baza nedostupna");
    };
    expect((await get(own(base), STUDENT)).status).toBe(503);
  });
});

describe("the teacher's objections", () => {
  it("lists the objections of the assignment, the id lowercased", async () => {
    const base = await start();
    const response = await get(teacherList(base, ASSIGNMENT.toUpperCase()), TEACHER);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ objections: [TEACHER_ROW] });
    expect(calls[0]?.[2]).toBe(ASSIGNMENT);
    expect((await get(teacherList(base, "nije-uuid"), TEACHER)).status).toBe(404);
    answers.listForTeacher = async () => ({ status: "not_found" });
    expect((await get(teacherList(base), TEACHER)).status).toBe(404);
  });

  it("answers once, answered or corrected", async () => {
    const base = await start();
    const answered = await post(
      answerUrl(base),
      { outcome: "answered", text: "Izmišljeni odgovor." },
      write(TEACHER),
    );
    expect(answered.status).toBe(200);
    expect(await answered.json()).toEqual({ objection: TEACHER_ROW });
    expect(calls[0]?.[2]).toEqual({
      assignmentId: ASSIGNMENT,
      objectionId: OBJ,
      outcome: "answered",
      text: "Izmišljeni odgovor.",
      correctedPublicationId: null,
    });
    const corrected = {
      ...TEACHER_ROW,
      state: "corrected" as const,
      correctedPublicationId: LATER,
    };
    answers.answer = async () => ({ status: "answered", objection: corrected });
    const response = await post(
      answerUrl(base, ASSIGNMENT, OBJ.toUpperCase()),
      { outcome: "corrected", text: "Ispravljeno.", correctedPublicationId: LATER.toUpperCase() },
      write(TEACHER),
    );
    expect(response.status).toBe(200);
    expect(calls[1]?.[2]).toMatchObject({
      objectionId: OBJ,
      outcome: "corrected",
      correctedPublicationId: LATER,
    });
  });

  it("refuses a body outside the contract and malformed ids before the port", async () => {
    const base = await start();
    for (const body of [
      { outcome: "rejected", text: "Odgovor." },
      { outcome: "answered", text: "Odgovor.", correctedPublicationId: LATER },
      { outcome: "corrected", text: "Odgovor." },
      { outcome: "answered", text: " " },
      { outcome: "answered" },
    ]) {
      expect((await post(answerUrl(base), body, write(TEACHER))).status).toBe(422);
    }
    const body = { outcome: "answered", text: "Odgovor." };
    expect((await post(answerUrl(base, "nije-uuid"), body, write(TEACHER))).status).toBe(404);
    expect(
      (await post(answerUrl(base, ASSIGNMENT, "nije-uuid"), body, write(TEACHER))).status,
    ).toBe(404);
    expect(calls).toEqual([]);
  });

  it.each([
    ["conflict", 409],
    ["invalid_input", 422],
    ["not_found", 404],
  ] as const)("the port's %s is %i", async (status, http) => {
    const base = await start();
    answers.answer = async () => ({ status });
    const body = { outcome: "answered", text: "Odgovor." };
    expect((await post(answerUrl(base), body, write(TEACHER))).status).toBe(http);
  });
});

describe("the administrator's trail", () => {
  const trail = (base: string, query = "") =>
    `${base}/institution/assessment-objection-trail${query}`;

  it("reads a page, the cursor lowercased; a malformed cursor or another key is 422", async () => {
    const base = await start();
    const response = await get(trail(base), TEACHER);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ events: [EVENT], nextBefore: null });
    expect(calls[0]?.[2]).toBeNull();
    expect((await get(trail(base, `?before=${EVENT.id.toUpperCase()}`), TEACHER)).status).toBe(200);
    expect(calls[1]?.[2]).toBe(EVENT.id);
    expect((await get(trail(base, "?before=neispravno"), TEACHER)).status).toBe(422);
    expect((await get(trail(base, "?page=2"), TEACHER)).status).toBe(422);
    expect(calls).toHaveLength(2);
  });

  it.each([
    ["forbidden", 403],
    ["not_found", 404],
    ["unauthorized", 401],
  ] as const)("the port's %s is %i", async (status, http) => {
    const base = await start();
    answers.trail = async () => ({ status });
    expect((await get(trail(base), TEACHER)).status).toBe(http);
  });

  it("never carries a text, a student or a work", async () => {
    const base = await start();
    answers.trail = async () => ({
      status: "read",
      events: [{ ...EVENT, text: TEXT } as never],
      nextBefore: null,
    });
    expect((await get(trail(base), TEACHER)).status).toBe(503);
  });
});
