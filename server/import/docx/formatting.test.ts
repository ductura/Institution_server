// UVOZ-IZOSTAVLJENO-SRV: the formatting of a DOCX the content does not carry, by kind. Packages
// are built in memory with invented text.
import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";

import { IMPORT_READ_LIMITS } from "../../contracts/index.ts";
import { DOCUMENT_COLOR_HEX, type DocumentColor } from "../../domain/index.ts";

import { W_NS } from "./convert.ts";
import { createFormatting, FORMATTING_OMITTED_KINDS } from "./formatting.ts";
import { readDocx, readDocxV4 } from "./index.ts";
import type { XmlElement } from "./xml.ts";

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PKG = "http://schemas.openxmlformats.org/package/2006";
const TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml";
const MATH = 'xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"';

type Parts = { styles?: string; numbering?: string; footnotes?: string };

function pack(body: string, parts: Parts = {}): Uint8Array {
  const extra = Object.entries(parts);
  return zipSync({
    "[Content_Types].xml": strToU8(
      `${HEAD}<Types xmlns="${PKG}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="${TYPE}.document.main+xml"/></Types>`,
    ),
    "_rels/.rels": strToU8(
      `${HEAD}<Relationships xmlns="${PKG}/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="word/document.xml"/></Relationships>`,
    ),
    "word/_rels/document.xml.rels": strToU8(
      `${HEAD}<Relationships xmlns="${PKG}/relationships"><Relationship Id="rId9" Type="${REL}/hyperlink" Target="https://example.invalid/" TargetMode="External"/>${extra.map(([name], i) => `<Relationship Id="rId${i + 1}" Type="${REL}/${name}" Target="${name}.xml"/>`).join("")}</Relationships>`,
    ),
    "word/document.xml": strToU8(
      `${HEAD}<w:document ${W} ${MATH} xmlns:r="${REL}"><w:body>${body}</w:body></w:document>`,
    ),
    ...Object.fromEntries(
      extra.map(([name, xml]) => [
        `word/${name}.xml`,
        strToU8(`${HEAD}<w:${name} ${W}>${xml}</w:${name}>`),
      ]),
    ),
  });
}

function read(body: string, parts?: Parts) {
  const result = readDocxV4(
    pack(body, parts),
    IMPORT_READ_LIMITS,
    undefined,
    undefined,
    false,
    true,
  );
  if (!result.ok) throw new Error(result.code);
  return result;
}
const lost = (body: string, parts?: Parts) =>
  Object.fromEntries(read(body, parts).formattingOmitted.map(({ kind, count }) => [kind, count]));

const r = (rPr = "", text = "Tekst") => `<w:r><w:rPr>${rPr}</w:rPr><w:t>${text}</w:t></w:r>`;
const p = (runs = r(), pPr = "") => `<w:p><w:pPr>${pPr}</w:pPr>${runs}</w:p>`;
const cell = (content: string) => `<w:tbl><w:tr><w:tc>${content}</w:tc></w:tr></w:tbl>`;
const outline = (level: number) => `<w:outlineLvl w:val="${level}"/>`;
const LISTED = '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>';
const numbering = `<w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>`;
const style = (id: string, type: string, inner: string, name = id) =>
  `<w:style w:type="${type}" w:styleId="${id}"><w:name w:val="${name}"/>${inner}</w:style>`;
const NOTE = '<w:r><w:footnoteReference w:id="1"/></w:r>';
const noteOf = (content: string) => `<w:footnote w:id="1">${content}</w:footnote>`;
const note = (runs: string) => ({ footnotes: noteOf(p(runs)) });

/**
 * For each kind a file with it, and the same file without it. What a body paragraph of document
 * v5 carries (server/http/import/word-roundtrip.test.ts) stands in a cell here, where it is still left out.
 */
