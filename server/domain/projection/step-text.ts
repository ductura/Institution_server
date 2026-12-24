import { BLOCK_ATOM_TYPES_V4 } from "../document/index.ts";
import type { EvidenceSegment } from "../forensics/index.ts";

/**
 * What each recorded event did to the text (ED-CELIJA-PODRIJETLO-SRV): how
 * many characters it inserted and whether it removed any.
 *
 * A table is one node that holds its cells itself, so writing in a cell
 * replaces the whole table. The step holds the new table and only the hash of
 * the old one, therefore the last recorded form of every table is kept while
 * the chain is read, from the first segment on, and the two are compared cell
 * by cell. A table whose earlier form is not in these segments counts as
 * nothing, and after a gap in the record no earlier form is known: a figure
 * may miss text, it never claims text that was not there.
 *
 * The client writes the replacement in one of two ways: one step over the old
 * table, or, for a table at the start of the document, the new table without
 * an id, the removal of the old one next to it and, at the end of the change,
 * the old id given to the new table. Only that last step says that it is the
 * same table, so a table without an id is counted once its id is known.
 */
export type EventText = { insertedCharacters: number; removesText: boolean };

type Rows = readonly (readonly string[])[];
/** An atom of the document has its fields on the node itself; other blocks have them in `attrs`. */
type TextNode = {
  type?: unknown;
  text?: unknown;
  nodeId?: unknown;
  rows?: unknown;
  attrs?: { nodeId?: unknown; rows?: unknown };
  content?: readonly TextNode[];
};
/** The parts of a step of any text format that are read here. */
type Step = {
  stepType: string;
  from?: number;
  to?: number;
  structure?: true;
  slice?: { content?: readonly TextNode[]; openStart?: number; openEnd?: number };
  gapFrom?: number;
  gapTo?: number;
  insert?: number;
  attr?: unknown;
  pos?: number;
  value?: unknown;
};

const NOTHING: EventText = { insertedCharacters: 0, removesText: false };

/** Unicode code points, as everywhere in the summary. */
const characters = (text: string): number => [...text].length;

function rowsOf(node: TextNode): Rows | null {
  const rows = node.type === "table" ? (node.rows ?? node.attrs?.rows) : undefined;
  return Array.isArray(rows) ? (rows as Rows) : null;
}

const idOf = (node: TextNode): unknown => node.nodeId ?? node.attrs?.nodeId;

const charactersOf = (rows: Rows): number =>
  rows.flat().reduce((sum, cell) => sum + characters(cell), 0);

/** The text of a node and of everything in it; an atom without text of its own is nothing. */
function charactersIn(node: TextNode): number {
  // Text itself, or a footnote, whose `content` says the same text again.
  if (typeof node.text === "string") return characters(node.text);
  const rows = rowsOf(node);
  if (rows) return charactersOf(rows);
  return (node.content ?? []).reduce((sum, child) => sum + charactersIn(child), 0);
}

