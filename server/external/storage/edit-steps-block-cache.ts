import { Fragment, type Node as PmNode } from "@tiptap/pm/model";

/**
 * IP-17 B: what a replay keeps about the blocks an event did not touch.
 *
 * ProseMirror nodes never change and a step keeps every block it does not
 * touch as the same object, so whatever was worked out for a block still holds
 * for as long as that object is in the document. Only work inside one block is
 * kept. Whatever compares blocks with each other (the order and number of
 * blocks, a repeated block id) is worked out again for every document.
 *
 * Shared with the browser like the rules: no Node module and no domain
 * index is imported here. The kept texts are in `edit-steps-digest.ts`.
 */

/** Top-level blocks that hold no marked atom and passed ProseMirror's `check()`. */
const settled = new WeakSet<PmNode>();

/** Documents whose every block is settled: what `settleBlocks` returned after its loop. */
const settledDocuments = new WeakSet<PmNode>();

/**
 * The document a step produced, with `unmark` applied to each block and
 * checked like `doc.check()`: a block already settled is neither read nor
 * checked again. `before`, when given, is the document the step was applied to.
 */
export function settleBlocks(
  document: PmNode,
  unmark: (block: PmNode) => PmNode = (block) => block,
  before?: PmNode,
): PmNode {
  // Blocks shared with the settled document before the step, at both ends, are
  // settled too: only the blocks between them are looked at.
  const { from, to } =
    before !== undefined && settledDocuments.has(before)
      ? changedBlocks(document, before)
      : { from: 0, to: document.childCount };
  let changed = false;
  const blocks: PmNode[] = [];
  for (let index = from; index < to; index++) {
    const block = document.child(index);
    const next = settled.has(block) ? block : unmark(block);
    changed ||= next !== block;
    blocks.push(next);
  }
  const { content } = document;
  const doc = changed
    ? document.copy(
        Fragment.from([...content.content.slice(0, from), ...blocks, ...content.content.slice(to)]),
      )
    : document;
  // The document's own part of `check()`; when it does not plainly hold, the
  // whole check decides, and reports, as if nothing had been kept.
  if (
    !doc.type.validContent(doc.content) ||
    doc.marks.length > 0 ||
    Object.keys(doc.attrs).length > 0
  ) {
    doc.check();
    return doc;
  }
  for (const block of blocks) {
    if (settled.has(block)) continue;
    block.check();
    settled.add(block);
  }
  settledDocuments.add(doc);
  return doc;
}

type ChangedBlocks = { readonly from: number; readonly to: number; readonly end: number };

/**
 * What was changed: blocks `from` to `to` of `document` stand where blocks
 * `from` to `end` of `before` stood; the others are the same objects.
 */
export function changedBlocks(document: PmNode, before: PmNode): ChangedBlocks {
  const now = document.content.content;
  const old = before.content.content;
  let from = 0;
  let to = now.length;
  let end = old.length;
  while (from < to && from < end && now[from] === old[from]) from++;
  while (to > from && end > from && now[to - 1] === old[end - 1]) {
    to--;
    end--;
  }
  return { from, to, end };
}
