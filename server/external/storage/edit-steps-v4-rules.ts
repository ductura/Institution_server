import { Fragment, Schema, type Node as PmNode, type ResolvedPos } from "@tiptap/pm/model";
import { Step } from "@tiptap/pm/transform";

import {
  BLOCK_ATOM_TYPES_V4,
  LIST_ITEM_TYPES,
  canonicalizeJcs,
  EDIT_STEP_FORMAT_V4,
  EvidenceContentNotSupportedV2,
  MARK_V4_ORDER,
  MAX_DOCUMENT_SOURCES,
  parseEditSteps,
  validateVersionedDocument,
  type DocumentCover,
  type DocumentNodeV4,
  type DocumentSource,
  type EditStepBlockV4,
  type EditStepInlineV4,
  type EditStepMarkV4,
  type EditStepSliceV4,
  type EditStepV4,
  type EvidenceEventV3,
  type InlineNodeV4,
  type JcsJsonValue,
  type MarkV4,
} from "../../domain/index.ts";

import { refuse, removedRangeCanonical, type RemovedRangeClaim } from "./edit-steps-v1-rules.ts";

/**
 * Rules of the `ductus-edit-steps-v4` replayer (KR-V4-SRV; contract
 * docs/contracts/document-schema-v4.md §9 and §11, "replay v4"). Shared by
 * any driver like the v1 to v3 rules: no Node module is imported here; the
 * driver checks each claim's hash (`edit-steps-v4-replayer.ts`).
 *
 * The steps of an event are read by the one reader of the format
 * (`parseEditSteps`, domain) and applied with ProseMirror on the v4 schema
 * below, in which every block and atom is a node of the name of its `type`
 * and every field of the document is an attribute of the same name (§9,
 * end). What the v1 to v3 rules check holds here the same way, over a
 * document whose only nesting is a box of paragraphs (§4.3):
 *
 *   1. every position lies in the document and never between the two halves
 *      of a surrogate pair;
 *   2. a range that removes a character, an atom (inline or of a block) or a
 *      whole block carries `removedSha256` and no `structure`, and the hash is
 *      the hash of `removedRangeCanonical` (B-12, §9 t. 4); a range of
 *      boundaries only carries `structure` and no hash;
 *   3. a block keeps its identity: the open sides of a slice repeat, at every
 *      depth, the block they continue, the tail of a divided block is new,
 *      `attr` sets only an id that is `null`, a changed atom of a block is the
 *      same atom (`nodeId` and type, §9 t. 3), and `replaceAround` keeps the
 *      id of the block it changes, wraps whole paragraphs in a new box or
 *      takes a whole box off its paragraphs (§9 t. 5);
 *   4. a step reads back as itself, applies, and changes the document;
 *   5. after each event the document passes `validateVersionedDocument` as
 *      v4, every block has an id and no id repeats (`toCanonical`).
 *
 * The cover changes only by `coverSet` (§9 t. 7), whose old cover is a claim
 * like a removed range; sources change by `sourceSet` and `sourceRemove` as in
 * v2. Marks never stay on an atom (v2 and v3 §3.1), and a code block takes
 * only `paste` and `imported` (§4.2), which ProseMirror itself enforces.
 */

/** The state a v4 replay carries: the ProseMirror document, the sources and the cover. */
export type EditStepsV4Document = {
  readonly doc: PmNode;
  readonly sources: readonly DocumentSource[];
  readonly cover: DocumentCover | null;
};

/** The replay of one event: yields every claim in order, returns the state. */
export type EditStepsV4Run = Generator<RemovedRangeClaim, EditStepsV4Document, void>;

/** The inline atoms of v4 (v3 §3 and §4.1) and their attributes, required first. */
const INLINE_ATOMS: Readonly<Record<string, { required: string[]; optional: string[] }>> = {
  citation: { required: ["sourceId"], optional: ["locator", "rq", "via"] },
  // `content` (v4 §3.3) is an attribute like any other: the run as the document writes it.
  footnote: { required: ["text"], optional: ["content"] },
  crossReference: { required: ["targetId"], optional: [] },
  inlineFormula: { required: ["tex"], optional: [] },
};

