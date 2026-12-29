// SRV-8F: the student's acceptance of a suggestion, as a pure function over
// the live state (a versioned document, as in live.document.put). It
// returns a new document and the change to record; the document it is given
// is never touched, so a suggestion alone changes neither the work nor its
// hash. The student's client publishes the result with its own PUT, so the
// one writer of the work stays the student (§4.15 invariant 1).
import { resolveTextAnchor, type TextAnchor } from "../index.ts";
import {
  MAX_DOCUMENT_SNAPSHOT_BYTES,
  marksV4Key,
  validateVersionedDocument,
  type CanonicalDocument,
  type DocumentNodeV5,
  type InlineNodeV5,
  type NodeId,
  type VersionedDocument,
} from "../../document/index.ts";
import { canonicalizeJcs } from "../../forensics/index.ts";

import type { Suggestion } from "./suggestion.ts";

/**
 * The recorded change: the student's write, with its origin a teacher's
 * suggestion („izmjena nastavnika”, D-34, D-58). Offsets are UTF-16 units in
 * the text of the node. It holds no person: the author is the stored record's.
 */
export type SuggestionChange = {
  readonly source: "teacher-suggestion";
  readonly suggestionId: string;
  readonly nodeId: NodeId;
  readonly start: number;
  readonly end: number;
  readonly removed: string;
  readonly inserted: string;
};

export type ApplyOutcome<T extends VersionedDocument = VersionedDocument> =
  | {
      readonly ok: true;
      readonly document: T;
      /** The exact JCS text to publish with live.document.put. */
      readonly text: string;
      readonly change: SuggestionChange;
    }
  /** `not_pending`: already accepted or rejected; `missing`/`ambiguous`: no single place. */
  | {
      readonly ok: false;
      readonly reason: "not_pending" | "missing" | "ambiguous" | "invalid" | "too_large";
    };

type TextBlock = { id: NodeId; children: InlineNodeV5[] };

/** Inline atoms have no text offsets; a box exposes its paragraph ids. */
function blockOf(document: VersionedDocument, nodeId: string): TextBlock | undefined {
  for (const node of document.nodes) {
    if (node.type === "box") {
      const paragraph = node.children.find((child) => child.id === nodeId);
      if (paragraph) return paragraph;
    } else if (node.id === nodeId && "children" in node) return node;
  }
  return undefined;
}

const textOf = (block: TextBlock) =>
  block.children.map((child) => (child.type === "text" ? child.text : "")).join("");

/** A text replacement cannot consume a citation, footnote, reference or formula. */
function crossesAtom(children: readonly InlineNodeV5[], start: number, end: number): boolean {
  let offset = 0;
  for (const child of children) {
    if (child.type === "text") offset += child.text.length;
    else if (offset > start && offset < end) return true;
  }
  return false;
}

/** Creation requires the teacher's exact current selection; acceptance may relocate it. */
export function isSuggestionAnchorAt(
  document: VersionedDocument,
  anchor: Omit<TextAnchor, "nodeId"> & { nodeId: string },
): boolean {
  const block = blockOf(document, anchor.nodeId);
  if (!block) return false;
  const text = textOf(block);
  const { startHint: start, endHint: end, quote, prefix, suffix } = anchor;
  return (
    Number.isSafeInteger(start) &&
    Number.isSafeInteger(end) &&
    start >= 0 &&
    end > start &&
    end <= text.length &&
    end - start === quote.length &&
    text.slice(start, end) === quote &&
    text.slice(0, start).endsWith(prefix) &&
    text.startsWith(suffix, end) &&
    !crossesAtom(block.children, start, end)
  );
}

