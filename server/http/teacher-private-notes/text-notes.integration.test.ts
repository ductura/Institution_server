// SRV-PREDANO-5: the HTTP edge of the notes beside a passage of a submitted
// revision, over a stand-in database. The RPCs decide who may; here the edge is
// checked: the session, the paths, the body, the quote on its range in the
// submitted text, the mapping of a refusal to one 404 (and of a stale rev to
// 409), and that the student is never sent a personal note, a draft, a state
// or an author. Every id and text is invented.
import { createHash } from "node:crypto";

import { afterEach, describe, expect, it, vi } from "vitest";

import { SHEET_SNAPSHOT, SLIDES_SNAPSHOT } from "../../../test-support/work-snapshots/index.ts";
import {
  ROUTES,
  studentTextNotesGet,
  teacherTextNoteDelete,
  teacherTextNotePatch,
  teacherTextNotesGet,
  teacherTextNotesPost,
} from "../../contracts/index.ts";
import type { WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, startServer, type Running } from "../index.ts";

import { createTeacherPrivateNotesRoutesFor } from "./index.ts";
import { quoteIsOnRange } from "./text-notes.ts";

const ORIGIN = "https://ductura.example.invalid";
const TOKEN = "E".repeat(43);
const COOKIE = `__Host-ductus_session=${TOKEN}`;
const DOCUMENT = "izmisljeni-rad-0001";
const HEADERS = { cookie: COOKIE, origin: ORIGIN, "content-type": "application/json" };
const PARAGRAPH = "a0000000-0000-4000-8000-000000000001";
const NOTE_ID = "5d1e9a40-2c3b-4f6a-8e7d-1a2b3c4d5e6f";
const STUDENT = "aaaaaaaa-0000-4000-8000-000000000001";
const ASSIGNMENT = "bbbbbbbb-0000-4000-8000-000000000002";
const AT = new Date("2026-12-13T08:15:00.250Z");
// The submitted text: one paragraph with the edge characters of a quote.
const TEXT = JSON.stringify({
  nodes: [
    {
      children: [{ marks: [], text: "Izmišljeni izvor tvrdi {} \\ ~ and 😀 kraj.", type: "text" }],
      id: PARAGRAPH,
      type: "paragraph",
    },
  ],
  schemaVersion: 1,
});
// A paragraph with an inline citation atom, for the range check alone.
const ATOM_TEXT = JSON.stringify({
  nodes: [
    {
      children: [
        { marks: [], text: "Drugi", type: "text" },
        { sourceId: "s1", type: "citation" },
        { marks: [], text: " odlomak.", type: "text" },
      ],
      id: "a0000000-0000-4000-8000-000000000002",
      type: "paragraph",
    },
  ],
  schemaVersion: 2,
});
const HASH = createHash("sha256").update(TEXT).digest("hex");
const ANCHOR = {
  nodeId: PARAGRAPH,
  quote: "izvor",
  prefix: "Izmišljeni ",
  suffix: " tvrdi",
  startHint: 11,
  endHint: 16,
};

let running: Running | undefined;

afterEach(async () => {
  await running?.close();
  running = undefined;
});

type Rows = Record<string, unknown>[];
type Query = (sql: string, values?: readonly unknown[]) => Promise<Rows>;

const row = (fields: Record<string, unknown>) => ({
  id: NOTE_ID,
  revision: "2",
  kind: "must",
  state: "draft",
  anchor: ANCHOR,
  body: "Izmišljeno: dodati navod.",
  rev: 1,
  createdAt: AT,
  updatedAt: AT,
  ...fields,
});

type Version = { hash: string; body: string };
const versionOf = (body: string): Version => ({
  hash: createHash("sha256").update(body).digest("hex"),
  body,
});

/** The submitted-version RPCs for a teacher of the course, revision 2 submitted. */
function submitted(sql: string, version: Version): Rows | null {
  if (sql.includes("app.teacher_work_get")) {
    return [
      Object.fromEntries([
        ["assignment_id", ASSIGNMENT],
        ["student_id", STUDENT],
        ["state", "predano"],
      ]),
    ];
  }
  if (sql.includes("app.assignment_submissions")) return [{ submitted: true, revision: "2" }];
  if (sql.includes("collaboration.read_live_state")) {
    return [
      Object.fromEntries([
        ["outcome", "submitted"],
        ["content_hash", version.hash],
        ["body", version.body],
      ]),
    ];
  }
  return null;
}

