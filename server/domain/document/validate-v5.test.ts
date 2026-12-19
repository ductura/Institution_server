import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { canonicalizeJcs } from "../forensics/index.ts";
import { contentEqual, documentsEqual } from "./equality.ts";
import { normalizeDocument } from "./normalize.ts";
import { textBlocksOf } from "./text-blocks.ts";
import {
  VALIDATION_ERROR_CODES,
  validateDocument,
  validateVersionedDocument,
  type ValidationError,
} from "./validate.ts";
import { validateDocumentV4, validateDocumentV5 } from "./validate-v4.ts";
import { documentWordCount } from "./word-count.ts";
import type { CanonicalDocumentV5 } from "./schema.ts";

// Document v5 (docs/contracts/document-schema-v5.md, ED-OGL-POPISI-SRV): v4
// with the strike mark, paragraph align and indent and the list level 0 to 8.
// Every bad value class of v4 is held to the same errors under v5 below, over
// the v4 golden vectors; the new classes follow. Synthetic data only.

const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const P = "11111111-1111-4111-8111-111111111111";
const Q = "22222222-2222-4222-8222-222222222222";
const R = "33333333-3333-4333-8333-333333333333";

const doc = (...nodes: unknown[]) => ({ schemaVersion: 5, sources: [], nodes });
const text = (value: string, marks: unknown[] = []) => ({ type: "text", text: value, marks });
const paragraph = (fields: object = {}, ...children: unknown[]) => ({
  type: "paragraph",
  id: P,
  children,
  ...fields,
});
const errorsOf = (
  value: unknown,
  validate: (
    doc: unknown,
  ) => { ok: true } | { ok: false; errors: readonly ValidationError[] } = validateDocumentV5,
) => {
  const outcome = validate(value);
  return outcome.ok ? [] : outcome.errors.map((error) => [error.path, error.code]);
};
const accepts = (value: unknown) => {
  expect(validateDocumentV5(value)).toEqual({ ok: true, doc: value });
  expect(validateVersionedDocument(value)).toEqual({ ok: true, doc: value });
};

type Vector = { name: string; value: { schemaVersion: number }; errors?: [string, string][] };
const V4 = JSON.parse(
  readFileSync(new URL("./golden-vectors-v4.json", import.meta.url), "latin1"),
) as { documentsV4: Vector[]; rejectedDocumentsV4: Vector[] };
const as5 = (value: object) => ({ ...value, schemaVersion: 5 });

describe("every class of v4 holds in v5 (contract v5 §1)", () => {
  it.each(V4.documentsV4)("accepts $name relabelled 5, with the same bytes", (vector) => {
    const outcome = validateDocumentV5(as5(vector.value));
    expect(outcome.ok).toBe(true);
    if (outcome.ok) expect(canonicalizeJcs(outcome.doc)).toBe(canonicalizeJcs(as5(vector.value)));
  });

  // Level 3 is the one value v5 widens: the v4 "too deep" vector is valid in v5.
  const widened = new Set(["v4-list-level-too-deep"]);
  it.each(V4.rejectedDocumentsV4.filter((vector) => !widened.has(vector.name)))(
    "refuses $name relabelled 5 with exactly the errors of v4",
    (vector) => {
      expect(errorsOf(as5(vector.value))).toEqual(vector.errors);
    },
  );

  it("refuses a missing sources, an unknown key and every other version (class 46)", () => {
    expect(errorsOf({ schemaVersion: 5, nodes: [{ type: "pageBreak", id: P }] })).toEqual([
      ["$.sources", "SOURCES_NOT_ARRAY"],
    ]);
    expect(errorsOf({ ...doc(paragraph()), extra: 1 })).toEqual([["$.extra", "UNKNOWN_FIELD"]]);
    for (const version of ["5", 5.5, 4, 6, -5]) {
      expect(errorsOf({ ...doc(paragraph()), schemaVersion: version })).toEqual([
        ["$.schemaVersion", "SCHEMA_VERSION_INVALID"],
      ]);
    }
    expect(errorsOf("x")).toEqual([["$", "DOCUMENT_NOT_OBJECT"]]);
    expect(errorsOf(doc())).toEqual([["$.nodes", "NODES_EMPTY"]]);
  });

  it("appends its two codes at the end of the list, after every earlier code", () => {
    expect(VALIDATION_ERROR_CODES.slice(-3)).toEqual([
      "FOOTNOTE_TEXT_MISMATCH",
      "PARAGRAPH_ALIGN_INVALID",
      "PARAGRAPH_INDENT_INVALID",
    ]);
  });
});

