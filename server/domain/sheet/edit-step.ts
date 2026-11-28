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

/** The sum of the lengths of a sheet's cell references and their number, after a step moved them. */
type RefTotals = { refs: number; count: number };

/** Whether a plain object inherits an enumerable key, so that `for…in` would list more than its own keys. */
function inheritsEnumerable(): boolean {
  let inherited = 0;
  for (const key in {}) if (typeof key === "string") inherited += 1;
  return inherited > 0;
}

/** Moves every cell at or after `position` on the axis by `delta`, dropping those on `position` when removing. */
function shiftCells(
  sheet: Sheet,
  axis: "row" | "column",
  position: number,
  delta: 1 | -1,
  out?: RefTotals,
): void {
  const next: Record<string, SheetCell> = {};
  let refs = 0;
  let count = 0;
  const cells = sheet.cells;
  const move = (ref: string): void => {
    const at = cellAt(ref)!;
    const coordinate = axis === "row" ? at.row : at.column;
    if (delta === -1 && coordinate === position) return;
    const moved = coordinate >= position ? coordinate + delta : coordinate;
    const target = axis === "row" ? refAt(at.column, moved) : refAt(moved, at.row);
    // A cell pushed off the grid cannot happen: the grid grows with an insert.
    if (target !== null) {
      next[target] = cells[ref]!;
      refs += target.length;
      count += 1;
    }
  };
  // `cells` is a plain object, so `for…in` lists its own keys only, and it is
  // the fastest walk; should anything make an inherited key enumerable, the
  // own keys are read instead.
  if (inheritsEnumerable()) for (const ref of Object.keys(cells)) move(ref);
  else for (const ref in cells) move(ref);
  sheet.cells = next;
  if (out !== undefined) {
    out.refs = refs;
    out.count = count;
  }
}

