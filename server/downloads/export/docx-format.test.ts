import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import { merlinHr } from "../../../locales/index.ts";
import {
  DOCUMENT_COLORS,
  DOCUMENT_COLOR_HEX,
  validateVersionedDocument,
  type RichDocument,
} from "../../domain/index.ts";
import {
  A4_PAGE,
  buildExportModel,
  renderDocx,
  renderOdt,
  type ExportCover,
  type ExportLabels,
} from "./index.ts";
import { writeZip } from "./zip.ts";

const LABELS: ExportLabels = {
  listing: "Ispis koda",
  codeRoles: { output: "Izlaz", before: "Prije", after: "Poslije" },
  codeLines: "redci",
  boxes: {
    definition: "Definicija",
    theorem: "Teorem",
    lemma: "Lema",
    corollary: "Korolar",
    example: "Primjer",
    remark: "Napomena",
    proof: "Dokaz",
  },
  table: "Tablica",
  image: "Slika",
  source: "Izvor:",
  imageUnavailable: "Slika nije dostupna.",
  license: "Licencija:",
  music: { abc: "Notni zapis (ABC)", musicxml: "Notni zapis (MusicXML)" },
  citations: merlinHr.exportLabels.citations,
  literature: merlinHr.exportLabels.literature,
};
const COVER: ExportCover = {
  institution: "Ustanova",
  unit: "",
  workType: "",
  student: "Demo Student",
  mentor: "",
};
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const text = (value: string, ...marks: unknown[]) => ({ type: "text", text: value, marks });

/** The stored entries of the deterministic (uncompressed) ZIP. */
function entries(bytes: Uint8Array): Map<string, string> {
  const zip = Buffer.from(bytes);
  const out = new Map<string, string>();
  for (let at = 0; zip.readUInt32LE(at) === 0x04034b50;) {
    const size = zip.readUInt32LE(at + 18);
    const nameLength = zip.readUInt16LE(at + 26);
    const start = at + 30 + nameLength + zip.readUInt16LE(at + 28);
    const name = zip.toString("utf8", at + 30, at + 30 + nameLength);
    out.set(name, zip.toString("utf8", start, start + size));
    at = start + size;
  }
  return out;
}

function modelOf(nodes: readonly object[], fields: object = {}) {
  const document = {
    schemaVersion: 5,
    nodes,
    sources: [],
    ...fields,
  } as unknown as RichDocument;
  // Only what the server would store is exported here.
  const outcome = validateVersionedDocument(document);
  expect(outcome.ok ? [] : outcome.errors).toEqual([]);
  return buildExportModel(document, LABELS, { kind: "legacy" });
}
const docx = (nodes: readonly object[], page = A4_PAGE) =>
  entries(renderDocx(modelOf(nodes), COVER, page));
const body = (nodes: readonly object[], page = A4_PAGE) =>
  docx(nodes, page).get("word/document.xml")!;
const odt = (nodes: readonly object[]) => entries(renderOdt(modelOf(nodes), COVER));
const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

const paragraph = (value: string, fields: object = {}) => ({
  type: "paragraph",
  id: id(1),
  children: [text(value)],
  ...fields,
});
const LAYOUT = {
  lineSpacing: 115,
  spaceBefore: 120,
  spaceAfter: 0,
  firstLineIndent: 709,
  border: { sides: ["top", "bottom", "left"], style: "dashed", width: 12, color: "red" },
  shading: "yellow",
  keepTogether: true,
  keepWithNext: false,
  pageBreakBefore: true,
  widowControl: false,
};
const RED = DOCUMENT_COLOR_HEX.red.text;
const YELLOW = DOCUMENT_COLOR_HEX.yellow.fill;
/** LAYOUT in Word, up to where a list stands and from there on. */
const FLAGS =
  '<w:keepNext w:val="0"/><w:keepLines/><w:pageBreakBefore/><w:widowControl w:val="0"/>';
const side = (name: string) =>
  `<w:${name} w:val="dashed" w:sz="12" w:space="4" w:color="${RED.slice(1)}"/>`;
const REST =
  `<w:pBdr>${side("top")}${side("left")}${side("bottom")}</w:pBdr>` +
  `<w:shd w:val="clear" w:color="auto" w:fill="${YELLOW.slice(1)}"/>` +
  '<w:spacing w:before="120" w:after="0" w:line="276" w:lineRule="auto"/>';