/** The size of a node in document positions, as ProseMirror counts it. */
function sizeOf(node: TextNode): number {
  if (node.type === "text") return typeof node.text === "string" ? node.text.length : 0;
  // An atom has no `attrs`; a block one written with them is listed.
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
    // A row, a column or a merge: the cells moved, so only what the whole table gained or lost is said.
    const more = charactersOf(after) - charactersOf(before);
    return { insertedCharacters: Math.max(0, more), removesText: more < 0 };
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

/**
 * Where a position before the step is after it, null when the step removed it. Read for a table, which takes one
 * position, so a position at the end of the changed range lies behind it.
 */
function moved(step: Step, position: number): number | null {
  const from = step.from ?? 0;
  const to = step.to ?? 0;
  if (position < from) return position;
  const { content = [], openStart = 0, openEnd = 0 } = step.slice ?? {};
  const added = content.reduce((sum, node) => sum + sizeOf(node), 0) - openStart - openEnd;
  if (step.stepType === "replace") return position < to ? null : position + added - (to - from);
  const { gapFrom = from, gapTo = to, insert = 0 } = step;
  if (position >= to) return position + added - (gapFrom - from) - (to - gapTo);
  return position >= gapFrom && position < gapTo ? position + insert - (gapFrom - from) : null;
}

/** A table put in without an id, until the end of its change gives it one. */
type Unnamed = {
  position: number;
  /** The table as it was put in and as it is now. */
  first: Rows;
  rows: Rows;
  /** What was written in it between the two. */
  written: EventText;
  /** What the step right after it removed next to it: maybe the table it stands for. */
  removed: "nothing" | "one" | "more";
};

/** The tables of the chain as last recorded, by their id. */
class Tables {
  private readonly byId = new Map<string, Rows>();
  /** Whether every step from the start of the chain was read, so an unknown id is a new table. */
  private complete = true;
  private unnamed: Unnamed[] = [];
  /** The table put in by the step before this one, when that step put in nothing else. */
  private justPut: Unnamed | null = null;

  /** The text change of one event. */
  event(steps: readonly Step[]): EventText {
    const parts = steps.map((step) => this.read(step));
    // A table left without an id is a new one.
    parts.push(...this.unnamed.map((table) => this.inserted(table)));
    this.unnamed = [];
    this.justPut = null;
    return add(parts);
  }

  /** What was written in a gap of the record is not known, so no table is. */
  forget(): void {
    this.byId.clear();
    this.complete = false;
  }

  private read(step: Step): EventText {
    if (step.stepType === "attr") return step.attr === "nodeId" ? this.name(step) : NOTHING;
    if (step.stepType !== "replace" && step.stepType !== "replaceAround") return NOTHING;
    const content = step.slice?.content ?? [];
    const from = step.from ?? 0;
    const to = step.to ?? 0;
    const only = content.length === 1 && to === from + 1 ? content[0]! : null;
    const rows = only && step.structure !== true ? rowsOf(only) : null;
    if (rows) return this.overwrite(idOf(only!), from, rows);

    const put = this.justPut;
    this.justPut = null;
    const removes = step.stepType === "replace" && step.structure !== true && to > from;
    if (
      put &&
      removes &&
      content.length === 0 &&
      (from === put.position + 1 || to === put.position)
    ) {
      return this.removeBeside(put, step);
    }
    const gone = this.shift(step);
    this.remember(content, from - (step.slice?.openStart ?? 0));
    return add([
      ...gone,
      {
        // The tables without an id are counted when they get it.
        insertedCharacters: content
          .filter((node) => rowsOf(node) === null || typeof idOf(node) === "string")
          .reduce((sum, node) => sum + charactersIn(node), 0),
        // A `replace` over a range, not a change of structure.
        removesText: removes,
      },
    ]);
  }

  /** One table written over another: the same one, with the cells it has now. */
  private overwrite(id: unknown, position: number, rows: Rows): EventText {
    this.justPut = null;
    if (typeof id === "string") {
      const before = this.byId.get(id);
      this.byId.set(id, rows);
      return before ? tableChange(before, rows) : NOTHING;
    }
    const table = this.unnamed.find((item) => item.position === position);
    if (!table) return NOTHING;
    table.written = add([table.written, tableChange(table.rows, rows)]);
    table.rows = rows;
    return NOTHING;
  }

  /** The removal right after a table was put in, next to it. */
  private removeBeside(put: Unnamed, step: Step): EventText {
    const one = step.to === step.from! + 1;
    const old = one ? this.unnamed.find((item) => item.position === step.from) : undefined;
    if (old) {
      // The table that goes had no id yet either: the new one stands for it from its first form on.
      put.first = old.first;
      put.written = add([old.written, tableChange(old.rows, put.rows)]);
      put.removed = old.removed;
      this.unnamed.splice(this.unnamed.indexOf(old), 1);
    } else {
      put.removed = one ? "one" : "more";
    }
    return add(this.shift(step));
  }

  private name(step: Step): EventText {
    const at = this.unnamed.findIndex((item) => item.position === step.pos);
    if (at < 0 || typeof step.value !== "string") return NOTHING;
    const [table] = this.unnamed.splice(at, 1);
    const before = this.byId.get(step.value);
    this.byId.set(step.value, table!.rows);
    if (table!.removed === "nothing" || (!before && this.complete)) return this.inserted(table!);
    return add([
      // After a gap it is not known whether this is a new table or the one that was there.
      before ? tableChange(before, table!.first) : NOTHING,
      { insertedCharacters: 0, removesText: table!.removed === "more" },
      table!.written,
    ]);
  }

  private inserted({ first, written, removed }: Unnamed): EventText {
    return add([
      { insertedCharacters: charactersOf(first), removesText: removed !== "nothing" },
      written,
    ]);
  }

  /** Moves the tables without an id as the step moves them; returns those it removed. */
  private shift(step: Step): EventText[] {
    const gone: EventText[] = [];
    this.unnamed = this.unnamed.filter((table) => {
      const position = moved(step, table.position);
      if (position === null) gone.push(this.inserted(table));
      else table.position = position;
      return position !== null;
    });
    return gone;
  }

  private remember(content: readonly TextNode[], start: number): void {
    let position = start;
    for (const node of content) {
      const rows = rowsOf(node);
      const id = idOf(node);
      if (rows && typeof id === "string") this.byId.set(id, rows);
      else if (rows) {
        const table: Unnamed = {
          position,
          first: rows,
          rows,
          written: NOTHING,
          removed: "nothing",
        };
        this.unnamed.push(table);
        if (content.length === 1) this.justPut = table;
      }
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
      return tables.event(event.steps as readonly unknown[] as readonly Step[]);
    }),
  );
}
