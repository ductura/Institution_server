import { describe, expect, it } from "vitest";
import {
  facultyFormatOf,
  lektaPackageOf,
  type FacultyFormat,
  type FacultyRule,
} from "../../domain/index.ts";
import { A4_PAGE, sidesOf, textWidthOf, type ExportCover, type PageSetup } from "./docx.ts";
import { pageSetupOf, pageShapeOf } from "./faculty-page.ts";
import { renderDocx, renderOdt, type ExportModel } from "./index.ts";

// ED-PAPIR-WORD-SRV: the page of the faculty's rules in the DOCX and the ODT. Every profile,
// rule and text below is invented.
const COVER: ExportCover = {
  institution: "Izmisljeno sveuciliste",
  unit: "Izmisljeni fakultet",
  workType: "Seminarski rad",
  student: "Demo Student",
  mentor: "Demo Mentor",
};
const MODEL: ExportModel = {
  title: "Naslov",
  blocks: [
    {
      kind: "paragraph",
      runs: [
        { text: "Odlomak.", bold: false, italic: false, superscript: false, subscript: false },
      ],
    },
  ],
};

const rule = (
  name: string,
  value: FacultyRule["value"],
  status: FacultyRule["status"] = "verified",
) =>
  ({
    ruleId: `demo-profil--${name}`,
    label: name,
    category: "format",
    value,
    status,
  }) as FacultyRule;

function format(overrides: Partial<FacultyFormat> = {}): FacultyFormat {
  return {
    profileId: "demo-profil",
    packageVersion: "1",
    font: "Arial",
    size: 11,
    spacing: 1.5,
    citationStyle: null,
    titlePageTemplateId: null,
    declarationId: null,
    tableLines: "grid" as const,
    tableWhole: null,
    rules: [rule("margins", { top: 2.5, right: 2, bottom: 2.5, left: 3.5 })],
    ...overrides,
  };
}

/** The stored (uncompressed) entries of a ZIP written by writeZip. */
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