describe("paragraph align (§2.1)", () => {
  it("accepts each alignment, in a box too, and keeps an explicit left as written", () => {
    for (const align of ["left", "center", "right", "justify"]) {
      accepts(doc(paragraph({ align }, text("Primjer"))));
      accepts(doc({ type: "box", id: Q, kind: "remark", children: [paragraph({ align })] }));
    }
    accepts(doc(paragraph({}, text("Primjer"))));
  });

  it("refuses any other value with PARAGRAPH_ALIGN_INVALID", () => {
    for (const align of ["LEFT", "centre", "start", "", " left", null, 1, true, ["left"], {}]) {
      expect(errorsOf(doc(paragraph({ align })))).toEqual([
        ["$.nodes[0].align", "PARAGRAPH_ALIGN_INVALID"],
      ]);
    }
  });

  it("is a field of the paragraph only", () => {
    const others = [
      { type: "heading", id: P, level: 1, children: [] },
      { type: "bulletItem", id: P, children: [] },
      { type: "orderedItem", id: P, children: [] },
      { type: "quote", id: P, children: [] },
      { type: "codeBlock", id: P, children: [] },
      { type: "box", id: P, kind: "remark", children: [paragraph({}, text("a"))] },
      { type: "pageBreak", id: P },
      { type: "formula", id: P, tex: "x" },
    ];
    for (const node of others) {
      const box = node.type === "box" ? [{ ...node, children: [{ ...paragraph(), id: Q }] }] : [];
      for (const fields of [{ align: "center" }, { indent: 1 }]) {
        const value = doc(...(box.length > 0 ? box : [node]).map((n) => ({ ...n, ...fields })));
        expect(errorsOf(value)).toEqual([
          [`$.nodes[0].${Object.keys(fields)[0]}`, "UNKNOWN_FIELD"],
        ]);
      }
    }
  });
});

describe("paragraph indent (§2.2)", () => {
  it("accepts 0 to 5, in a box too, and keeps an explicit 0 as written", () => {
    for (const indent of [0, 1, 2, 3, 4, 5]) {
      accepts(doc(paragraph({ indent }, text("Primjer"))));
      accepts(doc({ type: "box", id: Q, kind: "proof", children: [paragraph({ indent })] }));
    }
    accepts(doc(paragraph({ align: "justify", indent: 3, variantGroup: A }, text("Primjer"))));
  });

  it("refuses any other value with PARAGRAPH_INDENT_INVALID", () => {
    for (const indent of [-0, -1, 6, 1.5, "1", null, true, Number.NaN, 2 ** 53]) {
      expect(errorsOf(doc(paragraph({ indent })))).toEqual([
        ["$.nodes[0].indent", "PARAGRAPH_INDENT_INVALID"],
      ]);
    }
  });

  it("reports align and indent of one paragraph together, and a bad one in a box at its path", () => {
    expect(errorsOf(doc(paragraph({ align: "middle", indent: 9 })))).toEqual([
      ["$.nodes[0].align", "PARAGRAPH_ALIGN_INVALID"],
      ["$.nodes[0].indent", "PARAGRAPH_INDENT_INVALID"],
    ]);
    const box = { type: "box", id: Q, kind: "remark", children: [paragraph({ indent: 6 })] };
    expect(errorsOf(doc(box))).toEqual([
      ["$.nodes[0].children[0].indent", "PARAGRAPH_INDENT_INVALID"],
    ]);
  });
});

describe("list level 0 to 8 (§2.3)", () => {
  const item = (type: string, level: unknown) => ({ type, id: P, level, children: [] });

  it("accepts 0 to 8 and an item without a level, keeping the field as written", () => {
    for (const type of ["bulletItem", "orderedItem"]) {
      for (const level of [0, 1, 2, 3, 4, 5, 6, 7, 8]) accepts(doc(item(type, level)));
      accepts(doc({ type, id: P, children: [] }));
    }
  });

  it("refuses 9, below 0, not an integer, -0, text and null", () => {
    for (const type of ["bulletItem", "orderedItem"]) {
      for (const level of [9, 100, -1, 1.5, -0, "1", null, true]) {
        expect(errorsOf(doc(item(type, level)))).toEqual([
          ["$.nodes[0].level", "LIST_LEVEL_INVALID"],
        ]);
      }
    }
    expect(errorsOf(doc(item("paragraph", 3)))).toEqual([["$.nodes[0].level", "UNKNOWN_FIELD"]]);
  });
});

