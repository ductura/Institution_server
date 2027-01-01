// The port of the teacher's notes and templates (SRV-8B) over a scripted
// transaction: the SQL and parameters each call sends, the mapping of rows,
// and the closed statuses for database errors and rows of an unexpected
// shape. The database itself is db/main/tests/158-teacher-notes-access.sql.
import { describe, expect, it } from "vitest";

import { withRefs } from "../../test-support/work-ref/index.ts";
import { createTeacherNotes } from "./teacher-notes.ts";
import type { WithActor } from "./with-actor.ts";

const NOTE = "4b2c3d4e-5f6a-4b7c-8d9e-0f1a2b3c4d01";
const TEMPLATE = "4b2c3d4e-5f6a-4b7c-8d9e-0f1a2b3c4d02";
const STEP = `step-note/${"0a1b2c3d".repeat(8)}/42/3`;
const AT = new Date("2026-11-21T09:00:00.000Z");
const COURSE = "c0000000-0000-4000-8000-000000000001";
const ROW = {
  templateId: TEMPLATE,
  kind: "q",
  body: "x",
  label: null,
  category: null,
  sharedCourseId: null,
  mine: true,
  createdAt: AT,
};
const ANCHOR = {
  nodeId: "0f0e0d0c-0b0a-4000-8000-000000000001",
  quote: "prvi odlomak",
  prefix: "",
  suffix: " teksta",
  startHint: 0,
  endHint: 12,
};

/** A withActor that answers `rows`, or throws `error`; it records each statement. */
function scripted(rows: Record<string, unknown>[], error?: unknown) {
  const calls: { text: string; values: readonly unknown[] }[] = [];
  const tokens: unknown[] = [];
  const withActor = (async (token, fn) => {
    tokens.push(token);
    return fn({
      query: async (text: string, values: readonly unknown[] = []) => {
        calls.push({ text, values });
        if (error !== undefined) throw error;
        return { rows, rowCount: rows.length };
      },
    } as never);
  }) as WithActor;
  return { port: createTeacherNotes(withRefs(withActor)), calls, tokens };
}
const dbError = (code: string) => Object.assign(new Error("izmišljena greška"), { code });

