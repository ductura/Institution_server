// ED-POB-101-SRV, 114, 116, 117, 121: an ODT as LibreOffice writes it, read into document v5. The
// round trip of our own export is in tests/export/odt-look-roundtrip.test.ts. Every package is
// built here in memory from invented text; no real document.
import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";

import { IMPORT_READ_LIMITS } from "../../contracts/index.ts";

import { NO_COMMENTS } from "../docx/index.ts";

import { prepareOdtImportV5 } from "./prepare-v5.ts";
import { readOdtV5 } from "./read-odt-v5.ts";
import { ODT_MIMETYPE } from "./signature.ts";

const HEAD = '<?xml version="1.0" encoding="UTF-8"?>';
const NS =
  ["office", "text", "table", "style", "script"]
    .map((name) => `xmlns:${name}="urn:oasis:names:tc:opendocument:xmlns:${name}:1.0"`)
    .join(" ") +
  ' xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0"' +
  ' xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"' +
  ' xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:xlink="http://www.w3.org/1999/xlink"';

const odt = (body: string, automatic = "", common = "", pages = "") =>
  zipSync({
    mimetype: [strToU8(ODT_MIMETYPE), { level: 0 }],
    "content.xml": strToU8(
      `${HEAD}<office:document-content ${NS}><office:automatic-styles>${automatic}</office:automatic-styles>` +
        `<office:body><office:text>${body}</office:text></office:body></office:document-content>`,
    ),
    "styles.xml": strToU8(
      `${HEAD}<office:document-styles ${NS}><office:styles>${common}</office:styles>${pages}</office:document-styles>`,
    ),
    "META-INF/manifest.xml": strToU8(
      `${HEAD}<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0"/>`,
    ),
  });

const read = (...parts: Parameters<typeof odt>) => {
  const result = readOdtV5(odt(...parts), IMPORT_READ_LIMITS);
  if (!result.ok) throw new Error(result.code);
  return result;
};
const codeOf = (...parts: Parameters<typeof odt>) => {
  const result = readOdtV5(odt(...parts), IMPORT_READ_LIMITS);
  return result.ok ? "ok" : result.code;
};

type Node = Record<string, unknown> & {
  children?: { type: string; text?: string; marks?: unknown[] }[];
};
const nodesOf = (...parts: Parameters<typeof odt>) => read(...parts).content.nodes as Node[];
const textOf = (node: Node) =>
  (node.children ?? [])
    .map((child) => (child.type === "hardBreak" ? "\n" : (child.text ?? "")))
    .join("");

const numbered = (attributes = "") =>
  `<text:list-style style:name="L1"><text:list-level-style-number text:level="1" style:num-format="1" style:num-suffix="."${attributes}/>` +
  '<text:list-level-style-number text:level="2" style:num-format="I" style:num-suffix="."/></text:list-style>';
const item = (text: string, attributes = "", after = "") =>
  `<text:list-item${attributes}><text:p>${text}</text:p>${after}</text:list-item>`;

describe("lists", () => {
  it("reads the format, the start and the level of a numbered list, and bullets", () => {
    const nodes = nodesOf(
      `<text:list text:style-name="L1">${item("prva", "", `<text:list>${item("unutra")}</text:list>`)}${item("druga")}</text:list>` +
        `<text:list text:style-name="L2">${item("točka")}</text:list>`,
      numbered(' text:start-value="3"') +
        '<text:list-style style:name="L2"><text:list-level-style-bullet text:level="1" text:bullet-char="–"/></text:list-style>',
    );
    expect(nodes.map((node) => [node.type, node.level ?? 0, node.start, textOf(node)])).toEqual([
      ["orderedItem", 0, 3, "prva"],
      ["orderedItem", 1, undefined, "unutra"],
      ["orderedItem", 0, undefined, "druga"],
      ["bulletItem", 0, undefined, "točka"],
    ]);
    expect(nodes[1]).toMatchObject({ listStyle: "upperRomanDot" });
  });

  it("only the first paragraph of an item is numbered", () => {
    const nodes = nodesOf(
      `<text:list text:style-name="L1"><text:list-item><text:p>stavka</text:p><text:p>nastavak</text:p></text:list-item></text:list>`,
      numbered(),
    );
    expect(nodes.map(({ type }) => type)).toEqual(["orderedItem", "paragraph"]);
  });

  it("an item keeps its number when a shown number or a page break stands before its text", () => {
    for (const before of ["<text:number>1.</text:number>", "<text:soft-page-break/>"]) {
      const [node] = nodesOf(
        `<text:list text:style-name="L1"><text:list-item>${before}<text:p>stavka</text:p></text:list-item></text:list>`,
        numbered(),
      );
      expect([node!.type, textOf(node!)]).toEqual(["orderedItem", "stavka"]);
    }
  });
});

