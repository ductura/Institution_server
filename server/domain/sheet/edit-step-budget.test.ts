// F4S-REPLAY: `applySheetSteps` validates and measures the whole spreadsheet
// once per event, not once per step, and still gives the verdict
// `applySheetStep` gives step by step. Invented sheets and texts only.
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";

import { canonicalizeJcs } from "../forensics/index.ts";

import {
  MAX_SHEET_SNAPSHOT_BYTES,
  applySheetStep,
  applySheetSteps,
  formatCellRef,
  parseSheetSteps,
  sheetCellSha256,
  sheetCellsSha256,
  sheetTextSha256,
  validateSheetDocument,
  type ApplySheetSteps,
  type SheetDocument,
  type SheetStep,
} from "./index.ts";

const sheetId = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
const bytes = (doc: SheetDocument) => Buffer.byteLength(canonicalizeJcs(doc), "utf8");

/** One sheet of 199 rows and 26 columns with 3000 invented text cells, about `target` bytes. */
function bigSheet(target: number): SheetDocument {
  const refs: string[] = [];
  for (let row = 1; refs.length < 3000; row += 1) {
    for (let column = 1; column <= 26 && refs.length < 3000; column += 1) {
      refs.push(formatCellRef(column, row)!);
    }
  }
  // `extra` cells get one letter more, so the size meets `target` to the byte.
  const build = (length: number, extra: number): SheetDocument => ({
    schemaVersion: 1,
    kind: "spreadsheet",
    sheets: [
      {
        id: sheetId(1),
        name: "List1",
        rows: 199,
        columns: 26,
        cells: Object.fromEntries(
          refs.map((ref, k) => [
            ref,
            { value: `Izmisljeno ${"a".repeat(length + (k < extra ? 1 : 0))}` },
          ]),
        ),
      },
    ],
  });
  const per = Math.floor((target - bytes(build(0, 0))) / 3000);
  const doc = build(per, target - bytes(build(per, 0)));
  const valid = validateSheetDocument(doc);
  if (!valid.ok) throw new Error(JSON.stringify(valid.errors.slice(0, 3)));
  return valid.doc;
}

/** The step-by-step reference: each step checked on the whole result by `applySheetStep`. */
function stepByStep(doc: SheetDocument, steps: readonly SheetStep[]): ApplySheetSteps {
  let current = doc;
  for (let index = 0; index < steps.length; index += 1) {
    const applied = applySheetStep(current, steps[index]!);
    if (!applied.ok) return { ok: false, error: applied.error, index };
    current = applied.doc;
  }
  return { ok: true, doc: current };
}

function steps(raw: unknown[]): SheetStep[] {
  const parsed = parseSheetSteps(raw);
  if (!parsed.ok) throw new Error(`fixture steps refused: ${parsed.error}`);
  return parsed.steps;
}

describe("applySheetSteps over a large spreadsheet (F4S-REPLAY)", () => {
  it("applies 1000 rowInsert/rowRemove steps over a sheet of about 2 MiB in under 2 s", () => {
    const doc = bigSheet(2_000_000);
    expect(bytes(doc)).toBeGreaterThan(1_900_000);
    expect(bytes(doc)).toBeLessThanOrEqual(MAX_SHEET_SNAPSHOT_BYTES);
    const empty = sheetCellsSha256({});
    const event = steps(
      Array.from({ length: 1000 }, (_, k) =>
        k % 2 === 0
          ? { type: "rowInsert", sheetId: sheetId(1), row: 1 }
          : { type: "rowRemove", sheetId: sheetId(1), row: 1, removedSha256: empty },
      ),
    );
    const started = performance.now();
    const applied = applySheetSteps(doc, event);
    const elapsed = performance.now() - started;
    expect(applied.ok).toBe(true);
    if (applied.ok) expect(canonicalizeJcs(applied.doc)).toBe(canonicalizeJcs(doc));
    expect(elapsed).toBeLessThan(2_000);
  });

  it("refuses a step that crosses the snapshot cap at the same index and code as step by step", () => {
    const doc = bigSheet(MAX_SHEET_SNAPSHOT_BYTES - 200);
    expect(bytes(doc)).toBe(MAX_SHEET_SNAPSHOT_BYTES - 200);
    const ref = Object.keys(doc.sheets[0]!.cells)[0]!;
    const old = doc.sheets[0]!.cells[ref]!;
    const oldText = old.value as string;
    // Same cell, longer text: the document grows by exactly the added letters.
    const room = MAX_SHEET_SNAPSHOT_BYTES - bytes(doc);
    const fits = oldText.length + room;
    expect(fits).toBeLessThanOrEqual(1000);
    const outcomes: string[] = [];
    for (const length of [fits - 1, fits, fits + 1, fits + 2]) {
      const value = `${oldText}${"b".repeat(length - oldText.length)}`;
      const event = steps([
        { type: "cellSet", sheetId: sheetId(1), ref, value, replacedSha256: sheetCellSha256(old) },
        {
          type: "cellSet",
          sheetId: sheetId(1),
          ref,
          value: "Kratko",
          replacedSha256: sheetCellSha256({ value }),
        },
      ]);
      const incremental = applySheetSteps(doc, event);
      expect(incremental).toEqual(stepByStep(doc, event));
      outcomes.push(incremental.ok ? "ok" : `${incremental.error}@${incremental.index}`);
    }
    expect(outcomes).toEqual(["ok", "ok", "too_large@0", "too_large@0"]);
  });

  it("refuses the 3001st filled cell as step by step does", () => {
    const doc = bigSheet(1_000_000);
    const event = steps([{ type: "cellSet", sheetId: sheetId(1), ref: "Z199", value: 1 }]);
    expect(applySheetSteps(doc, event)).toEqual(stepByStep(doc, event));
    expect(applySheetSteps(doc, event)).toMatchObject({
      ok: false,
      error: "result_invalid",
      index: 0,
    });
  });
});

