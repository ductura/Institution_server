import { BLOCK_ATOM_TYPES_V4 } from "../document/index.ts";
import type { EvidenceSegment } from "../forensics/index.ts";

/**
 * What each recorded event did to the text (ED-CELIJA-PODRIJETLO-SRV): how
 * many characters it inserted and whether it removed any.
 *
 * A table is one node whose cells are in its attributes, so writing in a cell
 * replaces the whole table. The step holds the new table and only the hash of
 * the old one, therefore the last recorded form of every table is kept while
 * the chain is read, from the first segment on, and the two are compared cell
 * by cell. A table whose earlier form is not in these segments counts as
 * nothing, and after a gap in the record no earlier form is known: a figure
 * may miss text, it never claims text that was not there.
 */
export type EventText = { insertedCharacters: number; removesText: boolean };

type Rows = readonly (readonly string[])[];
type TextNode = {
  type?: unknown;
  text?: unknown;
  attrs?: { nodeId?: unknown; rows?: unknown };
  content?: readonly TextNode[];
};
/** The parts of a step of any text format that are read here. */
type Step = {
  stepType: string;
  from?: number;
  to?: number;
  structure?: true;
  slice?: { content?: readonly TextNode[]; openStart?: number };
  attr?: unknown;
  pos?: number;
  value?: unknown;
};

const NOTHING: EventText = { insertedCharacters: 0, removesText: false };

/** Unicode code points, as everywhere in the summary. */
const characters = (text: string): number => [...text].length;

function rowsOf(node: TextNode): Rows | null {
  const rows = node.type === "table" ? node.attrs?.rows : undefined;
  return Array.isArray(rows) ? (rows as Rows) : null;
}

/** The text of a node and of everything in it; an atom without text of its own is nothing. */
function charactersIn(node: TextNode): number {
  // Text itself, or a footnote, whose `content` says the same text again.
  if (typeof node.text === "string") return characters(node.text);
  const rows = rowsOf(node);
  if (rows) return rows.flat().reduce((sum, cell) => sum + characters(cell), 0);
  return (node.content ?? []).reduce((sum, child) => sum + charactersIn(child), 0);
}

/** The size of a node in document positions, as ProseMirror counts it. */
function sizeOf(node: TextNode): number {
  if (node.type === "text") return typeof node.text === "string" ? node.text.length : 0;
  // An atom: an inline one has no `attrs`, a block one is listed.
  if (node.attrs === undefined || BLOCK_ATOM_TYPES_V4.has(String(node.type))) return 1;
  return (node.content ?? []).reduce((sum, child) => sum + sizeOf(child), 0) + 2;
}

/** What one cell gained and lost: the part between its unchanged start and end. */
function cellChange(before: string, after: string): EventText {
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

function tableChange(before: Rows, after: Rows): EventText {
  const sameGrid =
    before.length === after.length &&
    before.every((row, index) => row.length === after[index]!.length);
  if (!sameGrid) {
    // A row, a column or a merge: the cells moved, so only text that is gone is said.
    const total = (rows: Rows) => rows.flat().reduce((sum, cell) => sum + characters(cell), 0);
    return { insertedCharacters: 0, removesText: total(after) < total(before) };
  }
  return add(before.flatMap((row, r) => row.map((cell, c) => cellChange(cell, after[r]![c]!))));
}

function add(parts: readonly EventText[]): EventText {
  return parts.reduce(
    (sum, part) => ({
      insertedCharacters: sum.insertedCharacters + part.insertedCharacters,
      removesText: sum.removesText || part.removesText,
    }),
    NOTHING,
  );
}

/** The tables of the chain as last recorded, by their id. */
class Tables {
  private readonly byId = new Map<string, Rows>();
  /** Tables just inserted, by position: a new node gets its id in the `attr` step after it. */
  private unnamed = new Map<number, Rows>();

  read(step: Step): EventText {
    if (step.stepType === "attr") {
      const rows = step.attr === "nodeId" ? this.unnamed.get(step.pos ?? -1) : undefined;
      if (rows && typeof step.value === "string") this.byId.set(step.value, rows);
      return NOTHING;
    }
    if (step.stepType !== "replace" && step.stepType !== "replaceAround") return NOTHING;
    const content = step.slice?.content ?? [];
    const from = step.from ?? 0;
    const to = step.to ?? 0;
    const only = content.length === 1 && to === from + 1 ? content[0]! : null;
    const rows = only && step.structure !== true ? rowsOf(only) : null;
    const id = only?.attrs?.nodeId;
    if (rows && typeof id === "string") {
      const before = this.byId.get(id);
      this.byId.set(id, rows);
      return before ? tableChange(before, rows) : NOTHING;
    }
    this.remember(content, from - (step.slice?.openStart ?? 0));
    return {
      insertedCharacters: content.reduce((sum, node) => sum + charactersIn(node), 0),
      // A `replace` over a range, not a change of structure.
      removesText: step.stepType === "replace" && step.structure !== true && to > from,
    };
  }

  /** What was written in a gap of the record is not known, so no table is. */
  forget(): void {
    this.byId.clear();
    this.unnamed.clear();
  }

  private remember(content: readonly TextNode[], start: number): void {
    this.unnamed = new Map();
    let position = start;
    for (const node of content) {
      const rows = rowsOf(node);
      const id = node.attrs?.nodeId;
      if (rows && typeof id === "string") this.byId.set(id, rows);
      else if (rows) this.unnamed.set(position, rows);
      position += sizeOf(node);
    }
  }
}

/**
 * The text change of every event, by segment and event in chain order. The
 * segments must be the chain from its start, or a table's earlier form is not
 * known.
 */
export function eventTexts(segments: readonly EvidenceSegment[]): EventText[][] {
  const tables = new Tables();
  let last: EvidenceSegment["events"][number] | undefined;
  return segments.map((segment) =>
    segment.events.map((event) => {
      const continues =
        event.sequence === (last?.sequence ?? 0) + 1 &&
        (last === undefined || event.beforeDocumentHash === last.afterDocumentHash);
      if (!continues) tables.forget();
      last = event;
      return add(
        (event.steps as readonly unknown[] as readonly Step[]).map((step) => tables.read(step)),
      );
    }),
  );
}
