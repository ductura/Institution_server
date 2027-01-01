import data from "./document-format-v5.json" with { type: "json" };

/**
 * The constants of document v5 an editor needs (ED-OGL-POPISI-SRV,
 * docs/contracts/document-schema-v5.md): the version, the step format, the
 * paragraph alignments, the deepest paragraph indent, the number of list
 * levels, the bounds of the optional table and image fields (ED-POB-64-SRV),
 * the fields and types of a source (ED-POB-26-SRV, ED-FAK-04-SRV), what a citation adds (ED-POB-29-SRV),
 * the colours, the marks with attributes and the `layout` of a block
 * (ED-POB-113-SRV) and the canonical mark order. The data @ductura/contracts publishes
 * as document/format-v5.json; read strictly here, so a stray key or a value
 * of another shape fails at load. tests/contracts/document-format-domain.test.ts
 * holds every value equal to server/domain/document/schema.ts.
 */
export type DocumentFormatV5 = {
  readonly schemaVersion: 5;
  readonly stepFormat: "ductus-edit-steps-v5";
  readonly paragraphAlignments: readonly string[];
  readonly maxParagraphIndent: number;
  readonly listLevels: number;
  /** `listStyle` of a numbered and of a bullet item, and the largest `start`. */
  readonly orderedListStyles: readonly string[];
  readonly bulletListStyles: readonly string[];
  readonly maxListStart: number;
  /** Longest `alt` of an image, in code points. */
  readonly maxImageAltCodePoints: number;
  readonly maxImageLicenseCodePoints: number;
  /** One column of equal width in `columnWidths`; the widths add up to this times the columns. */
  readonly columnWidthUnit: number;
  readonly minColumnWidth: number;
  /** The look of a table: the least `widthPercent`, and the least share of the text one column then has. */
  readonly minTableWidthPercent: number;
  readonly minTableColumnPercent: number;
  readonly tableAlignments: readonly string[];
  /** The largest of `rowHeights`, in points. */
  readonly maxRowHeightPt: number;
  /** `lineStyle` of a table; without it the table has the lines of every row and column. */
  readonly tableLineStyles: readonly string[];
  /** Longest `note` under a table, in code points. */
  readonly maxTableNoteCodePoints: number;
  readonly columnAlignments: readonly string[];
  /** Where the text of a cell stands; the whole table takes any but the first, which is what absence means. */
  readonly cellVerticalAlignments: readonly string[];
  /** `formulaMacros` of the work: how many, the letters of a name, the arguments, the longest body. */
  readonly maxFormulaMacros: number;
  readonly maxFormulaMacroNameLetters: number;
  readonly maxFormulaMacroArgs: number;
  readonly maxFormulaMacroBodyCodePoints: number;
  /** The commands no macro may call or be named after, without the leading backslash. */
  readonly refusedMacroCommands: readonly string[];
  /** A music block (§2.28): its notations, the longest source and the longest caption. */
  readonly musicNotations: readonly string[];
  readonly maxMusicSourceCodePoints: number;
  readonly maxMusicCaptionCodePoints: number;
  /** The `kind` of an image's `chartSource`. */
  readonly chartKinds: readonly string[];
  readonly imageUsageRights: readonly string[];
  /** The `regression` of a scatter `chartSource` (ED-POB-140). */
  readonly chartRegressions: readonly string[];
  /** `form` of a cross reference; without it the reference is the full name (§2.34). */
  readonly crossReferenceForms: readonly string[];
  /** The fields every source must have; all others may be absent (ED-POB-26-SRV). */
  readonly sourceRequired: readonly string[];
  /** The optional fields of every source, whatever its type. */
  readonly sourceOptional: readonly string[];
  /**
   * Per type: `complete` are the fields a complete source has (one that lacks
   * any is shown as incomplete), `other` its own fields that are never missed.
   */
  readonly sourceTypeFields: Readonly<Record<string, SourceTypeFields>>;
  /**
   * The types the server reads and prints but refuses in a new state of a work
   * (ED-FAK-04-SRV, v5 §2.12.1). An editor does not offer them; the list only
   * shrinks and may be empty.
   */
  readonly sourceTypesNotWritten: readonly string[];
  /** The types printed by no rule of a style: their entry must not be called one by a rule. */
  readonly sourceTypesWithoutStyleRule: readonly string[];
  /** The `thesisKind` of a thesis. */
  readonly thesisKinds: readonly string[];
  /** The longest text of every text field of a source, in code points. */
  readonly sourceTextMaxCodePoints: Readonly<Record<string, number>>;
  readonly maxSourceInterviewers: number;
  readonly maxSourceEditionCodePoints: number;
  readonly maxSourceSeriesCodePoints: number;
  readonly maxSourceDoiLength: number;
  readonly maxSourceTranslators: number;
  /** The optional fields a citation of v5 has beyond v4 (ED-POB-29-SRV). */
  readonly citationAddedFields: readonly string[];
  /** The `locatorKind` of a cited source. */
  readonly citationLocatorKinds: readonly string[];
  /** The `purpose` of a cited source (R-190). */
  readonly citationPurposes: readonly string[];
  /** Longest `prefix` and `suffix` of a cited source, in code points. */
  readonly maxCitationAffixCodePoints: number;
  /** The most sources in `also`, beside the first. */
  readonly maxCitationAlso: number;
  /** The named colours in their order, with the shades of Word, PDF and print. */
  readonly colors: Readonly<Record<string, { readonly text: string; readonly fill: string }>>;
  /** `style` of the mark `underlineStyle`; the first only with a `color`. */
  readonly underlineStyles: readonly string[];
  /** `twips` of the mark `letterSpacing`; 0 is no mark. */
  readonly letterSpacingTwips: Bounds;
  /** The blocks that may hold `layout`, its whole numbers with their bounds, and its true or false. */
  readonly layoutBlocks: readonly string[];
  /** The blocks whose text may hold a `hardBreak` (§2.23). */
  readonly hardBreakBlocks: readonly string[];
  /** The blocks whose text may hold a `field` (§2.32), and the values it may name. */
  readonly fieldBlocks: readonly string[];
  readonly fieldKinds: readonly string[];
  readonly layoutNumbers: Readonly<Record<string, Bounds>>;
  readonly layoutFlags: readonly string[];
  /** `border` of a `layout`: its `sides` in this order, its `style`, its `width` in eighths of a point. */
  readonly borderSides: readonly string[];
  readonly borderStyles: readonly string[];
  readonly borderWidthEighths: Bounds;
  /** `tabStops` of a `layout`: the `align` and `leader` of a stop, its `position` in twips, how many stops. */
  readonly tabStopAlignments: readonly string[];
  readonly tabStopLeaders: readonly string[];
  readonly tabStopPositionTwips: Bounds;
  readonly maxTabStops: number;
  /** `definition` of a paragraph in a list of definitions. */
  readonly paragraphDefinitions: readonly string[];
  /** `paragraphStyles` of the document (§2.24): how many, how long a name is, and the marks a style may give. */
  readonly maxParagraphStyles: number;
  readonly maxParagraphStyleNameCodePoints: number;
  readonly paragraphStyleMarks: readonly string[];
  /**
   * `section` of a heading: the pages and the places of its `headers` and
   * `footers`, what may stand there beside `text`, how many parts one place
   * holds and how long a text is; then its `pageNumbering`, `orientation` and `gutter`.
   */
  readonly sectionPages: readonly string[];
  readonly sectionSlots: readonly string[];
  readonly sectionFields: readonly string[];
  readonly maxSectionParts: number;
  readonly maxSectionTextCodePoints: number;
  readonly pageNumberFormats: readonly string[];
  readonly pageNumberStart: Bounds;
  readonly pageOrientations: readonly string[];
  readonly gutterTwips: Bounds;
  readonly markOrder: readonly string[];
};
type Bounds = { readonly min: number; readonly max: number };
type SourceTypeFields = { readonly complete: readonly string[]; readonly other: readonly string[] };

