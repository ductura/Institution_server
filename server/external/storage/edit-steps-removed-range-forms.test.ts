import { afterEach, describe, expect, it, vi } from "vitest";

import { canonicalizeJcs, type JcsJsonValue } from "../../domain/index.ts";
import { olderRemovedRangeForms } from "./edit-steps-v4-rules.ts";

// The forms of a removed range signed by a schema with fewer fields
// (document-schema-v4.md §9 t. 4, document-schema-v5.md §11.1): which they
// are, and that the range is not written again for each of them.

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

const GROUPS: Record<4 | 5, Group[]> = {
  4: [
    [["footnote"], ["content"]],
    [["bulletItem", "orderedItem"], ["level"]],
  ],
  5: [
    [["footnote"], ["content"]],
    [["image"], ["alt"]],
    [["image"], ["chartSource"]],
    [["image"], ["wrap"]],
    [["table"], ["columnWidths"]],
    [["table"], ["align", "columnAligns", "rowHeights", "widthPercent"]],
    [["citation"], ["also", "locatorKind", "prefix", "suffix", "suppressAuthor"]],
    [["table"], ["cellAligns", "verticalAlign"]],
  ],
};
const absent = (...fields: string[]): Attrs =>
  Object.fromEntries(fields.map((field) => [field, null]));
const fieldsOf = (type: string) =>
  absent(...GROUPS[5].flatMap(([types, fields]) => (types.includes(type) ? fields : [])));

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

/** By definition: leave the chosen groups out of every node and write the whole range. */
function byDefinition(version: 4 | 5, range: string): string[] {
  const nodesOf = (nodes: RangeNode[]): RangeNode[] =>
    nodes.flatMap((node) => [node, ...nodesOf(node.content ?? [])]);
  const read = () => JSON.parse(range) as { content: RangeNode[] };
  const holding = ([types, fields]: Group, { content }: { content: RangeNode[] }) =>
    nodesOf(content)
      .filter(({ type, attrs }) => types.includes(type) && fields.every((f) => f in (attrs ?? {})))
      .map(({ attrs }) => attrs!);
  const groups = GROUPS[version].filter((group) => {
    const attrs = holding(group, read());
    return attrs.length > 0 && attrs.every((own) => group[1].every((f) => own[f] === null));
  });
  return Array.from({ length: 2 ** groups.length - 1 }, (_, i) => {
    const copy = read();
    groups.forEach((group, bit) => {
      if (!((i + 1) & (1 << bit))) return;
      for (const own of holding(group, copy)) for (const f of group[1]) delete own[f];
    });
    return canonicalizeJcs(copy as unknown as JcsJsonValue);
  });
}

const RANGES: [string, 4 | 5, string, number][] = [
  ["text alone", 5, canonical(paragraph(text("a"))), 0],
  ["an empty range", 5, canonical(), 0],
  ["a table", 5, canonical(table(), table({ nodeId: "u" })), 7],
  [
    "every group",
    5,
    canonical(paragraph(text("č\u0000"), footnote(), citation()), image(), table()),
    255,
  ],
  [
    "nodes in a box",
    5,
    canonical(box(paragraph(citation(), footnote()), paragraph(citation()))),
    3,
  ],
  ["a value on one of two tables", 5, canonical(table({ verticalAlign: "center" }), table()), 3],
  [
    "a value on one of two citations",
    5,
    canonical(paragraph(citation({ prefix: "usp." }), citation())),
    0,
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

  it("write the range once, however many forms it has", () => {
    const range = canonical(
      ...Array.from({ length: 50 }, () => [
        paragraph(text("a".repeat(2000)), footnote(), citation()),
        image(),
        table(),
      ]).flat(),
    );
    written.length = 0;
    expect([...olderRemovedRangeForms(5, range)]).toHaveLength(255);
    expect(written.length).toBeLessThan(2 * range.length);
  });
});
