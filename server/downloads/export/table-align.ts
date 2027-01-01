// Where the text of a table cell stands (document v5 §2.11, §2.14, §2.15), for every writer of a
// table: the cell first, then its column or the table, then left and top.
import type { ExportBlock } from "./model.ts";

type TableBlock = Extract<ExportBlock, { kind: "table" }>;
export type CellPlace = {
  readonly horizontal: "left" | "center" | "right";
  readonly vertical: "top" | "center" | "bottom";
};

/** For a merged area ask for its top left cell. */
export function cellPlacesOf(b: TableBlock): (row: number, column: number) => CellPlace {
  const own = new Map(b.cellAligns?.map((cell) => [`${cell.row},${cell.column}`, cell]));
  return (row, column) => {
    const cell = own.get(`${row},${column}`);
    return {
      horizontal: cell?.horizontal ?? b.columnAligns?.[column] ?? "left",
      vertical: cell?.vertical ?? b.verticalAlign ?? "top",
    };
  };
}
