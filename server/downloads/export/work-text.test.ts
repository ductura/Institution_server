// LEKTA-IZVOZ-VERZIJE (DAN-1677, Ductus#2089): rad.json is the stored text byte for byte, and
// rad.txt loses no word of it silently: citations, notes, tables and formulas are written, a
// picture is named. Slides, a spreadsheet or an unreadable body still give the exact file.
// Every text and source is invented.
import { createHash } from "node:crypto";

import { expect, it } from "vitest";

import { merlinHr } from "../../../locales/index.ts";
import { renderWorkText } from "./work-text.ts";

const id = (n: number): string => `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
const t = (text: string) => ({ type: "text", text, marks: [] });
const paragraph = (n: number, ...children: unknown[]) => ({
  type: "paragraph",
  id: id(n),
  children,
});

/** The files of a stored (uncompressed) ZIP by name. */
function filesOf(zip: Uint8Array): Map<string, Buffer> {
  const bytes = Buffer.from(zip);
  const files = new Map<string, Buffer>();
  for (let at = 0; bytes.readUInt32LE(at) === 0x04034b50;) {
    const [size, name] = [bytes.readUInt32LE(at + 18), bytes.readUInt16LE(at + 26)];
    const start = at + 30 + name + bytes.readUInt16LE(at + 28);
    files.set(bytes.toString("utf8", at + 30, at + 30 + name), bytes.subarray(start, start + size));
    at = start + size;
  }
  return files;
}
function render(body: string) {
  const { bytes, textSha256 } = renderWorkText(body, merlinHr.exportLabels, merlinHr.savedText);
  const files = filesOf(bytes);
  expect([...files.keys()]).toEqual(["rad.json", "rad.txt"]);
  expect(files.get("rad.json")!.equals(Buffer.from(body, "utf8"))).toBe(true);
  expect(textSha256).toBe(createHash("sha256").update(body, "utf8").digest("hex"));
  return { bytes, text: files.get("rad.txt")!.toString("utf8") };
}

const SOURCE = {
  id: id(90),
  type: "book",
  authors: [{ kind: "person", family: "Izmišljen", given: "Ivo" }],
  year: 2020,
  title: "Izmišljena knjiga",
  place: "Zagreb",
  publisher: "Izmišljeni nakladnik",
};
const cite = { type: "citation", sourceId: SOURCE.id, locator: "5" };
const NODES = [
  { type: "heading", id: id(1), level: 1, children: [t("Uvod")] },
  paragraph(2, t("Tvrdnja "), cite, t("."), { type: "footnote", text: "Šumska bilješka" }),
  { type: "orderedItem", id: id(3), level: 1, children: [t("stavka")] },
  { type: "formula", id: id(4), tex: "a^2" },
  {
    type: "table",
    id: id(5),
    title: "Popis",
    rows: [
      ["A", "B"],
      ["1", "2"],
    ],
    header: true,
    stripes: false,
    landscape: false,
    source: "autor",
  },
  { type: "image", id: id(6), title: "Karta", widthPercent: 50, align: "center", landscape: false },
  paragraph(7, t("Vidi "), { type: "crossReference", targetId: id(5) }),
];

it.each([4, 5])("writes every part of a v%i work", (schemaVersion) => {
  const body = JSON.stringify({ schemaVersion, sources: [SOURCE], nodes: NODES });
  const { bytes, text } = render(body);
  const words = merlinHr.savedText;
  expect(text.split("\n\n")).toEqual([
    words.exact,
    words.formatting,
    words.references,
    "1 Uvod",
    "Tvrdnja [1, 5]. [bilješka 1]",
    "  a. stavka",
    "a^2 (1)",
    "Tablica 1. Popis\nA\tB\n1\t2\nIzvor: autor",
    "Slika 1. Karta [slika nije priložena]",
    "Vidi Tablica 1",
    words.notes,
    "1. Šumska bilješka",
    words.sources,
    "[1] Izmišljen, Ivo (2020). Izmišljena knjiga. Zagreb: Izmišljeni nakladnik\n",
  ]);
  expect(Buffer.from(render(body).bytes).equals(Buffer.from(bytes))).toBe(true);
});

it("reads the first schema, and says nothing of sources when there are none", () => {
  const { text } = render(JSON.stringify({ schemaVersion: 1, nodes: [paragraph(1, t("Rad."))] }));
  expect(text.split("\n\n")).toEqual([
    merlinHr.savedText.exact,
    merlinHr.savedText.formatting,
    "Rad.\n",
  ]);
});

it.each(["not json", "{}", '{"schemaVersion":1,"kind":"spreadsheet","sheets":[]}'])(
  "gives the exact file of a body that is no text document: %s",
  (body) => {
    expect(render(body).text).toBe(
      `${merlinHr.savedText.exact}\n\n${merlinHr.savedText.notText}\n`,
    );
  },
);
