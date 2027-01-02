import { describe, expect, it } from "vitest";

import {
  EDIT_STEP_FORMAT_V4,
  EDIT_STEP_FORMAT_V5,
  parseEditSteps,
  parseEditStepsV5,
} from "./edit-step.ts";

/**
 * The reader of `ductus-edit-steps-v5` (ED-OGL-POPISI-SRV; docs/contracts/
 * document-schema-v5.md §9): the v4 format over the fields and the mark of v5.
 * The replay of v5 comes in a later step. Invented ids and filler text only.
 */

const T1 = "aaaaaaaa-aaaa-4aaa-8aaa-000000000003";
const P1 = "aaaaaaaa-aaaa-4aaa-8aaa-000000000009";
const PASTE = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";

const v4 = (...steps: unknown[]) => parseEditSteps(EDIT_STEP_FORMAT_V4, steps);
const v5 = (...steps: unknown[]) => parseEditSteps(EDIT_STEP_FORMAT_V5, steps);
const refused = (result: { ok: boolean; code?: string }) => (result.ok ? "accepted" : result.code);
const insert = (content: unknown[], extra: object = {}) => ({
  stepType: "replace",
  from: 1,
  to: 1,
  slice: { content, ...extra },
});
/** A split of a block into the block and a new one, both with `attrs`. */
const split = (type: string, attrs: object) => ({
  ...insert(
    [
      { type, attrs: { nodeId: T1, ...attrs } },
      { type, attrs: { nodeId: null, ...attrs } },
    ],
    { openStart: 1, openEnd: 1 },
  ),
  structure: true,
});
const assignId = { stepType: "attr", pos: 2, attr: "nodeId", value: P1 };
/** ProseMirror's setNodeMarkup over a block: a replaceAround of form markup (§9 t. 5). */
const markup = (type: string, attrs: object) => ({
  stepType: "replaceAround",
  from: 4,
  to: 10,
  gapFrom: 5,
  gapTo: 9,
  insert: 1,
  structure: true,
  slice: { content: [{ type, attrs: { nodeId: T1, ...attrs } }] },
});
/** A text run of a slice; a run without marks leaves `marks` out. */
const text = (marks: unknown[]) =>
  marks.length === 0 ? { type: "text", text: "Primjer" } : { type: "text", text: "Primjer", marks };

