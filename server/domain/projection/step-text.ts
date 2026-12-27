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
 * by cell. A table is known by the place where it stands, never by its id
 * alone: within one event two tables can have the same id.
 *
 * After a gap in the record no table is known to stand. One written again in a
 * single step counts as nothing the first time; one put in anew is compared
 * with its last form before the gap, so it also counts what the gap wrote, or
 * counts as a new table when it had none.
 *
 * The client writes the replacement in one of two ways: one step over the old
 * table, or, for a table at the start of the document, the new table without
 * an id, the removal of the old one next to it and, at the end of the change,
 * the old id given to the new table. Only that last step says that it is the
 * same table, so a table without an id is counted once its id is known.
 *
 * A footnote is one atom too, and has no id: it is known by its place alone,
 * and an edit of it counts only the part of its text that changed. A paste or
 * a drop counts the text of its footnotes whole.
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
const REMOVAL: EventText = { insertedCharacters: 0, removesText: true };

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
    // A row, a column or a merge: a cell that is there as it was moved; of another one what its place did not have.
    const old = new Map<string, number>();
    for (const cell of before.flat()) old.set(cell, (old.get(cell) ?? 0) + 1);
    const other = after.flatMap((row, r) =>
      row.map((cell, c) => {
        const left = old.get(cell) ?? 0;
        if (left > 0) old.set(cell, left - 1);
        return left > 0 ? 0 : cellChange(before[r]?.[c] ?? "", cell).insertedCharacters;
      }),
    );
    return {
      insertedCharacters: other.reduce((sum, count) => sum + count, 0),
      removesText: charactersOf(after) < charactersOf(before),
    };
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
 * Where a position before the step is after it, null when the step removed it. Read for a table or a footnote, which
 * takes one position, so a position at the end of the changed range lies behind it.
 */
function movedBy(step: Step): (position: number) => number | null {
  const from = step.from ?? 0;
  const to = step.to ?? 0;
  const { content = [], openStart = 0, openEnd = 0 } = step.slice ?? {};
  const added = content.reduce((sum, node) => sum + sizeOf(node), 0) - openStart - openEnd;
  const { gapFrom = from, gapTo = to, insert = 0 } = step;
  return (position) => {
    if (position < from) return position;
    if (step.stepType === "replace") return position < to ? null : position + added - (to - from);
    if (position >= to) return position + added - (gapFrom - from) - (to - gapTo);
    return position >= gapFrom && position < gapTo ? position + insert - (gapFrom - from) : null;
  };
}

type Footnote = { position: number; text: string };

const footnoteText = (node: TextNode): string | null =>
  node.type === "footnote" && typeof node.text === "string" ? node.text : null;

/** The footnotes in the nodes, at any depth, in the order of their places from `start` on. */
function footnotesIn(content: readonly TextNode[], start: number): Footnote[] {
  const found: Footnote[] = [];
  let position = start;
  for (const node of content) {
    const text = footnoteText(node);
    if (text !== null) found.push({ position, text });
    else if (node.content) found.push(...footnotesIn(node.content, position + 1));
    position += sizeOf(node);
  }
  return found;
}

/** The footnotes of the chain as last recorded, each by its place. */
class Footnotes {
  /**
   * Those known to stand in the document, parted at the last change: the ones in front of it in their order, and the
   * ones behind it with the nearest last, whose places all lack `offset`. Writing on moves none of them one by one.
   */
  private before: Footnote[] = [];
  private behind: Footnote[] = [];
  private offset = 0;
  /** Whether every step from the start of the chain was read, so every footnote is known. */
  private complete = true;

  /** What was written in a gap of the record is not known, so no footnote is. */
  forget(): void {
    this.before = [];
    this.behind = [];
    this.complete = false;
  }