async function fixture(query: Query, version: Version = { hash: HASH, body: TEXT }) {
  const spy = vi.fn(query);
  const withActor: WithActor = async (token, run) => {
    expect(token).toBe(TOKEN);
    return run({
      async query<Row>(sql: string, values?: readonly unknown[]) {
        if (sql.includes("touch_current_session")) return { rows: [] as Row[], rowCount: 0 };
        const rows = submitted(sql, version) ?? (await spy(sql, values));
        return { rows: rows as Row[], rowCount: rows.length };
      },
    });
  };
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: createTeacherPrivateNotesRoutesFor({ withActor }),
  });
  const base = `http://127.0.0.1:${running.port}/api/v1`;
  return {
    spy,
    list: (revision = "2") => `${base}/teacher/works/${DOCUMENT}/revisions/${revision}/text-notes`,
    note: (id = NOTE_ID, document = DOCUMENT) =>
      `${base}/teacher/works/${document}/text-notes/${id}`,
    student: (revision = "2") =>
      `${base}/student/works/${DOCUMENT}/revisions/${revision}/text-notes`,
  };
}

const send = (
  url: string,
  method: string,
  body?: unknown,
  headers: Record<string, string> = HEADERS,
) =>
  fetch(
    url,
    body === undefined ? { method, headers } : { method, headers, body: JSON.stringify(body) },
  );
const refusal = (code: string) => Object.assign(new Error("refused"), { code });
const NEW = { kind: "must", state: "draft", anchor: ANCHOR, text: "Izmišljeno: dodati navod." };

describe("the quote on its range", () => {
  it("holds only for exactly the characters startHint..endHint with their context", () => {
    expect(quoteIsOnRange(TEXT, ANCHOR)).toBe(true);
    expect(quoteIsOnRange(TEXT, { ...ANCHOR, nodeId: PARAGRAPH.toUpperCase() })).toBe(true);
    expect(quoteIsOnRange(TEXT, { ...ANCHOR, startHint: 12, endHint: 17 })).toBe(false);
    expect(quoteIsOnRange(TEXT, { ...ANCHOR, quote: "Izvor" })).toBe(false);
    expect(quoteIsOnRange(TEXT, { ...ANCHOR, prefix: "Drugi " })).toBe(false);
    expect(quoteIsOnRange(TEXT, { ...ANCHOR, suffix: " kaže" })).toBe(false);
    expect(
      quoteIsOnRange(TEXT, { ...ANCHOR, nodeId: "a0000000-0000-4000-8000-000000000009" }),
    ).toBe(false);
    expect(quoteIsOnRange("{not json", ANCHOR)).toBe(false);
    expect(
      quoteIsOnRange(TEXT, { ...ANCHOR, startHint: 40, endHint: 99, quote: "x".repeat(59) }),
    ).toBe(false);
  });

  it("counts UTF-16 units as a text anchor does, with the edge characters { } \\ ~ and 'and'", () => {
    const text = "Izmišljeni izvor tvrdi {} \\ ~ and 😀 kraj.";
    const start = text.indexOf("{}");
    const end = text.indexOf(" kraj");
    expect(
      quoteIsOnRange(TEXT, {
        ...ANCHOR,
        quote: text.slice(start, end),
        prefix: "",
        suffix: "",
        startHint: start,
        endHint: end,
      }),
    ).toBe(true);
    // Half of the emoji is not a character of the text the editor could mark.
    expect(
      quoteIsOnRange(TEXT, {
        ...ANCHOR,
        quote: text.slice(start, end - 1),
        prefix: "",
        suffix: "",
        startHint: start,
        endHint: end,
      }),
    ).toBe(false);
  });

  it("does not count an inline atom as a character", () => {
    const anchor = {
      nodeId: "a0000000-0000-4000-8000-000000000002",
      quote: "Drugi odlomak",
      prefix: "",
      suffix: ".",
      startHint: 0,
      endHint: 13,
    };
    expect(quoteIsOnRange(ATOM_TEXT, anchor)).toBe(true);
  });
});

