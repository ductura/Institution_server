import { describe, expect, it } from "vitest";
import { merlinHr } from "../../../locales/index.ts";
import { validateRichDocument } from "../../domain/index.ts";
import { indexLines, xeField } from "./index-terms.ts";
import { buildExportModel, renderDocx, renderOdt } from "./index.ts";

const words = merlinHr.exportLabels.index;
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const cover = {
  institution: "Ustanova",
  unit: "",
  workType: "",
  student: "Demo Student",
  mentor: "",
};

function buildOf(children: object[], nodes: object[] = []) {
  const outcome = validateRichDocument(
    {
      schemaVersion: 5,
      sources: [],
      nodes: [{ type: "paragraph", id: id(1), children }, ...nodes],
    },
    5,
  );
  if (!outcome.ok || outcome.doc.schemaVersion !== 5) throw new Error(JSON.stringify(outcome));
  return buildExportModel(outcome.doc, merlinHr.exportLabels, { kind: "legacy" });
}

const work = (marks: (object | string)[], extra: object[] = []) =>
  buildOf([
    { type: "text", text: "Šuma ", marks },
    { type: "text", text: "raste", marks: [] },
    ...extra,
  ]);

/** The stored parts of an uncompressed look into the package: every writer stores XML as text. */
const xmlOf = async (bytes: Uint8Array, name: string) => {
  const { unzipSync, strFromU8 } = await import("fflate");
  return strFromU8(unzipSync(bytes)[name]!);
};

describe("index of terms", () => {
  it("sorts terms in Croatian order and indents the entries below", () => {
    expect(
      indexLines(
        [
          { term: "žito" },
          { term: "čaj", sub: "zeleni" },
          { term: "cesta", see: "put" },
          { term: "žito" },
        ],
        words,
      ),
    ).toEqual([
      { text: "cesta, vidi put", below: false },
      { text: "čaj", below: false },
      { text: "zeleni", below: true },
      { text: "žito", below: false },
    ]);
  });

  it("escapes a quote, a colon and a backslash of an XE field", () => {
    expect(xeField({ term: 'a:"b\\', sub: "c" }, words, (text) => text)).toContain(
      ' XE "a\\:\\"b\\\\:c" ',
    );
  });

  it("writes XE and INDEX fields to Word and an alphabetical index to ODT", async () => {
    const model = work([{ type: "indexTerm", seeAlso: "drvo" }]);
    const docx = await xmlOf(renderDocx(model, cover), "word/document.xml");
    expect(docx).toContain(" XE &quot;Šuma&quot; \\t &quot;vidi također drvo&quot; ");
    expect(docx).toContain(' INDEX \\c "1" \\z "1050" ');
    expect(docx).toContain("Kazalo pojmova");
    const odt = await xmlOf(renderOdt(model, cover), "content.xml");
    expect(odt).toContain('<text:alphabetical-index-mark text:string-value="Šuma"/>');
    expect(odt).toContain("<text:index-body>");
  });

  it("reads a term split by formatting as one occurrence", async () => {
    const joined = buildOf([
      { type: "text", text: "hrvatska ", marks: [{ type: "indexTerm" }] },
      { type: "text", text: "šuma", marks: ["bold", { type: "indexTerm" }] },
    ]);
    const xml = await xmlOf(renderDocx(joined, cover), "word/document.xml");
    expect(xml.match(/ XE &quot;[^&]*&quot;/g)).toEqual([" XE &quot;hrvatska šuma&quot;"]);
    const odt = await xmlOf(renderOdt(joined, cover), "content.xml");
    expect(odt.match(/text:string-value="[^"]*"/g)).toEqual(['text:string-value="hrvatska šuma"']);
  });

  it("lists a term marked inside a box", async () => {
    const boxed = buildOf(
      [{ type: "text", text: "uvod", marks: [] }],
      [
        {
          type: "box",
          id: id(2),
          kind: "example",
          children: [
            {
              type: "paragraph",
              id: id(3),
              children: [{ type: "text", text: "lug", marks: [{ type: "indexTerm" }] }],
            },
          ],
        },
      ],
    );
    expect(boxed.index).toBeDefined();
    const docx = await xmlOf(renderDocx(boxed, cover), "word/document.xml");
    expect(docx).toContain(" XE &quot;lug&quot; ");
    expect(docx).toContain(' INDEX \\c "1" ');
  });

  it("keeps the page of a term with see also, and skips a mark on space", async () => {
    expect(xeField({ term: "a", seeAlso: "b" }, words, (t) => t).match(/ XE "a"/g)).toHaveLength(2);
    expect(xeField({ term: "a", see: "b" }, words, (t) => t).match(/ XE "a"/g)).toHaveLength(1);
    const blank = buildOf([
      { type: "text", text: " ", marks: [{ type: "indexTerm" }] },
      { type: "text", text: "x", marks: [] },
    ]);
    expect(blank.index).toBeUndefined();
    expect(await xmlOf(renderDocx(blank, cover), "word/document.xml")).not.toContain(" XE ");
  });

  it("writes no index for a work without marked terms", async () => {
    const model = work(["italic"]);
    expect(model.index).toBeUndefined();
    expect(await xmlOf(renderDocx(model, cover), "word/document.xml")).not.toContain("INDEX");
  });

  it.each([{ term: " " }, { sub: "a\nb" }, { see: "x".repeat(201) }, { page: 1 }])(
    "refuses the mark %j",
    (attrs) => {
      expect(() => work([{ type: "indexTerm", ...attrs }])).toThrow(/MARK|UNKNOWN_FIELD/);
    },
  );
});