const isInlineAtom = (type: unknown): type is string =>
  typeof type === "string" && Object.hasOwn(INLINE_ATOMS, type);

const required = (names: readonly string[]) => names.map((name) => [name, {}] as const);
const optional = (names: readonly string[]) =>
  names.map((name) => [name, { default: null }] as const);
const attrsOf = (req: readonly string[], opt: readonly string[]) =>
  Object.fromEntries([...required(req), ...optional(["nodeId", ...opt])]);

let v4Schema: Schema | null = null;

/**
 * The ProseMirror schema of document v4. The editor v4 (WEB-10C) must use a
 * schema that gives the same JSON, or its steps do not replay (§9, end). Mark
 * types are declared in the canonical order of §3, so ProseMirror sorts a
 * text's marks the way the document writes them.
 */
export function editStepsV4Schema(): Schema {
  if (v4Schema) return v4Schema;
  const inlineAtom = (name: string) => ({
    group: "inline",
    inline: true,
    atom: true,
    attrs: Object.fromEntries([
      ...required(INLINE_ATOMS[name]!.required),
      ...optional(INLINE_ATOMS[name]!.optional),
    ]),
  });
  const textBlock = (content: string, opt: readonly string[] = []) => ({
    group: "block",
    content,
    attrs: attrsOf([], opt),
  });
  const blockAtom = (req: readonly string[], opt: readonly string[] = []) => ({
    group: "block",
    atom: true,
    attrs: attrsOf(req, opt),
  });
  v4Schema = new Schema({
    topNode: "doc",
    nodes: {
      doc: { content: "block+" },
      paragraph: textBlock("inline*", ["variantGroup"]),
      heading: { group: "block", content: "text*", attrs: attrsOf(["level"], []) },
      bulletItem: textBlock("inline*", ["level"]),
      orderedItem: textBlock("inline*", ["level"]),
      quote: textBlock("inline*"),
      codeBlock: {
        ...textBlock("text*", ["caption", "language"]),
        code: true,
        marks: "paste imported",
      },
      box: { group: "block", content: "paragraph+", attrs: attrsOf(["kind"], []) },
      formula: blockAtom(["tex"]),
      pageBreak: blockAtom([]),
      table: blockAtom(
        ["header", "landscape", "rows", "stripes"],
        ["cellFills", "headerFill", "merges", "source", "title"],
      ),
      image: blockAtom(
        ["align", "landscape", "widthPercent"],
        ["attachmentId", "attachmentSha256", "crop", "source", "title"],
      ),
      text: { group: "inline" },
      citation: inlineAtom("citation"),
      footnote: inlineAtom("footnote"),
      crossReference: inlineAtom("crossReference"),
      inlineFormula: inlineAtom("inlineFormula"),
    },
    marks: {
      bold: {},
      italic: {},
      underline: {},
      sup: { excludes: "sup sub" },
      sub: { excludes: "sup sub" },
      highlight: { attrs: { color: {} } },
      lang: { attrs: { lang: {} } },
      link: { attrs: { href: {} } },
      paste: { attrs: { pasteId: {}, sourceId: { default: null } } },
      imported: {},
    },
  });
  return v4Schema;
}

// --- the step form and ProseMirror's JSON -----------------------------------

/** Every attribute of `type` in the schema, `null` where the step leaves it out. */
function filledAttrs(
  spec: Readonly<Record<string, unknown>>,
  given: Readonly<Record<string, unknown>> | undefined,
): Record<string, unknown> {
  return Object.fromEntries(Object.keys(spec).map((name) => [name, given?.[name] ?? null]));
}

function markToPm(mark: EditStepMarkV4): Record<string, unknown> {
  const spec = editStepsV4Schema().marks[mark.type]!.spec.attrs ?? {};
  return Object.keys(spec).length === 0
    ? { type: mark.type }
    : { type: mark.type, attrs: filledAttrs(spec, mark.attrs) };
}

function inlineToPm(node: EditStepInlineV4): Record<string, unknown> {
  if (node.type === "text") {
    return node.marks
      ? { type: "text", text: node.text, marks: node.marks.map(markToPm) }
      : { type: "text", text: node.text };
  }
  const spec = editStepsV4Schema().nodes[node.type]!.spec.attrs ?? {};
  return { type: node.type, attrs: filledAttrs(spec, node as Record<string, unknown>) };
}

