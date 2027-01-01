// ED-POB-120-SRV: the lists of a DOCX in document v5: level, marker and the number Word shows.
// Packages are built in memory with invented text.
import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";

import { IMPORT_READ_LIMITS } from "../../contracts/index.ts";
import { validateDocumentV5, type DocumentNodeV5 } from "../../domain/index.ts";

import { convertDocumentV4 } from "./convert-v4.ts";
import { readDocxV4, readXml, type XmlElement } from "./index.ts";

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PKG = "http://schemas.openxmlformats.org/package/2006";
const TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml";

function pack(body: string, numbering?: string, styles?: string): Uint8Array {
  const parts = { numbering, styles };
  const extra = Object.entries(parts).filter(([, xml]) => xml !== undefined);
  return zipSync({
    "[Content_Types].xml": strToU8(
      `${HEAD}<Types xmlns="${PKG}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="${TYPE}.document.main+xml"/></Types>`,
    ),
    "_rels/.rels": strToU8(
      `${HEAD}<Relationships xmlns="${PKG}/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="word/document.xml"/></Relationships>`,
    ),
    "word/_rels/document.xml.rels": strToU8(
      `${HEAD}<Relationships xmlns="${PKG}/relationships">${extra.map(([name], i) => `<Relationship Id="rId${i + 1}" Type="${REL}/${name}" Target="${name}.xml"/>`).join("")}</Relationships>`,
    ),
    "word/document.xml": strToU8(`${HEAD}<w:document ${W}><w:body>${body}</w:body></w:document>`),
    ...Object.fromEntries(
      extra.map(([name, xml]) => [
        `word/${name}.xml`,
        strToU8(`${HEAD}<w:${name} ${W}>${xml}</w:${name}>`),
      ]),
    ),
  });
}