describe("text", () => {
  it("collapses white space as OpenDocument says and keeps the spaces, tabs and breaks written", () => {
    const nodes = nodesOf(
      '<text:p>  Jedan\n   <text:span> dva</text:span><text:s text:c="2"/>tri<text:tab/>četiri<text:line-break/>pet</text:p>',
    );
    expect(textOf(nodes[0]!)).toBe("Jedan dva  tri\tčetiri\npet");
  });

  it("takes the marks from the style, its parents and the paragraph, and a span may take one off", () => {
    const style = (name: string, family: string, props: string, parent = "") =>
      `<style:style style:name="${name}" style:family="${family}"${parent}><style:text-properties ${props}/></style:style>`;
    const nodes = nodesOf(
      '<text:p text:style-name="P1">masno<text:span text:style-name="T1"> obično</text:span></text:p>',
      style("P1", "paragraph", 'fo:font-weight="bold"') +
        style("T1", "text", 'fo:font-weight="normal"'),
    );
    expect(nodes[0]!.children).toEqual([
      { type: "text", text: "masno", marks: ["bold", "imported"] },
      { type: "text", text: " obično", marks: ["imported"] },
    ]);
  });

  it("never puts a person, a comment or deleted text into the content", () => {
    const result = read(
      "<text:tracked-changes><text:changed-region><text:deletion><office:change-info><dc:creator>Iva Primjer</dc:creator></office:change-info><text:p>Obrisano</text:p></text:deletion></text:changed-region><text:changed-region><text:insertion/></text:changed-region></text:tracked-changes>" +
        "<text:p>Tekst<office:annotation><dc:creator>Iva Primjer</dc:creator><text:p>Komentar</text:p></office:annotation><text:author-name>Iva Primjer</text:author-name><text:sender-email>iva@primjer.invalid</text:sender-email></text:p>",
    );
    expect(JSON.stringify(result)).not.toMatch(/Iva|primjer|Obrisano|Komentar/u);
    expect(result.traces).toEqual([
      { traceKind: "comment", count: 1 },
      { traceKind: "deletion", count: 1 },
      { traceKind: "insertion", count: 1 },
    ]);
    expect(result.comments).toEqual(NO_COMMENTS);
  });

  it("leaves the shown number of a heading out, and does not count it as a field", () => {
    const { content, omitted } = read(
      '<text:h text:outline-level="1"><text:number>1.2</text:number>Uvod</text:h>',
    );
    expect(textOf(content.nodes[0] as Node)).toBe("Uvod");
    expect(omitted).toEqual([]);
  });

  it("never puts the name of the one who printed it into the content", () => {
    expect(
      JSON.stringify(read("<text:p>Tekst<text:printed-by>Iva Primjer</text:printed-by></text:p>")),
    ).not.toContain("Iva");
  });

  it("says that hidden text became visible", () => {
    const { content, formattingOmitted } = read(
      '<text:p>Vidi<text:span text:style-name="T1"> skriveno</text:span></text:p>',
      '<style:style style:name="T1" style:family="text"><style:text-properties text:display="none"/></style:style>',
    );
    expect(textOf(content.nodes[0] as Node)).toBe("Vidi skriveno");
    expect(formattingOmitted).toContainEqual({ kind: "hiddenText", count: 1 });
  });

  it("keeps the text of a link, never its target", () => {
    const result = read(
      '<text:p>Vidi <text:a xlink:href="https://ne-otvaraj.example.invalid/">ovdje</text:a>.</text:p>',
    );
    expect(textOf(result.content.nodes[0] as Node)).toBe("Vidi ovdje.");
    expect(JSON.stringify(result)).not.toContain("ne-otvaraj");
  });
});

