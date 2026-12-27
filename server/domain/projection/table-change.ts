/** What a change did to the text: how many characters came, and whether any went. */
export type EventText = { insertedCharacters: number; removesText: boolean };

type Rows = readonly (readonly string[])[];
type Merge = { row: number; column: number; rowSpan: number; columnSpan: number };
/** The text of a table's cells, and which of them stand as one. */
export type Grid = { rows: Rows; merges: readonly Merge[] };

/** A cell that changed: its text before and after. */
type Edit = readonly [before: string, after: string];
type Axis = "row" | "column";

export const NOTHING: EventText = { insertedCharacters: 0, removesText: false };

/** Unicode code points, as everywhere in the summary. */
export const characters = (text: string): number => [...text].length;

export const charactersOf = ({ rows }: Grid): number =>
  rows.flat().reduce((sum, cell) => sum + characters(cell), 0);

export function add(parts: readonly EventText[]): EventText {
  return parts.reduce(
    (sum, part) => ({
      insertedCharacters: sum.insertedCharacters + part.insertedCharacters,
      removesText: sum.removesText || part.removesText,
    }),
    NOTHING,
  );
}

/** What one text gained and lost: the part between its unchanged start and end. */
export function textChange(before: string, after: string): EventText {
  const old = [...before];
  const now = [...after];
  let start = 0;
  while (start < old.length && start < now.length && old[start] === now[start]) start += 1;
  let end = 0;
  while (
    end < old.length - start &&
    end < now.length - start &&
    old[old.length - 1 - end] === now[now.length - 1 - end]
  )
    end += 1;
  return {
    insertedCharacters: now.length - start - end,
    removesText: old.length - start - end > 0,
  };
}

/**
 * What the text of a table gained and lost between two of its forms, by the
 * rules of the web's replay (replay-tables.ts, #3402). Moving text is neither:
 * cells that are merged or split, whole rows or columns in another order, and
 * cells that only moved because a row or a column came or went. A row in
 * another place is no move when the change is `pasted`: pasted text is new
 * also where it says what another row said.
 */
export function tableChange(before: Grid, after: Grid, pasted: boolean): EventText {
  const sameGrid =
    before.rows.length === after.rows.length &&
    before.rows.every((row, index) => row.length === after.rows[index]!.length);
  const edits = sameGrid ? editsInPlace(before, after, pasted) : editsInNewGrid(before, after);
  return add(edits.map(([was, is]) => textChange(was, is)));
}

const placeOf = (row: number, column: number): string => `${row}:${column}`;
const nameOf = (merge: Merge): string =>
  [merge.row, merge.column, merge.rowSpan, merge.columnSpan].join();

function editsInPlace(before: Grid, after: Grid, pasted: boolean): readonly Edit[] {
  const joined = joinedCells(before, after);
  const split = joinedCells(after, before);
  const inPlace = after.rows.flatMap((row, r) =>
    row.flatMap((text, c): Edit[] => {
      const parted = split.get(placeOf(r, c));
      const edit: Edit =
        joined.get(placeOf(r, c)) ??
        (parted ? [parted[1], parted[0]] : [before.rows[r]![c]!, text]);
      return edit[0] === edit[1] ? [] : [edit];
    }),
  );
  // One changed cell is an edit of it. Lines moved only when that leaves fewer changed cells.
  if (pasted || inPlace.length < 2) return inPlace;
  return (["row", "column"] as const)
    .map((axis) => editsOfMovedLines(before, after, axis))
    .reduce<readonly Edit[]>(
      (best, edits) => (edits && edits.length < best.length ? edits : best),
      inPlace,
    );
}

/**
 * The cells of the merges `whole` has and `parts` has not. Their texts stand
 * joined in the first one, without the spaces at their edges as the editor
 * joins them: only those spaces went, and only the joining ones came.
 */
