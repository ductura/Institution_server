// ED-POB-121-SRV: the tab stops (document-schema-v5.md §2.18) and the horizontal rule (§2.36) in
// every file of a work. Invented text only.
import { strFromU8, unzipSync } from "fflate";
import { PDFPage } from "pdf-lib";
import { describe, expect, it, vi } from "vitest";

import { merlinHr } from "../../../locales/index.ts";
import type { RichDocument, VersionedDocument } from "../../domain/index.ts";
import { renderWorkFiles } from "../merlin/files/index.ts";
import { buildExportModel, type ExportCover, renderDocx, renderOdt } from "./index.ts";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const RULE = { type: "horizontalRule", id: id(9) };
const paragraph = (fields: object = {}) => ({
  type: "paragraph",
  id: id(1),
  children: [{ type: "text", text: "Uvod\t3", marks: [] }],
  ...fields,
});
const STOPS = [
  { align: "center", position: 1440 },
  { align: "decimal", leader: "dashes", position: 2880 },
  { align: "right", leader: "dots", position: 4320 },
];
const COVER: ExportCover = {
  institution: "Izmišljeno sveučilište",
  unit: "Izmišljeni fakultet",
  workType: "Seminarski rad",
  student: "Demo Student",
  mentor: "Demo Mentor",
};
const work = (nodes: object[], fields: object = {}) =>
  ({ schemaVersion: 5, sources: [], nodes, ...fields }) as unknown as RichDocument;
function files(document: RichDocument) {
  const model = buildExportModel(document, merlinHr.exportLabels, { kind: "legacy" });
  const read = (bytes: Uint8Array, name: string) => strFromU8(unzipSync(bytes)[name]!);
  const [docx, odt] = [renderDocx(model, COVER), renderOdt(model, COVER)];
  return {
    word: read(docx, "word/document.xml"),
    wordStyles: read(docx, "word/styles.xml"),
    odt: read(odt, "content.xml"),
    odtStyles: read(odt, "styles.xml"),
  };
}
const style = (tabStops: object[]) => ({
  paragraphStyles: [{ id: id(5), name: "Popis", layout: { tabStops } }],
});

describe("the tab stops", () => {
  it("are written to Word and OpenDocument with their alignment, leader and place", () => {
    const { word, odt } = files(work([paragraph({ layout: { tabStops: STOPS } })]));
    expect(word).toContain(
      '<w:tabs><w:tab w:val="center" w:pos="1440"/><w:tab w:val="decimal" w:leader="hyphen" w:pos="2880"/><w:tab w:val="right" w:leader="dot" w:pos="4320"/></w:tabs>',
    );
    expect(word).toContain("<w:tab/>");
    expect(odt.match(/<style:tab-stop [^>]*>/gu)).toEqual([
      '<style:tab-stop style:position="1.0000in" style:type="center"/>',
      '<style:tab-stop style:position="2.0000in" style:type="char" style:char="," style:leader-style="dash" style:leader-text="-"/>',
      '<style:tab-stop style:position="3.0000in" style:type="right" style:leader-style="dotted" style:leader-text="."/>',
    ]);
  });

  it("of a paragraph stand in place of those of its style", () => {
    const layout = { tabStops: [STOPS[0]!, { align: "left", position: 2000 }] };
    const { word, wordStyles } = files(work([paragraph({ style: id(5), layout })], style(STOPS)));
    expect(wordStyles).toContain('<w:tab w:val="right" w:leader="dot" w:pos="4320"/>');
    expect(word).toContain(
      '<w:tabs><w:tab w:val="center" w:pos="1440"/><w:tab w:val="left" w:pos="2000"/><w:tab w:val="clear" w:pos="2880"/><w:tab w:val="clear" w:pos="4320"/></w:tabs>',
    );
  });

  it("count from the indent of the paragraph in OpenDocument", () => {
    const { odt } = files(work([paragraph({ indent: 2, layout: { tabStops: [STOPS[0]!] } })]));
    // 1440 from the margin is 720 from an indent of two steps of 360.
    expect(odt).toContain('<style:tab-stop style:position="0.5000in" style:type="center"/>');
  });
});

describe("a horizontal rule", () => {
  it("is an empty paragraph of its own style, in a work that has one", () => {
    const has = files(work([paragraph(), RULE]));
    expect(has.word).toContain('<w:p><w:pPr><w:pStyle w:val="HorizontalLine"/></w:pPr></w:p>');
    expect(has.wordStyles).toContain('w:styleId="HorizontalLine"');
    expect(has.odt).toContain("Horizontal_20_Line");
    expect(has.odtStyles).toContain('style:name="Horizontal_20_Line"');
    expect(JSON.stringify(files(work([paragraph()])))).not.toMatch(/Horizontal/u);
  });

  it("is a line from margin to margin in the PDF", async () => {
    const drawn = vi.spyOn(PDFPage.prototype, "drawLine");
    const lines = async (nodes: object[]) => {
      drawn.mockClear();
      await renderWorkFiles({
        document: work(nodes) as unknown as VersionedDocument,
        student: "",
        labels: merlinHr.exportLabels,
        citationStyle: "fpzg",
      });
      return drawn.mock.calls.map(([line]) => line);
    };
    const without = (await lines([paragraph()])).length;
    const all = await lines([paragraph(), RULE]);
    drawn.mockRestore();
    expect(all).toHaveLength(without + 1);
    const { start, end } = all.at(-1)!;
    expect(start.y).toBe(end.y);
    expect(end.x - start.x).toBeGreaterThan(300);
  });
});
