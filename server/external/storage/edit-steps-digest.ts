import { createHash } from "node:crypto";

import { Fragment, type Node as PmNode } from "@tiptap/pm/model";

import {
  canonicalizeJcs,
  type EvidenceDocumentDigestV2,
  type JcsJsonValue,
} from "../../domain/index.ts";

/** How a replayer's state is taken apart into blocks and the rest. */
type BlockwiseState<TState> = {
  /** The replayer's own `toCanonical`: the definition every result equals. */
  toCanonical(state: TState): JcsJsonValue;
  documentOf(state: TState): PmNode;
  /** `state` with another document, everything else as it is. */
  withDocument(state: TState, document: PmNode): TState;
  /** A state of `document` alone, with no sources and no cover. */
  bare(document: PmNode): TState;
};

type BlockText = {
  readonly bytes: Uint8Array;
  /** Ids of the block and of the blocks inside it, in lower case. */
  readonly ids: readonly string[];
};

const encoder = new TextEncoder();
const COMMA = encoder.encode(",");

/**
 * UTF-8 bytes of `canonicalizeJcs(toCanonical(state))`, in parts. The text of
 * a block is made once, by `toCanonical` itself over a document of that block
 * alone. A state that is irregular in any way goes through `toCanonical`
 * whole, so it is refused, or accepted, exactly as without the kept texts.
 */
function blockwiseCanonical<TState extends object>(
  form: BlockwiseState<TState>,
): (state: TState) => readonly Uint8Array[] {
  const texts = new WeakMap<PmNode, BlockText>();

  const blockText = (document: PmNode, block: PmNode): BlockText => {
    const known = texts.get(block);
    if (known) return known;
    const alone = form.toCanonical(form.bare(document.copy(Fragment.from(block))));
    const node = (alone as { nodes: JcsJsonValue[] }).nodes[0]!;
    const ids = [String(block.attrs.nodeId).toLowerCase()];
    block.descendants((child) => {
      if (child.isInline) return false;
      ids.push(String(child.attrs.nodeId).toLowerCase());
      return true;
    });
    const text = { bytes: encoder.encode(canonicalizeJcs(node)), ids };
    texts.set(block, text);
    return text;
  };

  /** The parts, or `null` where the whole document has to be read instead. */
  const inParts = (state: TState): Uint8Array[] | null => {
    const document = form.documentOf(state);
    const first = document.firstChild;
    if (first === null) return null;
    const seen = new Set<string>();
    const nodes: Uint8Array[] = [];
    for (let index = 0; index < document.childCount; index++) {
      const { bytes, ids } = blockText(document, document.child(index));
      for (const id of ids) {
        if (seen.has(id)) return null;
        seen.add(id);
      }
      if (index > 0) nodes.push(COMMA);
      nodes.push(bytes);
    }
    // Everything but the blocks, read by `toCanonical` too.
    const rest = form.toCanonical(
      form.withDocument(state, document.copy(Fragment.from(first))),
    ) as Record<string, JcsJsonValue>;
    const parts: Uint8Array[] = [];
    let text = "{";
    for (const [index, key] of Object.keys(rest).sort().entries()) {
      text += `${index > 0 ? "," : ""}${JSON.stringify(key)}:`;
      if (key === "nodes") {
        parts.push(encoder.encode(`${text}[`), ...nodes);
        text = "]";
      } else {
        text += canonicalizeJcs(rest[key]!);
      }
    }
    parts.push(encoder.encode(`${text}}`));
    return parts;
  };

  return (state) => {
    let parts: Uint8Array[] | null;
    try {
      parts = inParts(state);
    } catch {
      parts = null;
    }
    return parts ?? [encoder.encode(canonicalizeJcs(form.toCanonical(state)))];
  };
}

/**
 * `digest` of a server replayer (IP-17 B): the hash of the canonical document,
 * made from the kept texts of its blocks. The document's text is put together
 * only when it is asked for. The last answer for a state is kept, as v5
 * compares the hash inside `apply` and the replay then asks for it again.
 */
export function blockwiseDigest<TState extends object>(
  form: BlockwiseState<TState>,
): (state: TState) => EvidenceDocumentDigestV2 {
  const canonicalParts = blockwiseCanonical(form);
  const known = new WeakMap<TState, EvidenceDocumentDigestV2>();
  return (state) => {
    const before = known.get(state);
    if (before) return before;
    const parts = canonicalParts(state);
    const hash = createHash("sha256");
    for (const part of parts) hash.update(part);
    const digest: EvidenceDocumentDigestV2 = {
      get canonical() {
        return Buffer.concat(parts).toString("utf8");
      },
      sha256: hash.digest("hex"),
    };
    known.set(state, digest);
    return digest;
  };
}
