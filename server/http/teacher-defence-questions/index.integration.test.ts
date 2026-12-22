// The edge of the mentor's questions for the defence (SRV-PREDANO-2) on a
// real server with the real pipeline, over a fake port: the vectors of both
// contracts, the answers before the port (401, 404 for a path that is no id,
// 415, 400, 422), the port's refusals mapped to statuses and 503 for a throw.
// Who may is the database's (create/list_defence_questions, 20261223540000);
// teacher-defence-questions.pg.integration.test.ts runs it. All values are invented.
import { readFileSync } from "node:fs";

import { afterEach, describe, expect, it } from "vitest";

import type { TeacherDefenceQuestions } from "../../database/index.ts";
import { createDatabases, createLayers, type Running, startServer } from "../index.ts";

import { createTeacherDefenceQuestionsRoutes } from "./index.ts";

type Vector = {
  name: string;
  kind: string;
  code?: string;
  request: {
    headers?: Record<string, string>;
    params?: Record<string, string>;
    body?: Record<string, unknown>;
    rawBody?: string;
  };
  response: { status: number; body?: Record<string, unknown> };
};
const load = (id: string) =>
  (
    JSON.parse(
      readFileSync(new URL(`../../contracts/vectors/${id}.json`, import.meta.url), "utf8"),
    ) as { vectors: Vector[] }
  ).vectors;
const GET = load("teacher.defence-questions.get");
const POST = load("teacher.defence-questions.post");
const ORIGIN = "https://ductura.example.invalid";
const WORK = "izmisljeni-rad-0001";
const QUESTION = "6a5b4c3d-2e1f-4a0b-9c8d-7e6f5a4b3c21";
// The vectors show an illustrative token; the edge takes only the 43 characters of a real one.
const TOKEN = "A".repeat(43);
const headersOf = (v: Vector): Record<string, string> =>
  Object.fromEntries(
    Object.entries(v.request.headers ?? {}).map(([k, value]) =>
      k === "cookie" ? [k, `__Host-ductus_session=${TOKEN}`] : [k, value],
    ),
  );

type Call = { method: string; args: unknown[] };
const calls: Call[] = [];
type Port = TeacherDefenceQuestions;
let port: Port;
const refusal = (status: "unauthenticated" | "not_found" | "invalid" | "unavailable") =>
  ({ status }) as const;
const reset = () => {
  port = {
    list: async (...args) => (calls.push({ method: "list", args }), { status: "ok", items: [] }),
    create: async (...args) => (
      calls.push({ method: "create", args }),
      { status: "created", id: QUESTION, createdAt: "2026-12-04T09:00:00.000Z" }
    ),
  };
};
reset();

let running: Running | undefined;
async function start(): Promise<string> {
  const proxy = {
    list: (...a: Parameters<Port["list"]>) => port.list(...a),
    create: (...a: Parameters<Port["create"]>) => port.create(...a),
  } satisfies TeacherDefenceQuestions;
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: createTeacherDefenceQuestionsRoutes(proxy),
  });
  return `http://127.0.0.1:${running.port}`;
}

afterEach(async () => {
  calls.length = 0;
  reset();
  await running?.close();
  running = undefined;
});

const questionsPath = (work = WORK) => `/api/v1/teacher/works/${work}/defence-questions`;
const vector = (list: Vector[], name: string) => list.find((v) => v.name === name)!;
const problem = async (got: Response) => ((await got.json()) as { code: string }).code;
const post = (base: string, v: Vector, body?: string, path = questionsPath()) =>
  fetch(base + path, {
    method: "POST",
    headers: headersOf(v),
    body: body ?? v.request.rawBody ?? JSON.stringify(v.request.body),
  });

