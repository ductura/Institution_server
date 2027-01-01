import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";

import { merlinHr } from "../../../locales/index.ts";
import { newNodeId, type CanonicalDocumentV4, type NodeId } from "../../domain/index.ts";
import {
  A4_PAGE,
  buildExportModel,
  renderOdt,
  type ExportCover,
  type ExportLabels,
} from "./index.ts";
import { crc32 } from "./zip.ts";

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
  place: "Grad",
  date: "prosinac 2026.",
};
const id = (n: number): NodeId =>
  newNodeId(() => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`);
const t = (text: string, marks: unknown[] = []) => ({ type: "text" as const, text, marks });
const ATT = "ffffffff-ffff-4fff-8fff-ffffffffffff";
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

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

type Entry = { readonly method: number; readonly data: Uint8Array };
/** The entries of a ZIP written by writeZip, in order, with their CRC checked. */
function zipEntries(zip: Uint8Array): Map<string, Entry> {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const out = new Map<string, Entry>();
  let at = 0;
  while (view.getUint32(at, true) === 0x04034b50) {
    const size = view.getUint32(at + 22, true);
    const nameLen = view.getUint16(at + 26, true);
    const name = new TextDecoder().decode(zip.subarray(at + 30, at + 30 + nameLen));
    const data = zip.subarray(at + 30 + nameLen, at + 30 + nameLen + size);
    expect(crc32(data)).toBe(view.getUint32(at + 14, true));
    out.set(name, { method: view.getUint16(at + 8, true), data });
    at += 30 + nameLen + size;
  }
  return out;
}
const text = (e: Map<string, Entry>, name: string): string =>
  new TextDecoder().decode(e.get(name)?.data);

/** Every start tag has its end tag in order: a cheap well-formedness check for the XML parts. */
function expectBalanced(xml: string): void {
  const stack: string[] = [];
  for (const m of xml
    .replace(/<\?[\s\S]*?\?>/g, "")
    .matchAll(/<(\/?)([A-Za-z][\w:.-]*)[^>]*?(\/?)>/g)) {
    if (m[3] === "/") continue;
    if (m[1] === "/") expect(stack.pop()).toBe(m[2]);
    else stack.push(m[2]!);
  }
  expect(stack).toEqual([]);
}

const docOf = (...nodes: object[]): CanonicalDocumentV4 =>
  ({ schemaVersion: 4, sources: [], nodes }) as unknown as CanonicalDocumentV4;
const renderOf = (doc: CanonicalDocumentV4, images?: Map<string, { bytes: Uint8Array }>) =>
  renderOdt(buildExportModel(doc, LABELS, { kind: "legacy" }), COVER, undefined, images);
const THREE = { ...A4_PAGE, tableLines: "three" as const };
const contentOf = (doc: CanonicalDocumentV4, images?: Map<string, { bytes: Uint8Array }>) =>
  text(zipEntries(renderOf(doc, images)), "content.xml");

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

describe("renderOdt package", () => {
  const doc = docOf(
    { type: "heading", id: id(1), level: 1, children: [t('Kompost <1> & "gradovi"')] },
    {
      type: "paragraph",
      id: id(2),
      children: [
        t("a "),
        t("b", ["bold", "sup"]),
        t(" c", [{ type: "link", href: "https://primjer.hr/?a=1&b=2" }]),
      ],
    },
    { type: "formula", id: id(3), tex: "x^{2}" },
    { type: "pageBreak", id: id(4) },
  );
  const bytes = renderOf(doc);
  const parts = zipEntries(bytes);

  it("starts with a stored mimetype and has the ODF parts", () => {
    expect([...parts.keys()]).toEqual([
      "mimetype",
      "META-INF/manifest.xml",
      "meta.xml",
      "styles.xml",
      "content.xml",
    ]);
    expect(parts.get("mimetype")?.method).toBe(0);
    expect(text(parts, "mimetype")).toBe("application/vnd.oasis.opendocument.text");
    expect(text(parts, "META-INF/manifest.xml")).toContain(
      'manifest:media-type="application/vnd.oasis.opendocument.text"',
    );
    for (const name of ["META-INF/manifest.xml", "meta.xml", "styles.xml", "content.xml"]) {
      expectBalanced(text(parts, name));
    }
  });

  it("is byte-identical for the same input", () => {
    const hash = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
    expect(hash(renderOf(doc))).toBe(hash(bytes));
  });

  it("escapes text, marks runs, links and prints the cover before the work", () => {
    const content = text(parts, "content.xml");
    expect(content).toContain("Kompost &lt;1&gt; &amp; &quot;gradovi&quot;");
    expect(content.indexOf("Seminarski rad")).toBeLessThan(content.lastIndexOf("Kompost"));
    expect(content).toContain('fo:font-weight="bold"');
    expect(content).toContain('style:text-position="super 58%"');
    expect(content).toContain('xlink:href="https://primjer.hr/?a=1&amp;b=2"');
    expect(content).toContain('fo:break-before="page"');
    expect(content).toContain("x^{2}<text:tab/>(1)");
  });

  it("writes line feeds, tabs and runs of spaces as ODF elements", () => {
    const content = contentOf(docOf({ type: "paragraph", id: id(5), children: [t("a\nb\tc  d")] }));
    expect(content).toContain('a<text:line-break/>b<text:tab/>c<text:s text:c="2"/>d');
  });

  it("takes page shape from the setup, not the document", () => {
    const a5 = renderOdt(buildExportModel(doc, LABELS, { kind: "legacy" }), COVER, {
      widthTwips: 8391,
      heightTwips: 11906,
      marginTwips: 1134,
    });
    expect(text(zipEntries(a5), "styles.xml")).toContain('fo:page-width="5.8271in"');
  });
});

describe("footnotes, lists and boxes", () => {
  it("prints a footnote as an ODF note with its own formatting and link", () => {
    const content = contentOf(
      docOf({
        type: "paragraph",
        id: id(10),
        children: [
          t("Tekst"),
          {
            type: "footnote",
            text: "Bilješka kurziv",
            content: [t("Bilješka "), t("kurziv", ["italic"])],
          },
          t(" dalje"),
        ],
      }),
    );
    expect(content).toContain('<text:note text:id="ftn1" text:note-class="footnote">');
    expect(content).toContain("<text:note-citation>1</text:note-citation>");
    expect(content).toContain('<text:p text:style-name="Footnote">Bilješka ');
    expect(content).toContain('fo:font-style="italic"');
    expectBalanced(content);
  });

  it("indents each list level one step further", () => {
    const item = (n: number, level?: 0 | 1 | 2) => ({
      type: "bulletItem",
      id: id(n),
      ...(level === undefined ? {} : { level }),
      children: [t(`s${n}`)],
    });
    const content = contentOf(docOf(item(20), item(21, 1), item(22, 2)));
    expect(content).toContain('fo:margin-left="0.3937in"');
    expect(content).toContain('fo:margin-left="0.6438in"');
    expect(content).toContain('fo:margin-left="0.8938in"');
    expect(content).toContain("◦ ");
  });

  it("prints code lines, boxes and quotes", () => {
    const content = contentOf(
      docOf(
        { type: "codeBlock", id: id(30), caption: "Prosjek", children: [t("x = 1\ny = 2")] },
        {
          type: "box",
          id: id(31),
          kind: "theorem",
          children: [{ type: "paragraph", id: id(32), children: [t("T")] }],
        },
        { type: "quote", id: id(33), children: [t("Citat")] },
      ),
    );
    expect(content).toContain("Preformatted_20_Text");
    expect(content).toContain("Ispis 1. Prosjek");
    expect(content).toContain("T 1.");
    expect(content).toContain('fo:margin-right="0.4924in"');
  });
});

describe("table (contract v4 §5.1)", () => {
  it("prints caption, repeated header, fills, stripes, merges, escaped cells and source", () => {
    const content = contentOf(
      docOf(
        table(1, {
          merges: [{ row: 1, column: 0, rowSpan: 2, columnSpan: 2 }],
          cellFills: [{ row: 1, column: 2, color: "#ffeecc" }],
        }),
      ),
    );
    expect(content).toContain("Tablica 1. Kompostiranje");
    expect(content).toContain("Izvor: izrada autora");
    expect(content).toContain("<table:table-header-rows>");
    expect(content).toContain('table:number-columns-repeated="3"');
    expect(content).toContain('table:number-columns-spanned="2" table:number-rows-spanned="2"');
    expect(content.match(/<table:covered-table-cell\/>/g)).toHaveLength(3);
    expect(content).toContain('fo:background-color="#dce6f2"');
    expect(content).toContain('fo:background-color="#ffeecc"');
    expect(content).toContain('fo:background-color="#f2f2f2"');
    expect(content).toContain("9 &lt;%&gt;");
    expectBalanced(content);
    // Every row has three cells, covered or not.
    for (const row of content.match(/<table:table-row [^>]*>[\s\S]*?<\/table:table-row>/g) ?? []) {
      expect((row.match(/<table:(?:covered-)?table-cell\b/g) ?? []).length).toBe(3);
    }
  });

  // TABLICA-WORD-SRV: a merged area that ends in the last row has the line below too, and one
  // that goes on below the heading row has none in the middle.
  it.each([
    [
      { row: 1, column: 0, rowSpan: 2, columnSpan: 2 },
      [["top bottom", "top bottom", "top bottom"], ["bottom", ""], ["bottom"]],
    ],
    [
      { row: 0, column: 0, rowSpan: 2, columnSpan: 1 },
      [
        ["top", "top bottom", "top bottom"],
        ["", ""],
        ["bottom", "bottom", "bottom"],
      ],
    ],
  ])("draws only horizontal lines: above, under the heading row and below (%o)", (merge, lines) => {
    const model = buildExportModel(docOf(table(1, { merges: [merge] })), LABELS, {
      kind: "legacy",
    });
    const content = text(zipEntries(renderOdt(model, COVER, THREE)), "content.xml");
    const linesOf = new Map(
      [
        ...content.matchAll(/style:name="(\w+)" style:family="table-cell">(.*?)<\/style:style>/gu),
      ].map(([, name, props]) => [
        name,
        [...props!.matchAll(/fo:border-(\w+)="0\.5pt solid #000000"/gu)].map((m) => m[1]).join(" "),
      ]),
    );
    const rows = [...content.matchAll(/<table:table-row [^>]*>.*?<\/table:table-row>/gu)].map(
      ([row]) =>
        [...row.matchAll(/<table:table-cell table:style-name="(\w+)"/gu)].map((m) =>
          linesOf.get(m[1]),
        ),
    );
    expect(rows).toEqual(lines);
    expect(content).not.toMatch(/fo:border-(?:left|right)|fo:border="0/u);
  });

  it("has the lines of every row and column where the faculty says nothing of them", () => {
    const content = contentOf(docOf(table(1)));
    expect(content).toContain('fo:border="0.5pt solid #000000"');
    expect(content).not.toMatch(/fo:border-/u);
  });

  it("keeps every row whole on a page", () => {
    const content = contentOf(docOf(table(1)));
    const style =
      /style:name="(\w+)" style:family="table-row"><style:table-row-properties fo:keep-together="always"/u.exec(
        content,
      )?.[1];
    expect(style).toBeDefined();
    const rows = [...content.matchAll(/<table:table-row [^>]*>/gu)].map(([row]) => row);
    expect(rows.length).toBeGreaterThan(1);
    expect(new Set(rows)).toEqual(new Set([`<table:table-row table:style-name="${style}">`]));
  });

  it("has no header block without a header row", () => {
    expect(contentOf(docOf(table(2, { header: false })))).not.toContain("table-header-rows");
  });

  it("puts a landscape table on its own landscape page and returns to portrait", () => {
    const content = contentOf(
      docOf(
        { type: "paragraph", id: id(40), children: [t("prije")] },
        table(41, { landscape: true }),
        { type: "paragraph", id: id(42), children: [t("poslije")] },
      ),
    );
    expect(content).toContain('style:master-page-name="Landscape"');
    expect(content).toContain('style:master-page-name="Standard"');
    expect(content.indexOf("Landscape")).toBeLessThan(content.indexOf("poslije"));
  });
});

describe("document v5", () => {
  type Doc = Parameters<typeof buildExportModel>[0];
  const v5 = (...nodes: object[]) => ({ schemaVersion: 5, sources: [], nodes }) as unknown as Doc;
  const contentOf = (doc: Doc, images?: Parameters<typeof renderOdt>[3]) =>
    new TextDecoder().decode(
      zipEntries(
        renderOdt(buildExportModel(doc, LABELS, { kind: "legacy" }), COVER, undefined, images),
      ).get("content.xml")!.data,
    );
  const table = (n: number, more: object = {}) => ({
    type: "table",
    id: id(n),
    title: "Prinos",
    rows: [["a", "b", "c"]],
    header: false,
    stripes: false,
    landscape: false,
    ...more,
  });
  const ref = (n: number) => ({ type: "crossReference", targetId: id(n) });

  it("aligns and indents a paragraph, and leaves one without a layout as it was", () => {
    const paragraph = (n: number, more: object) => ({
      type: "paragraph",
      id: id(n),
      children: [t(`p${n}`)],
      ...more,
    });
    const xml = contentOf(
      v5(
        paragraph(9, {}),
        paragraph(1, { align: "left" }),
        paragraph(2, { align: "center" }),
        paragraph(3, { align: "right", indent: 2 }),
        paragraph(4, { align: "justify" }),
        paragraph(5, { indent: 1 }),
        paragraph(6, {}),
      ),
    );
    const propsOf = (text: string) => {
      const style = new RegExp(`<text:p text:style-name="([^"]+)">${text}<`).exec(xml)?.[1];
      return new RegExp(`style:name="${style}"[^>]*><style:paragraph-properties([^>]*)/>`).exec(
        xml,
      )?.[1];
    };
    expect(["p1", "p2", "p3", "p4", "p5"].map(propsOf)).toEqual([
      ' fo:text-align="start"',
      ' fo:text-align="center"',
      ' fo:margin-left="0.5000in" fo:text-align="end"',
      ' fo:text-align="justify"',
      ' fo:margin-left="0.2500in"',
    ]);
    expect(xml).toContain("<text:p>p6</text:p>");
  });

  it("writes a line break of the document as an ODF line break", () => {
    const children = [
      t("Prvi", ["bold"]),
      { type: "hardBreak" },
      { type: "hardBreak" },
      t("treći"),
    ];
    const xml = contentOf(v5({ type: "paragraph", id: id(1), children }));
    expect(xml).toMatch(/Prvi<\/text:span><text:line-break\/><text:line-break\/>treći<\/text:p>/);
  });

  it("strikes text through, together with its other marks", () => {
    const xml = contentOf(
      v5({ type: "paragraph", id: id(1), children: [t("staro", ["bold", "strike"]), t("novo")] }),
    );
    expect(xml).toMatch(/fo:font-weight="bold"[^>]* style:text-line-through-style="solid"/);
    expect(xml).toMatch(/<text:span text:style-name="T1">staro<\/text:span>novo/);
  });

  it("gives every column the width of the document, as the DOCX does", () => {
    const widths = (xml: string) =>
      [...xml.matchAll(/<table:table-column table:style-name="(\w+)"[^>]*\/>/g)].map(([, name]) =>
        Number(
          new RegExp(`style:name="${name}"[^>]*><[^>]*column-width="([\\d.]+)in"`).exec(xml)![1],
        ),
      );
    const xml = contentOf(v5(table(1, { columnWidths: [60, 90, 150] })));
    const [a = 0, b = 0, c = 0] = widths(xml);
    const whole = Number(/<style:table-properties style:width="([\d.]+)in"/.exec(xml)![1]);
    expect(a + b + c).toBeCloseTo(whole, 3);
    expect(b / a).toBeCloseTo(1.5, 2);
    expect(c / a).toBeCloseTo(2.5, 2);
    expect(widths(contentOf(v5(table(1))))).toHaveLength(1);
  });

  it("keeps the wrap side separate for pictures with the same crop", () => {
    const bytes = png(120, 80);
    const bound = { attachmentId: ATT, attachmentSha256: sha(bytes), title: "Graf" };
    const doc = v5(
      image(1, { ...bound, align: "left", wrap: true, alt: "Čaj & med" }),
      image(2, { ...bound, align: "right", wrap: true }),
      image(3, { ...bound, align: "left" }),
      image(4, { ...bound, align: "right", wrap: true, widthPercent: 100 }),
    );
    const xml = contentOf(doc, new Map([[ATT, { bytes }]]));
    const frames = [...xml.matchAll(/<draw:frame draw:style-name="([^"]+)"[^>]*>/gu)];
    expect(frames).toHaveLength(4);
    for (const [i, side, flow] of [
      [0, "left", "right"],
      [1, "right", "left"],
    ] as const) {
      const frame = frames[i]!;
      expect(frame[0]).toContain('text:anchor-type="paragraph"');
      expect(xml).toContain(
        `<style:style style:name="${frame[1]}" style:family="graphic"><style:graphic-properties style:wrap="${flow}" style:horizontal-pos="${side}"`,
      );
    }
    expect(xml).toContain("<svg:desc>Čaj &amp; med</svg:desc>");
    expect(frames[2]![0]).toContain('text:anchor-type="as-char"');
    expect(frames[3]![0]).toContain('text:anchor-type="as-char"');
    expect(frames[3]![1]).toBe(frames[2]![1]);
  });

  it("describes the picture with its own description, escaped, beside the caption", () => {
    const bytes = png(4, 2);
    const image = (more: object) => ({
      type: "image",
      id: id(1),
      title: "Graf",
      attachmentId: ATT,
      attachmentSha256: sha(bytes),
      widthPercent: 50,
      align: "center",
      landscape: false,
      ...more,
    });
    const stored = new Map([[ATT, { bytes }]]);
    expect(contentOf(v5(image({ alt: 'Rast "A" < B' })), stored)).toContain(
      "<svg:title>Slika 1. Graf</svg:title><svg:desc>Rast &quot;A&quot; &lt; B</svg:desc>",
    );
    expect(contentOf(v5(image({})), stored)).not.toContain("<svg:desc>");
  });

  it("points a cross reference to the printed number and leaves a missing target as text", () => {
    const xml = contentOf(
      v5(
        {
          type: "paragraph",
          id: id(1),
          children: [ref(3), ref(2), ref(4), ref(5), ref(6), ref(99)],
        },
        table(2),
        { type: "heading", id: id(3), level: 1, children: [t("Metode")] },
        { type: "formula", id: id(4), tex: "a+b" },
        {
          type: "box",
          id: id(5),
          kind: "theorem",
          children: [{ type: "paragraph", id: id(8), children: [t("Tvrdnja")] }],
        },
        { type: "codeBlock", id: id(6), caption: "Zbroj", children: [t("x = 1")] },
      ),
    );
    // Read the literal synthetic text runs for assertions; never sanitize XML for display.
    const plain = (part: string) =>
      Array.from(part.matchAll(/(?:^|>)([^<>]+)(?=<|$)/gu), (match) => match[1]).join("");
    const targets = new Map(
      [...xml.matchAll(/<text:bookmark-start text:name="(\w+)"\/>(.*?)<text:bookmark-end/g)].map(
        ([, name, inner]) => [name, plain(inner!)] as const,
      ),
    );
    const references = [
      ...xml.matchAll(/<text:bookmark-ref [^>]*text:ref-name="(\w+)">(.*?)<\/text:bookmark-ref>/g),
    ].map(([, name, shown]) => [name, shown]);
    expect(references.map(([, shown]) => shown)).toEqual([
      "1",
      "Tablica 1",
      "(1)",
      "T 1",
      "Ispis 1",
    ]);
    for (const [name, shown] of references) expect(targets.get(name)).toBe(shown);
    expect(xml).toContain("[?]");
    const text = plain(xml);
    for (const shown of ["1 Metode", "Tablica 1. Prinos", "T 1.", "Ispis 1. Zbroj"])
      expect(text).toContain(shown);
  });
});

