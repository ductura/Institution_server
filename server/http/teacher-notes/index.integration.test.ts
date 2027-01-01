// The edge of the mentor's own notes (ED-CIJELI-SRV-PRIVATNE-BILJESKE) on a
// real server with the real pipeline, over a fake port: the vectors of the
// three contracts, the answers before the port (401, 404 for a path that is no
// id, 415, 400, 422), the port's refusals mapped to statuses and 503 for a
// throw. Who may is the database's (create/list/delete_teacher_note, SRV-8B);
// teacher-notes.pg.integration.test.ts runs it. All values are invented.
import { readFileSync } from "node:fs";

import { afterEach, describe, expect, it } from "vitest";

import type { TeacherNotes } from "../../database/index.ts";
import { createDatabases, createLayers, type Running, startServer } from "../index.ts";

import { createTeacherNotesRoutes } from "./index.ts";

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
const GET = load("work.teacher-notes.get");
const POST = load("work.teacher-notes.post");
const DELETE = load("teacher.note.delete");
const ORIGIN = "https://ductura.example.invalid";
const WORK = "izmisljeni-rad-0001";
const STEP = `step-note/${"0a1b2c3d".repeat(8)}/42/3`;
const NOTE = "6a5b4c3d-2e1f-4a0b-9c8d-7e6f5a4b3c21";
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
type Port = Pick<TeacherNotes, "listNotes" | "createNote" | "deleteNote">;
let port: Port;
const refusal = (status: "unauthenticated" | "not_found" | "invalid" | "unavailable") =>
  ({ status }) as const;
const reset = () => {
  port = {
    listNotes: async (...args) => (
      calls.push({ method: "list", args }),
      { status: "ok", items: [] }
    ),
    createNote: async (...args) => (
      calls.push({ method: "create", args }),
      { status: "created", id: NOTE, createdAt: "2026-12-04T09:00:00.000Z" }
    ),
    deleteNote: async (...args) => (calls.push({ method: "delete", args }), { status: "deleted" }),
  };
};
reset();

let running: Running | undefined;
async function start(): Promise<string> {
  const proxy = {
    listNotes: (...a: Parameters<Port["listNotes"]>) => port.listNotes(...a),
    createNote: (...a: Parameters<Port["createNote"]>) => port.createNote(...a),
    deleteNote: (...a: Parameters<Port["deleteNote"]>) => port.deleteNote(...a),
  } as unknown as TeacherNotes;
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: createTeacherNotesRoutes(proxy),
  });
  return `http://127.0.0.1:${running.port}`;
}

afterEach(async () => {
  calls.length = 0;
  reset();
  await running?.close();
  running = undefined;
});

const notesPath = (work = WORK) => `/api/v1/works/${work}/teacher-notes`;
const notePath = (id = NOTE) => `/api/v1/teacher-notes/${id}`;
const vector = (list: Vector[], name: string) => list.find((v) => v.name === name)!;
const problem = async (got: Response) => ((await got.json()) as { code: string }).code;
const post = (base: string, v: Vector, body?: string, path = notesPath()) =>
  fetch(base + path, {
    method: "POST",
    headers: headersOf(v),
    body: body ?? v.request.rawBody ?? JSON.stringify(v.request.body),
  });
const remove = (base: string, v: Vector, path = notePath()) =>
  fetch(base + path, { method: "DELETE", headers: headersOf(v) });