function blockToPm(node: EditStepBlockV4): Record<string, unknown> {
  const spec = editStepsV4Schema().nodes[node.type]!.spec.attrs ?? {};
  const json: Record<string, unknown> = { type: node.type, attrs: filledAttrs(spec, node.attrs) };
  if (node.content) {
    json.content = node.content.map((child) =>
      "attrs" in child && !isInlineAtom(child.type)
        ? blockToPm(child as EditStepBlockV4)
        : inlineToPm(child as EditStepInlineV4),
    );
  }
  return json;
}

function sliceToPm(slice: EditStepSliceV4): Record<string, unknown> {
  const first = slice.content[0]!;
  const blocks = "attrs" in first && !isInlineAtom(first.type);
  return {
    content: blocks
      ? (slice.content as EditStepBlockV4[]).map(blockToPm)
      : (slice.content as EditStepInlineV4[]).map(inlineToPm),
    ...(slice.openStart ? { openStart: slice.openStart } : {}),
    ...(slice.openEnd ? { openEnd: slice.openEnd } : {}),
  };
}

type ContentStep = Exclude<EditStepV4, { stepType: "sourceSet" | "sourceRemove" | "coverSet" }>;

/** The step in ProseMirror's JSON: without `removedSha256`, every attribute written. */
function stepToPm(step: ContentStep): Record<string, unknown> {
  switch (step.stepType) {
    case "replace":
      return {
        stepType: "replace",
        from: step.from,
        to: step.to,
        ...(step.slice ? { slice: sliceToPm(step.slice) } : {}),
        ...(step.structure ? { structure: true } : {}),
      };
    case "replaceAround":
      return {
        stepType: "replaceAround",
        from: step.from,
        to: step.to,
        gapFrom: step.gapFrom,
        gapTo: step.gapTo,
        insert: step.insert,
        ...(step.slice ? { slice: sliceToPm(step.slice) } : {}),
        structure: true,
      };
    case "addMark":
    case "removeMark":
      return { stepType: step.stepType, from: step.from, to: step.to, mark: markToPm(step.mark) };
    case "attr":
      return { ...step };
  }
}

/**
 * ProseMirror's JSON of a v4 step in the step form (for the editor's capture,
 * and to check that a step reads back as itself): every `null` attribute is
 * left out except `nodeId`, an inline atom takes its document form and a mark
 * without attributes is `{type}`. Capture adds `removedSha256` itself.
 */
export function editStepJsonV4(pmJson: unknown): unknown {
  if (Array.isArray(pmJson)) return pmJson.map(editStepJsonV4);
  if (typeof pmJson !== "object" || pmJson === null) return pmJson;
  const object = pmJson as Record<string, unknown>;
  const attrs =
    typeof object.attrs === "object" && object.attrs !== null
      ? Object.entries(object.attrs as Record<string, unknown>).filter(
          ([key, value]) => value !== null || key === "nodeId",
        )
      : null;
  if (attrs !== null && isInlineAtom(object.type)) {
    return Object.fromEntries([...attrs, ["type", object.type]]);
  }
  const copy: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(object)) {
    if (key === "attrs") {
      if (attrs !== null && attrs.length > 0) copy.attrs = Object.fromEntries(attrs);
    } else {
      copy[key] = editStepJsonV4(value);
    }
  }
  return copy;
}

// --- checks against the document --------------------------------------------

const isHigh = (unit: number) => unit >= 0xd800 && unit <= 0xdbff;
const isLow = (unit: number) => unit >= 0xdc00 && unit <= 0xdfff;

/** The position exists and does not split a surrogate pair. */
function at(document: PmNode, pos: number): ResolvedPos {
  if (pos > document.content.size) {
    refuse("position_outside_document");
  }
  const resolved = document.resolve(pos);
  const before = resolved.nodeBefore;
  const after = resolved.nodeAfter;
  if (before?.isText && after?.isText) {
    const left = before.text ?? "";
    if (isHigh(left.charCodeAt(left.length - 1)) && isLow((after.text ?? "").charCodeAt(0))) {
      refuse("position_splits_surrogate_pair");
    }
  }
  return resolved;
}

