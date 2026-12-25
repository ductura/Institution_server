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

/**
 * The document a step produced, with `unmark` applied to each block and
 * checked like `doc.check()`: a block already settled is neither read nor
 * checked again.
 */
export function settleBlocks(
  document: PmNode,
  unmark: (block: PmNode) => PmNode = (block) => block,
): PmNode {
  let changed = false;
  const blocks: PmNode[] = [];
  document.forEach((block) => {
    const next = settled.has(block) ? block : unmark(block);
    changed ||= next !== block;
    blocks.push(next);
  });
  const doc = changed ? document.copy(Fragment.from(blocks)) : document;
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
  return doc;
}
