// SRV-V14-SHEET-EVIDENCE (val 14, decision 4): the serialised editing step of a
// spreadsheet document, format `ductus-sheet-steps-v1`: its application and
// revision 0. Pure: no clock, no I/O. A step records a change of a cell, a row,
// a column or a sheet name, never a key press. The step type and its reader
// are in ./model/ (no Node module, SRV-V14-PARSERI-BEZ-NODE); the hashes a step
// carries are in ./step-hash.ts.
//
// Rules, as for the text and slide steps:
//   - every object has a closed set of keys: an unknown field, `__proto__` and
//     any time field have nowhere to sit;
//   - an unknown step type is refused (`unknown_step`), never skipped;
//   - a step that replaces or removes content carries the SHA-256 of what it
//     replaces or removes, so nothing is deleted or overwritten silently;
//   - the result of every step is checked by `validateSheetDocument`, so every
//     limit of the model holds after every step;
//   - application is atomic: the input is never changed, a refused step leaves
//     no trace, nothing is repaired.
//
// Assumption (recorded in the PR): inserting or removing a row or a column
// moves the cells only; the text of a formula is NOT rewritten. The editor
// states any formula change it wants as its own `cellSet` step, so the log
// holds every change of every formula.
import { canonicalizeJcs } from "../forensics/index.ts";

import {
  MAX_SHEET_CELLS,
  MAX_SHEET_COLUMNS,
  MAX_SHEET_ROWS,
  MAX_SHEET_SNAPSHOT_BYTES,
  SHEET_KIND,
  SHEET_SCHEMA_VERSION,
  columnLabel,
  formatCellRef,
  parseCellRef,
  type Sheet,
  type SheetCell,
  type SheetDocument,
  type SheetStep,
} from "./model/index.ts";
import { sheetCellSha256, sheetCellsSha256, sheetTextSha256 } from "./step-hash.ts";
import { validateSheetDocument } from "./validate.ts";

/**
 * Revision 0 of every spreadsheet work: one empty sheet "List1" of 100 rows and
 * 10 columns. The id is fixed, not random, so every new spreadsheet work starts
 * from the same bytes and hash. Changing any value is a question for the owner.
 */
export const SHEET_REVISION_ZERO_SHEET_ID = "00000000-0000-4000-8000-000000000000";

export function sheetRevisionZeroDocument(): SheetDocument {
  return {
    schemaVersion: SHEET_SCHEMA_VERSION,
    kind: SHEET_KIND,
    sheets: [
      { id: SHEET_REVISION_ZERO_SHEET_ID, name: "List1", rows: 100, columns: 10, cells: {} },
    ],
  };
}

/**
 * SHA-256 of the JCS bytes of the spreadsheet revision 0, lowercase hex
 * (computed with `sha256sum`; a test checks it against the document above).
 * Written out, like the text hashes, so the hash that names a work is never
 * recomputed from code that could change.
 */
export const SHEET_REVISION_ZERO_SHA256 =
  "70f7ffa27faf9f771316120c2b2f94e351aed32af3b94177d4c85ff56b0066e4";

export type ApplySheetStepErrorCode =
  | "document_invalid"
  | "sheet_not_found"
  | "cell_out_of_grid"
  | "index_out_of_range"
  | "hash_mismatch"
  | "no_change"
  | "result_invalid"
  | "too_large";

export type ApplySheetStep =
  { ok: true; doc: SheetDocument } | { ok: false; error: ApplySheetStepErrorCode };
export type ApplySheetSteps =
  { ok: true; doc: SheetDocument } | { ok: false; error: ApplySheetStepErrorCode; index: number };

type Fail = { error: ApplySheetStepErrorCode };

function fail(error: ApplySheetStepErrorCode): Fail {
  return { error };
}

/**
 * The parsed and formatted A1 references, read once per reference (F4S-REPLAY):
 * a row or column step moves every cell of the sheet, and parsing each
 * reference again with the pattern made that the cost of a step. The grid is
 * bounded (26 columns, 200 rows), so both tables are small and fixed.
 */
const PARSED = new Map<string, { column: number; row: number } | null>();

function cellAt(ref: string): { column: number; row: number } | null {
  let at = PARSED.get(ref);
  if (at === undefined) {
    at = parseCellRef(ref);
    // Only references the pattern reads are kept, so the table stays bounded.
    if (at !== null) PARSED.set(ref, at);
  }
  return at;
}

