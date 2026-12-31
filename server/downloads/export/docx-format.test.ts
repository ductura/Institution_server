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

const LABELS: ExportLabels = {
  listing: "Ispis koda",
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

function modelOf(nodes: readonly object[]) {
  const document = {
    schemaVersion: 5,
    nodes,
    sources: [],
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
    expect(sha(renderDocx(model, COVER))).toBe(
      "28083329f89c994cc61a5669a06409c3b6720630c72a08b7560e459de3090e6b",
    );
    expect(sha(renderOdt(model, COVER))).toBe(
      "48312bee34b82f451659bca27fbf5e0360ede2c90f7669090a07312e2510aea1",
    );
  });
});