describe("ductus-edit-steps-v5 reader (§9)", () => {
  it("is read by parseEditSteps and by its own entry alike", () => {
    const step = insert([text([{ type: "strike" }])]);
    expect(v5(step)).toEqual(parseEditStepsV5([step]));
    expect(v5(step).ok).toBe(true);
    expect(refused(parseEditSteps("ductus-edit-steps-v6", [step]))).toBe("unsupported_format");
  });

  it("reads a paragraph's align and indent, null as absent, in a split and as markup", () => {
    for (const align of [null, "left", "center", "right", "justify"]) {
      const step = split("paragraph", { align, indent: null, variantGroup: null });
      expect(v5(step, assignId)).toEqual({ ok: true, steps: [step, assignId] });
      expect(v5(markup("paragraph", { align, indent: null, variantGroup: null })).ok).toBe(true);
    }
    for (const indent of [null, 0, 1, 5]) {
      const step = split("paragraph", { align: null, indent, variantGroup: null });
      expect(v5(step, assignId)).toEqual({ ok: true, steps: [step, assignId] });
      expect(v5(markup("paragraph", { align: null, indent, variantGroup: null })).ok).toBe(true);
    }
    // ProseMirror may also leave an attribute out of attrs; the document form is the same.
    expect(v5(markup("paragraph", {})).ok).toBe(true);
  });

  it("refuses a bad align or indent with invalid_value at the attribute", () => {
    for (const align of ["LEFT", "centre", "", 1, true]) {
      expect(v5(markup("paragraph", { align }))).toEqual({
        ok: false,
        code: "invalid_value",
        path: "$[0].slice.content[0].attrs.align",
      });
    }
    for (const indent of [-1, 6, 1.5, "1", true, -0]) {
      expect(v5(markup("paragraph", { indent }))).toEqual({
        ok: false,
        code: "invalid_value",
        path: "$[0].slice.content[0].attrs.indent",
      });
    }
  });

  it("takes align and indent on a paragraph only, a paragraph in a box too", () => {
    for (const type of ["bulletItem", "orderedItem", "quote", "codeBlock"]) {
      expect(refused(v5(markup(type, { align: "center" })))).toBe("unknown_field");
      expect(refused(v5(markup(type, { indent: 1 })))).toBe("unknown_field");
    }
    expect(refused(v5(markup("heading", { level: 1, align: "center" })))).toBe("unknown_field");
    const boxed = insert([
      {
        type: "box",
        attrs: { nodeId: null, kind: "remark" },
        content: [
          {
            type: "paragraph",
            attrs: { nodeId: null, align: "justify", indent: 2, variantGroup: null },
            content: [text([])],
          },
        ],
      },
    ]);
    expect(v5(boxed).ok).toBe(true);
  });

  it("reads a list level 0 to 8 and refuses one out of range", () => {
    for (const type of ["bulletItem", "orderedItem"]) {
      for (const level of [null, 0, 2, 3, 8]) {
        const step = split(type, { level });
        expect(v5(step, assignId)).toEqual({ ok: true, steps: [step, assignId] });
        expect(v5(markup(type, { level })).ok).toBe(true);
      }
      for (const level of [-1, 9, 1.5, "1", -0]) {
        expect(refused(v5(split(type, { level }), assignId))).toBe("invalid_value");
      }
    }
    expect(refused(v5(split("quote", { level: 1 }), assignId))).toBe("unknown_field");
  });

  it("reads the marker and the start of a list item, null as absent (§9 t. 2)", () => {
    const good = [
      ["orderedItem", { level: null, listStyle: "upperLetterDot", start: 3 }],
      ["orderedItem", { level: null, listStyle: null, start: null }],
      ["bulletItem", { level: 1, listStyle: "dash" }],
      ["bulletItem", { level: 1, listStyle: null }],
    ] as const;
    for (const [type, attrs] of good) {
      const step = split(type, attrs);
      expect(v5(step, assignId)).toEqual({ ok: true, steps: [step, assignId] });
      expect(v5(markup(type, attrs)).ok).toBe(true);
    }
    for (const attrs of [{ listStyle: "disc" }, { start: 0 }, { start: "1" }]) {
      expect(refused(v5(markup("orderedItem", attrs)))).toBe("invalid_value");
    }
    expect(refused(v5(markup("bulletItem", { start: 1 })))).toBe("unknown_field");
    expect(refused(v5(markup("paragraph", { listStyle: "disc" })))).toBe("unknown_field");
    for (const attrs of [{ listStyle: null }, { listStyle: "decimalDot" }, { start: 1 }]) {
      expect(refused(v4(markup("orderedItem", attrs)))).toBe("unknown_field");
    }
  });

  it("reads strike in a slice and in addMark and removeMark, in its canonical place", () => {
    const marks = [{ type: "bold" }, { type: "underline" }, { type: "strike" }, { type: "sup" }];
    expect(v5(insert([text(marks)])).ok).toBe(true);
    for (const stepType of ["addMark", "removeMark"]) {
      expect(v5({ stepType, from: 1, to: 2, mark: { type: "strike" } }).ok).toBe(true);
    }
    expect(refused(v5(insert([text([{ type: "strike" }, { type: "underline" }])])))).toBe(
      "invalid_mark",
    );
    expect(refused(v5(insert([text([{ type: "strike" }, { type: "strike" }])])))).toBe(
      "invalid_mark",
    );
    expect(refused(v5(insert([text([{ type: "strike", attrs: {} }])])))).toBe("unknown_field");
  });

  it("keeps strike out of a code block and a footnote's content", () => {
    const code = {
      type: "codeBlock",
      attrs: { nodeId: null },
      content: [{ type: "text", text: "x", marks: [{ type: "strike" }] }],
    };
    expect(refused(v5(insert([code])))).toBe("invalid_node");
    const footnote = {
      type: "footnote",
      text: "Izmišljeno.",
      content: [{ type: "text", text: "Izmišljeno.", marks: ["strike"] }],
    };
    expect(refused(v5(insert([footnote])))).toBe("invalid_node");
  });

  it("keeps the rules of v4: provenance never by a mark step", () => {
    for (const stepType of ["addMark", "removeMark"]) {
      expect(refused(v5({ stepType, from: 1, to: 2, mark: { type: "imported" } }))).toBe(
        "invalid_mark",
      );
      const paste = { type: "paste", attrs: { pasteId: PASTE } };
      expect(refused(v5({ stepType, from: 1, to: 2, mark: paste }))).toBe("invalid_mark");
    }
  });
});