describe("image (contract v4 §5.2)", () => {
  const bytes = png(40, 20);
  const bound = { attachmentId: ATT, attachmentSha256: sha(bytes) };

  it("embeds a verified picture sized to the text width, with caption and source", () => {
    const zip = zipEntries(
      renderOf(
        docOf(image(50, { ...bound, title: "Graf", source: "autor" })),
        new Map([[ATT, { bytes }]]),
      ),
    );
    expect(zip.get("Pictures/image1.png")?.data).toEqual(bytes);
    const content = text(zip, "content.xml");
    expect(content).toContain('xlink:href="Pictures/image1.png"');
    // 50 % of the 9070 twip text width of A4, and the 2:1 shape of the picture.
    expect(content).toContain('svg:width="3.1493in" svg:height="1.5750in"');
    expect(content).toContain("Slika 1. Graf");
    expect(content).toContain("Izvor: autor");
    expect(content).toContain('fo:text-align="center"');
    expect(text(zip, "META-INF/manifest.xml")).toContain(
      'manifest:full-path="Pictures/image1.png" manifest:media-type="image/png"',
    );
    expect(content).not.toContain("fo:clip");
  });

  it("crops by the share of each side", () => {
    const content = contentOf(
      docOf(image(51, { ...bound, crop: { left: 10, right: 0, top: 0, bottom: 50 } })),
      new Map([[ATT, { bytes }]]),
    );
    expect(content).toContain('fo:clip="rect(0.0000in, 0.0000in, 0.1042in, 0.0417in)"');
  });

  it("prints the unavailable line for a missing, changed or unreadable picture", () => {
    for (const images of [
      undefined,
      new Map([[ATT, { bytes: png(41, 20) }]]),
      new Map([[ATT, { bytes: Uint8Array.of(1, 2, 3) }]]),
    ]) {
      const zip = zipEntries(renderOf(docOf(image(52, bound)), images));
      expect([...zip.keys()].some((name) => name.startsWith("Pictures/"))).toBe(false);
      expect(text(zip, "content.xml")).toContain("Slika nije dostupna.");
    }
  });
});
