// The text blocks of a reconstructed document and the difference between two
// of them by blocks (SRV-9E, Ductus#2028). A block is one paragraph, heading,
// list item or quote of the canonical document, shown by its kind and plain
// text. The difference is computed on what is shown (kind, heading level,
// text), so a change that adds no character (a mark, a citation of v2 and v3,
// a footnote) is not a difference here. The blocks of v4 and v5 that are not
// one of those four are shown as text too, one block for one node, so a table
// or a numbered list never makes a whole comparison unreadable and a client
// that knows only the four kinds can show it. Another picture is a difference
// even when its texts are the same (IMAGES). Pure: no I/O and no identity.

import {
  canonicalizeJcs,
  type CodeBlockNodeV5,
  type TableNodeV5,
  validateVersionedDocument,
} from "../../domain/index.ts";

/** The most blocks one version may have; a longer document is too large to compare. */
export const MAX_COMPARE_BLOCKS = 5_000;
/** The most cells of the table between the changed middles; beyond it the middle is replaced whole. */
export const MAX_COMPARE_DIFF_CELLS = 4_000_000;

export type CompareBlock =
  | { readonly kind: "paragraph" | "bulletItem" | "quote"; readonly text: string }
  | { readonly kind: "heading"; readonly level: number; readonly text: string };

export type CompareChange = "unchanged" | "removed" | "added";
export type CompareEntry = CompareBlock & { readonly change: CompareChange };

export type StructuredCompareBlock =
  | CompareBlock
  | ({ readonly kind: "table" } & Readonly<Omit<TableNodeV5, "type" | "id" | "lineStyle">> & {
        readonly lineStyle?: "noVertical";
        /** Every other `lineStyle` of the node, apart from the values old clients know. */
        readonly tableBorder?: Exclude<TableNodeV5["lineStyle"], "noVertical">;
      })
  | {
      readonly kind: "codeBlock";
      readonly text: string;
      readonly language?: string;
      readonly caption?: string;
      readonly highlightLines?: CodeBlockNodeV5["highlightLines"];
      readonly origin?: CodeBlockNodeV5["origin"];
      readonly role?: CodeBlockNodeV5["role"];
    };
/**
 * One entry of the structured difference. `blockId` is the id of the node the
 * block is in the version it is shown from (SRV-V21-BLOKID): the earlier one
 * for a removed block, the later one for an added or unchanged block, so it
 * is the id a comment anchor names (`nodeId`). Missing when that node has no
 * id the projection reads.
 */
export type StructuredCompareEntry = StructuredCompareBlock & {
  readonly change: CompareChange;
  readonly blockId?: string;
};

