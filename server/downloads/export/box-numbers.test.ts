import { describe, expect, it } from "vitest";

import { merlinHr } from "../../../locales/index.ts";
import type { NodeId, RichDocument } from "../../domain/index.ts";
import { buildExportModel, renderDocx, renderOdt, type ExportCover } from "./index.ts";

const COVER: ExportCover = {
  institution: "Ustanova",
  unit: "",
  workType: "",
  student: "Demo Student",
  mentor: "",
};
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}` as NodeId;
const text = (value: string) => ({ type: "text", text: value, marks: [] });
const box = (n: number, kind: string, more: object = {}) => ({
  type: "box",
  id: id(n),
  kind,
  children: [{ type: "paragraph", id: id(n + 100), children: [text("Tvrdnja")] }],
  ...more,
});
const ref = (n: number, form?: "number") => ({
  type: "crossReference",
  targetId: id(n),
  ...(form ? { form } : {}),
});
const work = {
  schemaVersion: 5,
  sources: [],
  nodes: [
    {
      type: "paragraph",
      id: id(1),
      children: [ref(2), text("; "), ref(3, "number"), text("; "), ref(5)],
    },
    box(2, "theorem", { title: "Pitagora", numbering: "shared" }),
    box(3, "lemma", { numbering: "shared" }),
    box(4, "theorem"),
    box(5, "remark", { title: "Rub", numbering: "none" }),
    box(6, "proof", { title: "Skica" }),
  ],
} as unknown as RichDocument;
const model = () => buildExportModel(work, merlinHr.exportLabels, { kind: "legacy" });

/** One file of the deterministic (uncompressed) ZIP. */
function part(bytes: Uint8Array, name: string): string {
  const zip = Buffer.from(bytes);
  for (let at = 0; zip.readUInt32LE(at) === 0x04034b50;) {
    const size = zip.readUInt32LE(at + 18);
    const nameLength = zip.readUInt16LE(at + 26);
    const start = at + 30 + nameLength + zip.readUInt16LE(at + 28);
    if (zip.toString("utf8", at + 30, at + 30 + nameLength) === name)
      return zip.toString("utf8", start, start + size);
    at = start + size;
  }
  throw new Error(`no ${name}`);
}
const plain = (xml: string) => xml.split(/<[^>]+>/u).join("");

describe("title and numbering of a box", () => {
  it("prints the title, counts shared boxes together and leaves the others apart", () => {
    const labels = model().blocks.flatMap((b) => (b.kind === "box" ? [b.label] : []));
    expect(labels).toEqual([
      "Teorem 1 (Pitagora).",
      "Lema 2.",
      "Teorem 1.",
      "Napomena (Rub).",
      "Dokaz (Skica)",
    ]);
  });

  it("names a referred box with its title in Word and in ODT", () => {
    const docx = part(renderDocx(model(), COVER), "word/document.xml");
    const odt = part(renderOdt(model(), COVER), "content.xml");
    for (const xml of [docx, odt]) {
      expect(plain(xml)).toContain("Teorem 1 (Pitagora); 2; Napomena (Rub)");
      expect(plain(xml)).toContain("Teorem 1 (Pitagora).");
    }
    expect(docx.match(/SEQ DucturaBox /gu)).toHaveLength(2);
    // The bookmark of a whole name closes after the title, before the full stop.
    expect(docx).toMatch(/\(Pitagora\)<\/w:t><\/w:r><w:bookmarkEnd/u);
    expect(docx).toMatch(
      /<w:bookmarkStart [^>]*\/><w:r>.{0,60}Napomena \(Rub\)<\/w:t><\/w:r><w:bookmarkEnd/u,
    );
    expect(odt).toMatch(/Napomena \(Rub\)<\/text:span><text:bookmark-end/u);
  });
});