const jcs = (value: unknown) => canonicalizeJcs(value as JcsJsonValue);

/** The written block is `node`: the same type and every attribute the same. */
function sameBlock(written: EditStepBlockV4, node: PmNode): boolean {
  return (
    written.type === node.type.name &&
    jcs(filledAttrs(node.type.spec.attrs ?? {}, written.attrs)) === jcs(node.attrs)
  );
}

/** Whether `from..to` holds a character, an atom or the whole of any block. */
function removesContent(document: PmNode, from: number, to: number): boolean {
  if (document.textBetween(from, to, undefined, "￼").length > 0) {
    return true;
  }
  let whole = false;
  document.nodesBetween(from, to, (node, pos) => {
    whole ||= !node.isText && pos >= from && pos + node.nodeSize <= to;
    return !whole;
  });
  return whole;
}

/** The nodes of an open side, outermost first. */
function chain(slice: EditStepSliceV4, side: "openStart" | "openEnd"): EditStepBlockV4[] {
  const nodes: EditStepBlockV4[] = [];
  let level = slice.content as readonly (EditStepBlockV4 | EditStepInlineV4)[];
  for (let i = 0; i < (slice[side] ?? 0); i += 1) {
    const node = (side === "openStart" ? level[0] : level[level.length - 1]) as EditStepBlockV4;
    nodes.push(node);
    level = node.content ?? [];
  }
  return nodes;
}

function isBlockSlice(slice: EditStepSliceV4): boolean {
  const first = slice.content[0]!;
  return "attrs" in first && !isInlineAtom(first.type);
}

function* checkReplace(
  document: PmNode,
  step: Extract<ContentStep, { stepType: "replace" }>,
): Generator<RemovedRangeClaim, void, void> {
  const $from = at(document, step.from);
  const $to = at(document, step.to);
  if (step.to > step.from) {
    const content = removesContent(document, step.from, step.to);
    if (content !== "removedSha256" in step || content === "structure" in step) {
      refuse("removed_range_record");
    }
    if (content) {
      yield {
        canonical: removedRangeCanonical(document, step.from, step.to),
        recorded: step.removedSha256,
      };
    }
  }
  const slice = step.slice;
  if (!slice || !isBlockSlice(slice)) return;
  const blocks = slice.content as EditStepBlockV4[];
  const only = blocks.length === 1 ? blocks[0]! : null;
  // §9 t. 3: a closed slice of one atom of a block with an id changes that
  // atom; it replaces exactly its one position, and the atom is the same.
  if (
    only !== null &&
    !slice.openStart &&
    !slice.openEnd &&
    BLOCK_ATOM_TYPES_V4.has(only.type) &&
    only.attrs.nodeId !== null
  ) {
    const old = document.nodeAt(step.from);
    if (
      !old ||
      !old.isBlock ||
      !old.isLeaf ||
      step.to !== step.from + 1 ||
      old.type.name !== only.type ||
      old.attrs.nodeId !== only.attrs.nodeId
    ) {
      refuse("not_canonical");
    }
    return;
  }
  // The slice sits at the depth of `$from` less its open start, as
  // ProseMirror places it: at the top level, or among the paragraphs of a box
  // (a split there is open by one). Its open sides continue the blocks around
  // `from` and `to` at the depths below that.
  const starts = chain(slice, "openStart");
  const base = $from.depth - starts.length;
  if (base < 0 || $to.depth - chain(slice, "openEnd").length !== base) {
    refuse("open_start_block");
  }
  starts.forEach((node, i) => {
    if (!sameBlock(node, $from.node(base + i + 1))) refuse("open_start_block");
  });
  chain(slice, "openEnd").forEach((node, i) => {
    const depth = base + i + 1;
    if (starts[i] === node) return;
    const divided = $from.depth >= depth && $from.before(depth) === $to.before(depth);
    if (divided ? node.attrs.nodeId !== null : !sameBlock(node, $to.node(depth))) {
      refuse("open_end_block");
    }
  });
}