// ED-POB-64-SRV: the optional table and image fields of v5 (§2.4 to §2.7, §9 t. 5).
const HASH = "0123456789abcdef".repeat(4);
const CHART = { kind: "bar", tableId: P1, tableSha256: HASH };
const image = (attrs: object, nodeId: string | null = null) => ({
  type: "image",
  attrs: { nodeId, align: "left", landscape: false, widthPercent: 60, ...attrs },
});
const table = (attrs: object, nodeId: string | null = null) => ({
  type: "table",
  attrs: {
    nodeId,
    rows: [["Grad", "Udio"]],
    header: false,
    stripes: false,
    landscape: false,
    ...attrs,
  },
});
const FIELDS: [string, object][] = [
  ["alt", image({ alt: "Graf prihoda" })],
  ["wrap", image({ wrap: true })],
  ["chartSource", image({ chartSource: CHART })],
  ["group", image({ group: { id: "22222222-2222-4222-8222-000000000001", columns: 2 } })],
  ["chartSource", image({ chartSource: { ...CHART, kind: "scatter" } })],
  ["chartSource", image({ chartSource: { ...CHART, kind: "pie" } })],
  ["columnWidths", table({ columnWidths: [60, 140] })],
  ["widthPercent", table({ widthPercent: 60 })],
  ["rowHeights", table({ rowHeights: [24] })],
  ["columnAligns", table({ columnAligns: ["left", "right"] })],
  ["verticalAlign", table({ verticalAlign: "center" })],
  ["cellAligns", table({ cellAligns: [{ row: 0, column: 1, horizontal: "center" }] })],
  ["lineStyle", table({ lineStyle: "noVertical" })],
  ["note", table({ note: "Podaci su izmišljeni." })],
  ["decimalColumns", table({ decimalColumns: [1] })],
];
/** An atom changed in place (§9 t. 3): one position, the same id, the old one recorded. */
const change = (atom: object) => ({
  ...insert([atom]),
  to: 2,
  removedSha256: HASH,
});

describe("the table and image fields of v5 in a step (§9 t. 5)", () => {
  it.each(FIELDS)("reads %s on a new atom, with sorted keys", (_field, atom) => {
    const outcome = v5(insert([atom]));
    expect(outcome).toEqual({ ok: true, steps: [insert([atom])] });
    if (!outcome.ok) return;
    const { slice } = outcome.steps[0] as unknown as {
      slice: { content: [{ attrs: object }] };
    };
    const keys = Object.keys(slice.content[0].attrs);
    expect(keys).toEqual([...keys].sort());
  });

  it("reads a change of every field on an atom that keeps its id", () => {
    const all = image({ alt: "Graf", wrap: true, chartSource: CHART }, T1);
    expect(v5(change(all)).ok).toBe(true);
    const look = {
      widthPercent: 60,
      align: "center",
      rowHeights: [24],
      columnAligns: ["left", "right"],
      verticalAlign: "center",
      cellAligns: [{ row: 0, column: 1, horizontal: "center" }],
    };
    expect(v5(change(table({ columnWidths: [100, 100], ...look }, T1))).ok).toBe(true);
    // Taking a field away writes the atom without it.
    expect(v5(change(image({}, T1))).ok).toBe(true);
  });

  it("reads an image the browser writes with its attributes flat", () => {
    const { type, attrs } = image({ alt: "Graf", wrap: true, chartSource: CHART });
    expect(v5(insert([{ type, ...attrs }]))).toEqual(v5(insert([{ type, attrs }])));
    expect(v5(insert([{ type, ...attrs }])).ok).toBe(true);
  });

  it("refuses a bad value with invalid_value at the attribute, null too", () => {
    const wrong: [string, object][] = [
      ["alt", image({ alt: "" })],
      ["alt", image({ alt: null })],
      ["wrap", image({ wrap: false })],
      ["wrap", image({ wrap: null })],
      ["wrap", image({ align: "center", wrap: true })],
      ["wrap", image({ landscape: true, wrap: true })],
      ["chartSource", image({ chartSource: null })],
      ["chartSource", image({ chartSource: { ...CHART, kind: "area" } })],
      ["columnWidths", table({ columnWidths: null })],
      ["columnWidths", table({ columnWidths: [100] })],
      ["columnWidths", table({ columnWidths: [100, 101] })],
      ["widthPercent", table({ widthPercent: null })],
      ["align", table({ align: "center" })],
      ["rowHeights", table({ rowHeights: [0] })],
      ["columnAligns", table({ columnAligns: ["right"] })],
      ["verticalAlign", table({ verticalAlign: "top" })],
      ["lineStyle", table({ lineStyle: "all" })],
      ["lineStyle", table({ lineStyle: null })],
      ["note", table({ note: "" })],
      ["cellAligns[0]", table({ cellAligns: [{ row: 9, column: 0, vertical: "top" }] })],
      ["cellAligns", table({ cellAligns: null })],
      ["decimalColumns", table({ decimalColumns: [] })],
      ["decimalColumns", table({ decimalColumns: [9] })],
    ];
    for (const [field, atom] of wrong) {
      expect(v5(insert([atom]))).toEqual({
        ok: false,
        code: "invalid_value",
        path: `$[0].slice.content[0].attrs.${field}`,
      });
    }
  });

  it("refuses an unknown key of chartSource and a field on the other atom", () => {
    expect(v5(insert([image({ chartSource: { ...CHART, rows: [] } })]))).toEqual({
      ok: false,
      code: "unknown_field",
      path: "$[0].slice.content[0].attrs.chartSource.rows",
    });
    expect(refused(v5(insert([table({ alt: "Graf" })])))).toBe("unknown_field");
    expect(refused(v5(insert([image({ columnWidths: [100] })])))).toBe("unknown_field");
    expect(refused(v5(insert([image({ rowHeights: [1] })])))).toBe("unknown_field");
    expect(refused(v5(markup("paragraph", { alt: "Graf" })))).toBe("unknown_field");
  });

  it.each(FIELDS)("is refused by the v4 reader: %s", (field, atom) => {
    expect(v4(insert([atom]))).toEqual({
      ok: false,
      code: "unknown_field",
      path: `$[0].slice.content[0].attrs.${field}`,
    });
  });
});

