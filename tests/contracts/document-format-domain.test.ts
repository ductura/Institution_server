// ED-OGL-POPISI-SRV: the constants of document v5 that @ductura/contracts
// publishes (document/format-v5.json) are the domain's own. A cross-area test,
// as tests/contracts/evidence-domain.test.ts: server/contracts and
// server/domain may not import each other (docs/server-map.md §2).
import { describe, expect, it } from "vitest";

import { DOCUMENT_FORMAT_V5 } from "../../server/contracts/index.ts";
import {
  BORDER_SIDES,
  BORDER_STYLES,
  BORDER_WIDTH_BOUNDS,
  CHART_KINDS,
  CITATION_ADDED_FIELDS_V5,
  CITATION_LOCATOR_KINDS,
  CITATION_PURPOSES,
  COLUMN_WIDTH_UNIT,
  CROSS_REFERENCE_FORMS,
  DOCUMENT_COLORS,
  DOCUMENT_COLOR_HEX,
  DOCUMENT_SCHEMA_VERSION_V5,
  EDIT_STEP_FORMAT_V5,
  GUTTER_BOUNDS,
  FIELD_BLOCKS,
  FIELD_KINDS,
  HARD_BREAK_BLOCKS,
  LAYOUT_BLOCKS,
  LAYOUT_BOUNDS,
  LAYOUT_FLAGS,
  LETTER_SPACING_BOUNDS,
  MAX_RUNNING_PARTS,
  MAX_RUNNING_TEXT_CODE_POINTS,
  PAGE_NUMBER_FORMATS,
  PAGE_NUMBER_START_BOUNDS,
  PAGE_ORIENTATIONS,
  PARAGRAPH_DEFINITIONS,
  RUNNING_FIELDS,
  RUNNING_PAGES,
  RUNNING_SLOTS,
  LIST_LEVELS,
  MARK_V5_ORDER,
  MAX_CITATION_AFFIX_CODE_POINTS,
  MAX_CITATION_ALSO,
  MAX_IMAGE_ALT_CODE_POINTS,
  MAX_PARAGRAPH_INDENT,
  BULLET_LIST_STYLES,
  CELL_VERTICAL_ALIGNS,
  COLUMN_ALIGNS,
  MAX_LIST_START,
  MAX_ROW_HEIGHT_PT,
  MAX_PARAGRAPH_STYLES,
  MAX_TAB_STOPS,
  TAB_STOP_ALIGNMENTS,
  TAB_STOP_LEADERS,
  TAB_STOP_POSITION_BOUNDS,
  MAX_PARAGRAPH_STYLE_NAME_CODE_POINTS,
  ORDERED_LIST_STYLES,
  PARAGRAPH_STYLE_MARKS,
  MIN_COLUMN_WIDTH,
  MAX_FORMULA_MACROS,
  MAX_MUSIC_CAPTION_CODE_POINTS,
  MAX_MUSIC_SOURCE_CODE_POINTS,
  MUSIC_NOTATIONS,
  MAX_FORMULA_MACRO_ARGS,
  MAX_FORMULA_MACRO_BODY_CODE_POINTS,
  MAX_FORMULA_MACRO_NAME_LETTERS,
  MAX_TABLE_NOTE_CODE_POINTS,
  REFUSED_MACRO_COMMANDS,
  MIN_TABLE_COLUMN_PERCENT,
  MIN_TABLE_WIDTH_PERCENT,
  TABLE_ALIGNS,
  TABLE_LINE_STYLES,
  TABLE_VERTICAL_ALIGNS,
  UNDERLINE_STYLES,
  PARAGRAPH_ALIGNMENTS,
  MAX_SOURCE_DOI_LENGTH,
  MAX_SOURCE_EDITORS,
  SOURCE_COMMON_OPTIONAL_V5,
  SOURCE_REQUIRED_V5,
  SOURCE_TEXT_FIELD_MAX_V5,
  SOURCE_TYPES_NOT_WRITTEN,
  SOURCE_TYPES_V5,
  SOURCE_TYPES_WITHOUT_STYLE_RULE,
  THESIS_KINDS,
  missingSourceFields,
  validateDocumentV5,
} from "../../server/domain/index.ts";