const p = (pPr: string, text = "Stavka") =>
  `<w:p><w:pPr>${pPr}</w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
const item = (numId: number, level = 0, text = "Stavka") =>
  p(`<w:numPr><w:ilvl w:val="${level}"/><w:numId w:val="${numId}"/></w:numPr>`, text);
const lvl = (level: number, format: string, text: string, rest = "", start = 1) =>
  `<w:lvl w:ilvl="${level}"><w:start w:val="${start}"/><w:numFmt w:val="${format}"/>${rest}<w:lvlText w:val="${text}"/></w:lvl>`;
const abstract = (id: number, inner: string) =>
  `<w:abstractNum w:abstractNumId="${id}">${inner}</w:abstractNum>`;
const num = (id: number, of: number, inner = "") =>
  `<w:num w:numId="${id}"><w:abstractNumId w:val="${of}"/>${inner}</w:num>`;
const restart = (level: number, start: number) =>
  `<w:lvlOverride w:ilvl="${level}"><w:startOverride w:val="${start}"/></w:lvlOverride>`;
const THREE = abstract(
  0,
  lvl(0, "decimal", "%1.") + lvl(1, "lowerLetter", "%2)") + lvl(2, "lowerRoman", "%3."),
);

function nodesOf(bytes: Uint8Array): readonly DocumentNodeV5[] {
  const read = readDocxV4(bytes, IMPORT_READ_LIMITS, undefined, undefined, false, true);
  if (!read.ok) throw new Error(read.code);
  expect(validateDocumentV5(read.content).ok).toBe(true);
  return read.content.nodes as readonly DocumentNodeV5[];
}
/** Each block as type, level, marker and start, in short. */
const short = (nodes: readonly DocumentNodeV5[]) =>
  nodes.map((node) => {
    if (node.type !== "bulletItem" && node.type !== "orderedItem") return node.type;
    const start = node.type === "orderedItem" ? node.start : undefined;
    return [
      node.type === "orderedItem" ? "#" : "*",
      node.level ?? 0,
      ...(node.listStyle === undefined ? [] : [node.listStyle]),
      ...(start === undefined ? [] : [`start=${start}`]),
    ].join(" ");
  });
const listed = (body: string, numbering?: string, styles?: string) =>
  short(nodesOf(pack(body, numbering, styles)));

describe("the lists of a DOCX", () => {
  it.each([
    ["decimal", "%1.", "# 0"],
    ["decimal", "%1)", "# 0 decimalParen"],
    ["decimal", "(%1)", "# 0 decimalParen"],
    ["lowerLetter", "%1)", "# 0 lowerLetterParen"],
    ["upperLetter", "%1.", "# 0 upperLetterDot"],
    ["lowerRoman", "%1.", "# 0 lowerRomanDot"],
    ["upperRoman", "%1.", "# 0 upperRomanDot"],
    // A format document v5 does not have stays numbered.
    ["decimalZero", "%1.", "# 0"],
    ["bullet", "\uf0b7", "* 0"],
    ["bullet", "•", "* 0"],
    ["bullet", "o", "* 0 circle"],
    ["bullet", "\uf0a7", "* 0 square"],
    ["bullet", "–", "* 0 dash"],
    ["bullet", "➢", "* 0"],
    // Fixed text before the paragraph is no number, and no marker at all is no list.
    ["decimal", "-", "* 0 dash"],
    ["none", "%1", "paragraph"],
    ["decimal", "", "paragraph"],
  ])("reads %s with the text %s", (format, text, expected) => {
    expect(listed(item(1), abstract(0, lvl(0, format, text)) + num(1, 0))).toEqual([expected]);
  });

  it("keeps all nine levels and restarts a level under a new higher item", () => {
    const levels = Array.from({ length: 9 }, (_, i) => lvl(i, "decimal", `%${i + 1}.`)).join("");
    const nodes = listed(
      Array.from({ length: 9 }, (_, i) => item(1, i)).join(""),
      abstract(0, levels) + num(1, 0),
    );
    expect(nodes.map((n) => n.split(" ")[1])).toEqual([..."012345678"]);
    expect(
      listed(
        item(1) + item(1, 1) + item(1, 1) + item(1) + item(1, 1) + item(1, 2),
        THREE + num(1, 0),
      ),
    ).toEqual(["# 0", "# 1", "# 1", "# 0", "# 1", "# 2"]);
  });

  it("keeps a level that never restarts, or only after a higher level, counting", () => {
    const kept = abstract(
      0,
      lvl(0, "decimal", "%1.") + lvl(1, "lowerLetter", "%2)", '<w:lvlRestart w:val="0"/>'),
    );
    expect(listed(item(1) + item(1, 1) + item(1) + item(1, 1), kept + num(1, 0))).toEqual([
      "# 0",
      "# 1",
      "# 0",
      "# 1 start=2",
    ]);
    const first = abstract(
      0,
      lvl(0, "decimal", "%1.") +
        lvl(1, "lowerLetter", "%2)") +
        lvl(2, "lowerRoman", "%3.", '<w:lvlRestart w:val="1"/>'),
    );
    expect(
      listed(
        item(1) + item(1, 1) + item(1, 2) + item(1, 1) + item(1, 2) + item(1) + item(1, 2),
        first + num(1, 0),
      ),
    ).toEqual(["# 0", "# 1", "# 2", "# 1", "# 2 start=2", "# 0", "# 2"]);
  });

  it("writes start for a second list, a later start and a list that goes on after text", () => {
    const two = THREE + num(1, 0) + num(2, 0, restart(0, 1)) + num(3, 0, restart(0, 7));
    expect(
      listed(item(1) + item(1) + item(2) + item(2) + p("") + item(2) + item(3) + item(3), two),
    ).toEqual([
      "# 0",
      "# 0",
      "# 0 start=1",
      "# 0",
      "paragraph",
      "# 0 start=3",
      "# 0 start=7",
      "# 0",
    ]);
    // Another instance of the same list without its own start goes on counting, as in Word.
    expect(listed(item(1) + item(2), THREE + num(1, 0) + num(2, 0))).toEqual(["# 0", "# 0"]);
  });

  it("begins at 1 where Word begins at 0 or at a number no list may have", () => {
    for (const start of [0, 40_000]) {
      const list = abstract(0, lvl(0, "decimal", "%1.", "", start)) + num(1, 0);
      expect(listed(item(1) + item(1), list)).toEqual(["# 0", "# 0"]);
    }
  });

  it("counts an item in a table cell once, also when the table is read as paragraphs", () => {
    const cell = (inner: string) => `<w:tc>${inner}</w:tc>`;
    const table = (inner: string) => `<w:tbl><w:tr>${inner}</w:tr></w:tbl>`;
    const list = THREE + num(1, 0);
    expect(listed(item(1) + table(cell(item(1))) + item(1), list)).toEqual([
      "# 0",
      "table",
      "# 0 start=3",
    ]);
    // A cell over the 1000 code points of document v5: the table is read a second time.
    const long = item(1, 0, "a".repeat(1001));
    expect(listed(item(1) + table(cell(item(1)) + cell(long)) + item(1), list)).toEqual([
      "# 0",
      "# 0",
      "# 0",
      "# 0",
    ]);
  });

  it("takes the list and its level from the paragraph style, and out of it with numId 0", () => {
    const styles =
      '<w:style w:type="paragraph" w:styleId="Popis"><w:name w:val="Popis"/><w:pPr><w:numPr><w:numId w:val="1"/></w:numPr></w:pPr></w:style>' +
      '<w:style w:type="paragraph" w:styleId="Popis2"><w:name w:val="Popis 2"/><w:basedOn w:val="Popis"/></w:style>';
    const list =
      abstract(
        0,
        lvl(0, "decimal", "%1)") + lvl(1, "upperLetter", "%2.", '<w:pStyle w:val="Popis2"/>'),
      ) + num(1, 0);
    const style = (id: string, rest = "") => p(`<w:pStyle w:val="${id}"/>${rest}`);
    const off = '<w:numPr><w:numId w:val="0"/></w:numPr>';
    expect(listed(style("Popis") + style("Popis2") + style("Popis", off), list, styles)).toEqual([
      "# 0 decimalParen",
      "# 1 upperLetterDot",
      "paragraph",
    ]);
  });

  it("keeps a numbered heading a heading, and its number is taken", () => {
    const styles =
      '<w:style w:type="paragraph" w:styleId="Naslov1"><w:name w:val="heading 1"/></w:style>';
    const heading = p(
      '<w:pStyle w:val="Naslov1"/><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>',
    );
    expect(listed(item(1) + heading + item(1), THREE + num(1, 0), styles)).toEqual([
      "# 0",
      "heading",
      "# 0 start=3",
    ]);
  });

  it("ends at styles based on each other, with the list one of them names", () => {
    const style = (id: string, on: string, rest = "") =>
      `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${id}"/><w:basedOn w:val="${on}"/>${rest}</w:style>`;
    const named = '<w:pPr><w:numPr><w:ilvl w:val="1"/><w:numId w:val="1"/></w:numPr></w:pPr>';
    const styles = style("A", "B") + style("B", "A", named) + style("C", "D") + style("D", "C");
    const of = (id: string) => p(`<w:pStyle w:val="${id}"/>`);
    expect(listed(of("A") + of("C") + of("B"), THREE + num(1, 0), styles)).toEqual([
      "# 1",
      "paragraph",
      "# 1 start=2",
    ]);
  });

  it("reads the styles and the numbering once, however many paragraphs name them", () => {
    const parse = (name: string, xml: string) => {
      const read = readXml(strToU8(`${HEAD}<w:${name} ${W}>${xml}</w:${name}>`), {
        maxDepth: 64,
        maxAttributes: 64,
      });
      if (!read.ok) throw new Error(name);
      return read.root;
    };
    const readsWith = (paragraphs: number) => {
      let reads = 0;
      const counted = (element: XmlElement): XmlElement => {
        const children = element.children.map((c) => (typeof c === "string" ? c : counted(c)));
        return {
          ...element,
          get children() {
            reads += 1;
            return children;
          },
        };
      };
      const style =
        '<w:style w:type="paragraph" w:styleId="A"><w:name w:val="A"/><w:pPr><w:numPr><w:ilvl w:val="1"/><w:numId w:val="1"/></w:numPr></w:pPr></w:style>' +
        '<w:style w:type="paragraph" w:styleId="B"><w:name w:val="B"/><w:basedOn w:val="A"/></w:style>';
      const converted = convertDocumentV4(
        {
          document: parse(
            "document",
            `<w:body>${p('<w:pStyle w:val="B"/>').repeat(paragraphs)}</w:body>`,
          ),
          styles: counted(parse("styles", style)),
          numbering: counted(parse("numbering", THREE + num(1, 0))),
          comments: null,
          footnotes: null,
          headersFooters: 0,
          image: () => null,
        },
        undefined,
        undefined,
        undefined,
        true,
      );
      if (converted === null || converted === "CONTENT_TOO_LARGE") throw new Error("not read");
      expect(short(converted.nodes)).toEqual(Array.from({ length: paragraphs }, () => "# 1"));
      return reads;
    };
    expect(readsWith(1)).toBeGreaterThan(0);
    expect(readsWith(200)).toBe(readsWith(1));
  });

  it("looks up the names of a style, a level and a list once per style", () => {
    const list = abstract(0, lvl(0, "decimal", "%1.", '<w:pStyle w:val="Level"/>')) + num(77, 0);
    const style = (id: string, rest: string) =>
      `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${id}"/>${rest}</w:style>`;
    const styles =
      style("Item", '<w:basedOn w:val="Level"/>') +
      style("Level", '<w:pPr><w:numPr><w:numId w:val="77"/></w:numPr></w:pPr>');
    const lookups = (paragraphs: number) => {
      const get = Reflect.get(Map.prototype, "get") as Map<unknown, unknown>["get"];
      let count = 0;
      Map.prototype.get = function (this: Map<unknown, unknown>, key: unknown) {
        if (key === "Level" || key === "77") count += 1;
        return get.call(this, key);
      };
      try {
        const shown = listed(p('<w:pStyle w:val="Item"/>').repeat(paragraphs), list, styles);
        expect(shown).toEqual(Array.from({ length: paragraphs }, () => "# 0"));
      } finally {
        Map.prototype.get = get;
      }
      return count;
    };
    expect(lookups(1)).toBeGreaterThan(0);
    expect(lookups(200)).toBe(lookups(1));
  });

  it("follows a list style to the list that defines it, and a level written again", () => {
    const linked =
      abstract(0, '<w:numStyleLink w:val="Moj"/>') +
      abstract(1, `<w:styleLink w:val="Moj"/>${lvl(0, "upperRoman", "%1.")}`) +
      num(1, 0) +
      num(
        2,
        1,
        `<w:lvlOverride w:ilvl="0"><w:startOverride w:val="4"/>${lvl(0, "decimal", "%1)")}</w:lvlOverride>`,
      );
    expect(listed(item(1) + item(2), linked)).toEqual([
      "# 0 upperRomanDot",
      "# 0 decimalParen start=4",
    ]);
  });

  it('reads "1.1" below the first level only when the number above it is shown', () => {
    const marks = (first: string, second: string) =>
      listed(
        item(1) + item(1, 1),
        abstract(0, lvl(0, "decimal", first) + lvl(1, "decimal", second)) + num(1, 0),
      );
    expect(marks("%1", "%2")).toEqual(["# 0 decimalMultilevel", "# 1 decimalDot"]);
    expect(marks("%1.", "%1.%2")).toEqual(["# 0", "# 1 decimalMultilevel"]);
    expect(marks("%1.", "%1.%2.")).toEqual(["# 0", "# 1 decimalMultilevel"]);
  });

  it("keeps an item of a list the file does not define as a bullet", () => {
    expect(listed(item(9, 1))).toEqual(["* 1"]);
    expect(listed(item(9, 12), THREE + num(1, 0))).toEqual(["* 8"]);
  });

  it("leaves the other previews as they were: v4, every item a bullet, the part not read", () => {
    const broken = pack(item(1), "<w:abstractNum>");
    const read = readDocxV4(broken, IMPORT_READ_LIMITS);
    expect(read.ok && read.content.schemaVersion).toBe(4);
    expect(read.ok && read.content.nodes).toMatchObject([{ type: "bulletItem" }]);
    expect(read.ok && Object.keys(read.content.nodes[0]!).sort()).toEqual([
      "children",
      "id",
      "type",
    ]);
    expect(readDocxV4(broken, IMPORT_READ_LIMITS, undefined, undefined, false, true).ok).toBe(
      false,
    );
  });
});