describe("ductus-edit-steps-v4 refuses what v5 adds", () => {
  it("refuses align and indent as unknown fields", () => {
    expect(refused(v4(markup("paragraph", { align: "center" })))).toBe("unknown_field");
    expect(refused(v4(markup("paragraph", { indent: 1 })))).toBe("unknown_field");
    expect(refused(v4(markup("paragraph", { align: null })))).toBe("unknown_field");
  });

  it("refuses strike and a list level above 2", () => {
    expect(refused(v4(insert([text([{ type: "strike" }])])))).toBe("invalid_mark");
    expect(refused(v4({ stepType: "addMark", from: 1, to: 2, mark: { type: "strike" } }))).toBe(
      "invalid_mark",
    );
    expect(refused(v4(split("bulletItem", { level: 3 }), assignId))).toBe("invalid_value");
  });
});

describe("sourceSet of v5 (§2.12)", () => {
  const source = { id: P1, type: "web", title: "Naslov" };
  const set = (extra: object = {}) => ({ stepType: "sourceSet", source: { ...source, ...extra } });

  it("takes an incomplete source and the new fields, and v4 takes neither", () => {
    const full = {
      authors: [{ kind: "person", family: "Autor", given: "Ana" }],
      year: 2020,
      url: "https://primjer.invalid/a",
      accessed: "2026-01-02",
    };
    for (const step of [set(), set({ ...full, doi: "10.1234/a", edition: "2. izd." })]) {
      expect(v5(step)).toEqual({ ok: true, steps: [step] });
      expect(refused(v4(step))).toBe("invalid_value");
    }
    expect(v4(set(full)).ok).toBe(true);
  });

  it("names the field that is wrong", () => {
    expect(v5(set({ doi: "10.1234/A" }))).toMatchObject({
      ok: false,
      code: "invalid_value",
      path: expect.stringMatching(/source\.doi$/u) as string,
    });
  });
});