describe("strike (§3)", () => {
  it("accepts strike on the text of every text block but code, in its canonical place", () => {
    const marks = ["bold", "italic", "underline", "strike", "sup"];
    accepts(doc(paragraph({}, text("Primjer", marks))));
    accepts(doc({ type: "heading", id: P, level: 2, children: [text("Naslov", ["strike"])] }));
    for (const type of ["bulletItem", "orderedItem", "quote"]) {
      accepts(doc({ type, id: P, children: [text("Stavka", ["strike"])] }));
    }
    const all = [
      "bold",
      "italic",
      "underline",
      "strike",
      "sup",
      { color: "#f2d24b", type: "highlight" },
      { lang: "en", type: "lang" },
      { href: "https://primjer.invalid/", type: "link" },
      { pasteId: A, type: "paste" },
      "imported",
    ];
    accepts(doc(paragraph({}, text("Primjer", all))));
  });

  it("refuses strike out of order, twice and as an object", () => {
    expect(errorsOf(doc(paragraph({}, text("a", ["strike", "underline"]))))).toEqual([
      ["$.nodes[0].children[0].marks", "MARKS_UNSORTED"],
    ]);
    expect(errorsOf(doc(paragraph({}, text("a", ["sup", "strike"]))))).toEqual([
      ["$.nodes[0].children[0].marks", "MARKS_UNSORTED"],
    ]);
    expect(errorsOf(doc(paragraph({}, text("a", ["strike", "strike"]))))).toEqual([
      ["$.nodes[0].children[0].marks[1]", "MARKS_DUPLICATE"],
    ]);
    expect(errorsOf(doc(paragraph({}, text("a", [{ type: "strike" }]))))).toEqual([
      ["$.nodes[0].children[0].marks[0]", "MARK_INVALID"],
    ]);
    expect(errorsOf(doc(paragraph({}, text("a", ["Strike"]))))).toEqual([
      ["$.nodes[0].children[0].marks[0]", "MARK_INVALID"],
    ]);
  });

  it("keeps strike out of a code block and a footnote's content", () => {
    expect(
      errorsOf(doc({ type: "codeBlock", id: P, children: [text("x = 1", ["strike"])] })),
    ).toEqual([["$.nodes[0].children[0].marks", "CODE_CONTENT_INVALID"]]);
    const footnote = {
      type: "footnote",
      text: "Bilješka",
      content: [text("Bilješka", ["strike"])],
    };
    expect(errorsOf(doc(paragraph({}, text("a"), footnote)))).toEqual([
      ["$.nodes[0].children[1].content[0].marks[0]", "FOOTNOTE_CONTENT_INVALID"],
    ]);
  });

  it("tells adjacent text apart by strike, and refuses the same marks twice", () => {
    accepts(doc(paragraph({}, text("a"), text("b", ["strike"]))));
    expect(errorsOf(doc(paragraph({}, text("a", ["strike"]), text("b", ["strike"]))))).toEqual([
      ["$.nodes[0].children[1]", "ADJACENT_TEXT_SAME_MARKS"],
    ]);
  });
});

describe("v4 and earlier refuse what v5 adds", () => {
  const as4 = (value: object) => ({ ...value, schemaVersion: 4 });

  it("v4: align and indent are unknown, strike is no mark, level stops at 2", () => {
    expect(errorsOf(as4(doc(paragraph({ align: "left" }))), validateDocumentV4)).toEqual([
      ["$.nodes[0].align", "UNKNOWN_FIELD"],
    ]);
    expect(errorsOf(as4(doc(paragraph({ indent: 0 }))), validateDocumentV4)).toEqual([
      ["$.nodes[0].indent", "UNKNOWN_FIELD"],
    ]);
    expect(errorsOf(as4(doc(paragraph({}, text("a", ["strike"])))), validateDocumentV4)).toEqual([
      ["$.nodes[0].children[0].marks[0]", "MARK_INVALID"],
    ]);
    const deep = { type: "bulletItem", id: P, level: 3, children: [] };
    expect(errorsOf(as4(doc(deep)), validateDocumentV4)).toEqual([
      ["$.nodes[0].level", "LIST_LEVEL_INVALID"],
    ]);
    // The versioned reader reads a document by its own version, never by the newest.
    expect(validateVersionedDocument(as4(doc(paragraph({ align: "left" })))).ok).toBe(false);
  });

  it("v1 to v3: align is unknown and strike no mark, as before", () => {
    const flat = { type: "paragraph", id: P, children: [text("a", ["strike"])] };
    for (const schemaVersion of [1, 2, 3]) {
      const sources = schemaVersion === 1 ? {} : { sources: [] };
      const value = { schemaVersion, nodes: [{ ...flat, align: "left" }], ...sources };
      expect(errorsOf(value, validateVersionedDocument)).toEqual([
        ["$.nodes[0].align", "UNKNOWN_FIELD"],
        ["$.nodes[0].children[0].marks[0]", "MARK_INVALID"],
      ]);
    }
    expect(validateDocument(doc(paragraph())).ok).toBe(false);
  });
});

