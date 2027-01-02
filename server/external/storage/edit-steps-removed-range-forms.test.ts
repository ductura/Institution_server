import { afterEach, describe, expect, it, vi } from "vitest";

import { canonicalizeJcs, type JcsJsonValue } from "../../domain/index.ts";
import { olderRemovedRangeForms } from "./edit-steps-v4-rules.ts";

// The forms of a removed range signed by a schema with fewer fields
// (document-schema-v4.md §9 t. 4, document-schema-v5.md §11.1): which they
// are, that today's client is tried first, and that the range is not written again for each of them.

const written = vi.hoisted(() => ({ length: 0 }));
vi.mock("../../domain/index.ts", async (original) => {
  const domain = await original<typeof import("../../domain/index.ts")>();
  return {
    ...domain,
    canonicalizeJcs: (value: JcsJsonValue) => {
      const text = domain.canonicalizeJcs(value);
      written.length += text.length;
      return text;
    },
  };
});
afterEach(() => {
  written.length = 0;
});

type Attrs = Record<string, unknown>;
type RangeNode = { type: string; attrs?: Attrs; content?: RangeNode[]; [key: string]: unknown };
type Group = [types: string[], fields: string[]];

const FOOTNOTE: Group = [["footnote"], ["content"]];
const LEVEL: Group = [["bulletItem", "orderedItem"], ["level"]];
const ALT: Group = [["image"], ["alt"]];
const SIDE: Group = [["image"], ["chartSource", "wrap"]];
const WIDTHS: Group = [["table"], ["columnWidths"]];
const LOOK: Group = [["table"], ["align", "columnAligns", "rowHeights", "widthPercent"]];
const CITATION: Group = [
  ["citation"],
  ["also", "locatorKind", "prefix", "suffix", "suppressAuthor"],
];
const PURPOSE: Group = [["citation"], ["purpose"]];
const CELLS: Group = [["table"], ["cellAligns", "verticalAlign"]];
const NOTE: Group = [["table"], ["lineStyle", "note"]];
const BULLET: Group = [["bulletItem"], ["listStyle"]];
const ORDERED: Group = [["orderedItem"], ["listStyle", "start"]];
const LIST = [BULLET, ORDERED];
const LAYOUT: Group = [["paragraph", "heading", "bulletItem", "orderedItem", "quote"], ["layout"]];
const NEWEST: Group[] = [
  [["paragraph"], ["definition"]],
  [["heading"], ["section"]],
  [["bulletItem"], ["checked", "marker"]],
];
/** Written by every client only in a range that has a value of it, each apart from the other (v5 §2.33). */
const WITH_A_VALUE: Record<4 | 5, Group[]> = {
  4: [],
  5: [
    [["crossReference"], ["form"]],
    [["footnote"], ["id"]],
  ],
};
/** What each client's schema lacked, in the order the forms are tried. */
const LACKED: Record<4 | 5, Group[][]> = {
  4: [[FOOTNOTE, LEVEL], [FOOTNOTE], [LEVEL]],
  5: [
    [FOOTNOTE, CITATION, CELLS, ...LIST, LAYOUT, ...NEWEST, PURPOSE, NOTE],
    [CITATION, CELLS, ...LIST, LAYOUT, ...NEWEST, PURPOSE, NOTE],
    [FOOTNOTE, CITATION, CELLS, LAYOUT, ...NEWEST, PURPOSE, NOTE],
    [CITATION, CELLS, LAYOUT, ...NEWEST, PURPOSE, NOTE],
    [FOOTNOTE, CELLS, ...LIST, LAYOUT, ...NEWEST, PURPOSE, NOTE],
    [CELLS, ...LIST, LAYOUT, ...NEWEST, PURPOSE, NOTE],
    [FOOTNOTE, CELLS, LAYOUT, ...NEWEST, PURPOSE, NOTE],
    [CELLS, LAYOUT, ...NEWEST, PURPOSE, NOTE],
    [FOOTNOTE, CITATION, ...LIST, LAYOUT, ...NEWEST, PURPOSE, NOTE],
    [CITATION, ...LIST, LAYOUT, ...NEWEST, PURPOSE, NOTE],
    [FOOTNOTE, CITATION, LAYOUT, ...NEWEST, PURPOSE, NOTE],
    [CITATION, LAYOUT, ...NEWEST, PURPOSE, NOTE],
    [FOOTNOTE, ...LIST, LAYOUT, ...NEWEST, PURPOSE, NOTE],
    [...LIST, LAYOUT, ...NEWEST, PURPOSE, NOTE],
    [FOOTNOTE, LAYOUT, ...NEWEST, PURPOSE, NOTE],
    [LAYOUT, ...NEWEST, PURPOSE, NOTE],
    [FOOTNOTE, CITATION, CELLS, ...LIST, LOOK, LAYOUT, ...NEWEST, PURPOSE, NOTE],
    [CITATION, CELLS, ...LIST, LOOK, LAYOUT, ...NEWEST, PURPOSE, NOTE],
    [FOOTNOTE, CITATION, CELLS, ...LIST, LOOK, WIDTHS, SIDE, LAYOUT, ...NEWEST, PURPOSE, NOTE],
    [CITATION, CELLS, ...LIST, LOOK, WIDTHS, SIDE, LAYOUT, ...NEWEST, PURPOSE, NOTE],
    [FOOTNOTE, CITATION, CELLS, ...LIST, LOOK, WIDTHS, SIDE, ALT, LAYOUT, ...NEWEST, PURPOSE, NOTE],
    [CITATION, CELLS, ...LIST, LOOK, WIDTHS, SIDE, ALT, LAYOUT, ...NEWEST, PURPOSE, NOTE],
    [FOOTNOTE, ...NEWEST, PURPOSE, NOTE],
    [...NEWEST, PURPOSE, NOTE],
    [FOOTNOTE, PURPOSE, NOTE],
    [PURPOSE, NOTE],
    [FOOTNOTE, LAYOUT, ...NEWEST, NOTE],
    [LAYOUT, ...NEWEST, NOTE],
    [FOOTNOTE, ...NEWEST, NOTE],
    [...NEWEST, NOTE],
    [FOOTNOTE, NOTE],
    [NOTE],
    [FOOTNOTE, LAYOUT, ...NEWEST, PURPOSE],
    [LAYOUT, ...NEWEST, PURPOSE],
    [FOOTNOTE, LAYOUT, ...NEWEST],
    [LAYOUT, ...NEWEST],
    [FOOTNOTE, ...NEWEST, PURPOSE],
    [...NEWEST, PURPOSE],
    [FOOTNOTE, ...NEWEST],
    [...NEWEST],
    [FOOTNOTE, PURPOSE],
    [PURPOSE],
    [FOOTNOTE],
  ],
};
const absent = (...fields: string[]): Attrs =>
  Object.fromEntries(fields.map((field) => [field, null]));
