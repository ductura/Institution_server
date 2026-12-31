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
        "lowerRomanParens",
        "decimalMultilevel",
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
      chartKinds: ["bar", "line", "scatter", "pie"],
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
        thesis: {
          complete: ["authors", "year", "title", "institution"],
          other: ["place", "thesisKind", "url"],
        },
        legislation: {
          complete: ["title", "gazette"],
          other: ["authors", "year", "gazetteIssue", "celex", "eli", "url"],
        },
        caseLaw: {
          complete: ["title", "court", "caseNumber", "decisionDate"],
          other: ["authors", "year", "ecli", "url"],
        },
        archival: {
          complete: ["title"],
          other: ["authors", "year", "archive", "collection", "signature", "url"],
        },
        standard: {
          complete: ["title"],
          other: ["authors", "year", "standardNumber", "publisher", "url"],
        },
        patent: {
          complete: ["title"],
          other: ["authors", "year", "patentNumber", "office", "url"],
        },
        dataset: {
          complete: ["title"],
          other: ["authors", "year", "repository", "version", "url"],
        },
        software: {
          complete: ["title"],
          other: ["authors", "year", "publisher", "version", "url"],
        },
        interview: {
          complete: ["title"],
          other: ["authors", "year", "interviewer", "interviewDate", "url"],
        },
        artwork: { complete: ["title"], other: ["authors", "year", "medium", "holder", "url"] },
        audiovisual: {
          complete: ["title"],
          other: ["authors", "year", "medium", "publisher", "duration", "url"],
        },
      },
      sourceTypesNotWritten: [
        "thesis",
        "legislation",
        "caseLaw",
        "archival",
        "standard",
        "patent",
        "dataset",
        "software",
        "interview",
        "artwork",
        "audiovisual",
      ],
      sourceTypesWithoutStyleRule: [
        "thesis",
        "legislation",
        "caseLaw",
        "archival",
        "standard",
        "patent",
        "dataset",
        "software",
        "interview",
        "artwork",
        "audiovisual",
      ],
      thesisKinds: ["undergraduate", "graduate", "specialist", "doctoral"],
      sourceTextMaxCodePoints: {
        title: 1000,
        bookTitle: 1000,
        journal: 500,
        name: 300,
        publisher: 300,
        family: 200,
        given: 200,
        place: 200,
        acronym: 50,
        volume: 50,
        issue: 50,
        pages: 50,
        edition: 100,
        series: 300,
        institution: 300,
        gazette: 300,
        gazetteIssue: 100,
        court: 300,
        caseNumber: 100,
        archive: 300,
        collection: 300,
        signature: 100,
        standardNumber: 100,
        patentNumber: 100,
        office: 300,
        repository: 300,
        version: 100,
        medium: 200,
        holder: 300,
        duration: 100,
      },
      maxSourceInterviewers: 20,
      maxSourceEditionCodePoints: 100,
      maxSourceSeriesCodePoints: 300,
      maxSourceDoiLength: 300,
      maxSourceTranslators: 20,
      citationAddedFields: ["also", "locatorKind", "prefix", "purpose", "suffix", "suppressAuthor"],
      citationLocatorKinds: ["page", "chapter", "article", "paragraph", "point"],
      citationPurposes: ["method", "data", "support", "dispute", "background"],
      maxCitationAffixCodePoints: 200,
      maxCitationAlso: 19,
      colors: {
        yellow: { text: "#655c0b", fill: "#fcf6c5" },
        orange: { text: "#854e0f", fill: "#fce2c5" },
        red: { text: "#b31e14", fill: "#fcc9c5" },
        pink: { text: "#ae1354", fill: "#fcc5dc" },
        purple: { text: "#9215bc", fill: "#eec5fc" },
        blue: { text: "#1849dc", fill: "#c5d3fc" },
        lightBlue: { text: "#0e607c", fill: "#c5eefc" },
        teal: { text: "#0b6559", fill: "#c5fcf5" },
        green: { text: "#0c6a23", fill: "#c5fcd3" },
        lime: { text: "#35650b", fill: "#dffcc5" },
        brown: { text: "#7e4f30", fill: "#fcdbc5" },
        gold: { text: "#6e540c", fill: "#fcedc5" },
        grey: { text: "#595959", fill: "#ebebeb" },
      },
      underlineStyles: ["single", "double", "dotted", "dashed", "wavy"],
      letterSpacingTwips: { min: -40, max: 200 },
      layoutBlocks: ["paragraph", "heading", "bulletItem", "orderedItem", "quote"],
      hardBreakBlocks: ["paragraph", "heading", "bulletItem", "orderedItem", "quote"],
      layoutNumbers: {
        lineSpacing: { min: 50, max: 500 },
        spaceBefore: { min: 0, max: 2880 },
        spaceAfter: { min: 0, max: 2880 },
        firstLineIndent: { min: -2835, max: 2835 },
      },
      layoutFlags: ["keepTogether", "keepWithNext", "pageBreakBefore", "widowControl"],
      borderSides: ["top", "right", "bottom", "left"],
      borderStyles: ["single", "double", "dotted", "dashed"],
      borderWidthEighths: { min: 2, max: 48 },
      paragraphDefinitions: ["term", "description"],
      maxParagraphStyles: 50,
      maxParagraphStyleNameCodePoints: 60,
      paragraphStyleMarks: [
        "bold",
        "italic",
        "underline",
        "smallCaps",
        "textColor",
        "letterSpacing",
      ],
      sectionPages: ["default", "first", "even"],
      sectionSlots: ["left", "center", "right"],
      sectionFields: ["chapter", "pageNumber", "pageCount"],
      maxSectionParts: 8,
      maxSectionTextCodePoints: 200,
      pageNumberFormats: ["decimal", "lowerRoman", "upperRoman"],
      pageNumberStart: { min: 1, max: 32_767 },
      pageOrientations: ["portrait", "landscape"],
      gutterTwips: { min: 0, max: 2268 },
      markOrder: [
        "bold",
        "italic",
        "underline",
        "underlineStyle",
        "strike",
        "smallCaps",
        "sup",
        "sub",
        "textColor",
        "letterSpacing",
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
    ["a type not written twice", (d) => (d.sourceTypesNotWritten = ["thesis", "thesis"])],
    ["a type without a rule that is no type", (d) => (d.sourceTypesWithoutStyleRule = ["map"])],
    ["a type not written that is no type", (d) => (d.sourceTypesNotWritten = ["map"])],
    ["no thesis kind", (d) => (d.thesisKinds = [])],
    ["no longest text", (d) => (d.sourceTextMaxCodePoints = {})],
    ["a longest text of nothing", (d) => (d.sourceTextMaxCodePoints = { title: 0 })],
    ["no interviewer", (d) => (d.maxSourceInterviewers = 0)],
    ["a locator kind twice", (d) => (d.citationLocatorKinds = ["page", "page"])],
    ["a citation field that is not a name", (d) => (d.citationAddedFields = ["Prefix"])],
    ["no other cited source", (d) => (d.maxCitationAlso = 0)],
    ["no DOI length", (d) => (d.maxSourceDoiLength = 0)],
    ["no colour", (d) => (d.colors = {})],
    ["a colour without its fill", (d) => (d.colors = { red: { text: "#b31e14" } })],
    ["a colour that is not a code", (d) => (d.colors = { red: { text: "red", fill: "#fcc9c5" } })],
    [
      "a colour name that is not a name",
      (d) => (d.colors = { "light-blue": { text: "#0e607c", fill: "#c5eefc" } }),
    ],
    ["a line twice", (d) => (d.underlineStyles = ["double", "double"])],
    ["bounds the wrong way round", (d) => (d.letterSpacingTwips = { min: 200, max: -40 })],
    ["a bound that is not whole", (d) => (d.borderWidthEighths = { min: 0.5, max: 48 })],
    ["bounds with a stray key", (d) => (d.borderWidthEighths = { min: 2, max: 48, step: 2 })],
    ["no layout number", (d) => (d.layoutNumbers = {})],
    ["a page of a section twice", (d) => (d.sectionPages = ["first", "first"])],
    ["no place in a header", (d) => (d.sectionSlots = [])],
    ["no part in a header", (d) => (d.maxSectionParts = 0)],
    ["a first page number that is not bounds", (d) => (d.pageNumberStart = 1)],
    ["a layout block twice", (d) => (d.layoutBlocks = ["quote", "quote"])],
    ["no style of a paragraph", (d) => (d.maxParagraphStyles = 0)],
    ["a mark of a style twice", (d) => (d.paragraphStyleMarks = ["bold", "bold"])],
    ["a line break block twice", (d) => (d.hardBreakBlocks = ["quote", "quote"])],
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