describe("a citation of several sources in a step (§2.13)", () => {
  const S1 = "cccccccc-cccc-4ccc-8ccc-000000000001";
  const added = {
    locatorKind: "article",
    prefix: "usp.",
    purpose: "dispute",
    suffix: "bilj. 3",
    suppressAuthor: true,
    also: [
      {
        sourceId: P1,
        locator: "4",
        locatorKind: "point",
        prefix: "i",
        purpose: "data",
        via: "Alfa",
      },
    ],
  };
  const cite = (extra: object = {}) =>
    insert([{ type: "citation", sourceId: S1, locator: "7", ...extra }]);
  const at = "$[0].slice.content[0]";

  it("takes the fields, and v4 refuses each as unknown", () => {
    expect(v5(cite(added))).toEqual({ ok: true, steps: [cite(added)] });
    for (const [field, value] of Object.entries(added)) {
      expect(v5(cite({ [field]: value })).ok, field).toBe(true);
      expect(v4(cite({ [field]: value }))).toEqual({
        ok: false,
        code: "unknown_field",
        path: `${at}.${field}`,
      });
    }
  });

  it("refuses a null, a wrong value and a stray field, by its path", () => {
    for (const [extra, code, path] of [
      ...Object.keys(added).map((field) => [{ [field]: null }, "invalid_value", field] as const),
      [{ prefix: " a" }, "invalid_value", "prefix"],
      [{ suppressAuthor: false }, "invalid_value", "suppressAuthor"],
      [{ locatorKind: "stranica" }, "invalid_value", "locatorKind"],
      [{ purpose: "metoda" }, "invalid_value", "purpose"],
      [{ also: [{ sourceId: P1, purpose: null }] }, "invalid_value", "also[0].purpose"],
      [{ locator: "7 ", locatorKind: "page" }, "invalid_value", "locatorKind"],
      [{ also: [] }, "invalid_value", "also"],
      [{ also: Array.from({ length: 20 }, () => ({ sourceId: P1 })) }, "invalid_value", "also"],
      [{ also: [{ sourceId: P1, suffix: "" }] }, "invalid_value", "also[0].suffix"],
      [{ also: [{ sourceId: P1, rq: P1 }] }, "unknown_field", "also[0].rq"],
      [{ also: [{ sourceId: P1, also: [] }] }, "unknown_field", "also[0].also"],
    ] as const) {
      expect(v5(cite(extra)), JSON.stringify(extra)).toEqual({
        ok: false,
        code,
        path: `${at}.${path}`,
      });
    }
    expect(refused(v5(insert([{ type: "citation", sourceId: S1, locatorKind: "page" }])))).toBe(
      "invalid_value",
    );
  });
});

describe("the marks and the layout of §3 and §2.18 in a step", () => {
  const MARKS: { type: string; attrs?: object }[] = [
    { type: "underlineStyle", attrs: { style: "wavy", color: "red" } },
    { type: "underlineStyle", attrs: { style: "dotted" } },
    { type: "smallCaps" },
    { type: "textColor", attrs: { color: "blue" } },
    { type: "letterSpacing", attrs: { twips: -20 } },
  ];
  const LAYOUT = {
    border: { sides: ["top"], style: "single", width: 4 },
    lineSpacing: 150,
  };
  const BLOCKS: [string, object][] = [
    ["paragraph", {}],
    ["heading", { level: 1 }],
    ["bulletItem", {}],
    ["orderedItem", {}],
    ["quote", {}],
  ];

  it("reads each mark in a slice, in addMark and in removeMark, and v4 none of them", () => {
    for (const mark of MARKS) {
      expect(v5(insert([text([mark])])).ok).toBe(true);
      expect(refused(v4(insert([text([mark])])))).toBe("invalid_mark");
      for (const stepType of ["addMark", "removeMark"]) {
        const step = { stepType, from: 1, to: 2, mark };
        expect(v5(step)).toEqual({ ok: true, steps: [step] });
        expect(refused(v4(step))).toBe("invalid_mark");
      }
    }
  });

  it("refuses a wrong value, two lines and a number that is not a spacing", () => {
    const add = (mark: object) => refused(v5({ stepType: "addMark", from: 1, to: 2, mark }));
    for (const mark of [
      { type: "textColor", attrs: { color: "#b31e14" } },
      { type: "textColor", attrs: { color: 1 } },
      { type: "underlineStyle", attrs: { style: "single" } },
      { type: "letterSpacing", attrs: { twips: 0 } },
      { type: "letterSpacing", attrs: { twips: 201 } },
      { type: "letterSpacing", attrs: { twips: "20" } },
      { type: "highlight", attrs: { color: 7 } },
    ]) {
      expect(add(mark), JSON.stringify(mark)).not.toBe("accepted");
    }
    const lines = [{ type: "underline" }, { type: "underlineStyle", attrs: { style: "double" } }];
    expect(refused(v5(insert([text(lines)])))).toBe("invalid_mark");
  });

  it.each(BLOCKS)("reads layout on %s, null as absent, and refuses a wrong one", (type, own) => {
    for (const layout of [null, LAYOUT]) {
      const step = markup(type, { ...own, layout });
      expect(v5(step)).toEqual({ ok: true, steps: [step] });
      expect(v5(split(type, { ...own, layout }), assignId).ok).toBe(true);
      expect(refused(v4(step))).toBe("unknown_field");
    }
    for (const layout of [{}, [], "a", { lineSpacing: 501 }, { shading: "white" }]) {
      expect(refused(v5(markup(type, { ...own, layout }))), JSON.stringify(layout)).toBe(
        "invalid_value",
      );
    }
    expect(refused(v5(markup(type, { ...own, layout: { lineHeight: 1 } })))).not.toBe("accepted");
  });

  it("knows no layout on a block of code or an atom", () => {
    expect(refused(v5(markup("codeBlock", { layout: null })))).toBe("unknown_field");
    expect(refused(v5(insert([table({ layout: LAYOUT })])))).toBe("unknown_field");
  });
});