const CASES: [kind: string, having: string, without: string, parts?: Parts][] = [
  ["alignment", cell(p(r(), '<w:jc w:val="center"/>')), p(r(), '<w:jc w:val="left"/>')],
  ["alignment", cell(p(r(), '<w:jc w:val="both"/>')), p("", '<w:jc w:val="both"/>')],
  ["bold", p(r() + NOTE), cell(p(r("<w:b/>"))), note(r("<w:b/>"))],
  ["caps", p(r("<w:caps/>")), p(r('<w:caps w:val="0"/>'))],
  ["caps", cell(p(r("<w:smallCaps/>"))), p(r("<w:smallCaps/>"))],
  ["color", p(r('<w:color w:val="FF0000"/>')), p(r('<w:color w:val="auto"/>'))],
  ["fontSize", p(r('<w:sz w:val="40"/>')), p(r('<w:szCs w:val="40"/>'))],
  ["headingLevel", p(r(), outline(3)), p(r(), outline(2))],
  ["headingNumber", p(r(), outline(0) + LISTED), p(r(), outline(0)), { numbering }],
  ["hiddenText", p(r("<w:vanish/>")), p(r('<w:vanish w:val="0"/><w:webHidden/>'))],
  ["hiddenText", p(r("<w:specVanish/>")), p(r('<w:specVanish w:val="0"/>'))],
  ["highlight", cell(p(r('<w:highlight w:val="yellow"/>'))), p(r('<w:highlight w:val="none"/>'))],
  ["highlight", p(r('<w:shd w:fill="FFFF00"/>')), p(r('<w:shd w:fill="auto"/>'))],
  ["indent", cell(p(r(), '<w:ind w:left="720"/>')), p(r(), '<w:ind w:left="0"/>')],
  ["italic", p(r() + NOTE), cell(p(r("<w:i/>"))), note(r("<w:i/>"))],
  ["lineBreak", p(`${r()}<w:r><w:br/></w:r>${r()}`), p(r() + r())],
  ["lineBreak", p(r() + NOTE), cell(p() + p()), { footnotes: noteOf(p() + p() + p("")) }],
  ["link", p(`<w:hyperlink r:id="rId9">${r()}</w:hyperlink>`), p()],
  ["link", p(`<w:hyperlink w:anchor="a">${r()}</w:hyperlink>`), p('<w:hyperlink r:id="rId9"/>')],
  ["listMarker", cell(p(r(), LISTED)), p(r(), LISTED), { numbering }],
  ["pageBreak", p(`${r()}<w:r><w:br w:type="page"/></w:r>`), p()],
  ["pageBreak", cell(p(r(), "<w:pageBreakBefore/>")), p(r(), "<w:pageBreakBefore/>")],
  ["pageBreak", p(r(), "<w:sectPr/>"), p(r(), '<w:sectPr><w:type w:val="continuous"/></w:sectPr>')],
  ["strikethrough", cell(p(r("<w:strike/>"))), p(r('<w:strike w:val="false"/>'))],
  ["strikethrough", p(r("<w:dstrike/>")), p()],
  [
    "subscript",
    cell(p(r('<w:vertAlign w:val="subscript"/>'))),
    p(r('<w:vertAlign w:val="baseline"/>')),
  ],
  ["superscript", cell(p(r('<w:vertAlign w:val="superscript"/>'))), p()],
  ["symbol", p(`${r()}<w:r><w:sym w:font="Symbol" w:char="F061"/></w:r>`), p()],
  ["symbol", p(r('<w:rFonts w:ascii="Symbol"/>', "a&#xF061;b")), p(r("", "aαb"))],
  ["tab", p(`${r()}<w:r><w:tab/></w:r>${r()}`), p()],
  ["underline", cell(p(r('<w:u w:val="single"/>'))), p(r('<w:u w:val="single"/>'))],
  ["underlineStyle", cell(p(r('<w:u w:val="double"/>'))), p(r('<w:u w:val="double"/>'))],
  // A line of Word the document has no name for.
  ["underlineStyle", p(r('<w:u w:val="thick"/>')), p(r('<w:u w:val="none"/>'))],
];

