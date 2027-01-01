import { createHash } from "node:crypto";
import { crc32 } from "./zip.ts";
import { describe, expect, it } from "vitest";

import { merlinHr } from "../../../locales/index.ts";
import { newNodeId, type CanonicalDocumentV4, type NodeId } from "../../domain/index.ts";
import {
  A4_PAGE,
  buildExportModel,
  renderDocx,
  type ExportCover,
  type ExportLabels,
} from "./index.ts";

const LABELS: ExportLabels = {
  listing: "Ispis",
  codeRoles: { output: "Izlaz", before: "Prije", after: "Poslije" },
  codeLines: "redci",
  table: "Tablica",
  image: "Slika",
  source: "Izvor:",
  imageUnavailable: "Slika nije dostupna.",
  license: "Licencija:",
  music: { abc: "Notni zapis (ABC)", musicxml: "Notni zapis (MusicXML)" },
  citations: merlinHr.exportLabels.citations,
  literature: merlinHr.exportLabels.literature,
  boxes: {
    definition: "D",
    theorem: "T",
    lemma: "L",
    corollary: "K",
    example: "P",
    remark: "N",
    proof: "Dokaz",
  },
};
const COVER: ExportCover = {
  institution: "Izmišljeno sveučilište",
  unit: "Izmišljeni fakultet",
  workType: "Seminarski rad",
  student: "Demo Student",
  mentor: "Demo Mentor",
};
const id = (n: number): NodeId =>
  newNodeId(() => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`);
const ATT = "ffffffff-ffff-4fff-8fff-ffffffffffff";

/** A whole PNG of the given size: IHDR, one IDAT and IEND, each with its CRC. */
function png(width: number, height: number): Uint8Array {
  const chunk = (type: string, data: Uint8Array): Uint8Array => {
    const out = new Uint8Array(12 + data.length);
    const view = new DataView(out.buffer);
    view.setUint32(0, data.length);
    out.set(new TextEncoder().encode(type), 4);
    out.set(data, 8);
    view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
    return out;
  };
  const header = new Uint8Array(13);
  new DataView(header.buffer).setUint32(0, width);
  new DataView(header.buffer).setUint32(4, height);
  header.set([8, 0, 0, 0, 0], 8);
  const parts = [
    Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a),
    chunk("IHDR", header),
    chunk("IDAT", Uint8Array.of(0)),
    chunk("IEND", new Uint8Array(0)),
  ];
  return Uint8Array.from(parts.flatMap((p) => [...p]));
}
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

/** Names and text of the stored entries of a ZIP written by writeZip. */
function entries(zip: Uint8Array): Map<string, string> {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const out = new Map<string, string>();
  let at = 0;
  while (view.getUint32(at, true) === 0x04034b50) {
    const size = view.getUint32(at + 22, true);
    const nameLen = view.getUint16(at + 26, true);
    const name = new TextDecoder().decode(zip.subarray(at + 30, at + 30 + nameLen));
    out.set(
      name,
      new TextDecoder().decode(zip.subarray(at + 30 + nameLen, at + 30 + nameLen + size)),
    );
    at += 30 + nameLen + size;
  }
  return out;
}

const table = (n: number, extra: object = {}) => ({
  type: "table" as const,
  id: id(n),
  rows: [
    ["Grad", "Kućanstva", "Udio"],
    ["Izmišljeni Grad", "", "12 %"],
    ["", "", "9 <%>"],
  ],
  header: true,
  stripes: true,
  landscape: false,
  headerFill: "#dce6f2",
  title: "Kompostiranje",
  source: "izrada autora",
  ...extra,
});
const image = (n: number, extra: object = {}) => ({
  type: "image" as const,
  id: id(n),
  widthPercent: 50,
  align: "center" as const,
  landscape: false,
  ...extra,
});
const docOf = (...nodes: object[]): CanonicalDocumentV4 =>
  ({ schemaVersion: 4, sources: [], nodes }) as unknown as CanonicalDocumentV4;
const xmlOf = (doc: CanonicalDocumentV4, images?: Map<string, { bytes: Uint8Array }>) =>
  entries(renderDocx(buildExportModel(doc, LABELS, { kind: "legacy" }), COVER, undefined, images));

const sides = (xml: string) => [...xml.matchAll(/<w:(\w+) w:val="single"/gu)].map((m) => m[1]);

describe("table (contract v4 §5.1)", () => {
  it("numbers tables and images separately, in order of appearance", () => {
    const model = buildExportModel(
      docOf(table(1), image(2), table(3, { title: undefined })),
      LABELS,
      { kind: "legacy" },
    );
    expect(model.blocks.map((b) => ("caption" in b ? b.caption : ""))).toEqual([
      "Tablica 1. Kompostiranje",
      "Slika 1.",
      "Tablica 2.",
    ]);
  });

  it("writes the heading row again on every page, except above an area merged over rows", () => {
    const headings = (merges?: object[]) =>
      (xmlOf(docOf(table(1, merges && { merges }))).get("word/document.xml") ?? "").match(
        /<w:tblHeader\/>/gu,
      )?.length;
    expect(headings()).toBe(1);
    expect(headings([{ row: 1, column: 0, rowSpan: 1, columnSpan: 2 }])).toBe(1);
    expect(headings([{ row: 1, column: 0, rowSpan: 2, columnSpan: 1 }])).toBeUndefined();
  });

  it("prints caption, header, fills, stripes, merges, escaped cells and source", () => {
    const doc =
      xmlOf(
        docOf(
          table(1, {
            merges: [{ row: 1, column: 0, rowSpan: 2, columnSpan: 2 }],
            cellFills: [{ row: 1, column: 2, color: "#fff2cc" }],
          }),
        ),
      ).get("word/document.xml") ?? "";
    expect(doc).toContain("Tablica 1. Kompostiranje");
    // Every row stays whole on a page. The first row is
    // not marked for LibreOffice's sake (table-rows.test.ts): its lines are kept together instead.
    const rows = doc.match(/<w:tr>.*?<\/w:tr>/gu) ?? [];
    expect(rows.length).toBeGreaterThan(1);
    expect(rows.map((row) => row.includes("<w:cantSplit/>"))).toEqual(rows.map((_, r) => r > 0));
    expect(rows.map((row) => row.includes("<w:keepLines/>"))).toEqual(rows.map((_, r) => r === 0));
    expect(doc).toContain('w:fill="dce6f2"');
    expect(doc).toContain('w:fill="fff2cc"');
    expect(doc).toContain('w:fill="f2f2f2"');
    expect(doc).toContain('<w:gridSpan w:val="2"/><w:vMerge w:val="restart"/>');
    expect(doc).toContain('<w:gridSpan w:val="2"/><w:vMerge/>');
    expect(doc).toContain("9 &lt;%&gt;");
    expect(doc).toContain("Izvor: izrada autora");
    // Row 1 has 2 cells (merged area + one), row 2 the continuation and one: 3 + 2 + 2 cells.
    expect(doc.match(/<w:tc>/g)).toHaveLength(7);
  });

  // TABLICA-WORD-SRV: above, under the heading row and below; the fills of the cells stay.
  it.each([true, false])("draws only horizontal lines, with a heading row: %s", (header) => {
    const model = buildExportModel(docOf(table(1, { header })), LABELS, { kind: "legacy" });
    const three = { ...A4_PAGE, tableLines: "three" as const };
    const doc = entries(renderDocx(model, COVER, three)).get("word/document.xml") ?? "";
    expect(sides(/<w:tblBorders>.*?<\/w:tblBorders>/u.exec(doc)?.[0] ?? "")).toEqual([
      "top",
      "bottom",
    ]);
    const rows = [...doc.matchAll(/<w:tr>.*?<\/w:tr>/gu)].map(([row]) => sides(row));
    expect(rows).toEqual([header ? ["bottom", "bottom", "bottom"] : [], [], []]);
  });

  it("has the lines of every row and column where the faculty says nothing of them", () => {
    const doc = xmlOf(docOf(table(1))).get("word/document.xml") ?? "";
    expect(sides(doc)).toEqual(["top", "left", "bottom", "right", "insideH", "insideV"]);
  });

  it.each([
    ["DZS (2024)", "Izvor: DZS (2024)"],
    ["Izvor: DZS (2024)", "Izvor: DZS (2024)"],
    [" izvor : DZS", "izvor : DZS"],
    ["Izvori podataka: DZS", "Izvor: Izvori podataka: DZS"],
    ["Izvor podataka DZS", "Izvor: Izvor podataka DZS"],
  ])("says the word before a source once: %s", (source, printed) => {
    const model = buildExportModel(docOf(table(1, { source }), image(2, { source })), LABELS, {
      kind: "legacy",
    });
    expect(model.blocks.map((b) => ("source" in b ? b.source : ""))).toEqual([printed, printed]);
  });

  it("puts a landscape table in its own section and returns to portrait", () => {
    const doc =
      xmlOf(
        docOf(table(1, { landscape: true }), { type: "paragraph", id: id(2), children: [] }),
      ).get("word/document.xml") ?? "";
    expect(doc).toContain('<w:pgSz w:w="16838" w:h="11906" w:orient="landscape"/>');
    expect(doc.match(/<w:sectPr>/g)).toHaveLength(3);
    // The cover's page break is replaced by the section break when the table opens the work.
    expect(doc.match(/w:type="page"/g)).toBeNull();
  });
});

describe("column widths and image description (contract v5)", () => {
  const v5 = (...nodes: object[]) =>
    ({ schemaVersion: 5, sources: [], nodes }) as unknown as Parameters<typeof buildExportModel>[0];
  const xml = (...nodes: object[]) =>
    entries(renderDocx(buildExportModel(v5(...nodes), LABELS, { kind: "legacy" }), COVER)).get(
      "word/document.xml",
    ) ?? "";
  it("writes a line break inside its paragraph, heading and list item, a title in one line", () => {
    const children = [
      { type: "text", text: "Prvi", marks: [] },
      { type: "hardBreak" },
      { type: "text", text: "drugi", marks: ["bold"] },
    ];
    const nodes = [
      { type: "heading", id: id(1), level: 1, children },
      { type: "paragraph", id: id(2), children },
      { type: "orderedItem", id: id(3), children },
      { type: "quote", id: id(4), children },
    ];
    const body = xml(...nodes);
    const broken = [...body.matchAll(/<w:p>(?:(?!<\/w:p>).)*?Prvi(?:(?!<\/w:p>).)*<\/w:p>/gsu)]
      .map(([p]) => p)
      .filter((p) => p.includes("<w:br/>"));
    expect(broken).toHaveLength(4);
    for (const p of broken) expect(p).toMatch(/Prvi<.*<w:br\/>.*>drugi</su);
    expect(buildExportModel(v5(...nodes), LABELS, { kind: "legacy" }).title).toBe("Prvi drugi");
  });

  const numbers = (text: string, tag: string) =>
    [...text.matchAll(new RegExp(`<w:${tag} w:w="(\\d+)"`, "g"))].map((m) => Number(m[1]));

  it.each([
    ["portrait", false],
    ["landscape", true],
  ])("gives each column its share and fills the text width: %s", (_, landscape) => {
    const doc = xml(table(1, { landscape, columnWidths: [50, 77, 173] }));
    const grid = numbers(doc, "gridCol");
    const total = numbers(doc, "tblW")[0] ?? 0;
    expect(grid).toHaveLength(3);
    expect(grid.reduce((all, width) => all + width, 0)).toBe(total);
    [50, 77, 173].forEach((share, c) => {
      expect(Math.abs((grid[c] ?? 0) - (total * share) / 300)).toBeLessThanOrEqual(1);
    });
    // Every cell states the width of its column, which Word needs to keep the grid.
    expect(numbers(doc, "tcW")).toEqual([...grid, ...grid, ...grid]);
  });

  it("states the title of the work in the properties of the file, escaped", () => {
    const heading = (text: string) => ({
      type: "heading",
      id: id(1),
      level: 1,
      numbering: "none",
      children: text === "" ? [] : [{ type: "text", text, marks: [] }],
    });
    const parts = (version: number, text: string) =>
      entries(
        renderDocx(
          buildExportModel({ ...v5(heading(text)), schemaVersion: version } as never, LABELS, {
            kind: "legacy",
          }),
          COVER,
        ),
      );
    const named = parts(5, 'Kompost "A" & <tlo>');
    expect(named.get("docProps/core.xml")).toContain(
      "<dc:title>Kompost &quot;A&quot; &amp; &lt;tlo&gt;</dc:title>",
    );
    expect(named.get("_rels/.rels")).toContain('Target="docProps/core.xml"');
    expect(named.get("[Content_Types].xml")).toContain('PartName="/docProps/core.xml"');
    // A work without a title, or from before v5, keeps the file it had.
    for (const other of [parts(5, ""), parts(5, " "), parts(4, "Kompost")]) {
      expect(other.has("docProps/core.xml")).toBe(false);
      expect(other.get("_rels/.rels")).not.toContain("docProps");
      expect(other.get("[Content_Types].xml")).not.toContain("docProps");
    }
  });
  it("gives a merged area the width of all its columns", () => {
    const doc = xml(
      table(1, {
        columnWidths: [60, 90, 150],
        merges: [{ row: 1, column: 0, rowSpan: 2, columnSpan: 2 }],
      }),
    );
    const [a = 0, b = 0, c = 0] = numbers(doc, "gridCol");
    expect(numbers(doc, "tcW")).toEqual([a, b, c, a + b, c, a + b, c]);
    expect(doc).toMatch(/<w:tcPr><w:tcW [^>]*\/><w:gridSpan w:val="2"\/><w:vMerge/);
  });

  it("keeps equal columns, without cell widths, when the table has no widths", () => {
    const doc = xml(table(1));
    expect(new Set(numbers(doc, "gridCol")).size).toBe(1);
    expect(doc).not.toContain("<w:tcW");
  });

  it("anchors wrapped pictures on their own side and keeps other pictures inline", () => {
    const bytes = png(120, 80);
    const bound = { attachmentId: ATT, attachmentSha256: sha(bytes), title: "Graf" };
    const model = buildExportModel(
      v5(
        image(1, { ...bound, align: "left", wrap: true, alt: "Čaj & med" }),
        image(2, { ...bound, align: "right", wrap: true }),
        image(3, { ...bound, align: "left" }),
        image(4, { ...bound, align: "right", wrap: true, widthPercent: 100 }),
      ),
      LABELS,
      { kind: "legacy" },
    );
    const parts = entries(renderDocx(model, COVER, undefined, new Map([[ATT, { bytes }]])));
    const doc = parts.get("word/document.xml")!;
    const anchors = doc.match(/<wp:anchor [^]*?<\/wp:anchor>/gu) ?? [];
    expect(anchors).toHaveLength(2);
    for (const [i, side, flow] of [
      [0, "left", "right"],
      [1, "right", "left"],
    ] as const) {
      expect(anchors[i]).toContain(
        `<wp:positionH relativeFrom="column"><wp:align>${side}</wp:align>`,
      );
      expect(anchors[i]).toContain('<wp:positionV relativeFrom="paragraph">');
      expect(anchors[i]).toContain(`<wp:wrapSquare wrapText="${flow}"/>`);
    }
    expect(anchors[0]).toContain('descr="Čaj &amp; med"');
    expect(doc.match(/<wp:inline /gu)).toHaveLength(2);
    expect(doc.match(/r:embed="rIdI1"/gu)).toHaveLength(4);
  });

  it.each(["bar", "line", "scatter", "pie"])(
    "exports the picture of a %s chart as any other picture (v5 §2.7)",
    (kind) => {
      const bytes = png(120, 80);
      const bound = { attachmentId: ATT, attachmentSha256: sha(bytes), title: "Graf" };
      const chartSource = { kind, tableId: id(2), tableSha256: "0".repeat(64) };
      const build = (attrs: object) =>
        buildExportModel(v5(image(1, { ...bound, ...attrs })), LABELS, { kind: "legacy" });
      const model = build({ chartSource });
      expect(model).toEqual(build({}));
      const parts = entries(renderDocx(model, COVER, undefined, new Map([[ATT, { bytes }]])));
      expect(parts.get("word/document.xml")).toContain('r:embed="rIdI1"');
    },
  );

  it("describes the image with its own description, escaped, otherwise with the caption", () => {
    const png1 = png(4, 2);
    const attachment = { attachmentId: ATT, attachmentSha256: sha(png1), title: "Graf" };
    const model = buildExportModel(
      v5(image(1, { ...attachment, alt: 'Rast "A" < B' }), image(2, attachment)),
      LABELS,
      { kind: "legacy" },
    );
    const doc =
      entries(renderDocx(model, COVER, undefined, new Map([[ATT, { bytes: png1 }]]))).get(
        "word/document.xml",
      ) ?? "";
    expect([...doc.matchAll(/descr="([^"]*)"/g)].map((m) => m[1])).toEqual([
      "Rast &quot;A&quot; &lt; B",
      "Slika 2. Graf",
    ]);
  });
});

describe("image (contract v4 §5.2)", () => {
  const bytes = png(200, 100);
  const node = image(1, {
    attachmentId: ATT,
    attachmentSha256: sha(bytes),
    crop: { left: 10, right: 10, top: 0, bottom: 0 },
    title: "Kompostište",
  });

  it("embeds the attachment with crop and size from the document", () => {
    const parts = entries(
      renderDocx(
        buildExportModel(docOf(node), LABELS, { kind: "legacy" }),
        COVER,
        undefined,
        new Map([[ATT, { bytes }]]),
      ),
    );
    const doc = parts.get("word/document.xml") ?? "";
    expect(doc).toContain('<a:srcRect l="10000" t="0" r="10000" b="0"/>');
    // 50 % of 11906 - 2 * 1418 = 4535 twips wide; the cropped picture is 160 x 100 px.
    expect(doc).toContain('<wp:extent cx="2879725" cy="1799828"/>');
    expect(parts.has("word/media/image1.png")).toBe(true);
    expect(parts.get("word/_rels/document.xml.rels")).toContain('Target="media/image1.png"');
    expect(parts.get("[Content_Types].xml")).toContain('Extension="png"');
    expect(doc).toContain('<w:jc w:val="center"/>');
  });

  it("prints it as unavailable when the bytes do not match the hash, are missing or not an image", () => {
    const wrong = new Map([[ATT, { bytes: png(300, 100) }]]);
    const text = new Map([[ATT, { bytes: new TextEncoder().encode("not an image") }]]);
    const textNode = { ...node, attachmentSha256: sha(new TextEncoder().encode("not an image")) };
    for (const [doc, images] of [
      [docOf(node), wrong],
      [docOf(node), undefined],
      [docOf(node), new Map()],
      [docOf(textNode), text],
    ] as const) {
      const parts = xmlOf(doc, images);
      expect(parts.get("word/document.xml")).toContain("Slika nije dostupna.");
      expect([...parts.keys()].some((k) => k.startsWith("word/media/"))).toBe(false);
    }
  });

  it("prints a cut or damaged image as unavailable even when its hash matches", () => {
    const whole = png(200, 100);
    const cut = whole.subarray(0, whole.length - 12);
    const flipped = Uint8Array.from(whole);
    flipped[29] = 0xff;
    for (const damaged of [cut, flipped]) {
      const damagedNode = { ...node, attachmentSha256: sha(damaged) };
      const parts = xmlOf(docOf(damagedNode), new Map([[ATT, { bytes: damaged }]]));
      expect(parts.get("word/document.xml")).toContain("Slika nije dostupna.");
      expect(parts.has("word/media/image1.png")).toBe(false);
    }
  });

  it("prints an image without an attachment as unavailable and is deterministic", () => {
    const doc = docOf(image(1));
    expect(xmlOf(doc).get("word/document.xml")).toContain("Slika nije dostupna.");
    const a = renderDocx(
      buildExportModel(docOf(node), LABELS, { kind: "legacy" }),
      COVER,
      undefined,
      new Map([[ATT, { bytes }]]),
    );
    const b = renderDocx(
      buildExportModel(docOf(node), LABELS, { kind: "legacy" }),
      COVER,
      undefined,
      new Map([[ATT, { bytes }]]),
    );
    expect(sha(a)).toBe(sha(b));
  });
});

it("writes a single underline on marked text, including an underlined link", () => {
  const link = { href: "https://primjer.invalid/izvor", type: "link" as const };
  const doc: CanonicalDocumentV4 = {
    schemaVersion: 4,
    sources: [],
    nodes: [
      {
        type: "paragraph",
        id: id(1),
        children: [
          { type: "text", text: "Tekst", marks: ["bold", "italic", "underline"] },
          { type: "text", text: "Izvor", marks: ["underline", link] },
          { type: "text", text: ".", marks: [] },
        ],
      },
    ],
  };
  const body = entries(renderDocx(buildExportModel(doc, LABELS, { kind: "legacy" }), COVER)).get(
    "word/document.xml",
  )!;
  expect(body.match(/<w:u\b/g)).toHaveLength(2);
  expect(body).toContain('<w:b/><w:i/><w:u w:val="single"/></w:rPr>');
  expect(body).toContain('<w:hyperlink r:id="rIdL1"><w:r><w:rPr><w:u w:val="single"/></w:rPr>');
});

// UGOVOR-FUSNOTA-CONTENT (document v4 §3.3): footnotes print as Word notes,
// numbered in order, from `content` when the footnote has it.
describe("footnotes in the export", () => {
  const LINK = { href: "https://primjer.invalid/izvor", type: "link" as const };
  const doc: CanonicalDocumentV4 = {
    schemaVersion: 4,
    sources: [],
    nodes: [
      {
        type: "paragraph",
        id: id(1),
        children: [
          { type: "text", text: "Prvi odlomak", marks: [] },
          { type: "footnote", text: "Obična bilješka." },
          { type: "text", text: " i dalje.", marks: [] },
        ],
      },
      {
        type: "quote",
        id: id(2),
        children: [
          { type: "text", text: "Citat", marks: [] },
          {
            type: "footnote",
            text: "Usp. izmišljeni pregled.",
            content: [
              {
                type: "citation",
                sourceId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" as never,
              },
              { type: "text", text: " Usp. ", marks: [] },
              { type: "text", text: "izmišljeni pregled", marks: ["bold", "italic", LINK] },
              { type: "text", text: ".", marks: [] },
            ],
          },
        ],
      },
    ],
  };

  it("numbers footnotes in order and builds the note from content, trimmed to its text", () => {
    const model = buildExportModel(doc, LABELS, { kind: "legacy" });
    const notes = model.blocks.flatMap((b) =>
      "runs" in b ? b.runs.flatMap((r) => (r.footnote ? [r.footnote] : [])) : [],
    );
    expect(notes.map((n) => n.number)).toEqual([1, 2]);
    expect(notes[0]!.runs.map((r) => r.text)).toEqual(["Obična bilješka."]);
    expect(notes[1]!.runs.map((r) => r.text).join("")).toBe("Usp. izmišljeni pregled.");
    expect(notes[1]!.runs[1]).toMatchObject({ bold: true, italic: true, href: LINK.href });
  });

  it("writes word/footnotes.xml with the formatted note, its link and the references", () => {
    const parts = entries(renderDocx(buildExportModel(doc, LABELS, { kind: "legacy" }), COVER));
    const body = parts.get("word/document.xml")!;
    expect(body).toContain('<w:footnoteReference w:id="1"/>');
    expect(body).toContain('<w:footnoteReference w:id="2"/>');
    expect(body).not.toContain("bilješka");
    const notes = parts.get("word/footnotes.xml")!;
    expect(notes).toContain('<w:footnote w:id="1">');
    expect(notes).toContain("Obična bilješka.");
    expect(notes).toContain(
      '<w:hyperlink r:id="rIdF1"><w:r><w:rPr><w:b/><w:i/><w:u w:val="single"/></w:rPr><w:t xml:space="preserve">izmišljeni pregled</w:t></w:r></w:hyperlink>',
    );
    expect(parts.get("word/_rels/footnotes.xml.rels")).toContain(
      `Id="rIdF1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${LINK.href}"`,
    );
    expect(parts.get("word/_rels/document.xml.rels")).toContain('Target="footnotes.xml"');
    expect(parts.get("[Content_Types].xml")).toContain('PartName="/word/footnotes.xml"');
  });

  // ED-POB-182-SRV: an index and an exponent inside a note are Word's own vertAlign.
  it("writes subscript and superscript inside a footnote as vertAlign", () => {
    const work: CanonicalDocumentV4 = {
      ...doc,
      nodes: [
        {
          type: "paragraph",
          id: id(1),
          children: [
            { type: "text", text: "Voda", marks: [] },
            {
              type: "footnote",
              text: "H2O i x2",
              content: [
                { type: "text", text: "H", marks: [] },
                { type: "text", text: "2", marks: ["sub"] },
                { type: "text", text: "O i x", marks: [] },
                { type: "text", text: "2", marks: ["sup"] },
              ],
            },
          ],
        },
      ],
    };
    const parts = entries(renderDocx(buildExportModel(work, LABELS, { kind: "legacy" }), COVER));
    const notes = parts.get("word/footnotes.xml")!;
    const run = (align: string) =>
      `<w:r><w:rPr><w:vertAlign w:val="${align}"/></w:rPr><w:t xml:space="preserve">2</w:t></w:r>`;
    expect(notes).toContain(run("subscript"));
    expect(notes).toContain(run("superscript"));
  });

  it("writes no footnote part for a work without footnotes, byte for byte as before", () => {
    const plain: CanonicalDocumentV4 = {
      ...doc,
      nodes: [{ type: "paragraph", id: id(1), children: [{ type: "text", text: "A", marks: [] }] }],
    };
    const parts = entries(renderDocx(buildExportModel(plain, LABELS, { kind: "legacy" }), COVER));
    expect([...parts.keys()].some((name) => name.includes("footnotes"))).toBe(false);
    expect(parts.get("word/styles.xml")).not.toContain("FootnoteText");
  });
});