/** Applies one step to a draft (a deep copy that the caller owns). */
function mutate(doc: SheetDocument, step: SheetStep, moved?: RefTotals): Fail | null {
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
      shiftCells(sheet, "row", step.row, 1, moved);
      sheet.rows += 1;
      return null;
    }
    case "rowRemove": {
      if (step.row > sheet.rows) return fail("index_out_of_range");
      if (sheetCellsSha256(lineCells(sheet, "row", step.row)) !== step.removedSha256) {
        return fail("hash_mismatch");
      }
      shiftCells(sheet, "row", step.row, -1, moved);
      sheet.rows -= 1;
      return null;
    }
    case "columnInsert": {
      if (step.column > sheet.columns + 1 || sheet.columns + 1 > MAX_SHEET_COLUMNS) {
        return fail("index_out_of_range");
      }
      shiftCells(sheet, "column", step.column, 1, moved);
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
      shiftCells(sheet, "column", step.column, -1, moved);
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
 * JCS bytes of the cells a step takes out of its sheet, read before the step:
 * the cell it replaces or clears, or the row or column it removes.
 */
function bytesTakenOut(sheet: Sheet, step: SheetStep): number {
  switch (step.type) {
    case "cellSet":
    case "cellClear":
      return Object.hasOwn(sheet.cells, step.ref) ? cellBytes(sheet.cells[step.ref]!) : 0;
    case "rowRemove":
    case "columnRemove": {
      const line =
        step.type === "rowRemove"
          ? lineCells(sheet, "row", step.row)
          : lineCells(sheet, "column", step.column);
      let total = 0;
      for (const cell of Object.values(line)) total += cellBytes(cell);
      return total;
    }
    default:
      return 0;
  }
}

/**
 * JCS bytes of a sheet, without writing it out (F4S-REPLAY): its fields with
 * `cells: {}` plus, inside the braces, one `"<ref>":<cell>` per cell joined by
 * commas. A reference is A1 (ASCII), so it takes its length plus two quotes
 * and a colon. The caller keeps the totals up to date step by step: `cells`
 * (the cells' own JCS bytes, which moving a cell does not change), `refs`
 * (the lengths of the references) and `filled` (their number).
 */
function sheetBytes(sheet: Sheet, size: { cells: number; refs: number; filled: number }): number {
  const fields = Buffer.byteLength(canonicalizeJcs({ ...sheet, cells: {} }), "utf8");
  return fields + size.cells + size.refs + 3 * size.filled + Math.max(0, size.filled - 1);
}

/**
 * Whether the draft after one step is a document `validateSheetDocument`
 * accepts, given that it was one before the step (F4S-REPLAY). A step touches
 * one sheet: its fields, and for `cellSet` the one cell it writes. Moving
 * cells by an insert or a removal keeps every other cell valid and inside the
 * new grid (`mutate` bounds the positions), and clearing a cell leaves nothing
 * to check. So the touched sheet's fields and the written cell are validated
 * on their own by the same validator, and what ties sheets together over the
 * whole document: names unique ignoring case, and the filled cell total.
 */
function stillValid(draft: SheetDocument, step: SheetStep, filled: number): boolean {
  const sheet = draft.sheets.find((candidate) => candidate.id === step.sheetId);
  if (sheet === undefined) return false;
  const cells: Record<string, SheetCell> =
    step.type === "cellSet" ? { [step.ref]: sheet.cells[step.ref]! } : {};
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
 * only what it changed is validated and measured, so one event costs about the size of the event, not its steps
 * times the size of the document.
 */
export function applySheetSteps(doc: SheetDocument, steps: readonly SheetStep[]): ApplySheetSteps {
  const valid = validateSheetDocument(doc);
  if (!valid.ok) return { ok: false, error: "document_invalid", index: 0 };
  if (steps.length === 0) return { ok: true, doc: valid.doc };
  const draft = valid.doc; // a fresh copy built by the validator
  // Per sheet: the totals `sheetBytes` reads. Only the sheet a step touches
  // changes them; steps never add or drop a sheet.
  const sizes = new Map<string, { cells: number; refs: number; filled: number }>();
  for (const sheet of draft.sheets) {
    const size = { cells: 0, refs: 0, filled: 0 };
    for (const [ref, cell] of Object.entries(sheet.cells)) {
      size.cells += cellBytes(cell);
      size.refs += ref.length;
      size.filled += 1;
    }
    sizes.set(sheet.id, size);
  }
  const moved: RefTotals = { refs: 0, count: 0 };
  for (let index = 0; index < steps.length; index += 1) {
    const step = steps[index]!;
    const before = draft.sheets.find((sheet) => sheet.id === step.sheetId);
    const takenOut = before === undefined ? 0 : bytesTakenOut(before, step);
    const had =
      before !== undefined &&
      (step.type === "cellSet" || step.type === "cellClear") &&
      Object.hasOwn(before.cells, step.ref);
    moved.count = -1;
    const refused = mutate(draft, step, moved);
    if (refused !== null) return { ok: false, error: refused.error, index };
    const touched = draft.sheets.find((sheet) => sheet.id === step.sheetId)!;
    const size = sizes.get(touched.id)!;
    if (step.type === "cellSet") {
      size.cells += cellBytes(touched.cells[step.ref]!) - takenOut;
      if (!had) {
        size.refs += step.ref.length;
        size.filled += 1;
      }
    } else if (step.type === "cellClear") {
      size.cells -= takenOut;
      size.refs -= step.ref.length;
      size.filled -= 1;
    } else if (moved.count !== -1) {
      size.cells -= takenOut;
      size.refs = moved.refs;
      size.filled = moved.count;
    }
    let bytes = FRAME_BYTES + Math.max(0, draft.sheets.length - 1);
    let filled = 0;
    for (const [id, each] of sizes) {
      bytes += sheetBytes(
        id === touched.id ? touched : draft.sheets.find((sheet) => sheet.id === id)!,
        each,
      );
      filled += each.filled;
    }
    if (!stillValid(draft, step, filled)) return { ok: false, error: "result_invalid", index };
    if (bytes > MAX_SHEET_SNAPSHOT_BYTES) return { ok: false, error: "too_large", index };
  }
  const checked = validateSheetDocument(draft);
  if (!checked.ok) return { ok: false, error: "result_invalid", index: steps.length - 1 };
  return { ok: true, doc: checked.doc };
}