function checkReplaceAround(
  document: PmNode,
  step: Extract<ContentStep, { stepType: "replaceAround" }>,
): void {
  const $from = at(document, step.from);
  const $to = at(document, step.to);
  const wrapper = step.slice?.content[0] as EditStepBlockV4 | undefined;
  if (step.gapFrom === step.from) {
    // wrap: whole paragraphs at the top level into a new box (`wrapIn`).
    if ($from.depth !== 0 || $to.depth !== 0) refuse("replace_around_range");
    return;
  }
  const block = document.nodeAt(step.from);
  if (!block || block.isInline || block.isLeaf || step.from + block.nodeSize !== step.to) {
    refuse("replace_around_range");
  }
  if (wrapper === undefined) {
    // lift: a whole box at the top level leaves its paragraphs in place.
    if ($from.depth !== 0 || block.type.name !== "box") refuse("replace_around_range");
    return;
  }
  // markup: the same block, of another type or with other fields.
  if (wrapper.attrs.nodeId !== block.attrs.nodeId) {
    refuse("replace_around_identity");
  }
  if (sameBlock(wrapper, block)) {
    refuse("replace_around_unchanged");
  }
}

function* checkStep(document: PmNode, step: ContentStep): Generator<RemovedRangeClaim, void, void> {
  switch (step.stepType) {
    case "replace":
      return yield* checkReplace(document, step);
    case "replaceAround":
      return checkReplaceAround(document, step);
    case "addMark":
    case "removeMark":
      at(document, step.from);
      at(document, step.to);
      return;
    case "attr": {
      at(document, step.pos);
      const block = document.nodeAt(step.pos);
      if (!block || block.isInline || block.attrs.nodeId !== null) {
        refuse("attr_identity");
      }
    }
  }
}

/** The document with the marks taken off every inline atom (v2 and v3 §3.1). */
function unmarkAtoms(node: PmNode): PmNode {
  if (node.isInline) {
    return !node.isText && node.marks.length > 0 ? node.mark([]) : node;
  }
  if (node.isLeaf) return node;
  let changed = false;
  const children: PmNode[] = [];
  node.forEach((child) => {
    const next = unmarkAtoms(child);
    changed ||= next !== child;
    children.push(next);
  });
  return changed ? node.copy(Fragment.from(children)) : node;
}

function normalizeSliceParagraphVariant(
  node: EditStepBlockV4 | EditStepInlineV4,
): EditStepBlockV4 | EditStepInlineV4 {
  if (!("attrs" in node)) return node;
  const { variantGroup, level, ...attrs } = node.attrs;
  const dropVariant = node.type === "paragraph" && variantGroup === null;
  // The optional list level (§2.3) comes back the same way.
  const dropLevel = LIST_ITEM_TYPES.has(node.type) && level === null;
  return {
    ...node,
    attrs: {
      ...attrs,
      ...(dropVariant || variantGroup === undefined ? {} : { variantGroup }),
      ...(dropLevel || level === undefined ? {} : { level }),
    },
    ...(node.content && { content: node.content.map(normalizeSliceParagraphVariant) }),
  };
}

function stepForRoundtrip(step: ContentStep): unknown {
  const comparison = Object.fromEntries(
    Object.entries(step).filter(([key]) => key !== "removedSha256"),
  );
  if ("slice" in step && step.slice) {
    // Browser splits can include ProseMirror's null default for this optional field.
    // Compare the canonical step shape without changing the recorded evidence.
    comparison.slice = {
      ...step.slice,
      content: step.slice.content.map(normalizeSliceParagraphVariant),
    };
  }
  return comparison;
}

function* applyContentStep(
  document: PmNode,
  step: ContentStep,
): Generator<RemovedRangeClaim, PmNode, void> {
  yield* checkStep(document, step);
  const pmStep = Step.fromJSON(editStepsV4Schema(), stepToPm(step));
  if (jcs(editStepJsonV4(pmStep.toJSON())) !== jcs(stepForRoundtrip(step))) {
    refuse("step_reads_back_differently");
  }
  const result = pmStep.apply(document);
  if (result.failed !== null || !result.doc) {
    refuse("step_does_not_apply");
  }
  if (result.doc.eq(document)) {
    refuse("step_changes_nothing");
  }
  const next = unmarkAtoms(result.doc);
  next.check();
  return next;
}

