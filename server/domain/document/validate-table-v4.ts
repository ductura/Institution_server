/**
 * The table of document v4 (docs/contracts/document-schema-v4.md §5.1) and of
 * v5, which adds `columnWidths` (document-schema-v5.md §2.5) and the look
 * of the table (`validate-table-look.ts`), for
 * `validateRichDocument`, and the field rules the image and the cover share.
 * The caller checks the block's keys and id; these check the fields. Nothing
 * is repaired, and a valid value is copied from known fields only.
 */

import { isPlainObject } from "../json/index.ts";
import { isAllowedText, isAllowedTrimmedText } from "./forbidden.ts";
import {
  COLUMN_WIDTH_UNIT,
  DOCUMENT_SCHEMA_VERSION_V5,
  MAX_FIGURE_TEXT_CODE_POINTS,
  MAX_TABLE_CELLS,
  MAX_TABLE_CELL_CODE_POINTS,
  MAX_TABLE_NOTE_CODE_POINTS,
  MIN_COLUMN_WIDTH,
  TABLE_CELL_ALIGN_FIELDS,
  TABLE_CITATION_FIELDS,
  TABLE_LINE_STYLES,
  TABLE_FORMULA_FIELDS,
  TABLE_DECIMAL_FIELDS,
  TABLE_LOOK_FIELDS,
  TABLE_NOTE_FIELDS,
  type NodeId,
  type RichSchemaVersion,
  type TableCellFill,
  type TableLook,
  type TableMerge,
  type TableNodeV5,
} from "./schema.ts";
import { validateTableLook } from "./validate-table-look.ts";
import { checkUnknownFields } from "./validate-sources.ts";
import type { ValidationError, ValidationErrorCode } from "./validate.ts";

export type Raw = Record<string, unknown>;

export const TABLE_FIELDS = new Set([
  "type",
  "id",
  "rows",
  "header",
  "stripes",
  "landscape",
  "headerFill",
  "cellFills",
  "merges",
  "title",
  "source",
]);
/** What a table has only in v5. */
export const TABLE_ADDED_FIELDS_V5 = [
  "columnWidths",
  ...TABLE_LOOK_FIELDS,
  ...TABLE_CELL_ALIGN_FIELDS,
  ...TABLE_NOTE_FIELDS,
  ...TABLE_FORMULA_FIELDS,
  ...TABLE_DECIMAL_FIELDS,
  ...TABLE_CITATION_FIELDS,
] as const;
export const TABLE_FIELDS_V5 = new Set([...TABLE_FIELDS, ...TABLE_ADDED_FIELDS_V5]);
const COLOR = /^#[0-9a-f]{6}$/;

/** A JSON integer: safe, and never -0 (contract §1). */
export function isInteger(value: unknown, min: number, max: number): value is number {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    !Object.is(value, -0) &&
    value >= min &&
    value <= max
  );
}

export function flag(raw: Raw, key: string, path: string, errors: ValidationError[]): boolean {
  if (typeof raw[key] !== "boolean") {
    errors.push({ path: `${path}.${key}`, code: "BLOCK_FLAG_INVALID" });
    return false;
  }
  return raw[key];
}

/** Optional tidy text: absent is `{}`, invalid is an error and `{}`. */
export function tidy(
  raw: Raw,
  key: string,
  path: string,
  max: number,
  code: ValidationErrorCode,
  errors: ValidationError[],
): Record<string, string> {
  if (!Object.hasOwn(raw, key)) return {};
  if (!isAllowedTrimmedText(raw[key], max)) {
    errors.push({ path: `${path}.${key}`, code });
    return {};
  }
  return { [key]: raw[key] };
}

export function figureTexts(
  raw: Raw,
  path: string,
  errors: ValidationError[],
): Record<string, string> {
  return {
    ...tidy(raw, "title", path, MAX_FIGURE_TEXT_CODE_POINTS, "FIGURE_TITLE_INVALID", errors),
    ...tidy(raw, "source", path, MAX_FIGURE_TEXT_CODE_POINTS, "FIGURE_SOURCE_INVALID", errors),
  };
}

/**
 * §5.1 and v5 §2.5, §2.8 to §2.11, §2.14, §2.15. Merges, fills and the fields of v5 are checked
 * against the rows only when those are valid. In v4 the latter are the caller's UNKNOWN_FIELD.
 */