describe("the formatting of document v5 in Word", () => {
  it("writes the whole layout of a paragraph in the order of the schema", () => {
    const xml = body([paragraph("Tekst", { layout: LAYOUT, align: "justify", indent: 1 })]);
    expect(xml).toContain(
      `<w:p><w:pPr>${FLAGS}${REST}<w:ind w:left="360" w:firstLine="709"/><w:jc w:val="both"/></w:pPr>`,
    );
  });

  it("writes the layout of a heading, a list item, a quote and a paragraph in a box", () => {
    const layout = LAYOUT;
    const xml = body([
      { type: "heading", id: id(1), level: 2, layout, children: [text("Naslov")] },
      { type: "bulletItem", id: id(2), layout, children: [text("a")] },
      { type: "orderedItem", id: id(3), layout, children: [text("b")] },
      { type: "quote", id: id(4), layout, children: [text("c")] },
      {
        type: "box",
        id: id(5),
        kind: "example",
        children: [paragraph("d", { id: id(6), layout })],
      },
    ]);
    const rest = `${REST}<w:ind w:firstLine="709"/></w:pPr>`;
    expect(xml).toContain(`<w:pStyle w:val="Heading2"/>${FLAGS}${rest}`);
    expect(xml).toContain(`<w:pStyle w:val="Quote"/>${FLAGS}${rest}`);
    for (const list of [1, 2])
      expect(xml).toContain(
        `<w:pPr>${FLAGS}<w:numPr><w:ilvl w:val="0"/><w:numId w:val="${list}"/></w:numPr>${rest}`,
      );
    expect(xml).toContain(`<w:p><w:pPr>${FLAGS}${rest}<w:r><w:t xml:space="preserve">d</w:t>`);
  });

  it("writes a negative first line as a hanging one, and one property alone", () => {
    expect(body([paragraph("a", { layout: { firstLineIndent: -425 } })])).toContain(
      '<w:p><w:pPr><w:ind w:hanging="425"/></w:pPr>',
    );
    expect(body([paragraph("a", { layout: { widowControl: true } })])).toContain(
      "<w:p><w:pPr><w:widowControl/></w:pPr>",
    );
    expect(body([paragraph("a", { layout: { pageBreakBefore: false } })])).toContain(
      '<w:p><w:pPr><w:pageBreakBefore w:val="0"/></w:pPr>',
    );
  });

  it("keeps one page break where the document starts a page before the block", () => {
    const nodes = [
      paragraph("a"),
      { type: "pageBreak", id: id(2) },
      paragraph("b", { id: id(3), layout: { keepWithNext: true, pageBreakBefore: false } }),
    ];
    const layout = { numberStart: "body", numberPosition: "right", romanFront: false } as const;
    const xml = body(nodes, { ...A4_PAGE, layout });
    const last = xml.slice(xml.lastIndexOf("<w:p>", xml.indexOf(">b<")), xml.indexOf(">b<"));
    expect(last).toContain("<w:pPr><w:keepNext/><w:pageBreakBefore/></w:pPr>");
  });

  it.each<[mark: string | object, property: string]>([
    [
      { type: "underlineStyle", style: "single", color: "red" },
      `<w:u w:val="single" w:color="${RED.slice(1)}"/>`,
    ],
    [{ type: "underlineStyle", style: "double" }, '<w:u w:val="double"/>'],
    [{ type: "underlineStyle", style: "dotted" }, '<w:u w:val="dotted"/>'],
    [{ type: "underlineStyle", style: "dashed" }, '<w:u w:val="dash"/>'],
    [
      { type: "underlineStyle", style: "wavy", color: "red" },
      `<w:u w:val="wave" w:color="${RED.slice(1)}"/>`,
    ],
    ["smallCaps", "<w:smallCaps/>"],
    [{ type: "letterSpacing", twips: -40 }, '<w:spacing w:val="-40"/>'],
    [{ type: "letterSpacing", twips: 200 }, '<w:spacing w:val="200"/>'],
    ...DOCUMENT_COLORS.map((color): [object, string] => [
      { type: "textColor", color },
      `<w:color w:val="${DOCUMENT_COLOR_HEX[color].text.slice(1)}"/>`,
    ]),
  ])("writes the mark %j", (mark, property) => {
    expect(body([paragraph("", { children: [text("a", mark)] })])).toContain(
      `<w:r><w:rPr>${property}</w:rPr><w:t xml:space="preserve">a</w:t>`,
    );
  });

  it("writes a character of the student and a check box as the bullet of their items", () => {
    const item = (n: number, fields: object) => ({
      type: "bulletItem",
      id: id(n),
      children: [text(`s${n}`)],
      ...fields,
    });
    const numbering = docx([
      item(1, {}),
      item(2, { marker: "&" }),
      item(3, { marker: "&", level: 1 }),
      item(4, { checked: true, marker: "&" }),
      item(5, { checked: false }),
      item(6, { checked: true }),
    ]).get("word/numbering.xml")!;
    const instances = [...numbering.matchAll(/<w:num .*?<\/w:num>/gu)].map(([xml]) => [
      /w:lvlText w:val="([^"]*)"/u.exec(xml)?.[1],
      xml.includes("Segoe UI Symbol"),
    ]);
    // The first item has the usual bullet of its level; the last continues the fourth.
    expect(instances).toEqual([
      [undefined, false],
      ["&amp;", false],
      ["&amp;", false],
      ["☒", true],
      ["☐", true],
    ]);
  });

  const list = (
    items: readonly (readonly [level: number, style?: string, start?: number | undefined])[],
  ) =>
    items.map(([level, listStyle, start], n) => ({
      type: "orderedItem",
      id: id(n + 1),
      children: [text("s")],
      ...(level ? { level } : {}),
      ...(listStyle ? { listStyle } : {}),
      ...(start ? { start } : {}),
    }));
  const MULTI = "decimalMultilevel";

  it("numbers (i) and 1.1, with a level that was skipped as its first", () => {
    const { blocks } = modelOf(
      list([
        [0, "lowerRomanParens", 4],
        [0, MULTI],
        [1, MULTI],
        [1, MULTI],
        [2, MULTI],
        [0, MULTI],
        [2, MULTI],
        [1, "upperLetterDot", 3],
        [2, MULTI, 7],
      ]),
    );
    expect(blocks.map((block) => "marker" in block && block.marker)).toEqual(
      ["(iv)", "5", "5.1", "5.2", "5.2.1", "6", "6.1.1", "C.", "6.3.7"], //
    );
  });

  /** What Word shows for the decimal lists: one set of counters for each abstract list. */
  function shownByWord(parts: Map<string, string>, skippedCounts: boolean): string[] {
    const numbering = parts.get("word/numbering.xml")!;
    const levelsOf = (xml: string) =>
      new Map(
        [...xml.matchAll(/<w:lvl w:ilvl="(\d)">.*?<w:lvlText w:val="([^"]*)"/gu)].map(
          ([, level, marker]) => [Number(level), marker!],
        ),
      );
    const all = (tag: string, key: string) =>
      new Map(
        [...numbering.matchAll(new RegExp(`<w:${tag} w:${key}="(\\d+)">.*?</w:${tag}>`, "gu"))].map(
          ([xml, own]) => [own!, xml],
        ),
      );
    const [lists, instances] = [all("abstractNum", "abstractNumId"), all("num", "numId")];
    const counters = new Map<string, (number | undefined)[]>();
    const used = new Set<string>();
    const items = parts
      .get("word/document.xml")!
      .matchAll(/<w:ilvl w:val="(\d)"\/><w:numId w:val="(\d+)"\/>/gu);
    return [...items].map(([, at, own]) => {
      const level = Number(at);
      const instance = instances.get(own!)!;
      const list = /w:abstractNumId w:val="(\d+)"/u.exec(instance)![1]!;
      const counts = counters.get(list) ?? [];
      counters.set(list, counts);
      const first = /startOverride w:val="(\d+)"/u.exec(instance)?.[1];
      counts[level] =
        first !== undefined && !used.has(own!) ? Number(first) : (counts[level] ?? 0) + 1;
      used.add(own!);
      counts.length = level + 1;
      if (skippedCounts) for (let i = 0; i < level; i++) counts[i] ??= 1;
      const marker = levelsOf(instance).get(level) ?? levelsOf(lists.get(list)!).get(level)!;
      return marker.replace(/%(\d)/gu, (_, n: string) => String(counts[Number(n) - 1] ?? 1));
    });
  }

  it("makes Word count 1.1 as the other exports write it", () => {
    let seed = 7;
    const random = (n: number) => (seed = (seed * 48_271) % 2_147_483_647) % n;
    for (let round = 0; round < 300; round++) {
      const nodes = list(
        Array.from({ length: 14 }, () => [
          random(4),
          random(4) ? MULTI : "decimalDot",
          random(6) ? undefined : random(9) + 1,
        ]),
      );
      const markers = modelOf(nodes).blocks.map((b) => (b.kind === "ordered" ? b.marker : ""));
      const parts = docx(nodes);
      expect(shownByWord(parts, false)).toEqual(markers);
      expect(shownByWord(parts, true)).toEqual(markers);
    }
  });

  it("keeps the text of a level within what Word reads, and one instance for one list", () => {
    const long = docx(
      list([
        ...Array.from({ length: 8 }, (_, i) => [i, "decimalDot", 32_767] as const),
        [8, MULTI],
      ]),
    ).get("word/numbering.xml")!;
    for (const [, marker] of long.matchAll(/w:lvlText w:val="([^"]*)"/gu))
      expect(marker!.length).toBeLessThanOrEqual(31);
    const plain = docx(
      list([
        [0, MULTI],
        [1, MULTI],
        [1, MULTI],
        [0, MULTI],
        [1, MULTI],
      ]),
    );
    expect(plain.get("word/numbering.xml")!.match(/<w:num /gu)).toHaveLength(1);
    expect(docx(list([[0]])).get("word/numbering.xml")).not.toContain('abstractNumId="2"');
  });

  it("writes a list of definitions in named styles, and only then adds the styles", () => {
    const parts = docx([
      paragraph("Pojam", { definition: "term" }),
      paragraph("Opis", { id: id(2), definition: "description", indent: 1 }),
    ]);
    const xml = parts.get("word/document.xml")!;
    expect(xml).toContain('<w:pPr><w:pStyle w:val="DefinitionTerm"/></w:pPr>');
    expect(xml).toContain('<w:pStyle w:val="DefinitionDescription"/><w:ind w:left="1080"/>');
    expect(parts.get("word/styles.xml")).toContain('w:styleId="DefinitionTerm"');
    expect(parts.get("word/styles.xml")).toContain('w:styleId="DefinitionDescription"');
    expect(docx([paragraph("a")]).get("word/styles.xml")).not.toContain("Definition");
  });
});

