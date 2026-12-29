import { describe, expect, it } from "vitest";

import {
  EDIT_STEP_FORMAT_V3,
  EDIT_STEP_FORMAT_V4,
  EDIT_STEP_FORMAT_V5,
  parseEditSteps,
} from "./edit-step.ts";
import { MAX_FOOTNOTE_CONTENT_NODES, footnotePlainText } from "./schema.ts";
import { validateVersionedDocument } from "./validate.ts";
import { validateDocumentV4 } from "./validate-v4.ts";

// UGOVOR-FUSNOTA-CONTENT (docs/contracts/document-schema-v4.md §3.3): the
// optional `content` of a v4 footnote, in the validator and the step reader.
// Invented text and ids only.

const P = "11111111-1111-4111-8111-111111111111";
const S = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const LINK = { href: "https://primjer.invalid/izvor", type: "link" };

const run = (text: string, marks: unknown[] = []) => ({ type: "text", text, marks });
const cite = { type: "citation", sourceId: S, locator: "str. 4" };
const note = (text: string, content?: unknown[]) =>
  content === undefined ? { type: "footnote", text } : { type: "footnote", text, content };
const doc = (footnote: unknown) => ({
  schemaVersion: 4,
  sources: [],
  nodes: [{ type: "paragraph", id: P, children: [run("Tekst"), footnote] }],
});
const AT = "$.nodes[0].children[1]";
const errorsOf = (value: unknown) => {
  const outcome = validateDocumentV4(value);
  return outcome.ok ? [] : outcome.errors.map((error) => [error.path, error.code]);
};

const SCRIPT_NOTE = note("H2O, x2", [
  run("H"),
  run("2", ["sub"]),
  run("O, x"),
  run("2", ["bold", "sup", LINK]),
]);

const GOOD = note("Usp. izmišljeni pregled, str. 4.", [
  run("Usp. "),
  cite,
  run("izmišljeni pregled", ["bold", "italic", LINK]),
  run(", str. 4."),
]);

describe("footnote content in document v4 (§3.3)", () => {
  it("accepts content whose plain form is the text, and copies it unchanged", () => {
    const value = doc(GOOD);
    expect(validateDocumentV4(value)).toEqual({ ok: true, doc: value });
    expect(validateVersionedDocument(value)).toEqual({ ok: true, doc: value });
  });

  it("keeps a footnote without content valid, as before (no migration)", () => {
    const value = doc(note("Stara bilješka."));
    expect(validateDocumentV4(value)).toEqual({ ok: true, doc: value });
  });

  it("cuts white space at the ends of the plain form, around a leading citation too", () => {
    const value = doc(note("i dalje.", [cite, run(" i dalje. ")]));
    expect(errorsOf(value)).toEqual([]);
    expect(footnotePlainText([cite as never, run(" i dalje. ") as never])).toBe("i dalje.");
  });

  it("refuses a text that is not the plain form of the content", () => {
    for (const text of ["Usp. drugi pregled, str. 4.", "Usp.  izmišljeni pregled, str. 4."]) {
      expect(errorsOf(doc({ ...GOOD, text }))).toEqual([[`${AT}.text`, "FOOTNOTE_TEXT_MISMATCH"]]);
    }
  });

  it.each([4, 5])("preserves subscripts and superscripts in v%i", (schemaVersion) => {
    const value = { ...doc(SCRIPT_NOTE), schemaVersion };
    expect(validateVersionedDocument(value)).toEqual({ ok: true, doc: value });
  });

  it("refuses a subscript and a superscript on the same run", () => {
    expect(errorsOf(doc(note("2", [run("2", ["sup", "sub"])])))).toEqual([
      [`${AT}.content[0].marks`, "MARKS_EXCLUSIVE"],
    ]);
  });

  it("refuses marks outside the footnote subset", () => {
    for (const mark of ["underline", "imported", { color: "#f2d24b", type: "highlight" }]) {
      const value = doc(note("Bilješka.", [run("Bilješka.", [mark])]));
      expect(errorsOf(value)).toEqual([[`${AT}.content[0].marks[0]`, "FOOTNOTE_CONTENT_INVALID"]]);
    }
  });

  it("refuses nesting: a footnote, cross reference, formula or block in the content", () => {
    for (const inner of [
      note("Unutra."),
      { type: "crossReference", targetId: P },
      { type: "inlineFormula", tex: "x" },
      { type: "paragraph", id: P, children: [] },
      "Bilješka.",
    ]) {
      const value = doc(note("Bilješka.", [run("Bilješka."), inner]));
      expect(errorsOf(value)).toEqual([[`${AT}.content[1]`, "FOOTNOTE_CONTENT_INVALID"]]);
    }
  });

  it("refuses content that is no array, is empty or has too many nodes", () => {
    const many = Array.from({ length: MAX_FOOTNOTE_CONTENT_NODES + 1 }, (_, i) =>
      i % 2 === 0 ? run("a") : cite,
    );
    const text = "a".repeat(MAX_FOOTNOTE_CONTENT_NODES / 2 + 1);
    for (const content of [[], "Bilješka.", null, many]) {
      expect(errorsOf(doc({ type: "footnote", text, content }))).toEqual([
        [`${AT}.content`, "FOOTNOTE_CONTENT_INVALID"],
      ]);
    }
    const most = many.slice(0, MAX_FOOTNOTE_CONTENT_NODES);
    expect(errorsOf(doc(note("a".repeat(MAX_FOOTNOTE_CONTENT_NODES / 2), most)))).toEqual([]);
  });

  it("holds every run to the text rules, so nothing forbidden hides at the trimmed ends", () => {
    const value = doc(note("Bilješka.", [run("Bilješka."), run("\t")]));
    expect(errorsOf(value)).toEqual([[`${AT}.content[1].text`, "FOOTNOTE_CONTENT_INVALID"]]);
  });

  it("refuses adjacent runs with the same marks, an unknown key and a bad citation", () => {
    expect(errorsOf(doc(note("ab", [run("a"), run("b")])))).toEqual([
      [`${AT}.content[1]`, "ADJACENT_TEXT_SAME_MARKS"],
    ]);
    expect(errorsOf(doc({ ...GOOD, extra: 1 }))).toEqual([[`${AT}.extra`, "UNKNOWN_FIELD"]]);
    const badCite = note("a", [run("a"), { type: "citation", sourceId: "x" }]);
    expect(errorsOf(doc(badCite))).toEqual([
      [`${AT}.content[1].sourceId`, "CITATION_SOURCE_ID_INVALID"],
    ]);
  });

  it("refuses a text over 2000 code points even when the content matches it", () => {
    const long = "a".repeat(2001);
    expect(errorsOf(doc(note(long, [run(long)])))).toEqual([
      [`${AT}.text`, "FOOTNOTE_TEXT_INVALID"],
      [`${AT}.content[0].text`, "FOOTNOTE_CONTENT_INVALID"],
    ]);
  });

  it("is a field of v4 only: a v3 footnote with content is UNKNOWN_FIELD", () => {
    const v3 = { ...doc(GOOD), schemaVersion: 3 };
    v3.nodes[0]!.children[0] = { type: "text", text: "Tekst", marks: [] };
    const outcome = validateVersionedDocument(v3);
    expect(outcome.ok ? [] : outcome.errors.map((e) => [e.path, e.code])).toEqual([
      [`${AT}.content`, "UNKNOWN_FIELD"],
    ]);
  });
});