function joinedCells(parts: Grid, whole: Grid): Map<string, Edit> {
  const joined = new Map<string, Edit>();
  const old = new Set(parts.merges.map(nameOf));
  for (const merge of whole.merges) {
    if (old.has(nameOf(merge))) continue;
    const { row, column, rowSpan, columnSpan } = merge;
    const inside = ({ rows }: Grid) =>
      rows.slice(row, row + rowSpan).flatMap((cells) => cells.slice(column, column + columnSpan));
    const cells = inside(parts);
    const texts = cells.map((text) => text.trim()).filter((text) => text !== "");
    const [first, ...covered] = inside(whole);
    // Something else was written in it too.
    if (first !== texts.join(" ") || covered.some((text) => text !== "")) continue;
    const edges = cells.map((text) =>
      text.trim() === ""
        ? text
        : text.slice(0, text.length - text.trimStart().length) + text.slice(text.trimEnd().length),
    );
    whole.rows.slice(row, row + rowSpan).forEach((line, r) =>
      line.slice(column, column + columnSpan).forEach((_, c) => {
        joined.set(placeOf(row + r, column + c), ["", ""]);
      }),
    );
    joined.set(placeOf(row, column), [edges.join(""), " ".repeat(Math.max(0, texts.length - 1))]);
  }
  return joined;
}

/** The rows or the columns of a table: the texts of each, and a key that also has its parts of merges. */
function linesOf({ rows, merges }: Grid, axis: Axis): { key: string; texts: readonly string[] }[] {
  const parts = rows.map((row) => row.map(() => ""));
  for (const { row, column, rowSpan, columnSpan } of merges) {
    parts.slice(row, row + rowSpan).forEach((line, r) => {
      const end = Math.min(column + columnSpan, line.length);
      for (let c = column; c < end; c += 1) line[c] = [r, c - column, rowSpan, columnSpan].join();
    });
  }
  const lines = (grid: Rows): Rows =>
    axis === "row" ? grid : (grid[0] ?? []).map((_, c) => grid.map((line) => line[c] ?? ""));
  const shapes = lines(parts);
  return lines(rows).map((texts, n) => ({ key: JSON.stringify([texts, shapes[n]]), texts }));
}

/**
 * The changed cells when whole rows (or columns) stand in another order: each
 * is compared with itself, wherever it stood. Undefined when no line with text
 * is found whole in another place, or the merges did not go with their lines.
 */
function editsOfMovedLines(before: Grid, after: Grid, axis: Axis): Edit[] | undefined {
  const old = linesOf(before, axis);
  const now = linesOf(after, axis);
  /** For every line now, the place where it stood; -1 while it is not found. */
  const from = now.map(({ key }, n) => (old[n]!.key === key ? n : -1));
  const left = new Map<string, number[]>();
  old.forEach(({ key }, n) => {
    if (from[n] !== -1) return;
    const same = left.get(key);
    if (same) same.push(n);
    else left.set(key, [n]);
  });
  let moved = false;
  now.forEach(({ key, texts }, n) => {
    if (from[n] !== -1) return;
    from[n] = left.get(key)?.shift() ?? -1;
    if (from[n] !== -1 && texts.some((text) => text !== "")) moved = true;
  });
  if (!moved) return undefined;
  // The lines that are not found whole were changed too; they keep their order.
  const rest = [...left.values()].flat().sort((a, b) => a - b);
  const stood = from.map((at) => (at === -1 ? rest.shift()! : at));
  const place = new Map(stood.map((at, n) => [at, n]));
  const carried = before.merges.map((merge) => ({ ...merge, [axis]: place.get(merge[axis])! }));
  const names = (merges: readonly Merge[]): string => merges.map(nameOf).sort().join(";");
  if (names(carried) !== names(after.merges)) return undefined;
  return now.flatMap(({ texts }, n) =>
    texts.flatMap((text, i): Edit[] => {
      const was = old[stood[n]!]!.texts[i]!;
      return was === text ? [] : [[was, text]];
    }),
  );
}

/**
 * The changed cells when a row or a column came or went. A cell that is there
 * as it was has only moved; another one is compared with what its place had,
 * unless that is what moved.
 */
function editsInNewGrid(before: Grid, after: Grid): Edit[] {
  const left = new Map<string, string[]>();
  before.rows.forEach((row, r) =>
    row.forEach((text, c) => {
      if (text === "") return;
      const same = left.get(text);
      if (same) same.push(placeOf(r, c));
      else left.set(text, [placeOf(r, c)]);
    }),
  );
  const fresh: [place: string, text: string][] = [];
  after.rows.forEach((row, r) =>
    row.forEach((text, c) => {
      if (text !== "" && left.get(text)?.shift() === undefined) fresh.push([placeOf(r, c), text]);
    }),
  );
  const gone = new Map([...left].flatMap(([text, places]) => places.map((at) => [at, text])));
  const edits = fresh.map(([place, text]): Edit => {
    const was = gone.get(place) ?? "";
    gone.delete(place);
    return [was, text];
  });
  return [...edits, ...[...gone.values()].map((text): Edit => [text, ""])];
}
