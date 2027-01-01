// ED-POB-121-SRV: the tab stops of a layout (document-schema-v5.md §2.18) and the horizontal rule
// (§2.35). Invented text and ids only.
import { describe, expect, it } from "vitest";

import { parseEditStepsV4, parseEditStepsV5 } from "./edit-step.ts";
import { MAX_TAB_STOPS } from "./schema.ts";
import { textBlocksOf } from "./text-blocks.ts";
import { validateDocumentV4, validateDocumentV5 } from "./validate-v4.ts";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const document = (nodes: unknown[], schemaVersion = 5) => ({ schemaVersion, sources: [], nodes });
const text = { type: "text", text: "Uvod\t3", marks: [] };
const paragraph = (layout?: object) => ({
  type: "paragraph",
  id: id(1),
  children: [text],
  ...(layout && { layout }),
});
const errorsOf = (outcome: ReturnType<typeof validateDocumentV5>) =>
  outcome.ok ? [] : outcome.errors.map(({ path, code }) => [path, code]);
const stop = (position: number, more: object = {}) => ({ align: "left", position, ...more });
const RULE = { type: "horizontalRule", id: id(2) };

describe("the tab stops of a layout", () => {
  const errors = (tabStops: unknown) =>
    errorsOf(validateDocumentV5(document([paragraph({ tabStops })])));

  it("are kept as they were written", () => {
    const tabStops = [
      stop(1),
      stop(4536, { align: "center" }),
      stop(7000, { align: "decimal", leader: "line" }),
      stop(31_680, { align: "right", leader: "dots" }),
    ];
    const outcome = validateDocumentV5(document([paragraph({ tabStops })]));
    expect(outcome).toMatchObject({ ok: true, doc: { nodes: [{ layout: { tabStops } }] } });
  });

  it("are refused as a whole when they are no list, empty or too many", () => {
    const many = Array.from({ length: MAX_TAB_STOPS + 1 }, (_, i) => stop(i + 1));
    expect(errors(many.slice(1))).toEqual([]);
    for (const wrong of [null, {}, "left", [], many])
      expect(errors(wrong)).toEqual([["$.nodes[0].layout.tabStops", "LAYOUT_TAB_STOPS_INVALID"]]);
  });

  it.each([
    ["one that is no object", [null], ""],
    ["an unknown alignment", [stop(1, { align: "bar" })], ".align"],
    ["an unknown leader", [stop(1, { leader: "heavy" })], ".leader"],
    ["a null leader", [stop(1, { leader: null })], ".leader"],
    ["a position on the margin", [stop(0)], ".position"],
    ["a position that is not whole", [stop(1.5)], ".position"],
    ["a position past the widest page", [stop(31_681)], ".position"],
  ])("name %s", (_, tabStops, field) => {
    expect(errors(tabStops)).toEqual([
      [`$.nodes[0].layout.tabStops[0]${field}`, "LAYOUT_TAB_STOPS_INVALID"],
    ]);
  });

  it("stand left to right, no two on one place, with no other key", () => {
    for (const second of [100, 99])
      expect(errors([stop(100), stop(second)])).toEqual([
        ["$.nodes[0].layout.tabStops[1].position", "LAYOUT_TAB_STOPS_INVALID"],
      ]);
    expect(errors([stop(100, { width: 1 })])).toEqual([
      ["$.nodes[0].layout.tabStops[0].width", "UNKNOWN_FIELD"],
    ]);
  });
});

describe("a horizontal rule", () => {
  it("is a block of v5 alone, with nothing but its id", () => {
    expect(validateDocumentV5(document([paragraph(), RULE])).ok).toBe(true);
    expect(errorsOf(validateDocumentV4(document([RULE], 4)) as never)).toEqual([
      ["$.nodes[0].type", "NODE_TYPE_INVALID"],
    ]);
    expect(errorsOf(validateDocumentV5(document([{ ...RULE, color: "red" }])))).toEqual([
      ["$.nodes[0].color", "UNKNOWN_FIELD"],
    ]);
    expect(errorsOf(validateDocumentV5(document([{ ...RULE, children: [] }])))).toEqual([
      ["$.nodes[0].children", "UNKNOWN_FIELD"],
    ]);
  });

  it("has no place in a box", () => {
    const box = { type: "box", id: id(3), kind: "example", children: [RULE] };
    expect(validateDocumentV5(document([box])).ok).toBe(false);
  });

  it("is no text of the work", () => {
    const blocks = (nodes: unknown[]) =>
      JSON.stringify(textBlocksOf(document(nodes) as never)).match(/Uvod/gu);
    expect(blocks([paragraph(), RULE])).toEqual(blocks([paragraph()]));
  });
});

describe("the steps", () => {
  const insert = (node: unknown) => [
    { stepType: "replace", from: 1, to: 1, slice: { content: [node] } },
  ];
  const rule = (attrs: object = {}) => ({
    type: "horizontalRule",
    attrs: { nodeId: null, ...attrs },
  });

  it("take a rule in both spellings, with no field and no content", () => {
    const read = parseEditStepsV5(insert(rule()));
    expect(read.ok).toBe(true);
    expect(parseEditStepsV5(insert({ type: "horizontalRule", nodeId: null }))).toEqual(read);
    expect(parseEditStepsV5(insert(rule({ width: 2 }))).ok).toBe(false);
    expect(parseEditStepsV5(insert({ ...rule(), content: [text] })).ok).toBe(false);
  });

  it("of v4 know no rule", () => {
    expect(JSON.stringify(parseEditStepsV4(insert(rule())))).toContain("invalid_node");
  });

  it("carry a paragraph with its tab stops, by the same rules as the document", () => {
    const put = (tabStops: unknown) =>
      parseEditStepsV5(
        insert({ type: "paragraph", attrs: { nodeId: null, layout: { tabStops } } }),
      );
    expect(put([stop(4536, { leader: "dashes" })]).ok).toBe(true);
    expect(put([stop(2), stop(1)]).ok).toBe(false);
  });
});