describe("the formatting a DOCX import leaves out", () => {
  it.each(CASES)("counts %s only when the file has it (%#)", (kind, having, without, parts) => {
    expect(lost(having, parts)).toEqual({ [kind]: 1 });
    expect(lost(without, parts)).toEqual({});
  });

  // What the run has, the marks it gives besides `imported`, and what is counted as left out.
  const LOOKS: [rPr: string, marks: unknown[], omitted: string[]][] = [
    ['<w:u w:val="single"/>', ["underline"], []],
    ['<w:u w:val="double"/>', [{ type: "underlineStyle", style: "double" }], []],
    ['<w:u w:val="dash"/>', [{ type: "underlineStyle", style: "dashed" }], []],
    [
      '<w:u w:val="single" w:color="1849DC"/>',
      [{ type: "underlineStyle", style: "single", color: "blue" }],
      [],
    ],
    [
      '<w:u w:val="wave" w:color="1849DC"/>',
      [{ type: "underlineStyle", style: "wavy", color: "blue" }],
      [],
    ],
    // Another colour than the document's own is not approximated; the line stays.
    ['<w:u w:val="single" w:color="FF0000"/>', ["underline"], []],
    ['<w:u w:val="thick"/>', [], ["underlineStyle"]],
    ['<w:color w:val="1849DC"/>', [{ type: "textColor", color: "blue" }], []],
    ['<w:color w:val="FF0000"/>', [], ["color"]],
    ['<w:smallCaps/><w:caps w:val="0"/>', ["smallCaps"], []],
    ["<w:caps/><w:smallCaps/>", [], ["caps"]],
    ['<w:spacing w:val="200"/>', [{ type: "letterSpacing", twips: 200 }], []],
    ['<w:spacing w:val="-40"/>', [{ type: "letterSpacing", twips: -40 }], []],
    ['<w:spacing w:val="201"/>', [], []],
    ['<w:spacing w:val="-41"/>', [], []],
    ['<w:spacing w:val="0"/>', [], []],
    ['<w:spacing w:val="1.5"/>', [], []],
    ['<w:highlight w:val="darkBlue"/>', [{ type: "highlight", color: "FILL:blue" }], []],
    ['<w:highlight w:val="black"/>', [], ["highlight"]],
    ['<w:shd w:val="clear" w:fill="C0FFEE"/>', [{ type: "highlight", color: "#c0ffee" }], []],
    ['<w:shd w:val="clear" w:fill="000080"/>', [], ["highlight"]],
    ['<w:shd w:val="pct20" w:fill="C0FFEE"/>', [], ["highlight"]],
    [
      '<w:highlight w:val="yellow"/><w:shd w:val="clear" w:fill="C0FFEE"/>',
      [{ type: "highlight", color: "FILL:yellow" }],
      [],
    ],
    [
      '<w:highlight w:val="none"/><w:shd w:val="clear" w:fill="C0FFEE"/>',
      [{ type: "highlight", color: "#c0ffee" }],
      [],
    ],
  ];
  it.each(LOOKS)("reads the look of a run: %s", (rPr, marks, omitted) => {
    const result = read(p(r(rPr)));
    const [node] = result.content.nodes as { children: { marks: unknown[] }[] }[];
    const expected = JSON.stringify([...marks, "imported"]).replace(
      /FILL:(\w+)/u,
      (_, name: DocumentColor) => DOCUMENT_COLOR_HEX[name].fill,
    );
    expect(node?.children[0]?.marks).toEqual(JSON.parse(expected));
    expect(result.formattingOmitted.map(({ kind }) => kind)).toEqual(omitted);
  });

  it("has a case for every kind, in code unit order", () => {
    expect([...new Set(CASES.map(([kind]) => kind))]).toEqual([...FORMATTING_OMITTED_KINDS]);
    expect([...FORMATTING_OMITTED_KINDS].sort()).toEqual([...FORMATTING_OMITTED_KINDS]);
  });

  it("lists several kinds at once, once each and in order", () => {
    const body =
      p(r("<w:dstrike/><w:b/>") + r('<w:color w:val="00B050"/>'), '<w:jc w:val="distribute"/>') +
      p(r('<w:u w:val="thick"/>'), outline(4)) +
      p(`<w:hyperlink r:id="rId9">${r("<w:dstrike/>")}</w:hyperlink>`);
    expect(read(body).formattingOmitted).toEqual([
      { kind: "alignment", count: 1 },
      { kind: "color", count: 1 },
      { kind: "headingLevel", count: 1 },
      { kind: "link", count: 1 },
      { kind: "strikethrough", count: 2 },
      { kind: "underlineStyle", count: 1 },
    ]);
  });

  it("counts a stretch of text once however Word splits it, and every symbol", () => {
    const red = '<w:color w:val="FF0000"/>';
    expect(lost(p(r(red) + r(`${red}<w:b/>`) + r("", " ") + r(red)))).toEqual({ color: 1 });
    expect(lost(p(r(red) + r() + r(red)) + p(r(red)))).toEqual({ color: 3 });
    const sym = '<w:sym w:font="Symbol" w:char="F061"/>';
    expect(lost(p(`<w:r>${sym}${sym}<w:t>a</w:t>${sym}</w:r>`))).toEqual({ symbol: 3 });
  });

  it("counts every symbol typed as text, whose code stays without its font", () => {
    const typed = "&#xF061;a&#xE000;&#xF8FF;&#xF0000;&#x10FFFD;";
    const result = read(p(r("", typed)));
    expect(result.formattingOmitted).toEqual([{ kind: "symbol", count: 5 }]);
    expect(result.content.nodes).toMatchObject([
      { children: [{ text: "\u{F061}a\u{E000}\u{F8FF}\u{F0000}\u{10FFFD}" }] },
    ]);
    expect(lost(cell(p(r("", typed))))).toEqual({ symbol: 5 });
    expect(lost(p(r() + NOTE), note(r("", `b${typed}`)))).toEqual({ symbol: 5 });
  });

  it("counts nothing in deleted text and in the instruction of a field", () => {
    const field = (type: string) => `<w:r><w:fldChar w:fldCharType="${type}"/></w:r>`;
    const inner =
      '<w:r><w:tab/><w:br/><w:sym w:font="Symbol" w:char="F061"/><w:t>&#xF061;</w:t></w:r>';
    expect(lost(p(`${r()}<w:del>${r("<w:strike/>")}</w:del>`))).toEqual({});
    expect(lost(p(field("begin") + inner + field("separate") + r() + field("end")))).toEqual({});
  });
});