const FORMATTED: (string | null)[][] = [];

function refAt(column: number, row: number): string | null {
  const known = FORMATTED[column]?.[row];
  if (known !== undefined) return known;
  const ref = formatCellRef(column, row);
  if (
    Number.isInteger(column) &&
    column >= 1 &&
    column <= MAX_SHEET_COLUMNS &&
    Number.isInteger(row) &&
    row >= 1 &&
    row <= MAX_SHEET_ROWS
  ) {
    (FORMATTED[column] ??= [])[row] = ref;
  }
  return ref;
}

/**
 * The cells of one row or column of a sheet, keyed by A1 reference (the
 * removed content). Every cell of a valid sheet is inside its grid, so only
 * the references of that line are looked up, not every cell of the sheet.
 */
function lineCells(sheet: Sheet, axis: "row" | "column", position: number) {
  const out: Record<string, SheetCell> = {};
  const length = axis === "row" ? sheet.columns : sheet.rows;
  for (let other = 1; other <= length; other += 1) {
    const ref = axis === "row" ? refAt(other, position) : refAt(position, other);
    if (ref !== null && Object.hasOwn(sheet.cells, ref)) out[ref] = sheet.cells[ref]!;
  }
  return out;
}

/** Whether a plain object inherits an enumerable key, so that `for…in` would list more than its own keys. */
function inheritsEnumerable(): boolean {
  let inherited = 0;
  for (const key in {}) if (typeof key === "string") inherited += 1;
  return inherited > 0;
}

/** Moves every cell at or after `position` on the axis by `delta`, dropping those on `position` when removing. */
function shiftCells(sheet: Sheet, axis: "row" | "column", position: number, delta: 1 | -1): void {
  const next: Record<string, SheetCell> = {};
  const cells = sheet.cells;
  const move = (ref: string): void => {
    const at = cellAt(ref)!;
    const coordinate = axis === "row" ? at.row : at.column;
    if (delta === -1 && coordinate === position) return;
    const moved = coordinate >= position ? coordinate + delta : coordinate;
    const target = axis === "row" ? refAt(at.column, moved) : refAt(moved, at.row);
    // A cell pushed off the grid cannot happen: the grid grows with an insert.
    if (target !== null) next[target] = cells[ref]!;
  };
  // `cells` is a plain object, so `for…in` lists its own keys only, and it is
  // the fastest walk; should anything make an inherited key enumerable, the
  // own keys are read instead.
  if (inheritsEnumerable()) for (const ref of Object.keys(cells)) move(ref);
  else for (const ref in cells) move(ref);
  sheet.cells = next;
}