describe("createTeacherNotes: notes", () => {
  it("creates an anchored note with the anchor as JSON, under the caller's token", async () => {
    const run = scripted([{ id: NOTE, createdAt: AT }]);
    expect(await run.port.createNote("t", "doc-a", "Provjeriti izvor.", ANCHOR)).toEqual({
      status: "created",
      id: NOTE,
      createdAt: "2026-11-21T09:00:00.000Z",
    });
    expect(run.tokens).toEqual(["t"]);
    expect(run.calls).toHaveLength(1);
    expect(run.calls[0]!.text).toContain(
      "collaboration.create_teacher_note_v2($1, $2, $3::jsonb, $4::uuid, $5::uuid)",
    );
    expect(run.calls[0]!.values).toEqual([
      "doc-a",
      "Provjeriti izvor.",
      JSON.stringify(ANCHOR),
      null,
      null,
    ]);
  });

  it("sends a null anchor and no place for a note on the whole work", async () => {
    const run = scripted([{ id: NOTE, createdAt: AT }]);
    await run.port.createNote("t", "doc-a", "Općenito.", null);
    expect(run.calls[0]!.values).toEqual(["doc-a", "Općenito.", null, null, null]);
  });

  it("sends the paragraph or the thread of a note as its own parameter", async () => {
    const paragraph = scripted([{ id: NOTE, createdAt: AT }]);
    await paragraph.port.createNote("t", "doc-a", "Odlomak.", null, { paragraphId: ANCHOR.nodeId });
    expect(paragraph.calls[0]!.values).toEqual(["doc-a", "Odlomak.", null, ANCHOR.nodeId, null]);
    const thread = scripted([{ id: NOTE, createdAt: AT }]);
    await thread.port.createNote("t", "doc-a", "Komentar.", null, { threadId: TEMPLATE });
    expect(thread.calls[0]!.values).toEqual(["doc-a", "Komentar.", null, null, TEMPLATE]);
  });

  it("writes a note on a step of the replay by its own RPC", async () => {
    const run = scripted([{ id: NOTE, createdAt: AT }]);
    expect(
      (await run.port.createNote("t", "doc-a", "Korak.", null, { eventId: STEP })).status,
    ).toBe("created");
    expect(run.calls).toHaveLength(1);
    expect(run.calls[0]!.text).toContain("collaboration.create_teacher_step_note($1, $2, $3)");
    expect(run.calls[0]!.values).toEqual(["doc-a", "Korak.", STEP]);
  });

  it.each([
    ["an anchor", ANCHOR, {}],
    ["a paragraph", null, { paragraphId: ANCHOR.nodeId }],
    ["a thread", null, { threadId: TEMPLATE }],
  ])("refuses a step with %s and writes nothing", async (_name, anchor, place) => {
    const run = scripted([{ id: NOTE, createdAt: AT }]);
    expect(
      await run.port.createNote("t", "doc-a", "Dva.", anchor, { ...place, eventId: STEP }),
    ).toEqual({ status: "invalid" });
    expect(run.calls).toEqual([]);
  });

  it("lists the caller's notes with ISO times, anchors and places as stored", async () => {
    const none = { paragraphId: null, threadId: null, eventId: null };
    const run = scripted([
      { noteId: NOTE, body: "Prva.", anchor: ANCHOR, ...none, createdAt: AT },
      { noteId: TEMPLATE, body: "Druga.", anchor: null, ...none, createdAt: AT },
      {
        noteId: NOTE,
        body: "Treća.",
        anchor: null,
        paragraphId: ANCHOR.nodeId,
        threadId: null,
        eventId: null,
        createdAt: AT,
      },
      {
        noteId: NOTE,
        body: "Četvrta.",
        anchor: null,
        paragraphId: null,
        threadId: TEMPLATE,
        eventId: null,
        createdAt: AT,
      },
      { noteId: NOTE, body: "Peta.", anchor: null, ...none, eventId: STEP, createdAt: AT },
    ]);
    const at = "2026-11-21T09:00:00.000Z";
    expect(await run.port.listNotes("t", "doc-a")).toEqual({
      status: "ok",
      items: [
        { noteId: NOTE, body: "Prva.", anchor: ANCHOR, ...none, createdAt: at },
        { noteId: TEMPLATE, body: "Druga.", anchor: null, ...none, createdAt: at },
        {
          noteId: NOTE,
          body: "Treća.",
          anchor: null,
          paragraphId: ANCHOR.nodeId,
          threadId: null,
          eventId: null,
          createdAt: at,
        },
        {
          noteId: NOTE,
          body: "Četvrta.",
          anchor: null,
          paragraphId: null,
          threadId: TEMPLATE,
          eventId: null,
          createdAt: at,
        },
        { noteId: NOTE, body: "Peta.", anchor: null, ...none, eventId: STEP, createdAt: at },
      ],
    });
    expect(run.calls[0]!.text).toContain("collaboration.list_teacher_notes_v3($1)");
    expect(run.calls[0]!.values).toEqual(["doc-a"]);
  });

  it("deletes a note by id", async () => {
    const run = scripted([{}]);
    expect(await run.port.deleteNote("t", NOTE)).toEqual({ status: "deleted" });
    expect(run.calls[0]!.text).toBe("SELECT collaboration.delete_teacher_note($1::uuid)");
    expect(run.calls[0]!.values).toEqual([NOTE]);
  });
});

describe("createTeacherNotes: templates", () => {
  it("creates, lists and deletes the caller's templates", async () => {
    const create = scripted([{ id: TEMPLATE, createdAt: AT }]);
    expect(await create.port.createTemplate("t", "Dodajte stranicu u navod.", "must")).toEqual({
      status: "created",
      id: TEMPLATE,
      createdAt: "2026-11-21T09:00:00.000Z",
    });
    expect(create.calls[0]!.values).toEqual(["Dodajte stranicu u navod.", "must", null, null]);

    const labelled = scripted([{ id: TEMPLATE, createdAt: AT }]);
    await labelled.port.createTemplate("t", "Dodajte stranicu u navod.", "must", "Navod");
    expect(labelled.calls[0]!.text).toContain("create_comment_template($1, $2, $3, $4)");
    expect(labelled.calls[0]!.values).toEqual(["Dodajte stranicu u navod.", "must", "Navod", null]);

    // NTE-BAN-1-SRV: a category goes to the RPC as the fourth value.
    const categorised = scripted([{ id: TEMPLATE, createdAt: AT }]);
    await categorised.port.createTemplate("t", "Navedite izvor.", "must", null, "citation");
    expect(categorised.calls[0]!.values).toEqual(["Navedite izvor.", "must", null, "citation"]);

    const list = scripted([
      {
        templateId: TEMPLATE,
        kind: "praise",
        body: "Dobro.",
        label: "Pohvala",
        category: "language",
        createdAt: AT,
      },
      { ...ROW, templateId: NOTE, kind: "q", body: "Zašto?" },
    ]);
    expect(await list.port.listTemplates("t")).toEqual({
      status: "ok",
      items: [
        {
          templateId: TEMPLATE,
          kind: "praise",
          body: "Dobro.",
          label: "Pohvala",
          category: "language",
          createdAt: "2026-11-21T09:00:00.000Z",
        },
        {
          templateId: NOTE,
          kind: "q",
          body: "Zašto?",
          label: null,
          category: null,
          createdAt: "2026-11-21T09:00:00.000Z",
        },
      ],
    });
    expect(list.calls[0]!.text).toContain("FROM collaboration.list_comment_templates()");
    expect(list.calls[0]!.text).not.toMatch(/shared|mine/i);
    expect(list.calls[0]!.values).toEqual([]);

    const remove = scripted([{}]);
    expect(await remove.port.deleteTemplate("t", TEMPLATE)).toEqual({ status: "deleted" });
    expect(remove.calls[0]!.text).toBe("SELECT collaboration.delete_comment_template($1::uuid)");
  });
});

