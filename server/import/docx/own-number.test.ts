// WORD-KRUG: the number our export puts before a heading stands under a hidden bookmark and is
// left out on a new import. Packages are built in memory with invented text.
import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";

import { IMPORT_READ_LIMITS } from "../../contracts/index.ts";

import { readDocx, readDocxV4 } from "./index.ts";

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const PKG = "http://schemas.openxmlformats.org/package/2006";
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml";

const pack = (body: string): Uint8Array =>
  zipSync({
    "[Content_Types].xml": strToU8(
      `${HEAD}<Types xmlns="${PKG}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="${TYPE}.document.main+xml"/></Types>`,
    ),
    "_rels/.rels": strToU8(
      `${HEAD}<Relationships xmlns="${PKG}/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="word/document.xml"/></Relationships>`,
    ),
    "word/document.xml": strToU8(`${HEAD}<w:document ${W}><w:body>${body}</w:body></w:document>`),
  });

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const marked = (inner: string) =>
  `<w:bookmarkStart w:id="200001" w:name="_DucturaNum1"/>${inner}<w:bookmarkEnd w:id="200001"/>`;
const paragraph = (inner: string, style = "") =>
  `<w:p>${style === "" ? "" : `<w:pPr><w:outlineLvl w:val="0"/></w:pPr>`}${inner}</w:p>`;

/** The text of every block of both readers: the preview and the confirmed import. */
function texts(body: string): string[][] {
  const v4 = readDocxV4(pack(body), IMPORT_READ_LIMITS, undefined, undefined, false, true);
  const v2 = readDocx(pack(body), IMPORT_READ_LIMITS);
  if (!v4.ok || !v2.ok) throw new Error("refused");
  return [v4.content.nodes, v2.content.nodes].map((nodes) =>
    (nodes as { children?: { text?: string }[] }[]).map((node) =>
      (node.children ?? []).map((child) => child.text ?? "").join(""),
    ),
  );
}

describe("a heading number of our own export", () => {
  it("is left out of a heading", () => {
    const body = paragraph(marked(run("2.1 ")) + run("Cilj"), "heading");
    expect(texts(body)).toEqual([["Cilj"], ["Cilj"]]);
  });

  it("stays when the paragraph is no longer a heading", () => {
    const body = paragraph(marked(run("2.1 ")) + run("Cilj"));
    expect(texts(body)).toEqual([["2.1 Cilj"], ["2.1 Cilj"]]);
  });

  it("stays when words were typed under the bookmark", () => {
    const body = paragraph(marked(run("2.1 Novi ")) + run("cilj"), "heading");
    expect(texts(body)).toEqual([["2.1 Novi cilj"], ["2.1 Novi cilj"]]);
  });

  it("is not taken from a bookmark of somebody else", () => {
    const body = paragraph(
      `<w:bookmarkStart w:id="1" w:name="_Toc1"/>${run("2.1 ")}<w:bookmarkEnd w:id="1"/>` +
        run("Cilj"),
      "heading",
    );
    expect(texts(body)).toEqual([["2.1 Cilj"], ["2.1 Cilj"]]);
  });
});