describe("pageSetupOf", () => {
  it("is A4_PAGE itself without the faculty's rules", () => {
    expect(pageSetupOf(null)).toBe(A4_PAGE);
  });

  it("takes each margin in cm as twips, the font, the size in half points and the line", () => {
    expect(pageSetupOf(format())).toEqual({
      ...A4_PAGE,
      margins: { top: 1417, right: 1134, bottom: 1417, left: 1984 },
      text: { font: "Arial", halfPoints: 22, line: 360 },
    });
  });

  it("falls back to Times New Roman, 12 pt and 1.5 where the package states none", () => {
    expect(pageSetupOf(format({ font: null, size: null, spacing: null })).text).toEqual({
      font: "Times New Roman",
      halfPoints: 24,
      line: 360,
    });
  });

  it.each([
    ["a size of 0", { size: 0 }],
    ["a negative size", { size: -12 }],
    ["a size over 24 pt", { size: 72 }],
    ["a spacing of 0", { spacing: 0 }],
    ["a negative spacing", { spacing: -1 }],
    ["a spacing over 3", { spacing: 10 }],
  ])("takes the default size and spacing for %s (review of #1800, t. 5)", (_, changed) => {
    // Double spacing unless the case changes it, so the default 1.5 (360) is seen.
    const text = pageSetupOf(format({ spacing: 2, ...changed })).text;
    expect(text?.halfPoints).toBe("size" in changed ? 24 : 22);
    expect(text?.line).toBe("spacing" in changed ? 360 : 480);
    expect(text?.halfPoints).toBeGreaterThan(0);
    expect(text?.line).toBeGreaterThan(0);
  });

  it.each([
    [
      "an unverified rule",
      [rule("margins", { top: 2, right: 2, bottom: 2, left: 2 }, "unverified")],
    ],
    ["a side below 1 cm", [rule("margins", { top: 0.5, right: 2, bottom: 2, left: 2 })]],
    ["a side above 5 cm", [rule("margins", { top: 6, right: 2, bottom: 2, left: 2 })]],
    ["a side missing", [rule("margins", { top: 2, right: 2, bottom: 2 })]],
    ["a list", [rule("margins", [2, 2, 2, 2])]],
    [
      "another profile's rule",
      [{ ...rule("margins", { top: 2, right: 2, bottom: 2, left: 2 }), ruleId: "drugi--margins" }],
    ],
  ])("keeps the A4 margin for %s", (_, rules) => {
    const page = pageSetupOf(format({ rules }));
    expect(page.margins).toBeUndefined();
    expect(sidesOf(page)).toEqual({ top: 1418, right: 1418, bottom: 1418, left: 1418 });
  });

  const sides = (right: number) => ({ top: 2.5, right, bottom: 2.5, left: 2.5 });
  const marginsFrom = (...rules: FacultyRule[]) => pageSetupOf(format({ rules })).margins;

  it("takes the rulebook's margins when the margins rule is not verified or is absent", () => {
    const book = rule("margins-pravilnik-2025", sides(2));
    const expected = { top: 1417, right: 1134, bottom: 1417, left: 1417 };
    expect(marginsFrom(rule("margins", sides(2.5), "unverified"), book)).toEqual(expected);
    expect(marginsFrom(book)).toEqual(expected);
    expect(marginsFrom(rule("margins", sides(3)), book)?.right).toBe(1701);
    expect(marginsFrom(rule("margins-pravilnik-2025", sides(2), "unverified"))).toBeUndefined();
    expect(marginsFrom(book, rule("margins-pravilnik-2011", sides(2.5)))).toBeUndefined();
    expect(marginsFrom(rule("margins-2024", sides(2)))).toBeUndefined();
  });

  it("prints the FFOS psychology thesis with the right margin of the 2025 rulebook", () => {
    const id = "ffos-psihologija-diplomski";
    const faculty = facultyFormatOf(id, lektaPackageOf(id)!);
    expect(pageShapeOf(faculty).margins).toEqual({ top: 2.5, right: 2, bottom: 2.5, left: 2.5 });
  });

  it("turns the margins with a landscape page", () => {
    const page = pageSetupOf(format());
    expect(textWidthOf(page, false)).toBe(11906 - 1984 - 1134);
    expect(textWidthOf(page, true)).toBe(16838 - 1417 - 1417);
    expect(textWidthOf(A4_PAGE, false)).toBe(11906 - 2 * 1418);
  });
});

