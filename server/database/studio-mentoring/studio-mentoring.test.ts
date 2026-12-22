// The port of the five channels of mentoring (STUDIO-13-SRV) over a scripted
// transaction: the SQL and parameters each call sends, the mapping of rows, and
// the closed statuses for database errors and rows of an unexpected shape. The
// database itself is db/main/tests/403-studio-mentoring.sql. All values are
// invented.
import { describe, expect, it } from "vitest";

import type { WithActor } from "../index.ts";

import { createStudioMentoring, type StudioMentoring } from "./index.ts";
import { withRefs } from "../../../test-support/work-ref/index.ts";

const ANCHOR = {
  nodeId: "0f0e0d0c-0b0a-4000-8000-000000000001",
  quote: "120 studenata",
  prefix: "uzorak od ",
  suffix: " iz",
  startHint: 10,
  endHint: 23,
};
const ID = "00000000-0000-4000-8000-0000000000c1";

/** A withActor that answers `rows`, or throws `error`; it records each statement. */
function scripted(
  rows: Record<string, unknown>[],
  error?: unknown,
  labels: Readonly<Record<string, string>> = {},
) {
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
  return { port: createStudioMentoring(withRefs(withActor, labels)), calls, tokens };
}
const dbError = (code: string) => Object.assign(new Error("izmišljena greška"), { code });

/** Every call of the port with the rows it needs, for the tests that go over all of them. */
const CALLS: [string, Record<string, unknown>[], (port: StudioMentoring) => Promise<unknown>][] = [
  ["prep.read", [], (p) => p.prep.read("t", "doc-a")],
  [
    "prep.act",
    [{ round: 1, step: 1, revision: 1 }],
    (p) => p.prep.act("t", "doc-a", { round: 1, after: 0, kind: "plan", items: ["a"], body: null }),
  ],
  ["twoMentors.read", [], (p) => p.twoMentors.read("t", "doc-a")],
  [
    "twoMentors.act",
    [{ proposal: 1, step: 1, revision: 1 }],
    (p) =>
      p.twoMentors.act("t", "doc-a", {
        proposal: 1,
        after: 0,
        kind: "propose",
        body: "Tekst.",
        anchor: null,
      }),
  ],
  ["readingNotes.list", [], (p) => p.readingNotes.list("t", "doc-a")],
  [
    "readingNotes.add",
    [{ id: ID }],
    (p) =>
      p.readingNotes.add("t", "doc-a", {
        aspect: "argument",
        visibility: "private",
        body: "Tekst.",
        anchor: ANCHOR,
      }),
  ],
  [
    "readingNotes.setVisibility",
    [{ id: ID }],
    (p) => p.readingNotes.setVisibility("t", "doc-a", ID, "shared"),
  ],
  ["readingNotes.withdraw", [{ id: ID }], (p) => p.readingNotes.withdraw("t", "doc-a", ID)],
  ["agreements.list", [], (p) => p.agreements.list("t", "doc-a")],
  [
    "agreements.create",
    [{ id: ID }],
    (p) => p.agreements.create("t", "doc-a", { body: "Tekst.", before: ANCHOR, after: null }),
  ],
  [
    "agreements.update",
    [{ revision: 2 }],
    (p) => p.agreements.update("t", "doc-a", ID, 1, { state: "done", after: null }),
  ],
  ["agreements.complete", [{ revision: 2 }], (p) => p.agreements.complete("t", "doc-a", ID, 1)],
  ["groupGuides.listForTeacher", [], (p) => p.groupGuides.listForTeacher("t", ID)],
  [
    "groupGuides.publish",
    [{ id: ID }],
    (p) =>
      p.groupGuides.publish("t", ID, { title: "N", group: "G", intro: "U", steps: ["a", "b"] }),
  ],
  ["groupGuides.withdraw", [{ id: ID }], (p) => p.groupGuides.withdraw("t", ID, ID)],
  ["groupGuides.listForStudent", [], (p) => p.groupGuides.listForStudent("t", ID)],
  ["groupGuides.markStep", [{ done: [1] }], (p) => p.groupGuides.markStep("t", ID, ID, 1, true)],
];

