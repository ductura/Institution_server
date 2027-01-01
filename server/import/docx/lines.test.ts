// ED-POB-101-SRV, ED-POB-121-SRV: line breaks, tabs, tab stops and horizontal rules of a DOCX, read
// only for the routes that publish them. Invented text only.
import { describe, expect, it } from "vitest";

import { validateDocumentV5 } from "../../domain/index.ts";
import { convertDocumentV4 } from "./convert-v4.ts";
import { W_NS } from "./convert.ts";
import { readXml, type XmlElement } from "./xml.ts";

const NS = `xmlns:w="${W_NS}" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office"`;
const xml = (text: string): XmlElement => {
  const read = readXml(new TextEncoder().encode(text), { maxDepth: 128, maxAttributes: 2000 });
  if (!read.ok) throw new Error(read.code);
  return read.root;
};
type Block = { type: string; children?: { type: string; text?: string }[]; layout?: object };
function read(body: string, { lines = true, styles = "" } = {}) {
  const parts = {
    document: xml(`<w:document ${NS}><w:body>${body}</w:body></w:document>`),
    styles: xml(`<w:styles ${NS}>${styles}</w:styles>`),
    comments: null,
    footnotes: null,
    numbering: null,
    headersFooters: 0,
    image: () => null,
  };
  const out = convertDocumentV4(
    parts,
    undefined,
    undefined,
    undefined,
    true,
    false,
    false,
    undefined,
    lines,
  );
  if (out === null || typeof out === "string") throw new Error(String(out));
  expect(validateDocumentV5({ schemaVersion: 5, sources: [], nodes: out.nodes })).toMatchObject({
    ok: true,
  });
  return { nodes: out.nodes as unknown as Block[], lost: out.formattingOmitted };
}
/** The text of a block, a line break as "/". */
const line = ({ type, children = [] }: Block) =>
  `${type}: ${children.map((child) => (child.type === "hardBreak" ? "/" : child.text)).join("")}`;
const t = (text: string) => `<w:t xml:space="preserve">${text}</w:t>`;
const p = (run: string, pPr = "") => `<w:p><w:pPr>${pPr}</w:pPr><w:r>${run}</w:r></w:p>`;
const named = (style: string) => `<w:pStyle w:val="${style}"/>`;
const tab = (pos: number, val = "left", more = "") =>
  `<w:tab w:val="${val}" ${more} w:pos="${pos}"/>`;
const tabs = (...list: string[]) => `<w:tabs>${list.join("")}</w:tabs>`;
const TAB_STYLE = `<w:style w:type="paragraph" w:customStyle="1" w:styleId="S"><w:name w:val="S"/><w:pPr>${tabs(tab(100), tab(200))}</w:pPr></w:style>`;
const HEADING = `<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/></w:style>`;

describe("a line break", () => {
  it("stays in the text of a paragraph and a heading, also a carriage return", () => {
    const { nodes, lost } = read(
      p(`${t("a")}<w:br/>${t("b")}<w:cr/><w:br w:type="textWrapping"/>${t("c")}`) +
        p(`${t("d")}<w:br/>${t("e")}`, named("Heading1")),
      { styles: HEADING },
    );
    expect(nodes.map(line)).toEqual(["paragraph: a/b//c", "heading: d/e"]);
    expect(lost).toEqual([]);
  });

  it("is not one where the page or the column turns: that is a space, and is counted", () => {
    const { nodes, lost } = read(
      p(`${t("a")}<w:br w:type="page"/>${t("b")}<w:br w:type="column"/>${t("c")}`),
    );
    expect(nodes.map(line)).toEqual(["paragraph: a b c"]);
    expect(lost).toEqual([{ kind: "pageBreak", count: 2 }]);
  });

  it("stays a space in a table cell, and is counted there", () => {
    const cell = `<w:tc>${p(`${t("a")}<w:br/>${t("b")}`)}</w:tc>`;
    const { nodes, lost } = read(`<w:tbl><w:tr>${cell}</w:tr></w:tbl>`);
    expect(JSON.stringify(nodes)).toContain('"a b"');
    expect(lost).toEqual([{ kind: "lineBreak", count: 1 }]);
  });

  it("alone makes no heading", () => {
    const { nodes } = read(p(t("x")) + p("<w:br/>", named("Heading1")), { styles: HEADING });
    expect(nodes.map(({ type }) => type)).not.toContain("heading");
  });
});

