// LEKTA-IZVOZ-STIL (DAN-1678; attack plan Ductus#2090): what the Word and ODT files say for the
// shared examples of citations, in each style, read back from the files; the PDF is made from the
// same model. The expected texts are the ones the web shows (examples.json). Every value is invented.
import { globSync, readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { merlinHr } from "../../../locales/index.ts";
import {
  PRINTED_STYLE_IDS,
  type PrintedReferences,
  type PrintedStyleId,
  type RichDocument,
} from "../../domain/index.ts";
import { createSnapshotPdf, freezePdfSource } from "./pdf/index.ts";
import { renderWorkDocx } from "./work-docx.ts";
import { renderWorkOdt } from "./work-odt.ts";

const ROOT = new URL("../../../", import.meta.url);
type Example = {
  name: string;
  document: RichDocument;
  expected: Record<PrintedStyleId, PrintedReferences>;
};
const { cases } = JSON.parse(
  readFileSync(new URL("server/domain/citation/examples.json", ROOT), "utf8"),
) as { cases: Example[] };
const exampleOf = (name: string) => structuredClone(cases.find((item) => item.name === name)!);
const labels = merlinHr.exportLabels;

/** The text of one entry of a ZIP whose entries are stored, as the exports write them. */
function entry(bytes: Uint8Array, wanted: string): string {
  const zip = Buffer.from(bytes);
  for (let at = 0; zip.readUInt32LE(at) === 0x04034b50;) {
    const [size, name] = [zip.readUInt32LE(at + 22), zip.readUInt16LE(at + 26)];
    const start = at + 30 + name + zip.readUInt16LE(at + 28);
    if (zip.toString("utf8", at + 30, at + 30 + name) === wanted)
      return zip.toString("utf8", start, start + size);
    at = start + size;
  }
  return "";
}
const ENTITIES: Readonly<Record<string, string>> = {
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&apos;": "'",
  "&#39;": "'",
  "&amp;": "&",
};
/** The character data between the tags, each entity read once. */
const plain = (xml: string) =>
  (xml.match(/<[^>]*>|[^<]+/gu) ?? [])
    .filter((part) => !part.startsWith("<"))
    .join("")
    .replace(/&(?:lt|gt|quot|apos|#39|amp);/gu, (entity) => ENTITIES[entity]!);

type Printed = { paragraphs: string[]; notes: string[] };
const input = (document: RichDocument, style: PrintedStyleId) => ({
  body: JSON.stringify(document),
  revision: 1,
  savedAt: "2026-12-01T10:00:00.000Z",
  labels,
  citations: { kind: "styled" as const, style },
});

function word(bytes: Uint8Array): Printed {
  const paragraphs = (xml: string) =>
    [...xml.matchAll(/<w:p[ >].*?<\/w:p>/gsu)].map(([p]) =>
      plain(p.replace(/<w:footnoteReference[^>]*w:id="(\d+)"[^>]*>/gu, "{$1}")),
    );
  const notes = entry(bytes, "word/footnotes.xml").split(/<w:footnote /u);
  return {
    paragraphs: paragraphs(entry(bytes, "word/document.xml")),
    notes: notes
      .filter((note) => /^[^>]*w:id="[1-9]/u.test(note) && !/^[^>]*w:type=/u.test(note))
      .map((note) => paragraphs(note).join("").trim()),
  };
}
function odt(bytes: Uint8Array): Printed {
  const notes: string[] = [];
  const body = entry(bytes, "content.xml").replace(
    /<text:note .*?<text:note-body>(.*?)<\/text:note-body><\/text:note>/gsu,
    (_, note: string) => `{${notes.push(plain(note).trim())}}`,
  );
  const spaced = body.replace(/<text:s(?: text:c="(\d+)")?\/>/gu, (_, n?: string) =>
    " ".repeat(Number(n ?? 1)),
  );
  return {
    paragraphs: [...spaced.matchAll(/<text:(p|h)[ >].*?<\/text:\1>/gsu)].map(([p]) => plain(p)),
    notes,
  };
}
function files(document: RichDocument, style: PrintedStyleId): Record<string, Printed> {
  const docx = renderWorkDocx(input(document, style));
  if (docx.status !== "rendered") throw new Error(docx.reason);
  const open = renderWorkOdt(input(document, style));
  // A v5 work has no ODT yet.
  if (open.status !== "rendered") return { word: word(docx.bytes) };
  return { word: word(docx.bytes), odt: odt(open.bytes) };
}

describe.each(cases)("$name", ({ document, expected }) => {
  it.each(PRINTED_STYLE_IDS)("%s", (style) => {
    const { citations, entries } = expected[style];
    for (const [file, { paragraphs, notes }] of Object.entries(files(document, style))) {
      // The list closes the work: its title without a number, then every entry once.
      const list = entries.length === 0 ? [] : ["Literatura", ...entries];
      expect(paragraphs.slice(paragraphs.length - list.length), file).toEqual(list);
      // A citation stands in the text, or in a note of its own, in the order of the work.
      let text = paragraphs
        .join("\n")
        .replace(/\{(\d+)\}/gu, (_, n: string) => notes[Number(n) - 1]!);
      for (const { text: citation } of citations.filter(({ footnote }) => !footnote)) {
        expect(text, file).toContain(citation);
        text = text.slice(text.indexOf(citation) + citation.length);
      }
      const own = citations.filter(({ footnote }) => footnote).map((citation) => citation.text);
      expect(
        notes.filter((note) => own.includes(note)),
        file,
      ).toEqual(own);
      // Every note has one mark in the text, numbered from 1 in the order of the text.
      const marks = [...paragraphs.join("").matchAll(/\{(\d+)\}/gu)].map(([, n]) => Number(n));
      expect(marks, file).toEqual(notes.map((_, index) => index + 1));
    }
  });
});

const CITED = "sve vrste izvora i ponovljen navod";
const text = (value: string) => ({ type: "text", text: value, marks: [] });
const id = (n: number) => `00000009-0000-4000-8000-${String(n).padStart(12, "0")}`;
const withNodes = (...nodes: unknown[]) => {
  const { document } = exampleOf(CITED);
  return { ...document, nodes: [heading(8, "Uvod"), ...document.nodes, ...nodes] } as RichDocument;
};
const heading = (n: number, title: string) => ({
  type: "heading",
  id: id(n),
  level: 1,
  children: [text(title)],
});

describe("the title of the list", () => {
  const titles = (document: RichDocument) =>
    Object.values(files(document, "fpzg")).map(
      ({ paragraphs }) => paragraphs.filter((line) => /literatura/iu.test(line)).length,
    );

  it("is the student's own when the work ends with it, whatever its case and spaces", () => {
    for (const own of ["Literatura", " LITERATURA ", "Literatura\u00a0"])
      expect(titles(withNodes(heading(1, own)))).toEqual([1, 1]);
    const other = files(withNodes(heading(1, "Popis  literature")), "fpzg");
    for (const { paragraphs } of Object.values(other))
      expect(paragraphs).not.toContain("Literatura");
  });

  it("is added when that chapter is not the last one", () => {
    const work = withNodes(heading(1, "Literatura"), heading(2, "Prilozi"));
    expect(titles(work)).toEqual([2, 2]);
    for (const { paragraphs } of Object.values(files(work, "fpzg")))
      expect(paragraphs.lastIndexOf("Literatura")).toBeGreaterThan(
        paragraphs.findIndex((line) => line.endsWith("Prilozi")),
      );
  });
});

describe("a source", () => {
  it("nobody cites is not listed", () => {
    const { document } = exampleOf(CITED);
    const sources = document.sources.map((source, index) =>
      index === 0 ? { ...source, title: "Nitko me ne navodi" } : source,
    );
    const unused = { ...sources[0]!, id: id(7) };
    const work = { ...document, sources: [...document.sources, unused] } as RichDocument;
    for (const { paragraphs } of Object.values(files(work, "apa")))
      expect(paragraphs.join("\n")).not.toContain("Nitko me ne navodi");
  });

  it("with the characters of XML and right to left letters is text, never markup", () => {
    const title = `</w:t><w:br/> & "naslov" <b> שלום العربية`;
    const { document } = exampleOf(CITED);
    const work = {
      ...document,
      sources: document.sources.map((source) => ({ ...source, title })),
    } as RichDocument;
    for (const style of PRINTED_STYLE_IDS)
      for (const { paragraphs } of Object.values(files(work, style)))
        expect(paragraphs.at(-1)).toContain(title);
  });
});

describe("the snapshot", () => {
  const sha = (document: RichDocument, style: PrintedStyleId) => {
    const file = renderWorkDocx(input(document, style));
    return file.status === "rendered" ? file.snapshotSha256 : file.reason;
  };

  it("names the style only when the work cites, and the PDF is made in it", async () => {
    const { document, expected } = exampleOf(CITED);
    expect(sha(document, "ieee")).toBe(sha(document, "ieee"));
    expect(sha(document, "ieee")).not.toBe(sha(document, "apa"));
    const none = exampleOf("rad bez navoda").document;
    expect(sha(none, "ieee")).toBe(sha(none, "apa"));

    const snapshot = await freezePdfSource({
      body: JSON.stringify(document),
      kind: "saved",
      cover: { institution: "", unit: "", workType: "", student: "", mentor: "" },
      expiresAt: "2026-12-02T10:00:00.000Z",
      citations: { kind: "styled", style: "ieee" },
    });
    const { docx } = await createSnapshotPdf(snapshot!, labels, async (file) => file);
    expect(word(docx).paragraphs.slice(-expected.ieee.entries.length)).toEqual(
      expected.ieee.entries,
    );
  });
});

it("prints 5000 citations of 500 sources in time that grows with their number", () => {
  const { document } = exampleOf(CITED);
  const book = document.sources.find((source) => source.type === "book")!;
  const work = (count: number) =>
    ({
      ...document,
      sources: Array.from({ length: count / 10 }, (_, n) => ({
        ...book,
        id: id(n),
        title: `Djelo ${n}`,
      })),
      nodes: Array.from({ length: count }, (_, n) => ({
        type: "paragraph",
        id: id(100_000 + n),
        children: [text("Tvrdnja "), { type: "citation", sourceId: id(n % (count / 10)) }],
      })),
    }) as unknown as RichDocument;
  const took = (count: number, style: PrintedStyleId) => {
    const from = performance.now();
    expect(renderWorkDocx(input(work(count), style)).status).toBe("rendered");
    return performance.now() - from;
  };
  for (const style of ["fpzg", "ieee", "fusnote"] as const) {
    took(500, style);
    // Ten times the work: a quadratic walk would take about a hundred times as long.
    expect(took(5000, style)).toBeLessThan(40 * Math.max(took(500, style), 5));
  }
});

it("only the named exports still print the citations as before", () => {
  const legacy = globSync(["server/**/*.ts"], { cwd: ROOT })
    .filter((file) => !file.endsWith(".test.ts"))
    .filter((file) => /kind:\s*"legacy"\s*\}/u.test(readFileSync(new URL(file, ROOT), "utf8")))
    .map((file) => file.replaceAll("\\", "/"))
    .sort();
  expect(legacy).toEqual([
    // The type, and the snapshot of a legacy export read back.
    "server/domain/export-snapshot/export-snapshot.ts",
    "server/downloads/export/work-docx.ts",
    // The exact text is not an export in the style of the work: it only lists what is stored.
    "server/downloads/export/work-text.ts",
    // Until they take the style (DAN-1678, the next PR; DAN-1679 for the personal data).
    "server/downloads/merlin/files/render.ts",
    "server/downloads/student-data-export/own-package.ts",
    "server/http/gdocs/index.ts",
    "server/http/work-export/repository-package.ts",
  ]);
});