/** [start, end) takes the first removed character's styling, never its paste/import origin. */
function replaceRange(
  children: readonly InlineNodeV5[],
  start: number,
  end: number,
  inserted: string,
): InlineNodeV5[] {
  const pieces: InlineNodeV5[] = [];
  let offset = 0;
  let placed = false;
  for (const child of children) {
    if (child.type !== "text") {
      pieces.push(child);
      continue;
    }
    const from = offset;
    const to = offset + child.text.length;
    offset = to;
    const keep = (text: string) => pieces.push({ type: "text", text, marks: [...child.marks] });
    if (to <= start || from >= end) {
      keep(child.text);
      continue;
    }
    if (from < start) keep(child.text.slice(0, start - from));
    if (!placed) {
      pieces.push({
        type: "text",
        text: inserted,
        marks: child.marks.filter(
          (mark) => mark !== "imported" && (typeof mark === "string" || mark.type !== "paste"),
        ),
      });
      placed = true;
    }
    if (to > end) keep(child.text.slice(end - from));
  }
  // Canonical inline form: no empty text, neighbours with the same marks merged.
  const merged: InlineNodeV5[] = [];
  for (const piece of pieces) {
    if (piece.type === "text" && piece.text.length === 0) continue;
    const last = merged.at(-1);
    if (
      last?.type === "text" &&
      piece.type === "text" &&
      marksV4Key(last.marks) === marksV4Key(piece.marks)
    ) {
      merged[merged.length - 1] = { ...last, text: last.text + piece.text };
    } else merged.push(piece);
  }
  return merged;
}

export function applySuggestion(
  document: CanonicalDocument,
  suggestion: Suggestion,
): ApplyOutcome<CanonicalDocument>;
export function applySuggestion(document: VersionedDocument, suggestion: Suggestion): ApplyOutcome;
export function applySuggestion(document: VersionedDocument, suggestion: Suggestion): ApplyOutcome {
  if (suggestion.state !== "pending") return { ok: false, reason: "not_pending" };
  const { anchor } = suggestion;
  const node = blockOf(document, anchor.nodeId);
  if (node === undefined) return { ok: false, reason: "missing" };
  const nodeText = textOf(node);
  const place = resolveTextAnchor(anchor, node.id, nodeText);
  if (place.status === "missing" || place.status === "ambiguous") {
    return { ok: false, reason: place.status };
  }
  // The best remaining quote might belong to another sentence. To write at a
  // new position require all saved context and something beyond punctuation.
  if (place.status === "moved") {
    const { prefix, suffix } = anchor;
    if (
      !nodeText.slice(0, place.start).endsWith(prefix) ||
      !nodeText.startsWith(suffix, place.end) ||
      !/[\p{L}\p{N}]/u.test(prefix + suffix)
    ) {
      return { ok: false, reason: "missing" };
    }
  }
  if (crossesAtom(node.children, place.start, place.end)) return { ok: false, reason: "invalid" };
  const children = replaceRange(node.children, place.start, place.end, suggestion.text);
  const replace = (block: DocumentNodeV5) =>
    block.id === node.id ? { ...block, children } : block;
  const nodes = document.nodes.map((each) =>
    each.type === "box" ? { ...each, children: each.children.map(replace) } : replace(each),
  );
  const valid = validateVersionedDocument({ ...document, nodes });
  if (!valid.ok) return { ok: false, reason: "invalid" };
  const text = canonicalizeJcs(valid.doc);
  if (new TextEncoder().encode(text).byteLength > MAX_DOCUMENT_SNAPSHOT_BYTES) {
    return { ok: false, reason: "too_large" };
  }
  return {
    ok: true,
    document: valid.doc,
    text,
    change: {
      source: "teacher-suggestion",
      suggestionId: suggestion.suggestionId,
      nodeId: node.id,
      start: place.start,
      end: place.end,
      removed: nodeText.slice(place.start, place.end),
      inserted: suggestion.text,
    },
  };
}

/**
 * NAS-PROTO-PODRIJETLO-SRV: where the inserted text of an applied suggestion
 * stands in the node of the result, in UTF-16 units as the change's offsets
 * (an empty range is a removal). The server records it with the hashes of the
 * states before and after (collaboration.suggestion_application); it is the
 * teacher's origin only once the revision holding exactly that result is
 * bound to it.
 */
export type AppliedRange = {
  readonly nodeId: NodeId;
  readonly start: number;
  readonly end: number;
};

export function appliedRange(change: SuggestionChange): AppliedRange {
  return { nodeId: change.nodeId, start: change.start, end: change.start + change.inserted.length };
}