const KEYS = [
  "borderSides",
  "borderStyles",
  "borderWidthEighths",
  "bulletListStyles",
  "cellVerticalAlignments",
  "chartKinds",
  "chartRegressions",
  "citationAddedFields",
  "citationLocatorKinds",
  "citationPurposes",
  "colors",
  "columnAlignments",
  "columnWidthUnit",
  "crossReferenceForms",
  "fieldBlocks",
  "fieldKinds",
  "format",
  "gutterTwips",
  "hardBreakBlocks",
  "imageUsageRights",
  "layoutBlocks",
  "layoutFlags",
  "layoutNumbers",
  "letterSpacingTwips",
  "listLevels",
  "markOrder",
  "maxCitationAffixCodePoints",
  "maxCitationAlso",
  "maxFormulaMacroArgs",
  "maxFormulaMacroBodyCodePoints",
  "maxFormulaMacroNameLetters",
  "maxFormulaMacros",
  "maxImageAltCodePoints",
  "maxImageLicenseCodePoints",
  "maxListStart",
  "maxMusicCaptionCodePoints",
  "maxMusicSourceCodePoints",
  "maxParagraphIndent",
  "maxParagraphStyleNameCodePoints",
  "maxParagraphStyles",
  "maxRowHeightPt",
  "maxSectionParts",
  "maxSectionTextCodePoints",
  "maxSourceDoiLength",
  "maxSourceEditionCodePoints",
  "maxSourceInterviewers",
  "maxSourceSeriesCodePoints",
  "maxSourceTranslators",
  "maxTabStops",
  "maxTableNoteCodePoints",
  "minColumnWidth",
  "minTableColumnPercent",
  "minTableWidthPercent",
  "musicNotations",
  "orderedListStyles",
  "pageNumberFormats",
  "pageNumberStart",
  "pageOrientations",
  "paragraphAlignments",
  "paragraphDefinitions",
  "paragraphStyleMarks",
  "refusedMacroCommands",
  "schemaVersion",
  "sectionFields",
  "sectionPages",
  "sectionSlots",
  "sourceOptional",
  "sourceRequired",
  "sourceTextMaxCodePoints",
  "sourceTypeFields",
  "sourceTypesNotWritten",
  "sourceTypesWithoutStyleRule",
  "stepFormat",
  "tabStopAlignments",
  "tabStopLeaders",
  "tabStopPositionTwips",
  "tableAlignments",
  "tableLineStyles",
  "thesisKinds",
  "underlineStyles",
].join(",");