/** Applies one step to a draft (a deep copy that the caller owns). */
function mutate(doc: SheetDocument, step: SheetStep): Fail | null {
  const sheet = doc.sheets.find((candidate) => candidate.id === step.sheetId);
  if (sheet === undefined) return fail("sheet_not_found");

  switch (step.type) {
    case "cellSet": {
      const at = parseCellRef(step.ref)!;
      if (at.row > sheet.rows || at.column > sheet.columns) return fail("cell_out_of_grid");
      const old = Object.hasOwn(sheet.cells, step.ref) ? sheet.cells[step.ref]! : undefined;
      // The hash of the replaced cell is present exactly when there was one.
      if ((old !== undefined) !== (step.replacedSha256 !== undefined)) return fail("hash_mismatch");
      if (old !== undefined && sheetCellSha256(old) !== step.replacedSha256) {
        return fail("hash_mismatch");
      }
      const cell: SheetCell =
        step.formula !== undefined
          ? { value: null, formula: step.formula }
          : { value: step.value as string | number };
      if (old !== undefined && old.formula === cell.formula && Object.is(old.value, cell.value)) {
        return fail("no_change");
      }
      sheet.cells[step.ref] = cell;
      return null;
    }
    case "cellClear": {
      const at = parseCellRef(step.ref)!;
      if (at.row > sheet.rows || at.column > sheet.columns) return fail("cell_out_of_grid");
      const old = Object.hasOwn(sheet.cells, step.ref) ? sheet.cells[step.ref]! : undefined;
      if (old === undefined) return fail("no_change");
      if (sheetCellSha256(old) !== step.removedSha256) return fail("hash_mismatch");
      delete sheet.cells[step.ref];
      return null;
    }
    case "rowInsert": {
      if (step.row > sheet.rows + 1 || sheet.rows + 1 > MAX_SHEET_ROWS) {
        return fail("index_out_of_range");
      }
      shiftCells(sheet, "row", step.row, 1);
      sheet.rows += 1;
      return null;
    }
    case "rowRemove": {
      if (step.row > sheet.rows) return fail("index_out_of_range");
      if (sheetCellsSha256(lineCells(sheet, "row", step.row)) !== step.removedSha256) {
        return fail("hash_mismatch");
      }
      shiftCells(sheet, "row", step.row, -1);
      sheet.rows -= 1;
      return null;
    }
    case "columnInsert": {
      if (step.column > sheet.columns + 1 || sheet.columns + 1 > MAX_SHEET_COLUMNS) {
        return fail("index_out_of_range");
      }
      shiftCells(sheet, "column", step.column, 1);
      sheet.columns += 1;
      return null;
    }
    case "columnRemove": {
      if (step.column > sheet.columns || columnLabel(step.column) === null) {
        return fail("index_out_of_range");
      }
      if (sheetCellsSha256(lineCells(sheet, "column", step.column)) !== step.removedSha256) {
        return fail("hash_mismatch");
      }
      shiftCells(sheet, "column", step.column, -1);
      sheet.columns -= 1;
      return null;
    }
    case "sheetRename": {
      if (sheetTextSha256(sheet.name) !== step.replacedSha256) return fail("hash_mismatch");
      if (sheet.name === step.name) return fail("no_change");
      sheet.name = step.name;
      return null;
    }
  }
}

/**
 * Applies one step. The input document is never changed. The result is always
 * a document `validateSheetDocument` accepts, and within the snapshot limit.
 */
export function applySheetStep(doc: SheetDocument, step: SheetStep): ApplySheetStep {
  const valid = validateSheetDocument(doc);
  if (!valid.ok) return { ok: false, error: "document_invalid" };
  const draft = structuredClone(valid.doc);
  const refused = mutate(draft, step);
  if (refused !== null) return { ok: false, error: refused.error };
  const checked = validateSheetDocument(draft);
  if (!checked.ok) return { ok: false, error: "result_invalid" };
  if (Buffer.byteLength(canonicalizeJcs(checked.doc), "utf8") > MAX_SHEET_SNAPSHOT_BYTES) {
    return { ok: false, error: "too_large" };
  }
  return { ok: true, doc: checked.doc };
}

/** JCS bytes of a document with no sheet: the frame every sheet is written into. */
const FRAME_BYTES = Buffer.byteLength(
  canonicalizeJcs({ schemaVersion: SHEET_SCHEMA_VERSION, kind: SHEET_KIND, sheets: [] }),
  "utf8",
);

/** JCS bytes of one cell. */
function cellBytes(cell: SheetCell): number {
  return Buffer.byteLength(canonicalizeJcs(cell), "utf8");
}

/**
 * JCS bytes of a sheet, without writing it out (F4S-REPLAY): its fields with
 * `cells: {}` plus, inside the braces, one `"<ref>":<cell>` per cell joined by
 * commas. A reference is A1 (ASCII), so it takes its length plus two quotes
 * and a colon. `cells` is the sum of the cells' own JCS bytes, `refs` the sum
 * of the lengths of their references and `filled` their number.
 */
function sheetBytes(sheet: Sheet, size: { cells: number; refs: number; filled: number }): number {
  const fields = Buffer.byteLength(canonicalizeJcs({ ...sheet, cells: {} }), "utf8");
  return fields + size.cells + size.refs + 3 * size.filled + Math.max(0, size.filled - 1);
}

/**
 * The cells of one sheet while an event is applied (F4S-V4-REPLAY). A row or
 * column step moved every cell of the sheet, so one event cost its steps times
 * the cells. Here a cell sits under a key of its row and its column that never
 * changes, and a row or column step only inserts or removes one key in
 * `rows` or `columns` (the key of each row and column in grid order): it costs
 * the rows, not the cells. The A1 references are written once, at the end.
 */