describe("createTeacherNotes: the bank with shared entries", () => {
  it("lists the caller's and the shared entries with their course and ownership", async () => {
    const list = scripted([
      {
        templateId: TEMPLATE,
        kind: "praise",
        body: "Dobro.",
        label: "Pohvala",
        category: "language",
        sharedCourseId: COURSE,
        mine: false,
        createdAt: AT,
      },
      { ...ROW, templateId: NOTE, kind: "q", body: "Zašto?" },
    ]);
    expect(await list.port.listBank("t")).toEqual({
      status: "ok",
      items: [
        {
          templateId: TEMPLATE,
          kind: "praise",
          body: "Dobro.",
          label: "Pohvala",
          category: "language",
          sharedCourseId: COURSE,
          mine: false,
          createdAt: "2026-11-21T09:00:00.000Z",
        },
        {
          templateId: NOTE,
          kind: "q",
          body: "Zašto?",
          label: null,
          category: null,
          sharedCourseId: null,
          mine: true,
          createdAt: "2026-11-21T09:00:00.000Z",
        },
      ],
    });
    expect(list.calls[0]!.text).toContain("FROM collaboration.list_comment_bank()");
    expect(list.calls[0]!.values).toEqual([]);
  });

  it.each([
    { mine: undefined },
    { mine: "da" },
    { sharedCourseId: undefined },
    { category: "grammar" },
  ])("refuses a malformed row %j as unavailable", async (bad) => {
    const run = scripted([{ ...ROW, ...bad }]);
    expect(await run.port.listBank("t")).toEqual({ status: "unavailable" });
  });
});

describe("createTeacherNotes: editing a template", () => {
  it("sends id, text, kind, label and category to the RPC under the caller's token", async () => {
    const run = scripted([{}]);
    expect(
      await run.port.updateTemplate("t", TEMPLATE, "Novi tekst.", "sugg", null, "structure"),
    ).toEqual({ status: "updated" });
    expect(run.tokens).toEqual(["t"]);
    expect(run.calls[0]!.text).toBe(
      "SELECT collaboration.update_comment_template($1::uuid, $2, $3, $4, $5)",
    );
    expect(run.calls[0]!.values).toEqual([TEMPLATE, "Novi tekst.", "sugg", null, "structure"]);
  });

  it("refuses a listed category outside the four as unavailable", async () => {
    const run = scripted([{ ...ROW, category: "grammar" }]);
    expect(await run.port.listTemplates("t")).toEqual({ status: "unavailable" });
  });

  it.each([
    ["ZD401", "unauthenticated"],
    ["ZD403", "not_found"],
    ["ZD422", "invalid"],
    ["ZD404", "course_not_taught"],
    ["XX000", "unavailable"],
  ])("maps %s to %s", async (code, status) => {
    const run = scripted([], dbError(code));
    expect(await run.port.updateTemplate("t", TEMPLATE, "x", "q", "Oznaka", null)).toEqual({
      status,
    });
  });
});