describe("the formatting of document v5 in OpenDocument", () => {
  it("writes the layout and the marks", () => {
    const parts = odt([
      paragraph("a", { layout: LAYOUT, definition: "description" }),
      paragraph("", {
        id: id(2),
        children: [
          text(
            "b",
            { type: "underlineStyle", style: "double", color: "red" },
            "smallCaps",
            { type: "textColor", color: "red" },
            { type: "letterSpacing", twips: 30 },
          ),
        ],
      }),
    ]);
    const content = parts.get("content.xml")!;
    for (const property of [
      'style:parent-style-name="Definition_20_Description"',
      'fo:break-before="page"',
      'fo:text-indent="0.4924in"',
      'fo:line-height="115%"',
      'fo:margin-top="0.0833in"',
      'fo:margin-bottom="0.0000in"',
      `fo:border-bottom="1.5pt dashed ${RED}"`,
      `fo:background-color="${YELLOW}"`,
      'fo:keep-together="always"',
      'fo:keep-with-next="auto"',
      'fo:widows="0"',
      `fo:color="${RED}"`,
      'fo:font-variant="small-caps"',
      'fo:letter-spacing="1.5pt"',
      `style:text-underline-type="double" style:text-underline-width="auto" style:text-underline-color="${RED}"`,
    ])
      expect(content).toContain(property);
    expect(content).not.toContain("fo:border-right");
    expect(parts.get("styles.xml")).toContain('style:name="Definition_20_Description"');
    expect(parts.get("styles.xml")).not.toContain("Definition_20_Term");
  });

  it("adds the indent of a description to the one its style has", () => {
    const content = (indent: number, definition?: string) =>
      odt([paragraph("a", { indent, ...(definition ? { definition } : {}) })]).get("content.xml")!;
    expect(content(1)).toContain('fo:margin-left="0.2500in"');
    expect(content(1, "description")).toContain('fo:margin-left="0.7500in"');
  });

  it("prints the character and the check box of an item", () => {
    const content = odt([
      { type: "bulletItem", id: id(1), marker: "✓", children: [text("a")] },
      { type: "bulletItem", id: id(2), checked: false, children: [text("b")] },
    ]).get("content.xml")!;
    expect(content).toContain("✓ ");
    expect(content).toContain("☐ ");
  });
});