const PLAIN = new Set(["paragraph", "bulletItem", "quote"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The text of one block: its text children joined, a line break as a line feed; other inline nodes add nothing. */
function textOf(children: unknown): string | null {
  if (!Array.isArray(children)) return null;
  let text = "";
  for (const child of children) {
    if (!isRecord(child) || typeof child.type !== "string") return null;
    if (child.type === "text") {
      if (typeof child.text !== "string") return null;
      text += child.text;
    } else if (child.type === "hardBreak") text += "\n";
  }
  return text;
}

/**
 * The blocks of a canonical document (the JCS text a replay ends with), in
 * document order; null when it is not a document of that shape. The replayer
 * has already loaded the document, so null means a shape this reader does
 * not know, never a guess.
 */
export function blocksOf(canonical: string): CompareBlock[] | null {
  let document: unknown;
  try {
    document = JSON.parse(canonical);
  } catch {
    return null;
  }
  if (!isRecord(document) || !Array.isArray(document.nodes)) return null;
  const blocks: CompareBlock[] = [];
  for (const node of document.nodes) {
    const block = textBlockOf(node) ?? plainBlockOf(node);
    if (block === null) return null;
    blocks.push(block);
  }
  return blocks;
}

/**
 * The picture (`attachmentSha256`) of each block that shows an image. The text
 * of an image cannot tell two pictures apart, and an image without texts looks
 * like an empty paragraph, so the difference reads the picture from here. It
 * is kept beside the block and not in it: the answer never carries it.
 */
const IMAGES = new WeakMap<StructuredCompareBlock, string>();

/**
 * The marker and the start of each list item that has them (v5 §2.16, §2.17),
 * kept like the pictures. They are the look of a list, not its text: the
 * difference by blocks never reads them, only `moveSummary` does.
 */
const LIST_LOOKS = new WeakMap<StructuredCompareBlock, string>();

function noteListLook(block: CompareBlock, { listStyle, start }: Record<string, unknown>): void {
  if (listStyle !== undefined || start !== undefined) {
    LIST_LOOKS.set(block, JSON.stringify([listStyle ?? null, start ?? null]));
  }
}

/** The lines of a plain block that are present, one under another. */
const linesOf = (...lines: unknown[]): CompareBlock => ({
  kind: "paragraph",
  text: lines.filter((line) => typeof line === "string" && line !== "").join("\n"),
});

/**
 * A block of v4 or v5 with no kind of its own in the answer, as its text: a
 * numbered item is a list item (its number is counted at display, not
 * stored), a table is its title, its rows with a tab between the cells and
 * its source, and an image is its title, its description and its source. A
 * page break has no text. Null for any other shape.
 */
function plainBlockOf(value: unknown): CompareBlock | null {
  if (!isRecord(value)) return null;
  switch (value.type) {
    case "orderedItem": {
      const text = textOf(value.children);
      if (text === null) return null;
      const block: CompareBlock = { kind: "bulletItem", text };
      noteListLook(block, value);
      return block;
    }
    case "codeBlock": {
      const text = textOf(value.children);
      return text === null ? null : linesOf(value.caption, text);
    }
    case "box": {
      if (!Array.isArray(value.children)) return null;
      const texts = value.children.map((child) =>
        isRecord(child) ? textOf(child.children) : null,
      );
      return texts.includes(null) ? null : linesOf(value.title, ...texts);
    }
    case "table": {
      const { rows } = value;
      if (!Array.isArray(rows)) return null;
      const isRow = (row: unknown): row is string[] =>
        Array.isArray(row) && row.every((cell) => typeof cell === "string");
      return rows.every(isRow)
        ? linesOf(value.title, ...rows.map((row) => row.join("\t")), value.note, value.source)
        : null;
    }
    case "formula":
      return typeof value.tex === "string" ? linesOf(value.tex) : null;
    case "music": {
      const { caption, notation, source } = value;
      return typeof notation === "string" && typeof source === "string"
        ? linesOf(caption, notation, source)
        : null;
    }
    case "image": {
      const block = linesOf(value.title, value.alt, value.source);
      const { attachmentSha256, usageRight, license } = value;
      if (typeof attachmentSha256 === "string") {
        // What the student says about the picture is part of it, without becoming its text.
        IMAGES.set(block, JSON.stringify([attachmentSha256, usageRight, license]));
      }
      return block;
    }
    case "pageBreak":
    case "horizontalRule":
      return linesOf();
    default:
      return null;
  }
}

function textBlockOf(value: unknown): CompareBlock | null {
  if (!isRecord(value) || typeof value.type !== "string") return null;
  const text = textOf(value.children);
  if (text === null) return null;
  if (value.type === "heading" && Number.isSafeInteger(value.level)) {
    return { kind: "heading", level: value.level as number, text };
  }
  if (!PLAIN.has(value.type)) return null;
  const block: CompareBlock = { kind: value.type as "paragraph" | "bulletItem" | "quote", text };
  if (value.type === "bulletItem") noteListLook(block, value);
  return block;
}

/**
 * One block and one slot per top-level node: a table and a code block with
 * their shape, every other node as `blocksOf` shows it.
 */
export function structuredBlocksOf(canonical: string): {
  blocks: StructuredCompareBlock[];
  ids: (string | null)[];
} | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(canonical);
  } catch {
    return null;
  }
  const checked = validateVersionedDocument(parsed);
  if (!checked.ok) return null;

  const blocks: StructuredCompareBlock[] = [];
  const ids: (string | null)[] = [];
  for (const node of checked.doc.nodes) {
    ids.push(node.id);
    if (node.type === "table") {
      const { id, type, ...shape } = node;
      // v4 has no lines to choose.
      const { lineStyle, ...table } = shape as Omit<TableNodeV5, "type" | "id">;
      blocks.push({
        kind: "table",
        ...table,
        ...(lineStyle === "noVertical" ? { lineStyle } : lineStyle && { tableBorder: lineStyle }),
      });
    } else if (node.type === "codeBlock") {
      const { type, id, children, ...code } = node;
      blocks.push({
        kind: "codeBlock",
        text: children.map((child) => child.text).join(""),
        ...code,
      });
    } else {
      const block = textBlockOf(node) ?? plainBlockOf(node);
      if (block === null) return null;
      blocks.push(block);
    }
  }
  return { blocks, ids };
}