export function validateTable(
  raw: Raw,
  path: string,
  version: RichSchemaVersion,
  id: NodeId | null,
  errors: ValidationError[],
): TableNodeV5 | null {
  const before = errors.length;
  const rows = validateRows(raw.rows, `${path}.rows`, errors);
  const header = flag(raw, "header", path, errors);
  const stripes = flag(raw, "stripes", path, errors);
  const landscape = flag(raw, "landscape", path, errors);
  const texts = figureTexts(raw, path, errors);
  if (Object.hasOwn(raw, "headerFill") && !(header && isColor(raw.headerFill))) {
    errors.push({ path: `${path}.headerFill`, code: "TABLE_FILL_INVALID" });
  }
  const own = version === DOCUMENT_SCHEMA_VERSION_V5 ? linesAndNote(raw, path, errors) : {};
  let merges: TableMerge[] | undefined;
  let cellFills: TableCellFill[] | undefined;
  let columnWidths: number[] | undefined;
  let look: TableLook = {};
  if (rows !== null) {
    const covered = new Set<string>();
    merges = Object.hasOwn(raw, "merges")
      ? validateMerges(raw.merges, `${path}.merges`, rows, covered, errors)
      : undefined;
    cellFills = Object.hasOwn(raw, "cellFills")
      ? validateCellFills(raw.cellFills, `${path}.cellFills`, rows, covered, errors)
      : undefined;
    if (version === DOCUMENT_SCHEMA_VERSION_V5 && Object.hasOwn(raw, "columnWidths")) {
      columnWidths = validateColumnWidths(raw.columnWidths, rows[0]!.length);
      if (!columnWidths) {
        errors.push({ path: `${path}.columnWidths`, code: "TABLE_COLUMN_WIDTHS_INVALID" });
      }
    }
    if (version === DOCUMENT_SCHEMA_VERSION_V5) {
      look = validateTableLook(raw, path, rows, columnWidths, covered, errors);
    }
  }
  if (id === null || rows === null || errors.length > before) return null;
  return {
    type: "table",
    id,
    rows,
    header,
    stripes,
    landscape,
    ...(Object.hasOwn(raw, "headerFill") ? { headerFill: raw.headerFill as string } : {}),
    ...(cellFills ? { cellFills } : {}),
    ...(merges ? { merges } : {}),
    ...(columnWidths ? { columnWidths } : {}),
    ...look,
    ...own,
    ...texts,
  };
}

/** v5 §2.25 and §2.26: neither depends on the rows. Lines of every row and column are the absence. */
function linesAndNote(
  raw: Raw,
  path: string,
  errors: ValidationError[],
): Pick<TableLook, "lineStyle" | "note"> {
  const lineStyle = TABLE_LINE_STYLES.find((style) => style === raw.lineStyle);
  if (Object.hasOwn(raw, "lineStyle") && !lineStyle) {
    errors.push({ path: `${path}.lineStyle`, code: "TABLE_LINE_STYLE_INVALID" });
  }
  return {
    ...(lineStyle && { lineStyle }),
    ...tidy(raw, "note", path, MAX_TABLE_NOTE_CODE_POINTS, "TABLE_NOTE_INVALID", errors),
  };
}

/** v5 §2.5: one integer per column, none too narrow, on the one scale of the table. */
function validateColumnWidths(value: unknown, columns: number): number[] | undefined {
  if (!Array.isArray(value) || value.length !== columns) return undefined;
  const total = COLUMN_WIDTH_UNIT * columns;
  const widths = Array.from(value as unknown[]);
  if (!widths.every((width) => isInteger(width, MIN_COLUMN_WIDTH, total))) return undefined;
  return widths.reduce((sum, width) => sum + width, 0) === total ? widths : undefined;
}

export function isColor(value: unknown): value is string {
  return typeof value === "string" && COLOR.test(value);
}

function validateRows(value: unknown, path: string, errors: ValidationError[]): string[][] | null {
  const width = Array.isArray(value) && Array.isArray(value[0]) ? value[0].length : 0;
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    width === 0 ||
    value.length * width > MAX_TABLE_CELLS ||
    !Array.from(value).every((row: unknown) => Array.isArray(row) && row.length === width)
  ) {
    errors.push({ path, code: "TABLE_ROWS_INVALID" });
    return null;
  }
  let ok = true;
  const rows = (value as unknown[][]).map((row, r) =>
    Array.from(row).map((cell: unknown, c) => {
      if (cell !== "" && !isAllowedText(cell, MAX_TABLE_CELL_CODE_POINTS)) {
        errors.push({ path: `${path}[${r}][${c}]`, code: "TABLE_CELL_INVALID" });
        ok = false;
      }
      return cell as string;
    }),
  );
  return ok ? rows : null;
}

