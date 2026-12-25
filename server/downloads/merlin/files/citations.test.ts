// LEKTA-IZVOZ-STIL (DAN-1678; attack plan Ductus#2090, addition 1, point 1): the citations and the
// notes of the two files of the Merlin package. The text is read back from the PDF and from
// word/footnotes.xml. Every person, source and value is invented.
import { readFileSync } from "node:fs";

import { extractText, getDocumentProxy } from "unpdf";
import { describe, expect, it } from "vitest";

import { merlinHr } from "../../../../locales/index.ts";
import type { PrintedStyleId, VersionedDocument } from "../../../domain/index.ts";

import { renderWorkFiles } from "./index.ts";

const { cases } = JSON.parse(
  readFileSync(new URL("../../../domain/citation/examples.json", import.meta.url), "utf8"),
) as { cases: { name: string; document: VersionedDocument }[] };
type Cited = { schemaVersion: number; nodes: object[]; sources: { id: string; title: string }[] };
const V4 = cases.find(({ document }) => document.schemaVersion === 4)!.document as unknown as Cited;

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const text = (value: string) => ({ type: "text", text: value, marks: [] });
const paragraph = (n: number, children: object[]) => ({ type: "paragraph", id: uuid(n), children });
const work = (nodes: object[], sources: object[] = []) =>
  ({ schemaVersion: 4, nodes, sources }) as unknown as VersionedDocument;
const cite = (n: number, sourceId: string) => ({
  type: "citation",
  id: uuid(n),
  sourceId,
  locatorType: "page",
  locator: "12",
  prefix: "",
  suffix: "",
  suppressAuthor: false,
});

/** The text of an XML part by paragraph: what stands between the tags. */
const xmlText = (xml: string) =>
  [...xml.matchAll(/<w:t[^>]*>([^<]*)<\/w:t>/gu)]
    .map((found) => found[1]!)
    .join("")
    .replaceAll("&quot;", '"')
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
const squeezed = (value: string) => value.replace(/\s+/gu, "");

async function printed(document: VersionedDocument, citationStyle: PrintedStyleId) {
  const { pdf, docx } = await renderWorkFiles({
    document,
    student: "Demo Osoba",
    labels: merlinHr.exportLabels,
    citationStyle,
    tableLines: "grid",
  });
  const read = await extractText(pdf, { mergePages: true });
  // The parts of the DOCX are stored, so its XML stands in the file as it is.
  const xml = Buffer.from(docx).toString("utf8");
  const notes = [...xml.matchAll(/<w:footnote w:id="(\d+)">(.*?)<\/w:footnote>/gsu)]
    .filter((note) => Number(note[1]) > 0)
    .map((note) => `${note[1]}${xmlText(note[2]!)}`);
  const [body, after = ""] = read.text.split(merlinHr.exportLabels.notes);
  return { body: body!, after, notes, text: read.text };
}