describe("text notes over HTTP", () => {
  it("are all mounted on the private notes' factory", () => {
    const ids = createTeacherPrivateNotesRoutesFor({
      withActor: async () => undefined as never,
    }).map((route) => route.contract.id);
    for (const id of [
      teacherTextNotesGet.id,
      teacherTextNotesPost.id,
      teacherTextNotePatch.id,
      teacherTextNoteDelete.id,
      studentTextNotesGet.id,
    ]) {
      expect(ids).toContain(id);
      expect(ROUTES.some((route) => route.id === id)).toBe(true);
    }
  });

  it("writes a note after checking its quote in the submitted revision, and lists it", async () => {
    const { list, spy } = await fixture(async (sql) => {
      if (sql.includes("create_text_note(")) return [row({})];
      if (sql.includes("list_text_notes(")) return [row({})];
      return [];
    });
    const created = await send(list(), "POST", NEW);
    expect(created.status).toBe(201);
    expect(await created.json()).toEqual({
      id: NOTE_ID,
      revision: 2,
      kind: "must",
      state: "draft",
      anchor: ANCHOR,
      text: "Izmišljeno: dodati navod.",
      rev: 1,
      createdAt: AT.toISOString(),
      updatedAt: AT.toISOString(),
    });
    expect(spy).toHaveBeenCalledWith(
      expect.stringContaining("create_text_note($1, $2::bigint, $3, $4, $5::jsonb, $6)"),
      [DOCUMENT, "2", "must", "draft", JSON.stringify(ANCHOR), "Izmišljeno: dodati navod."],
    );
    const listed = await fetch(list(), { headers: { cookie: COOKIE } });
    expect(listed.status).toBe(200);
    expect(listed.headers.get("cache-control")).toBe("no-store");
    expect(((await listed.json()) as { notes: unknown[] }).notes).toHaveLength(1);
  });

  it("refuses a quote that is not on its range, before anything is written", async () => {
    const { list, spy } = await fixture(async () => [row({})]);
    for (const anchor of [
      { ...ANCHOR, quote: "Izvor" },
      { ...ANCHOR, startHint: 10, endHint: 15 },
      { ...ANCHOR, nodeId: "a0000000-0000-4000-8000-000000000009" },
      { ...ANCHOR, startHint: 16, endHint: 16 },
    ]) {
      expect((await send(list(), "POST", { ...NEW, anchor })).status).toBe(422);
    }
    expect(spy).not.toHaveBeenCalled();
  });

  it.each([
    ["slides", SLIDES_SNAPSHOT],
    ["a spreadsheet", SHEET_SNAPSHOT],
  ])("refuses a note beside the text of %s for good, with 422", async (_kind, body) => {
    const { list, spy } = await fixture(async () => [row({})], versionOf(body));
    const answer = await send(list(), "POST", NEW);
    expect(answer.status).toBe(422);
    expect(await answer.json()).toMatchObject({ code: "invalid_input" });
    expect(spy).not.toHaveBeenCalled();
  });

  it.each([
    ["slides under another hash", { ...versionOf(SLIDES_SNAPSHOT), hash: HASH }],
    ["a text under another hash", { hash: "0".repeat(64), body: TEXT }],
    ["bytes of no known kind", versionOf('{"nodes":')],
  ])("answers 503 for %s, which is a fault and not a refusal", async (_name, version) => {
    const { list, spy } = await fixture(async () => [row({})], version);
    expect((await send(list(), "POST", NEW)).status).toBe(503);
    expect(spy).not.toHaveBeenCalled();
  });

  it("refuses a malformed body, kind, state, text and revision with 422", async () => {
    const { list, spy } = await fixture(async () => [row({})]);
    for (const body of [
      { ...NEW, kind: "question" },
      { ...NEW, kind: "personal ", state: "draft" },
      { ...NEW, state: "published" },
      { ...NEW, text: "" },
      { ...NEW, text: "   " },
      { ...NEW, text: "a".repeat(3201) },
      { ...NEW, text: "a‮b" },
      { ...NEW, text: "é" },
      { ...NEW, author: "netko" },
      { kind: "must", anchor: ANCHOR, text: "Bez stanja." },
    ]) {
      expect((await send(list(), "POST", body)).status).toBe(422);
    }
    expect((await send(list("0"), "POST", NEW)).status).toBe(422);
    expect((await fetch(list("x"), { headers: { cookie: COOKIE } })).status).toBe(422);
    expect(spy).not.toHaveBeenCalled();
    const longest = await fixture(async () => [row({ body: "b".repeat(3200) })]);
    expect((await send(longest.list(), "POST", { ...NEW, text: "b".repeat(3200) })).status).toBe(
      201,
    );
  });

  it("answers 404 for another revision than the submitted one and for one who does not teach the work", async () => {
    const { list, spy } = await fixture(async () => [row({})]);
    expect((await send(list("3"), "POST", NEW)).status).toBe(404);
    expect(spy).not.toHaveBeenCalled();
    const refused = await fixture(async () => {
      throw refusal("ZD403");
    });
    expect((await fetch(refused.list(), { headers: { cookie: COOKIE } })).status).toBe(404);
    expect((await send(refused.note(), "PATCH", { rev: 1, state: "confirmed" })).status).toBe(404);
    expect((await send(refused.note(), "DELETE")).status).toBe(404);
    expect((await fetch(refused.student(), { headers: { cookie: COOKIE } })).status).toBe(404);
  });

  it("answers 401 without a session and 404 for a malformed note id", async () => {
    const { list, note, student, spy } = await fixture(async () => [row({})]);
    expect((await fetch(list())).status).toBe(401);
    expect((await fetch(student())).status).toBe(401);
    expect(
      (await send(list(), "POST", NEW, { origin: ORIGIN, "content-type": "application/json" }))
        .status,
    ).toBe(401);
    expect((await send(note("ne-id"), "PATCH", { rev: 1, state: "confirmed" })).status).toBe(404);
    expect((await send(note("ne-id"), "DELETE")).status).toBe(404);
    expect(spy).not.toHaveBeenCalled();
  });

  it("changes a note with its rev, and answers 409 for a stale one", async () => {
    const { note, spy } = await fixture(async (sql, values) => {
      if (!sql.includes("update_text_note(")) return [];
      const [, , rev] = values as [string, string, number];
      if (rev !== 1) throw refusal("ZD409");
      return [row({ state: "confirmed", rev: 2 })];
    });
    const changed = await send(note(NOTE_ID.toUpperCase()), "PATCH", {
      rev: 1,
      state: "confirmed",
    });
    expect(changed.status).toBe(200);
    expect(await changed.json()).toMatchObject({ state: "confirmed", rev: 2 });
    expect(spy).toHaveBeenLastCalledWith(expect.stringContaining("update_text_note("), [
      DOCUMENT,
      NOTE_ID,
      1,
      null,
      "confirmed",
      null,
    ]);
    expect(
      (await send(note(), "PATCH", { rev: 3, text: "Izmišljeno: druga kartica." })).status,
    ).toBe(409);
    for (const body of [
      { rev: 1 },
      { rev: 0, state: "draft" },
      { rev: 1, anchor: ANCHOR },
      { state: "draft" },
    ]) {
      expect((await send(note(), "PATCH", body)).status).toBe(422);
    }
  });

  it("deletes a note with 204", async () => {
    const { note, spy } = await fixture(async () => [{ "?column?": 1 }]);
    const removed = await send(note(), "DELETE");
    expect(removed.status).toBe(204);
    expect(spy).toHaveBeenCalledWith(expect.stringContaining("delete_text_note($1, $2::uuid)"), [
      DOCUMENT,
      NOTE_ID,
    ]);
  });

  it("gives the student only confirmed feedback, field by field", async () => {
    const { student } = await fixture(async (sql) => {
      if (!sql.includes("list_student_text_notes(")) return [];
      return [
        { id: NOTE_ID, kind: "sugg", anchor: ANCHOR, body: "Izmišljeno: skratiti.", updatedAt: AT },
      ];
    });
    const read = await fetch(student(), { headers: { cookie: COOKIE } });
    expect(read.status).toBe(200);
    expect(await read.json()).toEqual({
      notes: [
        {
          id: NOTE_ID,
          kind: "sugg",
          anchor: ANCHOR,
          text: "Izmišljeno: skratiti.",
          updatedAt: AT.toISOString(),
        },
      ],
    });
  });

  it("never passes on a personal note the database should not have given the student", async () => {
    const { student } = await fixture(async () => [
      { id: NOTE_ID, kind: "personal", anchor: ANCHOR, body: "Osobno.", updatedAt: AT },
    ]);
    const read = await fetch(student(), { headers: { cookie: COOKIE } });
    expect(read.status).toBe(503);
    expect(await read.text()).not.toContain("Osobno");
  });

  it("answers 503 for a database that fails", async () => {
    const { list } = await fixture(async () => {
      throw new Error("down");
    });
    expect((await fetch(list(), { headers: { cookie: COOKIE } })).status).toBe(503);
  });
});