describe("formatting from styles", () => {
  const styles =
    `<w:docDefaults><w:rPrDefault><w:rPr/></w:rPrDefault></w:docDefaults>` +
    style("Base", "paragraph", '<w:pPr><w:jc w:val="center"/></w:pPr><w:rPr><w:b/></w:rPr>') +
    style(
      "Own",
      "paragraph",
      '<w:basedOn w:val="Base"/><w:pPr><w:ind w:left="720"/><w:pageBreakBefore/></w:pPr><w:rPr><w:strike/><w:sz w:val="40"/></w:rPr>',
    ) +
    style("Strong", "character", "<w:rPr><w:b/></w:rPr>") +
    style(
      "Hyperlink",
      "character",
      '<w:rPr><w:color w:val="0563C1"/><w:u w:val="single"/></w:rPr>',
    ) +
    style(
      "H1",
      "paragraph",
      '<w:pPr><w:jc w:val="center"/></w:pPr><w:rPr><w:color w:val="2F5496"/></w:rPr>',
      "heading 1",
    );
  const own = '<w:pStyle w:val="Own"/>';

  it("reads the paragraph style with its base, without its size, indent and break", () => {
    expect(lost(p(r(), own), { styles })).toEqual({ alignment: 1, bold: 1, strikethrough: 1 });
  });
  it("lets the paragraph and the run undo what a style sets", () => {
    const plain = r('<w:b w:val="0"/><w:strike w:val="0"/>');
    expect(lost(p(plain, `${own}<w:jc w:val="left"/>`), { styles })).toEqual({});
  });
  it("counts the bold of a character style, and none where the run carries it", () => {
    expect(lost(p(r('<w:rStyle w:val="Strong"/>')), { styles })).toEqual({ bold: 1 });
    expect(lost(p(r('<w:rStyle w:val="Strong"/><w:b/>')), { styles })).toEqual({});
  });
  it("counts neither the look of a heading style nor that of a link style", () => {
    expect(lost(p(r(), '<w:pStyle w:val="H1"/>'), { styles })).toEqual({});
    const link = `<w:hyperlink r:id="rId9">${r('<w:rStyle w:val="Hyperlink"/>')}</w:hyperlink>`;
    expect(lost(p(link), { styles })).toEqual({ link: 1 });
  });
  it("reads the default paragraph style and the defaults of the file", () => {
    const byDefault = `<w:docDefaults><w:rPrDefault><w:rPr><w:color w:val="333333"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:pPr><w:jc w:val="both"/></w:pPr></w:style>`;
    expect(lost(p(), { styles: byDefault })).toEqual({ alignment: 1, color: 1 });
  });
  it("ends on styles based on each other", () => {
    const loop =
      style("A", "paragraph", '<w:basedOn w:val="B"/>') +
      style("B", "paragraph", '<w:basedOn w:val="A"/><w:rPr><w:strike/></w:rPr>');
    expect(lost(p(r(), '<w:pStyle w:val="A"/>'), { styles: loop })).toEqual({ strikethrough: 1 });
  });
});