describe("the notes of the PDF", () => {
  it("are those of the DOCX in the same order and words, for the style of notes", async () => {
    const { body, after, notes } = await printed(V4 as unknown as VersionedDocument, "fusnote");
    expect(notes.length).toBeGreaterThan(1);
    expect(squeezed(after)).toBe(squeezed(notes.join("")));
    expect(squeezed(body)).toContain(squeezed(merlinHr.exportLabels.literature.heading));
  });

  it("are the student's own footnotes in a style without notes, with their citations", async () => {
    const source = V4.sources[0]!;
    const content = [text("Usporedi "), cite(30, source.id), text(".")];
    const footnote = { type: "footnote", id: uuid(20), text: "Usporedi .", content };
    const { body, after, notes } = await printed(
      work(
        [
          paragraph(1, [text("Prva tvrdnja"), footnote, text(" i nastavak.")]),
          paragraph(2, [
            text("Druga"),
            { type: "footnote", id: uuid(21), text: "Obična bilješka." },
            text("."),
          ]),
        ],
        [source],
      ),
      "apa",
    );
    expect(body).toMatch(/tvrdnja\s*1\s*i nastavak/u);
    expect(body).toMatch(/Druga\s*2\s*\./u);
    expect(notes).toHaveLength(2);
    expect(squeezed(after)).toBe(squeezed(notes.join("")));
    expect(after).toMatch(/Usporedi \(.*12.*\)\./u);
    expect(after).toContain("Obična bilješka.");
  });

  it("of a box stand at the end with the others, in the order of the text", async () => {
    const note = (n: number, value: string) => ({ type: "footnote", id: uuid(n), text: value });
    const box = {
      type: "box",
      id: uuid(2),
      kind: "definition",
      children: [
        paragraph(3, [text("U okviru"), note(21, "Bilješka iz okvira.")]),
        paragraph(4, [text("Drugi odlomak"), note(22, "Druga iz okvira.")]),
      ],
    };
    const { body, after, notes } = await printed(
      work([
        paragraph(1, [text("Prije"), note(20, "Bilješka prije.")]),
        box,
        paragraph(5, [text("Poslije"), note(23, "Bilješka poslije.")]),
      ]),
      "apa",
    );
    expect(body).toMatch(/Prije\s*1[^]*U okviru\s*2[^]*Drugi odlomak\s*3[^]*Poslije\s*4/u);
    expect(notes).toHaveLength(4);
    expect(squeezed(after)).toBe(squeezed(notes.join("")));
  });

  it("have a number smaller than the text and above its line", async () => {
    const { pdf } = await renderWorkFiles({
      document: work([
        paragraph(1, [
          text("Tvrdnja"),
          { type: "footnote", id: uuid(20), text: "Bilješka." },
          text(" i nastavak."),
        ]),
      ]),
      student: "Demo Osoba",
      labels: merlinHr.exportLabels,
      citationStyle: "apa",
      tableLines: "grid",
    });
    const page = await (await getDocumentProxy(Uint8Array.from(pdf))).getPage(1);
    const items = (await page.getTextContent()).items.flatMap((item) =>
      "str" in item ? [{ text: item.str, size: item.transform[3], y: item.transform[5] }] : [],
    );
    const word = items.find((item) => item.text.includes("Tvrdnja"))!;
    const number = items.find((item) => item.text.trim() === "1")!;
    expect(number.size / word.size).toBeGreaterThan(0.5);
    expect(number.size / word.size).toBeLessThan(0.8);
    expect(number.y - word.y).toBeGreaterThan(word.size * 0.2);
    expect(number.y + number.size).toBeLessThan(word.y + word.size * 1.2);
  });

  it("have no title in a work without a note", async () => {
    const { text: all } = await printed(work([paragraph(1, [text("Samo tekst.")])]), "fusnote");
    expect(all).not.toContain(merlinHr.exportLabels.notes);
  });
});

it("prints the citations in the style of the submission in both files", async () => {
  const document = V4 as unknown as VersionedDocument;
  const [apa, ieee] = [await printed(document, "apa"), await printed(document, "ieee")];
  expect(ieee.body).toContain("[1]");
  expect(apa.body).not.toContain("[1]");
  expect(apa.notes).toEqual(ieee.notes);
});

it("has the letters of European names, the quotes and the dashes of a list of sources", async () => {
  const line =
    "Łukasz Żółć, Gülşen Şahin, Ștefan Țîrc, Åse Øre, Jiří Dvořák, Zoë Œuvré, Αθήνα, Ђорђе: „Naslov” – ‘pod’, 12–15…";
  const { body } = await printed(work([paragraph(1, [text(line)])]), "fpzg");
  expect(squeezed(body)).toContain(squeezed(line));
});

describe("the characters of the PDF", () => {
  const pdfText = async (value: string) => {
    const { pdf } = await renderWorkFiles({
      document: work([paragraph(1, [text(value)])]),
      student: "Demo Osoba",
      labels: merlinHr.exportLabels,
      citationStyle: "fpzg",
      tableLines: "grid",
    });
    return squeezed((await extractText(pdf, { mergePages: true })).text);
  };

  it.each(["p ≤ 0,05; x ≥ −3; a ≠ b", "√2 ≈ 1,41; ∑ i ∞; A → B", "◦ ▪ ✓ ☐"])(
    "prints %s",
    async (value) => {
      expect(await pdfText(value)).toContain(squeezed(value));
    },
  );

  it("prints a letter typed with its accent apart as one letter", async () => {
    expect(await pdfText("Čačak, šećer".normalize("NFD"))).toContain("Čačak,šećer");
  });
});