function hasCoordinates(item: Raw): item is Raw & { row: number; column: number } {
  return (
    isInteger(item.row, 0, Number.MAX_SAFE_INTEGER) &&
    isInteger(item.column, 0, Number.MAX_SAFE_INTEGER)
  );
}

/** A non-empty array of closed objects, in strictly ascending (row, column). */
export function cellList(
  value: unknown,
  path: string,
  keys: readonly string[],
  code: ValidationErrorCode,
  errors: ValidationError[],
  optional: readonly string[] = [],
): Raw[] | null {
  if (!Array.isArray(value) || value.length === 0) {
    errors.push({ path, code });
    return null;
  }
  const items = Array.from(value);
  let ok = true;
  items.forEach((item: unknown, i) => {
    // Coordinates are checked before any comparison: a JSON object in their
    // place must give an error, never reach `>` (which could throw).
    if (
      !isPlainObject(item) ||
      !keys.every((key) => Object.hasOwn(item, key)) ||
      !hasCoordinates(item)
    ) {
      errors.push({ path: `${path}[${i}]`, code });
      ok = false;
      return;
    }
    checkUnknownFields(item, new Set([...keys, ...optional]), `${path}[${i}]`, errors);
    const previous: unknown = items[i - 1];
    if (
      isPlainObject(previous) &&
      hasCoordinates(previous) &&
      (previous.row > item.row || (previous.row === item.row && previous.column >= item.column))
    ) {
      errors.push({ path: `${path}[${i}]`, code });
      ok = false;
    }
  });
  return ok ? (items as Raw[]) : null;
}

function validateMerges(
  value: unknown,
  path: string,
  rows: string[][],
  covered: Set<string>,
  errors: ValidationError[],
): TableMerge[] | undefined {
  const keys = ["column", "columnSpan", "row", "rowSpan"];
  const items = cellList(value, path, keys, "TABLE_MERGE_INVALID", errors);
  if (!items) return undefined;
  const height = rows.length;
  const width = rows[0]!.length;
  const taken = new Set<string>();
  const merges: TableMerge[] = [];
  for (const [i, item] of items.entries()) {
    const { row, column, rowSpan, columnSpan } = item;
    const merge =
      isInteger(row, 0, height - 1) &&
      isInteger(column, 0, width - 1) &&
      isInteger(rowSpan, 1, height - row) &&
      isInteger(columnSpan, 1, width - column) &&
      rowSpan * columnSpan > 1
        ? { column, columnSpan, row, rowSpan }
        : null;
    const claimed = merge && claim(merge, rows, taken, covered);
    if (merge && claimed === "free") {
      merges.push(merge);
      continue;
    }
    errors.push({ path: `${path}[${i}]`, code: "TABLE_MERGE_INVALID" });
    // Two merges on one cell already refuse the table; the merges after them are not read.
    if (claimed === "overlap") break;
  }
  return merges.length === items.length ? merges : undefined;
}

/**
 * Marks the cells of `merge` as taken and, but for its top left cell, as
 * covered. Stops at the first cell that is already taken.
 */
function claim(
  merge: TableMerge,
  rows: string[][],
  taken: Set<string>,
  covered: Set<string>,
): "free" | "text" | "overlap" {
  let found: "free" | "text" = "free";
  for (let r = merge.row; r < merge.row + merge.rowSpan; r += 1) {
    for (let c = merge.column; c < merge.column + merge.columnSpan; c += 1) {
      const anchor = r === merge.row && c === merge.column;
      if (taken.has(`${r},${c}`)) return "overlap";
      if (!anchor && rows[r]![c] !== "") found = "text";
      taken.add(`${r},${c}`);
      if (!anchor) covered.add(`${r},${c}`);
    }
  }
  return found;
}

function validateCellFills(
  value: unknown,
  path: string,
  rows: string[][],
  covered: ReadonlySet<string>,
  errors: ValidationError[],
): TableCellFill[] | undefined {
  const items = cellList(value, path, ["color", "column", "row"], "TABLE_FILL_INVALID", errors);
  if (!items) return undefined;
  const fills: TableCellFill[] = [];
  items.forEach((item, i) => {
    const { row, column, color } = item;
    if (
      !isInteger(row, 0, rows.length - 1) ||
      !isInteger(column, 0, rows[0]!.length - 1) ||
      !isColor(color) ||
      covered.has(`${row},${column}`)
    ) {
      errors.push({ path: `${path}[${i}]`, code: "TABLE_FILL_INVALID" });
      return;
    }
    fills.push({ color, column, row });
  });
  return fills.length === items.length ? fills : undefined;
}
