import { extractText, getDocumentProxy } from "unpdf";
import { describe, expect, it } from "vitest";

import { merlinHr } from "../../../locales/index.ts";
import { freezeExportSnapshot } from "../../domain/index.ts";
import { renderWorkFiles } from "../merlin/files/index.ts";
import { buildExportModel, renderDocx, type ExportCover, type ExportLabels } from "./index.ts";
import { renderOdt } from "./odt.ts";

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
  ],
} as unknown as Parameters<typeof buildExportModel>[0];

// 23:30 UTC on the last day of the year is already the new year in Zagreb.
const SAVED_AT = "2026-12-31T23:30:00.000Z";
const model = () =>
  buildExportModel(DOCUMENT, LABELS, { kind: "legacy" }, undefined, { savedAt: SAVED_AT });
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

  it("lays a submitted PDF out again to print the page count", async () => {
    const input = {
      document: DOCUMENT as never,
      student: "Demo Student",
      labels: merlinHr.exportLabels,
      citationStyle: "fpzg" as const,
      submittedAt: SAVED_AT,
    };
    const { pdf, docx } = await renderWorkFiles(input);
    const file = await getDocumentProxy(Uint8Array.from(pdf));
    const { text } = await extractText(file, { mergePages: true });
    // "5 od N", where N is the number of pages of the file itself.
    expect(text.replace(/\s+/gu, " ")).toContain(`5 od ${file.numPages}`);
    expect(entries(docx).get("word/document.xml")).toContain("1. 1. 2027.");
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