describe("the DOCX and the ODT with the faculty's page", () => {
  it("stay byte-equal without it: no setup, A4_PAGE and pageSetupOf(null) give the same bytes", () => {
    const none = renderDocx(MODEL, COVER);
    expect(renderDocx(MODEL, COVER, A4_PAGE)).toEqual(none);
    expect(renderDocx(MODEL, COVER, pageSetupOf(null))).toEqual(none);
    const odt = renderOdt(MODEL, COVER);
    expect(renderOdt(MODEL, COVER, pageSetupOf(null))).toEqual(odt);
    const styles = entries(none).get("word/styles.xml") ?? "";
    expect(styles).not.toContain("w:docDefaults");
    expect(entries(odt).get("styles.xml")).not.toContain("style:default-style");
  });

  it("writes each margin and the body text defaults in the DOCX", () => {
    const files = entries(renderDocx(MODEL, COVER, pageSetupOf(format())));
    expect(files.get("word/document.xml")).toContain(
      '<w:pgMar w:top="1417" w:right="1134" w:bottom="1417" w:left="1984"',
    );
    expect(files.get("word/styles.xml")).toContain(
      '<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:cs="Arial" w:eastAsia="Arial"/><w:sz w:val="22"/><w:szCs w:val="22"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="360" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>',
    );
  });

  it("writes each margin and the paragraph default in the ODT", () => {
    const styles = entries(renderOdt(MODEL, COVER, pageSetupOf(format()))).get("styles.xml") ?? "";
    expect(styles).toContain(
      'fo:margin-top="0.9840in" fo:margin-bottom="0.9840in" fo:margin-left="1.3778in" fo:margin-right="0.7875in"',
    );
    expect(styles).toContain(
      '<style:default-style style:family="paragraph"><style:paragraph-properties fo:line-height="150%" fo:margin-bottom="0.0833in"/><style:text-properties style:font-name="Arial" fo:font-family="&apos;Arial&apos;" fo:font-size="11pt"/></style:default-style>',
    );
    expect(styles).toContain(
      '<style:font-face style:name="Arial" svg:font-family="&apos;Arial&apos;"/>',
    );
  });

  it("declares Courier New once when the faculty asks for it", () => {
    const styles = entries(
      renderOdt(MODEL, COVER, pageSetupOf(format({ font: "Courier New" }))),
    ).get("styles.xml")!;
    expect(styles.split('<style:font-face style:name="Courier New"').length - 1).toBe(1);
    expect(styles).toContain(
      'style:font-name="Courier New" fo:font-family="&apos;Courier New&apos;" fo:font-size=',
    );
  });

  it("escapes a font name in both files", () => {
    const page = pageSetupOf(format({ font: 'A&B "C"' }));
    expect(entries(renderDocx(MODEL, COVER, page)).get("word/styles.xml")).toContain(
      'w:ascii="A&amp;B &quot;C&quot;"',
    );
    expect(entries(renderOdt(MODEL, COVER, page)).get("styles.xml")).toContain(
      'style:name="A&amp;B &quot;C&quot;"',
    );
  });
});

// IZVOZ-PORAVNANJE-SRV: justified text by the faculty's rules.
describe("justified text by the faculty's rules", () => {
  const byRules = (...rules: FacultyRule[]) => pageSetupOf(format({ rules }), "word", 2);
  const runs = [
    { text: "Odlomak.", bold: false, italic: false, superscript: false, subscript: false },
  ];
  const own = (align?: "left" | "center") =>
    ({ kind: "paragraph", runs, ...(align === undefined ? {} : { align }) }) as const;
  const heading = { kind: "heading", level: 1, number: "1", runs } as const;
  const model: ExportModel = {
    title: "Naslov",
    blocks: [heading, own(), own("left"), own("center")],
  };
  const count = (text: string | undefined, part: string) => (text ?? "").split(part).length - 1;

  it("is read only from verified rules that agree", () => {
    expect(byRules(rule("justify", true)).justified).toBe(true);
    expect(byRules(rule("justify-2026", true)).justified).toBe(true);
    expect(byRules()).not.toHaveProperty("justified");
    expect(byRules(rule("justify", true, "unverified"))).not.toHaveProperty("justified");
    expect(byRules(rule("justify", false))).not.toHaveProperty("justified");
    expect(byRules(rule("justify", true), rule("justify-2026", false))).not.toHaveProperty(
      "justified",
    );
    expect(byRules(rule("justifying", true))).not.toHaveProperty("justified");
  });

  it("is read only from version 2 of our printing", () => {
    const profile = format({ rules: [rule("justify", true)] });
    for (const target of ["general", "word", "preview"] as const) {
      const first = pageSetupOf(profile, target, 1);
      expect(first).toEqual(pageSetupOf(format({ rules: [] }), target, 1));
      expect(first).toEqual(pageSetupOf(profile, target));
      expect(pageSetupOf(profile, target, 2)).toEqual({ ...first, justified: true });
    }
    expect(pageSetupOf(null, "word", 2)).toBe(A4_PAGE);
  });

  it("justifies a paragraph in the DOCX and leaves the alignment the student set", () => {
    const xml = entries(renderDocx(model, COVER, byRules(rule("justify", true)))).get(
      "word/document.xml",
    );
    expect(count(xml, '<w:jc w:val="both"/>')).toBe(1);
    expect(xml).toContain('<w:p><w:pPr><w:jc w:val="left"/></w:pPr>');
    expect(xml).toContain('<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr>');
  });

  it("does the same in the ODT", () => {
    const xml = entries(renderOdt(model, COVER, byRules(rule("justify", true)))).get("content.xml");
    expect(count(xml, 'fo:text-align="justify"')).toBe(1);
    expect(xml).toContain('fo:text-align="start"');
  });

  it("changes nothing without the rule", () => {
    const page = byRules(rule("justify", true, "unverified"));
    expect(renderDocx(model, COVER, page)).toEqual(renderDocx(model, COVER, byRules()));
    expect(renderOdt(model, COVER, page)).toEqual(renderOdt(model, COVER, byRules()));
  });
});