type Grid = {
  rows: number[];
  columns: number[];
  cells: Map<number, SheetCell>;
  /** Filled cells per row key and per column key: the lengths of the references follow from them. */
  perRow: Map<number, number>;
  perColumn: Map<number, number>;
  /** The sum of the cells' own JCS bytes. */
  bytes: number;
  next: number;
};

/** Keys of rows and columns are below this; a cell's key is column * GRID_KEY + row. */
const GRID_KEY = 1 << 16;

function bump(map: Map<number, number>, key: number, delta: number): void {
  const count = (map.get(key) ?? 0) + delta;
  if (count === 0) map.delete(key);
  else map.set(key, count);
}

function gridPut(grid: Grid, column: number, row: number, cell: SheetCell): void {
  const key = column * GRID_KEY + row;
  const old = grid.cells.get(key);
  if (old === undefined) {
    bump(grid.perRow, row, 1);
    bump(grid.perColumn, column, 1);
  } else {
    grid.bytes -= cellBytes(old);
  }
  grid.cells.set(key, cell);
  grid.bytes += cellBytes(cell);
}

function gridDelete(grid: Grid, column: number, row: number): void {
  const key = column * GRID_KEY + row;
  const old = grid.cells.get(key);
  if (old === undefined) return;
  grid.cells.delete(key);
  bump(grid.perRow, row, -1);
  bump(grid.perColumn, column, -1);
  grid.bytes -= cellBytes(old);
}

/** The grid of a sheet whose cells' JCS bytes add up to `bytes` (measured once, by the caller). */
function gridOf(sheet: Sheet, bytes: number): Grid {
  const grid: Grid = {
    rows: Array.from({ length: sheet.rows }, (_, index) => index + 1),
    columns: Array.from({ length: sheet.columns }, (_, index) => index + 1),
    cells: new Map(),
    perRow: new Map(),
    perColumn: new Map(),
    bytes,
    next: Math.max(MAX_SHEET_ROWS, MAX_SHEET_COLUMNS) + 1,
  };
  // Every cell of a valid sheet is inside its grid, under its own key.
  for (const [ref, cell] of Object.entries(sheet.cells)) {
    const at = cellAt(ref)!;
    grid.cells.set(at.column * GRID_KEY + at.row, cell);
    bump(grid.perRow, at.row, 1);
    bump(grid.perColumn, at.column, 1);
  }
  return grid;
}

/** The cell at a grid position (1-based), if any. */
function gridAt(grid: Grid, column: number, row: number): SheetCell | undefined {
  const columnKey = grid.columns[column - 1];
  const rowKey = grid.rows[row - 1];
  if (columnKey === undefined || rowKey === undefined) return undefined;
  return grid.cells.get(columnKey * GRID_KEY + rowKey);
}

/** The cells of one row or column, keyed by A1 reference: the content a removal takes out. */
function gridLine(grid: Grid, axis: "row" | "column", position: number) {
  const out: Record<string, SheetCell> = {};
  const length = axis === "row" ? grid.columns.length : grid.rows.length;
  for (let other = 1; other <= length; other += 1) {
    const column = axis === "row" ? other : position;
    const row = axis === "row" ? position : other;
    const cell = gridAt(grid, column, row);
    if (cell !== undefined) out[refAt(column, row)!] = cell;
  }
  return out;
}

/** Takes out the cells of one row or column and its key. */
function gridRemoveLine(grid: Grid, axis: "row" | "column", position: number): void {
  const keys = axis === "row" ? grid.rows : grid.columns;
  const removed = keys[position - 1]!;
  for (const other of axis === "row" ? grid.columns : grid.rows) {
    if (axis === "row") gridDelete(grid, other, removed);
    else gridDelete(grid, removed, other);
  }
  keys.splice(position - 1, 1);
}

/** The sum of the lengths of the cells' A1 references in the current grid order. */
function gridRefs(grid: Grid): number {
  let total = 0;
  grid.rows.forEach((key, index) => {
    total += (grid.perRow.get(key) ?? 0) * String(index + 1).length;
  });
  grid.columns.forEach((key, index) => {
    total += (grid.perColumn.get(key) ?? 0) * columnLabel(index + 1)!.length;
  });
  return total;
}