describe("tabs", () => {
  it("stay in the text, with the stops in their order", () => {
    const { nodes, lost } = read(
      p(
        `${t("Uvod")}<w:tab/>${t("3")}`,
        tabs(
          tab(900, "end", 'w:leader="dot"'),
          tab(300, "decimal", 'w:leader="hyphen"'),
          tab(500, "bar"),
        ),
      ),
    );
    expect(nodes.map(line)).toEqual(["paragraph: Uvod\t3"]);
    expect(nodes[0]!.layout).toEqual({
      tabStops: [
        { align: "decimal", leader: "dashes", position: 300 },
        { align: "right", leader: "dots", position: 900 },
      ],
    });
    expect(lost).toEqual([]);
  });

  it("add to those of the style, which a clear takes away", () => {
    const { nodes } = read(
      p(t("a"), named("S")) +
        p(t("b"), named("S") + tabs(tab(200, "clear"), tab(300, "right"))) +
        p(t("c"), named("S") + tabs(tab(100, "clear"), tab(200, "clear"))),
      { styles: TAB_STYLE },
    );
    expect(nodes[0]!.layout).toBeUndefined();
    expect(nodes[1]).toMatchObject({
      layout: {
        tabStops: [
          { align: "left", position: 100 },
          { align: "right", position: 300 },
        ],
      },
    });
    // No stop is left, which the document cannot say over a style: the paragraph goes without it.
    expect(nodes[2]).not.toHaveProperty("style");
    expect(nodes[2]).not.toHaveProperty("layout");
  });

  it("outside the page or past the most the document takes are left out", () => {
    const many = Array.from({ length: 25 }, (_, i) => tab(i + 1));
    const { nodes } = read(
      p(t("a"), tabs(tab(-5), tab(0), tab(40_000))) + p(t("b"), tabs(...many)),
    );
    expect(nodes[0]!.layout).toBeUndefined();
    expect((nodes[1]!.layout as { tabStops: unknown[] }).tabStops).toHaveLength(20);
  });
});

describe("a horizontal rule", () => {
  const VML = `<w:pict><v:rect o:hr="t"/></w:pict>`;
  it("is an empty paragraph of its style, and the line Word draws for three hyphens", () => {
    const { nodes } = read(p(t("a")) + p("", named("HorizontalLine")) + p(VML) + p(t("b")));
    expect(nodes.map(({ type }) => type).filter((type) => type !== "paragraph")).toEqual([
      "horizontalRule",
      "horizontalRule",
    ]);
  });

  it("does not take away the text of a paragraph of that style", () => {
    const { nodes } = read(p(t("a"), named("HorizontalLine")));
    expect(nodes.map(line)).toEqual(["paragraph: a"]);
  });
});

it("reads none of it for the routes published before", () => {
  const { nodes, lost } = read(
    p(`${t("a")}<w:br/>${t("b")}<w:tab/>${t("c")}`, tabs(tab(100))) +
      p("", named("HorizontalLine")) +
      p(t("d")),
    { lines: false },
  );
  expect(nodes.map(line)).toEqual(["paragraph: a b c", "paragraph: ", "paragraph: d"]);
  expect(nodes[0]!.layout).toBeUndefined();
  expect(lost).toEqual([
    { kind: "lineBreak", count: 1 },
    { kind: "tab", count: 1 },
  ]);
});