describe("consumers read v5 as v4 (§8)", () => {
  const rich: CanonicalDocumentV5 = {
    schemaVersion: 5,
    sources: [],
    nodes: [
      { type: "paragraph", id: P, align: "center", indent: 1, children: [text("Prva riječ")] },
      {
        type: "box",
        id: Q,
        kind: "remark",
        children: [{ type: "paragraph", id: R, children: [] }],
      },
      { type: "bulletItem", id: A, level: 7, children: [text("treća", ["strike"])] },
    ] as CanonicalDocumentV5["nodes"],
  };

  it("counts and shows the text, align, indent and strike adding nothing", () => {
    expect(documentWordCount(rich)).toBe(3);
    const rendering = {
      style: { inText: { open: "(", close: ")" } },
      orphanMark: "?",
      viaJoiner: "",
    };
    expect(textBlocksOf(rich, rendering as never)).toEqual([
      { kind: "paragraph", text: "Prva riječ" },
      { kind: "paragraph", text: "" },
      { kind: "paragraph", text: "treća" },
    ]);
  });

  it("normalizes marks into the v5 order and keeps every field as written", () => {
    const messy = {
      ...rich,
      nodes: [
        {
          type: "paragraph",
          id: P,
          align: "left",
          indent: 0,
          children: [text("a", ["strike", "bold"]), text("b", ["bold", "strike"])],
        },
      ],
    } as CanonicalDocumentV5;
    expect(normalizeDocument(messy)).toEqual({
      ...messy,
      nodes: [{ ...messy.nodes[0], children: [text("ab", ["bold", "strike"])] }],
    });
    expect(normalizeDocument(rich)).toEqual(rich);
  });

  it("never equals v4, and tells absent apart from the default (§2.1, §2.2)", () => {
    const v4 = { ...rich, schemaVersion: 4 } as never;
    expect(documentsEqual(rich, v4)).toBe(false);
    expect(contentEqual(rich, v4)).toBe(false);
    expect(documentsEqual(rich, structuredClone(rich))).toBe(true);
    const plain = {
      schemaVersion: 5,
      sources: [],
      nodes: [{ type: "paragraph", id: P, children: [text("a")] }],
    } as unknown as CanonicalDocumentV5;
    for (const fields of [{ align: "left" }, { indent: 0 }]) {
      const explicit = { ...plain, nodes: [{ ...plain.nodes[0], ...fields }] } as never;
      expect(documentsEqual(plain, explicit)).toBe(false);
      expect(contentEqual(plain, explicit)).toBe(false);
    }
    const struck = { ...plain, nodes: [{ ...plain.nodes[0], children: [text("a", ["strike"])] }] };
    expect(contentEqual(plain, struck as never)).toBe(false);
    const moved = { ...plain, nodes: [{ ...plain.nodes[0], id: Q }] } as never;
    expect(contentEqual(plain, moved)).toBe(true);
  });
});

describe("untrusted input", () => {
  it("returns a fresh copy and never throws", () => {
    const input = doc(paragraph({ align: "right", indent: 2 }, text("a", ["strike"])));
    const outcome = validateDocumentV5(input);
    expect(outcome.ok && outcome.doc !== input && outcome.doc.nodes[0] !== input.nodes[0]).toBe(
      true,
    );
    const getter = doc(paragraph());
    Object.defineProperty(getter.nodes[0], "indent", { enumerable: true, get: () => 1 });
    expect(() => validateDocumentV5(getter)).not.toThrow();
    for (const value of [null, [], 5, "{}", undefined]) {
      expect(() => validateDocumentV5(value)).not.toThrow();
    }
  });
});
