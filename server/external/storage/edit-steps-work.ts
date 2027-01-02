import type { Node as PmNode } from "@tiptap/pm/model";

import { changedBlocks } from "./edit-steps-block-cache.ts";

/**
 * The work of a replay, counted from what it reads and never from a clock:
 * the same segment over the same document always counts the same. One unit is
 * about a nanosecond of a server core; only the sums are ever compared.
 */
const STEP = 30_000;
const STEP_PER_BLOCK = 45;
/** ProseMirror reads the row of blocks more than once when a step changes the row itself. */
const ROW_STEP_PER_BLOCK = 130;
const STEP_PER_NODE = 280;
const STEP_PER_CHARACTER = 0.6;
const CLAIM_PER_CHARACTER = 100;
const EVENT = 50_000;
const EVENT_PER_BLOCK = 500;
const EVENT_PER_CHARACTER = 1;
const WRITTEN_PER_NODE = 2_000;
const WRITTEN_PER_CHARACTER = 18;
const AROUND_PER_CHARACTER = 60;
const RESPELL_PER_BLOCK = 1_500;
const RESPELL_PER_NODE = 1_200;
/** A block is read as a whole as well as its nodes; this many nodes stand for that. */
const NODES_PER_BLOCK = 10;

type Size = { readonly nodes: number; readonly characters: number };

type State = {
  readonly doc: PmNode;
  readonly sources: readonly object[];
  readonly cover: object | null;
  readonly paragraphStyles: object | null;
  readonly formulaMacros: object | null;
  readonly bibliographyGroups: string | null;
};

// A node, a list of sources, paragraph styles or macros and a cover never change, so each is measured once.
const documentSizes = new WeakMap<PmNode, number>();
const blockSizes = new WeakMap<PmNode, Size>();
const jsonSizes = new WeakMap<object, number>();

function jsonSize(value: object): number {
  let size = jsonSizes.get(value);
  if (size === undefined) {
    size = JSON.stringify(value).length;
    jsonSizes.set(value, size);
  }
  return size;
}

function blockSize(block: PmNode): Size {
  const known = blockSizes.get(block);
  if (known) return known;
  let nodes = 0;
  let characters = 0;
  const add = (node: PmNode) => {
    nodes += (node.isBlock ? NODES_PER_BLOCK : 1) + node.marks.length;
    characters += node.text?.length ?? JSON.stringify(node.attrs).length;
    for (const mark of node.marks) characters += JSON.stringify(mark.attrs).length;
  };
  add(block);
  block.descendants(add);
  const size = { nodes, characters };
  blockSizes.set(block, size);
  return size;
}

/** Characters of every block together. */
function documentCharacters(document: PmNode): number {
  let characters = documentSizes.get(document);
  if (characters === undefined) {
    characters = 0;
    for (const block of document.content.content) characters += blockSize(block).characters;
    documentSizes.set(document, characters);
  }
  return characters;
}

/** The work of one step that made `after` of `before`. */
export function stepWork(before: PmNode, after: PmNode, stepType: string): number {
  const { from, to, end } = changedBlocks(after, before);
  const changesRow = stepType === "replaceAround" || after.childCount !== before.childCount;
  let work = STEP + (changesRow ? ROW_STEP_PER_BLOCK : STEP_PER_BLOCK) * after.childCount;
  const add = ({ nodes, characters }: Size) => {
    work += STEP_PER_NODE * nodes + STEP_PER_CHARACTER * characters;
  };
  for (let index = from; index < to; index++) add(blockSize(after.child(index)));
  for (let index = from; index < end; index++) add(blockSize(before.child(index)));
  return work;
}

/** The work of comparing one text of a removed range with its hash. */
export function claimWork(text: string): number {
  return CLAIM_PER_CHARACTER * text.length;
}

/** The work of hashing the document an event ended in, beside its steps. */
export function eventWork(before: State, after: State): number {
  const now = after.doc.content.content;
  const { from, to, end } = changedBlocks(after.doc, before.doc);
  const kept = new Set(before.doc.content.content.slice(from, end));
  let work =
    EVENT + EVENT_PER_BLOCK * now.length + EVENT_PER_CHARACTER * documentCharacters(after.doc);
  const write = ({ nodes, characters }: Size) => {
    work += WRITTEN_PER_NODE * nodes + WRITTEN_PER_CHARACTER * characters;
  };
  for (const block of now.slice(from, to)) if (!kept.has(block)) write(blockSize(block));
  // What stands around the blocks is written again, with the first of them,
  // only when one of the four is another object.
  const first = now[0];
  if (
    first !== undefined &&
    (first !== before.doc.firstChild ||
      after.sources !== before.sources ||
      after.cover !== before.cover ||
      after.paragraphStyles !== before.paragraphStyles ||
      after.formulaMacros !== before.formulaMacros ||
      after.bibliographyGroups !== before.bibliographyGroups)
  ) {
    write(blockSize(first));
    for (const beside of [after.sources, after.cover, after.paragraphStyles, after.formulaMacros]) {
      if (beside !== null) work += AROUND_PER_CHARACTER * jsonSize(beside);
    }
  }
  return work;
}

/** The work of reading `document` in the other spelling of its paragraphs, there and back. */
export function respellWork(document: PmNode, respelled: PmNode): number {
  let work = RESPELL_PER_BLOCK * document.childCount;
  for (const block of respelled.content.content) {
    if (blockSizes.has(block)) continue;
    work += RESPELL_PER_NODE * blockSize(block).nodes;
  }
  return work;
}