export const DOCUMENT_FORMAT_V5: DocumentFormatV5 = readDocumentFormatV5(data);

/** Reads the data strictly; exported for its test. */
export function readDocumentFormatV5(raw: unknown): DocumentFormatV5 {
  const fail = (why: string): never => {
    throw new Error(`document-format-v5.json: ${why}`);
  };
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return fail("not an object");
  if (Object.keys(raw).sort().join(",") !== KEYS) fail("keys");
  const value = raw as Record<string, unknown>;
  if (value.format !== "ductura-document-format-v5") fail("format");
  if (value.schemaVersion !== 5) fail("schemaVersion");
  if (value.stepFormat !== "ductus-edit-steps-v5") fail("stepFormat");
  const words = (key: string): readonly string[] => {
    const list = value[key];
    const ok =
      Array.isArray(list) &&
      list.length > 0 &&
      list.every((word) => typeof word === "string" && /^[a-z]+$/u.test(word)) &&
      new Set(list).size === list.length;
    return ok ? Object.freeze([...(list as string[])]) : fail(key);
  };
  const names = (
    list: unknown,
    key: string,
    form = /^[a-z]+(?:[A-Z][a-z]+)*$/u,
  ): readonly string[] =>
    Array.isArray(list) &&
    list.every((name) => typeof name === "string" && form.test(name)) &&
    new Set(list).size === list.length
      ? Object.freeze([...(list as string[])])
      : fail(key);
  const typeFields = (key: string): Readonly<Record<string, SourceTypeFields>> => {
    const types = value[key];
    if (typeof types !== "object" || types === null || Object.keys(types).length === 0) {
      return fail(key);
    }
    return Object.freeze(
      Object.fromEntries(
        Object.entries(types).map(([type, own]: [string, unknown]) => {
          if (typeof own !== "object" || own === null) return fail(key);
          if (Object.keys(own).sort().join(",") !== "complete,other") fail(key);
          const { complete, other } = own as Record<string, unknown>;
          return [
            type,
            Object.freeze({ complete: names(complete, key), other: names(other, key) }),
          ];
        }),
      ),
    );
  };
  /** Some of the source types, each once; may be none. */
  const typesOf = (key: string): readonly string[] => {
    const known = typeFields("sourceTypeFields");
    const types = names(value[key], key);
    return types.every((type) => Object.hasOwn(known, type)) ? types : fail(key);
  };
  const count = (key: string, min: number): number => {
    const n = value[key];
    return typeof n === "number" && Number.isSafeInteger(n) && n >= min ? n : fail(key);
  };
  /** An object with at least one named entry, each read by `entry`. */
  const record = <T>(key: string, entry: (own: unknown) => T): Readonly<Record<string, T>> => {
    const own = value[key];
    if (typeof own !== "object" || own === null) return fail(key);
    if (names(Object.keys(own), key).length === 0) return fail(key);
    return Object.freeze(
      Object.fromEntries(Object.entries(own).map(([name, item]) => [name, entry(item)])),
    );
  };
  const shaped = (own: unknown, keys: string, key: string): Record<string, unknown> =>
    typeof own === "object" && own !== null && Object.keys(own).sort().join(",") === keys
      ? (own as Record<string, unknown>)
      : fail(key);
  const bounds = (own: unknown, key: string): Bounds => {
    const { min, max } = shaped(own, "max,min", key);
    return Number.isSafeInteger(min) && Number.isSafeInteger(max) && Number(min) < Number(max)
      ? Object.freeze({ min: min as number, max: max as number })
      : fail(key);
  };
  const shades = (own: unknown) => {
    const { fill, text } = shaped(own, "fill,text", "colors");
    const hex = (shade: unknown): string =>
      typeof shade === "string" && /^#[0-9a-f]{6}$/u.test(shade) ? shade : fail("colors");
    return Object.freeze({ text: hex(text), fill: hex(fill) });
  };
  return Object.freeze({
    schemaVersion: 5,
    stepFormat: "ductus-edit-steps-v5",
    paragraphAlignments: words("paragraphAlignments"),
    maxParagraphIndent: count("maxParagraphIndent", 0),
    listLevels: count("listLevels", 1),
    orderedListStyles: names(value.orderedListStyles, "orderedListStyles"),
    bulletListStyles: words("bulletListStyles"),
    maxListStart: count("maxListStart", 1),
    maxImageAltCodePoints: count("maxImageAltCodePoints", 1),
    maxImageLicenseCodePoints: count("maxImageLicenseCodePoints", 1),
    columnWidthUnit: count("columnWidthUnit", 1),
    minColumnWidth: count("minColumnWidth", 1),
    minTableWidthPercent: count("minTableWidthPercent", 1),
    minTableColumnPercent: count("minTableColumnPercent", 1),
    tableAlignments: words("tableAlignments"),
    maxRowHeightPt: count("maxRowHeightPt", 1),
    tableLineStyles: names(value.tableLineStyles, "tableLineStyles"),
    maxTableNoteCodePoints: count("maxTableNoteCodePoints", 1),
    columnAlignments: words("columnAlignments"),
    cellVerticalAlignments: words("cellVerticalAlignments"),
    maxFormulaMacros: count("maxFormulaMacros", 1),
    maxFormulaMacroNameLetters: count("maxFormulaMacroNameLetters", 1),
    maxFormulaMacroArgs: count("maxFormulaMacroArgs", 1),
    maxFormulaMacroBodyCodePoints: count("maxFormulaMacroBodyCodePoints", 1),
    refusedMacroCommands: names(value.refusedMacroCommands, "refusedMacroCommands", /^[A-Za-z]+$/u),
    musicNotations: names(value.musicNotations, "musicNotations"),
    maxMusicSourceCodePoints: count("maxMusicSourceCodePoints", 1),
    maxMusicCaptionCodePoints: count("maxMusicCaptionCodePoints", 1),
    chartKinds: words("chartKinds"),
    imageUsageRights: names(value.imageUsageRights, "imageUsageRights"),
    chartRegressions: words("chartRegressions"),
    sourceRequired: names(value.sourceRequired, "sourceRequired"),
    sourceOptional: names(value.sourceOptional, "sourceOptional"),
    sourceTypeFields: typeFields("sourceTypeFields"),
    sourceTypesNotWritten: typesOf("sourceTypesNotWritten"),
    sourceTypesWithoutStyleRule: typesOf("sourceTypesWithoutStyleRule"),
    thesisKinds: words("thesisKinds"),
    sourceTextMaxCodePoints: record("sourceTextMaxCodePoints", (most) =>
      Number.isSafeInteger(most) && Number(most) >= 1
        ? (most as number)
        : fail("sourceTextMaxCodePoints"),
    ),
    maxSourceInterviewers: count("maxSourceInterviewers", 1),
    maxSourceEditionCodePoints: count("maxSourceEditionCodePoints", 1),
    maxSourceSeriesCodePoints: count("maxSourceSeriesCodePoints", 1),
    maxSourceDoiLength: count("maxSourceDoiLength", 1),
    maxSourceTranslators: count("maxSourceTranslators", 1),
    citationAddedFields: names(value.citationAddedFields, "citationAddedFields"),
    citationLocatorKinds: words("citationLocatorKinds"),
    citationPurposes: words("citationPurposes"),
    maxCitationAffixCodePoints: count("maxCitationAffixCodePoints", 1),
    maxCitationAlso: count("maxCitationAlso", 1),
    colors: record("colors", shades),
    underlineStyles: words("underlineStyles"),
    letterSpacingTwips: bounds(value.letterSpacingTwips, "letterSpacingTwips"),
    layoutBlocks: names(value.layoutBlocks, "layoutBlocks"),
    hardBreakBlocks: names(value.hardBreakBlocks, "hardBreakBlocks"),
    fieldBlocks: names(value.fieldBlocks, "fieldBlocks"),
    fieldKinds: names(value.fieldKinds, "fieldKinds"),
    layoutNumbers: record("layoutNumbers", (own) => bounds(own, "layoutNumbers")),
    layoutFlags: names(value.layoutFlags, "layoutFlags"),
    borderSides: words("borderSides"),
    borderStyles: words("borderStyles"),
    borderWidthEighths: bounds(value.borderWidthEighths, "borderWidthEighths"),
    tabStopAlignments: words("tabStopAlignments"),
    tabStopLeaders: words("tabStopLeaders"),
    tabStopPositionTwips: bounds(value.tabStopPositionTwips, "tabStopPositionTwips"),
    maxTabStops: count("maxTabStops", 1),
    paragraphDefinitions: words("paragraphDefinitions"),
    maxParagraphStyles: count("maxParagraphStyles", 1),
    maxParagraphStyleNameCodePoints: count("maxParagraphStyleNameCodePoints", 1),
    paragraphStyleMarks: names(value.paragraphStyleMarks, "paragraphStyleMarks"),
    crossReferenceForms: words("crossReferenceForms"),
    sectionPages: words("sectionPages"),
    sectionSlots: words("sectionSlots"),
    sectionFields: names(value.sectionFields, "sectionFields"),
    maxSectionParts: count("maxSectionParts", 1),
    maxSectionTextCodePoints: count("maxSectionTextCodePoints", 1),
    pageNumberFormats: names(value.pageNumberFormats, "pageNumberFormats"),
    pageNumberStart: bounds(value.pageNumberStart, "pageNumberStart"),
    pageOrientations: words("pageOrientations"),
    gutterTwips: bounds(value.gutterTwips, "gutterTwips"),
    markOrder: names(value.markOrder, "markOrder"),
  });
}
