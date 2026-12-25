// The numbers of a list with a list inside it, the same in every file a work is written to and
// the same as on the sheet of the editor (contract v4 §2.3). Every text is invented.
import { extractText } from "unpdf";
import { expect, it } from "vitest";

import { merlinHr } from "../../../locales/index.ts";
import type { VersionedDocument } from "../../domain/index.ts";
import { renderWorkFiles } from "../merlin/files/index.ts";

import { A4_PAGE, renderWorkDocx, renderWorkOdt, renderWorkText } from "./index.ts";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
type Item = readonly [type: "orderedItem" | "bulletItem" | "paragraph", level: 0 | 1 | 2];
/** The items in order, each with the marker the editor shows before it. */
const ITEMS: readonly (readonly [...Item, string])[] = [
  ["orderedItem", 0, "1."],
  ["bulletItem", 1, "◦"],
  ["bulletItem", 2, "▪"],
  ["orderedItem", 0, "2."],
  ["orderedItem", 1, "a)"],
  ["bulletItem", 2, "▪"],
  ["orderedItem", 1, "b)"],
  ["bulletItem", 1, "◦"],
  ["orderedItem", 1, "a)"],
  ["orderedItem", 0, "3."],
  ["bulletItem", 0, "•"],
  ["orderedItem", 0, "1."],
  ["paragraph", 0, ""],
  ["orderedItem", 0, "1."],
];
const word = (i: number) => `stavka${String(i).padStart(2, "0")}`;
const EXPECTED = ITEMS.map(([, , marker], i) => `${marker}${word(i)}`);

const documentOf = (schemaVersion: 4 | 5) =>
  ({
    schemaVersion,
    sources: [],
    nodes: ITEMS.map(([type, level], i) => ({
      type,
      id: uuid(i + 1),
      ...(level === 0 ? {} : { level }),
      children: [{ type: "text", text: word(i), marks: [] }],
    })),
  }) as unknown as VersionedDocument;

const input = (schemaVersion: 4 | 5) => ({
  body: JSON.stringify(documentOf(schemaVersion)),
  revision: 1,
  savedAt: "2026-12-20T21:14:00.000Z",
  labels: merlinHr.exportLabels,
  pageSetup: A4_PAGE,
  citations: { kind: "styled", style: "apa" } as const,
});

const squeezed = (text: string) => text.replace(/\s+/gu, "");
/** The marker and the word of every item, in the order of the text. */
const found = (text: string) =>
  Array.from(squeezed(text).matchAll(/(\d\.|[a-z]\)|[•◦▪])?stavka\d\d/gu), ([all]) => all);
/** The text of the elements, in order: what stands between the end of one tag and the next. */
const plain = (xml: string) =>
  Array.from(xml.matchAll(/>([^<>]+)</gu), ([, text]) => text).join("");
const bytesOf = (file: { status: string; bytes?: Uint8Array }) => {
  if (file.bytes === undefined) throw new Error(file.status);
  return Buffer.from(file.bytes).toString("utf8");
};

it.each([4, 5] as const)("keeps the outer number in the text file of a v%i work", (version) => {
  const { body, labels } = input(version);
  const text = renderWorkText(body, labels, merlinHr.savedText)!;
  // The package also holds the stored JSON, first: it has the words and no markers.
  const all = found(Buffer.from(text.bytes).toString("utf8"));
  expect(all.slice(ITEMS.length)).toEqual(EXPECTED);
});

it("keeps the outer number in the ODT", () => {
  expect(found(plain(bytesOf(renderWorkOdt(input(4)))))).toEqual(EXPECTED);
});

it("keeps the outer number in both files of the Merlin package", async () => {
  const { pdf, docx } = await renderWorkFiles({
    document: documentOf(4),
    student: "Demo Osoba",
    labels: merlinHr.exportLabels,
    citationStyle: "apa",
    tableLines: "grid",
  });
  expect(found((await extractText(pdf, { mergePages: true })).text)).toEqual(EXPECTED);
  expect(found(plain(Buffer.from(docx).toString("utf8")))).toEqual(EXPECTED);
});

it("keeps the outer number in Word: written in v4, and Word's own list in v5", () => {
  expect(found(plain(bytesOf(renderWorkDocx(input(4)))))).toEqual(EXPECTED);

  // In v5 Word counts: an item goes on in the list it names, and a new list starts at 1.
  const xml = bytesOf(renderWorkDocx(input(5)));
  const counted = new Map<string, number>();
  const ordered = Array.from(
    xml.matchAll(
      /<w:ilvl w:val="(\d)"\/><w:numId w:val="(\d+)"\/><\/w:numPr><\/w:pPr>.*?stavka(\d\d)/gu,
    ),
    ([, , list, i]) => ({ list: list!, i: Number(i) }),
  ).filter(({ i }) => ITEMS[i]![0] === "orderedItem");
  const positions = ordered.map(({ list }) => {
    counted.set(list, (counted.get(list) ?? 0) + 1);
    return counted.get(list);
  });
  expect(ordered.map(({ i }) => i)).toEqual([0, 3, 4, 6, 8, 9, 11, 13]);
  expect(positions).toEqual([1, 2, 1, 2, 1, 3, 1, 1]);
});