// NATPIS-SRV: the place of the captions of tables and pictures.
describe("captions by the faculty's rules", () => {
  const at = (captionPosition: Record<string, string>) => ({ captionPosition });
  const setup = (...rules: FacultyRule[]) => pageSetupOf(format({ rules }));

  it.each([
    ["one rule for both", [rule("element-caption-rules", at({ table: "below", figure: "above" }))]],
    [
      "a rule for each",
      [
        rule("element-caption-table", at({ table: "below" })),
        rule("element-caption-rules-figure", at({ figure: "above" })),
      ],
    ],
  ])("takes the verified place: %s", (_, rules) => {
    expect(setup(...rules).captions).toEqual({ table: "below", figure: "above" });
  });

  it.each([
    ["no rule", []],
    ["the usual places", [rule("element-caption-rules", at({ table: "above", figure: "below" }))]],
    ["an unverified rule", [rule("element-caption-rules", at({ table: "below" }), "unverified")]],
    [
      "two rules that differ",
      [
        rule("element-caption-rules", at({ table: "below" })),
        rule("element-caption-table", at({ table: "above" })),
      ],
    ],
    ["another value", [rule("element-caption-rules", "below"), rule("element-sources", true)]],
  ])("keeps the page as it was for %s", (_, rules) => {
    expect(setup(...rules)).not.toHaveProperty("captions");
  });

  const table = (rows: string[][]): ExportModel["blocks"][number] => ({
    kind: "table",
    caption: "Tablica 1. Ogled",
    rows,
    header: false,
    stripes: false,
    landscape: false,
    merges: [],
    cellFills: [],
    source: "Izvor: DZS",
  });
  const picture: ExportModel["blocks"][number] = {
    kind: "image",
    caption: "Slika 1. Ogled",
    unavailable: "Nema slike.",
    widthPercent: 50,
    align: "center",
    landscape: false,
    source: "Izvor: autor",
  };
  const model = (rows = [["prva"], ["zadnja"]]): ExportModel => ({
    title: "Naslov",
    blocks: [table(rows), picture],
  });
  const TEXTS = /Tablica 1\. Ogled|zadnja|Izvor: DZS|Slika 1\. Ogled|Nema slike\.|Izvor: autor/gu;
  const orders = (page: PageSetup) =>
    [
      entries(renderDocx(model(), COVER, page)).get("word/document.xml"),
      entries(renderOdt(model(), COVER, page)).get("content.xml"),
    ].map((xml) => xml?.match(TEXTS));

  it("prints a table's caption above and a picture's below when no rule says otherwise", () => {
    const usual = ["Tablica 1. Ogled", "zadnja", "Izvor: DZS"].concat([
      "Nema slike.",
      "Slika 1. Ogled",
      "Izvor: autor",
    ]);
    expect(orders(A4_PAGE)).toEqual([usual, usual]);
    expect(orders(setup())).toEqual([usual, usual]);
  });

  it("prints them the other way round where the faculty asks, the source still last", () => {
    const page = setup(rule("element-caption-rules", at({ table: "below", figure: "above" })));
    const asked = ["zadnja", "Tablica 1. Ogled", "Izvor: DZS"].concat([
      "Slika 1. Ogled",
      "Nema slike.",
      "Izvor: autor",
    ]);
    expect(orders(page)).toEqual([asked, asked]);
  });

  const below = rule("element-caption-rules", at({ table: "below" }));

  it("keeps the last row with the caption below it", () => {
    const doc = entries(renderDocx(model(), COVER, setup(below))).get("word/document.xml") ?? "";
    expect(
      [...doc.matchAll(/<w:tr>.*?<\/w:tr>/gu)].map(([row]) => row.includes("keepNext")),
    ).toEqual([false, true]);
    const odt = entries(renderOdt(model(), COVER, setup(below))).get("content.xml") ?? "";
    // The table comes first after the cover, so it also starts the page.
    expect(odt).toMatch(
      /style:family="table"><style:table-properties [^>]*fo:break-before="page" fo:keep-with-next="always"/u,
    );
  });

  it.each([
    [10, true],
    [11, false],
  ])("lets a long table with its caption below break over the pages in ODT: %i rows", (n, kept) => {
    const rows = Array.from({ length: n }, (_, i) => [`redak ${i}`]);
    const odt = entries(renderOdt(model(rows), COVER, setup(below))).get("content.xml") ?? "";
    const style = /style:family="table"[^>]*><style:table-properties [^>]*>/u.exec(odt)?.[0];
    expect(style?.includes("fo:keep-with-next")).toBe(kept);
  });

  it("turns the page for a landscape table with its caption below in ODT", () => {
    const blocks = [...MODEL.blocks, { ...table([["prva"], ["zadnja"]]), landscape: true }];
    const odt = entries(renderOdt({ title: "N", blocks }, COVER, setup(below))).get("content.xml");
    // The table comes before its caption, so it is the one that names the page.
    expect(odt).toMatch(/style:family="table" style:master-page-name="Landscape"/u);
  });

  it.each([[[["prva"], ["zadnja"]]], [[["jedina"]]]])(
    "starts a page before a table with its caption below: %j",
    (rows) => {
      const page = pageSetupOf(format({ rules: [below] }), "word");
      const blocks = [...MODEL.blocks, { kind: "pageBreak" } as const, ...model(rows).blocks];
      const doc = entries(renderDocx({ title: "N", blocks }, COVER, page)).get("word/document.xml");
      const cell = /<w:tc>.*?<\/w:tc>/u.exec(doc ?? "")?.[0] ?? "";
      expect(cell).toContain("<w:pageBreakBefore/></w:pPr>");
      expect(cell.match(/<w:pPr>/gu)).toHaveLength(1);
      expect(cell).not.toMatch(/pageBreakBefore\/><w:keepNext/u);
    },
  );
});

