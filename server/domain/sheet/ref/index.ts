// A1 references and their limits. A leaf without imports, so the document may
// check a formula without loading the sheet model (which reads documents).
export const MAX_SHEET_ROWS = 200;
export const MAX_SHEET_COLUMNS = 26;
export const MAX_FORMULA_CODE_POINTS = 500;
const COLUMN_LABELS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const CELL_REF_PATTERN = /^([A-Z])([1-9][0-9]{0,2})$/;

/** Column letter of a 1-based column number, "A" to "Z"; `null` outside 1..26. */
export function columnLabel(column: number): string | null {
  if (!Number.isInteger(column) || column < 1 || column > MAX_SHEET_COLUMNS) return null;
  return COLUMN_LABELS[column - 1] ?? null;
}

/** "B3" for column 2, row 3; `null` when either is outside the grid limits. */
export function formatCellRef(column: number, row: number): string | null {
  const label = columnLabel(column);
  if (label === null || !Number.isInteger(row) || row < 1 || row > MAX_SHEET_ROWS) return null;
  return `${label}${row}`;
}

/** Splits an A1 reference into 1-based column and row; `null` unless canonical A1 in the limits. */
export function parseCellRef(ref: string): { column: number; row: number } | null {
  const match = CELL_REF_PATTERN.exec(ref);
  if (match === null) return null;
  const row = Number(match[2]);
  if (row > MAX_SHEET_ROWS) return null;
  return { column: COLUMN_LABELS.indexOf(match[1]!) + 1, row };
}