describe("the fields of lists and of a section in a step (§2.19 to §2.22)", () => {
  const SECTION = { headers: { default: { right: [{ type: "pageNumber" }] } }, gutter: 284 };
  const FIELDS: [string, object, string, unknown[], unknown[]][] = [
    ["paragraph", {}, "definition", ["term", "description"], ["", "Term", 1, true]],
    ["heading", { level: 1 }, "section", [SECTION, { headers: {} }], [{}, [], "a", { gutter: -1 }]],
    ["heading", { level: 1 }, "appendix", [true], [false, 1, "da"]],
    ["heading", { level: 1 }, "unnumbered", [true], [false, 1, "da"]],
    ["bulletItem", {}, "marker", ["–", "✓"], ["", "ab", " ", 1]],
    ["bulletItem", {}, "checked", [true, false], ["true", 0]],
  ];

  it.each(FIELDS)("reads on %s (%j) %s, null as absent, and refuses a wrong one", (...row) => {
    const [type, own, field, good, bad] = row;
    for (const value of [null, ...good]) {
      const step = markup(type, { ...own, [field]: value });
      expect(v5(step)).toEqual({ ok: true, steps: [step] });
      expect(v5(split(type, { ...own, [field]: value }), assignId).ok).toBe(true);
      expect(refused(v4(step))).toBe("unknown_field");
    }
    for (const value of bad) {
      expect(refused(v5(markup(type, { ...own, [field]: value }))), JSON.stringify(value)).toBe(
        "invalid_value",
      );
    }
  });

  it("knows each on its own block only, and no stray key in a section", () => {
    for (const [type, field] of [
      ["heading", "definition"],
      ["paragraph", "appendix"],
      ["paragraph", "unnumbered"],
      ["paragraph", "section"],
      ["orderedItem", "marker"],
      ["orderedItem", "checked"],
      ["quote", "checked"],
    ] as const) {
      const own = type === "heading" ? { level: 1 } : {};
      expect(refused(v5(markup(type, { ...own, [field]: null }))), `${type} ${field}`).toBe(
        "unknown_field",
      );
    }
    const stray = { level: 1, section: { ...SECTION, margin: 1 } };
    expect(refused(v5(markup("heading", stray)))).not.toBe("accepted");
  });
});

describe("the line break in a step (§9 t. 9)", () => {
  const BREAK = { type: "hardBreak" };

  it("is read between text and in a block, and only in v5", () => {
    const step = insert([text([]), BREAK, text([])]);
    expect(v5(step)).toEqual({ ok: true, steps: [step] });
    const heading = {
      type: "heading",
      attrs: { nodeId: null, level: 1 },
      content: [text([]), BREAK],
    };
    expect(v5(insert([heading]), assignId).ok).toBe(true);
    expect(refused(v4(step))).toBe("invalid_node");
  });

  it("is refused with attributes or marks, in code and in a footnote", () => {
    expect(refused(v5(insert([{ ...BREAK, attrs: {} }])))).toBe("unknown_field");
    expect(refused(v5(insert([{ ...BREAK, marks: [{ type: "bold" }] }])))).toBe("unknown_field");
    const code = { type: "codeBlock", attrs: { nodeId: null }, content: [BREAK] };
    expect(refused(v5(insert([code])))).toBe("invalid_node");
    const footnote = { type: "footnote", text: "Izmišljeno.", content: [BREAK] };
    expect(refused(v5(insert([footnote])))).toBe("invalid_node");
  });
});