// REPRO-OBLIK-LISTA: the page of the export in the units of the web's sheet.
describe("pageShapeOf", () => {
  it("gives the export's page in centimetres, points and lines, without the profile", () => {
    const shape = pageShapeOf(
      format({
        spacing: 1.15,
        rules: [
          rule("margins", { top: 2.5, right: 2, bottom: 3, left: 3.5 }),
          rule("page-number-start-at-intro", true),
        ],
      }),
    );
    expect(shape).toEqual({
      font: "Arial",
      size: 11,
      spacing: 1.15,
      margins: { top: 2.5, right: 2, bottom: 3, left: 3.5 },
      numberStart: "intro",
      numberPosition: "center",
      romanFront: false,
    });
    expect(JSON.stringify(shape)).not.toContain("demo-profil");
  });

  it("has the usual page where the rules say nothing or are not verified", () => {
    const quiet = { font: null, size: null, spacing: null };
    const margins = rule("margins", { top: 4, right: 4, bottom: 4, left: 4 }, "unverified");
    expect(pageShapeOf(format({ ...quiet, rules: [margins] }))).toEqual({
      font: "Times New Roman",
      size: 12,
      spacing: 1.5,
      margins: { top: 2.5, right: 2.5, bottom: 2.5, left: 2.5 },
      numberStart: "body",
      numberPosition: "center",
      romanFront: false,
    });
  });
});
