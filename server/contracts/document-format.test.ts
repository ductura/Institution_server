// ED-OGL-POPISI-SRV: the constants of document v5 that @ductura/contracts
// publishes as document/format-v5.json, read strictly.
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { CONTRACTS as MANIFEST_CONTRACTS } from "../../scripts/release/index.ts";
import { DOCUMENT_FORMAT_V5, readDocumentFormatV5 } from "./routes/index.ts";

const FILE = new URL("./routes/document-format-v5.json", import.meta.url);
const raw = (): Record<string, unknown> =>
  JSON.parse(readFileSync(FILE, "utf8")) as Record<string, unknown>;

describe("document/format-v5.json", () => {
  it("is the version, the step format and the constants of v5", () => {
    expect(DOCUMENT_FORMAT_V5).toEqual({
      schemaVersion: 5,
      stepFormat: "ductus-edit-steps-v5",
      paragraphAlignments: ["left", "center", "right", "justify"],
      maxParagraphIndent: 5,
      listLevels: 9,
      orderedListStyles: [
        "decimalDot",
        "decimalParen",
        "lowerLetterParen",
        "upperLetterDot",
        "lowerRomanDot",
        "upperRomanDot",
      ],
      bulletListStyles: ["disc", "circle", "square", "dash"],
      maxListStart: 32767,
      maxImageAltCodePoints: 500,
      columnWidthUnit: 100,
      minColumnWidth: 10,
      minTableWidthPercent: 20,
      minTableColumnPercent: 5,
      tableAlignments: ["center", "right"],
      maxRowHeightPt: 400,
      columnAlignments: ["left", "center", "right"],
      cellVerticalAlignments: ["top", "center", "bottom"],
      chartKinds: ["bar", "line"],
      sourceRequired: ["id", "type", "title"],
      sourceOptional: ["accessed", "doi", "edition", "isbn", "pages", "series", "translator"],
      sourceTypeFields: {
        book: { complete: ["authors", "year", "title", "place", "publisher"], other: [] },
        article: { complete: ["authors", "year", "title", "journal"], other: ["volume", "issue"] },
        chapter: {
          complete: ["authors", "year", "title", "editors", "bookTitle", "place", "publisher"],
          other: [],
        },
        web: { complete: ["authors", "year", "title", "url", "accessed"], other: [] },
      },
      maxSourceEditionCodePoints: 100,
      maxSourceSeriesCodePoints: 300,
      maxSourceDoiLength: 300,
      maxSourceTranslators: 20,
      citationAddedFields: ["also", "locatorKind", "prefix", "suffix", "suppressAuthor"],
      citationLocatorKinds: ["page", "chapter", "article", "paragraph", "point"],
      maxCitationAffixCodePoints: 200,
      maxCitationAlso: 19,
      markOrder: [
        "bold",
        "italic",
        "underline",
        "strike",
        "sup",
        "sub",
        "highlight",
        "lang",
        "link",
        "paste",
        "imported",
      ],
    });
    expect(readDocumentFormatV5(raw())).toEqual(DOCUMENT_FORMAT_V5);
    expect(Object.isFrozen(DOCUMENT_FORMAT_V5)).toBe(true);
    expect(Object.isFrozen(DOCUMENT_FORMAT_V5.markOrder)).toBe(true);
  });

  it.each<[string, (data: Record<string, unknown>) => void]>([
    ["a stray key", (d) => (d.extra = 1)],
    ["a missing key", (d) => delete d.listLevels],
    ["another format", (d) => (d.format = "ductura-document-format-v4")],
    ["another schema version", (d) => (d.schemaVersion = 4)],
    ["the version as text", (d) => (d.schemaVersion = "5")],
    ["another step format", (d) => (d.stepFormat = "ductus-edit-steps-v4")],
    ["an alignment twice", (d) => (d.paragraphAlignments = ["left", "left"])],
    ["no alignment", (d) => (d.paragraphAlignments = [])],
    ["an alignment that is not a word", (d) => (d.paragraphAlignments = ["Left"])],
    ["alignments that are not a list", (d) => (d.paragraphAlignments = "left")],
    ["a negative indent", (d) => (d.maxParagraphIndent = -1)],
    ["an indent that is not whole", (d) => (d.maxParagraphIndent = 1.5)],
    ["no list level", (d) => (d.listLevels = 0)],
    ["list levels as text", (d) => (d.listLevels = "9")],
    ["no alt length", (d) => (d.maxImageAltCodePoints = 0)],
    ["a missing alt length", (d) => delete d.maxImageAltCodePoints],
    ["a column width unit that is not whole", (d) => (d.columnWidthUnit = 0.5)],
    ["no least column width", (d) => (d.minColumnWidth = 0)],
    ["a chart kind twice", (d) => (d.chartKinds = ["bar", "bar"])],
    ["a source field twice", (d) => (d.sourceOptional = ["doi", "doi"])],
    ["a source field that is not a name", (d) => (d.sourceRequired = ["book-title"])],
    ["source types that are not an object", (d) => (d.sourceTypeFields = null)],
    ["no source type", (d) => (d.sourceTypeFields = {})],
    ["a source type that is not an object", (d) => (d.sourceTypeFields = { book: 1 })],
    ["a source type with a stray key", (d) => (d.sourceTypeFields = { book: { complete: [] } })],
    ["a locator kind twice", (d) => (d.citationLocatorKinds = ["page", "page"])],
    ["a citation field that is not a name", (d) => (d.citationAddedFields = ["Prefix"])],
    ["no other cited source", (d) => (d.maxCitationAlso = 0)],
    ["no DOI length", (d) => (d.maxSourceDoiLength = 0)],
    ["a mark twice", (d) => (d.markOrder = ["bold", "bold"])],
    ["a mark that is not text", (d) => (d.markOrder = ["bold", 1])],
  ])("refuses %s", (_name, edit) => {
    const data = raw();
    edit(data);
    expect(() => readDocumentFormatV5(data)).toThrow(/^document-format-v5\.json: /u);
  });

  it("refuses what is not an object", () => {
    for (const value of [null, [], "x", 1]) {
      expect(() => readDocumentFormatV5(value)).toThrow(/^document-format-v5\.json: /u);
    }
  });

  it("is published with @ductura/contracts", () => {
    expect(MANIFEST_CONTRACTS.dataExports["./document/format-v5.json"]).toBe(
      "./document/format-v5.json",
    );
    expect(MANIFEST_CONTRACTS.data["document/format-v5.json"]).toBe(
      "server/contracts/routes/document-format-v5.json",
    );
    expect(MANIFEST_CONTRACTS.files).toContain("document/format-v5.json");
  });
});