describe("a field in a step (§2.32)", () => {
  const DATE = { field: "date", type: "field" };

  it("is read between text and in a heading, and only in v5", () => {
    const step = insert([text([]), DATE, text([])]);
    expect(v5(step)).toEqual({ ok: true, steps: [step] });
    const heading = { type: "heading", attrs: { nodeId: null, level: 1 }, content: [DATE] };
    expect(v5(insert([heading]), assignId).ok).toBe(true);
    expect(refused(v4(step))).toBe("invalid_node");
  });

  it("is refused with another value or key, in code and in a footnote", () => {
    expect(refused(v5(insert([{ ...DATE, field: "author" }])))).toBe("invalid_value");
    expect(refused(v5(insert([{ ...DATE, marks: [] }])))).toBe("unknown_field");
    const code = { type: "codeBlock", attrs: { nodeId: null }, content: [DATE] };
    expect(refused(v5(insert([code])))).toBe("invalid_node");
    const footnote = { type: "footnote", text: "Izmišljeno.", content: [DATE] };
    expect(refused(v5(insert([footnote])))).toBe("invalid_node");
  });
});

describe("paragraphStylesSet and the style of a paragraph (§9, point 10)", () => {
  const HASH = "a".repeat(64);
  const STYLE = "77777777-7777-4777-8777-000000000001";
  const set = (paragraphStyles: unknown, extra: object = {}) => ({
    stepType: "paragraphStylesSet",
    paragraphStyles,
    ...extra,
  });
  const styles = [{ name: "Istaknuto", id: STYLE, align: "center" }];

  it("reads the whole list with sorted keys, with or without the hash of the old one", () => {
    const result = v5(set(styles, { removedSha256: HASH }));
    expect(result.ok && JSON.stringify(result.steps)).toBe(
      `[{"paragraphStyles":[{"align":"center","id":"${STYLE}","name":"Istaknuto"}],"removedSha256":"${HASH}","stepType":"paragraphStylesSet"}]`,
    );
    expect(v5(set(styles)).ok).toBe(true);
    expect(v5({ stepType: "paragraphStylesSet", removedSha256: HASH }).ok).toBe(true);
  });

  it("refuses a bad list with the path of the value, a bad hash and a stray key", () => {
    expect(v5(set([{ ...styles[0], name: "a,b" }]))).toEqual({
      ok: false,
      code: "invalid_value",
      path: "$[0].paragraphStyles[0].name",
    });
    for (const bad of [[], null, {}]) {
      expect(v5(set(bad))).toEqual({
        ok: false,
        code: "invalid_value",
        path: "$[0].paragraphStyles",
      });
    }
    expect(refused(v5(set(styles, { removedSha256: "x" })))).toBe("invalid_removed_hash");
    expect(refused(v5(set(styles, { cover: {} })))).toBe("unknown_field");
  });

  it("takes the style of a paragraph, or null, and refuses it elsewhere and in v4", () => {
    for (const style of [STYLE, null]) {
      expect(v5(markup("paragraph", { style })).ok).toBe(true);
      expect(refused(v5(markup("quote", { style })))).toBe("unknown_field");
      expect(refused(v4(markup("paragraph", { style })))).toBe("unknown_field");
    }
    expect(refused(v5(markup("paragraph", { style: "Istaknuto" })))).toBe("invalid_value");
  });

  it("is no step of v4", () => {
    expect(v4(set(styles))).toEqual({
      ok: false,
      code: "unknown_step_type",
      path: "$[0].stepType",
    });
  });
});

