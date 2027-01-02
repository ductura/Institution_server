/**
 * What the consumers of a canonical document need of v4
 * (docs/contracts/document-schema-v4.md §11) and of v5, which they read as
 * v4 (document-schema-v5.md §8): the text blocks in document order with the
 * paragraphs of a box in place, the word count, the normalization and the
 * comparison without ids. Pure; nothing is mutated, and the version of the
 * document is kept.
 */

import {
  cellCitationsOf,
  MARK_V5_ORDER,
  markV5Type,
  type CanonicalDocumentV4,
  type CanonicalDocumentV5,
  type DocumentNodeV5,
  type InlineNodeV5,
  type MarkV5,
  type RichDocument,
} from "./schema.ts";
import { marksV4Key } from "./validate-marks-v4.ts";

/** A v4 or v5 block that holds inline nodes. */
export type TextBlockNodeV4 = Extract<DocumentNodeV5, { children: InlineNodeV5[] }>;

const BLOCK_ATOMS = new Set(["table", "image", "formula", "pageBreak", "music", "horizontalRule"]);

/**
 * The text blocks of a v4 document in order: a box gives its paragraphs in
 * place, and the atoms of a block (table, image, formula, page break) give
 * none (contract §11).
 */
export function textBlockNodesV4(doc: RichDocument): TextBlockNodeV4[] {
  return (doc.nodes as readonly DocumentNodeV5[]).flatMap((node): TextBlockNodeV4[] => {
    if (node.type === "box") return node.children;
    return BLOCK_ATOMS.has(node.type) ? [] : [node as TextBlockNodeV4];
  });
}

/** The blocks citations stand in, in order: the text blocks, and a table as its cell citations (v5 §2.38). */
export function citingBlocksOf(doc: RichDocument): { children: readonly InlineNodeV5[] }[] {
  type Citing = { children: readonly InlineNodeV5[] };
  return (doc.nodes as readonly DocumentNodeV5[]).flatMap((node): readonly Citing[] =>
    node.type === "table"
      ? [{ children: cellCitationsOf(node) }]
      : textBlockNodesV4({ ...doc, nodes: [node] } as RichDocument),
  );
}

/**
 * Words of the body text (contract §11): paragraphs (in a box too),
 * headings, bullet items and quotes. A code block, a table, an image and a
 * formula add none; every inline atom separates the text on its two sides.
 */
export function documentWordCountV4(doc: RichDocument): number {
  let total = 0;
  for (const node of textBlockNodesV4(doc)) {
    if (node.type === "codeBlock") continue;
    const text = node.children.map((child) => (child.type === "text" ? child.text : " ")).join("");
    total += text.split(/\s+/u).filter((word) => word.length > 0).length;
  }
  return total;
}

/**
 * A copy of a mark whose attribute keys are in sorted order, as the
 * validator writes them, so equal marks always give equal `marksV4Key`.
 */
function sortedMark(mark: MarkV5): MarkV5 {
  if (typeof mark === "string") return mark;
  const entries = Object.entries(mark).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return Object.fromEntries(entries) as MarkV5;
}

/**
 * Marks deduplicated by type, in the canonical order of §3, keys sorted. The
 * order of v5 keeps the order of v4 and adds `strike`, which no valid v4
 * document holds, so one order serves both versions.
 */
function canonicalMarksV4(marks: readonly MarkV5[]): MarkV5[] {
  const byType = new Map<string, MarkV5>();
  for (const mark of marks) {
    if (!byType.has(markV5Type(mark))) byType.set(markV5Type(mark), sortedMark(mark));
  }
  return MARK_V5_ORDER.flatMap((type) => (byType.has(type) ? [byType.get(type)!] : []));
}

function normalizeChildrenV4(children: readonly InlineNodeV5[]): InlineNodeV5[] {
  const result: InlineNodeV5[] = [];
  for (const child of children) {
    if (child.type !== "text") {
      result.push(structuredClone(child));
      continue;
    }
    if (child.text.length === 0) continue;
    const marks = canonicalMarksV4(child.marks);
    const previous = result[result.length - 1];
    if (previous?.type === "text" && marksV4Key(previous.marks) === marksV4Key(marks)) {
      result[result.length - 1] = { type: "text", text: previous.text + child.text, marks };
      continue;
    }
    result.push({ type: "text", text: child.text, marks });
  }
  return result;
}

function normalizeBlockV4(node: DocumentNodeV5): DocumentNodeV5 {
  if (node.type === "box") {
    return { ...node, children: node.children.map((child) => normalizeBlockV4(child)) as never };
  }
  if (!("children" in node)) return structuredClone(node);
  return { ...node, children: normalizeChildrenV4(node.children) } as DocumentNodeV5;
}

/**
 * Joins adjacent text with the same marks (attributes included, in a code
 * block too) and puts marks in canonical order. Atoms of a block, a box's
 * kind and every block field (`align`, `indent` and `level` of v5 too) stay
 * as they are, written or absent.
 */
export function normalizeDocumentV4(doc: CanonicalDocumentV4): CanonicalDocumentV4;
export function normalizeDocumentV4(doc: CanonicalDocumentV5): CanonicalDocumentV5;
export function normalizeDocumentV4(doc: RichDocument): RichDocument;
export function normalizeDocumentV4(doc: RichDocument): RichDocument {
  return {
    schemaVersion: doc.schemaVersion,
    nodes: (doc.nodes as readonly DocumentNodeV5[]).map(normalizeBlockV4),
    sources: structuredClone(doc.sources),
    ...(doc.cover ? { cover: { ...doc.cover } } : {}),
    ...("paragraphStyles" in doc ? { paragraphStyles: structuredClone(doc.paragraphStyles) } : {}),
    ...("formulaMacros" in doc ? { formulaMacros: structuredClone(doc.formulaMacros) } : {}),
  } as RichDocument;
}

/** A copy without the `id` of any block, the paragraphs of a box included. */
export function withoutBlockIdsV4(doc: RichDocument): unknown {
  const strip = (node: DocumentNodeV5): unknown => {
    const rest = Object.fromEntries(Object.entries(node).filter(([key]) => key !== "id"));
    return node.type === "box" ? { ...rest, children: node.children.map(strip) } : rest;
  };
  return { ...doc, nodes: (doc.nodes as readonly DocumentNodeV5[]).map(strip) };
}