const fieldsOf = (type: string) =>
  absent(
    ...[FOOTNOTE, CITATION, PURPOSE, CELLS, NOTE, LOOK, WIDTHS, SIDE, ALT].flatMap(
      ([types, fields]) => (types.includes(type) ? fields : []),
    ),
  );

const text = (value: string): RangeNode => ({
  type: "text",
  text: value,
  marks: [{ type: "bold" }],
});
const footnote = (attrs: Attrs = {}): RangeNode => ({
  type: "footnote",
  attrs: { nodeId: "f", text: "Bilješka", ...fieldsOf("footnote"), ...attrs },
});
const citation = (attrs: Attrs = {}): RangeNode => ({
  type: "citation",
  attrs: { sourceId: "s", locator: "3", ...fieldsOf("citation"), ...attrs },
});
const image = (attrs: Attrs = {}): RangeNode => ({
  type: "image",
  attrs: { nodeId: "i", ...fieldsOf("image"), ...attrs },
});
const table = (attrs: Attrs = {}): RangeNode => ({
  type: "table",
  attrs: { nodeId: "t", rows: [["a", "č"]], ...fieldsOf("table"), ...attrs },
});
const paragraph = (...content: RangeNode[]): RangeNode => ({
  type: "paragraph",
  attrs: { nodeId: null, align: null },
  content,
});
const box = (...content: RangeNode[]): RangeNode => ({ type: "box", attrs: {}, content });
const canonical = (...content: RangeNode[]) =>
  canonicalizeJcs({ content, openStart: 1, openEnd: 0 } as unknown as JcsJsonValue);