  /**
   * The text change of one step, from `counted`, which has its footnotes whole. Footnotes the step puts in place of
   * others in a line of text are paired with them in order; with `whole` nothing is compared.
   */
  read(step: Step, whole: boolean, counted: EventText): EventText {
    if (step.stepType !== "replace" && step.stepType !== "replaceAround") return counted;
    const from = step.from ?? 0;
    const to = step.to ?? 0;
    const old = this.shift(step, from, to);
    if (step.stepType !== "replace") return counted;
    const { content = [], openStart = 0 } = step.slice ?? {};
    for (const note of footnotesIn(content, from - openStart)) this.before.push(note);
    if (from === to || step.structure === true) return counted;

    const now = content.map(footnoteText).filter((text) => text !== null);
    const oneForOne = to === from + 1 && content.length === 1 && now.length === 1;
    // After a gap it is not known what stood here, so an edit claims nothing.
    if (!whole && oneForOne && old.length === 0 && !this.complete) return NOTHING;
    const changes = whole
      ? []
      : now.slice(0, old.length).map((text, i) => cellChange(old[i]!, text));
    const kept = changes.reduce(
      (sum, change, i) => sum + characters(now[i]!) - change.insertedCharacters,
      0,
    );
    // Whether anything but footnotes was in the range, or some text of theirs is gone.
    const removesText =
      counted.removesText &&
      (old.length < to - from ||
        old.some((text, i) => (changes[i] ? changes[i].removesText : text !== "")));
    return { insertedCharacters: counted.insertedCharacters - kept, removesText };
  }

  /** Moves the footnotes as the step moves them; returns the texts of those in its range. */
  private shift(step: Step, from: number, to: number): string[] {
    if (this.before.length === 0 && this.behind.length === 0) return [];
    while (this.before.length > 0 && this.before.at(-1)!.position >= from) {
      const { position, text } = this.before.pop()!;
      this.behind.push({ position: position - this.offset, text });
    }
    for (const note of this.takeBehind(from)) this.before.push(note);
    const after = movedBy(step);
    const inRange = this.takeBehind(to);
    for (const { position, text } of inRange) {
      const place = after(position);
      if (place !== null) this.before.push({ position: place, text });
    }
    this.offset += after(to)! - to;
    return inRange.map(({ text }) => text);
  }

  /** Takes out the nearest footnotes behind the last change, up to `limit`. */
  private takeBehind(limit: number): Footnote[] {
    const taken: Footnote[] = [];
    while (this.behind.length > 0 && this.behind.at(-1)!.position + this.offset < limit) {
      const { position, text } = this.behind.pop()!;
      taken.push({ position: position + this.offset, text });
    }
    return taken;
  }
}

/** A table of the document as the steps read so far leave it. */
type Table = { position: number; id: string | null; rows: Rows };

/** A table put in without an id, until the end of its change gives it one. */
type Unnamed = Table & {
  id: null;
  /** The table as it was put in. */
  first: Rows;
  /** What was written in it since. */
  written: EventText;
  /**
   * The table the very next step removed right behind it, or `unknown` when a gap of the record hides what stood there.
   * Only with the id of that table is it the old table, written again.
   */
  behind?: { id: string; rows: Rows } | "unknown";
};

/** The tables of the chain as last recorded. */
class Tables {
  /** The last form of the tables that stood in the document when the record broke off. */
  private readonly beforeGap = new Map<string, Rows>();
  /** The tables with an id that are known to stand in the document, each by its place. */
  private named: (Table & { id: string })[] = [];
  private unnamed: Unnamed[] = [];
  /** Whether every step from the start of the chain was read, so every table is known. */
  private complete = true;
  /** The table put in by the step before this one, when that step did nothing else. */
  private justPut: Unnamed | null = null;
  private readonly footnotes = new Footnotes();

  /** The text change of one event; `whole` when its footnotes count whole. */
  event(steps: readonly Step[], whole: boolean): EventText {
    const parts = steps.map((step) => this.footnotes.read(step, whole, this.read(step)));
    // A table left without an id is a new one.
    parts.push(...this.unnamed.map((table) => inserted(table)));
    this.unnamed = [];
    this.justPut = null;
    return add(parts);
  }

  /** What was written in a gap of the record is not known, so no table is. */
  forget(): void {
    for (const { id, rows } of this.named) this.beforeGap.set(id, rows);
    this.named = [];
    this.complete = false;
    this.footnotes.forget();
  }

