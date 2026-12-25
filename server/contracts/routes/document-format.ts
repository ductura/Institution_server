import data from "./document-format-v5.json" with { type: "json" };

/**
 * The constants of document v5 an editor needs (ED-OGL-POPISI-SRV,
 * docs/contracts/document-schema-v5.md): the version, the step format, the
 * paragraph alignments, the deepest paragraph indent, the number of list
 * levels, the bounds of the optional table and image fields (ED-POB-64-SRV)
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
  readonly markOrder: readonly string[];
};

const KEYS = [
  "cellVerticalAlignments",
  "chartKinds",
  "columnAlignments",
  "columnWidthUnit",
  "format",
  "listLevels",
  "markOrder",
  "maxImageAltCodePoints",
  "maxParagraphIndent",
  "maxRowHeightPt",
  "minColumnWidth",
  "minTableColumnPercent",
  "minTableWidthPercent",
  "paragraphAlignments",
  "schemaVersion",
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
    markOrder: words("markOrder"),
  });
}