/** By definition: write the whole range without what a schema lacked, if it holds none of it. */
function byDefinition(version: 4 | 5, range: string): string[] {
  const nodesOf = (nodes: RangeNode[]): RangeNode[] =>
    nodes.flatMap((node) => [node, ...nodesOf(node.content ?? [])]);
  const read = () => JSON.parse(range) as { content: RangeNode[] };
  const holding = ([types, fields]: Group, { content }: { content: RangeNode[] }) =>
    nodesOf(content)
      .filter(({ type, attrs }) => types.includes(type) && fields.every((f) => f in (attrs ?? {})))
      .map(({ attrs }) => attrs!);
  const unvalued = WITH_A_VALUE[version].filter((group) =>
    holding(group, read()).every((own) => group[1].every((field) => own[field] === null)),
  );
  // Today's client lacks no field, and it too leaves those two out.
  const forms = [...LACKED[version], []].flatMap((lacked) => {
    const groups = [...lacked, ...unvalued];
    const copy = read();
    for (const group of groups) {
      for (const own of holding(group, copy)) {
        if (group[1].some((field) => own[field] !== null)) return [];
      }
    }
    // Which nodes have the fields is asked of the range itself, not of the copy.
    const held = groups.map((group) => [group, holding(group, copy)] as const);
    for (const [[, fields], attrs] of held) {
      for (const own of attrs) for (const field of fields) delete own[field];
    }
    return [canonicalizeJcs(copy as unknown as JcsJsonValue)];
  });
  return [...new Set(forms)].filter((form) => form !== range);
}

const reference = (attrs: Attrs = {}): RangeNode => ({
  type: "crossReference",
  attrs: { targetId: "t", form: null, ...attrs },
});

const RANGES: [string, 4 | 5, string, number][] = [
  ["text alone", 5, canonical(paragraph(text("a"))), 0],
  ["an empty range", 5, canonical(), 0],
  ["a table", 5, canonical(table(), table({ nodeId: "u" })), 4],
  [
    "every group",
    5,
    canonical(paragraph(text("č\u0000"), footnote(), citation()), image(), table()),
    19,
  ],
  [
    "nodes in a box",
    5,
    canonical(box(paragraph(citation(), footnote()), paragraph(citation()))),
    5,
  ],
  [
    "a newest value on one of two tables",
    5,
    canonical(table({ align: "center", verticalAlign: "center" }), table()),
    1,
  ],
  [
    "an older value on one of two tables",
    5,
    canonical(table({ columnWidths: [50, 150] }), table()),
    3,
  ],
  [
    "a value on one of two citations",
    5,
    canonical(paragraph(citation({ prefix: "usp." }), citation())),
    1,
  ],
  [
    "both list items",
    5,
    canonical(
      { type: "bulletItem", attrs: { nodeId: "b", level: null, listStyle: null } },
      { type: "orderedItem", attrs: { nodeId: "o", level: 1, listStyle: null, start: null } },
    ),
    1,
  ],
  [
    "a start on one of two list items",
    5,
    canonical(
      { type: "bulletItem", attrs: { nodeId: "b", level: null, listStyle: null } },
      { type: "orderedItem", attrs: { nodeId: "o", level: 1, listStyle: null, start: 3 } },
    ),
    0,
  ],
  [
    "layout on every block that has it, and on none other",
    5,
    canonical(
      ...["paragraph", "heading", "bulletItem", "orderedItem", "quote", "codeBlock"].map(
        (type) => ({ type, attrs: { nodeId: null, layout: null } }),
      ),
    ),
    1,
  ],
  [
    "a layout on one of two paragraphs",
    5,
    canonical(
      { type: "paragraph", attrs: { nodeId: null, layout: { spaceAfter: 120 } } },
      { type: "paragraph", attrs: { nodeId: null, layout: null } },
    ),
    0,
  ],
  [
    "the fields of lists and sections, with layout and without it",
    5,
    canonical(
      { type: "paragraph", attrs: { nodeId: "p", layout: null, definition: null } },
      { type: "heading", attrs: { nodeId: "h", level: 1, layout: null, section: null } },
      { type: "bulletItem", attrs: { nodeId: "b", layout: null, marker: null, checked: null } },
    ),
    2,
  ],
  [
    "a section beside an empty definition",
    5,
    canonical(
      { type: "paragraph", attrs: { nodeId: "p", layout: null, definition: null } },
      { type: "heading", attrs: { nodeId: "h", layout: null, section: { gutter: 0 } } },
    ),
    0,
  ],
  [
    "an unchecked item, which is a value",
    5,
    canonical({ type: "bulletItem", attrs: { nodeId: "b", marker: null, checked: false } }),
    0,
  ],
  [
    "every group and layout",
    5,
    canonical(
      { type: "heading", attrs: { nodeId: "h", level: 1, layout: null } },
      paragraph(footnote(), citation()),
      image(),
      table(),
    ),
    27,
  ],
  ["a reference without a form", 5, canonical(paragraph(reference(), reference())), 1],
  [
    "a form on one of two references",
    5,
    canonical(paragraph(reference({ form: "page" }), reference())),
    0,
  ],
  [
    "a footnote without an id, beside a form",
    5,
    canonical(paragraph(reference({ form: "short" }), footnote({ id: null }))),
    2,
  ],
  [
    "an id on one of two footnotes, beside a reference without a form",
    5,
    canonical(paragraph(footnote({ id: "n" }), footnote({ id: null }), reference())),
    2,
  ],
  [
    "a value of every other field, which leaves only the two",
    5,
    canonical(
      {
        type: "heading",
        attrs: { nodeId: "h", layout: null, section: { gutter: 0 }, appendix: true },
      },
      paragraph(
        footnote({ id: null, content: [{ type: "text", text: "Bilješka" }] }),
        citation({ purpose: "support", prefix: "usp." }),
        reference(),
      ),
      table({ note: "Napomena", verticalAlign: "center", align: "center" }),
    ),
    1,
  ],
  [
    "v4",
    4,
    canonical({ type: "bulletItem", attrs: { nodeId: "b", level: null }, content: [footnote()] }),
    3,
  ],
];