describe("footnote content in ductus-edit-steps-v4 (§9 t. 1)", () => {
  const insert = (footnote: unknown) => ({
    stepType: "replace",
    from: 1,
    to: 1,
    slice: { content: [footnote] },
  });
  const v4 = (footnote: unknown) => parseEditSteps(EDIT_STEP_FORMAT_V4, [insert(footnote)]);
  const refused = (result: ReturnType<typeof v4>) =>
    result.ok ? "accepted" : [result.code, result.path];

  it("reads a footnote with content in its document form, keys sorted", () => {
    const result = v4(GOOD);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const step = result.steps[0] as { slice: { content: unknown[] } };
    expect(JSON.stringify(step.slice.content[0])).toBe(
      JSON.stringify({
        content: [
          { marks: [], text: "Usp. ", type: "text" },
          { locator: "str. 4", sourceId: S, type: "citation" },
          {
            marks: ["bold", "italic", { href: LINK.href, type: "link" }],
            text: "izmišljeni pregled",
            type: "text",
          },
          { marks: [], text: ", str. 4.", type: "text" },
        ],
        text: "Usp. izmišljeni pregled, str. 4.",
        type: "footnote",
      }),
    );
  });

  it("preserves scripts when reading both v4 and v5 steps", () => {
    for (const result of [
      v4(SCRIPT_NOTE),
      parseEditSteps(EDIT_STEP_FORMAT_V5, [insert(SCRIPT_NOTE)]),
    ]) {
      expect(result).toMatchObject({ ok: true, steps: [insert(SCRIPT_NOTE)] });
    }
  });

  it("judges the content by the rules of the document", () => {
    expect(refused(v4({ ...GOOD, text: "Drugo." }))).toEqual([
      "invalid_value",
      "$[0].slice.content[0].text",
    ]);
    expect(refused(v4(note("a", [run("a", ["underline"])])))).toEqual([
      "invalid_node",
      "$[0].slice.content[0].content[0].marks[0]",
    ]);
    expect(refused(v4(note("a", [run("a"), note("b")])))).toEqual([
      "invalid_node",
      "$[0].slice.content[0].content[1].type",
    ]);
    expect(refused(v4(note("a", [])))).toEqual(["invalid_value", "$[0].slice.content[0].content"]);
    expect(refused(v4(note("a", [{ ...run("a"), extra: 1 }])))).toEqual([
      "unknown_field",
      "$[0].slice.content[0].content[0].extra",
    ]);
    expect(refused(v4(note("a", [run("a", [{ type: "link", href: 1 }])])))).toEqual([
      "invalid_mark",
      "$[0].slice.content[0].content[0].marks[0]",
    ]);
  });

  it("refuses content oversized for the step limit before copying it", () => {
    const huge = "a".repeat(2_100_000);
    expect(refused(v4(note("a", [run("a", [huge])])))[0]).toBe("too_large");
  });

  it("is refused by the v3 format as a field it does not have", () => {
    expect(parseEditSteps(EDIT_STEP_FORMAT_V3, [insert(GOOD)])).toMatchObject({
      ok: false,
      code: "unknown_field",
    });
  });
});