describe("applySheetSteps gives the step-by-step verdict", () => {
  const two: SheetDocument = {
    schemaVersion: 1,
    kind: "spreadsheet",
    sheets: [
      {
        id: sheetId(1),
        name: "List1",
        rows: 2,
        columns: 2,
        cells: { ["A1"]: { value: "Izmisljeno" }, ["B2"]: { value: 2 } },
      },
      { id: sheetId(2), name: "Drugi", rows: 1, columns: 1, cells: {} },
    ],
  };

  it("agrees with step by step on random events", async () => {
    const pick = fc.record({
      kind: fc.integer({ min: 0, max: 7 }),
      sheet: fc.integer({ min: 1, max: 2 }),
      at: fc.integer({ min: 1, max: 3 }),
      ref: fc.constantFrom("A1", "B2", "A2", "C1", "C3"),
      value: fc.oneof(
        fc.constantFrom<string | number>("Tekst", "", "\u0000", -0, 0, 1.5, "drugi", "LIST1"),
        fc.string({ maxLength: 4 }),
      ),
      name: fc.constantFrom("List1", "list1", "Drugi", "Treći", " Razmak", "a:b"),
    });
    await fc.assert(
      fc.property(fc.array(pick, { minLength: 1, maxLength: 20 }), (picks) => {
        // Each step is built over the reference's document at that point, so hashes mostly match.
        let current: SheetDocument = two;
        const raw: unknown[] = [];
        for (const p of picks) {
          const sheet = current.sheets.find((each) => each.id === sheetId(p.sheet));
          const cells = sheet?.cells ?? {};
          const line = (axis: "row" | "column") =>
            Object.fromEntries(
              Object.entries(cells).filter(([ref]) => {
                const match = /^([A-Z]+)(\d+)$/.exec(ref)!;
                return axis === "row"
                  ? Number(match[2]) === p.at
                  : match[1]!.charCodeAt(0) - 64 === p.at;
              }),
            );
          const id = sheetId(p.sheet);
          const has = Object.hasOwn(cells, p.ref);
          const step = [
            {
              type: "cellSet",
              sheetId: id,
              ref: p.ref,
              value: p.value,
              ...(has ? { replacedSha256: sheetCellSha256(cells[p.ref]!) } : {}),
            },
            {
              type: "cellClear",
              sheetId: id,
              ref: p.ref,
              removedSha256: has ? sheetCellSha256(cells[p.ref]!) : "0".repeat(64),
            },
            { type: "rowInsert", sheetId: id, row: p.at },
            {
              type: "rowRemove",
              sheetId: id,
              row: p.at,
              removedSha256: sheetCellsSha256(line("row")),
            },
            { type: "columnInsert", sheetId: id, column: p.at },
            {
              type: "columnRemove",
              sheetId: id,
              column: p.at,
              removedSha256: sheetCellsSha256(line("column")),
            },
            {
              type: "sheetRename",
              sheetId: id,
              name: p.name,
              replacedSha256: sheetTextSha256(sheet?.name ?? ""),
            },
            {
              type: "cellSet",
              sheetId: id,
              ref: p.ref,
              formula: "=A1+1",
              ...(has ? { replacedSha256: sheetCellSha256(cells[p.ref]!) } : {}),
            },
          ][p.kind]!;
          raw.push(step);
          const parsedOne = parseSheetSteps([step]);
          if (parsedOne.ok) {
            const next = applySheetStep(current, parsedOne.steps[0]!);
            if (next.ok) current = next.doc;
          }
        }
        const parsed = parseSheetSteps(raw);
        fc.pre(parsed.ok);
        if (!parsed.ok) return;
        expect(applySheetSteps(two, parsed.steps)).toEqual(stepByStep(two, parsed.steps));
      }),
      { numRuns: 400 },
    );
  });

  it("refuses removing the last row, then putting one back, as step by step does", () => {
    const event = steps([
      { type: "rowRemove", sheetId: sheetId(2), row: 1, removedSha256: sheetCellsSha256({}) },
      { type: "rowInsert", sheetId: sheetId(2), row: 1 },
    ]);
    expect(applySheetSteps(two, event)).toEqual(stepByStep(two, event));
    expect(applySheetSteps(two, event)).toMatchObject({
      ok: false,
      error: "result_invalid",
      index: 0,
    });
  });

  it("refuses a name that differs from another sheet's only by case, then is renamed back", () => {
    const event = steps([
      {
        type: "sheetRename",
        sheetId: sheetId(2),
        name: "LIST1",
        replacedSha256: sheetTextSha256("Drugi"),
      },
      {
        type: "sheetRename",
        sheetId: sheetId(2),
        name: "Drugi",
        replacedSha256: sheetTextSha256("LIST1"),
      },
    ]);
    expect(applySheetSteps(two, event)).toEqual(stepByStep(two, event));
    expect(applySheetSteps(two, event)).toMatchObject({
      ok: false,
      error: "result_invalid",
      index: 0,
    });
  });
});

