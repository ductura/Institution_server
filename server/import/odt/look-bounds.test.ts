// What one style, span or cell of an ODT may add, counted in properties and elements, not timed.
import { describe, expect, it } from "vitest";

import { MAX_TAB_STOPS } from "../../domain/index.ts";

import { readXml, type XmlElement } from "../docx/index.ts";
import { ContentTooLarge } from "./convert.ts";
import { readLook } from "./docx-look.ts";
import { toDocxTree } from "./to-docx-tree.ts";

const NS =
  ["office", "text", "table", "style"]
    .map((name) => `xmlns:${name}="urn:oasis:names:tc:opendocument:xmlns:${name}:1.0"`)
    .join(" ") + ' xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';

const content = (body: string, automatic = ""): XmlElement => {
  const read = readXml(
    new TextEncoder().encode(
      `<office:document-content ${NS}><office:automatic-styles>${automatic}</office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`,
    ),
    { maxDepth: 128, maxAttributes: 2000 },
  );
  if (!read.ok) throw new Error(read.code);
  return read.root;
};

it("a paragraph repeats no more stops of its style than the document keeps, the nearest ones", () => {
  const stops = Array.from(
    { length: 200 },
    (_, at) => `<style:tab-stop style:position="${200 - at}pt"/>`,
  ).join("");
  const look = readLook(
    content(
      "",
      `<style:style style:name="P1" style:family="paragraph"><style:paragraph-properties><style:tab-stops>${stops}</style:tab-stops></style:paragraph-properties></style:style>`,
    ),
    null,
  );
  const tabs = look.paragraph("P1").props.find(({ local }) => local === "tabs");
  expect(tabs?.children).toHaveLength(MAX_TAB_STOPS);
  expect(JSON.stringify(tabs?.children[0])).toContain('"value":"20"');
});

it("a span takes over only the properties that are read", () => {
  const unknown = Array.from({ length: 500 }, (_, at) => `fo:x${at}="1" style:x${at}="1"`);
  const look = readLook(
    content(
      "",
      `<style:style style:name="T1" style:family="text"><style:text-properties fo:color="#112233" text:display="none" text:other="1" ${unknown.join(" ")}/></style:style>`,
    ),
    null,
  );
  expect([...look.textOver(new Map(), "T1")]).toEqual([
    ["color", "#112233"],
    ["display", "none"],
  ]);
});

describe("a repeated cell or row", () => {
  // 50 000 copies alone stay within the bound; what stands in each of them is counted too.
  const table = (rows: string, cells: string, inner: string) =>
    content(
      `<table:table><table:table-row${rows}><table:table-cell${cells}>${inner}</table:table-cell></table:table-row></table:table>`,
    );
  const COLUMNS = ' table:number-columns-repeated="50000"';
  const ROWS = ' table:number-rows-repeated="50000"';
  const MANY = "<text:p>" + "<text:span/>".repeat(50) + "</text:p>";

  it.each([
    ["cells", "", COLUMNS],
    ["rows", ROWS, ""],
  ])("counts what stands in the copies of %s", (_name, rows, cells) => {
    expect(toDocxTree(table(rows, cells, ""), null)).not.toBeNull();
    expect(() => toDocxTree(table(rows, cells, MANY), null)).toThrow(ContentTooLarge);
  });

  it("reads once what is not repeated", () => {
    expect(toDocxTree(table("", "", MANY.repeat(50)), null)).not.toBeNull();
  });
});
