// ED-POB-108: the literature split by the type of the source is the same in Word, ODT and the
// Word file the PDF is made from. Every value is invented.
import { expect, it } from "vitest";

import { merlinHr } from "../../../locales/index.ts";
import {
  PRINTED_STYLE_IDS,
  printedReferences,
  type PrintedStyleId,
  type RichDocument,
} from "../../domain/index.ts";
import { renderWorkDocx, renderWorkOdt } from "./index.ts";
import { createSnapshotPdf, freezePdfSource } from "./pdf/index.ts";
import { styledCitations } from "./uncited.ts";

const labels = merlinHr.exportLabels;
const TITLES = ["Literatura", "Knjige", "Članci", "Mrežni izvori", "Ostalo"];
const id = (n: number) => `0000000${n}-aaaa-4aaa-8aaa-aaaaaaaaaaaa`;
const base = (n: number, family: string, title: string) => ({
  id: id(n),
  authors: [{ kind: "person", family, given: "Ana" }],
  year: 2020,
  title,
});
const BOOK = {
  ...base(1, "Zorić", "Ogledna knjiga"),
  type: "book",
  place: "Zagreb",
  publisher: "Ogledna naklada",
};
const ARTICLE = {
  ...base(2, "Babić", "Ogledni članak"),
  type: "article",
  journal: "Ogledni časopis",
};
const WEB = {
  ...base(3, "Anić", "Ogledna stranica"),
  type: "web",
  url: "https://example.org/stranica",
  accessed: "2026-11-02",
};
const LAW = { id: id(4), type: "legislation", title: "Zakon o oglednim stvarima" };
const SECOND_BOOK = { ...BOOK, ...base(5, "Cvitan", "Druga knjiga") };
const ALL = [BOOK, ARTICLE, WEB, LAW];

const block = (n: number, type: string, children: object[], extra: object = {}) => ({
  type,
  id: `0000000${n}-1111-4111-8111-111111111111`,
  ...extra,
  children,
});
const text = (value: string) => ({ type: "text", text: value, marks: [] });

function work(sources: readonly { id: string }[], grouped = true, ending: object[] = []) {
  return {
    schemaVersion: 5,
    ...(grouped ? { bibliographyGroups: "sourceType" } : {}),
    sources,
    nodes: [
      block(
        1,
        "paragraph",
        sources.map((source) => ({ type: "citation", sourceId: source.id })),
      ),
      ...ending,
    ],
  } as unknown as RichDocument;
}

const input = (document: RichDocument, style: PrintedStyleId) => ({
  body: JSON.stringify(document),
  revision: 1,
  savedAt: "2026-12-01T10:00:00.000Z",
  labels,
  citations: styledCitations(style, undefined),
});
const bytesOf = (file: ReturnType<typeof renderWorkDocx> | ReturnType<typeof renderWorkOdt>) => {
  if (file.status !== "rendered") throw new Error(file.reason);
  return file.bytes;
};
// The entries of the ZIP are stored, so the text stands in the file as it is.
const xmlOf = (bytes: Uint8Array) => Buffer.from(bytes).toString("utf8");
/** From the title of the list to its end; the footnotes of a Word file come after an empty line. */
const fromLiterature = (lines: string[]) => {
  const list = lines.slice(lines.lastIndexOf("Literatura"));
  const end = list.indexOf("");
  return end < 0 ? list : list.slice(0, end);
};
const inWord = (bytes: Uint8Array) =>
  fromLiterature(
    [...xmlOf(bytes).matchAll(/<w:p[ >].*?<\/w:p>/gsu)].map(([p]) =>
      [...p.matchAll(/<w:t[^>]*>([^<]*)<\/w:t>/gu)].map(([, t]) => t).join(""),
    ),
  );
const inOdt = (bytes: Uint8Array) =>
  fromLiterature(
    [...xmlOf(bytes).matchAll(/<text:(p|h)[ >].*?<\/text:\1>/gsu)].map(([p]) =>
      p.replace(/<[^>]*>/gu, ""),
    ),
  );
/** The titles as they stand, and of each entry the source it is. */
const shape = (lines: string[]) =>
  lines.map((line) => {
    if (TITLES.includes(line)) return line;
    return ["Zorić", "Babić", "Anić", "Cvitan"].find((name) => line.includes(name)) ?? "zakon";
  });
const GROUPED = [
  ...["Literatura", "Knjige", "Zorić", "Članci", "Babić"],
  ...["Mrežni izvori", "Anić", "Ostalo", "zakon"],
];
const numbered = (style: PrintedStyleId) => style === "ieee" || style === "vancouver";

it.each(PRINTED_STYLE_IDS)("%s: the same groups and order in Word, ODT and PDF", async (style) => {
  const document = work(ALL);
  const word = inWord(bytesOf(renderWorkDocx(input(document, style))));
  const odt = inOdt(bytesOf(renderWorkOdt(input(document, style))));
  let source: Uint8Array = new Uint8Array();
  const snapshot = (await freezePdfSource({
    body: JSON.stringify(document),
    kind: "saved",
    cover: { institution: "", unit: "", workType: "", student: "", mentor: "" },
    expiresAt: "2026-12-02T10:00:00.000Z",
    citations: styledCitations(style, undefined),
  }))!;
  await createSnapshotPdf(snapshot, labels, async (bytes) => {
    source = bytes;
    return Buffer.from("%PDF-1.7\n%%EOF");
  });
  expect(odt).toEqual(word);
  expect(inWord(source)).toEqual(word);
  // A list in the order of the citations has its numbers, so the field changes nothing there.
  expect(shape(word)).toEqual(
    numbered(style) ? ["Literatura", "Zorić", "Babić", "Anić", "zakon"] : GROUPED,
  );
});

it.each(PRINTED_STYLE_IDS)("%s: the field moves the entries and changes none", (style) => {
  const plain = printedReferences(work(ALL, false), style, labels.citations);
  const grouped = printedReferences(work(ALL), style, labels.citations);
  expect(plain).not.toHaveProperty("groups");
  expect(grouped.citations).toEqual(plain.citations);
  expect([...grouped.entries].sort()).toEqual([...plain.entries].sort());
  expect(grouped.groups?.flatMap(({ entries }) => entries)).toEqual(
    numbered(style) ? undefined : grouped.entries,
  );
});

it("keeps the order inside a group and leaves out an empty one", () => {
  const { groups } = printedReferences(work([BOOK, SECOND_BOOK, WEB]), "apa", labels.citations);
  expect(groups?.map(({ group, entries }) => [group, shape([...entries])])).toEqual([
    ["books", ["Cvitan", "Zorić"]],
    ["web", ["Anić"]],
  ]);
});

it("puts the groups one level under the title, also when the work has its own", () => {
  const heading = (level: number) => block(2, "heading", [text("Popis literature")], { level });
  const levels = (ending: object[]) => {
    const xml = xmlOf(bytesOf(renderWorkOdt(input(work([BOOK], true, ending), "apa"))));
    return [...xml.matchAll(/<text:h [^>]*text:outline-level="(\d)"[^>]*>(.*?)<\/text:h>/gsu)].map(
      ([, level, title]) => [Number(level), title!.replace(/<[^>]*>/gu, "")],
    );
  };
  expect(levels([])).toEqual([
    [1, "Literatura"],
    [2, "Knjige"],
  ]);
  expect(levels([heading(1)]).map(([level]) => level)).toEqual([1, 2]);
  expect(levels([heading(2)]).map(([level]) => level)).toEqual([2, 3]);
  expect(levels([heading(3)]).map(([level]) => level)).toEqual([3, 3]);
});
