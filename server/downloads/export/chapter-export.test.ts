// ED-POB-53-SRV: the DOCX of one chapter has that chapter and its footnotes, numbered as in the
// whole work, and neither the cover nor the literature. Every value is invented.
import { describe, expect, it } from "vitest";

import { merlinHr } from "../../../locales/index.ts";
import { facultyFormatOf, lektaPackageOf, type NodeId } from "../../domain/index.ts";
import { pageSetupOf } from "./faculty-page.ts";
import { renderWorkDocxWithImages } from "./work-docx.ts";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}` as NodeId;
const text = (value: string) => ({ type: "text", text: value, marks: [] });
const heading = (n: number, level: 1 | 2 | 3, value: string) => ({
  type: "heading",
  id: id(n),
  level,
  children: [text(value)],
});
const paragraph = (n: number, value: string, note: string) => ({
  type: "paragraph",
  id: id(n),
  children: [text(value), { type: "footnote", text: note }],
});
const nodes = [
  heading(1, 1, "Uvod"),
  paragraph(2, "Tekst uvoda.", "Bilješka uvoda"),
  heading(3, 1, "Metoda"),
  paragraph(4, "Tekst metode.", "Bilješka metode"),
  heading(5, 2, "Uzorak"),
  {
    type: "paragraph",
    id: id(6),
    children: [text("Vidi "), { type: "crossReference", targetId: id(1) }],
  },
  heading(7, 1, "Zaključak"),
  paragraph(8, "Tekst zaključka.", "Bilješka zaključka"),
];

/** One file of the deterministic (uncompressed) ZIP, or "". */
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
  return "";
}

/** A real profile: its numbering of pages and headings takes the other way through the writer. */
const FPZG = "fpzg-politologija-diplomski";
const facultyOf = (name: "fpzg" | null) =>
  name === null ? null : facultyFormatOf(FPZG, lektaPackageOf(FPZG)!);

const render = (chapter: string | undefined, faculty: "fpzg" | null) =>
  renderWorkDocxWithImages({
    body: JSON.stringify({ schemaVersion: 5, sources: [], nodes }),
    revision: 1,
    savedAt: "2027-01-01T10:00:00.000Z",
    citations: { kind: "legacy" },
    labels: merlinHr.exportLabels,
    pageSetup: pageSetupOf(facultyOf(faculty), "word", 1),
    fields: { title: "Izmišljeni rad", mentor: null },
    ...(chapter === undefined ? {} : { chapter }),
  });

async function file(chapter: string | undefined, faculty: "fpzg" | null) {
  const out = await render(chapter, faculty);
  if (out.status !== "rendered") throw new Error(out.reason);
  const body = part(out.bytes, "word/document.xml").split("<w:body>")[1]!;
  return {
    body,
    words: body.split(/<[^>]+>/u).join(" "),
    notes: part(out.bytes, "word/footnotes.xml"),
    sha256: out.snapshotSha256,
  };
}

describe.each([null, "fpzg"] as const)("one chapter on the page of %s", (faculty) => {
  it("has the chapter, its subheadings and its footnotes, and nothing else", async () => {
    const out = await file(id(3), faculty);
    expect(out.words).toContain("Metoda");
    expect(out.words).toContain("Uzorak");
    for (const other of ["Tekst uvoda", "Zaključak", "Izmišljeni rad"])
      expect(out.words).not.toContain(other);
    expect(out.notes).toContain("Bilješka metode");
    expect(out.notes).not.toContain("Bilješka uvoda");
    expect(out.notes).not.toContain("Bilješka zaključka");
  });

  it("numbers as the whole work does", async () => {
    const out = await file(id(3), faculty);
    const paragraphs = [...out.body.matchAll(/<w:p[ >].*?<\/w:p>/gu)].map(([p]) =>
      p.split(/<[^>]+>/u).join(""),
    );
    expect(paragraphs[0]).toContain("Metoda");
    expect(paragraphs[0]).toContain("2");
    expect(paragraphs.some((p) => p.includes("2.1") && p.includes("Uzorak"))).toBe(true);
  });

  it("starts with the chapter, with no page before it", async () => {
    const out = await file(id(3), faculty);
    const first = /<w:p[ >].*?<\/w:p>/u.exec(out.body)![0];
    expect(first).toContain("Metoda");
    expect(first).not.toContain('w:type="page"');
    expect(first).not.toContain("<w:sectPr>");
  });

  it("leaves no field pointing at a place outside the file", async () => {
    const out = await file(id(3), faculty);
    for (const [, target] of out.body.matchAll(/REF (_Ref\d+)/gu))
      expect(out.body).toContain(`w:name="${target}"`);
  });

  it("is the text of the whole version in the fingerprint", async () => {
    expect((await file(id(3), faculty)).sha256).toBe((await file(undefined, faculty)).sha256);
  });
});

it("prints a subchapter to the next heading of its level", async () => {
  const out = await file(id(5), null);
  expect(out.words).toContain("Uzorak");
  expect(out.words).not.toContain("Tekst metode");
  expect(out.words).not.toContain("Zaključak");
});

it("refuses an id that is no heading of the work", async () => {
  for (const wrong of [id(4), id(99)])
    expect(await render(wrong, null)).toEqual({ status: "unreadable", reason: "no_chapter" });
});