function* applySourceStep(
  sources: readonly DocumentSource[],
  step: Extract<EditStepV4, { stepType: "sourceSet" | "sourceRemove" }>,
): Generator<RemovedRangeClaim, readonly DocumentSource[], void> {
  const id = step.stepType === "sourceSet" ? step.source.id : step.sourceId;
  const index = sources.findIndex((source) => source.id === id);
  if (step.stepType === "sourceRemove") {
    if (index < 0) refuse("unknown_source");
    yield { canonical: jcs(sources[index]!), recorded: step.removedSha256 };
    return sources.filter((_, i) => i !== index);
  }
  if (index < 0) {
    if ("removedSha256" in step) refuse("removed_range_record");
    if (sources.length >= MAX_DOCUMENT_SOURCES) refuse("too_many_sources");
    return [...sources, step.source];
  }
  if (!("removedSha256" in step)) refuse("removed_range_record");
  const old = jcs(sources[index]!);
  yield { canonical: old, recorded: step.removedSha256 };
  if (jcs(step.source) === old) refuse("step_changes_nothing");
  return sources.map((source, i) => (i === index ? step.source : source));
}

/**
 * §9 t. 7: the old cover is a claim over its JCS, like a replaced source; a
 * step that changes nothing (the same cover, or no cover removed) is refused.
 */
function* applyCoverStep(
  cover: DocumentCover | null,
  step: Extract<EditStepV4, { stepType: "coverSet" }>,
): Generator<RemovedRangeClaim, DocumentCover | null, void> {
  const next = step.cover ?? null;
  if (cover === null) {
    if ("removedSha256" in step) refuse("removed_range_record");
    if (next === null) refuse("not_canonical");
    return next;
  }
  if (!("removedSha256" in step)) refuse("removed_range_record");
  const old = jcs(cover);
  yield { canonical: old, recorded: step.removedSha256 };
  if (next !== null && jcs(next) === old) refuse("not_canonical");
  return next;
}

const KNOWN_TYPES: ReadonlySet<string> = new Set([
  "paragraph",
  "heading",
  "bulletItem",
  "orderedItem",
  "quote",
  "codeBlock",
  "box",
  "text",
  ...BLOCK_ATOM_TYPES_V4,
  ...Object.keys(INLINE_ATOMS),
  ...MARK_V4_ORDER,
]);

const TYPE_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

/**
 * As in v1 to v3 (F-150): true when the refused steps name a node or mark type
 * this replayer knows nowhere, so the event uses content of a later format.
 * Attribute values, a source record and a cover are skipped.
 */
function namesUnknownType(steps: unknown): boolean {
  const pending: unknown[] = [steps];
  while (pending.length > 0) {
    const value = pending.pop();
    if (typeof value !== "object" || value === null) continue;
    for (const key of Object.keys(value)) {
      const own = Object.getOwnPropertyDescriptor(value, key);
      if (
        key === "attrs" ||
        key === "value" ||
        key === "source" ||
        key === "cover" ||
        own === undefined ||
        !("value" in own)
      )
        continue;
      if (key !== "type") pending.push(own.value);
      else if (
        typeof own.value === "string" &&
        TYPE_NAME.test(own.value) &&
        !KNOWN_TYPES.has(own.value)
      )
        return true;
    }
  }
  return false;
}

/** The steps of `event` applied to `state` in order, one claim per removed range or record. */
export function* runEditStepsV4(
  state: EditStepsV4Document,
  event: EvidenceEventV3,
): EditStepsV4Run {
  const parsed = parseEditSteps(EDIT_STEP_FORMAT_V4, event.steps);
  if (!parsed.ok) {
    if (namesUnknownType(event.steps)) {
      throw new EvidenceContentNotSupportedV2(parsed.code);
    }
    refuse(parsed.code);
  }
  let { doc, sources, cover } = state;
  for (const step of parsed.steps) {
    if (step.stepType === "sourceSet" || step.stepType === "sourceRemove") {
      sources = yield* applySourceStep(sources, step);
    } else if (step.stepType === "coverSet") {
      cover = yield* applyCoverStep(cover, step);
    } else {
      doc = yield* applyContentStep(doc, step);
    }
  }
  return { doc, sources, cover };
}

// --- the document and ProseMirror's document --------------------------------