describe("the paragraph styles of the student (§2.24)", () => {
  const styleId = (n: number) => `77777777-7777-4777-8777-${String(n).padStart(12, "0")}`;
  const STYLES = [
    {
      id: styleId(1),
      name: "Moj <isticak>",
      align: "center",
      indent: 1,
      layout: { ...LAYOUT, keepWithNext: true },
      marks: ["bold", "italic", "underline", "smallCaps", { type: "textColor", color: "red" }],
    },
    { id: styleId(2), name: "Samo ime" },
  ];
  const files = (nodes: readonly object[], paragraphStyles: readonly object[] = STYLES) => {
    const model = modelOf(nodes, { paragraphStyles });
    const word = entries(renderDocx(model, COVER));
    const open = entries(renderOdt(model, COVER));
    return {
      body: word.get("word/document.xml")!,
      styles: word.get("word/styles.xml")!,
      content: open.get("content.xml")!,
      odtStyles: open.get("styles.xml")!,
    };
  };

  it("are styles of Word under the student's names, and the paragraph only names its own", () => {
    const { body: xml, styles } = files([paragraph("a", { style: styleId(1) })]);
    expect(xml).toContain(
      '<w:p><w:pPr><w:pStyle w:val="OwnStyle1"/></w:pPr><w:r><w:t xml:space="preserve">a</w:t></w:r></w:p>',
    );
    expect(styles).toContain(
      '<w:style w:type="paragraph" w:customStyle="1" w:styleId="OwnStyle1"><w:name w:val="Moj &lt;isticak&gt;"/><w:basedOn w:val="Normal"/><w:qFormat/><w:pPr>' +
        '<w:keepNext/><w:keepLines/><w:pageBreakBefore/><w:widowControl w:val="0"/>' +
        `${REST}<w:ind w:left="360" w:firstLine="709"/><w:jc w:val="center"/></w:pPr>` +
        `<w:rPr><w:b/><w:i/><w:smallCaps/><w:color w:val="${RED.slice(1)}"/><w:u w:val="single"/></w:rPr></w:style>`,
    );
    // Also a style no paragraph uses.
    expect(styles).toContain(
      'w:styleId="OwnStyle2"><w:name w:val="Samo ime"/><w:basedOn w:val="Normal"/><w:qFormat/></w:style>',
    );
  });

  it("are named styles of OpenDocument, the parent of what the paragraph adds", () => {
    const { content, odtStyles } = files([
      // The first paragraph also starts the page after the cover.
      paragraph("x", { id: id(9) }),
      paragraph("a", { style: styleId(1) }),
      paragraph("b", { id: id(2), style: styleId(1), align: "right" }),
    ]);
    expect(content).toContain('<text:p text:style-name="OwnStyle1">a</text:p>');
    expect(content).toMatch(
      /style:parent-style-name="OwnStyle1"><style:paragraph-properties fo:text-align="end"\/>/u,
    );
    const at = odtStyles.indexOf('style:name="OwnStyle1"');
    const own = odtStyles.slice(at, odtStyles.indexOf("</style:style>", at));
    expect(own).toContain('style:display-name="Moj &lt;isticak&gt;"');
    for (const property of [
      'fo:break-before="page"',
      'fo:text-align="center"',
      'fo:margin-left="0.2500in"',
      'fo:font-weight="bold"',
      'fo:font-style="italic"',
      'fo:font-variant="small-caps"',
      `fo:color="${RED}"`,
    ]) {
      expect(own).toContain(property);
    }
    expect(odtStyles).toContain('style:display-name="Samo ime"');
  });

  it("give way to what the paragraph says itself, also when it takes something away", () => {
    const border = { sides: ["right"], style: "single", width: 4 };
    const own = (n: number) =>
      paragraph("a", {
        id: id(n),
        style: styleId(1),
        align: "left",
        indent: 0,
        layout: { pageBreakBefore: false, border },
      });
    const { body: xml, content } = files([own(1), own(2)]);
    expect(xml).toContain(
      '<w:pPr><w:pStyle w:val="OwnStyle1"/><w:pageBreakBefore w:val="0"/><w:pBdr><w:top w:val="nil"/><w:left w:val="nil"/><w:bottom w:val="nil"/><w:right w:val="single"',
    );
    expect(xml).toContain('<w:ind w:left="0"/><w:jc w:val="left"/>');
    // The first one starts the page after the cover, so it keeps that break, once.
    const [first, second] = content.split('style:parent-style-name="OwnStyle1"').slice(1);
    expect(first!.split("</style:style>")[0]!.match(/fo:break-before="[^"]*"/gu)).toEqual([
      'fo:break-before="page"',
    ]);
    const odt = second!.split("</style:style>")[0];
    for (const property of [
      'fo:break-before="auto"',
      'fo:text-align="start"',
      'fo:border-top="none"',
      'fo:border-left="none"',
      'fo:border-bottom="none"',
    ]) {
      expect(odt).toContain(property);
    }
    expect(odt).not.toContain('fo:border-right="none"');
  });

  it("reach a paragraph in a box, and a style that is gone changes nothing", () => {
    const box = (style?: string) => ({
      type: "box",
      id: id(3),
      kind: "remark",
      children: [paragraph("b", { id: id(4), ...(style ? { style } : {}) })],
    });
    expect(files([box(styleId(1))]).body).toContain('<w:pStyle w:val="OwnStyle1"/>');
    expect(files([box(styleId(1))]).content).toContain('"OwnStyle1"');
    const gone = files([paragraph("a", { style: styleId(9) }), box(styleId(9))]);
    const plain = files([paragraph("a"), box()]);
    expect(gone).toEqual(plain);
  });

  it("take the first free number where the file has a style of that name", () => {
    const { styles, odtStyles } = files(
      [paragraph("a")],
      [
        { id: styleId(1), name: "Naslov" },
        { id: styleId(2), name: "TITLE" },
        { id: styleId(3), name: "Title 2" },
        { id: styleId(4), name: "normal" },
      ],
    );
    for (const name of ["Naslov", "TITLE 3", "Title 2", "normal 2"]) {
      expect(styles).toContain(`<w:name w:val="${name}"/>`);
      expect(odtStyles).toContain(`style:display-name="${name}"`);
    }
    // No two styles of the file share a name, whatever the letters.
    for (const [xml, pattern] of [
      [styles, /<w:name w:val="([^"]*)"/gu],
      [odtStyles, /style:(?:display-)?name="([^"]*)" style:family/gu],
    ] as const) {
      const names = [...xml.matchAll(pattern)].map((match) => match[1]!.toLowerCase());
      expect(new Set(names).size).toBe(names.length);
    }
  });

  it("leave the files of a work without them as they were", () => {
    const model = modelOf([paragraph("a")]);
    expect(model).not.toHaveProperty("styles");
    expect(entries(renderDocx(model, COVER)).get("word/styles.xml")).not.toContain("OwnStyle");
    expect(entries(renderOdt(model, COVER)).get("styles.xml")).not.toContain("OwnStyle");
  });
});