describe("bibliographyGroupsSet (§9, point 15)", () => {
  const set = (bibliographyGroups: unknown) => ({
    stepType: "bibliographyGroupsSet",
    bibliographyGroups,
  });

  it("reads the groups, and their removal", () => {
    const result = v5(set("sourceType"));
    expect(result.ok && JSON.stringify(result.steps)).toBe(
      '[{"bibliographyGroups":"sourceType","stepType":"bibliographyGroupsSet"}]',
    );
    expect(v5({ stepType: "bibliographyGroupsSet" }).ok).toBe(true);
  });

  it("refuses another value, and a hash of the old one", () => {
    for (const bad of ["", "author", null, true, ["sourceType"]]) {
      expect(v5(set(bad))).toEqual({
        ok: false,
        code: "invalid_value",
        path: "$[0].bibliographyGroups",
      });
    }
    expect(refused(v5({ ...set("sourceType"), removedSha256: "a".repeat(64) }))).toBe(
      "unknown_field",
    );
  });

  it("is no step of v4", () => {
    expect(v4(set("sourceType"))).toEqual({
      ok: false,
      code: "unknown_step_type",
      path: "$[0].stepType",
    });
  });
});

describe("formulaMacrosSet (§9, point 11)", () => {
  const HASH = "a".repeat(64);
  const set = (formulaMacros: unknown, extra: object = {}) => ({
    stepType: "formulaMacrosSet",
    formulaMacros,
    ...extra,
  });
  const macros = [{ name: "\\R", body: "\\mathbb{R}", args: 0 }];

  it("reads the whole list with sorted keys, with or without the hash of the old one", () => {
    const result = v5(set(macros, { removedSha256: HASH }));
    expect(result.ok && JSON.stringify(result.steps)).toBe(
      `[{"formulaMacros":[{"args":0,"body":"\\\\mathbb{R}","name":"\\\\R"}],"removedSha256":"${HASH}","stepType":"formulaMacrosSet"}]`,
    );
    expect(v5(set(macros)).ok).toBe(true);
    expect(v5({ stepType: "formulaMacrosSet", removedSha256: HASH }).ok).toBe(true);
  });

  it("refuses a bad list with the path of the value, a bad hash and a stray key", () => {
    expect(v5(set([{ ...macros[0], body: "\\R" }]))).toEqual({
      ok: false,
      code: "invalid_value",
      path: "$[0].formulaMacros[0].body",
    });
    for (const bad of [[], null, {}]) {
      expect(v5(set(bad))).toEqual({
        ok: false,
        code: "invalid_value",
        path: "$[0].formulaMacros",
      });
    }
    expect(refused(v5(set(macros, { removedSha256: "x" })))).toBe("invalid_removed_hash");
    expect(refused(v5(set(macros, { cover: {} })))).toBe("unknown_field");
  });

  it("is no step of v4", () => {
    expect(v4(set(macros))).toEqual({
      ok: false,
      code: "unknown_step_type",
      path: "$[0].stepType",
    });
  });
});

describe("form of a cross reference and id of a footnote (§2.34)", () => {
  const atom = (type: string, attrs: object) =>
    insert([{ type: "paragraph", attrs: { nodeId: null }, content: [{ type, ...attrs }] }]);
  const path = "$[0].slice.content[0].content[0]";

  it("reads each with sorted keys, and leaves out what is not there", () => {
    const read = (type: string, attrs: object) => {
      const result = v5(atom(type, attrs));
      return result.ok ? JSON.stringify(result.steps) : result.code;
    };
    for (const form of ["short", "number", "page"]) {
      expect(read("crossReference", { targetId: P1, form })).toContain(
        `[{"form":"${form}","targetId":"${P1}","type":"crossReference"}]`,
      );
    }
    expect(read("crossReference", { targetId: P1 })).toContain(
      `[{"targetId":"${P1}","type":"crossReference"}]`,
    );
    expect(read("footnote", { text: "Bilješka.", id: P1 })).toContain(
      `[{"id":"${P1}","text":"Bilješka.","type":"footnote"}]`,
    );
  });

  it("refuses null and every other value with the path of the field", () => {
    for (const form of ["full", null, ""]) {
      expect(v5(atom("crossReference", { targetId: P1, form }))).toEqual({
        ok: false,
        code: "invalid_value",
        path: `${path}.form`,
      });
    }
    for (const id of ["", null, P1.toUpperCase()]) {
      expect(v5(atom("footnote", { text: "Bilješka.", id }))).toEqual({
        ok: false,
        code: "invalid_node_id",
        path: `${path}.id`,
      });
    }
  });

  it("is unknown to the steps of v4", () => {
    expect(refused(v4(atom("crossReference", { targetId: P1, form: "page" })))).toBe(
      "unknown_field",
    );
    expect(refused(v4(atom("footnote", { text: "Bilješka.", id: P1 })))).toBe("unknown_field");
  });
});
