// UVOZ-DOCX-FUSNOTE-SRV (ADR docs/adr/import-manifest-v2.md §5): the DOCX
// reader into document v4 carries footnotes as footnote atoms and tables as
// tables, and counts what the content leaves out. The v2 reader of the same
// bytes stays as it was. Every package is built here in memory from invented
// text; no binary file and no real document is used.
import { createHash } from "node:crypto";

import { strToU8, zipSync, type Zippable } from "fflate";
import { describe, expect, it } from "vitest";

import { IMPORT_READ_LIMITS, parseImportManifestV2Text } from "../../contracts/index.ts";
import {
  canonicalizeJcs,
  MAX_TABLE_CELLS,
  MAX_TABLE_CELL_CODE_POINTS,
} from "../../domain/index.ts";

import { convertDocumentV4 } from "./convert-v4.ts";
import { prepareDocxImportV4, readDocx, readDocxV4 } from "./index.ts";
import { readPackage } from "./package.ts";
import { openZip } from "./zip.ts";

const W_URI = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const W = `xmlns:w="${W_URI}"`;
const R_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const MAIN = "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml";

const run = (text: string, rPr = "") =>
  `<w:r>${rPr === "" ? "" : `<w:rPr>${rPr}</w:rPr>`}<w:t xml:space="preserve">${text}</w:t></w:r>`;
const para = (inner: string, pPr = "") =>
  `<w:p>${pPr === "" ? "" : `<w:pPr>${pPr}</w:pPr>`}${inner}</w:p>`;
const note = (id: string) => `<w:r><w:footnoteReference w:id="${id}"/></w:r>`;
const cell = (inner: string, tcPr = "") =>
  `<w:tc>${tcPr === "" ? "" : `<w:tcPr>${tcPr}</w:tcPr>`}${inner}</w:tc>`;
const row = (inner: string, trPr = "") =>
  `<w:tr>${trPr === "" ? "" : `<w:trPr>${trPr}</w:trPr>`}${inner}</w:tr>`;
const table = (inner: string) => `<w:tbl><w:tblPr/><w:tblGrid/>${inner}</w:tbl>`;
const rel = (id: string, type: string, target: string) =>
  `<Relationship Id="${id}" Type="${R_NS}/${type}" Target="${target}"/>`;
const rels = (inner: string) =>
  `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${inner}</Relationships>`;
const footnotesXml = (notes: string) =>
  `${HEAD}<w:footnotes ${W}>` +
  '<w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote>' +
  '<w:footnote w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:footnote>' +
  `${notes}</w:footnotes>`;
const footnote = (id: string, inner: string) => `<w:footnote w:id="${id}">${inner}</w:footnote>`;

type Options = {
  readonly documentRels?: string;
  readonly extra?: Zippable;
  readonly ns?: string;
  readonly level?: 0 | 6;
};