describe("work.teacher-notes.get", () => {
  it.each(["none", "notes"])("answers vector %s, mapping the port's notes", async (name) => {
    const v = vector(GET, name);
    const notes = v.response.body!.notes as {
      id: string;
      text: string;
      anchor: unknown;
      paragraphId?: string | null;
      threadId?: string | null;
      step?: { eventId: string };
      createdAt: string;
    }[];
    port.listNotes = async () => ({
      status: "ok",
      items: notes.map((n) => ({
        noteId: n.id,
        body: n.text,
        anchor: n.anchor as Record<string, unknown> | null,
        paragraphId: n.paragraphId ?? null,
        threadId: n.threadId ?? null,
        eventId: n.step?.eventId ?? null,
        createdAt: n.createdAt,
      })),
    });
    const got = await fetch((await start()) + notesPath(), { headers: headersOf(v) });
    expect(got.status).toBe(200);
    expect(got.headers.get("cache-control")).toBe("no-store");
    expect(await got.json()).toEqual(v.response.body);
  });

  it("asks the port with the session token and the work, nothing else", async () => {
    const v = vector(GET, "none");
    await fetch((await start()) + notesPath(), { headers: headersOf(v) });
    expect(calls).toEqual([{ method: "list", args: [TOKEN, WORK] }]);
  });

  it("401 without a session, before the port", async () => {
    const got = await fetch((await start()) + notesPath());
    expect(got.status).toBe(401);
    expect(calls).toEqual([]);
  });

  it("404 for a path that is no work id, before the port", async () => {
    const v = vector(GET, "none");
    const got = await fetch((await start()) + notesPath("%00"), { headers: headersOf(v) });
    expect(got.status).toBe(404);
    expect(calls).toEqual([]);
  });

  it.each([
    ["not_found", 404, "not_found"],
    ["unauthenticated", 401, "unauthorized"],
    ["unavailable", 503, "unavailable"],
  ] as const)("a port refusal %s is %i", async (status, http, code) => {
    port.listNotes = async () => refusal(status);
    const v = vector(GET, "none");
    const got = await fetch((await start()) + notesPath(), { headers: headersOf(v) });
    expect(got.status).toBe(http);
    expect(await problem(got)).toBe(code);
  });

  it("a throw is 503", async () => {
    port.listNotes = async () => {
      throw new Error("kvar");
    };
    const v = vector(GET, "none");
    const got = await fetch((await start()) + notesPath(), { headers: headersOf(v) });
    expect(got.status).toBe(503);
  });
});

