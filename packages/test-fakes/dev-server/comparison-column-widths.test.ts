// ED-POB-64-USPOREDBA-SRV: versions that differ only by the column widths of a
// table, and the answer of work.changes-since-review-structured.get for them.
// Synthetic only: invented ids and filler text.
import { Value } from "@sinclair/typebox/value";
import { describe, expect, it } from "vitest";

import { ROUTES } from "../../../server/contracts/index.ts";
import { compareStructuredSnapshots } from "../../../server/evidence/index.ts";

const TABLE_ID = "aaaaaaaa-0000-4000-8000-000000000001";
const route = ROUTES.find(({ id }) => id === "work.changes-since-review-structured.get")!;
const response = route.responses[0]!.body!;

const version = (columnWidths?: unknown) =>
  JSON.stringify({
    schemaVersion: 5,
    sources: [],
    nodes: [
      {
        id: TABLE_ID,
        type: "table",
        rows: [["A", "B"]],
        header: true,
        stripes: false,
        landscape: false,
        ...(columnWidths === undefined ? {} : { columnWidths }),
      },
    ],
  });

const bodyOf = (blocks: unknown, moves: unknown) => ({
  reviewedRevision: 2,
  reviewedAt: "2026-12-01T10:00:00.000Z",
  currentRevision: 5,
  fromRevision: 2,
  toRevision: 5,
  changed: true,
  blocks,
  moves,
});

describe("structured comparison of column widths", () => {
  it.each([
    ["other widths", [40, 160], [160, 40]],
    ["widths added", undefined, [40, 160]],
    ["widths removed", [40, 160], undefined],
  ])("shows %s as a changed table that the contract accepts", (_name, earlier, later) => {
    const result = compareStructuredSnapshots(version(earlier), version(later), 2, 5);
    if (result.status !== "ok") throw new Error(result.status);

    expect(result.blocks.map((block) => block.change)).toStrictEqual(["removed", "added"]);
    expect(result.blocks[0]).toHaveProperty("kind", "table");
    expect((result.blocks[0] as { columnWidths?: number[] }).columnWidths).toStrictEqual(earlier);
    expect((result.blocks[1] as { columnWidths?: number[] }).columnWidths).toStrictEqual(later);
    expect(result.moves).toMatchObject([{ nodeId: TABLE_ID, state: "changed" }]);
    expect([...Value.Errors(response, bodyOf(result.blocks, result.moves))]).toStrictEqual([]);
  });

  it("shows another look of a table with every field the contract accepts", () => {
    const look = {
      widthPercent: 60,
      align: "center",
      rowHeights: [24],
      columnAligns: ["left", "right"],
      verticalAlign: "center",
      cellAligns: [{ row: 0, column: 1, horizontal: "center", vertical: "top" }],
      lineStyle: "noVertical",
      note: "Podaci su izmišljeni.",
    };
    const other = JSON.parse(version()) as { nodes: object[] };
    other.nodes[0] = { ...other.nodes[0], ...look };
    const result = compareStructuredSnapshots(version(), JSON.stringify(other), 2, 5);
    if (result.status !== "ok") throw new Error(result.status);
    expect(result.blocks[1]).toMatchObject({ change: "added", ...look });
    expect([...Value.Errors(response, bodyOf(result.blocks, result.moves))]).toStrictEqual([]);
  });

  it("leaves a table with the same widths unchanged", () => {
    const result = compareStructuredSnapshots(version([40, 160]), version([40, 160]), 2, 5);
    expect(result).toMatchObject({ status: "ok", blocks: [{ change: "unchanged" }], moves: [] });
  });

  it.each([
    ["no width", []],
    ["a width under 10", [9, 191]],
    ["a fraction", [99.5, 100.5]],
    ["a string", ["100", "100"]],
    ["null", null],
  ])("the contract refuses %s", (_name, columnWidths) => {
    const block = {
      kind: "table",
      rows: [["A", "B"]],
      header: true,
      stripes: false,
      landscape: false,
      change: "added",
      columnWidths,
    };
    expect(Value.Check(response, bodyOf([block], []))).toBe(false);
  });
});