describe("the forms of a removed range signed by an older schema", () => {
  it.each(RANGES)("are those of the definition: %s", (_, version, range, count) => {
    const forms = [...olderRemovedRangeForms(version, range)];
    expect(forms).toEqual(byDefinition(version, range));
    expect(forms).toHaveLength(count);
    expect(new Set([range, ...forms]).size).toBe(count + 1);
  });

  it("know `group` of an image and `style` of a paragraph independently", () => {
    const range = (attrs: Attrs, picture: Attrs) =>
      canonical(
        { type: "paragraph", attrs: { nodeId: "p", ...attrs } },
        { type: "image", attrs: { nodeId: "i", ...picture } },
      );
    const forms = [...olderRemovedRangeForms(5, range({ style: null }, { group: null }))];
    expect(forms).toContain(range({ style: null }, {}));
    expect(forms).toContain(range({}, { group: null }));
    expect(forms).toContain(range({}, {}));
  });

  it("take a schema with `style` but without `group` and `appendix`", () => {
    const range = (heading: Attrs, picture: Attrs) =>
      canonical(
        { type: "heading", attrs: { nodeId: "h", level: 1, ...heading } },
        { type: "paragraph", attrs: { nodeId: "p", style: null } },
        { type: "image", attrs: { nodeId: "i", ...picture } },
      );
    const forms = [...olderRemovedRangeForms(5, range({ appendix: null }, { group: null }))];
    expect(forms).toContain(range({}, {}));
  });

  it("write `decimalColumns` of a table only where an older schema could", () => {
    const range = (attrs: Attrs) =>
      canonical({ type: "table", attrs: { nodeId: "t", cellFormulas: null, ...attrs } });
    const unused = [...olderRemovedRangeForms(5, range({ decimalColumns: null }))];
    expect(unused).toContain(range({}));
    expect(unused).toContain(canonical({ type: "table", attrs: { nodeId: "t" } }));
    expect(unused).toContain(
      canonical({ type: "table", attrs: { nodeId: "t", decimalColumns: null } }),
    );
    for (const form of olderRemovedRangeForms(5, range({ decimalColumns: [1] })))
      expect(form).toContain('"decimalColumns":[1]');
  });

  it("leave out each of `columnFormats` and `slantedHeaders` on its own (ED-POB-138)", () => {
    const range = (attrs: Attrs) => canonical({ type: "table", attrs: { nodeId: "t", ...attrs } });
    const neither = [
      ...olderRemovedRangeForms(5, range({ columnFormats: null, slantedHeaders: null })),
    ];
    expect(neither).toContain(range({}));
    const formats = { columnFormats: ["eur"] };
    const withFormats = [...olderRemovedRangeForms(5, range({ ...formats, slantedHeaders: null }))];
    expect(withFormats).toContain(range(formats));
    const slanted = { slantedHeaders: true };
    const withSlant = [...olderRemovedRangeForms(5, range({ ...slanted, columnFormats: null }))];
    expect(withSlant).toContain(range(slanted));
    for (const form of withFormats) expect(form).toContain('"columnFormats"');
    for (const form of withSlant) expect(form).toContain('"slantedHeaders":true');
  });

  it("write the range once, however many forms it has", () => {
    const range = canonical(
      ...Array.from({ length: 50 }, () => [
        paragraph(text("a".repeat(2000)), footnote(), citation()),
        image(),
        table(),
      ]).flat(),
    );
    written.length = 0;
    expect([...olderRemovedRangeForms(5, range)]).toHaveLength(19);
    expect(written.length).toBeLessThan(2 * range.length);
  });
});