describe("work.teacher-notes.post", () => {
  it("answers the created vector and hands the port the text and anchor", async () => {
    const v = vector(POST, "created");
    const got = await post(await start(), v);
    expect(got.status).toBe(201);
    expect(await got.json()).toEqual(v.response.body);
    expect(calls).toEqual([
      {
        method: "create",
        args: [
          TOKEN,
          WORK,
          "Bilješka: provjeriti izvor.",
          null,
          { paragraphId: null, threadId: null, eventId: null },
        ],
      },
    ]);
  });

  it.each([
    [
      "created-on-paragraph",
      { paragraphId: "6a5b4c3d-2e1f-4a0b-9c8d-7e6f5a4b3c03", threadId: null, eventId: null },
    ],
    [
      "created-on-thread",
      { paragraphId: null, threadId: "6a5b4c3d-2e1f-4a0b-9c8d-7e6f5a4b3c31", eventId: null },
    ],
    ["created-on-step", { paragraphId: null, threadId: null, eventId: STEP }],
  ])("answers vector %s and hands the port the place of the note", async (name, place) => {
    const v = vector(POST, name);
    const answer = v.response.body as { id: string; createdAt: string };
    port.createNote = async (...args) => (
      calls.push({ method: "create", args }),
      { status: "created", ...answer }
    );
    const got = await post(await start(), v);
    expect(got.status).toBe(201);
    expect(await got.json()).toEqual(v.response.body);
    expect(calls).toEqual([
      { method: "create", args: [TOKEN, WORK, v.request.body!.text, null, place] },
    ]);
  });

  it.each(["invalid-input-two-places", "invalid-input-step-and-paragraph"])(
    "vector %s is 422 before the port",
    async (name) => {
      const v = vector(POST, name);
      const got = await post(await start(), v);
      expect(got.status).toBe(422);
      expect(await problem(got)).toBe("invalid_input");
      expect(calls).toEqual([]);
    },
  );

  it("passes a text anchor as it came", async () => {
    const v = vector(POST, "created");
    const anchor = {
      nodeId: "6a5b4c3d-2e1f-4a0b-9c8d-7e6f5a4b3c02",
      quote: "odlomak",
      prefix: "",
      suffix: "",
      startHint: 0,
      endHint: 18,
    };
    await post(await start(), v, JSON.stringify({ text: "Primjer.", anchor }));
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
    ["an unknown field", { text: "Primjer.", anchor: null, studentId: "x" }],
    ["no anchor key", { text: "Primjer." }],
    ["a bidi control", { text: "Primjer \u202E tekst", anchor: null }],
    ["a text not in NFC", { text: "Izmišljeno", anchor: null }],
    ["a control character", { text: "Primjer\u0007", anchor: null }],
    ["an anchor with an extra key", { text: "x", anchor: { quote: "y", extra: 1 } }],
    [
      "a text anchor and a paragraph",
      {
        text: "x",
        anchor: {
          nodeId: "6a5b4c3d-2e1f-4a0b-9c8d-7e6f5a4b3c02",
          quote: "izmišljeni odlomak",
          prefix: "",
          suffix: "",
          startHint: 0,
          endHint: 18,
        },
        paragraphId: "6a5b4c3d-2e1f-4a0b-9c8d-7e6f5a4b3c03",
      },
    ],
    [
      "a text anchor and a thread",
      {
        text: "x",
        anchor: {
          nodeId: "6a5b4c3d-2e1f-4a0b-9c8d-7e6f5a4b3c02",
          quote: "izmišljeni odlomak",
          prefix: "",
          suffix: "",
          startHint: 0,
          endHint: 18,
        },
        threadId: "6a5b4c3d-2e1f-4a0b-9c8d-7e6f5a4b3c31",
      },
    ],
    ["a paragraph id that is not a node id", { text: "x", anchor: null, paragraphId: "odlomak-1" }],
    [
      "a paragraph id of version 0",
      { text: "x", anchor: null, paragraphId: "6a5b4c3d-2e1f-0a0b-9c8d-7e6f5a4b3c03" },
    ],
    ["a thread id that is not an id", { text: "x", anchor: null, threadId: "komentar-1" }],
    ["a thread id that is a number", { text: "x", anchor: null, threadId: 7 }],
    [
      "a thread and a step",
      {
        text: "x",
        anchor: null,
        threadId: "6a5b4c3d-2e1f-4a0b-9c8d-7e6f5a4b3c31",
        step: { eventId: STEP },
      },
    ],
    ["a step without an id", { text: "x", anchor: null, step: {} }],
    ["a step that is null", { text: "x", anchor: null, step: null }],
    ["a step that is its bare id", { text: "x", anchor: null, step: STEP }],
    ["a step with another key", { text: "x", anchor: null, step: { eventId: STEP, text: "y" } }],
    [
      "a step of another kind of event",
      { text: "x", anchor: null, step: { eventId: STEP.replace("step-note", "paste") } },
    ],
    [
      "a step with a leading zero",
      { text: "x", anchor: null, step: { eventId: STEP.replace("/42/", "/042/") } },
    ],
    [
      "a step with an uppercase hash",
      { text: "x", anchor: null, step: { eventId: STEP.replace("0a1b", "0A1B") } },
    ],
    ["a step with a line after it", { text: "x", anchor: null, step: { eventId: `${STEP}\n` } }],
  ])("422 for %s, before the port", async (_name, body) => {
    const v = vector(POST, "created");
    const got = await post(await start(), v, JSON.stringify(body));
    expect(got.status).toBe(422);
    expect(calls).toEqual([]);
  });

  it("404 for a path that is no work id, before the port", async () => {
    const v = vector(POST, "created");
    const got = await post(await start(), v, undefined, notesPath("%00"));
    expect(got.status).toBe(404);
    expect(calls).toEqual([]);
  });

  it.each([
    ["not_found", 404, "not_found"],
    ["invalid", 422, "invalid_input"],
    ["unauthenticated", 401, "unauthorized"],
    ["unavailable", 503, "unavailable"],
  ] as const)("a port refusal %s is %i", async (status, http, code) => {
    port.createNote = async () => refusal(status);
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

describe("teacher.note.delete", () => {
  it("answers the removed vector", async () => {
    const v = vector(DELETE, "removed");
    const got = await remove(await start(), v);
    expect(got.status).toBe(204);
    expect(got.headers.get("cache-control")).toBe("no-store");
    expect(calls).toEqual([{ method: "delete", args: [TOKEN, NOTE] }]);
  });

  it.each(["not-a-uuid", "6a5b4c3d2e1f4a0b9c8d7e6f5a4b3c21", "%00"])(
    "404 for the path %s, before the port",
    async (id) => {
      const got = await remove(await start(), vector(DELETE, "removed"), notePath(id));
      expect(got.status).toBe(404);
      expect(calls).toEqual([]);
    },
  );

  it("401 without a session, before the port", async () => {
    const got = await remove(await start(), vector(DELETE, "unauthorized"));
    expect(got.status).toBe(401);
    expect(calls).toEqual([]);
  });

  it.each([
    ["not_found", 404, "not_found"],
    ["unauthenticated", 401, "unauthorized"],
    ["unavailable", 503, "unavailable"],
  ] as const)("a port refusal %s is %i", async (status, http, code) => {
    port.deleteNote = async () => refusal(status);
    const got = await remove(await start(), vector(DELETE, "removed"));
    expect(got.status).toBe(http);
    expect(await problem(got)).toBe(code);
  });
});