// F4S-V4-REPLAY: a row or column step costs the grid, not the cells of the sheet.
describe("applySheetSteps moves no cell for a row or column step (F4S-V4-REPLAY)", () => {
  const doc = bigSheet(2_000_000);
  const empty = sheetCellsSha256({});
  const fastest = (run: () => void, times: number) => {
    let best = Number.POSITIVE_INFINITY;
    for (let k = 0; k < times; k += 1) {
      const started = performance.now();
      run();
      best = Math.min(best, performance.now() - started);
    }
    return best;
  };

  it.each(["row", "column"] as const)(
    "applies 1000 %s inserts and removals at about the cost of one call",
    (axis) => {
      // A column can be inserted only below 26 columns: drop the last one first.
      const start: SheetDocument =
        axis === "row"
          ? doc
          : {
              ...doc,
              sheets: [
                {
                  ...doc.sheets[0]!,
                  columns: 25,
                  cells: Object.fromEntries(
                    Object.entries(doc.sheets[0]!.cells).filter(([ref]) => !ref.startsWith("Z")),
                  ),
                },
              ],
            };
      const event = steps(
        Array.from({ length: 1000 }, (_, k) =>
          axis === "row"
            ? k % 2 === 0
              ? { type: "rowInsert", sheetId: sheetId(1), row: 1 }
              : { type: "rowRemove", sheetId: sheetId(1), row: 1, removedSha256: empty }
            : k % 2 === 0
              ? { type: "columnInsert", sheetId: sheetId(1), column: 1 }
              : { type: "columnRemove", sheetId: sheetId(1), column: 1, removedSha256: empty },
        ),
      );
      const applied = applySheetSteps(start, event);
      expect(applied.ok).toBe(true);
      if (applied.ok) expect(canonicalizeJcs(applied.doc)).toBe(canonicalizeJcs(start));
      const one = fastest(() => applySheetSteps(start, event.slice(0, 2)), 3);
      const all = fastest(() => applySheetSteps(start, event), 2);
      // Moving every cell on each step made this about 8 times one call.
      expect(all).toBeLessThan(3 * one);
    },
  );

  it("counts the longer references after an insert against the snapshot cap as step by step does", () => {
    // About 116 filled rows: an insert at row 1 moves rows 9 and 99 to 10 and 100,
    // 26 cells each, so the document grows by exactly 52 bytes.
    const outcomes: string[] = [];
    for (const room of [51, 52]) {
      const near = bigSheet(MAX_SHEET_SNAPSHOT_BYTES - room);
      const event = steps([{ type: "rowInsert", sheetId: sheetId(1), row: 1 }]);
      const incremental = applySheetSteps(near, event);
      expect(incremental).toEqual(stepByStep(near, event));
      outcomes.push(incremental.ok ? "ok" : `${incremental.error}@${incremental.index}`);
    }
    expect(outcomes).toEqual(["too_large@0", "ok"]);
  });

  it("gives the step-by-step document for cells written, cleared and moved together", () => {
    const small: SheetDocument = {
      schemaVersion: 1,
      kind: "spreadsheet",
      sheets: [
        {
          id: sheetId(1),
          name: "List1",
          rows: 12,
          columns: 4,
          cells: { ["A9"]: { value: "Izmisljeno" }, ["C10"]: { value: 3 }, ["D12"]: { value: 4 } },
        },
      ],
    };
    const event = steps([
      { type: "rowInsert", sheetId: sheetId(1), row: 9 },
      { type: "cellSet", sheetId: sheetId(1), ref: "B9", value: "Novo" },
      { type: "columnInsert", sheetId: sheetId(1), column: 1 },
      {
        type: "cellClear",
        sheetId: sheetId(1),
        ref: "D11",
        removedSha256: sheetCellSha256({ value: 3 }),
      },
      {
        type: "rowRemove",
        sheetId: sheetId(1),
        row: 10,
        removedSha256: sheetCellsSha256({ ["B10"]: { value: "Izmisljeno" } }),
      },
      {
        type: "columnRemove",
        sheetId: sheetId(1),
        column: 2,
        removedSha256: sheetCellsSha256({}),
      },
    ]);
    const incremental = applySheetSteps(small, event);
    expect(incremental).toEqual(stepByStep(small, event));
    expect(incremental.ok).toBe(true);
  });
});