it("reads each style element once, however many styles are based on it", () => {
  const reads = new Map<string, number>();
  const w = (local: string, val?: string, children: XmlElement[] = []): XmlElement => ({
    ns: W_NS,
    local,
    attributes: val === undefined ? [] : [{ ns: W_NS, local: "val", value: val }],
    children,
  });
  /** A style whose run properties count how often they are read. */
  const counted = (id: string, basedOn: string, kind: string): XmlElement => ({
    ...w("style", undefined, [
      w("name", id),
      w("basedOn", basedOn),
      {
        ...w("rPr"),
        get children() {
          reads.set(id, (reads.get(id) ?? 0) + 1);
          return [w(kind)];
        },
      },
    ]),
    attributes: [{ ns: W_NS, local: "styleId", value: id }],
  });
  const ids = Array.from({ length: 500 }, (_, i) => `S${i}`);
  // Two shared styles based on each other, and many styles based on them.
  const root = w("styles", undefined, [
    counted("Shared", "Loop", "strike"),
    counted("Loop", "Shared", "caps"),
    ...ids.map((id) => counted(id, "Shared", "smallCaps")),
  ]);
  const formatting = createFormatting(root);
  for (const id of [...ids, ...ids, "Loop"]) {
    formatting.open(w("pPr", undefined, [w("pStyle", id)]), { kind: "paragraph" });
    expect(formatting.run(undefined)).toEqual(["strikethrough", "caps"]);
    formatting.run(w("rPr", undefined, [w("rStyle", id)]));
  }
  expect(reads.size).toBe(502);
  expect([...new Set(reads.values())]).toEqual([1]);
});

describe("hidden text, which the content shows", () => {
  const vanish = "<w:rPr><w:vanish/></w:rPr>";
  const styles =
    style("Base", "paragraph", vanish) +
    style("Below", "paragraph", '<w:basedOn w:val="Base"/>') +
    style("Shown", "paragraph", '<w:basedOn w:val="Base"/><w:rPr><w:vanish w:val="0"/></w:rPr>') +
    style("Special", "paragraph", "<w:rPr><w:specVanish/></w:rPr>") +
    style("Hidden", "character", vanish) +
    style("Hyperlink", "character", `<w:rPr><w:color w:val="0563C1"/><w:vanish/></w:rPr>`) +
    style("H1", "paragraph", '<w:rPr><w:color w:val="2F5496"/><w:vanish/></w:rPr>', "heading 1") +
    style("Q", "paragraph", vanish, "Quote");
  const named = (id: string, runs = r()) => p(runs, `<w:pStyle w:val="${id}"/>`);

  it.each(["Base", "Below", "Special", "H1", "Q"])("counts it from the style %s", (id) => {
    expect(lost(named(id), { styles })).toEqual({ hiddenText: 1 });
  });
  it("counts it from a character style and the style of a link", () => {
    expect(lost(p(r('<w:rStyle w:val="Hidden"/>')), { styles })).toEqual({ hiddenText: 1 });
    expect(lost(p(r('<w:rStyle w:val="Hyperlink"/>')), { styles })).toEqual({ hiddenText: 1 });
  });
  it("counts none where the text is shown again", () => {
    expect(lost(named("Shown"), { styles })).toEqual({});
    expect(lost(named("Base", r('<w:vanish w:val="0"/>')), { styles })).toEqual({});
    // Hidden by both styles is shown, as for every toggle.
    expect(lost(named("Base", r('<w:rStyle w:val="Hidden"/>')), { styles })).toEqual({});
  });
  it("counts stretches, in cells and footnotes too, and keeps the text", () => {
    const hidden = r("<w:vanish/>", "skriveno");
    expect(lost(p(hidden + hidden + r() + hidden))).toEqual({ hiddenText: 2 });
    expect(lost(cell(p(hidden)))).toEqual({ hiddenText: 1 });
    expect(lost(p(r() + NOTE), note(hidden))).toEqual({ hiddenText: 1 });
    expect(JSON.stringify(read(p(hidden)).content)).toContain("skriveno");
  });
  it("counts neither deleted text nor a hidden end of a paragraph", () => {
    const deleted = `<w:del><w:r><w:rPr><w:vanish/></w:rPr><w:delText>x</w:delText></w:r></w:del>`;
    const result = read(p(r() + deleted, vanish));
    expect(result.formattingOmitted).toEqual([]);
    expect(result.traces).toEqual([{ traceKind: "deletion", count: 1 }]);
  });
});