  private read(step: Step): EventText {
    const put = this.justPut;
    this.justPut = null;
    if (step.stepType === "attr") return step.attr === "nodeId" ? this.name(step) : NOTHING;
    if (step.stepType !== "replace" && step.stepType !== "replaceAround") return NOTHING;
    const content = step.slice?.content ?? [];
    const from = step.from ?? 0;
    const to = step.to ?? 0;
    const one = to === from + 1 && step.structure !== true;
    const rows = one && content.length === 1 ? rowsOf(content[0]!) : null;
    const written = rows ? this.overwrite(idOf(content[0]!), from, rows) : null;
    if (written) return written;

    const removes = step.stepType === "replace" && step.structure !== true && to > from;
    if (put && one && removes && content.length === 0 && from === put.position + 1) {
      if (this.standsFor(put, from)) return add(this.shift(step));
    }
    const gone = this.shift(step);
    this.remember(content, from - (step.slice?.openStart ?? 0), from === to);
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

  /** The same table written again in its place; null when the step puts a new table there. */
  private overwrite(id: unknown, position: number, rows: Rows): EventText | null {
    if (typeof id === "string") {
      const old = this.named.find((item) => item.position === position);
      if (old?.id === id) {
        const change = tableChange(old.rows, rows);
        old.rows = rows;
        return change;
      }
      // Another table is known there, or this one somewhere else: it is new here.
      const known = [...this.named, ...this.unnamed];
      if (known.some((item) => item.position === position || item.id === id)) return null;
      // While the whole chain is read, a table that is not known there is new too.
      if (this.complete) return null;
      this.keep({ id, position, rows });
      return NOTHING;
    }
    const table = this.unnamed.find((item) => item.position === position);
    if (!table) return null;
    table.written = add([table.written, tableChange(table.rows, rows)]);
    table.rows = rows;
    return NOTHING;
  }

  /** Whether the table just put in may be the one behind it, which this step removes, written again. */
  private standsFor(put: Unnamed, position: number): boolean {
    const earlier = this.unnamed.find((item) => item.position === position);
    if (earlier) {
      // That one had no id yet either: the new one takes its place from its first form on.
      put.first = earlier.first;
      put.written = add([earlier.written, tableChange(earlier.rows, put.rows)]);
      if (earlier.behind) put.behind = earlier.behind;
      this.unnamed.splice(this.unnamed.indexOf(earlier), 1);
      return true;
    }
    const old = this.named.find((item) => item.position === position);
    if (old) put.behind = { id: old.id, rows: old.rows };
    else if (!this.complete) put.behind = "unknown";
    return put.behind !== undefined;
  }

  private name(step: Step): EventText {
    const id = step.value;
    if (typeof id !== "string") return NOTHING;
    const renamed = this.named.find((item) => item.position === step.pos);
    if (renamed) renamed.id = id;
    const at = this.unnamed.findIndex((item) => item.position === step.pos);
    if (at < 0) return NOTHING;
    const table = this.unnamed.splice(at, 1)[0]!;
    const { behind, first, position, rows, written } = table;
    const last = this.beforeGap.get(id);
    this.keep({ id, position, rows });
    if (behind === "unknown") {
      // What the gap wrote in the table is counted here too: the text is new since the last form that is known.
      return last ? add([tableChange(last, first), REMOVAL, written]) : inserted(table);
    }
    if (behind?.id === id) return add([tableChange(behind.rows, first), written]);
    return inserted(table);
  }

  private keep(table: Table & { id: string }): void {
    this.beforeGap.delete(table.id);
    this.named.push(table);
  }

  /** Moves the tables as the step moves them; returns what the removed ones without an id had brought. */
  private shift(step: Step): EventText[] {
    if (this.named.length === 0 && this.unnamed.length === 0) return [];
    const after = movedBy(step);
    const stays = (table: Table): boolean => {
      const position = after(table.position);
      if (position !== null) table.position = position;
      return position !== null;
    };
    this.named = this.named.filter(stays);
    const before = this.unnamed;
    this.unnamed = before.filter(stays);
    return before.filter((table) => !this.unnamed.includes(table)).map((table) => inserted(table));
  }

  private remember(content: readonly TextNode[], start: number, onlyPut: boolean): void {
    let position = start;
    for (const node of content) {
      const rows = rowsOf(node);
      const id = idOf(node);
      if (rows && typeof id === "string") this.keep({ id, position, rows });
      else if (rows) {
        const table: Unnamed = { id: null, position, rows, first: rows, written: NOTHING };
        this.unnamed.push(table);
        if (onlyPut && content.length === 1) this.justPut = table;
      }
      position += sizeOf(node);
    }
  }
}

/** A new table: all its text, and the table it was put in front of is gone, if one was removed for it. */
function inserted({ behind, first, written }: Unnamed): EventText {
  return add([
    { insertedCharacters: charactersOf(first), removesText: behind !== undefined },
    written,
  ]);
}

/**
 * The text change of every event, by segment and event in chain order. The
 * segments must be the chain from its start, or the earlier form of a table or
 * a footnote is not known.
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
      const whole = event.source === "paste" || event.source === "drop";
      return tables.event(event.steps as readonly unknown[] as readonly Step[], whole);
    }),
  );
}