/** The cells of the grid as the sheet holds them, keyed by A1 reference. */
function gridCells(grid: Grid): Record<string, SheetCell> {
  const rowAt = new Map(grid.rows.map((key, index) => [key, index + 1]));
  const columnAt = new Map(grid.columns.map((key, index) => [key, index + 1]));
  const out: Record<string, SheetCell> = {};
  for (const [key, cell] of grid.cells) {
    const ref = refAt(columnAt.get(Math.floor(key / GRID_KEY))!, rowAt.get(key % GRID_KEY)!);
    out[ref!] = cell;
  }
  return out;
}

/**
 * One step on a sheet whose cells are in `grid` (`sheet.cells` is not read
 * or written): the same rules, in the same order, as `mutate`.
 */
function mutateGrid(sheet: Sheet, grid: Grid, step: SheetStep): Fail | null {
  switch (step.type) {
    case "cellSet": {
      const at = parseCellRef(step.ref)!;
      if (at.row > sheet.rows || at.column > sheet.columns) return fail("cell_out_of_grid");
      const old = gridAt(grid, at.column, at.row);
      // The hash of the replaced cell is present exactly when there was one.
      if ((old !== undefined) !== (step.replacedSha256 !== undefined)) return fail("hash_mismatch");
      if (old !== undefined && sheetCellSha256(old) !== step.replacedSha256) {
        return fail("hash_mismatch");
      }
      const cell: SheetCell =
        step.formula !== undefined
          ? { value: null, formula: step.formula }
          : { value: step.value as string | number };
      if (old !== undefined && old.formula === cell.formula && Object.is(old.value, cell.value)) {
        return fail("no_change");
      }
      gridPut(grid, grid.columns[at.column - 1]!, grid.rows[at.row - 1]!, cell);
      return null;
    }
    case "cellClear": {
      const at = parseCellRef(step.ref)!;
      if (at.row > sheet.rows || at.column > sheet.columns) return fail("cell_out_of_grid");
      const old = gridAt(grid, at.column, at.row);
      if (old === undefined) return fail("no_change");
      if (sheetCellSha256(old) !== step.removedSha256) return fail("hash_mismatch");
      gridDelete(grid, grid.columns[at.column - 1]!, grid.rows[at.row - 1]!);
      return null;
    }
    case "rowInsert": {
      if (step.row > sheet.rows + 1 || sheet.rows + 1 > MAX_SHEET_ROWS) {
        return fail("index_out_of_range");
      }
      grid.rows.splice(step.row - 1, 0, grid.next++);
      sheet.rows += 1;
      return null;
    }
    case "rowRemove": {
      if (step.row > sheet.rows) return fail("index_out_of_range");
      if (sheetCellsSha256(gridLine(grid, "row", step.row)) !== step.removedSha256) {
        return fail("hash_mismatch");
      }
      gridRemoveLine(grid, "row", step.row);
      sheet.rows -= 1;
      return null;
    }
    case "columnInsert": {
      if (step.column > sheet.columns + 1 || sheet.columns + 1 > MAX_SHEET_COLUMNS) {
        return fail("index_out_of_range");
      }
      grid.columns.splice(step.column - 1, 0, grid.next++);
      sheet.columns += 1;
      return null;
    }
    case "columnRemove": {
      if (step.column > sheet.columns || columnLabel(step.column) === null) {
        return fail("index_out_of_range");
      }
      if (sheetCellsSha256(gridLine(grid, "column", step.column)) !== step.removedSha256) {
        return fail("hash_mismatch");
      }
      gridRemoveLine(grid, "column", step.column);
      sheet.columns -= 1;
      return null;
    }
    case "sheetRename": {
      if (sheetTextSha256(sheet.name) !== step.replacedSha256) return fail("hash_mismatch");
      if (sheet.name === step.name) return fail("no_change");
      sheet.name = step.name;
      return null;
    }
  }
}

/**
 * Whether the draft after one step is a document `validateSheetDocument`
 * accepts, given that it was one before the step (F4S-REPLAY). A step touches
 * one sheet: its fields, and for `cellSet` the one cell it writes (`written`).
 * Moving cells by an insert or a removal keeps every other cell valid and
 * inside the new grid (the positions are bounded), and clearing a cell leaves
 * nothing to check. So the touched sheet's fields and the written cell are
 * validated on their own by the same validator, and what ties sheets together
 * over the whole document: names unique ignoring case, and the filled cell total.
 */