describe("document/format-v5.json and the domain", () => {
  it("holds the domain's version, step format and constants", () => {
    expect(DOCUMENT_FORMAT_V5.schemaVersion).toBe(DOCUMENT_SCHEMA_VERSION_V5);
    expect(DOCUMENT_FORMAT_V5.stepFormat).toBe(EDIT_STEP_FORMAT_V5);
    expect(DOCUMENT_FORMAT_V5.paragraphAlignments).toEqual(PARAGRAPH_ALIGNMENTS);
    expect(DOCUMENT_FORMAT_V5.maxParagraphIndent).toBe(MAX_PARAGRAPH_INDENT);
    expect(DOCUMENT_FORMAT_V5.listLevels).toBe(LIST_LEVELS);
    expect(DOCUMENT_FORMAT_V5.orderedListStyles).toEqual(ORDERED_LIST_STYLES);
    expect(DOCUMENT_FORMAT_V5.bulletListStyles).toEqual(BULLET_LIST_STYLES);
    expect(DOCUMENT_FORMAT_V5.maxListStart).toBe(MAX_LIST_START);
    expect(DOCUMENT_FORMAT_V5.maxImageAltCodePoints).toBe(MAX_IMAGE_ALT_CODE_POINTS);
    expect(DOCUMENT_FORMAT_V5.columnWidthUnit).toBe(COLUMN_WIDTH_UNIT);
    expect(DOCUMENT_FORMAT_V5.minColumnWidth).toBe(MIN_COLUMN_WIDTH);
    expect(DOCUMENT_FORMAT_V5.minTableWidthPercent).toBe(MIN_TABLE_WIDTH_PERCENT);
    expect(DOCUMENT_FORMAT_V5.minTableColumnPercent).toBe(MIN_TABLE_COLUMN_PERCENT);
    expect(DOCUMENT_FORMAT_V5.tableAlignments).toEqual(TABLE_ALIGNS);
    expect(DOCUMENT_FORMAT_V5.maxRowHeightPt).toBe(MAX_ROW_HEIGHT_PT);
    expect(DOCUMENT_FORMAT_V5.maxParagraphStyles).toBe(MAX_PARAGRAPH_STYLES);
    expect(DOCUMENT_FORMAT_V5.maxParagraphStyleNameCodePoints).toBe(
      MAX_PARAGRAPH_STYLE_NAME_CODE_POINTS,
    );
    expect(DOCUMENT_FORMAT_V5.paragraphStyleMarks).toEqual(PARAGRAPH_STYLE_MARKS);
    expect(DOCUMENT_FORMAT_V5.tableLineStyles).toEqual(TABLE_LINE_STYLES);
    expect(DOCUMENT_FORMAT_V5.maxTableNoteCodePoints).toBe(MAX_TABLE_NOTE_CODE_POINTS);
    expect(DOCUMENT_FORMAT_V5.maxFormulaMacros).toBe(MAX_FORMULA_MACROS);
    expect(DOCUMENT_FORMAT_V5.maxFormulaMacroNameLetters).toBe(MAX_FORMULA_MACRO_NAME_LETTERS);
    expect(DOCUMENT_FORMAT_V5.maxFormulaMacroArgs).toBe(MAX_FORMULA_MACRO_ARGS);
    expect(DOCUMENT_FORMAT_V5.maxFormulaMacroBodyCodePoints).toBe(
      MAX_FORMULA_MACRO_BODY_CODE_POINTS,
    );
    expect(DOCUMENT_FORMAT_V5.musicNotations).toEqual(MUSIC_NOTATIONS);
    expect(DOCUMENT_FORMAT_V5.maxMusicSourceCodePoints).toBe(MAX_MUSIC_SOURCE_CODE_POINTS);
    expect(DOCUMENT_FORMAT_V5.maxMusicCaptionCodePoints).toBe(MAX_MUSIC_CAPTION_CODE_POINTS);
    expect(DOCUMENT_FORMAT_V5.refusedMacroCommands).toEqual(REFUSED_MACRO_COMMANDS);
    expect(DOCUMENT_FORMAT_V5.columnAlignments).toEqual(COLUMN_ALIGNS);
    expect(DOCUMENT_FORMAT_V5.cellVerticalAlignments).toEqual(CELL_VERTICAL_ALIGNS);
    // The whole table takes any but the first, which is what absence means.
    expect(DOCUMENT_FORMAT_V5.cellVerticalAlignments.slice(1)).toEqual(TABLE_VERTICAL_ALIGNS);
    expect(DOCUMENT_FORMAT_V5.chartKinds).toEqual(CHART_KINDS);
    expect(DOCUMENT_FORMAT_V5.crossReferenceForms).toEqual(CROSS_REFERENCE_FORMS);
    expect(DOCUMENT_FORMAT_V5.markOrder).toEqual(MARK_V5_ORDER);
  });

  it("holds what a citation adds, and the validator takes exactly that (§2.13)", () => {
    const format = DOCUMENT_FORMAT_V5;
    expect(format.citationAddedFields).toEqual(CITATION_ADDED_FIELDS_V5);
    expect(format.citationLocatorKinds).toEqual(CITATION_LOCATOR_KINDS);
    expect(format.citationPurposes).toEqual(CITATION_PURPOSES);
    expect(format.maxCitationAffixCodePoints).toBe(MAX_CITATION_AFFIX_CODE_POINTS);
    expect(format.maxCitationAlso).toBe(MAX_CITATION_ALSO);
    const sourceId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    const citing = (fields: object) =>
      validateDocumentV5({
        schemaVersion: 5,
        sources: [],
        nodes: [
          {
            type: "paragraph",
            id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1",
            children: [{ type: "citation", sourceId, locator: "7", ...fields }],
          },
        ],
      }).ok;
    for (const locatorKind of format.citationLocatorKinds)
      expect(citing({ locatorKind }), locatorKind).toBe(true);
    for (const purpose of format.citationPurposes) expect(citing({ purpose }), purpose).toBe(true);
    for (const field of ["prefix", "suffix"]) {
      expect(citing({ [field]: "č".repeat(format.maxCitationAffixCodePoints) })).toBe(true);
      expect(citing({ [field]: "č".repeat(format.maxCitationAffixCodePoints + 1) })).toBe(false);
    }
    const others = (length: number) => Array.from({ length }, () => ({ sourceId }));
    expect(citing({ also: others(format.maxCitationAlso) })).toBe(true);
    expect(citing({ also: others(format.maxCitationAlso + 1) })).toBe(false);
  });

  it("holds the domain's source fields, and the validator takes exactly those (§2.12)", () => {
    const format = DOCUMENT_FORMAT_V5;
    expect(format.sourceRequired).toEqual(SOURCE_REQUIRED_V5);
    expect(format.sourceOptional).toEqual(SOURCE_COMMON_OPTIONAL_V5);
    expect(format.maxSourceEditionCodePoints).toBe(SOURCE_TEXT_FIELD_MAX_V5.edition);
    expect(format.maxSourceSeriesCodePoints).toBe(SOURCE_TEXT_FIELD_MAX_V5.series);
    expect(format.maxSourceDoiLength).toBe(MAX_SOURCE_DOI_LENGTH);
    expect(format.maxSourceTranslators).toBe(MAX_SOURCE_EDITORS);
    expect(Object.keys(format.sourceTypeFields)).toEqual([...SOURCE_TYPES_V5]);
    expect(format.sourceTypesNotWritten).toEqual(SOURCE_TYPES_NOT_WRITTEN);
    expect(format.sourceTypesWithoutStyleRule).toEqual(SOURCE_TYPES_WITHOUT_STYLE_RULE);
    expect(format.thesisKinds).toEqual(THESIS_KINDS);
    expect(format.sourceTextMaxCodePoints).toEqual(SOURCE_TEXT_FIELD_MAX_V5);
    expect(format.maxSourceInterviewers).toBe(MAX_SOURCE_EDITORS);

    const person = [{ kind: "person", family: "Autor", given: "Ana" }];
    const values: Record<string, unknown> = {
      authors: person,
      year: 2020,
      editors: person,
      translator: person,
      url: "https://primjer.invalid/a",
      archiveUrl: "https://arhiva.invalid/2026/https://primjer.invalid/a",
      accessed: "2026-01-02",
      doi: "10.1234/primjer",
      isbn: "9780000000002",
      thesisKind: format.thesisKinds[0],
      celex: "32000R0001",
      eli: "/eli/primjer/2020/1",
      ecli: "ECLI:HR:SUD:2020:1",
      decisionDate: "2020-02-29",
      interviewDate: "2020-02-29",
      interviewer: person,
    };
    const every = new Set(
      Object.values(format.sourceTypeFields).flatMap(({ complete, other }) => [
        ...complete,
        ...other,
        ...format.sourceOptional,
      ]),
    );
    for (const type of SOURCE_TYPES_V5) {
      const own = format.sourceTypeFields[type]!;
      const least = { id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", type, title: "Naslov" };
      expect(missingSourceFields(least)).toEqual(own.complete.filter((name) => name !== "title"));
      for (const name of every) {
        const known = [...own.complete, ...own.other, ...format.sourceOptional].includes(name);
        const source = { ...least, [name]: values[name] ?? "Podatak" };
        const node = { type: "pageBreak", id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1" };
        const read = validateDocumentV5({ schemaVersion: 5, sources: [source], nodes: [node] });
        expect(read.ok, `${type}.${name}`).toBe(known);
      }
    }
  });

  it("holds the definition and the section, and the validator takes exactly those (§2.21, §2.22)", () => {
    const format = DOCUMENT_FORMAT_V5;
    expect(format.paragraphDefinitions).toEqual(PARAGRAPH_DEFINITIONS);
    expect(format.sectionPages).toEqual(RUNNING_PAGES);
    expect(format.sectionSlots).toEqual(RUNNING_SLOTS);
    expect(format.sectionFields).toEqual(RUNNING_FIELDS);
    expect(format.maxSectionParts).toBe(MAX_RUNNING_PARTS);
    expect(format.maxSectionTextCodePoints).toBe(MAX_RUNNING_TEXT_CODE_POINTS);
    expect(format.pageNumberFormats).toEqual(PAGE_NUMBER_FORMATS);
    expect(format.pageNumberStart).toEqual(PAGE_NUMBER_START_BOUNDS);
    expect(format.pageOrientations).toEqual(PAGE_ORIENTATIONS);
    expect(format.gutterTwips).toEqual(GUTTER_BOUNDS);

    const takes = (node: object) =>
      validateDocumentV5({
        schemaVersion: 5,
        sources: [],
        nodes: [{ id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1", children: [], ...node }],
      }).ok;
    const section = (value: object) => takes({ type: "heading", level: 1, section: value });
    for (const definition of format.paragraphDefinitions) {
      expect(takes({ type: "paragraph", definition })).toBe(true);
    }
    const parts = format.sectionFields.map((type) => ({ type }));
    for (const page of format.sectionPages) {
      for (const slot of format.sectionSlots) {
        const pages = { [page]: { [slot]: parts } };
        expect(section({ headers: pages, footers: pages }), `${page} ${slot}`).toBe(true);
      }
    }
    const header = (own: object[]) => section({ headers: { default: { left: own } } });
    const many = (n: number) => Array.from({ length: n }, () => ({ type: "chapter" }));
    expect([0, 1].map((over) => header(many(format.maxSectionParts + over)))).toEqual([
      true,
      false,
    ]);
    const long = (n: number) => header([{ type: "text", text: "č".repeat(n) }]);
    expect([0, 1].map((over) => long(format.maxSectionTextCodePoints + over))).toEqual([
      true,
      false,
    ]);
    for (const own of format.pageNumberFormats) {
      expect(section({ pageNumbering: { format: own } }), own).toBe(true);
    }
    for (const orientation of format.pageOrientations) {
      expect(section({ orientation }), orientation).toBe(true);
    }
    const edges = ({ min, max }: { min: number; max: number }, take: (n: number) => boolean) =>
      [min - 1, min, max, max + 1].map(take);
    const inside = [false, true, true, false];
    expect(edges(format.gutterTwips, (gutter) => section({ gutter }))).toEqual(inside);
    expect(
      edges(format.pageNumberStart, (start) =>
        section({ pageNumbering: { format: "decimal", start } }),
      ),
    ).toEqual(inside);
  });

  it("holds the colours, marks and layout, and the validator takes exactly those (§2.18, §3)", () => {
    const format = DOCUMENT_FORMAT_V5;
    expect(Object.keys(format.colors)).toEqual([...DOCUMENT_COLORS]);
    expect(format.colors).toEqual(DOCUMENT_COLOR_HEX);
    expect(format.underlineStyles).toEqual(UNDERLINE_STYLES);
    expect(format.letterSpacingTwips).toEqual(LETTER_SPACING_BOUNDS);
    expect(format.layoutBlocks).toEqual(LAYOUT_BLOCKS);
    expect(format.layoutNumbers).toEqual(LAYOUT_BOUNDS);
    expect(format.layoutFlags).toEqual(LAYOUT_FLAGS);
    expect(format.borderSides).toEqual(BORDER_SIDES);
    expect(format.borderStyles).toEqual(BORDER_STYLES);
    expect(format.borderWidthEighths).toEqual(BORDER_WIDTH_BOUNDS);
    expect(format.tabStopAlignments).toEqual(TAB_STOP_ALIGNMENTS);
    expect(format.tabStopLeaders).toEqual(TAB_STOP_LEADERS);
    expect(format.tabStopPositionTwips).toEqual(TAB_STOP_POSITION_BOUNDS);
    expect(format.maxTabStops).toBe(MAX_TAB_STOPS);

    const takes = (type: string, layout: object | null, marks: unknown[] = []) =>
      validateDocumentV5({
        schemaVersion: 5,
        sources: [],
        nodes: [
          {
            type,
            id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1",
            ...(type === "heading" ? { level: 1 } : {}),
            ...(layout && { layout }),
            children: [{ type: "text", text: "Primjer", marks }],
          },
        ],
      }).ok;
    expect(format.hardBreakBlocks).toEqual(HARD_BREAK_BLOCKS);
    expect(format.fieldBlocks).toEqual(FIELD_BLOCKS);
    expect(format.fieldKinds).toEqual(FIELD_KINDS);
    for (const type of [...format.hardBreakBlocks, "codeBlock"]) {
      const { ok } = validateDocumentV5({
        schemaVersion: 5,
        sources: [],
        nodes: [
          {
            type,
            id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1",
            ...(type === "heading" ? { level: 1 } : {}),
            children: [{ type: "hardBreak" }],
          },
        ],
      });
      expect(ok, type).toBe(format.hardBreakBlocks.includes(type));
    }
    const border = { sides: format.borderSides, style: format.borderStyles[0], width: 4 };
    for (const type of [...format.layoutBlocks, "codeBlock"]) {
      const known = format.layoutBlocks.includes(type);
      expect(takes(type, { shading: "red" }), type).toBe(known);
    }
    for (const [key, { min, max }] of Object.entries(format.layoutNumbers)) {
      for (const [value, ok] of [
        [min - 1, false],
        [min, true],
        [max, true],
        [max + 1, false],
      ] as const) {
        expect(takes("paragraph", { [key]: value }), `${key} ${value}`).toBe(ok);
      }
    }
    for (const flag of format.layoutFlags) {
      expect(takes("paragraph", { [flag]: true }), flag).toBe(true);
    }
    for (const style of format.borderStyles) {
      expect(takes("paragraph", { border: { ...border, style } }), style).toBe(true);
    }
    const width = format.borderWidthEighths;
    expect(takes("paragraph", { border: { ...border, width: width.max } })).toBe(true);
    expect(takes("paragraph", { border: { ...border, width: width.max + 1 } })).toBe(false);
    const stop = { position: format.tabStopPositionTwips.max, align: format.tabStopAlignments[0] };
    const stops = (...tabStops: object[]) => takes("paragraph", { tabStops });
    for (const align of format.tabStopAlignments)
      expect(stops({ ...stop, align }), align).toBe(true);
    for (const leader of format.tabStopLeaders) {
      expect(stops({ ...stop, leader }), leader).toBe(true);
    }
    const { min: left, max: right } = format.tabStopPositionTwips;
    expect(
      [left - 1, left, right, right + 1].map((position) => stops({ ...stop, position })),
    ).toEqual([false, true, true, false]);
    const row = Array.from({ length: format.maxTabStops + 1 }, (_, i) => ({
      ...stop,
      position: i + 1,
    }));
    expect([stops(...row.slice(1)), stops(...row)]).toEqual([true, false]);
    for (const color of Object.keys(format.colors)) {
      expect(takes("paragraph", { shading: color }, [{ type: "textColor", color }])).toBe(true);
    }
    for (const style of format.underlineStyles) {
      expect(takes("quote", null, [{ type: "underlineStyle", style, color: "red" }])).toBe(true);
    }
    const spaced = (twips: number) => takes("quote", null, [{ type: "letterSpacing", twips }]);
    const { min, max } = format.letterSpacingTwips;
    expect([min - 1, min, 0, max, max + 1].map(spaced)).toEqual([false, true, false, true, false]);
  });

  it("describes what the validator accepts at each bound", () => {
    const doc = (nodes: unknown[], marks: unknown[] = []) => ({
      schemaVersion: DOCUMENT_FORMAT_V5.schemaVersion,
      sources: [],
      nodes: [
        ...nodes,
        {
          type: "paragraph",
          id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa0",
          children: [{ type: "text", text: "Primjer", marks }],
        },
      ],
    });
    const paragraph = (fields: object) => ({
      type: "paragraph",
      id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1",
      children: [],
      ...fields,
    });
    for (const align of DOCUMENT_FORMAT_V5.paragraphAlignments) {
      expect(validateDocumentV5(doc([paragraph({ align })])).ok, align).toBe(true);
    }
    const max = DOCUMENT_FORMAT_V5.maxParagraphIndent;
    expect(validateDocumentV5(doc([paragraph({ indent: max })])).ok).toBe(true);
    expect(validateDocumentV5(doc([paragraph({ indent: max + 1 })])).ok).toBe(false);
    const item = (level: number) => ({
      type: "bulletItem",
      id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2",
      level,
      children: [],
    });
    expect(validateDocumentV5(doc([item(DOCUMENT_FORMAT_V5.listLevels - 1)])).ok).toBe(true);
    expect(validateDocumentV5(doc([item(DOCUMENT_FORMAT_V5.listLevels)])).ok).toBe(false);
    const id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3";
    const image = (fields: object) =>
      validateDocumentV5(
        doc([{ type: "image", id, widthPercent: 60, align: "left", landscape: false, ...fields }]),
      ).ok;
    const longest = DOCUMENT_FORMAT_V5.maxImageAltCodePoints;
    expect(image({ alt: "a".repeat(longest) })).toBe(true);
    expect(image({ alt: "a".repeat(longest + 1) })).toBe(false);
    for (const kind of DOCUMENT_FORMAT_V5.chartKinds) {
      const chartSource = { kind, tableId: id, tableSha256: "0".repeat(64) };
      expect(image({ chartSource }), kind).toBe(true);
    }
    const widths = (narrow: number) => {
      const columnWidths = [narrow, 2 * DOCUMENT_FORMAT_V5.columnWidthUnit - narrow];
      const flags = { header: false, stripes: false, landscape: false };
      return validateDocumentV5(
        doc([{ type: "table", id, rows: [["a", "b"]], ...flags, columnWidths }]),
      ).ok;
    };
    expect(widths(DOCUMENT_FORMAT_V5.minColumnWidth)).toBe(true);
    expect(widths(DOCUMENT_FORMAT_V5.minColumnWidth - 1)).toBe(false);
    const withAttributes = [
      "underlineStyle",
      "textColor",
      "letterSpacing",
      "highlight",
      "indexTerm",
    ];
    const plain = DOCUMENT_FORMAT_V5.markOrder.filter(
      (mark) => !["sub", "lang", "link", "paste", ...withAttributes].includes(mark),
    );
    expect(validateDocumentV5(doc([], plain)).ok).toBe(true);
    expect(validateDocumentV5(doc([], [{ type: "indexTerm" }])).ok).toBe(true);
  });
});