describe("createStudioMentoring", () => {
  it("sends each call as one statement with the session token and nothing but its arguments", async () => {
    const sent: Record<string, { text: string; values: readonly unknown[] }> = {};
    for (const [name, rows, call] of CALLS) {
      const { port, calls, tokens } = scripted(rows);
      await call(port);
      expect(tokens, name).toEqual(["t"]);
      expect(calls, name).toHaveLength(1);
      sent[name] = calls[0]!;
    }
    expect(sent["prep.act"]!.text).toContain(
      "collaboration.act_in_work_prep($1, $2, $3, $4, $5::jsonb, $6)",
    );
    expect(sent["prep.act"]!.values).toEqual(["doc-a", 1, 0, "plan", '["a"]', null]);
    expect(sent["twoMentors.act"]!.values).toEqual(["doc-a", 1, 0, "propose", "Tekst.", null]);
    expect(sent["readingNotes.add"]!.values).toEqual([
      "doc-a",
      "argument",
      "private",
      "Tekst.",
      JSON.stringify(ANCHOR),
    ]);
    expect(sent["readingNotes.setVisibility"]!.values).toEqual(["doc-a", ID, "shared"]);
    expect(sent["agreements.create"]!.values).toEqual([
      "doc-a",
      "Tekst.",
      JSON.stringify(ANCHOR),
      null,
    ]);
    expect(sent["agreements.update"]!.values).toEqual(["doc-a", ID, 1, "done", null]);
    expect(sent["groupGuides.publish"]!.values).toEqual([ID, "N", "G", "U", '["a","b"]']);
    expect(sent["groupGuides.markStep"]!.values).toEqual([ID, ID, 1, true]);
    expect(sent["groupGuides.listForStudent"]!.text).toContain(
      "collaboration.list_group_guides_student($1)",
    );
  });

  it("maps the answers of the writes", async () => {
    await expect(
      scripted([{ round: 1, step: "3", revision: "12" }]).port.prep.act("t", "d", {
        round: 1,
        after: 2,
        kind: "confirm",
        items: null,
        body: null,
      }),
    ).resolves.toEqual({ status: "written", round: 1, step: 3, revision: 12 });
    await expect(
      scripted([{ revision: 3 }]).port.agreements.update("t", "d", ID, 2, {
        state: null,
        after: ANCHOR,
      }),
    ).resolves.toEqual({ status: "written", id: ID, revision: 3 });
    await expect(
      scripted([{ id: ID }]).port.agreements.create("t", "d", {
        body: "T",
        before: ANCHOR,
        after: null,
      }),
    ).resolves.toEqual({ status: "written", id: ID, revision: 1 });
    await expect(
      scripted([{ done: [1, 3] }]).port.groupGuides.markStep("t", ID, ID, 3, true),
    ).resolves.toEqual({ status: "written", done: [1, 3] });
  });

  it("maps the rows of the reads", async () => {
    await expect(
      scripted([
        { round: 1, step: 1, kind: "plan", items: ["a"], body: null, own: false },
        { round: "1", step: "2", kind: "reflect", items: null, body: "Osvrt.", own: true },
      ]).port.prep.read("t", "d"),
    ).resolves.toEqual({
      status: "ok",
      events: [
        { round: 1, step: 1, kind: "plan", items: ["a"], body: null, own: false },
        { round: 1, step: 2, kind: "reflect", items: null, body: "Osvrt.", own: true },
      ],
    });
    await expect(
      scripted([
        { proposal: 1, step: 1, kind: "propose", body: "T", anchor: ANCHOR, own: true, mentor: 1 },
      ]).port.twoMentors.read("t", "d"),
    ).resolves.toEqual({
      status: "ok",
      events: [
        { proposal: 1, step: 1, kind: "propose", body: "T", anchor: ANCHOR, own: true, mentor: 1 },
      ],
    });
    await expect(
      scripted([
        { id: ID, body: "T", before: ANCHOR, after: null, state: "open", revision: 1 },
      ]).port.agreements.list("t", "d"),
    ).resolves.toEqual({
      status: "ok",
      agreements: [{ id: ID, body: "T", before: ANCHOR, after: null, state: "open", revision: 1 }],
    });
    await expect(
      scripted([
        { id: ID, title: "N", group: "G", intro: "U", steps: ["a"], done: [] },
      ]).port.groupGuides.listForStudent("t", ID),
    ).resolves.toEqual({
      status: "ok",
      guides: [{ id: ID, title: "N", group: "G", intro: "U", steps: ["a"], done: [] }],
    });
  });

  it.each([
    ["ZD401", "unauthenticated"],
    ["ZD403", "not_found"],
    ["ZD404", "not_found"],
    ["ZD409", "conflict"],
    ["ZD422", "invalid"],
    ["42501", "unavailable"],
    ["XX000", "unavailable"],
  ])("maps the database code %s to %s, on every call", async (code, status) => {
    for (const [name, , call] of CALLS) {
      await expect(call(scripted([], dbError(code)).port), name).resolves.toEqual({ status });
    }
  });

  it("answers unavailable for an error without a code or whose code getter throws", async () => {
    const hostile = {
      get code(): never {
        throw new Error("izmišljeno");
      },
    };
    for (const thrown of [new Error("izmišljeno"), hostile]) {
      await expect(scripted([], thrown).port.prep.read("t", "d")).resolves.toEqual({
        status: "unavailable",
      });
    }
  });

  it.each([
    ["no row", []],
    ["two rows", [{ id: ID }, { id: ID }]],
    ["an id that is no text", [{ id: 1 }]],
  ])("answers unavailable for a write that returns %s", async (_why, rows) => {
    await expect(
      scripted(rows).port.groupGuides.publish("t", ID, {
        title: "N",
        group: "G",
        intro: "U",
        steps: ["a"],
      }),
    ).resolves.toEqual({ status: "unavailable" });
  });

  it.each<[string, Record<string, unknown>[], (p: StudioMentoring) => Promise<unknown>]>([
    [
      "a prep step with a kind outside the four",
      [{ round: 1, step: 1, kind: "ask", items: null, body: null, own: true }],
      (p) => p.prep.read("t", "d"),
    ],
    [
      "a prep step with items that are no list",
      [{ round: 1, step: 1, kind: "plan", items: "a", body: null, own: true }],
      (p) => p.prep.read("t", "d"),
    ],
    [
      "a negative step",
      [{ round: 1, step: -1, kind: "plan", items: ["a"], body: null, own: true }],
      (p) => p.prep.read("t", "d"),
    ],
    [
      "an own that is no boolean",
      [{ proposal: 1, step: 1, kind: "propose", body: "T", anchor: null, own: "true", mentor: 1 }],
      (p) => p.twoMentors.read("t", "d"),
    ],
    [
      "an anchor that is a list",
      [{ proposal: 1, step: 1, kind: "propose", body: "T", anchor: [], own: true, mentor: 1 }],
      (p) => p.twoMentors.read("t", "d"),
    ],
    [
      "an aspect outside the four",
      [{ id: ID, aspect: "style", visibility: "private", body: "T", anchor: ANCHOR, own: true }],
      (p) => p.readingNotes.list("t", "d"),
    ],
    [
      "a state outside the three",
      [{ id: ID, body: "T", before: ANCHOR, after: null, state: "finished", revision: 1 }],
      (p) => p.agreements.list("t", "d"),
    ],
    [
      "a mark that is no number",
      [{ id: ID, title: "N", group: "G", intro: "U", steps: ["a"], done: ["x"] }],
      (p) => p.groupGuides.listForStudent("t", ID),
    ],
    [
      "steps that are no list",
      [{ id: ID, title: "N", group: "G", intro: "U", steps: "a", withdrawn: false }],
      (p) => p.groupGuides.listForTeacher("t", ID),
    ],
    [
      "a revision that is no number",
      [{ revision: "abc" }],
      (p) => p.agreements.complete("t", "d", ID, 1),
    ],
  ])("answers unavailable for a row with %s", async (_why, rows, call) => {
    await expect(call(scripted(rows).port)).resolves.toEqual({ status: "unavailable" });
  });

  it("passes the work a label names to every statement, never the label", async () => {
    const labels = { d: "izmisljeni-rad", "doc-a": "izmisljeni-rad" };
    for (const [name, rows, call] of CALLS) {
      const { port, calls } = scripted(rows, undefined, labels);
      await call(port);
      for (const { values } of calls) {
        expect(values, name).not.toContain("doc-a");
        expect(values, name).not.toContain("d");
      }
    }
  });
});

