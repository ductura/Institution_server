import data from "./document-format-v5.json" with { type: "json" };

/**
 * The constants of document v5 an editor needs (ED-OGL-POPISI-SRV,
 * docs/contracts/document-schema-v5.md): the version, the step format, the
 * paragraph alignments, the deepest paragraph indent, the number of list
 * levels, the bounds of the optional table and image fields (ED-POB-64-SRV),
 * the fields of a source (ED-POB-26-SRV), what a citation adds (ED-POB-29-SRV)
 * and the canonical mark order. The data @ductura/contracts publishes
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
  /** One column of equal width in `columnWidths`; the widths add up to this times the columns. */
  readonly columnWidthUnit: number;
  readonly minColumnWidth: number;
  /** The look of a table: the least `widthPercent`, and the least share of the text one column then has. */
  readonly minTableWidthPercent: number;
  readonly minTableColumnPercent: number;
  readonly tableAlignments: readonly string[];
  /** The largest of `rowHeights`, in points. */
  readonly maxRowHeightPt: number;
  readonly columnAlignments: readonly string[];
  /** Where the text of a cell stands; the whole table takes any but the first, which is what absence means. */
  readonly cellVerticalAlignments: readonly string[];
  /** The `kind` of an image's `chartSource`. */
  readonly chartKinds: readonly string[];
  /** The fields every source must have; all others may be absent (ED-POB-26-SRV). */
  readonly sourceRequired: readonly string[];
  /** The optional fields of every source, whatever its type. */
  readonly sourceOptional: readonly string[];
  /**
   * Per type: `complete` are the fields a complete source has (one that lacks
   * any is shown as incomplete), `other` its own fields that are never missed.
   */
  readonly sourceTypeFields: Readonly<Record<string, SourceTypeFields>>;
  readonly maxSourceEditionCodePoints: number;
  readonly maxSourceSeriesCodePoints: number;
  readonly maxSourceDoiLength: number;
  readonly maxSourceTranslators: number;
  /** The optional fields a citation of v5 has beyond v4 (ED-POB-29-SRV). */
  readonly citationAddedFields: readonly string[];
  /** The `locatorKind` of a cited source. */
  readonly citationLocatorKinds: readonly string[];
  /** Longest `prefix` and `suffix` of a cited source, in code points. */
  readonly maxCitationAffixCodePoints: number;
  /** The most sources in `also`, beside the first. */
  readonly maxCitationAlso: number;
  readonly markOrder: readonly string[];
};
type SourceTypeFields = { readonly complete: readonly string[]; readonly other: readonly string[] };

const KEYS = [
  "bulletListStyles",
  "cellVerticalAlignments",
  "chartKinds",
  "citationAddedFields",
  "citationLocatorKinds",
  "columnAlignments",
  "columnWidthUnit",
  "format",
  "listLevels",
  "markOrder",
  "maxCitationAffixCodePoints",
  "maxCitationAlso",
  "maxImageAltCodePoints",
  "maxListStart",
  "maxParagraphIndent",
  "maxRowHeightPt",
  "maxSourceDoiLength",
  "maxSourceEditionCodePoints",
  "maxSourceSeriesCodePoints",
  "maxSourceTranslators",
  "minColumnWidth",
  "minTableColumnPercent",
  "minTableWidthPercent",
  "orderedListStyles",
  "paragraphAlignments",
  "schemaVersion",
  "sourceOptional",
  "sourceRequired",
  "sourceTypeFields",
  "stepFormat",
  "tableAlignments",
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
  const names = (list: unknown, key: string): readonly string[] =>
    Array.isArray(list) &&
    list.every((name) => typeof name === "string" && /^[a-z]+(?:[A-Z][a-z]+)*$/u.test(name)) &&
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
  const count = (key: string, min: number): number => {
    const n = value[key];
    return typeof n === "number" && Number.isSafeInteger(n) && n >= min ? n : fail(key);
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
    columnWidthUnit: count("columnWidthUnit", 1),
    minColumnWidth: count("minColumnWidth", 1),
    minTableWidthPercent: count("minTableWidthPercent", 1),
    minTableColumnPercent: count("minTableColumnPercent", 1),
    tableAlignments: words("tableAlignments"),
    maxRowHeightPt: count("maxRowHeightPt", 1),
    columnAlignments: words("columnAlignments"),
    cellVerticalAlignments: words("cellVerticalAlignments"),
    chartKinds: words("chartKinds"),
    sourceRequired: names(value.sourceRequired, "sourceRequired"),
    sourceOptional: names(value.sourceOptional, "sourceOptional"),
    sourceTypeFields: typeFields("sourceTypeFields"),
    maxSourceEditionCodePoints: count("maxSourceEditionCodePoints", 1),
    maxSourceSeriesCodePoints: count("maxSourceSeriesCodePoints", 1),
    maxSourceDoiLength: count("maxSourceDoiLength", 1),
    maxSourceTranslators: count("maxSourceTranslators", 1),
    citationAddedFields: names(value.citationAddedFields, "citationAddedFields"),
    citationLocatorKinds: words("citationLocatorKinds"),
    maxCitationAffixCodePoints: count("maxCitationAffixCodePoints", 1),
    maxCitationAlso: count("maxCitationAlso", 1),
    markOrder: words("markOrder"),
  });
}