describe("teacher.defence-questions.get", () => {
  it.each(["none", "questions"])(
    "answers vector %s, mapping the port's questions",
    async (name) => {
      const v = vector(GET, name);
      const questions = v.response.body!.questions as {
        id: string;
        text: string;
        anchor: unknown;
        createdAt: string;
      }[];
      port.list = async () => ({
        status: "ok",
        items: questions.map((n) => ({
          questionId: n.id,
          body: n.text,
          anchor: n.anchor as Record<string, unknown> | null,
          createdAt: n.createdAt,
        })),
      });
      const got = await fetch((await start()) + questionsPath(), { headers: headersOf(v) });
      expect(got.status).toBe(200);
      expect(got.headers.get("cache-control")).toBe("no-store");
      expect(await got.json()).toEqual(v.response.body);
    },
  );

  it("asks the port with the session token and the work, nothing else", async () => {
    const v = vector(GET, "none");
    await fetch((await start()) + questionsPath(), { headers: headersOf(v) });
    expect(calls).toEqual([{ method: "list", args: [TOKEN, WORK] }]);
  });

  it("401 without a session, before the port", async () => {
    const got = await fetch((await start()) + questionsPath());
    expect(got.status).toBe(401);
    expect(calls).toEqual([]);
  });

  it("404 for a path that is no work id, before the port", async () => {
    const v = vector(GET, "none");
    const got = await fetch((await start()) + questionsPath("%00"), { headers: headersOf(v) });
    expect(got.status).toBe(404);
    expect(calls).toEqual([]);
  });

  it.each([
    ["not_found", 404, "not_found"],
    ["unauthenticated", 401, "unauthorized"],
    ["unavailable", 503, "unavailable"],
  ] as const)("a port refusal %s is %i", async (status, http, code) => {
    port.list = async () => refusal(status);
    const v = vector(GET, "none");
    const got = await fetch((await start()) + questionsPath(), { headers: headersOf(v) });
    expect(got.status).toBe(http);
    expect(await problem(got)).toBe(code);
  });

  it("a throw is 503", async () => {
    port.list = async () => {
      throw new Error("izmišljeni kvar");
    };
    const v = vector(GET, "none");
    const got = await fetch((await start()) + questionsPath(), { headers: headersOf(v) });
    expect(got.status).toBe(503);
  });
});

describe("teacher.defence-questions.post", () => {
  it("answers the created vector and hands the port the text and anchor", async () => {
    const v = vector(POST, "created");
    const got = await post(await start(), v);
    expect(got.status).toBe(201);
    expect(await got.json()).toEqual(v.response.body);
    expect(calls).toEqual([
      {
        method: "create",
        args: [TOKEN, WORK, "Pitanje: koga uzorak ne obuhvaća?", null, undefined],
      },
    ]);
  });

  it("hands the request key on in lower case", async () => {
    const v = vector(POST, "created");
    const requestKey = "0B6E1D52-3C47-4F8A-9D10-5E2F7A8B9C0D";
    await post(await start(), v, JSON.stringify({ text: "Izmišljeno.", anchor: null, requestKey }));
    expect(calls[0]!.args).toEqual([TOKEN, WORK, "Izmišljeno.", null, requestKey.toLowerCase()]);
  });

  it("passes a text anchor as it came", async () => {
    const v = vector(POST, "created");
    const anchor = {
      nodeId: "6a5b4c3d-2e1f-4a0b-9c8d-7e6f5a4b3c02",
      quote: "izmišljeni odlomak",
      prefix: "",
      suffix: "",
      startHint: 0,
      endHint: 18,
    };
    await post(await start(), v, JSON.stringify({ text: "Izmišljeno.", anchor }));
    expect(calls[0]!.args[3]).toEqual(anchor);
  });

  it.each([
    ["unsupported-media-type", 415],
    ["invalid-json", 400],
    ["invalid-input-blank", 422],
    ["unauthorized", 401],
  ])("vector %s is %i before the port", async (name, status) => {
    const v = vector(POST, name);
    const got = await post(await start(), v);
    expect(got.status).toBe(status);
    expect(await problem(got)).toBe(v.code);
    expect(calls).toEqual([]);
  });

  it.each([
    ["an unknown field", { text: "Izmišljeno.", anchor: null, studentId: "x" }],
    ["no anchor key", { text: "Izmišljeno." }],
    ["a bidi control", { text: "Izmišljeno \u202E tekst", anchor: null }],
    ["a text not in NFC", { text: "Izmišljeno", anchor: null }],
    ["a control character", { text: "Izmišljeno\u0007", anchor: null }],
    ["an anchor with an extra key", { text: "x", anchor: { quote: "y", extra: 1 } }],
  ])("422 for %s, before the port", async (_name, body) => {
    const v = vector(POST, "created");
    const got = await post(await start(), v, JSON.stringify(body));
    expect(got.status).toBe(422);
    expect(calls).toEqual([]);
  });

  it("404 for a path that is no work id, before the port", async () => {
    const v = vector(POST, "created");
    const got = await post(await start(), v, undefined, questionsPath("%00"));
    expect(got.status).toBe(404);
    expect(calls).toEqual([]);
  });

  it.each([
    ["not_found", 404, "not_found"],
    ["invalid", 422, "invalid_input"],
    ["unauthenticated", 401, "unauthorized"],
    ["unavailable", 503, "unavailable"],
  ] as const)("a port refusal %s is %i", async (status, http, code) => {
    port.create = async () => refusal(status);
    const got = await post(await start(), vector(POST, "created"));
    expect(got.status).toBe(http);
    expect(await problem(got)).toBe(code);
  });

  it("refuses a cross-site write before the port", async () => {
    const got = await post(await start(), vector(POST, "cross-site"));
    expect(got.status).toBe(403);
    expect(calls).toEqual([]);
  });
});