function documentMarkToPm(mark: MarkV4): Record<string, unknown> {
  if (typeof mark === "string") return { type: mark };
  const { type, ...attrs } = mark;
  return markToPm({ type, attrs: attrs as Record<string, string> });
}

function documentInlineToPm(child: InlineNodeV4): Record<string, unknown> {
  if (child.type !== "text") return inlineToPm(child as EditStepInlineV4);
  return child.marks.length > 0
    ? { type: "text", text: child.text, marks: child.marks.map(documentMarkToPm) }
    : { type: "text", text: child.text };
}

function documentBlockToPm(node: DocumentNodeV4): Record<string, unknown> {
  const { type, id, ...rest } = node as DocumentNodeV4 & { children?: unknown[] };
  const { children, ...fields } = rest as Record<string, unknown> & { children?: unknown[] };
  const spec = editStepsV4Schema().nodes[type]!.spec.attrs ?? {};
  const json: Record<string, unknown> = {
    type,
    attrs: filledAttrs(spec, { ...fields, nodeId: id }),
  };
  if (children && children.length > 0) {
    json.content =
      type === "box"
        ? (children as DocumentNodeV4[]).map(documentBlockToPm)
        : (children as InlineNodeV4[]).map(documentInlineToPm);
  }
  return json;
}

/**
 * `load` of the replayer: reads a canonical document v4, or refuses a
 * document of any other version (§9 t. 9).
 */
export function loadEditStepsV4Document(canonical: JcsJsonValue): EditStepsV4Document {
  const valid = validateVersionedDocument(canonical);
  if (!valid.ok || valid.doc.schemaVersion !== 4) {
    refuse("invalid_document");
  }
  const doc = editStepsV4Schema().nodeFromJSON({
    type: "doc",
    content: valid.doc.nodes.map(documentBlockToPm),
  });
  doc.check();
  return { doc, sources: valid.doc.sources, cover: valid.doc.cover ?? null };
}

/** A node's attributes in the document form: every `null` left out, keys sorted. */
function presentAttrs(attrs: Readonly<Record<string, unknown>>): [string, unknown][] {
  return Object.entries(attrs).filter(([key, value]) => key !== "nodeId" && value !== null);
}

function inlineToCanonical(child: PmNode): unknown {
  if (!child.isText) {
    return Object.fromEntries([...presentAttrs(child.attrs), ["type", child.type.name]]);
  }
  return {
    type: "text",
    text: child.text ?? "",
    marks: child.marks.map((mark) => {
      const attrs = presentAttrs(mark.attrs);
      return Object.keys(mark.type.spec.attrs ?? {}).length === 0
        ? mark.type.name
        : Object.fromEntries([...attrs, ["type", mark.type.name]]);
    }),
  };
}

function blockToCanonical(block: PmNode, seen: Set<string>): unknown {
  const id: unknown = block.attrs.nodeId;
  if (typeof id !== "string" || seen.has(id.toLowerCase())) {
    refuse("block_identity");
  }
  seen.add(id.toLowerCase());
  const node: Record<string, unknown> = {
    ...Object.fromEntries(presentAttrs(block.attrs)),
    id,
    type: block.type.name,
  };
  if (block.type.name === "box") {
    const children: unknown[] = [];
    block.forEach((child) => children.push(blockToCanonical(child, seen)));
    node.children = children;
  } else if (block.isTextblock) {
    const children: unknown[] = [];
    block.forEach((child) => children.push(inlineToCanonical(child)));
    node.children = children;
  }
  return node;
}

/** `toCanonical` of the replayer: the canonical document v4, or refuses. */
export function editStepsV4Canonical(state: EditStepsV4Document): JcsJsonValue {
  const seen = new Set<string>();
  const nodes: unknown[] = [];
  state.doc.forEach((block) => nodes.push(blockToCanonical(block, seen)));
  const valid = validateVersionedDocument({
    schemaVersion: 4,
    nodes,
    sources: state.sources,
    ...(state.cover === null ? {} : { cover: state.cover }),
  });
  if (!valid.ok || valid.doc.schemaVersion !== 4) {
    refuse("invalid_document");
  }
  return valid.doc as unknown as JcsJsonValue;
}