const keyOf = (block: StructuredCompareBlock) =>
  block.kind === "table" || block.kind === "codeBlock"
    ? canonicalizeJcs(block)
    : JSON.stringify([
        block.kind,
        block.kind === "heading" ? block.level : 0,
        block.text,
        IMAGES.get(block) ?? null,
      ]);

const entry = <T extends StructuredCompareBlock>(
  block: T,
  change: CompareChange,
  blockId?: string | null,
) => (typeof blockId === "string" ? { ...block, change, blockId } : { ...block, change });

/** The node ids of both versions, one per block; ids of another length are ignored whole. */
type BlockIds = {
  readonly before: readonly (string | null)[];
  readonly after: readonly (string | null)[];
};

/**
 * The difference from `before` to `after` in block order: every block of
 * both, each once, as unchanged, removed or added; a removed block comes
 * before the added ones at the same place. The common start and end are
 * unchanged; the middle between them is the longest common subsequence of
 * blocks when its table has at most `maxCells` cells, and otherwise every
 * block of the middle removed and then added (a correct, longer answer).
 */
export function diffBlocks(
  before: readonly CompareBlock[],
  after: readonly CompareBlock[],
  maxCells: number = MAX_COMPARE_DIFF_CELLS,
): CompareEntry[] {
  return diffProjectedBlocks(before, after, maxCells);
}

/**
 * The difference of `diffBlocks` over structured blocks. With `ids` (the node
 * ids of each version, as `structuredBlocksOf` gives them) every entry also
 * names its node: a removed block by its id in `before`, an added or
 * unchanged block by its id in `after`.
 */
export function diffStructuredBlocks(
  before: readonly StructuredCompareBlock[],
  after: readonly StructuredCompareBlock[],
  ids?: BlockIds,
  maxCells: number = MAX_COMPARE_DIFF_CELLS,
): StructuredCompareEntry[] {
  return diffProjectedBlocks(before, after, maxCells, ids);
}

function diffProjectedBlocks<T extends StructuredCompareBlock>(
  before: readonly T[],
  after: readonly T[],
  maxCells: number,
  ids?: BlockIds,
): (T & { readonly change: CompareChange; readonly blockId?: string })[] {
  const usable = ids?.before.length === before.length && ids.after.length === after.length;
  const was = (i: number) => (usable ? ids.before[i] : undefined);
  const now = (j: number) => (usable ? ids.after[j] : undefined);
  const a = before.map(keyOf);
  const b = after.map(keyOf);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const result = before.slice(0, start).map((block, i) => entry(block, "unchanged", now(i)));
  const n = endA - start;
  const m = endB - start;
  if ((n + 1) * (m + 1) > maxCells) {
    for (let i = start; i < endA; i++) result.push(entry(before[i]!, "removed", was(i)));
    for (let j = start; j < endB; j++) result.push(entry(after[j]!, "added", now(j)));
  } else {
    // lcs[i * (m + 1) + j]: the longest common subsequence of a[start + i..endA) and b[start + j..endB).
    const lcs = new Uint32Array((n + 1) * (m + 1));
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        lcs[i * (m + 1) + j] =
          a[start + i] === b[start + j]
            ? lcs[(i + 1) * (m + 1) + j + 1]! + 1
            : Math.max(lcs[(i + 1) * (m + 1) + j]!, lcs[i * (m + 1) + j + 1]!);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && a[start + i] === b[start + j]) {
        result.push(entry(before[start + i]!, "unchanged", now(start + j)));
        i++;
        j++;
      } else if (j >= m || (i < n && lcs[(i + 1) * (m + 1) + j]! >= lcs[i * (m + 1) + j + 1]!)) {
        result.push(entry(before[start + i]!, "removed", was(start + i)));
        i++;
      } else {
        result.push(entry(after[start + j]!, "added", now(start + j)));
        j++;
      }
    }
  }
  for (let i = endA; i < a.length; i++) {
    result.push(entry(before[i]!, "unchanged", now(i - a.length + b.length)));
  }
  return result;
}

/** Where a block stands: its index in the version and the nearest heading before it (null before any). */
export type BlockPlace = { readonly position: number; readonly heading: string | null };