describe("formatting in footnotes and tables", () => {
  it("counts the text of a footnote, which carries no mark", () => {
    expect(lost(p(r() + NOTE), note(r("<w:i/>")))).toEqual({ italic: 1 });
    expect(lost(p(r() + NOTE), note(r()))).toEqual({});
  });
  it("counts a heading a style names in a footnote as a heading, not by its look", () => {
    const styles =
      style("N", "paragraph", "<w:rPr><w:b/></w:rPr>", "heading 1") +
      style("O", "paragraph", `<w:basedOn w:val="N"/>`) +
      style("L", "paragraph", `<w:pPr>${LISTED}</w:pPr>`) +
      style("Q", "paragraph", "<w:rPr><w:i/></w:rPr>", "Quote");
    const inNote = (id: string, runs = r()) =>
      lost(p(r() + NOTE), { styles, footnotes: noteOf(p(runs, `<w:pStyle w:val="${id}"/>`)) });
    expect(inNote("N")).toEqual({ headingLevel: 1 });
    expect(inNote("O")).toEqual({ headingLevel: 1 });
    expect(inNote("N", r("<w:i/>"))).toEqual({ headingLevel: 1, italic: 1 });
    expect(inNote("L")).toEqual({ listMarker: 1 });
    expect(inNote("Q")).toEqual({ italic: 1 });
  });
  it("counts a footnote left out whole only as a footnote", () => {
    const long = read(p(r() + NOTE), note(r("<w:i/>", "a".repeat(20_000))));
    expect(long.omitted).toEqual([{ omittedKind: "footnote", count: 1 }]);
    expect(long.formattingOmitted).toEqual([]);
  });
  it("counts a table read again as paragraphs once, by what the paragraphs lose", () => {
    const big = cell(p(r("<w:b/><w:dstrike/>")) + p(r("", "a".repeat(20_000))));
    const result = read(big);
    expect(result.omitted).toEqual([{ omittedKind: "table", count: 1 }]);
    expect(result.formattingOmitted).toEqual([{ kind: "strikethrough", count: 1 }]);
  });
});

