import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { merlinHr } from "../../../locales/index.ts";
import {
  PRINTED_STYLE_IDS,
  printedReferences,
  validateVersionedDocument,
  type CitingDocument,
  type PrintedReferences,
  type PrintedStyleId,
} from "../../domain/index.ts";

// The sheet (ductura/Institution_front_web_chrome) and the server format citations with two copies
// of the code. These files are the same bytes in both; whoever changes one changes the other.
// The test stands with the exports because the words come from locales/, which the domain never reads.
const CITATION = new URL("../../domain/citation/", import.meta.url);
const SHARED: Readonly<Record<string, string>> = {
  "./examples.json": "088c66477de2926c9b07394f9405311c1884a5038509a31184ac59d81be3ada3",
  "./fpzg/citation.json": "8a9378a020a7af2d532a54295d0ecab66e9a872d35ea873751a3d84166ff1ae8",
  "./order.json": "af05b2304b0bef84080ac514eba7abcf27523a451332acb0be295741584a7b6a",
  "./styles/apa.json": "6ed2ebf52e8a46fea1a14501ffc5bbc4c87fe7ee134db04cfa736a7f06cf0428",
  "./styles/chicago.json": "fea6015abf3071d0871ccb928ca1ff7643844aa4cfa3bf036a1cfb979b2a16ac",
  "./styles/harvard.json": "a81d35d11e63af612d26600ad676c713b44c6a303c43f177538e37f2247e34a6",
  "./styles/ieee.json": "f310ef55fecab8fe32aa49d54bce9544455c49d1fb1ee8744a401a3d05b53457",
  "./styles/vancouver.json": "67c6cebab4f053dbe077bc315ac9eab1570278392032d737590234470abe54be",
};

const sha256 = (file: string) =>
  createHash("sha256")
    .update(readFileSync(new URL(file, CITATION)))
    .digest("hex");

type AdditionalStyle = "harvard" | "iso690";
type Example = {
  readonly name: string;
  readonly document: CitingDocument;
  readonly expected: Readonly<Record<Exclude<PrintedStyleId, AdditionalStyle>, PrintedReferences>>;
};
const examples = JSON.parse(readFileSync(new URL("./examples.json", CITATION), "utf8")) as {
  readonly cases: readonly Example[];
};
// ED-FAK-02: the sheet's referencesOf output in document order, keyed by shared case name.
// Keep the shared file intact until both repositories ship the extended examples.
const additional = JSON.parse(
  readFileSync(new URL("./citation-examples-harvard-iso690.json", import.meta.url), "utf8"),
) as Readonly<Record<string, Readonly<Record<AdditionalStyle, PrintedReferences>>>>;
const words = merlinHr.exportLabels.citations;

const documentOf = (name: string) =>
  structuredClone(examples.cases.find((item) => item.name === name)!.document);

describe("shared citation examples (DAN-1678)", () => {
  it.each(Object.entries(SHARED))("%s is the file of the web, byte for byte", (file, expected) => {
    expect(sha256(file)).toBe(expected);
  });

  it("has exactly one supplement per shared case and only the two new styles", () => {
    expect(Object.keys(additional).sort()).toEqual(examples.cases.map(({ name }) => name).sort());
    for (const styles of Object.values(additional)) {
      expect(Object.keys(styles).sort()).toEqual(["harvard", "iso690"]);
    }
  });

  describe.each(examples.cases)("$name", ({ name, document, expected }) => {
    const allStyles = { ...expected, ...additional[name]! };
    it("is a valid document", () => {
      expect(validateVersionedDocument(document).ok).toBe(true);
    });
    it.each(PRINTED_STYLE_IDS)("%s", (style) => {
      const before = JSON.stringify(document);
      expect(printedReferences(document, style, words)).toEqual(allStyles[style]);
      expect(JSON.stringify(document)).toBe(before);
    });
  });
});

describe("a source the style cannot format", () => {
  const broken = () => {
    const document = documentOf("izvor nije u popisu");
    Object.assign(document.sources[0]!, { place: " " });
    return document;
  };

  it.each(PRINTED_STYLE_IDS)("%s: keeps every place marked and lists nothing", (style) => {
    const { citations, entries } = printedReferences(broken(), style, words);
    const footnote = style === "fusnote";
    const text = footnote ? words.missingSourceNote : words.missingSource;
    expect(citations).toEqual([0, 1, 2].map(() => ({ text, footnote })));
    expect(entries).toEqual([]);
  });

  it("takes no number: the next source is the first", () => {
    const document = documentOf("sve vrste izvora i ponovljen navod");
    Object.assign(document.sources[1]!, { journal: "" });
    const { citations, entries } = printedReferences(document, "ieee", words);
    expect(citations.map(({ text }) => text)).toEqual([
      words.missingSource,
      "[1]",
      "[1, str. 5]",
      "[2]",
      "[3]",
      words.missingSource,
    ]);
    expect(entries).toHaveLength(3);
  });
});

describe("notes in the footnote system", () => {
  it("a note of the student between two citations ends the run of Ibid.", () => {
    const { citations } = printedReferences(documentOf("navod unutar fusnote"), "fusnote", words);
    expect(citations.at(-1)).toEqual({ text: "Çelik, nav. dj.", footnote: true });
  });

  it("a citation inside a note is text of that note, never Ibid. and without a period", () => {
    const { citations } = printedReferences(documentOf("navod unutar fusnote"), "fusnote", words);
    expect(citations[0]!.footnote).toBe(false);
    expect(citations[0]!.text).toMatch(/, str\. 12$/);
  });

  // The sheet has no citations inside notes, so this case is not among the shared examples (DAN-1685).
  it("counts a work that only a note cites when it decides on the title", () => {
    const document = documentOf("navod unutar fusnote");
    const [knjiga, clanak] = document.sources;
    Object.assign(knjiga!, { authors: clanak!.authors });
    const paragraph = document.nodes[0] as { children: { type: string; sourceId?: string }[] };
    paragraph.children = paragraph.children.filter((child) => child.sourceId !== clanak!.id);
    const { citations } = printedReferences(document, "fusnote", words);
    expect(citations.at(-1)!.text).toBe("Łukasz i Žarić, Ogledna knjiga, nav. dj.");
  });
});
