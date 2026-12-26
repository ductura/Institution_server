// M8 v1 hashes the reader's entire document v2, including its original node IDs.
// The editor gives the inserted paragraphs new IDs. Never use these as preview IDs.
import { createHash } from "node:crypto";

import {
  canonicalizeJcs,
  isNodeId,
  REVISION_ZERO_V4_JCS,
  REVISION_ZERO_V5_JCS,
  validateVersionedDocument,
  type RichDocument,
} from "../domain/index.ts";

type Input = {
  /** Verified document immediately before this one replayed event. */
  before: RichDocument;
  steps: readonly unknown[];
  /** Ordered IDs of ALL nodes from the server reader, before the web filters empty paragraphs. */
  previewNodeIds: readonly string[];
  /** From the stored v1 manifest for the same preview. */
  contentSha256: string;
};

type Row = Record<string, unknown>;
const row = (v: unknown): v is Row => typeof v === "object" && v !== null && !Array.isArray(v);

// Text marks do not affect UTF-16 positions. Only the last block joins the
// open slice, so its paragraph attributes must match the plain wrapper.
function appendPosition(before: RichDocument): number | null {
  const zero = before.schemaVersion === 4 ? REVISION_ZERO_V4_JCS : REVISION_ZERO_V5_JCS;
  const only = before.nodes.length === 1 ? before.nodes[0] : undefined;
  if (only?.type === "paragraph" && !only.children.length && canonicalizeJcs(before) === zero)
    return 0;
  const last = before.nodes.at(-1);
  if (
    last?.type !== "paragraph" ||
    ("align" in last && last.align !== undefined) ||
    ("indent" in last && last.indent !== undefined)
  )
    return null;
  let size = 0;
  for (const node of before.nodes) {
    if (node.type !== "paragraph" && node.type !== "heading") return null;
    if ("variantGroup" in node && node.variantGroup !== undefined) return null;
    if (!node.children.length) return null;
    for (const run of node.children) {
      if (run.type !== "text" || !run.text.length) return null;
      size += run.text.length;
    }
    size += 2;
  }
  return size - 1;
}

// The M8 v1 DOCX reader emits only these four ordered combinations.
// In a step, unmarked text omits marks. In document v2 it carries [].
const styles = [[], ["bold"], ["italic"], ["bold", "italic"]] as const;

function textRuns(runs: readonly unknown[]) {
  const content = [];
  const children = [];
  let previous: (typeof styles)[number] | undefined;
  let length = 0;
  let hasText = false;
  for (const run of runs) {
    if (!row(run) || run.type !== "text" || typeof run.text !== "string" || !run.text) return null;
    const raw = run.marks;
    if (raw !== undefined && (!Array.isArray(raw) || !raw.length)) return null;
    const marks =
      raw === undefined
        ? styles[0]
        : styles.find(
            (style) =>
              style.length === raw.length &&
              style.every((name, i) => row(raw[i]) && raw[i].type === name),
          );
    if (!marks || previous === marks) return null;
    previous = marks;
    const text = { type: "text", text: run.text };
    content.push(marks.length ? { ...text, marks: marks.map((type) => ({ type })) } : text);
    children.push({ ...text, marks });
    length += run.text.length;
    hasText ||= run.text.trim().length > 0;
  }
  return hasText ? { content, children, length } : null;
}

function paragraphAttrs(version: 4 | 5, nodeId: string | null) {
  return version === 4
    ? { nodeId, variantGroup: null }
    : { nodeId, variantGroup: null, align: null, indent: null };
}

// Rebuild editor defaults separately from the reader's v2 fields. Only a
// heading has a level in v2, even though a v5 list item carries a null level.
function importedBlock(block: Row, version: 4 | 5) {
  const { type } = block;
  const nodeId = null;
  switch (type) {
    case "heading": {
      const level = row(block.attrs) ? block.attrs.level : undefined;
      if (level !== 1 && level !== 2 && level !== 3) return null;
      return { node: { type, level }, attrs: { nodeId, level } };
    }
    case "quote":
      return { node: { type }, attrs: { nodeId } };
    case "bulletItem":
      return { node: { type }, attrs: version === 5 ? { nodeId, level: null } : { nodeId } };
    case "paragraph":
      return { node: { type }, attrs: paragraphAttrs(version, nodeId) };
    default:
      return null;
  }
}

/**
 * Content equality only, after normal replay. The caller still has to verify the
 * receipt, ownership, base revision and single use in the commit transaction.
 * No guess from a prefix, a mark or a nearby confirmation.
 */
export function ordinaryImportContentSha256(input: Input): string | null {
  const { before, steps, previewNodeIds, contentSha256 } = input;
  if (before.schemaVersion !== 4 && before.schemaVersion !== 5) return null;
  const from = appendPosition(before);
  const first = steps[0];
  if (from === null || !row(first) || !row(first.slice) || !Array.isArray(first.slice.content))
    return null;
  const fresh = from === 0;
  const count = previewNodeIds.length;
  const content: unknown[] = first.slice.content;
  if (
    !count ||
    content.length !== count + (fresh ? 0 : 1) ||
    steps.length !== count + (fresh ? 2 : 1)
  )
    return null;
  const blocks: unknown[] = fresh
    ? []
    : [{ type: "paragraph", attrs: paragraphAttrs(before.schemaVersion, before.nodes.at(-1)!.id) }];
  const ids = new Set(before.nodes.map((n) => n.id.toLowerCase()));
  const assignments = [];
  const nodes = [];
  let pos = fresh ? 0 : from + 1;
  for (const [i, id] of previewNodeIds.entries()) {
    const block = content[i + (fresh ? 0 : 1)];
    if (!isNodeId(id) || !row(block) || !Array.isArray(block.content)) return null;
    const shape = importedBlock(block, before.schemaVersion);
    if (!shape) return null;
    const parsed = textRuns(block.content);
    if (!parsed) return null;
    const assign = steps[i + (fresh ? 2 : 1)];
    if (!row(assign) || !isNodeId(assign.value) || ids.has(assign.value.toLowerCase())) return null;
    ids.add(assign.value.toLowerCase());
    assignments.push({ stepType: "attr", attr: "nodeId", pos, value: assign.value });
    blocks.push({ type: shape.node.type, attrs: shape.attrs, content: parsed.content });
    nodes.push({ ...shape.node, id, children: parsed.children });
    pos += parsed.length + 2;
  }
  const slice = fresh ? { content: blocks } : { content: blocks, openStart: 1, openEnd: 1 };
  const expected: unknown[] = [{ stepType: "replace", from, to: from, slice }];
  if (fresh) {
    // Removed-range hashes of the initial empty paragraph in the two editor schemas.
    const removedSha256 =
      before.schemaVersion === 4
        ? "4816c30b2bd2632cb50bc18cb0661dcb951358533a0be388d250479efab2d990"
        : "02d601f6057d3d925e9be17f31b3ad5a5662d8c810e920a51f0775be2f29cce6";
    expected.push({ stepType: "replace", from: pos, to: pos + 2, removedSha256 });
  }
  const doc = { schemaVersion: 2, nodes, sources: [] };
  if (!validateVersionedDocument(doc).ok) return null;
  try {
    // Exact equality also excludes extra runs, marks and unrelated edits.
    if (canonicalizeJcs(steps) !== canonicalizeJcs([...expected, ...assignments])) return null;
    const digest = createHash("sha256").update(canonicalizeJcs(doc)).digest("hex");
    return digest === contentSha256 ? digest : null;
  } catch {
    return null;
  }
}