/**
 * A block of a stable id that is not where it was or not what it was (owner
 * decision of 30. 11. 2026, editor analysis group A). `moved`: the same id and
 * the same shown content at another place (the diff by blocks shows it as a
 * removed block and an added one). `changed`: the same id with another shown
 * content, at whatever place; with `formatting` the text is the same and only
 * the marker or the start of a list item is another. `from` is the place in the
 * reviewed version and `to` the place in the current one.
 */
export type CompareMove = {
  readonly nodeId: string;
  readonly state: "moved" | "changed";
  readonly formatting?: true;
  readonly from: BlockPlace;
  readonly to: BlockPlace;
};

/**
 * The block ids of a canonical document, one per block in the order of
 * `blocksOf` (null for a block with no usable id); null when it is not a
 * document of that shape.
 */
export function blockIdsOf(canonical: string): (string | null)[] | null {
  let document: unknown;
  try {
    document = JSON.parse(canonical);
  } catch {
    return null;
  }
  if (!isRecord(document) || !Array.isArray(document.nodes)) return null;
  const ids: (string | null)[] = [];
  for (const node of document.nodes) {
    if (!isRecord(node)) return null;
    ids.push(
      typeof node.id === "string" && node.id.length > 0 && node.id.length <= 64 ? node.id : null,
    );
  }
  return ids;
}

function placesOf(blocks: readonly StructuredCompareBlock[]): BlockPlace[] {
  let heading: string | null = null;
  return blocks.map((block, position) => {
    const place = { position, heading };
    if (block.kind === "heading") heading = block.text;
    return place;
  });
}

/**
 * The blocks that moved or changed by id between two versions, in the order of
 * the current version. An id that is missing or repeated in either version
 * pairs nothing (no guess). Moved means the same content under the same id
 * is off the longest run of blocks that kept their order.
 */
export function moveSummary(
  before: readonly StructuredCompareBlock[],
  after: readonly StructuredCompareBlock[],
  beforeIds: readonly (string | null)[],
  afterIds: readonly (string | null)[],
): CompareMove[] {
  if (beforeIds.length !== before.length || afterIds.length !== after.length) return [];
  const unique = (ids: readonly (string | null)[]) => {
    const seen = new Map<string, number>();
    const dup = new Set<string>();
    ids.forEach((id, index) => {
      if (id === null) return;
      if (seen.has(id)) dup.add(id);
      else seen.set(id, index);
    });
    for (const id of dup) seen.delete(id);
    return seen;
  };
  const was = unique(beforeIds);
  const now = unique(afterIds);
  if (was.size === 0 || now.size === 0) return [];
  const from = placesOf(before);
  const to = placesOf(after);
  const moves: CompareMove[] = [];
  // Pairs of one id with the same shown content, in the order of the reviewed
  // version: those on the longest increasing run of current positions kept
  // their order, the rest moved. Independent of the diff by blocks, so its
  // size fallback and equal texts under different ids cannot mislead it.
  const same: { i: number; j: number; nodeId: string }[] = [];
  for (const [nodeId, j2] of now) {
    const i2 = was.get(nodeId);
    if (i2 === undefined) continue;
    const [old, current] = [before[i2]!, after[j2]!];
    const place = { from: from[i2]!, to: to[j2]! };
    if (keyOf(old) !== keyOf(current)) moves.push({ nodeId, state: "changed", ...place });
    else if (LIST_LOOKS.get(old) !== LIST_LOOKS.get(current)) {
      moves.push({ nodeId, state: "changed", formatting: true, ...place });
    } else same.push({ i: i2, j: j2, nodeId });
  }
  same.sort((x, y) => x.i - y.i);
  const keptIds = new Set<string>();
  const tails: number[] = []; // index in `same` ending the best run of each length
  const previous: number[] = [];
  same.forEach((pair, k) => {
    let low = 0;
    let high = tails.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (same[tails[mid]!]!.j < pair.j) low = mid + 1;
      else high = mid;
    }
    previous[k] = low > 0 ? tails[low - 1]! : -1;
    tails[low] = k;
  });
  for (let k = tails.length > 0 ? tails[tails.length - 1]! : -1; k >= 0; k = previous[k]!) {
    keptIds.add(same[k]!.nodeId);
  }
  for (const pair of same) {
    if (!keptIds.has(pair.nodeId)) {
      moves.push({
        nodeId: pair.nodeId,
        state: "moved",
        from: from[pair.i]!,
        to: to[pair.j]!,
      });
    }
  }
  return moves.sort((x, y) => x.to.position - y.to.position);
}
