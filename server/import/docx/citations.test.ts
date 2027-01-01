// ED-POB-34-SRV: Zotero and Mendeley citations of a DOCX. Invented works, names and keys only.
import { describe, expect, it } from "vitest";

import { validateRichDocument } from "../../domain/index.ts";

import { MAX_CITATION_CODE_LENGTH, MAX_CITATION_JSON_DEPTH } from "./citations.ts";
import { W_NS } from "./convert.ts";
import { convertDocumentV4 } from "./convert-v4.ts";
import { readXml, type XmlElement } from "./xml.ts";

const xml = (text: string): XmlElement => {
  const read = readXml(new TextEncoder().encode(text), { maxDepth: 128, maxAttributes: 2000 });
  if (!read.ok) throw new Error(read.code);
  return read.root;
};
const escape = (text: string) =>
  text.replace(/&/gu, "&amp;").replace(/</gu, "&lt;").replace(/"/gu, "&quot;");
/** A stand-in for the id of the route: one valid id per record. */
const ids = () => {
  const known = new Map<string, string>();
  return (record: string) => {
    const id =
      known.get(record) ?? `00000000-0000-4000-8000-${String(known.size + 1).padStart(12, "0")}`;
    known.set(record, id);
    return id;
  };
};
function read(body: string, cited = true, footnotes: string | null = null) {
  const converted = convertDocumentV4(
    {
      document: xml(`<w:document xmlns:w="${W_NS}"><w:body>${body}</w:body></w:document>`),
      styles: null,
      comments: null,
      numbering: null,
      footnotes:
        footnotes === null
          ? null
          : xml(`<w:footnotes xmlns:w="${W_NS}">${footnotes}</w:footnotes>`),
      headersFooters: 0,
      image: () => null,
    },
    undefined,
    undefined,
    undefined,
    true,
    false,
    false,
    cited ? ids() : undefined,
  );
  if (converted === null || converted === "CONTENT_TOO_LARGE") throw new Error("not read");
  const { nodes, sources } = converted;
  expect(validateRichDocument({ schemaVersion: 5, nodes, sources }, 5).ok).toBe(true);
  return converted;
}
type Read = ReturnType<typeof read>;
const inline = ({ nodes }: Read, block = 0) =>
  (nodes[block] as { children: { type: string; text?: string }[] }).children;
const fieldsLeft = ({ omitted }: Read) =>
  omitted.find(({ omittedKind }) => omittedKind === "field")?.count ?? 0;

const t = (text: string) => `<w:r><w:t xml:space="preserve">${escape(text)}</w:t></w:r>`;
const char = (type: string) => `<w:r><w:fldChar w:fldCharType="${type}"/></w:r>`;
const code = (text: string) =>
  `<w:r><w:instrText xml:space="preserve">${escape(text)}</w:instrText></w:r>`;
const field = (instruction: string, shown: string) =>
  `${char("begin")}${code(instruction)}${char("separate")}${t(shown)}${char("end")}`;
const p = (content: string) => `<w:p>${content}</w:p>`;

/** CSL writes the name of the field in capitals. */
const doi = (value: string) => Object.fromEntries([["DOI", value]]);
const BOOK = {
  id: 12,
  type: "book",
  title: "Izmišljena knjiga o šumama",
  author: [{ family: "Šumić", given: "Iva" }],
  issued: { "date-parts": [["2019"]] },
  publisher: "Izmišljena naklada",
  "publisher-place": "Zagreb",
};
const ARTICLE = {
  id: "ITEM-1",
  type: "article-journal",
  title: "Izmišljeni članak o rijekama",
  author: [{ family: "Rijekić", given: "Marko" }],
  issued: { "date-parts": [[2021]] },
  "container-title": "Izmišljeni časopis",
  ...doi("10.1234/izmisljeno.1"),
};
const item = (itemData: object, more: object = {}) => ({
  id: 1,
  uris: [`http://zotero.org/users/0/items/${JSON.stringify(itemData).length}`],
  itemData,
  ...more,
});
const zotero = (items: unknown[], shown: string, more: object = {}) =>
  `ADDIN ZOTERO_ITEM CSL_CITATION ${JSON.stringify({
    citationID: "izm1",
    properties: { formattedCitation: shown, plainCitation: shown, noteIndex: 0 },
    citationItems: items,
    ...more,
  })}`;
const mendeley = (items: unknown[], shown: string, more: object = {}) =>
  `ADDIN CSL_CITATION ${JSON.stringify({
    citationItems: items,
    mendeley: { formattedCitation: shown, plainTextFormattedCitation: shown },
    ...more,
  })}`;
const control = (citation: object, shown: string) =>
  `<w:sdt><w:sdtPr><w:tag w:val="MENDELEY_CITATION_v3_${Buffer.from(JSON.stringify({ manualOverride: { isManuallyOverridden: false, citeprocText: shown }, ...citation })).toString("base64")}"/></w:sdtPr><w:sdtContent>${t(shown)}</w:sdtContent></w:sdt>`;

describe("citations of Zotero and Mendeley", () => {
  it("become citations in the same place, each record one source", () => {
    const converted = read(
      p(
        t("Prije ") +
          field(zotero([item(BOOK)], "(Šumić, 2019)"), "(Šumić, 2019)") +
          t(" između ") +
          field(mendeley([item(ARTICLE)], "(Rijekić, 2021)"), "(Rijekić, 2021)") +
          t(" i opet ") +
          control({ citationItems: [item(BOOK)] }, "(Šumić, 2019)") +
          t("."),
      ),
    );
    expect(inline(converted).map((node) => node.text ?? node.type)).toEqual([
      "Prije ",
      "citation",
      " između ",
      "citation",
      " i opet ",
      "citation",
      ".",
    ]);
    expect(converted.sources).toMatchObject([
      { type: "book", title: BOOK.title, year: 2019, publisher: BOOK.publisher },
      { type: "article", title: ARTICLE.title, doi: "10.1234/izmisljeno.1" },
    ]);
    const cited = inline(converted).filter(({ type }) => type === "citation");
    const [book, article] = converted.sources.map(({ id }) => id);
    expect(cited).toEqual([
      { type: "citation", sourceId: book },
      { type: "citation", sourceId: article },
      { type: "citation", sourceId: book },
    ]);
    expect(fieldsLeft(converted)).toBe(0);
  });

  it("are read from an instruction split over runs and from a simple field", () => {
    const text = zotero([item(BOOK)], "(Šumić, 2019)");
    const split = `${char("begin")}${code(text.slice(0, 40))}${code(text.slice(40))}${char("separate")}${t("(Šumić,")}${t(" 2019)")}${char("end")}`;
    const simple = `<w:fldSimple w:instr="${escape(text)}">${t("(Šumić, 2019)")}</w:fldSimple>`;
    const converted = read(p(split) + p(simple));
    expect([inline(converted), inline(converted, 1)]).toMatchObject([
      [{ type: "citation" }],
      [{ type: "citation" }],
    ]);
    expect(converted.sources).toHaveLength(1);
  });

  it("keep the locator, the words around it, the left out author and the other sources", () => {
    const shown = "(vidi 2019, str. 12, i dalje; Rijekić, 2021)";
    const converted = read(
      p(
        field(
          zotero(
            [
              item(BOOK, {
                locator: "12",
                label: "page",
                prefix: "vidi ",
                suffix: ", i dalje",
                "suppress-author": true,
              }),
              item(ARTICLE, { locator: 3, label: "chapter" }),
            ],
            shown,
          ),
          shown,
        ),
      ),
    );
    expect(inline(converted)).toEqual([
      {
        type: "citation",
        sourceId: converted.sources[0]!.id,
        locator: "12",
        locatorKind: "page",
        prefix: "vidi",
        suffix: ", i dalje",
        suppressAuthor: true,
        also: [{ sourceId: converted.sources[1]!.id, locator: "3", locatorKind: "chapter" }],
      },
    ]);
  });

  it("join a record by its address, by its DOI with its title, and when nothing in it differs", () => {
    const cite = (data: object, uri: string) =>
      p(field(zotero([item(data, { uris: [uri] })], "(x)"), "(x)"));
    const other = { ...BOOK, author: [{ family: "Drugi", given: "Ante" }] };
    const converted = read(
      cite(BOOK, "a") +
        cite({ ...BOOK, title: "Ispravljen naslov" }, "a") +
        cite({ ...BOOK, publisher: "Druga naklada" }, "b") +
        cite(ARTICLE, "c") +
        cite({ ...ARTICLE, publisher: "Druga naklada" }, "d") +
        cite({ ...ARTICLE, title: "Drugo poglavlje s istim DOI-jem" }, "d2") +
        cite({ ...ARTICLE, ...doi("10.1234/izmisljeno.2") }, "e") +
        cite(other, "f"),
    );
    const order = [0, 1, 2, 3, 4, 5, 6, 7].map((block) => {
      const [node] = inline(converted, block) as unknown as { sourceId: string }[];
      return converted.sources.findIndex(({ id }) => id === node!.sourceId);
    });
    expect(order).toEqual([0, 0, 1, 2, 2, 3, 4, 5]);
  });

  const EDITORIAL = {
    ...Object.fromEntries(Object.entries(ARTICLE).filter(([key]) => key !== "DOI")),
    title: "Uvodnik",
    volume: "4",
  };
  it.each([
    ["the issue", { issue: "1", page: "1-19" }, { issue: "2", page: "2-29" }],
    ["the journal", {}, { "container-title": "Drugi časopis" }],
    ["the volume", {}, { volume: "5" }],
    ["a field only one of them has", {}, { issue: "2" }],
    ["the day, which a source has no field for", {}, { issued: { "date-parts": [[2021, 3, 2]] } }],
    ["the address alone", {}, {}],
  ])("keep two works of one title, author and year apart: %s", (_name, a, b) => {
    const cite = (data: object, uri: string, text: string) =>
      field(zotero([item({ ...EDITORIAL, ...data }, { uris: [uri] })], text), text);
    const first = cite(a, "a", "(Rijekić, 2021a)");
    const second = cite(b, "b", "(Rijekić, 2021b)");
    const converted = read(p(first + t(" i ") + second + t(" i ") + first + second));
    const [one, two] = converted.sources.map(({ id }) => id);
    expect(converted.sources).toHaveLength(2);
    expect(
      inline(converted).flatMap((node) => ("sourceId" in node ? [node.sourceId] : [])),
    ).toEqual([one, two, one, two]);
    // The same two in one citation.
    const both = zotero(
      [
        item({ ...EDITORIAL, ...a }, { uris: ["a"] }),
        item({ ...EDITORIAL, ...b }, { uris: ["b"] }),
      ],
      "(x)",
    );
    expect(read(p(field(both, "(x)"))).sources).toHaveLength(2);
  });

  it("join a record without an address only to one that says the same", () => {
    const cite = (data: object) => p(field(mendeley([{ id: "x", itemData: data }], "(x)"), "(x)"));
    const again = { ...EDITORIAL, id: "drugi" };
    expect(read(cite(EDITORIAL) + cite(again)).sources).toHaveLength(1);
    expect(read(cite(EDITORIAL) + cite({ ...again, issue: "2" })).sources).toHaveLength(2);
  });

  const shown = "(Šumić, 2019)";
  const deep = `{"citationItems":${"[".repeat(MAX_CITATION_JSON_DEPTH)}${"]".repeat(MAX_CITATION_JSON_DEPTH)}}`;
  it.each([
    ["broken JSON", 'ADDIN ZOTERO_ITEM CSL_CITATION {"citationItems":[{'],
    ["JSON that is no object", "ADDIN CSL_CITATION []"],
    ["JSON that nests too deep", `ADDIN CSL_CITATION ${deep}`],
    ["JSON far deeper than the stack", `ADDIN CSL_CITATION {"a":${"[".repeat(100_000)}`],
    [
      "an instruction that is too long",
      zotero([item(BOOK)], shown, { filler: "a".repeat(MAX_CITATION_CODE_LENGTH) }),
    ],
    ["no items", zotero([], shown)],
    ["more items than a citation takes", zotero(Array(21).fill(item(BOOK)), shown)],
    ["an item without its record", zotero([{ id: 1, uris: ["a"] }], shown)],
    ["a record document v5 has no type for", zotero([item({ ...BOOK, type: "song" })], shown)],
    ["a good record beside a bad one", zotero([item(BOOK), item({ type: "book" })], shown)],
    ["a locator of another kind", zotero([item(BOOK, { locator: "3", label: "volume" })], shown)],
    ["a locator that is too long", zotero([item(BOOK, { locator: "1".repeat(101) })], shown)],
    ["a prefix with markup", zotero([item(BOOK, { prefix: "<i>vidi</i>" })], shown)],
    ["a prefix that is too long", zotero([item(BOOK, { prefix: "a".repeat(201) })], shown)],
    ["the author alone", zotero([item(BOOK, { "author-only": true })], shown)],
    ["the author in the sentence", mendeley([item(BOOK, { composite: true })], shown)],
    [
      "the author in the sentence, as a mode",
      zotero([item(BOOK)], shown, { properties: { plainCitation: shown, mode: "composite" } }),
    ],
    [
      "the author in the sentence, as a display",
      mendeley([item(BOOK, { displayAs: "composite" })], shown),
    ],
    [
      "no word of what the program wrote",
      mendeley([item(BOOK)], shown, { mendeley: { previouslyFormattedCitation: shown } }),
    ],
    [
      "an empty text the program wrote",
      zotero([item(BOOK)], shown, { properties: { formattedCitation: shown, plainCitation: "" } }),
    ],
    [
      "words the student wrote in Zotero",
      zotero([item(BOOK)], shown, { properties: { custom: "x" } }),
    ],
    [
      "words the student wrote in Mendeley",
      mendeley([item(BOOK)], shown, { mendeley: { manualFormatting: "x" } }),
    ],
    ["words the student wrote in Word", zotero([item(BOOK)], "(Šumić 2019.)")],
    ["another program", `ADDIN EN.CITE ${JSON.stringify({ citationItems: [item(BOOK)] })}`],
    ["a link", 'HYPERLINK "https://example.invalid/"'],
  ])("stay text and are counted: %s", (_name, instruction) => {
    const converted = read(p(t("a ") + field(instruction, shown) + t(" b")));
    expect(inline(converted).map(({ text }) => text)).toEqual([`a ${shown} b`]);
    expect(converted.sources).toEqual([]);
    expect(fieldsLeft(converted)).toBe(1);
  });

  it("keep the sentence whose author the citation names, and the words added to it", () => {
    const named = control(
      {
        citationItems: [item(BOOK, { composite: true })],
        manualOverride: { isManuallyOverridden: false, citeprocText: "Šumić (2019)" },
      },
      "Šumić (2019)",
    );
    const added = "(Šumić, 2019; suprotno tvrdi drugi autor)";
    const converted = read(
      p(named + t(" tvrdi da")) +
        p(control({ citationItems: [item(BOOK)], manualOverride: { citeprocText: "" } }, added)),
    );
    expect(inline(converted).map(({ text }) => text)).toEqual(["Šumić (2019) tvrdi da"]);
    expect(inline(converted, 1).map(({ text }) => text)).toEqual([added]);
    expect(converted.sources).toEqual([]);
    expect(fieldsLeft(converted)).toBe(2);
  });

  it("stay text when a content control does not hold one", () => {
    for (const tag of ["%%%", Buffer.from([0xff, 0xfe]).toString("base64")]) {
      const bad = `<w:sdt><w:sdtPr><w:tag w:val="MENDELEY_CITATION_v3_${tag}"/></w:sdtPr><w:sdtContent>${t(shown)}</w:sdtContent></w:sdt>`;
      const converted = read(p(bad));
      expect(inline(converted)[0]!.text).toBe(shown);
      expect(fieldsLeft(converted)).toBe(1);
    }
    const edited = control(
      { citationItems: [item(BOOK)], manualOverride: { isManuallyOverridden: true } },
      shown,
    );
    expect(inline(read(p(edited)))[0]!.text).toBe(shown);
  });

  it("stay text in a heading, a cell and a footnote, and over two paragraphs", () => {
    const cite = field(zotero([item(BOOK)], shown), shown);
    const heading = `<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr>${cite}</w:p>`;
    const table = `<w:tbl><w:tr><w:tc>${p(cite)}</w:tc></w:tr></w:tbl>`;
    const note = p(`${t("Tekst")}<w:r><w:footnoteReference w:id="2"/></w:r>`);
    const open = p(
      `${char("begin")}${code(zotero([item(BOOK)], shown))}${char("separate")}${t("(Šumić,")}`,
    );
    const converted = read(
      heading + table + note + open + p(t(" 2019)") + char("end")),
      true,
      `<w:footnote w:id="2">${p(cite)}</w:footnote>`,
    );
    expect(JSON.stringify(converted.nodes)).not.toContain("citation");
    expect(JSON.stringify(converted.nodes).split(shown)).toHaveLength(4);
    expect(converted.sources).toEqual([]);
    expect(fieldsLeft(converted)).toBe(4);
  });

  it("drop nothing that is no text inside the field", () => {
    const instruction = zotero([item(BOOK)], shown);
    const converted = read(
      p(
        `${char("begin")}${code(instruction)}${char("separate")}${t(shown)}<w:r><w:footnoteReference w:id="2"/></w:r>${char("end")}`,
      ),
      true,
      `<w:footnote w:id="2">${p(t("Bilješka"))}</w:footnote>`,
    );
    expect(inline(converted).map(({ type }) => type)).toEqual(["text", "footnote"]);
  });

  it("give the same answer for the same file, and none when they are not asked for", () => {
    const body = p(t("a ") + field(zotero([item(BOOK)], shown), shown));
    const strip = (converted: Read) => JSON.stringify([inline(converted), converted.sources]);
    expect(strip(read(body))).toBe(strip(read(body)));
    const plain = read(body, false);
    expect(inline(plain)[0]!.text).toBe(`a ${shown}`);
    expect(plain.sources).toEqual([]);
    expect(fieldsLeft(plain)).toBe(1);
  });

  it("keep at most 500 sources; the rest stays text", () => {
    const body = Array.from({ length: 502 }, (_, i) =>
      p(
        field(zotero([item({ ...BOOK, title: `Knjiga ${i}` }, { uris: [`u${i}`] })], "(x)"), "(x)"),
      ),
    ).join("");
    const converted = read(body);
    expect(converted.sources).toHaveLength(500);
    expect(fieldsLeft(converted)).toBe(2);
  });
});
