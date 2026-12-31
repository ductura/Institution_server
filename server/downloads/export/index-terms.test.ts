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

function work(marks: (object | string)[], extra: object[] = []) {
  const outcome = validateRichDocument(
    {
      schemaVersion: 5,
      sources: [],
      nodes: [
        {
          type: "paragraph",
          id: id(1),
          children: [
            { type: "text", text: "Šuma ", marks },
            { type: "text", text: "raste", marks: [] },
            ...extra,
          ],
        },
      ],
    },
    5,
  );
  if (!outcome.ok || outcome.doc.schemaVersion !== 5) throw new Error(JSON.stringify(outcome));
  return buildExportModel(outcome.doc, merlinHr.exportLabels, { kind: "legacy" });
}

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