describe("createTeacherNotes: sharing a template with a course", () => {
  it("passes the course of a new entry, and nothing for a private one", async () => {
    const shared = scripted([{ id: TEMPLATE, createdAt: AT }]);
    await shared.port.createTemplate("t", "Navedite izvor.", "must", null, null, COURSE);
    expect(shared.calls[0]!.text).toContain("create_comment_template($1, $2, $3, $4, $5::uuid)");
    expect(shared.calls[0]!.values).toEqual(["Navedite izvor.", "must", null, null, COURSE]);

    const own = scripted([{ id: TEMPLATE, createdAt: AT }]);
    await own.port.createTemplate("t", "Navedite izvor.", "must", null, null, null);
    expect(own.calls[0]!.text).toContain("create_comment_template($1, $2, $3, $4)");
  });

  it("tells a course the caller does not teach apart from invalid input", async () => {
    const run = scripted([], dbError("ZD404"));
    expect(await run.port.createTemplate("t", "x", "q", null, null, COURSE)).toEqual({
      status: "course_not_taught",
    });
  });

  it.each([
    ["a course", COURSE],
    ["null, which removes the sharing", null],
  ])("replaces the sharing for %s", async (_what, course) => {
    const run = scripted([{}]);
    await run.port.updateTemplate("t", TEMPLATE, "x", "q", null, null, course);
    expect(run.calls[0]!.text).toBe(
      "SELECT collaboration.update_comment_template($1::uuid, $2, $3, $4, $5, $6::uuid)",
    );
    expect(run.calls[0]!.values).toEqual([TEMPLATE, "x", "q", null, null, course]);
  });

  it.each([
    ["no mark of whose it is", { ...ROW, mine: undefined }],
    ["a mark that is not a boolean", { ...ROW, mine: "true" }],
    ["no course field", { ...ROW, sharedCourseId: undefined }],
    ["a course that is not text", { ...ROW, sharedCourseId: 7 }],
  ])("is unavailable for a listed row with %s", async (_why, row) => {
    expect(await scripted([row]).port.listBank("t")).toEqual({ status: "unavailable" });
  });
});

describe("createTeacherNotes: refusals", () => {
  it.each([
    ["ZD401", "unauthenticated"],
    ["ZD403", "not_found"],
    ["ZD422", "invalid"],
    ["42501", "unavailable"],
    ["XX000", "unavailable"],
  ])("maps %s to %s, with no database message", async (code, status) => {
    const run = scripted([], dbError(code));
    expect(await run.port.listNotes("t", "doc-a")).toEqual({ status });
    expect(await run.port.deleteTemplate("t", TEMPLATE)).toEqual({ status });
  });

  it("is unavailable for an error without a code or with a throwing getter", async () => {
    expect(await scripted([], new Error("x")).port.deleteNote("t", NOTE)).toEqual({
      status: "unavailable",
    });
    const hostile = Object.defineProperty({}, "code", {
      get() {
        throw new Error("getter");
      },
    });
    expect(await scripted([], hostile).port.deleteNote("t", NOTE)).toEqual({
      status: "unavailable",
    });
  });

  it.each([
    ["no row", []],
    [
      "two rows",
      [
        { id: NOTE, createdAt: AT },
        { id: NOTE, createdAt: AT },
      ],
    ],
    ["a time that is not a Date", [{ id: NOTE, createdAt: "2026-11-21" }]],
    ["an id that is not text", [{ id: 7, createdAt: AT }]],
  ])("is unavailable when a create answers %s", async (_why, rows) => {
    expect(await scripted(rows).port.createNote("t", "doc-a", "x", null)).toEqual({
      status: "unavailable",
    });
  });

  it("is unavailable for a listed row of an unexpected shape", async () => {
    const none = { paragraphId: null, threadId: null, eventId: null };
    const note = scripted([{ noteId: NOTE, body: "x", anchor: [1], ...none, createdAt: AT }]);
    expect(await note.port.listNotes("t", "doc-a")).toEqual({ status: "unavailable" });
    // A row of the old RPC, without the places, is not taken for a note on the work.
    const old = scripted([{ noteId: NOTE, body: "x", anchor: null, createdAt: AT }]);
    expect(await old.port.listNotes("t", "doc-a")).toEqual({ status: "unavailable" });
    const place = scripted([
      { noteId: NOTE, body: "x", anchor: null, paragraphId: 7, threadId: null, createdAt: AT },
    ]);
    expect(await place.port.listNotes("t", "doc-a")).toEqual({ status: "unavailable" });
    const template = scripted([{ ...ROW, kind: "ocjena" }]);
    expect(await template.port.listTemplates("t")).toEqual({ status: "unavailable" });
    const unlabelled = scripted([{ ...ROW, label: undefined }]);
    expect(await unlabelled.port.listTemplates("t")).toEqual({ status: "unavailable" });
  });
});