describe("the request key (ARH-S9b)", () => {
  const KEY = "0f0f0f0f-0000-4000-8000-0000000000ab";

  it("an agreement goes to the function with the key, and answers the stored row", async () => {
    const { port, calls } = scripted([{ id: ID, revision: 3 }]);
    await expect(
      port.agreements.create("t", "doc-a", {
        body: "Dogovor.",
        before: ANCHOR,
        after: null,
        requestKey: KEY,
      }),
    ).resolves.toEqual({ status: "written", id: ID, revision: 3 });
    expect(calls).toEqual([
      {
        text: "SELECT id, revision FROM collaboration.create_work_agreement_with_key($1, $2::uuid, $3, $4::jsonb, $5::jsonb)",
        values: ["doc-a", KEY, "Dogovor.", JSON.stringify(ANCHOR), null],
      },
    ]);
  });

  it("a group guide goes to the function with the key", async () => {
    const { port, calls } = scripted([{ id: ID }]);
    const steps = [{ title: "Korak", body: "Opis." }] as never;
    await port.groupGuides.publish("t", ID, {
      title: "Vodič",
      group: "G1",
      intro: "Uvod.",
      steps,
      requestKey: KEY,
    });
    expect(calls).toEqual([
      {
        text: "SELECT collaboration.publish_group_guide_with_key($1, $2::uuid, $3, $4, $5, $6::jsonb) AS id",
        values: [ID, KEY, "Vodič", "G1", "Uvod.", JSON.stringify(steps)],
      },
    ]);
  });

  it("without a key neither call names it", async () => {
    const { port, calls } = scripted([{ id: ID, revision: 1 }]);
    await port.agreements.create("t", "doc-a", { body: "D.", before: ANCHOR, after: null });
    await port.groupGuides.publish("t", ID, {
      title: "V",
      group: "G",
      intro: "U",
      steps: [] as never,
    });
    expect(calls).toHaveLength(2);
    for (const { text } of calls) expect(text).not.toContain("_with_key");
  });

  it("the key with other content is a conflict", async () => {
    const { port } = scripted([], dbError("ZD409"));
    await expect(
      port.agreements.create("t", "doc-a", {
        body: "Drugo.",
        before: ANCHOR,
        after: null,
        requestKey: KEY,
      }),
    ).resolves.toEqual({ status: "conflict" });
  });
});