function stillValid(
  draft: SheetDocument,
  step: SheetStep,
  written: SheetCell | undefined,
  filled: number,
): boolean {
  const sheet = draft.sheets.find((candidate) => candidate.id === step.sheetId);
  if (sheet === undefined) return false;
  const cells: Record<string, SheetCell> =
    step.type === "cellSet" && written !== undefined ? { [step.ref]: written } : {};
  const alone = validateSheetDocument({
    schemaVersion: SHEET_SCHEMA_VERSION,
    kind: SHEET_KIND,
    sheets: [{ id: sheet.id, name: sheet.name, rows: sheet.rows, columns: sheet.columns, cells }],
  });
  if (!alone.ok) return false;
  const names = new Set<string>();
  for (const each of draft.sheets) {
    const folded = each.name.toLowerCase();
    if (names.has(folded)) return false;
    names.add(folded);
  }
  return filled <= MAX_SHEET_CELLS;
}

/**
 * Applies the steps of one event in order; the first refused step refuses
 * all, with its index. The verdict is the one `applySheetStep` gives step by
 * step: every intermediate document is still held to the validator and to the
 * snapshot cap. But the input is validated and copied once, and the result
 * validated in full once, per call, not per step (F4S-REPLAY): after a step
 * only what it changed is validated and measured, and a row or column step
 * moves no cell (F4S-V4-REPLAY), so one event costs about the size of the
 * event and the grid, not its steps times the cells of the document.
 */
export function applySheetSteps(doc: SheetDocument, steps: readonly SheetStep[]): ApplySheetSteps {
  const valid = validateSheetDocument(doc);
  if (!valid.ok) return { ok: false, error: "document_invalid", index: 0 };
  if (steps.length === 0) return { ok: true, doc: valid.doc };
  const draft = valid.doc; // a fresh copy built by the validator
  // The grid of each sheet a step reaches, built when it first does; steps
  // never add or drop a sheet. An untouched sheet keeps its cells and size.
  const grids = new Map<string, Grid>();
  const untouched = new Map<string, { cells: number; refs: number; filled: number }>();
  for (const sheet of draft.sheets) {
    const size = { cells: 0, refs: 0, filled: 0 };
    for (const [ref, cell] of Object.entries(sheet.cells)) {
      size.cells += cellBytes(cell);
      size.refs += ref.length;
      size.filled += 1;
    }
    untouched.set(sheet.id, size);
  }
  for (let index = 0; index < steps.length; index += 1) {
    const step = steps[index]!;
    const sheet = draft.sheets.find((candidate) => candidate.id === step.sheetId);
    if (sheet === undefined) return { ok: false, error: "sheet_not_found", index };
    let grid = grids.get(sheet.id);
    if (grid === undefined) {
      grid = gridOf(sheet, untouched.get(sheet.id)!.cells);
      grids.set(sheet.id, grid);
      untouched.delete(sheet.id);
    }
    const refused = mutateGrid(sheet, grid, step);
    if (refused !== null) return { ok: false, error: refused.error, index };
    let bytes = FRAME_BYTES + Math.max(0, draft.sheets.length - 1);
    let filled = 0;
    for (const each of draft.sheets) {
      const own = grids.get(each.id);
      const size =
        own === undefined
          ? untouched.get(each.id)!
          : { cells: own.bytes, refs: gridRefs(own), filled: own.cells.size };
      bytes += sheetBytes(each, size);
      filled += size.filled;
    }
    const at = step.type === "cellSet" ? parseCellRef(step.ref)! : null;
    const written = at === null ? undefined : gridAt(grid, at.column, at.row);
    if (!stillValid(draft, step, written, filled)) {
      return { ok: false, error: "result_invalid", index };
    }
    if (bytes > MAX_SHEET_SNAPSHOT_BYTES) return { ok: false, error: "too_large", index };
  }
  for (const sheet of draft.sheets) {
    const grid = grids.get(sheet.id);
    if (grid !== undefined) sheet.cells = gridCells(grid);
  }
  const checked = validateSheetDocument(draft);
  if (!checked.ok) return { ok: false, error: "result_invalid", index: steps.length - 1 };
  return { ok: true, doc: checked.doc };
}