describe("a work without the new fields", () => {
  /** What v5 could already hold; the hashes are of the files the exporter wrote before. */
  const OLD = [
    { type: "heading", id: id(1), level: 1, children: [text("Uvod")] },
    paragraph("Tekst", { id: id(2), align: "justify", indent: 2 }),
    paragraph("", {
      id: id(3),
      children: [
        text("a", "bold", "italic", "underline", "strike"),
        text("b", "sup"),
        text("c", { type: "link", href: "https://example.org/" }),
      ],
    }),
    { type: "bulletItem", id: id(4), children: [text("a")] },
    { type: "bulletItem", id: id(5), level: 1, listStyle: "dash", children: [text("b")] },
    { type: "orderedItem", id: id(6), start: 4, children: [text("c")] },
    { type: "quote", id: id(7), children: [text("d")] },
    {
      type: "box",
      id: id(8),
      kind: "remark",
      children: [paragraph("e", { id: id(9), align: "right" })],
    },
  ];

  it("keeps the bytes of its Word and OpenDocument files", () => {
    const model = modelOf(OLD);
    // The title in the properties of the file (ED-NOV-02) is all that was added since.
    const parts = entries(renderDocx(model, COVER));
    expect(parts.delete("docProps/core.xml")).toBe(true);
    const before = [...parts].map(([name, xml]) => ({
      name,
      data: new TextEncoder().encode(
        xml.replace(/<(?:Override|Relationship) [^>]*docProps\/core\.xml[^>]*\/>/u, ""),
      ),
    }));
    expect(sha(writeZip(before))).toBe(
      "d9bcf892a2feabbadcc736a57257214846818c9c95cf52c2667d70954f2addd5",
    );
    expect(sha(renderOdt(model, COVER))).toBe(
      "b1edf7968d89be04aa8712fef01cb3a4f282b4a92a51e3e40728adc2352b3fff",
    );
  });
});
