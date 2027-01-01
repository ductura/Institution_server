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
  /** Everything in `state` beside the document; parts that never change once made. */
  besideDocument(state: TState): readonly unknown[];
};

type BlockText = {
  readonly bytes: Uint8Array;
  /** Ids of the block, of the blocks inside it and of their footnotes, in lower case. */
  readonly ids: readonly string[];
};

/** The canonical text around the blocks, and what it was made from. */
type RestText = {
  readonly document: PmNode;
  readonly beside: readonly unknown[];
  readonly head: Uint8Array;
  readonly tail: Uint8Array;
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
  /** The last text around the blocks, by the first block it was read with. */
  const rests = new WeakMap<PmNode, RestText>();

  const blockText = (document: PmNode, block: PmNode): BlockText => {
    const known = texts.get(block);
    if (known) return known;
    const alone = form.toCanonical(form.bare(document.copy(Fragment.from(block))));
    const node = (alone as { nodes: JcsJsonValue[] }).nodes[0]!;
    const ids = [String(block.attrs.nodeId).toLowerCase()];
    block.descendants((child) => {
      if (child.isInline) {
        // A footnote of v5 may have an id among those of the blocks (v5 §2.33).
        if (typeof child.attrs.id === "string") ids.push(child.attrs.id.toLowerCase());
        return false;
      }
      ids.push(String(child.attrs.nodeId).toLowerCase());
      return true;
    });
    const text = { bytes: encoder.encode(canonicalizeJcs(node)), ids };
    texts.set(block, text);
    return text;
  };

  /** Everything but the blocks, read by `toCanonical` too, with the first block alone. */
  const restText = (state: TState, document: PmNode, first: PmNode): RestText => {
    const beside = form.besideDocument(state);
    const known = rests.get(first);
    if (
      known !== undefined &&
      known.document.hasMarkup(document.type, document.attrs, document.marks) &&
      known.beside.length === beside.length &&
      known.beside.every((part, index) => part === beside[index])
    ) {
      return known;
    }
    const alone = document.copy(Fragment.from(first));
    const rest = form.toCanonical(form.withDocument(state, alone)) as Record<string, JcsJsonValue>;
    let head = "";
    let text = "{";
    for (const [index, key] of Object.keys(rest).sort().entries()) {
      text += `${index > 0 ? "," : ""}${JSON.stringify(key)}:`;
      if (key === "nodes") {
        head = `${text}[`;
        text = "]";
      } else {
        text += canonicalizeJcs(rest[key]!);
      }
    }
    const made = {
      document: alone,
      beside,
      head: encoder.encode(head),
      tail: encoder.encode(`${text}}`),
    };
    rests.set(first, made);
    return made;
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
    const { head, tail } = restText(state, document, first);
    return [head, ...nodes, tail];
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

const CHUNK_BYTES = 64 * 1024;

/** SHA-256 of the parts one after another; small parts are hashed together. */
function sha256OfParts(parts: readonly Uint8Array[]): string {
  const hash = createHash("sha256");
  const chunk = new Uint8Array(CHUNK_BYTES);
  let filled = 0;
  for (const part of parts) {
    if (filled + part.length > CHUNK_BYTES) {
      hash.update(chunk.subarray(0, filled));
      filled = 0;
    }
    if (part.length > CHUNK_BYTES) {
      hash.update(part);
    } else {
      chunk.set(part, filled);
      filled += part.length;
    }
  }
  return hash.update(chunk.subarray(0, filled)).digest("hex");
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
    const digest: EvidenceDocumentDigestV2 = {
      get canonical() {
        return Buffer.concat(parts).toString("utf8");
      },
      sha256: sha256OfParts(parts),
    };
    known.set(state, digest);
    return digest;
  };
}
