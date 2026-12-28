// PODRIJETLO-LEKTA-PROVJERA-BEFORE-SRV: the server checks the Lekta changes a
// student records with the ranges of origin of a revision (lektaEdits of
// work.origin-segments.post) against the saved text, and never takes the
// client's word for the replaced text or the range. Pure: the caller reads the
// texts of the revision and of the one before it, and the changes recorded
// for the one before.
//
// A change of revision R stands in a block of R: the range is within the
// block's text. Its replaced text (`before`) must be text that stood at that
// place, which holds in one of two ways:
//
// - new: the change is part of the step from R-1 to R. With every new change
//   of the block undone, `before` lies where R-1 and R agree (the common
//   start or the common end of the block's text), so R-1 has exactly that
//   text at that place;
// - carried: the change already stood in R-1 and was recorded there, at the
//   place it maps to, with the same replaced text. Lekta's own text lies
//   where R-1 and R agree, so it is the same text, and R-1's record was
//   checked in the same way when it was written.
//
// Anything else is refused, the whole record with it.

import { textBlockNodesV4 } from "./consumers-v4.ts";
import { isRichSchemaVersion, type RichDocument, type VersionedDocument } from "./schema.ts";

/** A Lekta change as recorded (evidence.lekta_edit): block, code-point range, replaced text. */
export type LektaChange = {
  readonly blockId: string;
  readonly start: number;
  readonly end: number;
  readonly before: string;
};

type Inline = { readonly type: string; readonly text?: string };
type Block = { readonly id: string; readonly children: readonly Inline[] };

/** The text blocks of a document, the paragraphs of a v4 box in place. */
const blocksOf = (document: VersionedDocument): readonly Block[] =>
  isRichSchemaVersion(document.schemaVersion)
    ? (textBlockNodesV4(document as RichDocument) as readonly Block[])
    : (document.nodes as readonly Block[]);

/**
 * The text of each text block of a document by its node id: its text nodes
 * joined, an inline atom (citation, footnote, cross reference, formula) with
 * no characters, the paragraphs of a v4 box in place. The unit of the ranges
 * of origin (work.origin-segments).
 */
export function blockTextsById(document: VersionedDocument): Map<string, string> {
  const texts = new Map<string, string>();
  for (const node of blocksOf(document)) {
    texts.set(
      node.id,
      node.children.map((child) => (child.type === "text" ? child.text! : "")).join(""),
    );
  }
  return texts;
}

/**
 * The texts of the notes (footnotes) of each text block that has any, by its
 * node id, in the order they stand in the block; only notes are counted, no
 * other atom. A note with formatted content counts by its `text`, so a citation
 * inside it has no characters of its own (ED-POB-37).
 */
export function noteTextsById(document: VersionedDocument): Map<string, string[]> {
  const texts = new Map<string, string[]>();
  for (const node of blocksOf(document)) {
    const notes = node.children.filter((child) => child.type === "footnote");
    if (notes.length > 0) {
      texts.set(
        node.id,
        notes.map((note) => note.text!),
      );
    }
  }
  return texts;
}

export type LektaRevisionTexts = {
  /** The text blocks of the revision the changes are recorded with. */
  readonly current: ReadonlyMap<string, string>;
  /** The text blocks of the revision before it; null when there is none to read. */
  readonly previous: ReadonlyMap<string, string> | null;
  /** The Lekta changes recorded with the revision before it. */
  readonly previousChanges: readonly LektaChange[];
};

/** Whether every change stands in the revision and replaced text that stood there. */
export function lektaChangesHold(
  changes: readonly LektaChange[],
  { current, previous, previousChanges }: LektaRevisionTexts,
): boolean {
  if (changes.length === 0) return true;
  if (previous === null) return false;
  const blocks = new Set(changes.map((change) => change.blockId));
  for (const blockId of blocks) {
    const text = current.get(blockId);
    if (text === undefined) return false;
    const mine = changes
      .filter((change) => change.blockId === blockId)
      .sort((a, b) => a.start - b.start || a.end - b.end);
    const recorded = previousChanges.filter((change) => change.blockId === blockId);
    if (!blockHolds([...text], [...(previous.get(blockId) ?? "")], mine, recorded)) return false;
  }
  return true;
}

/** Whether `a` from `from` holds the code points of `b` from `at` to `at + length`. */
function sameRun(
  a: readonly string[],
  from: number,
  b: readonly string[],
  at: number,
  length: number,
) {
  for (let i = 0; i < length; i += 1) if (a[from + i] !== b[at + i]) return false;
  return true;
}

function blockHolds(
  now: readonly string[],
  before: readonly string[],
  changes: readonly LektaChange[],
  recorded: readonly LektaChange[],
): boolean {
  if (changes.some((change) => change.end > now.length)) return false;
  // A change is taken as carried when R-1 recorded the same replaced text for
  // the same Lekta text; one whose place then does not match is tried as new.
  const carried = new Set(
    changes.filter((change) =>
      recorded.some(
        (old) =>
          old.before === change.before &&
          old.end - old.start === change.end - change.start &&
          old.end <= before.length &&
          sameRun(before, old.start, now, change.start, change.end - change.start),
      ),
    ),
  );
  for (;;) {
    const failed = attempt(now, before, changes, recorded, carried);
    if (failed === "new") return false;
    if (failed.length === 0) return true;
    for (const change of failed) carried.delete(change);
  }
}

/** The carried changes whose place does not match, or "new" when a new change does not hold. */
function attempt(
  now: readonly string[],
  before: readonly string[],
  changes: readonly LektaChange[],
  recorded: readonly LektaChange[],
  carried: ReadonlySet<LektaChange>,
): LektaChange[] | "new" {
  // The block with every new change undone, and where each change stands in it.
  const undone = [...now];
  const places: { change: LektaChange; start: number; end: number }[] = [];
  let shift = 0;
  for (const change of changes) {
    const start = change.start + shift;
    if (carried.has(change)) {
      places.push({ change, start, end: start + change.end - change.start });
      continue;
    }
    const replaced = [...change.before];
    undone.splice(start, change.end - change.start, ...replaced);
    places.push({ change, start, end: start + replaced.length });
    shift += replaced.length - (change.end - change.start);
  }
  // Where the block of R-1 and the undone block agree: a common start and a common end.
  const most = Math.min(undone.length, before.length);
  let head = 0;
  while (head < most && undone[head] === before[head]) head += 1;
  let tail = 0;
  while (
    tail < most - head &&
    undone[undone.length - 1 - tail] === before[before.length - 1 - tail]
  ) {
    tail += 1;
  }
  const failed: LektaChange[] = [];
  for (const { change, start, end } of places) {
    const inHead = end <= head;
    const inTail = start >= undone.length - tail;
    const isCarried = carried.has(change);
    if (!inHead && !inTail) {
      if (!isCarried) return "new";
      failed.push(change);
      continue;
    }
    if (!isCarried) continue;
    const at = inHead ? start : start + before.length - undone.length;
    const length = change.end - change.start;
    const found = recorded.some(
      (old) => old.start === at && old.end === at + length && old.before === change.before,
    );
    if (!found) failed.push(change);
  }
  return failed;
}
