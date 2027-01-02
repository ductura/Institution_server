import { extractText, getDocumentProxy } from "unpdf";
import { describe, expect, it } from "vitest";

import { merlinHr } from "../../../locales/index.ts";
import { canonicalizeJcs, freezeExportSnapshot, type WorkFields } from "../../domain/index.ts";
import { renderWorkFiles } from "../merlin/files/index.ts";
import { buildExportModel, renderDocx, type ExportCover, type ExportLabels } from "./index.ts";
import { renderOdt } from "./odt.ts";
import { renderWorkDocx } from "./work-docx.ts";
import { renderWorkOdt } from "./work-odt.ts";

const LABELS: ExportLabels = {
  listing: "Ispis",
  table: "Tablica",
  image: "Slika",
  source: "Izvor:",
  imageUnavailable: "Slika nije dostupna.",
  citations: merlinHr.exportLabels.citations,
  literature: merlinHr.exportLabels.literature,
  codeRoles: { output: "Izlaz", before: "Prije", after: "Poslije" },
  music: { abc: "Notni zapis (ABC)", musicxml: "Notni zapis (MusicXML)" },
  codeLines: "redci",
  license: "License:",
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

const id = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const text = (value: string) => ({ type: "text", text: value, marks: [] });
const field = (name: string) => ({ type: "field", field: name });
const block = (n: number, type: string, children: object[], rest: object = {}) => ({
  type,
  id: id(n),
  children,
  ...rest,
});
const DOCUMENT = {
  schemaVersion: 5,
  sources: [],
  nodes: [
    block(1, "paragraph", [text("Prije:"), field("chapter")]),
    block(2, "heading", [text("Uvod "), field("date")], { level: 1 }),
    block(3, "paragraph", [text("Dan "), field("date"), text(" u "), field("chapter")]),
    block(4, "paragraph", [field("wordCount"), text(" od "), field("pageCount")]),
    block(5, "paragraph", [field("title"), text(" "), field("mentor")]),
  ],
} as unknown as Parameters<typeof buildExportModel>[0];

const FIELDS = { title: "Ogledna tema <1>", mentor: "Demo Mentor" };
// 23:30 UTC on the last day of the year is already the new year in Zagreb.
const SAVED_AT = "2026-12-31T23:30:00.000Z";
const model = () =>
  buildExportModel(DOCUMENT, LABELS, { kind: "legacy" }, undefined, {
    savedAt: SAVED_AT,
    ...FIELDS,
  });
const runsOfBlock = (index: number) => {
  const shown = model().blocks[index]!;
  return "runs" in shown ? shown.runs.map((run) => run.text) : [];
};

describe("fields in an export (§2.32)", () => {
  it("prints the date of the saved version and the chapter above", () => {
    expect(runsOfBlock(0)).toEqual(["Prije:", ""]);
    expect(runsOfBlock(2)).toEqual(["Dan ", "1. 1. 2027.", " u ", "Uvod "]);
  });

  it("counts the words without the fields themselves", () => {
    // "Prije:", "Uvod", "Dan", "u" and "od".
    expect(runsOfBlock(3)).toEqual(["5", " od ", ""]);
  });

  it("leaves the counts to Word and to the ODT reader", () => {
    const docx = entries(renderDocx(model(), COVER)).get("word/document.xml");
    expect(docx).toContain('<w:fldSimple w:instr=" NUMWORDS ">');
    expect(docx).toContain('<w:fldSimple w:instr=" NUMPAGES ">');
    const odt = entries(renderOdt(model(), COVER)).get("content.xml");
    expect(odt).toContain("<text:word-count>5</text:word-count>");
    expect(odt).toContain("<text:page-count>1</text:page-count>");
  });

  it("writes the date, the chapter, the title and the mentor as Word fields with their value", () => {
    const files = entries(renderDocx(model(), COVER));
    const xml = files.get("word/document.xml")!;
    const simple = [...xml.matchAll(/<w:fldSimple w:instr=" ([^"]*) ">(.*?)<\/w:fldSimple>/gu)].map(
      ([, instruction, inner]) => [
        instruction,
        [...inner!.matchAll(/<w:t[^>]*>([^<]*)<\/w:t>/gu)].map((m) => m[1]).join(""),
      ],
    );
    expect(simple).toEqual(
      expect.arrayContaining([
        ["CREATEDATE \\@ &quot;d. M. yyyy.&quot;", "1. 1. 2027."],
        ["DOCPROPERTY &quot;Naslov rada&quot;", "Ogledna tema &lt;1&gt;"],
        ["DOCPROPERTY &quot;Mentor&quot;", "Demo Mentor"],
      ]),
    );
    // Word reads the properties when it updates the fields, and shows the date in local time.
    expect(files.get("docProps/core.xml")).toContain(
      '<dcterms:created xsi:type="dcterms:W3CDTF">2026-12-31T23:30:00Z<',
    );
    const custom = files.get("docProps/custom.xml");
    expect(custom).toContain('name="Naslov rada"><vt:lpwstr>Ogledna tema &lt;1&gt;</vt:lpwstr>');
    expect(custom).toContain('name="Mentor"><vt:lpwstr>Demo Mentor</vt:lpwstr>');
    expect(files.get("_rels/.rels")).toContain('Target="docProps/custom.xml"');
    expect(files.get("[Content_Types].xml")).toContain('PartName="/docProps/custom.xml"');
  });

  it("points the chapter field at the name of its heading, without the typed number", () => {
    const document = {
      ...(DOCUMENT as object),
      nodes: [
        block(1, "heading", [text("Metoda")], { level: 1 }),
        block(2, "paragraph", [field("chapter"), text(" i "), field("chapter")]),
      ],
    } as unknown as typeof DOCUMENT;
    const xml = entries(
      renderDocx(buildExportModel(document, LABELS, { kind: "legacy" }), COVER),
    ).get("word/document.xml")!;
    expect(xml.match(/<w:fldSimple w:instr=" REF _Chapter1 \\h ">/gu)).toHaveLength(2);
    const marked =
      /<w:bookmarkStart w:id="(\d+)" w:name="_Chapter1"\/>(.*?)<w:bookmarkEnd w:id="\1"\/>/u.exec(
        xml,
      )![2]!;
    expect([...marked.matchAll(/<w:t[^>]*>([^<]*)<\/w:t>/gu)].map((m) => m[1])).toEqual(["Metoda"]);
    // The heading of DOCUMENT holds a date field, so its name cannot be marked alone.
    expect(entries(renderDocx(model(), COVER)).get("word/document.xml")).not.toContain("REF ");
  });

  it("writes no field and no property for a value that is not known", () => {
    const files = entries(
      renderDocx(buildExportModel(DOCUMENT, LABELS, { kind: "legacy" }), COVER),
    );
    const xml = files.get("word/document.xml")!;
    expect(xml).not.toMatch(/CREATEDATE|DOCPROPERTY/u);
    expect(files.has("docProps/custom.xml")).toBe(false);
  });

  it("lays a submitted PDF out again to print the page count", async () => {
    const input = {
      document: DOCUMENT as never,
      student: "Demo Student",
      labels: merlinHr.exportLabels,
      citationStyle: "fpzg" as const,
      submittedAt: SAVED_AT,
      fields: FIELDS,
    };
    const { pdf, docx } = await renderWorkFiles(input);
    const file = await getDocumentProxy(Uint8Array.from(pdf));
    const { text } = await extractText(file, { mergePages: true });
    // "5 od N", where N is the number of pages of the file itself.
    expect(text.replace(/\s+/gu, " ")).toContain(`5 od ${file.numPages}`);
    expect(entries(docx).get("word/document.xml")).toContain("1. 1. 2027.");
    expect(entries(docx).get("word/document.xml")).toContain("Ogledna tema &lt;1&gt;");
  });

  // TEH-147: the name of the author is on the cover, where a reader sees it, and nowhere else in the file.
  it("names the author only in the text of the file, never in its properties", async () => {
    const author = COVER.student;
    const { pdf, docx } = await renderWorkFiles({
      document: DOCUMENT as never,
      student: author,
      labels: merlinHr.exportLabels,
      citationStyle: "fpzg",
      submittedAt: SAVED_AT,
      fields: FIELDS,
    });
    for (const [file, content] of [
      [renderDocx(model(), COVER), "word/document.xml"],
      [renderOdt(model(), COVER), "content.xml"],
      [docx, "word/document.xml"],
    ] as const) {
      const parts = entries(file);
      expect(parts.get(content)).toContain(author);
      const naming = [...parts].filter(([, xml]) => xml.includes(author)).map(([name]) => name);
      expect(naming).toEqual([content]);
      expect([...parts.values()].join("")).not.toMatch(
        /dc:creator|lastModifiedBy|initial-creator|<(?:\w+:)?(?:Author|Manager|Company)>/u,
      );
    }
    const file = await getDocumentProxy(Uint8Array.from(pdf));
    expect((await extractText(file, { mergePages: true })).text).toContain(author);
    const { info, metadata } = await file.getMetadata();
    expect(info).not.toHaveProperty("Author");
    expect(JSON.stringify([info, metadata?.getRaw() ?? null])).not.toContain(author);
  });

  it("prints the title and the mentor, and nothing for a value that is not known", () => {
    expect(runsOfBlock(4)).toEqual(["Ogledna tema <1>", " ", "Demo Mentor"]);
    const without = buildExportModel(DOCUMENT, LABELS, { kind: "legacy" }).blocks[4]!;
    expect("runs" in without && without.runs.map((run) => run.text)).toEqual(["", " ", ""]);
  });

  // The whole way of an export of the work, from the reader's values to the file.
  it.each([
    ["Word", renderWorkDocx, "word/document.xml"],
    ["ODT", renderWorkOdt, "content.xml"],
  ] as const)("reaches the %s file of a work", (_, render, part) => {
    const printed = (fields?: WorkFields, dateHidden?: true) => {
      const file = render({
        body: canonicalizeJcs(DOCUMENT as never),
        revision: 1,
        savedAt: SAVED_AT,
        labels: merlinHr.exportLabels,
        citations: { kind: "styled", style: "apa" },
        ...(fields && { fields }),
        ...(dateHidden && { dateHidden }),
      });
      if (file.status !== "rendered") throw new Error(file.status);
      return entries(file.bytes).get(part)!;
    };
    for (const value of ["Ogledna tema &lt;1&gt;", "Demo Mentor"]) {
      expect(printed(FIELDS)).toContain(value);
      expect(printed()).not.toContain(value);
      // While the names are withheld a field prints nothing of the work.
      expect(printed(FIELDS, true)).not.toContain(value);
    }
    expect(printed({ ...FIELDS, mentor: null })).toContain("Ogledna tema");
  });

  it("is in the snapshot only with the values the text asks for", () => {
    const frozen = (nodes: object[], fields?: WorkFields) =>
      freezeExportSnapshot({
        document: { ...(DOCUMENT as object), nodes } as never,
        versionId: "demo-v1",
        kind: "saved",
        cover: COVER,
        pageSetup: { widthTwips: 11906, heightTwips: 16838, marginTwips: 1418 },
        expiresAt: SAVED_AT,
        citations: { kind: "legacy" },
        ...(fields && { fields }),
      });
    const plain = [block(1, "paragraph", [field("date")])];
    expect(frozen(plain, FIELDS)).toEqual(frozen(plain));
    expect(frozen([block(1, "paragraph", [field("mentor")])], FIELDS)).toMatchObject({
      fields: { mentor: "Demo Mentor" },
    });
    expect(frozen([block(1, "paragraph", [field("title")])], FIELDS)).toHaveProperty("fields", {
      title: FIELDS.title,
    });
  });

  it("is named by the snapshot only for a work that has one", () => {
    const freeze = (document: object) =>
      freezeExportSnapshot({
        document: document as never,
        versionId: "demo-v1",
        kind: "saved",
        cover: COVER,
        pageSetup: { widthTwips: 11906, heightTwips: 16838, marginTwips: 1418 },
        expiresAt: SAVED_AT,
        citations: { kind: "legacy" },
      }).capabilityMap;
    expect(freeze(DOCUMENT)).toHaveProperty("field", "exported");
    expect(freeze({ ...(DOCUMENT as object), nodes: [] })).not.toHaveProperty("field");
  });
});
