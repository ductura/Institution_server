import { describe, expect, it } from "vitest";

import { merlinHr } from "../../../locales/index.ts";
import type { NodeId, RichDocument } from "../../domain/index.ts";
import { withoutDanglingRefs } from "./docx-fields.ts";
import { buildExportModel, renderDocx, type ExportCover, type ExportLabels } from "./index.ts";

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
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}` as NodeId;
const text = (value: string) => ({ type: "text" as const, text: value, marks: [] });
const ref = (n: number) => ({ type: "crossReference" as const, targetId: id(n) });

/** The stored entries of the deterministic (uncompressed) ZIP. */
function entries(bytes: Uint8Array): Map<string, string> {
  const zip = Buffer.from(bytes);
  const out = new Map<string, string>();
  for (let at = 0; zip.readUInt32LE(at) === 0x04034b50;) {
    const size = zip.readUInt32LE(at + 18);
    const nameLength = zip.readUInt16LE(at + 26);
    const start = at + 30 + nameLength + zip.readUInt16LE(at + 28);
    out.set(
      zip.toString("utf8", at + 30, at + 30 + nameLength),
      zip.toString("utf8", start, start + size),
    );
    at = start + size;
  }
  return out;
}

const table = (n: number, title: string) => ({
  type: "table",
  id: id(n),
  title,
  rows: [["a"]],
  header: false,
  stripes: false,
  landscape: false,
});

function work(schemaVersion: 4 | 5 = 5) {
  const nodes = [
    {
      type: "paragraph",
      id: id(1),
      children: [ref(4), ref(2), ref(3), ref(5), ref(6), ref(7), ref(99)],
    },
    table(2, "Prva"),
    table(3, ""),
    { type: "heading", id: id(4), level: 2, children: [text("Metode")] },
    { type: "formula", id: id(5), tex: "a+b" },
    {
      type: "box",
      id: id(6),
      kind: "theorem",
      children: [{ type: "paragraph", id: id(8), children: [text("Tvrdnja")] }],
    },
    {
      type: "codeBlock",
      id: id(7),
      caption: "Zbroj",
      children: [text("x = 1")],
    },
    { type: "quote", id: id(9), children: [text("Navod"), { type: "footnote", text: "Uz navod" }] },
  ];
  return { schemaVersion, sources: [], nodes } as unknown as RichDocument;
}

const render = (doc: RichDocument) =>
  renderDocx(buildExportModel(doc, LABELS, { kind: "legacy" }), COVER);
const bookmarks = (xml: string) => [...xml.matchAll(/w:name="(_Ref\d+)"/g)].map((m) => m[1]!);
const referenced = (xml: string) => [...xml.matchAll(/REF (_Ref\d+) /g)].map((m) => m[1]!);
/** What a reader of the file sees, with no field or markup. */
const visible = (xml: string) =>
  [...xml.matchAll(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>/g)].map((m) => m[1]).join("");

describe("Word fields and styles of a v5 work", () => {
  const xml = entries(render(work())).get("word/document.xml")!;

  it("counts captions and box labels with SEQ fields that keep the printed number", () => {
    for (const [name, number] of [
      ["Tablica", 1],
      ["Tablica", 2],
      ["Jednadzba", 1],
      ["Teorem", 1],
      ["Ispis_koda", 1],
    ])
      expect(xml).toMatch(
        new RegExp(
          `<w:fldSimple w:instr="SEQ ${name} \\\\\\* ARABIC"><w:r>(<w:rPr><w:b/></w:rPr>)?<w:t xml:space="preserve">${number}</w:t>`,
        ),
      );
    for (const shown of [
      "Tablica 1. Prva",
      "Tablica 2.",
      "Teorem 1.",
      "Ispis koda 1. Zbroj",
      "(1)",
    ])
      expect(visible(xml)).toContain(shown);
  });

  it("points every REF field to a bookmark that exists and leaves a missing target as text", () => {
    expect(referenced(xml)).toHaveLength(6);
    for (const anchor of referenced(xml)) expect(bookmarks(xml)).toContain(anchor);
    expect(new Set(bookmarks(xml)).size).toBe(bookmarks(xml).length);
    expect(xml).toContain('<w:t xml:space="preserve">[?]</w:t>');
  });

  it("drops a REF field whose target was printed without a bookmark", () => {
    const field = '<w:fldSimple w:instr="REF _Ref2 \\h"><w:r><w:t>2.1</w:t></w:r></w:fldSimple>';
    const resolve = withoutDanglingRefs([field]);
    expect(resolve(field)).toBe("<w:r><w:t>2.1</w:t></w:r>");
    expect(withoutDanglingRefs(['w:name="_Ref2"'])(field)).toBe(field);
  });

  it("uses named styles for headings, quotes, code and footnote references", () => {
    const styles = entries(render(work())).get("word/styles.xml")!;
    for (const style of ["Normal", "Heading1", "Quote", "Code", "FootnoteReference"])
      expect(styles).toContain(`w:styleId="${style}"`);
    expect(styles).toContain('<w:outlineLvl w:val="1"/>');
    for (const style of ["Quote", "Code"]) expect(xml).toContain(`<w:pStyle w:val="${style}"/>`);
    expect(xml).toContain('<w:rStyle w:val="FootnoteReference"/>');
  });

  it("keeps a v4 work without fields and without the new styles", () => {
    const files = entries(render(work(4)));
    const all = files.get("word/document.xml")! + files.get("word/styles.xml")!;
    for (const added of ["fldSimple", "_Ref", '"Normal"', "outlineLvl", "rStyle"])
      expect(all).not.toContain(added);
  });
});
