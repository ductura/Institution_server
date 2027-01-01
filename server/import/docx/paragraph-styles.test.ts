// ED-POB-117-SRV: what the import does with a style a paragraph takes something away from, with
// styles based on one another, with odd numbers, and how often it reads a style. Invented text only.
import { describe, expect, it } from "vitest";

import { MAX_PARAGRAPH_STYLES } from "../../domain/index.ts";
import { cancelsStyle, createOwnStyles } from "./paragraph-styles.ts";
import { readXml, type XmlElement } from "./xml.ts";

const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const xml = (text: string): XmlElement => {
  const read = readXml(Buffer.from(text, "utf8"), { maxDepth: 64, maxAttributes: 64 });
  if (!read.ok) throw new Error(read.code);
  return read.root;
};
const style = (id: string, inner: string, name = id) =>
  `<w:style w:type="paragraph" w:customStyle="1" w:styleId="${id}"><w:name w:val="${name}"/>${inner}</w:style>`;
const styles = (...list: string[]) => xml(`<w:styles xmlns:w="${W}">${list.join("")}</w:styles>`);
const paragraph = (pPr: string, ...runs: string[]) =>
  xml(
    `<w:p xmlns:w="${W}"><w:pPr>${pPr}</w:pPr>${runs
      .map((rPr) => `<w:r><w:rPr>${rPr}</w:rPr><w:t>Izmišljeno</w:t></w:r>`)
      .join("")}</w:p>`,
  );
const BOX =
  '<w:pBdr><w:top w:val="single" w:sz="8"/></w:pBdr><w:shd w:val="clear" w:fill="FCF6C5"/>';
const PARENT = style("Roditelj", `<w:pPr>${BOX}</w:pPr><w:rPr><w:b/></w:rPr>`);
const child = (id: string, inner: string) => style(id, `<w:basedOn w:val="Roditelj"/>${inner}`);
const of = (root: XmlElement, id: string) => createOwnStyles(root, undefined).of(id);

describe("a style based on another", () => {
  const root = styles(
    PARENT,
    child("Obicno", '<w:rPr><w:b w:val="0"/></w:rPr>'),
    child("Kurziv", "<w:rPr><w:i/></w:rPr>"),
    child("Bez", '<w:pPr><w:pBdr><w:top w:val="nil"/></w:pBdr><w:shd w:fill="auto"/></w:pPr>'),
  );

  it("takes each mark, the border and the shading from the nearest style that says it", () => {
    expect(of(root, "Obicno")?.marks).toBeUndefined();
    expect(of(root, "Kurziv")?.marks).toEqual(["bold", "italic"]);
    expect(of(root, "Kurziv")?.layout?.border).toBeDefined();
    expect(of(root, "Bez")?.layout).toBeUndefined();
    expect(of(root, "Bez")?.marks).toEqual(["bold"]);
  });
});

describe("a paragraph that takes something of its style away", () => {
  const own = of(styles(PARENT), "Roditelj")!;

  it.each([
    ["bold of a part of the text", paragraph("", "", '<w:b w:val="0"/>')],
    ["the border", paragraph('<w:pBdr><w:top w:val="nil"/></w:pBdr>', "")],
    ["the shading", paragraph('<w:shd w:val="clear" w:fill="auto"/>', "")],
  ])("cannot keep it: %s", (_, element) => {
    expect(cancelsStyle(element, own)).toBe(true);
  });

  it.each([
    ["nothing of its own", paragraph("", "")],
    ["a mark added", paragraph("", "<w:i/>")],
    ["a mark the style does not set turned off", paragraph("", '<w:i w:val="0"/>')],
  ])("keeps it: %s", (_, element) => {
    expect(cancelsStyle(element, own)).toBe(false);
  });
});

describe("odd values", () => {
  it.each(["-0", "", "0x10", "1e3"])("reads %j as no or zero length, never -0", (value) => {
    const root = styles(
      style(
        "Cudan",
        `<w:pPr><w:spacing w:before="${value}"/><w:ind w:left="${value}" w:hanging="${value}"/></w:pPr>`,
      ),
    );
    const read = of(root, "Cudan");
    expect(read).toBeDefined();
    expect(Object.values(read?.layout ?? {}).some((one) => Object.is(one, -0))).toBe(false);
    expect(read?.indent ?? 0).toBe(0);
  });

  it("gives no style whose name is longer than the contract takes", () => {
    expect(of(styles(style("S", "", "😀".repeat(30))), "S")).toBeDefined();
    expect(of(styles(style("S", "", "😀".repeat(31))), "S")).toBeUndefined();
  });
});

/** The same tree, counting how often the children of each style are looked through. */
function counted(root: XmlElement) {
  const reads = new Map<number, number>();
  const children = root.children.map((element, index) => {
    if (typeof element === "string") return element;
    return {
      ...element,
      get children() {
        reads.set(index, (reads.get(index) ?? 0) + 1);
        return element.children;
      },
    };
  });
  return { root: { ...root, children }, reads };
}

describe("reading the styles of a file", () => {
  it("reads each style once, and none past the limit", () => {
    const parents = Array.from({ length: 10 }, (_, i) =>
      style(`P${i}`, i === 9 ? "" : `<w:basedOn w:val="P${i + 1}"/>`),
    );
    const own = Array.from({ length: MAX_PARAGRAPH_STYLES + 20 }, (_, i) =>
      style(`S${i}`, '<w:basedOn w:val="P0"/>'),
    );
    const { root, reads } = counted(styles(...parents, ...own));
    const found = createOwnStyles(root, undefined);
    for (let turn = 0; turn < 3; turn += 1)
      for (let i = 0; i < own.length; i += 1) found.of(`S${i}`);
    expect(found.all()).toHaveLength(MAX_PARAGRAPH_STYLES);
    // The name, the parent, the run and the paragraph properties: one look for each.
    expect(Math.max(...reads.values())).toBe(4);
    // A chain is followed ten styles deep: the style itself and nine parents.
    expect(reads.size).toBe(9 + MAX_PARAGRAPH_STYLES);
  });
});