describe("what the review lists against what each of the two readers carries", () => {
  /** One DOCX through the reader of the review and the one of work.imports.post. */
  const both = (body: string, parts?: Parts) => {
    const review = read(body, parts);
    const stored = readDocx(pack(body, parts), IMPORT_READ_LIMITS);
    if (!stored.ok) throw new Error(stored.code);
    return {
      lost: Object.fromEntries(review.formattingOmitted.map(({ kind, count }) => [kind, count])),
      review: review.content.nodes,
      stored: stored.content.nodes,
    };
  };
  const BULLET = `<w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>`;

  it("leaves out what only the import keeps: the marks and blocks of a cell", () => {
    const body = cell(
      p(r("<w:b/>", "Zaglavlje")) +
        p(r("<w:i/>", "Kurziv")) +
        p(r("", "Naslov"), outline(1)) +
        p(r("", "Stavka"), LISTED),
    );
    const { lost, review, stored } = both(body, { numbering: BULLET });
    expect(review).toMatchObject([{ type: "table", rows: [["Zaglavlje Kurziv Naslov Stavka"]] }]);
    expect(stored).toMatchObject([
      { type: "paragraph", children: [{ text: "Zaglavlje", marks: ["bold"] }] },
      { type: "paragraph", children: [{ text: "Kurziv", marks: ["italic"] }] },
      { type: "heading", level: 2, children: [{ text: "Naslov" }] },
      { type: "bulletItem", children: [{ text: "Stavka" }] },
    ]);
    expect(lost).toEqual({});
  });

  it("leaves out what only the review shows: underline, lists and formulas", () => {
    const formula = "<m:oMath><m:r><m:t>x</m:t></m:r></m:oMath>";
    const body =
      p(r('<w:u w:val="single"/>')) + p(r(), LISTED.replace('"0"', '"1"')) + p(r() + formula);
    const second = numbering.replace(
      "</w:abstractNum>",
      (end) =>
        `<w:lvl w:ilvl="1"><w:numFmt w:val="decimal"/><w:lvlText w:val="%2."/></w:lvl>${end}`,
    );
    const { lost, review, stored } = both(body, { numbering: second });
    expect(review).toMatchObject([
      { children: [{ marks: ["underline", "imported"] }] },
      { type: "orderedItem", level: 1 },
      { children: [{ type: "text" }, { type: "inlineFormula", tex: "x" }] },
    ]);
    expect(stored).toMatchObject([
      { children: [{ marks: [] }] },
      { type: "bulletItem" },
      { children: [{ type: "text", text: "Tekst" }] },
    ]);
    expect(JSON.stringify(stored)).not.toMatch(/underline|level|formula/iu);
    expect(lost).toEqual({});
  });

  it("lists what neither has: the italic of a footnote, a number, a deep heading in a cell", () => {
    const body =
      p(r() + NOTE) + cell(p(r('<w:u w:val="single"/>'), LISTED) + p(r("<w:strike/>"), outline(5)));
    const { lost, review, stored } = both(body, { numbering, ...note(r("<w:i/>", "Napomena")) });
    expect(review).toMatchObject([
      { children: [{ type: "text" }, { type: "footnote", text: "Napomena" }] },
      { type: "table" },
    ]);
    expect(JSON.stringify(stored)).not.toContain("Napomena");
    expect(stored).toMatchObject([{}, { type: "bulletItem" }, { type: "heading", level: 3 }]);
    expect(lost).toEqual({
      headingLevel: 1,
      italic: 1,
      listMarker: 1,
      strikethrough: 1,
      underline: 1,
    });
  });
});

it("counts nothing for the readers without lists", () => {
  const result = readDocxV4(pack(p(r("<w:strike/>"))), IMPORT_READ_LIMITS);
  expect(result.ok && result.formattingOmitted).toEqual([]);
});

it("counts a large document within the time the reader has", () => {
  // Styles based on one another, many runs and a table that is read twice.
  const styles = Array.from({ length: 1000 }, (_, i) =>
    style(`S${i}`, "paragraph", `<w:basedOn w:val="S${i + 1}"/><w:rPr><w:strike/></w:rPr>`),
  ).join("");
  const word = (i: number) => ((i * 2_654_435_761) >>> 0).toString(36);
  const runs = Array.from(
    { length: 6000 },
    (_, i) => r('<w:color w:val="FF0000"/>', word(i)) + r("", word(i + 6000)),
  );
  const paragraphs = Array.from({ length: 300 }, (_, i) =>
    p(runs.slice(i * 20, i * 20 + 20).join(""), `<w:pStyle w:val="S${i}"/>`),
  ).join("");
  const started = Date.now();
  expect(lost(paragraphs + cell(p(runs.join(""))), { styles })).toEqual({
    color: 12_000,
    strikethrough: 300,
  });
  expect(Date.now() - started).toBeLessThan(2000);
});

describe("a page break before a paragraph with an equation or no text", () => {
  const BREAK = "<w:pageBreakBefore/>";
  const equation = "<m:oMathPara><m:oMath><m:r><m:t>x</m:t></m:r></m:oMath></m:oMathPara>";
  const breaks = (body: string) =>
    (read(body).content.nodes as { type: string; layout?: { pageBreakBefore?: boolean } }[]).map(
      (node) => [node.type, node.layout?.pageBreakBefore],
    );

  it("starts one new page for the text around an equation", () => {
    const body = p(r() + equation + r(), BREAK);
    expect(breaks(body)).toEqual([
      ["paragraph", true],
      ["formula", undefined],
      ["paragraph", false],
    ]);
    expect(lost(body)).toEqual({});
  });

  it.each([
    ["only an equation", p(equation, BREAK)],
    ["an equation before the text", p(equation + r(), BREAK)],
    ["an empty heading", p("", outline(0) + BREAK)],
  ])("counts it as left out on %s when no block carries it", (_, body) => {
    const carried = breaks(body).some(([, value]) => value === true);
    expect(lost(body)["pageBreak"] ?? 0).toBe(carried ? 0 : 1);
  });
});
