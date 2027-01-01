// The music block of document v5 (document-schema-v5.md §2.28, class 124) in every file of a
// work: its source as text under a line that says what it is, never a staff. Invented notes only.
import { extractText, getDocumentProxy } from "unpdf";
import { describe, expect, it } from "vitest";

import { merlinHr } from "../../../locales/index.ts";
import type { RichDocument, VersionedDocument } from "../../domain/index.ts";
import { renderWorkFiles } from "../merlin/files/index.ts";
import { buildExportModel, type ExportCover, renderDocx, renderOdt } from "./index.ts";
import { renderWorkText } from "./work-text.ts";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const code = (n: number) => ({
  type: "codeBlock",
  id: id(n),
  caption: "Kod",
  children: [{ type: "text", text: "a", marks: [] }],
});
const ABC = { type: "music", id: id(2), notation: "abc", source: "X:1\r\nK:C\n\tC<D & E|\rF" };
const XML = { type: "music", id: id(3), notation: "musicxml", source: "<a/>", caption: "Čardaš" };
const work = (nodes: object[]) =>
  ({ schemaVersion: 5, sources: [], nodes }) as unknown as RichDocument;
const LABELS = merlinHr.exportLabels;
const modelOf = (document: RichDocument) => buildExportModel(document, LABELS, { kind: "legacy" });
const COVER: ExportCover = {
  institution: "Izmišljeno sveučilište",
  unit: "Izmišljeni fakultet",
  workType: "Seminarski rad",
  student: "Demo Student",
  mentor: "Demo Mentor",
};
/** A part of an uncompressed or deflated package as text. */
async function part(bytes: Uint8Array, name: string): Promise<string> {
  const { unzipSync, strFromU8 } = await import("fflate");
  return strFromU8(unzipSync(bytes)[name]!);
}
const DOCUMENT = work([code(1), ABC, XML, code(4)]);

describe("a music block in the files of a work", () => {
  it("is its own block of the model and takes no number of a listing", () => {
    const { blocks } = modelOf(DOCUMENT);
    expect(blocks.slice(1, 3)).toEqual([
      { kind: "music", label: "Notni zapis (ABC)", lines: ["X:1", "K:C", "\tC<D & E|", "F"] },
      { kind: "music", label: "Notni zapis (MusicXML): Čardaš", lines: ["<a/>"] },
    ]);
    expect(blocks[3]).toMatchObject({ kind: "code", caption: expect.stringContaining("2") });
  });

  it("is written to Word and ODT with its label, its lines and its tabs", async () => {
    const word = await part(renderDocx(modelOf(DOCUMENT), COVER), "word/document.xml");
    const odt = await part(renderOdt(modelOf(DOCUMENT), COVER), "content.xml");
    for (const xml of [word, odt]) {
      expect(xml).toContain("Notni zapis (ABC)");
      expect(xml).toContain("Notni zapis (MusicXML): Čardaš");
      expect(xml).toContain("C&lt;D &amp; E|");
      expect(xml.indexOf("Notni zapis (ABC)")).toBeLessThan(xml.indexOf("X:1"));
    }
    expect(word).toContain("<w:tab/>");
    expect(odt).toContain("<text:tab/>");
  });

  it("stands in the text and in both files of the Merlin package", async () => {
    const body = JSON.stringify(DOCUMENT);
    const text = renderWorkText(body, LABELS, merlinHr.savedText).bytes;
    expect(await part(text, "rad.txt")).toContain("Notni zapis (ABC)\nX:1\nK:C\n\tC<D & E|\nF");
    const files = await renderWorkFiles({
      document: DOCUMENT as unknown as VersionedDocument,
      student: "",
      labels: LABELS,
      citationStyle: "fpzg",
    });
    const pdf = await getDocumentProxy(Uint8Array.from(files.pdf));
    const { text: printed } = await extractText(pdf, { mergePages: true });
    expect(printed).toContain("Notni zapis (ABC)");
    expect(printed).toContain("C<D & E|");
    expect(await part(files.docx, "word/document.xml")).toContain("Notni zapis (ABC)");
  });
});