function pack(body: string, options: Options = {}): Uint8Array {
  const types =
    `${HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    `<Override PartName="/word/document.xml" ContentType="${MAIN}"/></Types>`;
  return zipSync(
    {
      "[Content_Types].xml": strToU8(types),
      "_rels/.rels": strToU8(rels(rel("rId1", "officeDocument", "word/document.xml"))),
      "word/document.xml": strToU8(
        `${HEAD}<w:document ${W} ${options.ns ?? ""}><w:body>${body}<w:sectPr/></w:body></w:document>`,
      ),
      "word/_rels/document.xml.rels": strToU8(rels(options.documentRels ?? "")),
      ...options.extra,
    },
    { level: options.level ?? 6 },
  );
}

/** A package with a footnotes part. */
const withNotes = (body: string, notes: string, more: Options = {}) =>
  pack(body, {
    ...more,
    documentRels: rel("rId5", "footnotes", "footnotes.xml") + (more.documentRels ?? ""),
    extra: { "word/footnotes.xml": strToU8(footnotesXml(notes)), ...more.extra },
  });

let counter = 0;
const uuid = () => {
  counter += 1;
  return `00000000-0000-4000-8000-${counter.toString(16).padStart(12, "0")}`;
};
const limits = IMPORT_READ_LIMITS;

function readOk(bytes: Uint8Array) {
  counter = 0;
  const read = readDocxV4(bytes, limits, uuid);
  if (!read.ok) throw new Error(`refused: ${read.code}`);
  return read;
}
const imported = (text: string, marks: string[] = []) => ({
  type: "text",
  text,
  marks: [...marks, "imported"],
});

describe("convertDocumentV4: output size", () => {
  it("counts emitted content, including notes, escaped text and a table, at the exact limit", () => {
    const bytes = withNotes(
      para(run("Članak &quot;A&quot;") + note("1")) +
        table(row(cell(para(run("List")))) + row(cell(para(run("Trava"))))) +
        para(run("Kraj")),
      footnote("1", para(run("Bilješka."))),
    );
    const expectedSize = Buffer.byteLength(readOk(bytes).contentCanonical, "utf8");
    const archive = openZip(bytes, limits);
    if (!archive.ok) throw new Error(`fixture rejected: ${archive.code}`);
    const pkg = readPackage(archive.archive, limits, { footnotes: true });
    if (!pkg.ok) throw new Error(`fixture rejected: ${pkg.code}`);

    expect(convertDocumentV4(pkg.parts, uuid, expectedSize)).toMatchObject({
      nodes: [{ type: "paragraph" }, { type: "table" }, { type: "paragraph" }],
    });
    expect(convertDocumentV4(pkg.parts, uuid, expectedSize - 1)).toBe("CONTENT_TOO_LARGE");
  });

  it("stops walking the document when a small test budget is exceeded", () => {
    const first = para(run("Prvi odlomak"));
    const bytes = pack(first + para(run("Drugi odlomak")) + para(run("Treći odlomak")));
    const expectedSize = Buffer.byteLength(readOk(pack(first)).contentCanonical, "utf8");
    const archive = openZip(bytes, limits);
    if (!archive.ok) throw new Error(`fixture rejected: ${archive.code}`);
    const pkg = readPackage(archive.archive, limits, { footnotes: true });
    if (!pkg.ok) throw new Error(`fixture rejected: ${pkg.code}`);
    counter = 0;
    expect(convertDocumentV4(pkg.parts, uuid, expectedSize)).toBe("CONTENT_TOO_LARGE");
    expect(counter).toBe(1);
  });
});

it("keeps single underlining only in v4 and respects an explicit reset", () => {
  const bytes = pack(
    para(
      run("A", '<w:b/><w:i/><w:u w:val="single"/>') + run("B", '<w:b/><w:i/><w:u w:val="none"/>'),
    ),
  );
  expect(readOk(bytes).content.nodes).toMatchObject([
    {
      children: [imported("A", ["bold", "italic", "underline"]), imported("B", ["bold", "italic"])],
    },
  ]);
  const v2 = readDocx(bytes, limits);
  expect(v2.ok).toBe(true);
  if (!v2.ok) return;
  expect(v2.content.nodes).toMatchObject([
    { children: [{ text: "AB", marks: ["bold", "italic"] }] },
  ]);
});

describe("readDocxV4: footnotes", () => {
  const bytes = withNotes(
    para(run("Kompost se zrije ") + note("1") + run(" tri mjeseca.", "<w:i/>")),
    footnote(
      "1",
      para("<w:r><w:footnoteRef/></w:r>" + run(" Izmišljeni izvor, str. 4.")) +
        para(run("Drugi odlomak bilješke.")),
    ),
  );

  it("carries a footnote reference as a footnote atom with the plain text of the note", () => {
    const read = readOk(bytes);
    expect(read.content.schemaVersion).toBe(4);
    expect(read.content.nodes).toEqual([
      {
        type: "paragraph",
        id: "00000000-0000-4000-8000-000000000001",
        children: [
          imported("Kompost se zrije "),
          { type: "footnote", text: "Izmišljeni izvor, str. 4. Drugi odlomak bilješke." },
          imported(" tri mjeseca.", ["italic"]),
        ],
      },
    ]);
    expect(read.omitted).toEqual([]);
    expect(read.contentCanonical).toBe(canonicalizeJcs(read.content));
  });

  it("the v2 reader of the same bytes stays without the footnote", () => {
    const v2 = readDocx(bytes, limits);
    expect(v2.ok).toBe(true);
    if (!v2.ok) return;
    expect(JSON.stringify(v2.content)).not.toContain("footnote");
    expect(v2.content.schemaVersion).toBe(2);
  });

  it("counts a footnote it cannot carry: in a heading, unknown, empty or too long", () => {
    const long = "a".repeat(2001);
    const read = readOk(
      withNotes(
        para(run("Naslov") + note("1"), '<w:outlineLvl w:val="0"/>') +
          para(run("Tekst") + note("9") + note("2") + note("3") + note("4")),
        footnote("1", para(run("Bilješka u naslovu."))) +
          footnote("2", para(run("   "))) +
          footnote("3", para(run(long))) +
          footnote("4", para(run("Ova ostaje."))),
      ),
    );
    expect(read.content.nodes.map((n) => ("children" in n ? n.children : null))).toEqual([
      [imported("Naslov")],
      [imported("Tekst"), { type: "footnote", text: "Ova ostaje." }],
    ]);
    expect(read.omitted).toEqual([{ omittedKind: "footnote", count: 4 }]);
  });

  it("refuses a broken footnotes part, which the v2 reader never opens", () => {
    const broken = pack(para(run("Tekst") + note("1")), {
      documentRels: rel("rId5", "footnotes", "footnotes.xml"),
      extra: { "word/footnotes.xml": strToU8(`${HEAD}<w:footnotes ${W}><w:footnote>`) },
    });
    expect(readDocx(broken, limits).ok).toBe(true);
    const v4 = readDocxV4(broken, limits);
    expect(v4.ok).toBe(false);
  });

  it("does not count the traces of a footnote, as v1 never read them", () => {
    const tracked = withNotes(
      para(run("Tekst") + note("1")),
      footnote(
        "1",
        para('<w:ins w:id="7" w:author="Iva Izmišljena">' + run("umetnuto") + "</w:ins>"),
      ),
    );
    expect(readOk(tracked).traces).toEqual([]);
    const v2 = readDocx(tracked, limits);
    expect(v2.ok && v2.traces).toEqual([]);
  });
});

describe("readDocxV4: tables", () => {
  it("carries a table as a v4 table with a header row; v2 reads it as paragraphs", () => {
    const bytes = pack(
      table(
        row(cell(para(run("Ulaz"))) + cell(para(run("Masa"))), "<w:tblHeader/>") +
          row(cell(para(run("Lišće")) + para(run("i trava"))) + cell(para(run("12 kg")))),
      ),
    );
    const read = readOk(bytes);
    expect(read.content.nodes).toEqual([
      {
        type: "table",
        id: "00000000-0000-4000-8000-000000000001",
        rows: [
          ["Ulaz", "Masa"],
          ["Lišće i trava", "12 kg"],
        ],
        header: true,
        stripes: false,
        landscape: false,
      },
    ]);
    expect(read.omitted).toEqual([]);
    const v2 = readDocx(bytes, limits);
    expect(v2.ok && v2.content.nodes.map((n) => n.type)).toEqual([
      "paragraph",
      "paragraph",
      "paragraph",
      "paragraph",
      "paragraph",
    ]);
  });

  it("turns gridSpan and vMerge into merges and pads a short row", () => {
    const read = readOk(
      pack(
        table(
          row(cell(para(run("Spojeno")), '<w:gridSpan w:val="00002"/>') + cell(para(run("C")))) +
            row(cell(para(run("Gore")), '<w:vMerge w:val="restart"/>') + cell(para(run("B2")))) +
            row(cell(para(run("dolje")), "<w:vMerge/>") + cell(para(run("B3")))) +
            row(cell(para(run("D")))),
        ),
      ),
    );
    expect(read.content.nodes[0]).toMatchObject({
      type: "table",
      rows: [
        ["Spojeno", "", "C"],
        ["Gore dolje", "B2", ""],
        ["", "B3", ""],
        ["D", "", ""],
      ],
      header: false,
      merges: [
        { row: 0, column: 0, rowSpan: 1, columnSpan: 2 },
        { row: 1, column: 0, rowSpan: 2, columnSpan: 1 },
      ],
    });
  });

  it("reads a table v4 cannot hold as paragraphs and counts it, each field once", () => {
    const long = "b".repeat(MAX_TABLE_CELL_CODE_POINTS + 1);
    const field = '<w:fldSimple w:instr="PAGE">' + run("3") + "</w:fldSimple>";
    const read = readOk(
      pack(
        table(
          row(
            cell(para(run(long))) +
              cell(para('<w:del w:id="1"><w:r><w:delText>x</w:delText></w:r></w:del>' + field)),
          ),
        ),
      ),
    );
    expect(read.content.nodes.map((n) => n.type)).toEqual(["paragraph", "paragraph"]);
    expect(read.omitted).toEqual([
      { omittedKind: "field", count: 1 },
      { omittedKind: "table", count: 1 },
    ]);
    expect(read.traces).toEqual([{ traceKind: "deletion", count: 1 }]);
  });

  it("falls back on a one-cell table with an unsupported grid span or row offset", () => {
    const beyondGrid = MAX_TABLE_CELLS * 10;
    const text = para(run("Ćelija"));
    const examples = [
      row(cell(text, `<w:gridSpan w:val="${beyondGrid}"/>`)),
      row(cell(text), `<w:gridBefore w:val="${beyondGrid}"/>`),
      row(cell(text), `<w:gridAfter w:val="${beyondGrid}"/>`),
    ];
    for (const example of examples) {
      const read = readOk(pack(table(example)));
      expect(read.content.nodes[0]).toMatchObject({
        type: "paragraph",
        children: [imported("Ćelija")],
      });
      expect(read.omitted).toEqual([{ omittedKind: "table", count: 1 }]);
    }
  });

  it("normalizes the joined text of a cell", () => {
    const read = readOk(pack(table(row(cell(para(run("c") + run("\u030caj")))))));
    expect(read.content.nodes[0]).toMatchObject({ type: "table", rows: [["čaj"]] });
    expect(read.omitted).toEqual([]);
  });

  it("reads a table wider than v4 allows as paragraphs, without building its grid", () => {
    const wide = table(
      row(cell(para(run("A")), '<w:gridSpan w:val="9999"/>').repeat(10)).repeat(1000),
    );
    const started = Date.now();
    const read = readOk(pack(wide, { level: 0 }));
    expect(Date.now() - started).toBeLessThan(2000);
    expect(read.content.nodes.every((n) => n.type === "paragraph")).toBe(true);
    expect(read.omitted).toEqual([{ omittedKind: "table", count: 1 }]);
  });

  it("flattens a nested table into its cell and counts it; a footnote in a cell is counted", () => {
    const read = readOk(
      withNotes(
        table(
          row(
            cell(para(run("Vanjska")) + table(row(cell(para(run("unutarnja")))))) +
              cell(para(run("s bilješkom") + note("1"))),
          ),
        ),
        footnote("1", para(run("Bilješka."))),
      ),
    );
    expect(read.content.nodes[0]).toMatchObject({ rows: [["Vanjska unutarnja", "s bilješkom"]] });
    expect(read.omitted).toEqual([
      { omittedKind: "footnote", count: 1 },
      { omittedKind: "table", count: 1 },
    ]);
  });
});

describe("readDocxV4: what the content leaves out", () => {
  const MC = 'xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"';
  const WPS = 'xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"';
  const M = 'xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"';
  const imageDrawing = '<w:drawing><wp:inline xmlns:wp="urn:invented"/></w:drawing>';
  const image = "<w:r>" + imageDrawing + "</w:r>";
  const boxDrawing =
    "<w:drawing><wps:wsp><wps:txbx><w:txbxContent>" +
    para(run("Okvir")) +
    "</w:txbxContent></wps:txbx></wps:wsp></w:drawing>";
  const alternateGraphic = (choice: string, fallback: string) =>
    '<w:r><mc:AlternateContent><mc:Choice Requires="wps">' +
    choice +
    "</mc:Choice>" +
    "<mc:Fallback>" +
    fallback +
    "</mc:Fallback></mc:AlternateContent></w:r>";
  const textBox = alternateGraphic(boxDrawing, "<w:pict/>");
  const complexField =
    '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>DATE</w:instrText></w:r>' +
    '<w:r><w:fldChar w:fldCharType="separate"/></w:r>' +
    run("1. 12. 2026.") +
    '<w:r><w:fldChar w:fldCharType="end"/></w:r>';
  const comments =
    `${HEAD}<w:comments ${W}>` +
    '<w:comment w:id="0"><w:p><w:r><w:t>Prvi.</w:t></w:r></w:p></w:comment>' +
    '<w:comment w:id="1"><w:p><w:r><w:t>Drugi.</w:t></w:r></w:p></w:comment>' +
    "</w:comments>";

  it("reads an equation in alternate content once and a direct equation once (FORM-OMML-UVOZ-SRV)", () => {
    const equation = "<m:oMath><m:r><m:t>x</m:t></m:r></m:oMath>";
    const alternate =
      "<mc:AlternateContent>" +
      `<mc:Choice Requires="m"><m:oMathPara>${equation}</m:oMathPara></mc:Choice>` +
      `<mc:Fallback>${equation}</mc:Fallback></mc:AlternateContent>`;
    const read = readOk(pack(para(alternate + equation), { ns: `${MC} ${M}` }));
    expect(read.omitted).toEqual([]);
    expect(read.content.nodes).toMatchObject([
      { type: "formula", tex: "x" },
      { type: "paragraph", children: [{ type: "inlineFormula", tex: "x" }] },
    ]);
  });

  it("counts each separate image in the selected alternate representation only", () => {
    const picture = "<w:pict/>";
    const read = readOk(
      pack(para(alternateGraphic(imageDrawing + picture, picture + picture)), { ns: MC }),
    );
    expect(read.omitted).toEqual([{ omittedKind: "image", count: 2 }]);
  });

  it("counts an image and a text box separately without counting their fallback or nested wrapper twice", () => {
    const object = "<w:object><w:pict/></w:object>";
    const read = readOk(
      pack(para(alternateGraphic(object + boxDrawing, imageDrawing + boxDrawing)), {
        ns: MC + " " + WPS,
      }),
    );
    expect(read.omitted).toEqual([
      { omittedKind: "image", count: 1 },
      { omittedKind: "textBox", count: 1 },
    ]);
    expect(readOk(pack(para("<w:r>" + object + "</w:r>"))).omitted).toEqual([
      { omittedKind: "image", count: 1 },
    ]);
  });

  it("counts images, text boxes, fields, equations, endnotes, comments, headers and footers by kind", () => {
    const bytes = pack(
      para(run("Slika: ") + image + image) +
        para(textBox + complexField) +
        para('<w:fldSimple w:instr="PAGE">' + run("2") + "</w:fldSimple>") +
        para("<m:oMath><m:r><m:t>x</m:t></m:r></m:oMath>") +
        para(run("Kraj") + '<w:r><w:endnoteReference w:id="1"/></w:r>'),
      {
        ns: `${MC} ${WPS} ${M}`,
        documentRels:
          rel("rId3", "comments", "comments.xml") +
          rel("rId6", "header", "header1.xml") +
          rel("rId7", "footer", "footer1.xml") +
          rel("rId8", "footer", "footer2.xml"),
        extra: {
          "word/comments.xml": strToU8(comments),
          "word/header1.xml": strToU8(`${HEAD}<w:hdr ${W}/>`),
          "word/footer1.xml": strToU8(`${HEAD}<w:ftr ${W}/>`),
          "word/footer2.xml": strToU8(`${HEAD}<w:ftr ${W}/>`),
        },
      },
    );
    const read = readOk(bytes);
    expect(read.omitted).toEqual([
      { omittedKind: "comment", count: 2 },
      { omittedKind: "endnote", count: 1 },
      { omittedKind: "field", count: 2 },
      { omittedKind: "headerFooter", count: 3 },
      { omittedKind: "image", count: 2 },
      { omittedKind: "textBox", count: 1 },
    ]);
    // The text is the v2 text: a field keeps its stored result, a text box and an image give none.
    const v2 = readDocx(bytes, limits);
    expect(v2.ok).toBe(true);
    if (!v2.ok) return;
    const texts = (nodes: readonly object[]) =>
      nodes.map((n) =>
        ((n as { children?: readonly { text?: string }[] }).children ?? [])
          .map((c) => c.text ?? "")
          .join(""),
      );
    expect(texts(read.content.nodes)).toEqual(texts(v2.content.nodes));
    expect(read.traces).toEqual(v2.traces);
  });

  it("gives an empty document one empty paragraph and refuses what v2 refuses", () => {
    expect(readOk(pack("")).content.nodes).toEqual([
      { type: "paragraph", id: "00000000-0000-4000-8000-000000000001", children: [] },
    ]);
    expect(readDocxV4(new Uint8Array(), limits)).toEqual({ ok: false, code: "FILE_EMPTY" });
    expect(readDocxV4(strToU8("%PDF-1.7"), limits)).toEqual({
      ok: false,
      code: "FORMAT_NOT_ALLOWED",
    });
    const macro = pack(para(run("x")), { extra: { "word/vbaProject.bin": strToU8("x") } });
    expect(readDocxV4(macro, limits)).toEqual(readDocx(macro, limits));
  });
});

describe("readDocxV4: equations (FORM-OMML-UVOZ-SRV)", () => {
  const m = (inner: string) => `<m:oMath>${inner}</m:oMath>`;
  const t = (text: string, props = "") =>
    `<m:r>${props === "" ? "" : `<m:rPr>${props}</m:rPr>`}<m:t>${text}</m:t></m:r>`;
  const fraction = `<m:f><m:num>${t("a")}</m:num><m:den>${t("b")}</m:den></m:f>`;
  const M_NS = 'xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"';
  const options = { ns: M_NS };

  it("reads an equation in the line as an inline formula between the text around it", () => {
    const read = readOk(pack(para(run("Vrijedi ") + m(fraction) + run(" svugdje.")), options));
    expect(read.omitted).toEqual([]);
    expect(read.content.nodes).toMatchObject([
      {
        type: "paragraph",
        children: [
          imported("Vrijedi "),
          { type: "inlineFormula", tex: "\\frac{a}{b}" },
          imported(" svugdje."),
        ],
      },
    ]);
  });

  it("reads an equation paragraph as a formula block and keeps the text around it", () => {
    const read = readOk(
      pack(
        para(
          run("Prije: ") +
            `<m:oMathPara>${m(fraction)}${m(t("c"))}</m:oMathPara>` +
            run("Poslije."),
        ),
        options,
      ),
    );
    expect(read.omitted).toEqual([]);
    expect(read.content.nodes).toMatchObject([
      { type: "paragraph", children: [imported("Prije: ")] },
      { type: "formula", tex: "\\frac{a}{b}" },
      { type: "formula", tex: "c" },
      { type: "paragraph", children: [imported("Poslije.")] },
    ]);
    expect(new Set(read.content.nodes.map((n) => (n as { id: string }).id)).size).toBe(4);
  });

  it("keeps a list item as one item and puts only the text after an equation in a paragraph", () => {
    const read = readOk(
      pack(
        para(
          run("Stavka ") + `<m:oMathPara>${m(t("x"))}</m:oMathPara>` + run("nastavak"),
          '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>',
        ),
        options,
      ),
    );
    expect(read.content.nodes).toMatchObject([
      { type: "bulletItem" },
      { type: "formula", tex: "x" },
      { type: "paragraph" },
    ]);
  });

  it("leaves the LaTeX as text and counts the equation in a heading, a cell and a footnote", () => {
    const heading = para(run("Naslov ") + m(t("x")), '<w:pStyle w:val="Heading1"/>');
    const cellEquation = table(row(cell(para(m(t("y"))))));
    const read = readOk(
      pack(heading + cellEquation + para(run("Tekst") + note("1")), {
        ns: M_NS,
        documentRels: rel("rId5", "footnotes", "footnotes.xml"),
        extra: {
          "word/footnotes.xml": strToU8(
            footnotesXml(footnote("1", para(m(t("z"))))).replace(
              `<w:footnotes ${W}>`,
              `<w:footnotes ${W} ${M_NS}>`,
            ),
          ),
        },
      }),
    );
    expect(read.omitted).toEqual([{ omittedKind: "equation", count: 3 }]);
    const json = JSON.stringify(read.content.nodes);
    expect(json).toContain("Naslov x");
    expect(json).toContain('"rows":[["y"]]');
    expect(json).toContain('"text":"z"');
    expect(json).not.toContain("inlineFormula");
  });

  it("keeps a letter after LaTeX left as text apart from its last command", () => {
    const line =
      m(t("α")) + run("raste, ") + m(t("α")) + m(t("x")) + run(" i ") + m(t("α")) + run(", 2");
    const text = "\\alpha raste, \\alpha x i \\alpha, 2";
    const read = readOk(
      pack(
        para(line, '<w:pStyle w:val="Heading1"/>') +
          table(row(cell(para(line)))) +
          para(run("Tekst") + note("1")),
        {
          ns: M_NS,
          documentRels: rel("rId5", "footnotes", "footnotes.xml"),
          extra: {
            "word/footnotes.xml": strToU8(
              footnotesXml(footnote("1", para(line))).replace(
                `<w:footnotes ${W}>`,
                `<w:footnotes ${W} ${M_NS}>`,
              ),
            ),
          },
        },
      ),
    );
    const [heading, cells, body] = read.content.nodes as unknown as {
      children: { text?: string }[];
      rows: string[][];
    }[];
    expect(heading?.children.map((child) => child.text).join("")).toBe(text);
    expect(cells?.rows).toEqual([[text]]);
    expect(body?.children[1]?.text).toBe(text);
  });

  it("adds no space beside a formula node, a word that only looks like a command or a bracket", () => {
    const read = readOk(
      pack(
        para(m(t("α")) + run("raste")) +
          para(run("\\alpha") + run("raste"), '<w:pStyle w:val="Heading1"/>') +
          para(m(fraction) + run("raste"), '<w:pStyle w:val="Heading1"/>'),
        options,
      ),
    );
    const texts = (read.content.nodes as unknown as { children: { text?: string }[] }[]).map((n) =>
      n.children.map((child) => child.text ?? "").join(""),
    );
    expect(texts).toEqual(["raste", "\\alpharaste", "\\frac{a}{b}raste"]);
  });

  it("counts an empty equation and one above the length limit, never cutting it", () => {
    const longTex = "x".repeat(20_001);
    const read = readOk(pack(para(m("") + m(t(longTex)) + run("Kraj")), options));
    expect(read.omitted).toEqual([{ omittedKind: "equation", count: 2 }]);
    expect(read.content.nodes).toMatchObject([{ type: "paragraph", children: [imported("Kraj")] }]);
  });

  it("keeps a formula above the inline limit as text and one above the block limit as text", () => {
    const inline = "y".repeat(1001);
    const block = "z".repeat(4001);
    const read = readOk(
      pack(para(m(t(inline))) + para(`<m:oMathPara>${m(t(block))}</m:oMathPara>`), options),
    );
    expect(read.omitted).toEqual([{ omittedKind: "equation", count: 2 }]);
    expect(read.content.nodes).toMatchObject([
      { type: "paragraph", children: [imported(inline)] },
      { type: "paragraph", children: [imported(block)] },
    ]);
  });

  it("reads the largest allowed formula list: 200 equations with their formula nodes", () => {
    const body = para(Array.from({ length: 200 }, (_, i) => m(t(`a${i}`))).join(""));
    const read = readOk(pack(body, options));
    expect(read.omitted).toEqual([]);
    const first = read.content.nodes[0] as { children: { type: string; tex?: string }[] };
    expect(first.children).toHaveLength(200);
    expect(first.children[199]).toEqual({ type: "inlineFormula", tex: "a199" });
  });

  it("reads the characters of a formula that TeX treats as commands as symbols, not as markup", () => {
    const read = readOk(pack(para(m(t("{ } \\ ~"))), options));
    expect(read.content.nodes).toMatchObject([
      { children: [{ type: "inlineFormula", tex: "\\{ \\} \\backslash \\sim" }] },
    ]);
  });

  it("gives the same document for the same bytes", () => {
    const bytes = pack(para(m(fraction) + `<m:oMathPara>${m(t("c"))}</m:oMathPara>`), options);
    expect(readOk(bytes).contentCanonical).toBe(readOk(bytes).contentCanonical);
  });
});

describe("prepareDocxImportV4: manifest v2", () => {
  it("builds a canonical manifest v2 whose hashes and lists are the read ones", () => {
    const bytes = withNotes(
      para(run("Tekst") + note("1")) +
        table(row(cell(para(run("Stavka"))) + cell(para(run("Masa"))))) +
        para("<w:r><w:drawing/></w:r>"),
      footnote("1", para(run("Bilješka."))),
    );
    const prepared = prepareDocxImportV4({
      bytes,
      documentId: "dokument-izmisljeni-uvoz",
      fileName: " seminar.docx ",
      limits,
      importId: "0b5c2a7e-3f1d-4c8e-9a6b-1d2e3f4a5b6c",
    });
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) return;
    const { preview } = prepared;
    const sha = (text: Uint8Array | string) => createHash("sha256").update(text).digest("hex");
    const storedBytes = Buffer.from(preview.contentCanonical, "utf8");
    expect(storedBytes).toEqual(Buffer.from(canonicalizeJcs(preview.content), "utf8"));
    const [paragraph, importedTable] = JSON.parse(storedBytes.toString("utf8")).nodes;
    expect(paragraph).toMatchObject({
      type: "paragraph",
      children: [imported("Tekst"), { type: "footnote", text: "Bilješka." }],
    });
    expect(importedTable).toMatchObject({ type: "table", rows: [["Stavka", "Masa"]] });
    expect(parseImportManifestV2Text(preview.manifestText).ok).toBe(true);
    expect(preview.manifest).toMatchObject({
      manifestSchema: "ductus-import-manifest-v2",
      fileFormat: "docx",
      contentSchemaVersion: 4,
      rawSha256: sha(bytes),
      contentSha256: sha(storedBytes),
      traces: [],
      omitted: [{ omittedKind: "image", count: 1 }],
    });
    expect(preview.manifestSha256).toBe(sha(preview.manifestText));
    expect(preview.fileName).toBe("seminar.docx");
    expect(preview.manifestText).not.toContain("seminar");
  });

  it("refuses a document id the manifest cannot hold", () => {
    const prepared = prepareDocxImportV4({
      bytes: pack(para(run("x"))),
      documentId: " ",
      fileName: null,
      limits,
    });
    expect(prepared).toEqual({ ok: false, code: "MANIFEST_INVALID" });
  });
});
