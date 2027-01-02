import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { canonicalizeJcs } from "../forensics/index.ts";
import { contentEqual, documentsEqual } from "./equality.ts";
import { normalizeDocument } from "./normalize.ts";
import { textBlocksOf } from "./text-blocks.ts";
import {
  completeSourceFields,
  holdsOnlyWrittenSources,
  isWrittenSourceType,
  missingSourceFields,
} from "./validate-sources.ts";
import {
  VALIDATION_ERROR_CODES,
  validateDocument,
  validateVersionedDocument,
  type ValidationError,
} from "./validate.ts";
import { validateDocumentV4, validateDocumentV5 } from "./validate-v4.ts";
import { documentWordCount } from "./word-count.ts";
import {
  ADDED_SOURCE_TYPES,
  SOURCE_FIELDS_NOT_WRITTEN,
  DOCUMENT_COLOR_HEX,
  HARD_BREAK_BLOCKS,
  LAYOUT_BOUNDS,
  LAYOUT_FLAGS,
  LIST_STYLES,
  REFUSED_MACRO_COMMANDS,
  SOURCE_TYPES,
  SOURCE_TYPES_V5,
  type CanonicalDocumentV5,
} from "./schema.ts";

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

  // What v5 widens: level 3, and `start` of an ordered item (§2.17).
  const widened = new Set(["v4-list-level-too-deep", "v4-ordered-item-extra-field"]);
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

  it("appends its codes at the end of the list, after every earlier code", () => {
    expect(VALIDATION_ERROR_CODES.slice(-65)).toEqual([
      "FOOTNOTE_TEXT_MISMATCH",
      "PARAGRAPH_ALIGN_INVALID",
      "PARAGRAPH_INDENT_INVALID",
      "IMAGE_ALT_INVALID",
      "TABLE_COLUMN_WIDTHS_INVALID",
      "IMAGE_WRAP_INVALID",
      "IMAGE_CHART_SOURCE_INVALID",
      "TABLE_WIDTH_INVALID",
      "TABLE_ALIGN_INVALID",
      "TABLE_ROW_HEIGHTS_INVALID",
      "TABLE_COLUMN_ALIGNS_INVALID",
      "SOURCE_DOI_INVALID",
      "SOURCE_ISBN_INVALID",
      "SOURCE_TRANSLATOR_INVALID",
      "CITATION_LOCATOR_KIND_INVALID",
      "CITATION_PREFIX_INVALID",
      "CITATION_SUFFIX_INVALID",
      "CITATION_SUPPRESS_AUTHOR_INVALID",
      "CITATION_ALSO_INVALID",
      "TABLE_VERTICAL_ALIGN_INVALID",
      "TABLE_CELL_ALIGNS_INVALID",
      "LIST_STYLE_INVALID",
      "LIST_START_INVALID",
      "LAYOUT_INVALID",
      "LAYOUT_VALUE_INVALID",
      "LAYOUT_BORDER_INVALID",
      "LIST_MARKER_INVALID",
      "LIST_CHECKED_INVALID",
      "PARAGRAPH_DEFINITION_INVALID",
      "SECTION_INVALID",
      "SECTION_VALUE_INVALID",
      "SECTION_RUNNING_INVALID",
      "CITATION_PURPOSE_INVALID",
      "SOURCE_DATE_INVALID",
      "SOURCE_INTERVIEWER_INVALID",
      "PARAGRAPH_STYLES_INVALID",
      "PARAGRAPH_STYLE_ID_INVALID",
      "PARAGRAPH_STYLE_NAME_INVALID",
      "PARAGRAPH_STYLE_MARKS_INVALID",
      "PARAGRAPH_STYLE_INVALID",
      "TABLE_LINE_STYLE_INVALID",
      "TABLE_NOTE_INVALID",
      "FORMULA_MACROS_INVALID",
      "FORMULA_MACRO_NAME_INVALID",
      "FORMULA_MACRO_ARGS_INVALID",
      "FORMULA_MACRO_BODY_INVALID",
      "IMAGE_GROUP_INVALID",
      "HEADING_APPENDIX_INVALID",
      "TABLE_CELL_FORMULAS_INVALID",
      "CODE_HIGHLIGHT_INVALID",
      "CODE_ORIGIN_INVALID",
      "CODE_ROLE_INVALID",
      "IMAGE_USAGE_RIGHT_INVALID",
      "IMAGE_LICENSE_INVALID",
      "MUSIC_NOTATION_INVALID",
      "MUSIC_SOURCE_INVALID",
      "MUSIC_CAPTION_INVALID",
      "FIELD_KIND_INVALID",
      "TABLE_DECIMAL_COLUMNS_INVALID",
      "CROSS_REFERENCE_FORM_INVALID",
      "BOX_TITLE_INVALID",
      "BOX_NUMBERING_INVALID",
      "LAYOUT_TAB_STOPS_INVALID",
      "HEADING_UNNUMBERED_INVALID",
      "BIBLIOGRAPHY_GROUPS_INVALID",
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

describe("the marker and the start of a list (§2.16, §2.17)", () => {
  const item = (type: string, fields: object) => ({ type, id: P, ...fields, children: [] });
  const STYLES: Record<string, readonly string[]> = LIST_STYLES;

  it("accepts every style of the item's own type and a start 1 to 32767, kept as written", () => {
    for (const [type, styles] of Object.entries(STYLES)) {
      for (const listStyle of styles) accepts(doc(item(type, { listStyle })));
    }
    for (const start of [1, 7, 32767]) accepts(doc(item("orderedItem", { start, level: 8 })));
    accepts(doc(item("orderedItem", { listStyle: "upperRomanDot", start: 4 })));
  });

  it("refuses a style of the other type and any other value", () => {
    for (const [type, foreign] of [
      ["bulletItem", LIST_STYLES.orderedItem],
      ["orderedItem", LIST_STYLES.bulletItem],
    ] as const) {
      for (const listStyle of [...foreign, "", "DISC", "decimal", null, 1, ["disc"], {}]) {
        expect(errorsOf(doc(item(type, { listStyle })))).toEqual([
          ["$.nodes[0].listStyle", "LIST_STYLE_INVALID"],
        ]);
      }
    }
    for (const start of [0, -0, -1, 32768, 1.5, "1", null, true, Number.NaN, 2 ** 53]) {
      expect(errorsOf(doc(item("orderedItem", { start })))).toEqual([
        ["$.nodes[0].start", "LIST_START_INVALID"],
      ]);
    }
  });

  it("is unknown on any other block, on a bullet (start) and in v4", () => {
    const unknown = (field: string) => [[`$.nodes[0].${field}`, "UNKNOWN_FIELD"]];
    expect(errorsOf(doc(item("bulletItem", { start: 1 })))).toEqual(unknown("start"));
    for (const type of ["paragraph", "quote", "codeBlock"]) {
      expect(errorsOf(doc(item(type, { listStyle: "disc" })))).toEqual(unknown("listStyle"));
      expect(errorsOf(doc(item(type, { start: 1 })))).toEqual(unknown("start"));
    }
    for (const fields of [{ listStyle: "decimalDot" }, { start: 1 }]) {
      const old = validateDocumentV4({ ...doc(item("orderedItem", fields)), schemaVersion: 4 });
      expect(old.ok ? [] : old.errors.map(({ path, code }) => [path, code])).toEqual(
        unknown(Object.keys(fields)[0]!),
      );
    }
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

// ED-POB-64-SRV: four optional fields of the table and the image.
const HASH = "0123456789abcdef".repeat(4);
const image = (fields: object = {}) => ({
  type: "image",
  id: P,
  widthPercent: 60,
  align: "left",
  landscape: false,
  ...fields,
});
const table = (columns: number, fields: object = {}) => ({
  type: "table",
  id: Q,
  rows: [Array.from({ length: columns }, (_, i) => `Stupac ${i + 1}`)],
  header: false,
  stripes: false,
  landscape: false,
  ...fields,
});
const chart = { kind: "bar", tableId: Q, tableSha256: HASH };

describe("image alt (§2.4)", () => {
  it("accepts tidy text up to 500 code points, beside the title and without an attachment", () => {
    for (const alt of ["G", "Graf prihoda po godinama", "č".repeat(500), "\u{1F600}".repeat(500)]) {
      accepts(doc(image({ alt })));
    }
    accepts(doc(image({ alt: "Graf", title: "Prihodi", source: "izrada autora" })));
  });

  it("refuses any other value with IMAGE_ALT_INVALID", () => {
    const long = "\u{1F600}".repeat(501);
    for (const alt of [
      "",
      " Graf",
      "Graf ",
      "a\nb",
      "a\u200bb",
      "\ud800",
      long,
      null,
      3,
      true,
      [],
    ]) {
      expect(errorsOf(doc(image({ alt })))).toEqual([["$.nodes[0].alt", "IMAGE_ALT_INVALID"]]);
    }
  });
});

describe("table columnWidths (§2.5)", () => {
  it("accepts one integer per column that add up to 100 a column, equal widths as written", () => {
    accepts(doc(table(3, { columnWidths: [40, 180, 80] })));
    accepts(doc(table(3, { columnWidths: [10, 10, 280] })));
    accepts(doc(table(3, { columnWidths: [100, 100, 100] })));
    accepts(doc(table(1, { columnWidths: [100] })));
    accepts(doc(table(3000, { columnWidths: Array<number>(3000).fill(100) })));
  });

  it("refuses any other value with TABLE_COLUMN_WIDTHS_INVALID", () => {
    const sparse = [150, 150, 0];
    delete sparse[2];
    const wrong: unknown[] = [
      [],
      [150, 150],
      [75, 75, 75, 75],
      [100, 100, 99],
      [100, 100, 101],
      [9, 191, 100],
      [0, 200, 100],
      [-100, 300, 100],
      [99.5, 100.5, 100],
      ["100", 100, 100],
      [null, 200, 100],
      [[100], 100, 100],
      [Number.NaN, 200, 100],
      [2 ** 53, 100, 100],
      sparse,
      300,
      "100,100,100",
      null,
      { 0: 100, 1: 100, 2: 100, length: 3 },
    ];
    for (const columnWidths of wrong) {
      expect(errorsOf(doc(table(3, { columnWidths })))).toEqual([
        ["$.nodes[0].columnWidths", "TABLE_COLUMN_WIDTHS_INVALID"],
      ]);
    }
  });

  it("is not judged against rows that are themselves invalid", () => {
    expect(errorsOf(doc(table(3, { rows: [], columnWidths: [1] })))).toEqual([
      ["$.nodes[0].rows", "TABLE_ROWS_INVALID"],
    ]);
  });
});

describe("image wrap (§2.6)", () => {
  it("accepts true on an image to the left or right, whatever its width", () => {
    for (const align of ["left", "right"]) {
      for (const widthPercent of [20, 70, 100]) {
        accepts(doc(image({ align, widthPercent, wrap: true })));
      }
    }
  });

  it("refuses any other value, a centred image and one on a landscape page", () => {
    const wrong = [
      ...[false, null, "left", "true", 1, {}].map((wrap) => image({ wrap })),
      image({ align: "center", wrap: true }),
      image({ landscape: true, wrap: true }),
    ];
    for (const node of wrong) {
      expect(errorsOf(doc(node))).toEqual([["$.nodes[0].wrap", "IMAGE_WRAP_INVALID"]]);
    }
  });
});

describe("image chartSource (§2.7)", () => {
  it("accepts each kind, a table the document does not hold and one changed since", () => {
    accepts(doc(table(2), image({ chartSource: chart })));
    for (const kind of ["line", "scatter", "pie"]) {
      accepts(doc(image({ chartSource: { ...chart, kind } })));
    }
    accepts(doc(image({ align: "right", alt: "Graf", wrap: true, chartSource: chart })));
  });

  it("refuses any other value with IMAGE_CHART_SOURCE_INVALID", () => {
    const { kind, tableId, tableSha256 } = chart;
    const wrong: unknown[] = [
      null,
      "bar",
      [],
      {},
      { tableId, tableSha256 },
      { kind, tableSha256 },
      { kind, tableId },
      { ...chart, kind: "area" },
      { ...chart, kind: "BAR" },
      { ...chart, tableId: "tablica-1" },
      { ...chart, tableId: "ABCDEFAB-2222-4222-8222-222222222222" },
      { ...chart, tableId: null },
      { ...chart, tableSha256: HASH.toUpperCase() },
      { ...chart, tableSha256: HASH.slice(1) },
      { ...chart, tableSha256: `${HASH}\n` },
      { ...chart, tableSha256: 1 },
    ];
    for (const chartSource of wrong) {
      expect(errorsOf(doc(image({ chartSource })))).toEqual([
        ["$.nodes[0].chartSource", "IMAGE_CHART_SOURCE_INVALID"],
      ]);
    }
    expect(errorsOf(doc(image({ chartSource: { ...chart, rows: [] } })))).toEqual([
      ["$.nodes[0].chartSource.rows", "UNKNOWN_FIELD"],
    ]);
  });
});

describe("the look of a table (§2.8 to §2.11)", () => {
  const two = { rows: [["Grad"], ["Osijek"]] };
  const refuses = (node: object, field: string, code: string) =>
    expect(errorsOf(doc(node))).toEqual([[`$.nodes[0].${field}`, code]]);

  it("accepts a narrower table, its place, the least row heights and the column alignments", () => {
    accepts(doc(table(3, { widthPercent: 20 })));
    accepts(doc(table(3, { widthPercent: 99, align: "right" })));
    accepts(doc(table(1, { ...two, rowHeights: [0, 400] })));
    accepts(doc(table(3, { decimalColumns: [0, 2] })));
    for (const decimalColumns of [[], [2, 0], [1, 1], [3], [-1], [0.5], ["0"], null]) {
      refuses(table(3, { decimalColumns }), "decimalColumns", "TABLE_DECIMAL_COLUMNS_INVALID");
    }
    accepts(doc(table(3, { columnAligns: ["left", "center", "right"] })));
  });

  it("refuses every other value, the default written out among them", () => {
    for (const widthPercent of [100, 19, 0, -20, 50.5, "50", null, [50], Number.NaN]) {
      refuses(table(1, { widthPercent }), "widthPercent", "TABLE_WIDTH_INVALID");
    }
    for (const align of ["left", "justify", "", null, 1]) {
      refuses(table(1, { align, widthPercent: 50 }), "align", "TABLE_ALIGN_INVALID");
    }
    refuses(table(1, { align: "center" }), "align", "TABLE_ALIGN_INVALID");
    const sparse = [1, 1];
    delete sparse[1];
    for (const rowHeights of [
      [0, 0],
      [1],
      [1, 1, 1],
      [-1, 1],
      [-0, 1],
      [401, 1],
      [1.5, 1],
      sparse,
      1,
      null,
    ]) {
      refuses(table(1, { ...two, rowHeights }), "rowHeights", "TABLE_ROW_HEIGHTS_INVALID");
    }
    for (const columnAligns of [
      ["left", "left"],
      ["right"],
      ["right", "justify"],
      ["right", null],
      "right",
      null,
    ]) {
      refuses(table(2, { columnAligns }), "columnAligns", "TABLE_COLUMN_ALIGNS_INVALID");
    }
  });

  it("keeps every column at 5 % of the text, both widths taken together", () => {
    accepts(doc(table(10, { widthPercent: 50 })));
    refuses(table(10, { widthPercent: 49 }), "widthPercent", "TABLE_WIDTH_INVALID");
    accepts(doc(table(2, { widthPercent: 50, columnWidths: [20, 180] })));
    refuses(
      table(2, { widthPercent: 49, columnWidths: [20, 180] }),
      "widthPercent",
      "TABLE_WIDTH_INVALID",
    );
    // As wide as the text, only the bound of the column widths themselves holds.
    accepts(doc(table(2, { columnWidths: [10, 190] })));
  });

  /** A row or column added, removed or moved: its member goes with it in the same change, merged cells or not. */
  it.each([
    [
      "a row added",
      {
        rows: [
          ["a", "b"],
          ["", ""],
          ["c", "d"],
        ],
        rowHeights: [24, 0, 40],
      },
    ],
    ["a row removed", { rows: [["c", "d"]], rowHeights: [40] }],
    [
      "rows moved",
      {
        rows: [
          ["c", "d"],
          ["a", "b"],
        ],
        rowHeights: [40, 24],
      },
    ],
    [
      "a column added",
      {
        rows: [
          ["a", "", "b"],
          ["c", "", "d"],
        ],
        columnAligns: ["left", "left", "right"],
      },
    ],
    ["a column removed", { rows: [["b"], ["d"]], columnAligns: ["right"] }],
    [
      "columns moved",
      {
        rows: [
          ["b", "a"],
          ["d", "c"],
        ],
        columnAligns: ["right", "left"],
      },
    ],
    [
      "a merged area",
      {
        rows: [
          ["a", ""],
          ["", ""],
        ],
        merges: [{ row: 0, column: 0, rowSpan: 2, columnSpan: 2 }],
        rowHeights: [24, 40],
        columnAligns: ["right", "left"],
      },
    ],
  ])("takes %s with its member, and refuses it without", (_name, look) => {
    accepts(doc(table(2, look)));
    for (const [field, code] of [
      ["rowHeights", "TABLE_ROW_HEIGHTS_INVALID"],
      ["columnAligns", "TABLE_COLUMN_ALIGNS_INVALID"],
    ] as const) {
      const members = (look as Record<string, unknown[] | undefined>)[field];
      if (members) refuses(table(2, { ...look, [field]: [...members, members[0]] }), field, code);
    }
  });

  it("is not judged against rows that are themselves invalid", () => {
    const look = {
      widthPercent: 1,
      align: "x",
      rowHeights: 1,
      columnAligns: 1,
      verticalAlign: 1,
      cellAligns: 1,
    };
    expect(errorsOf(doc(table(3, { rows: [], ...look })))).toEqual([
      ["$.nodes[0].rows", "TABLE_ROWS_INVALID"],
    ]);
  });
});

describe("where the text of a cell stands (§2.14, §2.15)", () => {
  const cells = (...cellAligns: unknown[]) => ({ cellAligns });
  const refuses = (node: object, field: string, code: string) =>
    expect(errorsOf(doc(node))).toEqual([[`$.nodes[0].${field}`, code]]);
  const refusesCell = (look: object, at = 0) =>
    refuses(table(2, { ...TWO, ...look }), `cellAligns[${at}]`, "TABLE_CELL_ALIGNS_INVALID");
  const TWO = {
    rows: [
      ["a", "b"],
      ["c", "d"],
    ],
  };

  it("takes the whole table and single cells, also one that says what its column or table says", () => {
    for (const verticalAlign of ["center", "bottom"]) accepts(doc(table(2, { verticalAlign })));
    accepts(doc(table(2, { ...TWO, ...cells({ row: 0, column: 1, horizontal: "center" }) })));
    accepts(
      doc(
        table(2, {
          ...TWO,
          columnAligns: ["left", "right"],
          verticalAlign: "center",
          ...cells(
            { row: 0, column: 0, horizontal: "left", vertical: "center" },
            { row: 0, column: 1, horizontal: "right" },
            { row: 1, column: 0, vertical: "top" },
          ),
        }),
      ),
    );
  });

  it("keeps a cell's own alignment when its column or the whole table changes", () => {
    const own = cells({ row: 1, column: 1, horizontal: "right", vertical: "center" });
    for (const look of [
      { columnAligns: ["left", "right"], verticalAlign: "center" },
      { columnAligns: ["left", "center"], verticalAlign: "bottom" },
      {},
    ]) {
      accepts(doc(table(2, { ...TWO, ...look, ...own })));
    }
  });

  it("refuses every other value of the table, the default written out among them", () => {
    for (const verticalAlign of ["top", "middle", "", null, 1, ["center"]]) {
      refuses(table(2, { verticalAlign }), "verticalAlign", "TABLE_VERTICAL_ALIGN_INVALID");
    }
  });

  it("refuses a list that is no list, or holds nothing", () => {
    for (const cellAligns of [[], null, "center", {}, 1]) {
      refuses(table(2, { cellAligns }), "cellAligns", "TABLE_CELL_ALIGNS_INVALID");
    }
  });

  it("refuses a cell outside the table, without an alignment, or with a wrong one", () => {
    for (const wrong of [
      { row: 2, column: 0, horizontal: "right" },
      { row: 0, column: 2, horizontal: "right" },
      { row: -1, column: 0, horizontal: "right" },
      { row: 0.5, column: 0, horizontal: "right" },
      { row: "0", column: 0, horizontal: "right" },
      { column: 0, horizontal: "right" },
      { row: 0, column: 0 },
      { row: 0, column: 0, horizontal: "justify" },
      { row: 0, column: 0, horizontal: null },
      { row: 0, column: 0, horizontal: "right", vertical: null },
      { row: 0, column: 0, vertical: "middle" },
      null,
      "0,0",
    ]) {
      refusesCell(cells(wrong));
    }
    const unknown = { row: 0, column: 0, horizontal: "right", color: "#FFFFFF" };
    expect(errorsOf(doc(table(2, { ...TWO, ...cells(unknown) })))).toEqual([
      ["$.nodes[0].cellAligns[0].color", "UNKNOWN_FIELD"],
    ]);
  });

  it("refuses the same cell twice and cells out of order", () => {
    const cell = (row: number, column: number) => ({ row, column, vertical: "center" });
    refusesCell(cells(cell(0, 1), cell(0, 1)), 1);
    refusesCell(cells(cell(0, 1), cell(0, 0)), 1);
    refusesCell(cells(cell(1, 0), cell(0, 1)), 1);
  });

  it("takes the first cell of a merge and refuses one the merge covers", () => {
    const merges = [{ row: 0, column: 0, rowSpan: 1, columnSpan: 2 }];
    const rows = [
      ["a", ""],
      ["c", "d"],
    ];
    accepts(doc(table(2, { rows, merges, ...cells({ row: 0, column: 0, vertical: "center" }) })));
    refusesCell({ rows, merges, ...cells({ row: 0, column: 1, vertical: "center" }) });
  });

  it("takes the largest table with an alignment on every cell", () => {
    const rows = Array.from({ length: 60 }, () => Array.from({ length: 50 }, () => "1"));
    const cellAligns = rows.flatMap((row, r) =>
      row.map((_, c) => ({ row: r, column: c, horizontal: "right", vertical: "bottom" })),
    );
    accepts(doc(table(50, { rows, cellAligns })));
  });
});

describe("the lines and the note of a table (§2.25, §2.26)", () => {
  const refuses = (look: object, field: string, code: string) =>
    expect(errorsOf(doc(table(1, look)))).toEqual([[`$.nodes[0].${field}`, code]]);

  it("takes the other ways to draw the lines, and never the full lines written out", () => {
    for (const lineStyle of ["noVertical", "none", "outer", "three"]) {
      accepts(doc(table(1, { lineStyle })));
    }
    for (const lineStyle of ["all", "grid", "dashed", "novertical", "", null, 1, ["noVertical"]]) {
      refuses({ lineStyle }, "lineStyle", "TABLE_LINE_STYLE_INVALID");
    }
  });

  it("takes a note of one line, up to 1000 code points", () => {
    for (const note of ["*", "* p < 0,05", "\u{1F600}".repeat(1000)]) {
      accepts(doc(table(1, { note })));
    }
    for (const note of ["", " ", " a", "a ", "a\nb", "a\tb", "a".repeat(1001), null, 1, ["a"]]) {
      refuses({ note }, "note", "TABLE_NOTE_INVALID");
    }
  });

  it("judges both beside rows that are themselves invalid", () => {
    expect(errorsOf(doc(table(1, { rows: [], lineStyle: "all", note: "" }))).sort()).toEqual([
      ["$.nodes[0].lineStyle", "TABLE_LINE_STYLE_INVALID"],
      ["$.nodes[0].note", "TABLE_NOTE_INVALID"],
      ["$.nodes[0].rows", "TABLE_ROWS_INVALID"],
    ]);
  });
});

describe("the optional fields together (§2.4 to §2.11, §2.14, §2.15, §2.25, §2.26)", () => {
  const ADDED: [object, string][] = [
    [image({ alt: "Graf" }), "alt"],
    [table(1, { columnWidths: [100] }), "columnWidths"],
    [table(1, { widthPercent: 50 }), "widthPercent"],
    [table(1, { rowHeights: [24] }), "rowHeights"],
    [table(1, { columnAligns: ["right"] }), "columnAligns"],
    [table(1, { verticalAlign: "center" }), "verticalAlign"],
    [table(1, { cellAligns: [{ row: 0, column: 0, vertical: "center" }] }), "cellAligns"],
    [table(1, { lineStyle: "noVertical" }), "lineStyle"],
    [table(1, { note: "Podaci su izmišljeni." }), "note"],
    [image({ wrap: true }), "wrap"],
    [image({ chartSource: chart }), "chartSource"],
  ];

  it("reports each bad field of one image", () => {
    const bad = image({ align: "center", alt: "", wrap: true, chartSource: 1 });
    expect(errorsOf(doc(bad))).toEqual([
      ["$.nodes[0].alt", "IMAGE_ALT_INVALID"],
      ["$.nodes[0].wrap", "IMAGE_WRAP_INVALID"],
      ["$.nodes[0].chartSource", "IMAGE_CHART_SOURCE_INVALID"],
    ]);
  });

  it("are fields of their own block only", () => {
    for (const [value, field] of [
      [table(1, { alt: "Graf" }), "alt"],
      [table(1, { wrap: true }), "wrap"],
      [table(1, { chartSource: chart }), "chartSource"],
      [image({ columnWidths: [100] }), "columnWidths"],
      [paragraph({ alt: "Graf" }), "alt"],
    ] as const) {
      expect(errorsOf(doc(value))).toEqual([[`$.nodes[0].${field}`, "UNKNOWN_FIELD"]]);
    }
  });

  it("are unknown in v4, valid or not, and v4 gives no other error for them", () => {
    for (const [node, field] of ADDED) {
      for (const own of [node, { ...node, [field]: null }]) {
        expect(errorsOf({ ...doc(own), schemaVersion: 4 }, validateDocumentV4)).toEqual([
          [`$.nodes[0].${field}`, "UNKNOWN_FIELD"],
        ]);
      }
    }
  });

  it("stay as written through normalization, and tell two documents apart", () => {
    for (const [node, field] of ADDED) {
      const value = doc(node) as unknown as CanonicalDocumentV5;
      expect(normalizeDocument(value)).toEqual(value);
      const plain = structuredClone(value);
      delete (plain.nodes[0] as unknown as Record<string, unknown>)[field];
      expect(documentsEqual(value, structuredClone(value))).toBe(true);
      expect(documentsEqual(value, plain)).toBe(false);
      expect(contentEqual(value, plain)).toBe(false);
      expect(documentWordCount(value)).toBe(0);
    }
  });

  it("are copied, never shared with the input", () => {
    const input = doc(image({ chartSource: { ...chart } }), table(1, { columnWidths: [100] }));
    const outcome = validateDocumentV5(input);
    if (!outcome.ok) throw new Error("refused");
    const [first, second] = outcome.doc.nodes as unknown as Record<string, unknown>[];
    expect(first!.chartSource).not.toBe((input.nodes[0] as { chartSource: object }).chartSource);
    expect(second!.columnWidths).not.toBe(
      (input.nodes[1] as { columnWidths: object }).columnWidths,
    );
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

describe("sources of v5 (§2.12)", () => {
  const S = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  const person = { kind: "person", family: "Autor", given: "Ana" };
  const withSource = (source: object, schemaVersion = 5) => ({
    ...doc(paragraph()),
    schemaVersion,
    sources: [{ id: S, title: "Naslov", ...source }],
  });
  const FULL = {
    book: { place: "Zagreb", publisher: "Primjer" },
    article: { journal: "Časopis" },
    chapter: { editors: [person], bookTitle: "Zbornik", place: "Zagreb", publisher: "Primjer" },
    web: { url: "https://primjer.invalid/a", accessed: "2026-01-02" },
  } as const;
  const common = { authors: [person], year: 2020 };
  const without = (source: object, field: string) =>
    Object.fromEntries(Object.entries(source).filter(([name]) => name !== field));
  const bad = (source: object) => errorsOf(withSource({ type: "book", ...source }));

  it.each(Object.entries(FULL))(
    "%s: any field of its type may be absent, and v4 asks for all",
    (type, own) => {
      const full: Record<string, unknown> = { type, ...common, ...own };
      accepts(withSource(full));
      expect(missingSourceFields({ ...full, type: type as "book", title: "Naslov" })).toEqual([]);
      for (const field of Object.keys(full).filter((name) => name !== "type")) {
        const rest = without(full, field);
        accepts(withSource(rest));
        const source = { ...rest, type: type as "book", title: "Naslov" };
        expect(missingSourceFields(source)).toEqual([field]);
        expect(errorsOf(withSource(rest, 4), validateDocumentV4)).toEqual([
          [`$.sources[0].${field}`, "SOURCE_FIELD_MISSING"],
        ]);
      }
    },
  );

  it("title, id and type stay required, and an empty value is never a missing one", () => {
    for (const field of ["id", "type", "title"]) {
      const rest = without({ id: S, type: "book", title: "Naslov" }, field);
      expect(errorsOf({ ...doc(paragraph()), sources: [rest] })).toEqual([
        [`$.sources[0].${field}`, "SOURCE_FIELD_MISSING"],
      ]);
    }
    expect(bad({ title: "" })).toEqual([["$.sources[0].title", "SOURCE_FIELD_INVALID"]]);
    expect(bad({ place: "" })).toEqual([["$.sources[0].place", "SOURCE_FIELD_INVALID"]]);
    expect(bad({ authors: [] })).toEqual([["$.sources[0].authors", "AUTHORS_INVALID"]]);
  });

  it("the new fields: at their bounds, past them, and unknown in v4", () => {
    const good = {
      accessed: "2024-02-29",
      doi: `10.1234/${"a".repeat(292)}`,
      edition: "č".repeat(100),
      isbn: "080442957X",
      pages: "1-9",
      series: "\u{1F600}".repeat(300),
      translator: Array.from({ length: 20 }, () => person),
    };
    const wrong: Record<string, [unknown[], string]> = {
      accessed: [["2023-02-29", "", null], "SOURCE_ACCESSED_INVALID"],
      doi: [
        [`${good.doi}a`, "10.1234/A", "doi:10.1234/a", "10.1234/č", "", null],
        "SOURCE_DOI_INVALID",
      ],
      edition: [["a".repeat(101), " a", "", 2, null], "SOURCE_FIELD_INVALID"],
      isbn: [
        ["0804429570", "080442957x", "978-0000000002", "", 9780000000002],
        "SOURCE_ISBN_INVALID",
      ],
      pages: [["a".repeat(51), ""], "SOURCE_FIELD_INVALID"],
      series: [["a".repeat(301), ""], "SOURCE_FIELD_INVALID"],
      translator: [[[], [...good.translator, person], "Ana", null], "SOURCE_TRANSLATOR_INVALID"],
    };
    for (const type of Object.keys(FULL)) accepts(withSource({ type, ...good }));
    for (const [field, value] of Object.entries(good)) {
      const book = { type: "book", ...common, ...FULL.book, [field]: value };
      expect(errorsOf(withSource(book, 4), validateDocumentV4)).toEqual([
        [`$.sources[0].${field}`, "UNKNOWN_FIELD"],
      ]);
      const [values, code] = wrong[field]!;
      for (const value of values) {
        expect(bad({ [field]: value }), field).toEqual([[`$.sources[0].${field}`, code]]);
      }
    }
  });

  it("a field of another type is unknown, and the mark is never stored", () => {
    expect(bad({ url: FULL.web.url })).toEqual([["$.sources[0].url", "UNKNOWN_FIELD"]]);
    expect(bad({ journal: "Časopis" })).toEqual([["$.sources[0].journal", "UNKNOWN_FIELD"]]);
    expect(bad({ incomplete: true })).toEqual([["$.sources[0].incomplete", "UNKNOWN_FIELD"]]);
  });
});

describe("the source types only v5 has (§2.12.1)", () => {
  const S = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  const person = { kind: "person", family: "Autor", given: "Ana" };
  const withSource = (source: object, schemaVersion = 5) => ({
    ...doc(paragraph()),
    schemaVersion,
    sources: [{ id: S, title: "Naslov", ...source }],
  });
  /** What a source of the type lacks when it has only its title; the contract, written out. */
  const ASKED: Record<(typeof ADDED_SOURCE_TYPES)[number], string[]> = {
    thesis: ["authors", "year", "institution"],
    legislation: ["gazette"],
    caseLaw: ["court", "caseNumber", "decisionDate"],
    archival: [],
    standard: ["standardNumber"],
    patent: [],
    dataset: [],
    software: [],
    interview: [],
    artwork: [],
    audiovisual: [],
  };

  it.each(ADDED_SOURCE_TYPES)("%s: only the title is required, and v2 to v4 refuse it", (type) => {
    const bare = { id: S, type, title: "Naslov" };
    accepts(withSource(bare));
    expect(missingSourceFields(bare)).toEqual(ASKED[type]);
    expect(completeSourceFields(type).filter((field) => field !== "title")).toEqual(ASKED[type]);
    accepts(
      withSource({
        type,
        authors: [person],
        year: 2020,
        pages: "1-9",
        accessed: "2026-01-02",
        doi: "10.1234/a",
        isbn: "080442957X",
        edition: "2.",
        series: "Niz",
        translator: [person],
        url: "https://primjer.invalid/a",
      }),
    );
    for (const version of [2, 3, 4]) {
      const old = withSource({ ...bare, authors: [person], year: 2020 }, version);
      expect(errorsOf(old, validateVersionedDocument)).toEqual([
        ["$.sources[0].type", "SOURCE_TYPE_INVALID"],
      ]);
    }
    expect(errorsOf(withSource({ ...bare, url: "ftp://primjer.invalid/a" }))).toEqual([
      ["$.sources[0].url", "SOURCE_URL_INVALID"],
    ]);
  });

  it.each<[string, string, number]>([
    ["thesis", "institution", 300],
    ["legislation", "gazette", 300],
    ["legislation", "gazetteIssue", 100],
    ["caseLaw", "court", 300],
    ["caseLaw", "caseNumber", 100],
    ["archival", "archive", 300],
    ["archival", "collection", 300],
    ["archival", "signature", 100],
    ["standard", "standardNumber", 100],
    ["patent", "patentNumber", 100],
    ["patent", "office", 300],
    ["dataset", "repository", 300],
    ["dataset", "version", 100],
    ["software", "version", 100],
    ["artwork", "medium", 200],
    ["artwork", "holder", 300],
    ["audiovisual", "medium", 200],
    ["audiovisual", "duration", 100],
  ])("%s.%s: text up to %i code points, of no other type", (type, field, max) => {
    accepts(withSource({ type, [field]: "\u{1F600}".repeat(max) }));
    for (const value of ["a".repeat(max + 1), "", " a", 1, null]) {
      expect(errorsOf(withSource({ type, [field]: value }))).toEqual([
        [`$.sources[0].${field}`, "SOURCE_FIELD_INVALID"],
      ]);
    }
    expect(errorsOf(withSource({ type: "book", [field]: "a" }))).toEqual([
      [`$.sources[0].${field}`, "UNKNOWN_FIELD"],
    ]);
  });

  it.each<[string, string, readonly unknown[], readonly unknown[], string]>([
    [
      "thesis",
      "thesisKind",
      ["undergraduate", "graduate", "specialist", "doctoral"],
      ["Graduate", "", null, 1],
      "SOURCE_FIELD_INVALID",
    ],
    [
      "legislation",
      "celex",
      ["32016R0679", "12012E/TXT", "02016R0679-20160504", "62014CJ0362"],
      ["2016/679", "32016r0679", "", null],
      "SOURCE_FIELD_INVALID",
    ],
    [
      "legislation",
      "eli",
      ["/eli/primjer/2020/1", "https://primjer.invalid/eli/2020/1"],
      ["eli/2020/1", "/eli/", "https://primjer.invalid/2020", "/eli/a b", "", null],
      "SOURCE_FIELD_INVALID",
    ],
    [
      "caseLaw",
      "ecli",
      ["ECLI:HR:PRIM:2020:1", "ECLI:EU:C:2020:1.A"],
      ["HR:PRIM:2020:1", "ecli:hr:prim:2020:1", "ECLI:HR:PRIM:20:1", "", null],
      "SOURCE_FIELD_INVALID",
    ],
    [
      "caseLaw",
      "decisionDate",
      ["2024-02-29"],
      ["2023-02-29", "2024-2-9", "", null],
      "SOURCE_DATE_INVALID",
    ],
    ["interview", "interviewDate", ["2024-02-29"], ["29. 2. 2024.", null], "SOURCE_DATE_INVALID"],
    [
      "interview",
      "interviewer",
      [[person], Array.from({ length: 20 }, () => person)],
      [[], Array.from({ length: 21 }, () => person), "Ana", null],
      "SOURCE_INTERVIEWER_INVALID",
    ],
  ])("%s.%s has a form of its own", (type, field, good, wrong, code) => {
    for (const value of good) accepts(withSource({ type, [field]: value }));
    for (const value of wrong) {
      expect(errorsOf(withSource({ type, [field]: value })), String(value)).toEqual([
        [`$.sources[0].${field}`, code],
      ]);
    }
  });

  it("every one is written into a work, without the fields still closed", () => {
    for (const type of SOURCE_TYPES_V5) {
      expect(isWrittenSourceType(type)).toBe(true);
      expect(holdsOnlyWrittenSources({ schemaVersion: 5, sources: [{ type }] })).toBe(true);
      for (const field of SOURCE_FIELDS_NOT_WRITTEN) {
        const source = { type, [field]: "https://arhiva.invalid/a" };
        expect(holdsOnlyWrittenSources({ schemaVersion: 5, sources: [source] })).toBe(false);
      }
    }
    expect(holdsOnlyWrittenSources({ schemaVersion: 1 })).toBe(true);
  });
});

describe("a citation of several sources (§2.13)", () => {
  const S1 = "cccccccc-cccc-4ccc-8ccc-000000000001";
  const S2 = "cccccccc-cccc-4ccc-8ccc-000000000002";
  const cite = (fields: object = {}) => ({ type: "citation", sourceId: S1, ...fields });
  const citing = (fields: object) => doc(paragraph({}, cite(fields)));
  const AT = "$.nodes[0].children[0]";
  const every = {
    locator: "2",
    locatorKind: "chapter",
    prefix: "usp.",
    purpose: "support",
    suffix: "bilj. 3",
    suppressAuthor: true,
    via: "Alfa",
  };

  it("accepts every field, on the first source and on the others, in a note too", () => {
    for (const locatorKind of ["page", "chapter", "article", "paragraph", "point"])
      accepts(citing({ locator: "2", locatorKind }));
    for (const purpose of ["method", "data", "support", "dispute", "background"])
      accepts(citing({ purpose, also: [{ sourceId: S2, purpose }] }));
    const whole = {
      ...every,
      also: [{ sourceId: S2, ...every }, { sourceId: S1 }, { sourceId: S2 }],
    };
    accepts(citing(whole));
    accepts(citing({ prefix: "č".repeat(200), suffix: "\u{1F600}".repeat(200) }));
    accepts(citing({ also: Array.from({ length: 19 }, () => ({ sourceId: S2 })) }));
    accepts(
      doc(paragraph({}, { type: "footnote", text: "Vidi", content: [text("Vidi "), cite(whole)] })),
    );
  });

  it.each<[string, readonly unknown[], string]>([
    [
      "prefix",
      ["", " a", "a ", "a\nb", "\u00a0a", "a".repeat(201), 1, null],
      "CITATION_PREFIX_INVALID",
    ],
    [
      "suffix",
      ["", " a", "a ", "a\nb", "a\u2028", "a".repeat(201), [], null],
      "CITATION_SUFFIX_INVALID",
    ],
    ["suppressAuthor", [false, null, 1, "true"], "CITATION_SUPPRESS_AUTHOR_INVALID"],
    ["locatorKind", ["", "PAGE", "stranica", null, 1, ["page"]], "CITATION_LOCATOR_KIND_INVALID"],
    ["purpose", ["", "Method", "metoda", null, 1, ["data"]], "CITATION_PURPOSE_INVALID"],
    [
      "also",
      [[], {}, null, "x", Array.from({ length: 20 }, () => ({ sourceId: S2 }))],
      "CITATION_ALSO_INVALID",
    ],
  ])("refuses a wrong %s, of the first source and of another", (field, values, code) => {
    for (const value of values) {
      expect(errorsOf(citing({ locator: "2", [field]: value }))).toEqual([
        [`${AT}.${field}`, code],
      ]);
      if (field === "also") continue;
      const also = [{ sourceId: S2 }, { sourceId: S2, locator: "2", [field]: value }];
      expect(errorsOf(citing({ also }))).toEqual([[`${AT}.also[1].${field}`, code]]);
    }
  });

  it("a kind needs a locator that starts and ends with a sign", () => {
    for (const fields of [{}, { locator: " 2" }, { locator: "2 " }, { locator: " " }]) {
      expect(errorsOf(citing({ ...fields, locatorKind: "article" }))).toEqual([
        [`${AT}.locatorKind`, "CITATION_LOCATOR_KIND_INVALID"],
      ]);
      // Without a kind such a locator stays valid, as in v4.
      accepts(citing(fields));
    }
    // A locator that is itself wrong has its own code only.
    expect(errorsOf(citing({ locator: "", locatorKind: "page" }))).toEqual([
      [`${AT}.locator`, "CITATION_LOCATOR_INVALID"],
    ]);
  });

  it("another source is only a source: no type, question or further sources", () => {
    for (const [item, errors] of [
      [{ sourceId: S2, type: "citation" }, [["type", "UNKNOWN_FIELD"]]],
      [{ sourceId: S2, rq: A }, [["rq", "UNKNOWN_FIELD"]]],
      [{ sourceId: S2, also: [{ sourceId: S1 }] }, [["also", "UNKNOWN_FIELD"]]],
      [{ sourceId: S2, note: "a" }, [["note", "UNKNOWN_FIELD"]]],
      [{ locator: "2" }, [["sourceId", "CITATION_SOURCE_ID_INVALID"]]],
    ] as const) {
      expect(errorsOf(citing({ also: [item] }))).toEqual(
        errors.map(([field, code]) => [`${AT}.also[0].${field}`, code]),
      );
    }
    for (const item of [null, S2, [S2]])
      expect(errorsOf(citing({ also: [item] }))).toEqual([
        [`${AT}.also[0]`, "CITATION_ALSO_INVALID"],
      ]);
  });

  it("v2 to v4 know none of the fields", () => {
    for (const schemaVersion of [2, 3, 4]) {
      for (const [field, value] of Object.entries({ ...every, also: [{ sourceId: S2 }] })) {
        if (field === "locator" || field === "via") continue;
        const old = { ...citing({ locator: "2", [field]: value }), schemaVersion };
        expect(errorsOf(old, validateVersionedDocument)).toEqual([
          [`${AT}.${field}`, "UNKNOWN_FIELD"],
        ]);
      }
    }
  });

  it("the consumers keep the fields, and see that they differ", () => {
    const whole = citing({ ...every, also: [{ sourceId: S2, ...every }] }) as CanonicalDocumentV5;
    expect(normalizeDocument(whole)).toEqual(whole);
    expect(documentsEqual(whole, structuredClone(whole))).toBe(true);
    const plain = citing({ locator: "2", via: "Alfa" }) as CanonicalDocumentV5;
    expect(documentsEqual(whole, plain)).toBe(false);
    expect(contentEqual(whole, plain)).toBe(false);
    expect(documentWordCount(whole)).toBe(documentWordCount(plain));
  });
});

// ED-POB-113-SRV, ED-POB-114, ED-POB-116, ED-POB-118-SRV, ED-POB-119-SRV.
const LAYOUT_TYPES: [string, object][] = [
  ["paragraph", { type: "paragraph" }],
  ["heading", { type: "heading", level: 1 }],
  ["bulletItem", { type: "bulletItem" }],
  ["orderedItem", { type: "orderedItem" }],
  ["quote", { type: "quote" }],
];
const BORDER = { sides: ["top", "bottom"], style: "single", width: 4 };
const EVERY_LAYOUT = {
  border: { ...BORDER, color: "blue" },
  firstLineIndent: 709,
  keepTogether: true,
  keepWithNext: false,
  lineSpacing: 150,
  pageBreakBefore: true,
  shading: "grey",
  spaceAfter: 120,
  spaceBefore: 0,
  widowControl: false,
};

describe("the marks of colour, line, capitals and spacing (§3)", () => {
  const marked = (...marks: unknown[]) => doc(paragraph({}, text("Primjer", marks)));
  const M = "$.nodes[0].children[0].marks";

  it("accepts each colour, line, small capitals and spacing at its bounds", () => {
    for (const color of Object.keys(DOCUMENT_COLOR_HEX)) {
      accepts(marked({ type: "textColor", color }));
      accepts(marked({ type: "underlineStyle", style: "single", color }));
    }
    for (const style of ["double", "dotted", "dashed", "wavy"]) {
      accepts(marked({ type: "underlineStyle", style }));
      accepts(marked({ type: "underlineStyle", style, color: "red" }));
    }
    accepts(marked("smallCaps"));
    for (const twips of [-40, -1, 1, 200]) accepts(marked({ type: "letterSpacing", twips }));
  });

  it("accepts them with every other mark in the order of v5, and refuses another order", () => {
    const every = [
      "bold",
      "italic",
      { type: "underlineStyle", style: "wavy", color: "red" },
      "strike",
      "smallCaps",
      "sup",
      { type: "textColor", color: "blue" },
      { type: "letterSpacing", twips: 20 },
      { type: "highlight", color: "#f2d24b" },
    ];
    for (const [, block] of LAYOUT_TYPES) {
      accepts(doc({ ...block, id: P, children: [text("Primjer", every)] }));
    }
    expect(errorsOf(marked("smallCaps", "strike"))).toEqual([[M, "MARKS_UNSORTED"]]);
    expect(
      errorsOf(marked({ type: "letterSpacing", twips: 1 }, { type: "textColor", color: "red" })),
    ).toEqual([[M, "MARKS_UNSORTED"]]);
    expect(
      errorsOf(marked({ type: "textColor", color: "red" }, { type: "textColor", color: "blue" })),
    ).toEqual([[`${M}[1]`, "MARKS_DUPLICATE"]]);
  });

  it("keeps one line under the text, and one way to write the plain one", () => {
    expect(errorsOf(marked("underline", { type: "underlineStyle", style: "double" }))).toEqual([
      [M, "MARKS_EXCLUSIVE"],
    ]);
    expect(errorsOf(marked({ type: "underlineStyle", style: "single" }))).toEqual([
      [`${M}[0].style`, "MARK_ATTRIBUTE_INVALID"],
    ]);
  });

  it.each<[string, unknown, [string, string][]]>([
    ["a colour by its code", { type: "textColor", color: "#b31e14" }, [[".color", "A"]]],
    ["an unknown colour", { type: "textColor", color: "Red" }, [[".color", "A"]]],
    ["a name every object has", { type: "textColor", color: "toString" }, [[".color", "A"]]],
    ["no colour", { type: "textColor" }, [[".color", "A"]]],
    ["an unknown line", { type: "underlineStyle", style: "thick" }, [[".style", "A"]]],
    ["a line without a style", { type: "underlineStyle", color: "red" }, [[".style", "A"]]],
    [
      "a null line colour",
      { type: "underlineStyle", style: "double", color: null },
      [[".color", "A"]],
    ],
    ["spacing 0", { type: "letterSpacing", twips: 0 }, [[".twips", "A"]]],
    ["spacing -0", { type: "letterSpacing", twips: -0 }, [[".twips", "A"]]],
    ["spacing under the least", { type: "letterSpacing", twips: -41 }, [[".twips", "A"]]],
    ["spacing over the most", { type: "letterSpacing", twips: 201 }, [[".twips", "A"]]],
    ["spacing not whole", { type: "letterSpacing", twips: 1.5 }, [[".twips", "A"]]],
    ["spacing as text", { type: "letterSpacing", twips: "20" }, [[".twips", "A"]]],
    [
      "a stray attribute",
      { type: "letterSpacing", twips: 20, unit: "pt" },
      [[".unit", "UNKNOWN_FIELD"]],
    ],
    ["small capitals as an object", { type: "smallCaps" }, [["", "MARK_INVALID"]]],
    ["a colour as a word", "textColor", [["", "MARK_INVALID"]]],
  ])("refuses %s", (_name, mark, errors) => {
    expect(errorsOf(marked(mark))).toEqual(
      errors.map(([at, code]) => [`${M}[0]${at}`, code === "A" ? "MARK_ATTRIBUTE_INVALID" : code]),
    );
  });

  it("keeps them out of code and of a note, and unknown to v1 to v4", () => {
    const marks = ["smallCaps", { type: "textColor", color: "red" }];
    const code = { type: "codeBlock", id: P, children: [text("x", ["smallCaps"])] };
    expect(errorsOf(doc(code)).map(([, error]) => error)).toEqual(["CODE_CONTENT_INVALID"]);
    const note = {
      type: "footnote",
      text: "Izmišljeno.",
      content: [text("Izmišljeno.", ["smallCaps"])],
    };
    expect(errorsOf(doc(paragraph({}, note))).map(([, error]) => error)).toEqual([
      "FOOTNOTE_CONTENT_INVALID",
    ]);
    expect(errorsOf({ ...marked(...marks), schemaVersion: 4 }, validateDocumentV4)).toEqual([
      [`${M}[0]`, "MARK_INVALID"],
      [`${M}[1]`, "MARK_INVALID"],
    ]);
    const v1: Record<string, unknown> = { ...marked("smallCaps"), schemaVersion: 1 };
    delete v1.sources;
    expect(errorsOf(v1, validateDocument)).toEqual([[`${M}[0]`, "MARK_INVALID"]]);
  });
});

describe("the layout of a text block (§2.18)", () => {
  const L = "$.nodes[0].layout";
  const withLayout = (layout: unknown) => doc(paragraph({ layout }));

  it.each(LAYOUT_TYPES)("is accepted on %s, whole and by each key, in a box too", (type, block) => {
    const own = (layout: object) => ({ ...block, id: P, layout, children: [text("Primjer")] });
    accepts(doc(own(EVERY_LAYOUT)));
    for (const [key, value] of Object.entries(EVERY_LAYOUT)) accepts(doc(own({ [key]: value })));
    // A box holds paragraphs only.
    if (type === "paragraph") {
      accepts(doc({ type: "box", id: Q, kind: "theorem", children: [own(EVERY_LAYOUT)] }));
    }
  });

  it("takes each number at its bounds and not past them", () => {
    for (const [key, { min, max }] of Object.entries(LAYOUT_BOUNDS)) {
      for (const value of [min, max]) accepts(withLayout({ [key]: value }));
      for (const value of [min - 1, max + 1, min + 0.5, -0, String(min), null, true]) {
        expect(errorsOf(withLayout({ [key]: value })), `${key} ${String(value)}`).toEqual([
          [`${L}.${key}`, "LAYOUT_VALUE_INVALID"],
        ]);
      }
    }
  });

  it("takes true and false for the page flow, and a named shading, nothing else", () => {
    for (const key of LAYOUT_FLAGS) {
      for (const value of [true, false]) accepts(withLayout({ [key]: value }));
      for (const value of [null, 1, "true"]) {
        expect(errorsOf(withLayout({ [key]: value }))).toEqual([
          [`${L}.${key}`, "LAYOUT_VALUE_INVALID"],
        ]);
      }
    }
    for (const value of ["#ebebeb", "white", "", null, "constructor"]) {
      expect(errorsOf(withLayout({ shading: value }))).toEqual([
        [`${L}.shading`, "LAYOUT_VALUE_INVALID"],
      ]);
    }
  });

  it("refuses a layout that is no object, is empty or has a stray key", () => {
    for (const layout of [null, {}, [], "single", 1]) {
      expect(errorsOf(withLayout(layout))).toEqual([[L, "LAYOUT_INVALID"]]);
    }
    expect(errorsOf(withLayout({ lineHeight: 150 }))).toEqual([
      [`${L}.lineHeight`, "UNKNOWN_FIELD"],
    ]);
    expect(errorsOf(withLayout({ spaceAfter: -1, shading: "white" }))).toEqual([
      [`${L}.shading`, "LAYOUT_VALUE_INVALID"],
      [`${L}.spaceAfter`, "LAYOUT_VALUE_INVALID"],
    ]);
  });

  it("takes a border by its sides in order, line, width and named colour", () => {
    for (const style of ["single", "double", "dotted", "dashed"]) {
      for (const width of [2, 48]) {
        accepts(withLayout({ border: { sides: ["left"], style, width } }));
      }
    }
    accepts(withLayout({ border: { ...BORDER, sides: ["top", "right", "bottom", "left"] } }));
  });

  it.each<[string, unknown, [string, string][]]>([
    ["null", null, [["", "B"]]],
    ["no key", {}, ["sides", "style", "width"].map((key): [string, string] => [`.${key}`, "B"])],
    ["no side", { ...BORDER, sides: [] }, [[".sides", "B"]]],
    ["a side twice", { ...BORDER, sides: ["top", "top"] }, [[".sides", "B"]]],
    ["sides out of order", { ...BORDER, sides: ["bottom", "top"] }, [[".sides", "B"]]],
    ["an unknown side", { ...BORDER, sides: ["top", "inside"] }, [[".sides", "B"]]],
    ["a side that is no list", { ...BORDER, sides: "top" }, [[".sides", "B"]]],
    ["a line of text only", { ...BORDER, style: "wavy" }, [[".style", "B"]]],
    ["a line too thin", { ...BORDER, width: 1 }, [[".width", "B"]]],
    ["a line too thick", { ...BORDER, width: 49 }, [[".width", "B"]]],
    ["a colour by its code", { ...BORDER, color: "#000000" }, [[".color", "B"]]],
    ["a stray key", { ...BORDER, space: 1 }, [[".space", "UNKNOWN_FIELD"]]],
  ])("refuses a border with %s", (_name, border, errors) => {
    expect(errorsOf(withLayout({ border }))).toEqual(
      errors.map(([at, code]) => [
        `${L}.border${at}`,
        code === "B" ? "LAYOUT_BORDER_INVALID" : code,
      ]),
    );
  });

  it("is a field of the five text blocks only, and unknown in v1 to v4", () => {
    const code = { type: "codeBlock", id: P, children: [text("x")], layout: { spaceAfter: 1 } };
    expect(errorsOf(doc(code))).toEqual([[L, "UNKNOWN_FIELD"]]);
    expect(errorsOf(doc({ type: "pageBreak", id: P, layout: { spaceAfter: 1 } }))).toEqual([
      [L, "UNKNOWN_FIELD"],
    ]);
    const v4 = { ...withLayout({ spaceAfter: 120 }), schemaVersion: 4 };
    expect(errorsOf(v4, validateDocumentV4)).toEqual([[L, "UNKNOWN_FIELD"]]);
    const v1: Record<string, unknown> = { ...v4, schemaVersion: 1 };
    delete v1.sources;
    expect(errorsOf(v1, validateDocument)).toEqual([[L, "UNKNOWN_FIELD"]]);
  });

  it("stays as written through normalization, adds no text and is never filled in", () => {
    const styled = withLayout(EVERY_LAYOUT) as unknown as CanonicalDocumentV5;
    const plain = doc(paragraph()) as unknown as CanonicalDocumentV5;
    expect(normalizeDocument(styled)).toEqual(styled);
    expect(documentWordCount(styled)).toBe(documentWordCount(plain));
    expect(textBlocksOf(styled as never)).toEqual(textBlocksOf(plain as never));
    expect(documentsEqual(styled, plain)).toBe(false);
    // What the page flow would do anyway is still not the absent field.
    const written = withLayout({ widowControl: true }) as unknown as CanonicalDocumentV5;
    expect(contentEqual(written, plain)).toBe(false);
  });

  it("is copied, never shared with the input", () => {
    const layout = { border: { ...BORDER, sides: ["top"] } };
    const read = validateDocumentV5(withLayout(layout));
    layout.border.sides.push("bottom");
    layout.border.width = 48;
    expect(read.ok && read.doc.nodes[0]).toMatchObject({
      layout: { border: { sides: ["top"], width: 4 } },
    });
  });
});

// ED-POB-120-SRV, ED-POB-123-SRV.
describe("the marker and the box of a bullet item, and a list of definitions (§2.19 to §2.21)", () => {
  const item = (fields: object) => doc({ type: "bulletItem", id: P, children: [], ...fields });
  const N = "$.nodes[0]";

  it("takes one visible character, a box and a part of a definition", () => {
    for (const marker of ["–", "•", "✓", "a", "č", "7", "→", "𝒜", "*"]) accepts(item({ marker }));
    for (const checked of [true, false]) accepts(item({ checked }));
    accepts(item({ checked: true, marker: "–", listStyle: "circle", level: 8 }));
    accepts(
      doc(
        paragraph({ definition: "term" }, text("Kompost")),
        paragraph({ id: Q, definition: "description", indent: 1 }, text("Izmišljen opis.")),
      ),
    );
    const boxed = paragraph({ definition: "term" });
    accepts(doc({ type: "box", id: Q, kind: "definition", children: [boxed] }));
  });

  it("refuses any other value at its own key", () => {
    const bad = [
      "",
      " ",
      "ab",
      "\t",
      "\n",
      "\u00a0",
      "\u200b",
      "\u0301",
      "\ue000",
      "\ud800",
      "👍🏽",
      null,
      1,
      ["–"],
    ];
    for (const marker of bad) {
      expect(errorsOf(item({ marker })), JSON.stringify(marker)).toEqual([
        [`${N}.marker`, "LIST_MARKER_INVALID"],
      ]);
    }
    for (const checked of [null, 0, "true"]) {
      expect(errorsOf(item({ checked }))).toEqual([[`${N}.checked`, "LIST_CHECKED_INVALID"]]);
    }
    for (const definition of [null, "", "Term", true, ["term"]]) {
      expect(errorsOf(doc(paragraph({ definition })))).toEqual([
        [`${N}.definition`, "PARAGRAPH_DEFINITION_INVALID"],
      ]);
    }
  });

  it("knows each on its own block of v5 only", () => {
    const ordered = { type: "orderedItem", id: P, children: [], marker: "–", checked: true };
    expect(errorsOf(doc(ordered)).map(([, error]) => error)).toEqual([
      "UNKNOWN_FIELD",
      "UNKNOWN_FIELD",
    ]);
    expect(errorsOf(item({ definition: "term" }))).toEqual([[`${N}.definition`, "UNKNOWN_FIELD"]]);
    const old = { ...item({ marker: "–" }), schemaVersion: 4 };
    expect(errorsOf(old, validateDocumentV4)).toEqual([[`${N}.marker`, "UNKNOWN_FIELD"]]);
  });
});

describe("the section of a heading (§2.22)", () => {
  const S = "$.nodes[0].section";
  const heading = (section: unknown) =>
    doc({ type: "heading", id: P, level: 1, section, children: [text("Uvod")] });
  const PAGES = {
    default: {
      left: [{ type: "chapter" }],
      center: [{ type: "text", text: "Izmišljen rad" }],
      right: [
        { type: "text", text: "Stranica " },
        { type: "pageNumber" },
        { type: "text", text: " od " },
        { type: "pageCount" },
      ],
    },
    first: {},
    even: { left: [{ type: "pageNumber" }] },
  };
  const EVERY = {
    headers: PAGES,
    footers: PAGES,
    pageNumbering: { format: "lowerRoman", start: 3 },
    orientation: "landscape",
    gutter: 284,
  };

  it("is accepted whole, by each key, and with an empty header", () => {
    accepts(heading(EVERY));
    for (const [key, value] of Object.entries(EVERY)) accepts(heading({ [key]: value }));
    accepts(heading({ headers: {}, footers: { default: {} } }));
    for (const format of ["decimal", "lowerRoman", "upperRoman"]) {
      accepts(heading({ pageNumbering: { format } }));
    }
    for (const start of [1, 32_767])
      accepts(heading({ pageNumbering: { format: "decimal", start } }));
    for (const gutter of [0, 2268]) accepts(heading({ gutter }));
    accepts(heading({ orientation: "portrait" }));
  });

  it("refuses a section that is no object, is empty or has a stray key", () => {
    for (const section of [null, {}, [], "next", 1]) {
      expect(errorsOf(heading(section))).toEqual([[S, "SECTION_INVALID"]]);
    }
    expect(errorsOf(heading({ margins: 1 }))).toEqual([[`${S}.margins`, "UNKNOWN_FIELD"]]);
  });

  it.each<[string, object, [string, string][]]>([
    ["a gutter past its bound", { gutter: 2269 }, [[".gutter", "V"]]],
    ["a gutter under zero", { gutter: -1 }, [[".gutter", "V"]]],
    ["a gutter not whole", { gutter: 0.5 }, [[".gutter", "V"]]],
    ["a gutter as text", { gutter: "284" }, [[".gutter", "V"]]],
    ["an unknown orientation", { orientation: "auto" }, [[".orientation", "V"]]],
    ["no orientation", { orientation: null }, [[".orientation", "V"]]],
    ["a numbering that is a word", { pageNumbering: "decimal" }, [[".pageNumbering", "V"]]],
    [
      "a numbering without a format",
      { pageNumbering: { start: 1 } },
      [[".pageNumbering.format", "V"]],
    ],
    [
      "a numbering from zero, by letters and with a stray key",
      { pageNumbering: { format: "upperLetter", start: 0, restart: true } },
      [
        [".pageNumbering.format", "V"],
        [".pageNumbering.restart", "UNKNOWN_FIELD"],
        [".pageNumbering.start", "V"],
      ],
    ],
    ["no header", { headers: null }, [[".headers", "R"]]],
    ["a header as text", { headers: "Uvod" }, [[".headers", "R"]]],
    ["an unknown page", { footers: { odd: {} } }, [[".footers.odd", "UNKNOWN_FIELD"]]],
    [
      "an unknown place",
      { footers: { even: { top: [] } } },
      [[".footers.even.top", "UNKNOWN_FIELD"]],
    ],
    ["an empty place", { headers: { first: { left: [] } } }, [[".headers.first.left", "R"]]],
  ])("refuses %s", (_name, section, errors) => {
    const codes = new Map([
      ["V", "SECTION_VALUE_INVALID"],
      ["R", "SECTION_RUNNING_INVALID"],
    ]);
    const found = errorsOf(heading(section)).sort(([a], [b]) => (a! < b! ? -1 : 1));
    expect(found).toEqual(errors.map(([at, code]) => [`${S}${at}`, codes.get(code) ?? code]));
  });

  it("holds the parts of one place to their kinds, their number and one line of text", () => {
    const at = `${S}.headers.default.left`;
    const left = (...parts: unknown[]) => heading({ headers: { default: { left: parts } } });
    accepts(left(...Array.from({ length: 8 }, () => ({ type: "chapter" }))));
    accepts(left({ type: "text", text: "č".repeat(200) }));
    expect(errorsOf(left(...Array.from({ length: 9 }, () => ({ type: "chapter" }))))).toEqual([
      [at, "SECTION_RUNNING_INVALID"],
    ]);
    for (const part of [null, "chapter", {}, { type: "date" }, { type: "toString" }]) {
      expect(errorsOf(left(part))).toEqual([[`${at}[0]`, "SECTION_RUNNING_INVALID"]]);
    }
    for (const value of ["", "č".repeat(201), "a\nb", "a\u2028b", "a\u0000", undefined, 7]) {
      expect(errorsOf(left({ type: "text", text: value })), JSON.stringify(value)).toEqual([
        [`${at}[0].text`, "SECTION_RUNNING_INVALID"],
      ]);
    }
    expect(errorsOf(left({ type: "pageNumber", text: "1" }))).toEqual([
      [`${at}[0].text`, "UNKNOWN_FIELD"],
    ]);
  });

  it("is a field of a heading of v5 only", () => {
    expect(errorsOf(doc(paragraph({ section: EVERY })))).toEqual([[S, "UNKNOWN_FIELD"]]);
    const v4 = { ...heading(EVERY), schemaVersion: 4 };
    expect(errorsOf(v4, validateDocumentV4)).toEqual([[S, "UNKNOWN_FIELD"]]);
  });

  it("adds no text or words, stays as written, and is copied", () => {
    const styled = heading(EVERY) as unknown as CanonicalDocumentV5;
    const plain = doc({
      type: "heading",
      id: P,
      level: 1,
      children: [text("Uvod")],
    }) as unknown as CanonicalDocumentV5;
    expect(normalizeDocument(styled)).toEqual(styled);
    expect(documentWordCount(styled)).toBe(documentWordCount(plain));
    expect(textBlocksOf(styled as never)).toEqual(textBlocksOf(plain as never));
    expect(contentEqual(styled, plain)).toBe(false);
    const parts = [{ type: "chapter" }];
    const read = validateDocumentV5(heading({ headers: { default: { left: parts } } }));
    parts.push({ type: "pageNumber" });
    expect(read.ok && read.doc.nodes[0]).toMatchObject({
      section: { headers: { default: { left: [{ type: "chapter" }] } } },
    });
  });
});

describe("the line break of v5 (§2.23)", () => {
  const BREAK = { type: "hardBreak" };
  const block = (type: string, ...children: unknown[]) => ({
    type,
    id: P,
    ...(type === "heading" ? { level: 1 } : {}),
    children,
  });

  it("is kept at any place and any number in its blocks and in a box", () => {
    for (const type of HARD_BREAK_BLOCKS) {
      accepts(doc(block(type, BREAK)));
      accepts(doc(block(type, BREAK, text("a"), BREAK, BREAK, text("a"), BREAK)));
    }
    const inner = { ...block("paragraph", text("a"), BREAK), id: Q };
    accepts(doc({ type: "box", id: P, kind: "definition", children: [inner] }));
  });

  it("is refused in code, in a footnote, with any other field and in v4", () => {
    const at = "$.nodes[0].children[1]";
    expect(errorsOf(doc(block("codeBlock", text("a"), BREAK)))).toEqual([
      [at, "CODE_CONTENT_INVALID"],
    ]);
    const note = { type: "footnote", text: "a", content: [text("a"), BREAK] };
    expect(errorsOf(doc(block("paragraph", note)))).not.toEqual([]);
    for (const field of ["marks", "text", "attrs"]) {
      const own = { ...BREAK, [field]: null };
      expect(errorsOf(doc(block("paragraph", text("a"), own)))).toEqual([
        [`${at}.${field}`, "UNKNOWN_FIELD"],
      ]);
    }
    const old = { ...doc(block("paragraph", text("a"), BREAK)), schemaVersion: 4 };
    expect(errorsOf(old, validateDocumentV4)).toEqual([[`${at}.type`, "INLINE_TYPE_INVALID"]]);
  });

  it("is a line feed of the body text, parts words and tells two documents apart", () => {
    const broken = doc(block("paragraph", text("Prvi"), BREAK, text("drugi")));
    const plain = doc(block("paragraph", text("Prvidrugi")));
    const [a, b] = [broken, plain] as unknown as CanonicalDocumentV5[];
    expect(textBlocksOf(broken as never)).toEqual([{ kind: "paragraph", text: "Prvi\ndrugi" }]);
    expect([documentWordCount(a!), documentWordCount(b!)]).toEqual([2, 1]);
    expect(normalizeDocument(a!)).toEqual(broken);
    expect(contentEqual(a!, b!)).toBe(false);
  });
});

describe("the paragraph styles of the student (§2.24)", () => {
  const PATH = "$.paragraphStyles";
  const styleId = (n: number) => `77777777-7777-4777-8777-${String(n).padStart(12, "0")}`;
  const style = (fields: object = {}) => ({ id: styleId(1), name: "Istaknuto", ...fields });
  const withStyles = (paragraphStyles: unknown, own: object = {}) => ({
    ...doc(paragraph(own)),
    paragraphStyles,
  });
  const refusesField = (fields: object, field: string, code: string) =>
    expect(errorsOf(withStyles([style(fields)])), JSON.stringify(fields)).toEqual([
      [`${PATH}[0].${field}`, code],
    ]);

  it("takes 1 to 50 styles and returns them as they are, in their order", () => {
    const many = (count: number) =>
      Array.from({ length: count }, (_, n) => style({ id: styleId(count - n), name: `Stil ${n}` }));
    accepts(withStyles(many(50)));
    for (const bad of [[], many(51), {}, null, "x", 1]) {
      expect(errorsOf(withStyles(bad))).toEqual([[PATH, "PARAGRAPH_STYLES_INVALID"]]);
    }
    for (const item of [null, "x", [style()]]) {
      expect(errorsOf(withStyles([item]))).toEqual([[`${PATH}[0]`, "PARAGRAPH_STYLES_INVALID"]]);
    }
  });

  it("takes every formatting it may give, and refuses the rest by its own rule", () => {
    accepts(
      withStyles([
        style({
          align: "justify",
          indent: 5,
          layout: { spaceAfter: 120, shading: "yellow" },
          marks: [
            "bold",
            "italic",
            "underline",
            "smallCaps",
            { type: "textColor", color: "red" },
            { type: "letterSpacing", twips: 20 },
          ],
        }),
      ]),
    );
    refusesField({ align: "start" }, "align", "PARAGRAPH_ALIGN_INVALID");
    refusesField({ indent: 6 }, "indent", "PARAGRAPH_INDENT_INVALID");
    refusesField({ layout: {} }, "layout", "LAYOUT_INVALID");
    for (const field of ["font", "size", "basedOn", "definition"]) {
      refusesField({ [field]: "x" }, field, "UNKNOWN_FIELD");
    }
    for (const marks of [[], null, "bold"]) {
      refusesField({ marks }, "marks", "PARAGRAPH_STYLE_MARKS_INVALID");
    }
    for (const mark of ["strike", "sup", { type: "link", href: "https://example.org/" }]) {
      refusesField({ marks: ["bold", mark] }, "marks[1]", "PARAGRAPH_STYLE_MARKS_INVALID");
    }
    refusesField({ marks: ["bold", "bold"] }, "marks[1]", "MARKS_DUPLICATE");
  });

  it("takes a lowercase UUID v4 as the id, each once", () => {
    for (const bad of ["Istaknuto", styleId(1).replace("-4", "-1"), "", null, 1]) {
      refusesField({ id: bad }, "id", "PARAGRAPH_STYLE_ID_INVALID");
    }
    expect(errorsOf(withStyles([style(), style({ name: "Drugi" })]))).toEqual([
      [`${PATH}[1].id`, "PARAGRAPH_STYLE_ID_INVALID"],
    ]);
  });

  it("takes a name of 1 to 60 code points that Word can hold, each once however it is typed", () => {
    for (const name of ["a", "\u{1F600}".repeat(60), "Čista crta (2)"]) {
      accepts(withStyles([style({ name })]));
    }
    for (const name of [
      "",
      " a",
      "a ",
      "x".repeat(61),
      "a\nb",
      "a,b",
      "a;b",
      "a\\b",
      "{a}",
      "a\u2028b",
      "\ud800",
      null,
      1,
    ]) {
      refusesField({ name }, "name", "PARAGRAPH_STYLE_NAME_INVALID");
    }
    for (const [first, second] of [
      ["Isticak", "ISTICAK"],
      ["\u010d", "c\u030c"],
    ]) {
      expect(
        errorsOf(withStyles([style({ name: first }), style({ id: styleId(2), name: second })])),
      ).toEqual([[`${PATH}[1].name`, "PARAGRAPH_STYLE_NAME_INVALID"]]);
    }
  });

  it("lets a paragraph, also in a box, name a style, also one that is gone", () => {
    accepts(withStyles([style()], { style: styleId(1), align: "left", indent: 0 }));
    accepts(doc(paragraph({ style: styleId(9) })));
    accepts(
      doc({ type: "box", id: Q, kind: "remark", children: [paragraph({ style: styleId(9) })] }),
    );
    for (const bad of ["Istaknuto", "", null, 1]) {
      expect(errorsOf(doc(paragraph({ style: bad })))).toEqual([
        ["$.nodes[0].style", "PARAGRAPH_STYLE_INVALID"],
      ]);
    }
    expect(errorsOf(doc(paragraph({ style: styleId(1), definition: "term" })))).toEqual([
      ["$.nodes[0].style", "PARAGRAPH_STYLE_INVALID"],
    ]);
    expect(errorsOf(doc({ type: "quote", id: P, style: styleId(1), children: [] }))).toEqual([
      ["$.nodes[0].style", "UNKNOWN_FIELD"],
    ]);
  });

  it("is part of the content: kept by normalizing, seen by equality, unknown to v4", () => {
    const value = withStyles([style()], { style: styleId(1) });
    const outcome = validateDocumentV5(value);
    const plain = validateDocumentV5(doc(paragraph()));
    if (!outcome.ok || !plain.ok) throw new Error("the documents are valid");
    expect(normalizeDocument(outcome.doc)).toEqual(value);
    expect(normalizeDocument(plain.doc)).not.toHaveProperty("paragraphStyles");
    expect(documentsEqual(outcome.doc, plain.doc)).toBe(false);
    expect(contentEqual(outcome.doc, plain.doc)).toBe(false);
    expect(errorsOf({ ...value, schemaVersion: 4 }, validateDocumentV4)).toEqual([
      [PATH, "UNKNOWN_FIELD"],
      ["$.nodes[0].style", "UNKNOWN_FIELD"],
    ]);
  });
});

describe("the macros of the work (§2.27)", () => {
  const PATH = "$.formulaMacros";
  const withMacros = (formulaMacros: unknown) => ({ ...doc(paragraph()), formulaMacros });
  const macro = (fields: object = {}) => ({ name: "\\R", args: 0, body: "\\mathbb{R}", ...fields });
  const refusesField = (fields: object, field: string, code: string) =>
    expect(errorsOf(withMacros([macro(fields)])), JSON.stringify(fields)).toEqual([
      [`${PATH}[0].${field}`, code],
    ]);
  const refusesBody = (body: unknown, args = 0) =>
    refusesField({ body, args }, "body", "FORMULA_MACRO_BODY_INVALID");

  it("takes 1 to 100 macros and returns them as they are, in their order", () => {
    accepts(withMacros([macro()]));
    // Names of letters only: a, b, ..., so the hundred differ.
    const letters = (n: number) => String.fromCharCode(97 + (n % 26), 97 + Math.floor(n / 26));
    const many = (count: number) =>
      Array.from({ length: count }, (_, n) => macro({ name: `\\my${letters(n)}` }));
    accepts(withMacros(many(100)));
    for (const bad of [[], many(101), {}, null, "\\R", 1]) {
      expect(errorsOf(withMacros(bad))).toEqual([[PATH, "FORMULA_MACROS_INVALID"]]);
    }
    for (const item of [null, "\\R", ["\\R", 0, "x"]]) {
      expect(errorsOf(withMacros([item]))).toEqual([[`${PATH}[0]`, "FORMULA_MACROS_INVALID"]]);
    }
  });

  it("takes a name of 1 to 32 ASCII letters after one backslash, each once", () => {
    for (const name of ["\\R", `\\${"a".repeat(32)}`, "\\Def"])
      accepts(withMacros([macro({ name })]));
    for (const name of [
      "R",
      "\\",
      "\\\\R",
      "\\R1",
      "\\R ",
      "\\R\n",
      "\\č",
      "\\@R",
      `\\${"a".repeat(33)}`,
      "\\def",
      "\\href",
      "",
      null,
      1,
    ]) {
      refusesField({ name }, "name", "FORMULA_MACRO_NAME_INVALID");
    }
    expect(errorsOf(withMacros([macro(), macro({ body: "x" })]))).toEqual([
      [`${PATH}[1].name`, "FORMULA_MACRO_NAME_INVALID"],
    ]);
  });

  it("takes 0 to 9 arguments, always written", () => {
    for (const args of [0, 9]) accepts(withMacros([macro({ args })]));
    for (const args of [-1, -0, 10, 1.5, "1", null, undefined]) {
      refusesField({ args }, "args", "FORMULA_MACRO_ARGS_INVALID");
    }
  });

  it("takes a body of 1 to 500 code points that names only its own arguments", () => {
    accepts(withMacros([macro({ body: "\u{1F600}".repeat(500) })]));
    accepts(withMacros([macro({ args: 2, body: "\\frac{#1}{#2}_{#1}" })]));
    // An escaped sign is a sign, not an argument, a brace or a comment.
    accepts(withMacros([macro({ body: "\\#1 \\{ \\% x^2 \\\\ \\," })]));
    for (const body of ["", "x".repeat(501), "a\nb", "a\u0000", "\ud800", null, 1]) {
      refusesBody(body);
    }
    for (const body of ["#1", "#", "##", "#0", "#a", "x#"]) refusesBody(body);
    refusesBody("#1#3", 2);
    refusesBody("##1", 1);
  });

  it("refuses a body that is not whole, or hides what it says", () => {
    for (const body of ["{", "}", "}{", "\\frac{1}{2", "x\\", "\\{}", "x % y", "^^5cdef", "\\@x"]) {
      refusesBody(body);
    }
  });

  it("refuses a body that calls any macro of the list, so none can go round", () => {
    refusesBody("\\R");
    refusesBody("x+\\R{}");
    const pair = [macro({ name: "\\a", body: "\\b" }), macro({ name: "\\b", body: "\\a" })];
    expect(errorsOf(withMacros(pair))).toEqual([
      [`${PATH}[0].body`, "FORMULA_MACRO_BODY_INVALID"],
      [`${PATH}[1].body`, "FORMULA_MACRO_BODY_INVALID"],
    ]);
    // Later or earlier in the list alike; `\Rx` is another command than `\R`.
    accepts(withMacros([macro(), macro({ name: "\\S", body: "\\Rx" })]));
  });

  it("refuses every command that defines, reads or reaches out, as a name and in a body", () => {
    for (const word of REFUSED_MACRO_COMMANDS) {
      refusesBody(`x\\${word} y`);
      refusesField({ name: `\\${word}` }, "name", "FORMULA_MACRO_NAME_INVALID");
    }
  });

  it("refuses an unknown field, and reports every fault beside the others", () => {
    expect(errorsOf(withMacros([{ name: "R", body: "#", delimiter: "|" }]))).toEqual([
      [`${PATH}[0].delimiter`, "UNKNOWN_FIELD"],
      [`${PATH}[0].name`, "FORMULA_MACRO_NAME_INVALID"],
      [`${PATH}[0].args`, "FORMULA_MACRO_ARGS_INVALID"],
      [`${PATH}[0].body`, "FORMULA_MACRO_BODY_INVALID"],
    ]);
  });

  it("is part of the content: kept by normalizing, seen by equality, unknown to v4", () => {
    const value = withMacros([macro()]);
    const outcome = validateDocumentV5(value);
    if (!outcome.ok) throw new Error("the document is valid");
    const plain = validateDocumentV5(doc(paragraph()));
    if (!plain.ok) throw new Error("the document is valid");
    expect(normalizeDocument(outcome.doc)).toEqual(value);
    expect(normalizeDocument(plain.doc)).not.toHaveProperty("formulaMacros");
    expect(documentsEqual(outcome.doc, plain.doc)).toBe(false);
    expect(contentEqual(outcome.doc, plain.doc)).toBe(false);
    expect(errorsOf({ ...value, schemaVersion: 4 }, validateDocumentV4)).toEqual([
      [PATH, "UNKNOWN_FIELD"],
    ]);
  });
});

describe("index entry text", () => {
  const marked = (attrs: Record<string, string>) =>
    doc(
      paragraph(undefined, {
        type: "text",
        text: "šuma",
        marks: [{ type: "indexTerm", ...attrs }],
      }),
    );

  it.each([0xd800, 0x0009, 0x202e, 0x2028, 0x2029, 0xfffe, 0xffff])(
    "refuses the code point %d in every field",
    (code) => {
      for (const field of ["term", "sub", "see", "seeAlso"]) {
        expect(errorsOf(marked({ [field]: `a${String.fromCharCode(code)}b` }))).not.toEqual([]);
      }
    },
  );

  it("accepts an ordinary entry", () => {
    expect(validateDocumentV5(marked({ term: "Šume", sub: "bukove 🌳" })).ok).toBe(true);
  });
});

describe("a cross reference and a footnote that may be its target (§2.33)", () => {
  const N1 = "aaaaaaaa-aaaa-4aaa-8aaa-0000000000f1";
  const reference = (extra: object = {}) => ({ type: "crossReference", targetId: N1, ...extra });
  const note = (extra: object = {}) => ({ type: "footnote", text: "Bilješka.", ...extra });
  const holding = (...children: object[]) => doc({ type: "paragraph", id: P, children });
  const FORM = "$.nodes[0].children[0].form";
  const ID = "$.nodes[0].children[0].id";

  it("takes each form, and a footnote with an id, with and without content", () => {
    const content = [{ type: "text", text: "Bilješka.", marks: ["italic"] }];
    for (const child of [
      reference(),
      ...["short", "number", "page"].map((form) => reference({ form })),
      note(),
      note({ id: N1 }),
      note({ id: N1, content }),
    ]) {
      const result = validateDocumentV5(holding(child));
      expect(result.ok && result.doc.nodes[0]).toEqual({
        type: "paragraph",
        id: P,
        children: [child],
      });
    }
  });

  it("refuses every other form, also the word for the absent one", () => {
    for (const form of ["full", "", "Short", null, 1, ["page"]]) {
      expect(errorsOf(holding(reference({ form })))).toEqual([
        [FORM, "CROSS_REFERENCE_FORM_INVALID"],
      ]);
    }
    expect(errorsOf(holding(reference({ id: N1 })))).toEqual([[ID, "UNKNOWN_FIELD"]]);
  });

  it("refuses an id that is not one, and one another block or footnote has", () => {
    for (const id of ["", null, 7, "f1"]) {
      expect(errorsOf(holding(note({ id })))).toEqual([[ID, "NODE_ID_INVALID"]]);
    }
    expect(errorsOf(holding(note({ id: P })))).toEqual([[ID, "NODE_ID_DUPLICATE"]]);
    expect(errorsOf(holding(note({ id: N1 }), note({ id: N1.toUpperCase() })))).toEqual([
      ["$.nodes[0].children[1].id", "NODE_ID_DUPLICATE"],
    ]);
    expect(
      errorsOf(
        doc(
          { type: "paragraph", id: P, children: [note({ id: N1 })] },
          { type: "pageBreak", id: N1 },
        ),
      ),
    ).toEqual([["$.nodes[1].id", "NODE_ID_DUPLICATE"]]);
  });

  it("does not ask for the target, and v4 knows neither field", () => {
    expect(errorsOf(holding(reference({ form: "page" })))).toEqual([]);
    const as4 = { ...holding(reference({ form: "page" }), note({ id: N1 })), schemaVersion: 4 };
    const result = validateDocumentV4(as4);
    expect(!result.ok && result.errors.map(({ path, code }) => [path, code])).toEqual([
      [FORM, "UNKNOWN_FIELD"],
      ["$.nodes[0].children[1].id", "UNKNOWN_FIELD"],
    ]);
  });
});

const ITEM_ID = "22222222-2222-4222-8222-222222222222";

describe("title and numbering of a box (§2.35)", () => {
  const box = (kind: string, more: object = {}) => ({
    type: "box",
    id: ITEM_ID,
    kind,
    children: [{ type: "paragraph", id: P, children: [text("Tvrdnja")] }],
    ...more,
  });

  it("keeps both where they are set and adds neither where they are not", () => {
    const set = validateDocumentV5(doc(box("theorem", { title: "Pitagora", numbering: "shared" })));
    expect(set.ok && set.doc.nodes[0]).toMatchObject({ title: "Pitagora", numbering: "shared" });
    const bare = validateDocumentV5(doc(box("theorem")));
    expect(bare.ok && Object.keys(bare.doc.nodes[0]!)).toEqual(["type", "id", "kind", "children"]);
  });

  it("refuses an untrimmed or long title, an unknown choice and a numbered proof", () => {
    for (const title of ["", " a", "a".repeat(201), 1]) {
      expect(errorsOf(doc(box("lemma", { title })))).toEqual([
        ["$.nodes[0].title", "BOX_TITLE_INVALID"],
      ]);
    }
    for (const node of [box("lemma", { numbering: "own" }), box("proof", { numbering: "none" })]) {
      expect(errorsOf(doc(node))).toEqual([["$.nodes[0].numbering", "BOX_NUMBERING_INVALID"]]);
    }
  });
});

describe("the groups of the literature (§2.38)", () => {
  const PATH = "$.bibliographyGroups";
  const withGroups = (bibliographyGroups: unknown) => ({ ...doc(paragraph()), bibliographyGroups });

  it("takes the one value and refuses every other", () => {
    expect(errorsOf(withGroups("sourceType"))).toEqual([]);
    for (const bad of ["", "author", null, undefined, true, ["sourceType"]])
      expect(errorsOf(withGroups(bad))).toEqual([[PATH, "BIBLIOGRAPHY_GROUPS_INVALID"]]);
  });

  it("is part of the content: kept by normalizing, seen by equality, unknown to v4", () => {
    const value = withGroups("sourceType");
    const outcome = validateDocumentV5(value);
    const plain = validateDocumentV5(doc(paragraph()));
    if (!outcome.ok || !plain.ok) throw new Error("the document is valid");
    expect(normalizeDocument(outcome.doc)).toEqual(value);
    expect(normalizeDocument(plain.doc)).not.toHaveProperty("bibliographyGroups");
    expect(documentsEqual(outcome.doc, plain.doc)).toBe(false);
    expect(contentEqual(outcome.doc, plain.doc)).toBe(false);
    expect(errorsOf({ ...value, schemaVersion: 4 }, validateDocumentV4)).toEqual([
      [PATH, "UNKNOWN_FIELD"],
    ]);
  });
});