it("counts what it leaves out: pictures, text boxes, endnotes, headers and footers", () => {
  const { omitted } = read(
    '<text:p>Tekst<draw:frame><draw:image xlink:href="Pictures/1.png"/></draw:frame><draw:frame><draw:text-box><text:p>U okviru</text:p></draw:text-box></draw:frame>' +
      '<text:note text:note-class="endnote"><text:note-citation>i</text:note-citation><text:note-body><text:p>Na kraju</text:p></text:note-body></text:note></text:p>',
    "",
    "",
    '<office:master-styles><style:master-page style:name="Standard"><style:header><text:p>Z</text:p></style:header><style:footer><text:p>P</text:p></style:footer></style:master-page></office:master-styles>',
  );
  expect(omitted).toEqual([
    { omittedKind: "endnote", count: 1 },
    { omittedKind: "headerFooter", count: 2 },
    { omittedKind: "image", count: 1 },
    { omittedKind: "textBox", count: 1 },
  ]);
});

describe("tables", () => {
  const cell = (text: string, attributes = "") =>
    `<table:table-cell${attributes}><text:p>${text}</text:p></table:table-cell>`;

  it("reads the header, merged cells and repeated empty ones", () => {
    const nodes = nodesOf(
      `<table:table><table:table-header-rows><table:table-row>${cell("A", ' table:number-columns-spanned="2"')}<table:covered-table-cell/>${cell("B")}</table:table-row></table:table-header-rows>` +
        `<table:table-row>${cell("1", ' table:number-rows-spanned="2"')}<table:table-cell table:number-columns-repeated="2"/></table:table-row>` +
        `<table:table-row><table:covered-table-cell/>${cell("2")}${cell("3")}</table:table-row></table:table>`,
    );
    expect(nodes.find(({ type }) => type === "table")).toMatchObject({
      header: true,
      rows: [
        ["A", "", "B"],
        ["1", "", ""],
        ["", "2", "3"],
      ],
    });
  });

  it("refuses rows and cells repeated past what the content holds", () => {
    const row = (attributes: string, inner: string) =>
      `<table:table><table:table-row${attributes}>${inner}</table:table-row></table:table>`;
    expect(codeOf(row(' table:number-rows-repeated="1000000"', cell("x")))).toBe(
      "CONTENT_TOO_LARGE",
    );
    expect(
      codeOf(
        row(
          ' table:number-rows-repeated="1000"',
          '<table:table-cell table:number-columns-repeated="1000000"/>',
        ),
      ),
    ).toBe("CONTENT_TOO_LARGE");
  });
});

it("refuses active content in the styles too", () => {
  expect(codeOf("<text:p>x</text:p>", "", "<office:scripts><script:event/></office:scripts>")).toBe(
    "MACRO_PRESENT",
  );
});

it("builds the manifest of an ODT as document v5, with what was left out", () => {
  const prepared = prepareOdtImportV5({
    bytes: odt("<text:p>Tekst</text:p>"),
    documentId: "dokument-izmisljeni",
    fileName: "C:\\rad\\seminar.odt",
    limits: IMPORT_READ_LIMITS,
  });
  expect(prepared).toMatchObject({
    ok: true,
    preview: {
      manifest: { fileFormat: "odt", contentSchemaVersion: 5, omitted: [], traces: [] },
      fileName: "seminar.odt",
    },
  });
});
