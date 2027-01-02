// ED-POB-35-SRV: which captions become the title of their figure, and which stay paragraphs.
import { describe, expect, it } from "vitest";

import type { DocumentNodeV5 } from "../../domain/index.ts";

import { withCaptions } from "./captions.ts";

const IMAGE = { type: "image", attachmentId: "a", attachmentSha256: "b" };
const TABLE = { type: "table", rows: [["1"]], header: false };
const p = (text: string, more: object = {}, marks: unknown[] = ["imported"]) => ({
  type: "paragraph",
  children: text === "" ? [] : [{ type: "text", text, marks }],
  ...more,
});
/** The types of the blocks after the pass, a figure with its title. */
const pass = (blocks: object[], kept: string[] = [], captions?: string[], left: string[] = []) => {
  const nodes = blocks.map((block, n) => ({
    ...block,
    id: `n${n}`,
  })) as unknown as DocumentNodeV5[];
  return withCaptions(
    nodes,
    new Set(captions ?? nodes.map(({ id }) => id)),
    new Set(kept),
    new Set(left),
  ).map((node) => ("title" in node ? `${node.type}: ${node.title}` : node.type));
};

describe("captions of a DOCX", () => {
  it("become the title of the picture above or the table on either side", () => {
    expect(
      pass([
        IMAGE,
        p("Slika 1. Hrast u jesen"),
        p("Tablica 1: Stabla"),
        TABLE,
        TABLE,
        p("Table 2 Trees"),
        IMAGE,
        p("Figure 2. An oak"),
      ]),
    ).toEqual(["image: Hrast u jesen", "table: Stabla", "table: Trees", "image: An oak"]);
  });

  it("find their figure by the number between two of them", () => {
    expect(pass([IMAGE, p("Slika 2. Druga"), IMAGE])).toEqual(["image", "image: Druga"]);
  });

  it.each([
    ["another number", p("Slika 2. Hrast")],
    ["a number by chapter", p("Slika 1.1. Hrast")],
    ["no number", p("Slika: Hrast")],
    ["no title", p("Slika 1.")],
    ["the label of a table", p("Tablica 1. Hrast")],
    ["the source", p("Izvor: izmišljeni podaci")],
    ["formatting a title cannot hold", p("Slika 1. Hrast", {}, ["italic", "imported"])],
    ["a page break", p("Slika 1. Hrast", { layout: { pageBreakBefore: true } })],
    ["more than a title can hold", p(`Slika 1. ${"h".repeat(501)}`)],
    ["a footnote", p("", { children: [{ type: "footnote", text: "f" }] })],
  ])("stay a paragraph with %s", (_, caption) => {
    expect(pass([IMAGE, caption])).toEqual(["image", "paragraph"]);
  });

  it("stay a paragraph away from a figure, under a comment or outside the style", () => {
    const apart = [IMAGE, p("Tekst"), p("Slika 1. Hrast")];
    expect(pass(apart, [], ["n2"])).toEqual(["image", "paragraph", "paragraph"]);
    expect(pass([IMAGE, p("Slika 1. Hrast")], ["n1"])).toEqual(["image", "paragraph"]);
    expect(pass([IMAGE, p("Slika 1. Hrast")], [], [])).toEqual(["image", "paragraph"]);
  });

  it("take a dash after the number for a separator", () => {
    expect(pass([IMAGE, p("Slika 1 – Hrast")])).toEqual(["image: Hrast"]);
  });

  it("stay paragraphs when a figure of their kind was left out", () => {
    const blocks = [p("Slika 1. Prva"), IMAGE, p("Slika 2. Druga"), p("Tablica 1. Stabla"), TABLE];
    const without = (...left: string[]) => pass(blocks, [], undefined, left);
    const pictures = ["paragraph", "image", "paragraph", "table: Stabla"];
    expect(without("image")).toEqual(pictures);
    expect(without("textBox")).toEqual(pictures);
    expect(without("table")).toEqual(["image: Prva", "paragraph", "paragraph", "table"]);
  });

  it("give a figure only one title", () => {
    expect(pass([p("Tablica 1. Prva"), TABLE, p("Tablica 1. Druga")])).toEqual([
      "table: Prva",
      "paragraph",
    ]);
  });
});
