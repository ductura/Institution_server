/**
 * Serialised form of one editing step, shared by the client and the server.
 *
 * Pure: no DOM, no editor library, no clock, no I/O. The editor's capture and
 * the server's replayer both read steps through `parseEditStep`, so neither
 * can accept a shape the other does not know.
 *
 * The shape is the JSON that ProseMirror's own steps serialise to, narrowed
 * to what the F1 schema can produce (paragraph, heading 1-3, bullet item,
 * quote, text, bold, italic), plus `removedSha256` on a step that removes content. Everything
 * else is refused, never guessed:
 *   - every object has a closed set of keys, so an unknown field, a
 *     `__proto__` or `constructor` key and any time field (owner decision 6:
 *     steps carry no time) have nowhere to sit;
 *   - an accepted step is written the way ProseMirror would write it back:
 *     optional parts are absent rather than empty, `false` or `0`, text
 *     nodes that ProseMirror would join are already joined, and a slice is
 *     never empty;
 *   - where two forms of the same change can be told apart without the
 *     document, one of them is refused: a block made by a slice carries no id
 *     (owner decision 3: the id comes from an `attr` step), `structure` on an
 *     insertion stands only on a split, one block open on both sides is written
 *     as text, and a change of a block's type is written as `replaceAround`.
 *     The same goes for a step that no document can make right (see
 *     `replaceShape`): a range the slice cannot fit, `structure` over text or
 *     a whole block, and a slice that puts back the boundary its range removes.
 *     This does not make every change have one form. The rest needs the
 *     document and is the replayer's job (listed in the description of #213):
 *     the block on an open side of a slice, the range of a mark step, a range
 *     that removes and re-inserts the same block boundary;
 *   - positions are non-negative safe integers; whether they lie inside a
 *     document is the replayer's check, because only it holds the document;
 *   - text is well-formed Unicode without NUL and is never normalised: the
 *     hash covers exactly what was recorded.
 *
 * The result is a fresh copy built from known fields only, with keys in
 * sorted order, so `JSON.stringify` of it is already its RFC 8785 form.
 */

import { isPlainObject } from "../json/index.ts";
import { isAllowedText, isAllowedTrimmedText } from "./forbidden.ts";
import {
  CITATION_ADDED_FIELDS_V5,
  CITATION_LOCATOR_KINDS,
  CITATION_PURPOSES,
  isHeadingLevel,
  isMark,
  isPlainBlockType,
  isCrossReferenceForm,
  isCrossReferenceTarget,
  isRequestId,
  isSourceId,
  MARK_ORDER,
  LAYOUT_BLOCKS,
  MARK_V4_ORDER,
  MARK_V5_ORDER,
  MAX_CITATION_AFFIX_CODE_POINTS,
  MAX_CITATION_ALSO,
  MAX_CITATION_LOCATOR_CODE_POINTS,
  MAX_CITATION_VIA_CODE_POINTS,
  MAX_FOOTNOTE_TEXT_CODE_POINTS,
  type CrossReferenceForm,
  type DocumentCover,
  type BibliographyGroups,
  type FormulaMacro,
  type ParagraphStyle,
  type DocumentSource,
  type DocumentSourceV5,
  FIELD_KINDS,
  type FieldNode,
  type HardBreakNode,
  type HeadingLevel,
  type Mark,
  type MarkV4Type,
  type MarkV5Type,
  type NodeId,
  type PlainBlockType,
  type RequestId,
  type RichSchemaVersion,
  type SourceId,
} from "./schema.ts";
import type { ValidationError, ValidationErrorCode } from "./validate.ts";
import { validateSources } from "./validate-sources.ts";
import { validateCover } from "./validate-image-v4.ts";
import { validateFormulaMacros } from "./validate-macros-v5.ts";
import { validateParagraphStyles } from "./validate-paragraph-styles-v5.ts";
import { TABLE_ADDED_FIELDS_V5 } from "./validate-table-v4.ts";
import { validateRichDocument } from "./validate-v4.ts";

/** Value of `captureContext.transactionFormat` for this step format. */
export const EDIT_STEP_FORMAT_V1 = "ductus-edit-steps-v1" as const;

/**
 * Steps on a document of schema version 2 (docs/contracts/document-schema-v2.md
 * §5): the v1 steps, whose slices may also hold citations, plus `sourceSet`
 * and `sourceRemove`. Revision zero of a work decides which format it uses
 * (§5.4); `parseEditSteps` only reads the one it is told.
 */
export const EDIT_STEP_FORMAT_V2 = "ductus-edit-steps-v2" as const;

/**
 * Steps on a document of schema version 3 (docs/contracts/document-schema-v3.md
 * §5): the v2 steps, whose slices may also hold a footnote, a cross reference
 * and a citation with `via` and `rq`. A change of an atom's attributes is a
 * `replace` of its one position; `attr` still sets only a block's `nodeId`.
 */
export const EDIT_STEP_FORMAT_V3 = "ductus-edit-steps-v3" as const;

/**
 * Steps on a document of schema version 4 (docs/contracts/document-schema-v4.md
 * §9): the v3 steps over the blocks, atoms and marks of v4, a slice open to
 * the depth of a paragraph in a box, the three `replaceAround` forms of a
 * changed, wrapped or unwrapped block, and `coverSet`. Read by
 * `parseEditStepsV4` (below), the only reader of the format.
 */
export const EDIT_STEP_FORMAT_V4 = "ductus-edit-steps-v4" as const;

/**
 * Steps on a document of schema version 5 (docs/contracts/document-schema-v5.md
 * §9): the v4 format over the fields and marks of v5. A paragraph's `align`
 * and `indent` and a list item's `level` change by `replaceAround`, `strike`
 * by `addMark` and `removeMark`. Read by `parseEditStepsV5`.
 */
export const EDIT_STEP_FORMAT_V5 = "ductus-edit-steps-v5" as const;

export const EDIT_STEP_TYPES = [
  "replace",
  "replaceAround",
  "addMark",
  "removeMark",
  "attr",
] as const;

export type EditStepType = (typeof EDIT_STEP_TYPES)[number];

/**
 * The limit of a whole evidence segment (D-96, 2 MiB), applied to the UTF-8
 * bytes of the canonical (RFC 8785) form: of one step in `parseEditStep`, and
 * of the JSON array of all steps of one event in `parseEditSteps`. Exactly
 * this many bytes are accepted, one more is `too_large`.
 */
export const MAX_EDIT_STEP_BYTES = 2_097_152;

export type EditStepMark = { type: Mark };
export type EditStepText = { marks?: EditStepMark[]; text: string; type: "text" };
/**
 * A citation in a slice of `EDIT_STEP_FORMAT_V2`, in its document form
 * (contract §3.1, §5.1): no marks, one position, never in a heading.
 */
export type EditStepCitation = { locator?: string; sourceId: SourceId; type: "citation" };
export type EditStepInlineV2 = EditStepText | EditStepCitation;
/** The atoms of `EDIT_STEP_FORMAT_V3` in their document form (contract v3 §3, §5). */
export type EditStepCitationV3 = EditStepCitation & { rq?: RequestId; via?: string };
/** A cited source beside the first, and the citation of `EDIT_STEP_FORMAT_V5` (contract v5 §2.13). */
export type EditStepCitedSourceV5 = Omit<EditStepCitationV3, "rq" | "type"> & EditStepShownV5;
export type EditStepCitationV5 = EditStepCitationV3 &
  EditStepShownV5 & { also?: EditStepCitedSourceV5[] };
type EditStepShownV5 = {
  locatorKind?: string;
  prefix?: string;
  purpose?: string;
  suffix?: string;
  suppressAuthor?: true;
};
export type EditStepFootnote = { text: string; type: "footnote" };
export type EditStepCrossReference = { targetId: NodeId; type: "crossReference" };
export type EditStepInlineV3 =
  EditStepText | EditStepCitationV3 | EditStepFootnote | EditStepCrossReference;

/**
 * `nodeId` is `null` on every block a `replace` creates. It is an id only on
 * a block that continues an existing one: on an open side of a slice, and in
 * `replaceAround`. A heading holds text only, in both formats.
 */
export type EditStepBlockOf<I extends EditStepInlineV3> =
  | { attrs: { nodeId: NodeId | null }; content?: I[]; type: PlainBlockType }
  | {
      attrs: { level: HeadingLevel; nodeId: NodeId | null };
      content?: EditStepText[];
      type: "heading";
    };
export type EditStepBlock = EditStepBlockOf<EditStepText>;
export type EditStepSliceOf<I extends EditStepInlineV3> = {
  content: EditStepBlockOf<I>[] | I[];
  openEnd?: 1;
  openStart?: 1;
};
export type EditStepSlice = EditStepSliceOf<EditStepText>;
export type EditStepSliceV2 = EditStepSliceOf<EditStepInlineV2>;
export type EditStepSliceV3 = EditStepSliceOf<EditStepInlineV3>;

type ContentStep<I extends EditStepInlineV3> =
  | {
      from: number;
      /** Present exactly when the step removes content: `to > from`, not `structure`. */
      removedSha256?: string;
      slice?: EditStepSliceOf<I>;
      stepType: "replace";
      structure?: true;
      to: number;
    }
  | {
      from: number;
      gapFrom: number;
      gapTo: number;
      insert: 1;
      slice: EditStepSliceOf<I>;
      stepType: "replaceAround";
      structure: true;
      to: number;
    }
  | { from: number; mark: EditStepMark; stepType: "addMark" | "removeMark"; to: number }
  | { attr: "nodeId"; pos: number; stepType: "attr"; value: NodeId };

export type EditStepV1 = ContentStep<EditStepText>;

/**
 * Adds a source at the end of `sources`, or replaces the one with the same id
 * in place (contract §5.3). `removedSha256` is the SHA-256 of the canonical
 * form of the record it replaces: absent for a new id, required for an
 * existing one. Which of the two holds only the replayer can tell.
 */
export type EditStepSourceSet<Source = DocumentSource> = {
  removedSha256?: string;
  source: Source;
  stepType: "sourceSet";
};
/** Removes a source; citations that point at it stay (contract §5.3). */
export type EditStepSourceRemove = {
  removedSha256: string;
  sourceId: SourceId;
  stepType: "sourceRemove";
};

export type EditStepV2 = ContentStep<EditStepInlineV2> | EditStepSourceSet | EditStepSourceRemove;
export type EditStepV3 = ContentStep<EditStepInlineV3> | EditStepSourceSet | EditStepSourceRemove;

export const EDIT_STEP_REJECTIONS = [
  "unsupported_format",
  "steps_not_array",
  "steps_empty",
  "not_object",
  "forbidden_key",
  "unknown_field",
  "missing_field",
  "unknown_step_type",
  "invalid_position",
  "invalid_value",
  "invalid_slice",
  "invalid_node",
  "invalid_mark",
  "invalid_text",
  "invalid_node_id",
  "new_block_has_id",
  "invalid_removed_hash",
  "not_canonical",
  "too_large",
  "unreadable",
] as const;

export type EditStepRejection = (typeof EDIT_STEP_REJECTIONS)[number];

export type EditStepResult =
  { ok: true; step: EditStepV1 } | { ok: false; code: EditStepRejection; path: string };

export type EditStepsResult =
  { ok: true; steps: EditStepV1[] } | { ok: false; code: EditStepRejection; path: string };

export type EditStepsV2Result =
  { ok: true; steps: EditStepV2[] } | { ok: false; code: EditStepRejection; path: string };

export type EditStepsV3Result =
  { ok: true; steps: EditStepV3[] } | { ok: false; code: EditStepRejection; path: string };

class Rejected extends Error {
  // Declared fields, not parameter properties: server.ts runs under Node's
  // type stripping, which has no parameter properties (DAN-811).
  readonly code: EditStepRejection;
  readonly path: string;
  constructor(code: EditStepRejection, path: string) {
    super(code);
    this.code = code;
    this.path = path;
  }
}

function reject(code: EditStepRejection, path: string): never {
  throw new Rejected(code, path);
}

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const SHA256_HEX = /^[0-9a-f]{64}$/;
/**
 * A node id in a step is a random UUID (version 4) in lower case, and nothing
 * else. Versions 1, 6 and 7 carry a timestamp finer than a minute, which a
 * step may not hold (owner decision 6, D-24); upper case would be a second
 * way to write the same id. Narrower than `isNodeId` on purpose.
 */
const STEP_NODE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function isStepNodeId(value: unknown): value is NodeId {
  return typeof value === "string" && STEP_NODE_ID.test(value);
}
/** Smaller than the canonical form of any node, mark or step. */
const MIN_OBJECT_BYTES = 16;

/** No array that fits the byte limit is longer; checked before it is copied. */
const MAX_ITEMS = MAX_EDIT_STEP_BYTES / MIN_OBJECT_BYTES;

/**
 * `floor` is a lower bound of the canonical size, kept while reading so that
 * oversized input is refused before it is copied or serialised. `exact` is
 * the real canonical size of what has been accepted so far; it decides.
 */
type Budget = { floor: number; exact: number; version: 1 | 2 | 3 | RichSchemaVersion };

/**
 * Steps are read in the v3 shapes; a budget of an earlier version refuses
 * everything a later one adds.
 */
type Inline = EditStepInlineV3;
type Block = EditStepBlockOf<Inline>;
type Slice = EditStepSliceV3;

function spend(budget: Budget, bytes: number, path: string): void {
  budget.floor += bytes;
  if (budget.floor > MAX_EDIT_STEP_BYTES) {
    reject("too_large", path);
  }
}

/** UTF-8 length of a well-formed string. */
function utf8Length(value: string): number {
  let bytes = value.length;
  for (let i = 0; i < value.length; i += 1) {
    const unit = value.charCodeAt(i);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      // A pair: two units, four bytes.
      bytes += 2;
      i += 1;
    } else if (unit >= 0x80) {
      bytes += unit < 0x800 ? 1 : 2;
    }
  }
  return bytes;
}

/**
 * Own values of a plain object whose keys are exactly `required` plus any of
 * `optional`. Inherited members are never read, and every own key counts,
 * enumerable or not.
 */
function fields(
  value: unknown,
  path: string,
  required: readonly string[],
  optional: readonly string[] = [],
): Record<string, unknown> {
  if (!isPlainObject(value)) {
    reject("not_object", path);
  }
  // The engine lists all keys of an object before the first can be looked at
  // (`for…in` does the same), so an object with millions of keys costs time
  // in proportion to them, unlike a long array or text. The size limit cannot
  // stop that here: the route that parses the request must bound the body
  // before `JSON.parse`, which is the slower of the two anyway.
  const own: Record<string, unknown> = Object.create(null);
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string" || FORBIDDEN_KEYS.has(key)) {
      reject("forbidden_key", path);
    }
    if (!required.includes(key) && !optional.includes(key)) {
      reject("unknown_field", `${path}.${key}`);
    }
    own[key] = value[key];
  }
  for (const key of required) {
    if (!(key in own)) {
      reject("missing_field", `${path}.${key}`);
    }
  }
  return own;
}

function position(value: unknown, path: string): number {
  // -0 is refused too: it would be a second way to write position 0.
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < 0 ||
    Object.is(value, -0)
  ) {
    reject("invalid_position", path);
  }
  return value;
}

function items(value: unknown, path: string, code: EditStepRejection): unknown[] {
  if (!Array.isArray(value) || value.length === 0) {
    reject(code, path);
  }
  if (value.length > MAX_ITEMS) {
    reject("too_large", path);
  }
  // Array.from turns holes into `undefined`, which no element parser accepts.
  return Array.from(value);
}

/** Well-formed, NUL-free, non-empty text; returns its UTF-8 length. */
function textBytes(value: unknown, path: string): number {
  if (typeof value !== "string" || value.length === 0) {
    reject("invalid_text", path);
  }
  // Every UTF-16 unit is at least one byte: refuse before scanning.
  if (value.length > MAX_EDIT_STEP_BYTES) {
    reject("too_large", path);
  }
  let bytes = 0;
  for (let i = 0; i < value.length; i += 1) {
    const unit = value.charCodeAt(i);
    if (unit === 0) {
      reject("invalid_text", path);
    }
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = value.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) {
        reject("invalid_text", path);
      }
      i += 1;
      bytes += 4;
    } else if (unit >= 0xdc00 && unit <= 0xdfff) {
      reject("invalid_text", path);
    } else {
      bytes += unit < 0x80 ? 1 : unit < 0x800 ? 2 : 3;
    }
  }
  return bytes;
}

function mark(value: unknown, path: string): EditStepMark {
  const own = fields(value, path, ["type"]);
  if (!isMark(own.type)) {
    reject("invalid_mark", `${path}.type`);
  }
  return { type: own.type };
}

/** Non-empty, without repeats, in the canonical order (bold before italic). */
function marks(value: unknown, path: string): EditStepMark[] {
  const parsed = items(value, path, "invalid_mark").map((item, i) => mark(item, `${path}[${i}]`));
  for (let i = 1; i < parsed.length; i += 1) {
    if (MARK_ORDER.indexOf(parsed[i - 1]!.type) >= MARK_ORDER.indexOf(parsed[i]!.type)) {
      reject("invalid_mark", `${path}[${i}]`);
    }
  }
  return parsed;
}

function text(value: unknown, path: string, budget: Budget): EditStepText {
  const own = fields(value, path, ["type", "text"], ["marks"]);
  if (own.type !== "text") {
    reject("invalid_node", `${path}.type`);
  }
  spend(budget, MIN_OBJECT_BYTES + textBytes(own.text, `${path}.text`), path);
  const parsed: EditStepText = { text: own.text as string, type: "text" };
  return "marks" in own ? { marks: marks(own.marks, `${path}.marks`), ...parsed } : parsed;
}

/** Text of an atom in UTF-16 units, refused unread when it cannot fit `max` code points. */
function atomText(
  value: unknown,
  path: string,
  max: number,
  allowed: (text: unknown, max: number) => boolean,
): string {
  if (typeof value !== "string" || value.length > 2 * max || !allowed(value, max)) {
    return reject("invalid_value", path);
  }
  return value;
}

/**
 * Contract v2 §3.1: `sourceId`, and a locator of 1 to 100 allowed code points;
 * v3 §3.2 adds `via` (tidy text up to 200) and `rq`, from a v3 budget on, and
 * v5 §2.13 the fields of `shownV5` and `also`, under a v5 budget only.
 */
function citation(value: unknown, path: string, budget: Budget): EditStepCitationV5 {
  const v3 = budget.version >= 3;
  const v5 = budget.version === 5;
  const own = fields(
    value,
    path,
    ["type", "sourceId"],
    v3 ? ["locator", "rq", "via", ...(v5 ? CITATION_ADDED_FIELDS_V5 : [])] : ["locator"],
  );
  if (!isSourceId(own.sourceId)) {
    reject("invalid_value", `${path}.sourceId`);
  }
  const parsed: EditStepCitationV5 = { sourceId: own.sourceId, type: "citation" };
  let bytes = MIN_OBJECT_BYTES;
  if ("locator" in own) {
    parsed.locator = atomText(
      own.locator,
      `${path}.locator`,
      MAX_CITATION_LOCATOR_CODE_POINTS,
      isAllowedText,
    );
    bytes += parsed.locator.length;
  }
  if ("rq" in own) {
    if (!isRequestId(own.rq)) reject("invalid_value", `${path}.rq`);
    parsed.rq = own.rq;
    bytes += own.rq.length;
  }
  if ("via" in own) {
    parsed.via = atomText(
      own.via,
      `${path}.via`,
      MAX_CITATION_VIA_CODE_POINTS,
      isAllowedTrimmedText,
    );
    bytes += parsed.via.length;
  }
  bytes += shownV5(own, parsed, path);
  spend(budget, bytes, path);
  if ("also" in own) {
    const also = items(own.also, `${path}.also`, "invalid_value");
    if (also.length > MAX_CITATION_ALSO) reject("invalid_value", `${path}.also`);
    parsed.also = also.map((item, i) => citedSource(item, `${path}.also[${i}]`, budget));
  }
  return sortKeys(parsed);
}

/** How a source of a v5 citation is shown (contract v5 §2.13): its fields into `parsed`, their size. */
function shownV5(own: Record<string, unknown>, parsed: EditStepShownV5, path: string): number {
  let bytes = 0;
  if ("locatorKind" in own) {
    if (
      !(CITATION_LOCATOR_KINDS as readonly unknown[]).includes(own.locatorKind) ||
      !isAllowedTrimmedText(own.locator, MAX_CITATION_LOCATOR_CODE_POINTS)
    ) {
      reject("invalid_value", `${path}.locatorKind`);
    }
    parsed.locatorKind = own.locatorKind as string;
    bytes += parsed.locatorKind.length;
  }
  for (const field of ["prefix", "suffix"] as const) {
    if (!(field in own)) continue;
    const affix = atomText(
      own[field],
      `${path}.${field}`,
      MAX_CITATION_AFFIX_CODE_POINTS,
      isAllowedTrimmedText,
    );
    parsed[field] = affix;
    bytes += affix.length;
  }
  if ("purpose" in own) {
    if (!(CITATION_PURPOSES as readonly unknown[]).includes(own.purpose)) {
      reject("invalid_value", `${path}.purpose`);
    }
    parsed.purpose = own.purpose as string;
    bytes += parsed.purpose.length;
  }
  if ("suppressAuthor" in own) {
    if (own.suppressAuthor !== true) reject("invalid_value", `${path}.suppressAuthor`);
    parsed.suppressAuthor = true;
  }
  return bytes;
}

/** An item of `also`: the fields of a citation without `type`, `rq` and an `also` of its own. */
function citedSource(value: unknown, path: string, budget: Budget): EditStepCitedSourceV5 {
  const own = fields(
    value,
    path,
    ["sourceId"],
    ["locator", "locatorKind", "prefix", "purpose", "suffix", "suppressAuthor", "via"],
  );
  const { type, ...source } = citation({ ...own, type: "citation" }, path, budget);
  void type;
  return source;
}

/** Contract v3 §3.3: tidy plain text of 1 to 2000 code points. */
function footnote(value: unknown, path: string, budget: Budget): EditStepFootnote {
  const own = fields(value, path, ["type", "text"]);
  const content = atomText(
    own.text,
    `${path}.text`,
    MAX_FOOTNOTE_TEXT_CODE_POINTS,
    isAllowedTrimmedText,
  );
  spend(budget, MIN_OBJECT_BYTES + content.length, path);
  return { text: content, type: "footnote" };
}

/** Contract v3 §3.4: a block id as a step writes it. */
function crossReference(value: unknown, path: string, budget: Budget): EditStepCrossReference {
  const own = fields(value, path, ["type", "targetId"]);
  if (!isCrossReferenceTarget(own.targetId)) {
    reject("invalid_value", `${path}.targetId`);
  }
  spend(budget, MIN_OBJECT_BYTES, path);
  return { targetId: own.targetId, type: "crossReference" };
}

/** Inline types besides text, and the first version of the format that has each. */
const ATOM_SINCE: ReadonlyMap<unknown, 2 | 3> = new Map([
  ["citation", 2],
  ["footnote", 3],
  ["crossReference", 3],
]);

function isInline(value: Inline | Block): value is Inline {
  return value.type === "text" || ATOM_SINCE.has(value.type);
}

/**
 * One inline node. An atom is read only under a budget of a version that has
 * it; under an earlier one it is a node the format does not have.
 */
function inline(value: unknown, path: string, budget: Budget): Inline {
  const type = isPlainObject(value) && Object.hasOwn(value, "type") ? value.type : undefined;
  const since = ATOM_SINCE.get(type);
  if (since === undefined) {
    return text(value, path, budget);
  }
  if (budget.version < since) {
    return reject("invalid_node", `${path}.type`);
  }
  if (type === "footnote") return footnote(value, path, budget);
  if (type === "crossReference") return crossReference(value, path, budget);
  return citation(value, path, budget);
}

/**
 * A run of inline nodes. Neighbouring text with the same marks is refused:
 * ProseMirror joins it when it reads the step, so it would be a second form
 * of it. Text on either side of a citation is not neighbouring (§3.1).
 */
function inlines(raw: readonly unknown[], path: string, budget: Budget): Inline[] {
  const parsed = raw.map((item, i) => inline(item, `${path}[${i}]`, budget));
  for (let i = 1; i < parsed.length; i += 1) {
    const [before, after] = [parsed[i - 1], parsed[i]];
    if (
      before!.type === "text" &&
      after!.type === "text" &&
      JSON.stringify(before!.marks) === JSON.stringify(after!.marks)
    ) {
      reject("not_canonical", `${path}[${i}]`);
    }
  }
  return parsed;
}

function nodeId(value: unknown, path: string): NodeId | null {
  if (value === null || isStepNodeId(value)) {
    return value;
  }
  return reject("invalid_node_id", path);
}

function block(value: unknown, path: string, budget: Budget): Block {
  const own = fields(value, path, ["type", "attrs"], ["content"]);
  const type = own.type;
  if (type !== "heading" && !isPlainBlockType(type)) {
    return reject("invalid_node", `${path}.type`);
  }
  spend(budget, MIN_OBJECT_BYTES, path);
  const content =
    "content" in own
      ? inlines(items(own.content, `${path}.content`, "invalid_node"), `${path}.content`, budget)
      : null;
  if (type !== "heading") {
    const attrs = fields(own.attrs, `${path}.attrs`, ["nodeId"]);
    const node = { attrs: { nodeId: nodeId(attrs.nodeId, `${path}.attrs.nodeId`) } };
    return content ? { ...node, content, type } : { ...node, type };
  }
  const attrs = fields(own.attrs, `${path}.attrs`, ["level", "nodeId"]);
  if (!isHeadingLevel(attrs.level)) {
    reject("invalid_node", `${path}.attrs.level`);
  }
  // Contract §3.1: a heading takes no citation.
  const cited = content?.findIndex((item) => item.type !== "text") ?? -1;
  if (cited >= 0) {
    reject("invalid_node", `${path}.content[${cited}].type`);
  }
  const node = {
    attrs: { level: attrs.level, nodeId: nodeId(attrs.nodeId, `${path}.attrs.nodeId`) },
  };
  const headingText = content as EditStepText[] | null;
  return headingText
    ? { ...node, content: headingText, type: "heading" }
    : { ...node, type: "heading" };
}

/**
 * Owner decision 3: a block made by a slice arrives without an id and gets one
 * from an `attr` step. Only a block on an open side of the slice may carry an
 * id, because it is not new: it continues a block of the document. Which block
 * that is, and that the id matches it, only the replayer can tell.
 */
function newBlocksHaveNoId(parsed: Slice, path: string): void {
  const last = parsed.content.length - 1;
  parsed.content.forEach((item, i) => {
    const continues = (i === 0 && "openStart" in parsed) || (i === last && "openEnd" in parsed);
    if (!isInline(item) && item.attrs.nodeId !== null && !continues) {
      reject("new_block_has_id", `${path}.content[${i}].attrs.nodeId`);
    }
  });
  const [first, end] = [parsed.content[0], parsed.content[last]];
  if (
    last > 0 &&
    !isInline(first!) &&
    !isInline(end!) &&
    first!.attrs.nodeId !== null &&
    first!.attrs.nodeId === end!.attrs.nodeId
  ) {
    reject("invalid_node_id", `${path}.content[${last}].attrs.nodeId`);
  }
}

/** Blocks or text, never a mix; an open side only on a slice of blocks. */
function slice(value: unknown, path: string, budget: Budget): Slice {
  const own = fields(value, path, ["content"], ["openStart", "openEnd"]);
  const raw = items(own.content, `${path}.content`, "invalid_slice");
  const first = raw[0];
  const isText =
    isPlainObject(first) &&
    Object.hasOwn(first, "type") &&
    (first.type === "text" || ATOM_SINCE.has(first.type));
  const content = isText
    ? inlines(raw, `${path}.content`, budget)
    : raw.map((item, i) => block(item, `${path}.content[${i}]`, budget));
  const parsed: Slice = { content };
  let open = 0;
  for (const side of ["openEnd", "openStart"] as const) {
    if (side in own) {
      if (own[side] !== 1 || isText) {
        reject("invalid_slice", `${path}.${side}`);
      }
      parsed[side] = 1;
      open += 1;
    }
  }
  // One block open on both sides brings only its text (or nothing): the same
  // step is written with a slice of text, or without a slice.
  if (open === 2 && content.length === 1) {
    reject("not_canonical", path);
  }
  return parsed;
}

/**
 * What a slice says about the two ends of the range it replaces. A position of
 * the F1 document lies between two blocks or inside one, and ProseMirror fits a
 * slice only where each end lies as deep as that side of the slice is open.
 */
type SliceKind = "none" | "text" | "closed" | "both" | "end" | "start";

function sliceKind(parsed: Slice | null): SliceKind {
  if (!parsed) {
    return "none";
  }
  if (isInline(parsed.content[0]!)) {
    return "text";
  }
  if ("openStart" in parsed) {
    return "openEnd" in parsed ? "both" : "start";
  }
  return "openEnd" in parsed ? "end" : "closed";
}

/**
 * Refuses what no document can make right, told from the step alone. In the
 * words of the replayer's obligations (description of #213):
 *   - a range that cannot exist: text or a slice open at its start put at
 *     position 0, which lies before the first block; a slice open only at its
 *     end put at one position; one position replaced by whole blocks;
 *   - the wrong record of what is removed: `structure` where the range must
 *     hold text or a whole block, a hash where it can hold only the start of
 *     a block;
 *   - a second record of the same change: a range that ends on the end of a
 *     block and a slice that puts an end of a block back.
 */
function replaceShape(
  from: number,
  to: number,
  structure: boolean,
  parsed: Slice | null,
  path: string,
): void {
  const kind = sliceKind(parsed);
  const width = to - from;
  // Open only at its start: at one position it fits nowhere, and over a range
  // the range ends between two blocks, so the end of a block is removed and
  // the slice, closed at its end, puts one back.
  if (kind === "start") {
    reject("not_canonical", `${path}.slice`);
  }
  if ((kind === "text" || kind === "both") && from === 0) {
    reject("invalid_position", `${path}.from`);
  }
  if (
    (kind === "end" && width === 0) ||
    (kind === "closed" && width === 1) ||
    (kind === "none" && width === 1 && from === 0)
  ) {
    reject("invalid_position", `${path}.to`);
  }
  // One position at the start of a slice open only at its end is the start of
  // a block. Elsewhere only a join is made of boundaries alone: two positions
  // inside blocks, so never from position 0 and never under whole blocks.
  const startOfBlock = kind === "end" && width === 1;
  const maybeJoin = kind !== "end" && kind !== "closed" && width === 2 && from > 0;
  if (structure && width > 0 && !startOfBlock && !maybeJoin) {
    reject("not_canonical", `${path}.structure`);
  }
  if (!structure && startOfBlock) {
    reject("not_canonical", `${path}.removedSha256`);
  }
  if (!parsed) {
    return;
  }
  // Whole blocks after a block are written as a split of that block, and
  // whole blocks over whole blocks leave the last end of a block in place.
  if (kind === "closed" && to > 0) {
    reject("not_canonical", `${path}.slice`);
  }
  // The start of a block is removed and the last block of the slice writes it
  // again. With one block the slice begins with that same start; with more,
  // a last block without text ends with it. A different start would be a
  // change of the block's type or attributes, which is `replaceAround`.
  const single = parsed.content.length === 1;
  const lastIsEmpty = !("content" in parsed.content[parsed.content.length - 1]!);
  if (kind === "end" && ((width === 1 && (single || lastIsEmpty)) || (width === 2 && single))) {
    reject("not_canonical", `${path}.slice`);
  }
}

/** Blocks without text, open on both sides: the slice only divides a block. */
function isSplit(parsed: Slice): boolean {
  return (
    "openStart" in parsed &&
    "openEnd" in parsed &&
    parsed.content.every((item) => !isInline(item) && !("content" in item))
  );
}

/** A join removes the end of one block and the start of the next: two positions. */
const MAX_STRUCTURE_RANGE = 2;

function replaceStep(value: unknown, path: string, budget: Budget): EditStepV3 {
  const own = fields(
    value,
    path,
    ["stepType", "from", "to"],
    ["slice", "structure", "removedSha256"],
  );
  const from = position(own.from, `${path}.from`);
  const to = position(own.to, `${path}.to`);
  if (to < from || (to === from && !("slice" in own))) {
    reject("invalid_position", `${path}.to`);
  }
  if ("structure" in own && own.structure !== true) {
    reject("invalid_value", `${path}.structure`);
  }
  const removes = to > from && !("structure" in own);
  if (removes !== "removedSha256" in own) {
    reject(removes ? "missing_field" : "invalid_removed_hash", `${path}.removedSha256`);
  }
  if (removes && (typeof own.removedSha256 !== "string" || !SHA256_HEX.test(own.removedSha256))) {
    reject("invalid_removed_hash", `${path}.removedSha256`);
  }
  if ("structure" in own && to - from > MAX_STRUCTURE_RANGE) {
    reject("invalid_position", `${path}.to`);
  }
  const parsed = "slice" in own ? slice(own.slice, `${path}.slice`, budget) : null;
  if (parsed) {
    newBlocksHaveNoId(parsed, `${path}.slice`);
    // With nothing removed the flag changes nothing, so it would be a second
    // form of the same insertion. It is kept exactly where ProseMirror's own
    // split writes it, and refused everywhere else.
    if (to === from && "structure" in own !== isSplit(parsed)) {
      reject("not_canonical", `${path}.structure`);
    }
  }
  replaceShape(from, to, "structure" in own, parsed, path);
  return {
    from,
    ...(removes ? { removedSha256: own.removedSha256 as string } : {}),
    ...(parsed ? { slice: parsed } : {}),
    stepType: "replace",
    ...("structure" in own ? { structure: true as const } : {}),
    to,
  };
}

/**
 * Only the form that changes the type or attributes of one block and keeps
 * its content: the gap is the whole inside of the block, and the slice is the
 * one new, empty block around it.
 */
function replaceAroundStep(value: unknown, path: string, budget: Budget): EditStepV3 {
  const own = fields(value, path, [
    "stepType",
    "from",
    "to",
    "gapFrom",
    "gapTo",
    "insert",
    "slice",
    "structure",
  ]);
  const from = position(own.from, `${path}.from`);
  const to = position(own.to, `${path}.to`);
  const gapFrom = position(own.gapFrom, `${path}.gapFrom`);
  const gapTo = position(own.gapTo, `${path}.gapTo`);
  if (gapFrom !== from + 1 || gapTo !== to - 1 || gapTo < gapFrom) {
    reject("invalid_position", `${path}.gapFrom`);
  }
  if (own.insert !== 1 || own.structure !== true) {
    reject("invalid_value", `${path}.${own.insert !== 1 ? "insert" : "structure"}`);
  }
  const parsed = slice(own.slice, `${path}.slice`, budget);
  const only = parsed.content[0];
  if (
    parsed.content.length !== 1 ||
    isInline(only!) ||
    "content" in only! ||
    "openStart" in parsed ||
    "openEnd" in parsed
  ) {
    reject("invalid_slice", `${path}.slice`);
  }
  return {
    from,
    gapFrom,
    gapTo,
    insert: 1,
    slice: parsed,
    stepType: "replaceAround",
    structure: true,
    to,
  };
}

function markStep(value: unknown, path: string, stepType: "addMark" | "removeMark"): EditStepV3 {
  const own = fields(value, path, ["stepType", "from", "to", "mark"]);
  const from = position(own.from, `${path}.from`);
  const to = position(own.to, `${path}.to`);
  if (to <= from) {
    reject("invalid_position", `${path}.to`);
  }
  // A mark range begins on a character, and position 0 is the start of a block.
  if (from === 0) {
    reject("invalid_position", `${path}.from`);
  }
  return { from, mark: mark(own.mark, `${path}.mark`), stepType, to };
}

function attrStep(value: unknown, path: string): EditStepV3 {
  const own = fields(value, path, ["stepType", "pos", "attr", "value"]);
  const pos = position(own.pos, `${path}.pos`);
  if (own.attr !== "nodeId") {
    reject("invalid_value", `${path}.attr`);
  }
  if (!isStepNodeId(own.value)) {
    reject("invalid_node_id", `${path}.value`);
  }
  return { attr: "nodeId", pos, stepType: "attr", value: own.value };
}

/** A copy with the keys of every object in sorted order, as RFC 8785 writes them. */
function sortKeys<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map(sortKeys) as T;
  }
  if (isPlainObject(value)) {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      sorted[key] = sortKeys(value[key]);
    }
    return sorted as T;
  }
  return value;
}

function removedHash(value: unknown, path: string): string {
  if (typeof value !== "string" || !SHA256_HEX.test(value)) {
    return reject("invalid_removed_hash", path);
  }
  return value;
}

/**
 * Contract §5.3. The record is read by the same validator as `sources` of a
 * document; its first fault is answered with `invalid_value` at that field.
 */
function sourceSetStep(
  value: unknown,
  path: string,
  budget: Budget,
): EditStepSourceSet<DocumentSourceV5> {
  const own = fields(value, path, ["stepType", "source"], ["removedSha256"]);
  const hash =
    "removedSha256" in own ? removedHash(own.removedSha256, `${path}.removedSha256`) : null;
  spend(budget, MIN_OBJECT_BYTES, `${path}.source`);
  const errors: ValidationError[] = [];
  const [source] = validateSources([own.source], errors, budget.version);
  if (errors.length > 0) {
    reject("invalid_value", `${path}.source${errors[0]!.path.slice("$.sources[0]".length)}`);
  }
  return {
    ...(hash === null ? {} : { removedSha256: hash }),
    source: sortKeys(source!),
    stepType: "sourceSet",
  };
}

function sourceRemoveStep(value: unknown, path: string): EditStepV3 {
  const own = fields(value, path, ["stepType", "sourceId", "removedSha256"]);
  if (!isSourceId(own.sourceId)) {
    reject("invalid_value", `${path}.sourceId`);
  }
  const removedSha256 = removedHash(own.removedSha256, `${path}.removedSha256`);
  return { removedSha256, sourceId: own.sourceId, stepType: "sourceRemove" };
}

/**
 * Reads one step and charges its real canonical size. The result has sorted
 * keys, so `JSON.stringify` of it is the canonical form; it is serialised
 * once, which keeps the whole check linear in the size of the input.
 */
function step(value: unknown, path: string, budget: Budget): EditStepV3 {
  const parsed = stepShape(value, path, budget);
  budget.exact += utf8Length(JSON.stringify(parsed));
  if (budget.exact > MAX_EDIT_STEP_BYTES) {
    reject("too_large", path);
  }
  return parsed;
}

function stepShape(value: unknown, path: string, budget: Budget): EditStepV3 {
  if (!isPlainObject(value)) {
    reject("not_object", path);
  }
  const stepType = Object.hasOwn(value, "stepType") ? value.stepType : undefined;
  spend(budget, MIN_OBJECT_BYTES, path);
  switch (stepType) {
    case "replace":
      return replaceStep(value, path, budget);
    case "replaceAround":
      return replaceAroundStep(value, path, budget);
    case "addMark":
    case "removeMark":
      return markStep(value, path, stepType);
    case "attr":
      return attrStep(value, path);
    case "sourceSet":
      return budget.version > 1
        ? // Read by the rules of v2 or v3 here, so the record is complete.
          (sourceSetStep(value, path, budget) as EditStepV3)
        : unknownStep(value, path);
    case "sourceRemove":
      return budget.version > 1 ? sourceRemoveStep(value, path) : unknownStep(value, path);
    default:
      return unknownStep(value, path);
  }
}

function unknownStep(value: Record<string, unknown>, path: string): never {
  // Checked for forbidden keys first, so the answer names the worse fault.
  // One pass over the keys: looking each one up in a list of them all
  // would cost the square of their number.
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string" || FORBIDDEN_KEYS.has(key)) {
      reject("forbidden_key", path);
    }
  }
  return reject("unknown_step_type", `${path}.stepType`);
}

function guarded<T>(parse: () => T): T | { ok: false; code: EditStepRejection; path: string } {
  try {
    return parse();
  } catch (error) {
    // Anything else (a throwing getter, a revoked proxy) is refused as well.
    return error instanceof Rejected
      ? { ok: false, code: error.code, path: error.path }
      : { ok: false, code: "unreadable", path: "$" };
  }
}

/** Reads one untrusted step of `EDIT_STEP_FORMAT_V1`. Never throws. */
export function parseEditStep(value: unknown): EditStepResult {
  return guarded(() => ({
    ok: true,
    // A v1 budget refuses citations and source steps, so the step is v1.
    step: step(value, "$", { floor: 0, exact: 0, version: 1 }) as EditStepV1,
  }));
}

/**
 * Reads the steps of one event recorded under `transactionFormat`, either
 * format. An unknown format is refused before a single step is looked at.
 * Never throws.
 */
export function parseEditSteps(
  transactionFormat: typeof EDIT_STEP_FORMAT_V1,
  steps: unknown,
): EditStepsResult;
export function parseEditSteps(
  transactionFormat: typeof EDIT_STEP_FORMAT_V2,
  steps: unknown,
): EditStepsV2Result;
export function parseEditSteps(
  transactionFormat: typeof EDIT_STEP_FORMAT_V3,
  steps: unknown,
): EditStepsV3Result;
export function parseEditSteps(
  transactionFormat: typeof EDIT_STEP_FORMAT_V4,
  steps: unknown,
): EditStepsV4Result;
export function parseEditSteps(
  transactionFormat: typeof EDIT_STEP_FORMAT_V5,
  steps: unknown,
): EditStepsV5Result;
export function parseEditSteps(
  transactionFormat:
    typeof EDIT_STEP_FORMAT_V1 | typeof EDIT_STEP_FORMAT_V2 | typeof EDIT_STEP_FORMAT_V3,
  steps: unknown,
): EditStepsResult | EditStepsV2Result | EditStepsV3Result;
export function parseEditSteps(
  transactionFormat: unknown,
  steps: unknown,
): EditStepsResult | EditStepsV2Result | EditStepsV3Result | EditStepsV4Result | EditStepsV5Result;
export function parseEditSteps(
  transactionFormat: unknown,
  steps: unknown,
): EditStepsResult | EditStepsV2Result | EditStepsV3Result | EditStepsV4Result | EditStepsV5Result {
  if (transactionFormat === EDIT_STEP_FORMAT_V4) {
    return parseEditStepsV4(steps);
  }
  if (transactionFormat === EDIT_STEP_FORMAT_V5) {
    return parseEditStepsV5(steps);
  }
  const version = FORMAT_VERSION.get(transactionFormat);
  if (version === undefined) {
    return { ok: false, code: "unsupported_format", path: "$" };
  }
  return guarded(() => {
    if (!Array.isArray(steps)) {
      return reject("steps_not_array", "$");
    }
    // One budget for the event: all of its steps travel in one segment. The
    // array costs its two brackets and one comma between neighbours.
    const budget: Budget = { floor: 0, exact: 2, version };
    const list = items(steps, "$", "steps_empty");
    return {
      ok: true,
      steps: list.map((item, i) => {
        budget.exact += i === 0 ? 0 : 1;
        return step(item, `$[${i}]`, budget);
      }),
    } as EditStepsResult | EditStepsV2Result | EditStepsV3Result;
  });
}

/** Each accepted format and the schema version whose steps it writes (§5.4, v3 §5). */
const FORMAT_VERSION: ReadonlyMap<unknown, 1 | 2 | 3> = new Map([
  [EDIT_STEP_FORMAT_V1, 1],
  [EDIT_STEP_FORMAT_V2, 2],
  [EDIT_STEP_FORMAT_V3, 3],
]);

// ---------------------------------------------------------------------------
// `ductus-edit-steps-v4` (docs/contracts/document-schema-v4.md §9).
//
// The wire form is ProseMirror's JSON of a step on the v4 schema of the
// replayer (server/external/storage/edit-steps-v4-rules.ts), written the way
// the v1 to v3 formats write theirs:
//   - a block is `{type, attrs, content?}`; `attrs` holds `nodeId` and the
//     fields of the block in the document (§2, §4, §5) under the same names,
//     an absent optional field absent rather than `null`;
//   - an inline atom is in its document form, as in v3, and `inlineFormula`
//     is `{tex, type}`;
//   - a mark is `{type}` or, with attributes, `{attrs, type}` (§9, end), an
//     absent `sourceId` of `paste` absent.
// Every field is judged by the document's own validator (`validateDocumentV4`)
// over the document form of the slice, so a step holds nothing a document v4
// could not hold. What only the document can decide (the block an open side
// continues, whether a range removes content, the replaced atom of §9 t. 3,
// the old cover) is the replayer's.

export type EditStepMarkV4 = { attrs?: Record<string, string>; type: MarkV4Type };
export type EditStepTextV4 = { marks?: EditStepMarkV4[]; text: string; type: "text" };
export type EditStepInlineFormula = { tex: string; type: "inlineFormula" };
/**
 * A footnote of v4 (§3.3) in its document form: `content`, when present, is
 * written as in the document (text with `marks` as strings and objects, and
 * citations), like every atom of a slice (§9 t. 1).
 */
export type EditStepFootnoteV4 = EditStepFootnote & { content?: unknown[]; id?: NodeId };
export type EditStepCrossReferenceV5 = EditStepCrossReference & { form?: CrossReferenceForm };
export type EditStepInlineV4 =
  | EditStepTextV4
  | EditStepCitationV5
  | EditStepFootnoteV4
  | EditStepCrossReferenceV5
  | EditStepInlineFormula;
/** A block of a v4 slice: `nodeId` and the block's own fields in `attrs`. */
export type EditStepBlockV4 = {
  attrs: { nodeId: NodeId | null; [field: string]: unknown };
  content?: (EditStepBlockV4 | EditStepInlineV4)[];
  type: string;
};
export type EditStepSliceV4 = {
  content: EditStepBlockV4[] | EditStepInlineV4[];
  openEnd?: 1 | 2;
  openStart?: 1 | 2;
};
/** Sets the whole `cover` or, without one, removes it (§9 t. 7). */
export type EditStepCoverSet = {
  cover?: DocumentCover;
  removedSha256?: string;
  stepType: "coverSet";
};
/** Sets the whole `paragraphStyles` of a document v5 or, without them, removes the list (v5 §9). */
export type EditStepParagraphStylesSet = {
  paragraphStyles?: ParagraphStyle[];
  removedSha256?: string;
  stepType: "paragraphStylesSet";
};
/** Sets the whole `formulaMacros` of a document v5 or, without them, removes the list (v5 §9). */
export type EditStepFormulaMacrosSet = {
  formulaMacros?: FormulaMacro[];
  removedSha256?: string;
  stepType: "formulaMacrosSet";
};
/** Sets `bibliographyGroups` of a document v5 or, without it, removes the field (v5 §9). */
export type EditStepBibliographyGroupsSet = {
  bibliographyGroups?: BibliographyGroups;
  stepType: "bibliographyGroupsSet";
};
/** The steps of a rich format (v4, v5) over its own slice and mark. */
type EditStepRichOf<Slice, StepMark, Source = DocumentSource> =
  | {
      from: number;
      removedSha256?: string;
      slice?: Slice;
      stepType: "replace";
      structure?: true;
      to: number;
    }
  | {
      from: number;
      gapFrom: number;
      gapTo: number;
      insert: 0 | 1;
      slice?: Slice;
      stepType: "replaceAround";
      structure: true;
      to: number;
    }
  | { from: number; mark: StepMark; stepType: "addMark" | "removeMark"; to: number }
  | { attr: "nodeId"; pos: number; stepType: "attr"; value: NodeId }
  | EditStepSourceSet<Source>
  | EditStepSourceRemove
  | EditStepCoverSet;
export type EditStepV4 = EditStepRichOf<EditStepSliceV4, EditStepMarkV4>;

/**
 * The step forms of v5 (§9): those of v4 with the marks of v5, of which
 * `letterSpacing` has a number. A block's fields stay in `attrs` as in v4, so
 * a paragraph may hold `align`, `indent` and `layout` there.
 */
export type EditStepMarkV5 = { attrs?: Record<string, string | number>; type: MarkV5Type };
export type EditStepTextV5 = { marks?: EditStepMarkV5[]; text: string; type: "text" };
export type EditStepInlineV5 =
  Exclude<EditStepInlineV4, EditStepTextV4> | EditStepTextV5 | HardBreakNode | FieldNode;
export type EditStepBlockV5 = {
  attrs: { nodeId: NodeId | null; [field: string]: unknown };
  content?: (EditStepBlockV5 | EditStepInlineV5)[];
  type: string;
};
export type EditStepSliceV5 = {
  content: EditStepBlockV5[] | EditStepInlineV5[];
  openEnd?: 1 | 2;
  openStart?: 1 | 2;
};
export type EditStepV5 =
  | EditStepRichOf<EditStepSliceV5, EditStepMarkV5, DocumentSourceV5>
  | EditStepParagraphStylesSet
  | EditStepFormulaMacrosSet
  | EditStepBibliographyGroupsSet;
export type EditStepsV5Result =
  { ok: true; steps: EditStepV5[] } | { ok: false; code: EditStepRejection; path: string };

export type EditStepsV4Result =
  { ok: true; steps: EditStepV4[] } | { ok: false; code: EditStepRejection; path: string };

type BlockRuleV4 = {
  readonly required: readonly string[];
  readonly optional: readonly string[];
  /** What the block holds: inline nodes, text only, paragraphs, or nothing (an atom). */
  readonly content: "inline" | "text" | "paragraphs" | null;
};

/** Every block of v4 (§2) and its fields besides `type`, `id` and `children`. */
const BLOCKS_V4: ReadonlyMap<unknown, BlockRuleV4> = new Map<unknown, BlockRuleV4>([
  ["paragraph", { required: [], optional: ["variantGroup"], content: "inline" }],
  ["heading", { required: ["level"], optional: [], content: "text" }],
  ["bulletItem", { required: [], optional: ["level"], content: "inline" }],
  ["orderedItem", { required: [], optional: ["level"], content: "inline" }],
  ["quote", { required: [], optional: [], content: "inline" }],
  ["codeBlock", { required: [], optional: ["caption", "language"], content: "text" }],
  ["box", { required: ["kind"], optional: [], content: "paragraphs" }],
  ["formula", { required: ["tex"], optional: [], content: null }],
  ["pageBreak", { required: [], optional: [], content: null }],
  [
    "table",
    {
      required: ["header", "landscape", "rows", "stripes"],
      optional: ["cellFills", "headerFill", "merges", "source", "title"],
      content: null,
    },
  ],
  [
    "image",
    {
      required: ["align", "landscape", "widthPercent"],
      optional: ["attachmentId", "attachmentSha256", "crop", "source", "title"],
      content: null,
    },
  ],
]);

/**
 * Every block of v5 (§2): those of v4, `music` (§2.28) and `horizontalRule` (§2.36), a paragraph also with `align` and
 * `indent`, which ProseMirror writes as `null` when absent, like
 * `variantGroup`, a list item also with `listStyle` and a numbered one with
 * `start`, written the same way, as is the `layout` of every text block but
 * code, the `definition` and `style` of a paragraph, the `section`, `appendix` and `unnumbered` of a heading and the
 * `marker` and `checked` of a bullet item, a table also with `columnWidths` and its look, and an image also with
 * `alt`, `wrap` and `chartSource`. An absent field of an atom is left out of
 * the step, as every optional field of an atom in v4; `null` is refused.
 */
const BLOCKS_V5: ReadonlyMap<unknown, BlockRuleV4> = new Map<unknown, BlockRuleV4>([
  ...BLOCKS_V4,
  ["paragraph", withOptional("paragraph", ["align", "indent", "layout", "definition", "style"])],
  ["heading", withOptional("heading", ["layout", "section", "appendix", "unnumbered"])],
  ["bulletItem", withOptional("bulletItem", ["listStyle", "marker", "checked", "layout"])],
  ["orderedItem", withOptional("orderedItem", ["listStyle", "start", "layout"])],
  ["quote", withOptional("quote", ["layout"])],
  ["codeBlock", withOptional("codeBlock", ["highlightLines", "origin", "role"])],
  ["box", withOptional("box", ["title", "numbering"])],
  ["table", withOptional("table", TABLE_ADDED_FIELDS_V5)],
  [
    "image",
    withOptional("image", ["alt", "chartSource", "group", "license", "usageRight", "wrap"]),
  ],
  ["music", { required: ["notation", "source"], optional: ["caption"], content: null }],
  ["horizontalRule", { required: [], optional: [], content: null }],
]);

/** The rule of a v4 block with further optional fields. */
function withOptional(type: string, added: readonly string[]): BlockRuleV4 {
  const rule = BLOCKS_V4.get(type)!;
  return { ...rule, optional: [...rule.optional, ...added] };
}

/** The blocks and the mark order of each rich format. */
const RICH_RULES: ReadonlyMap<
  RichSchemaVersion,
  { blocks: ReadonlyMap<unknown, BlockRuleV4>; marks: readonly string[] }
> = new Map<
  RichSchemaVersion,
  { blocks: ReadonlyMap<unknown, BlockRuleV4>; marks: readonly string[] }
>([
  [4, { blocks: BLOCKS_V4, marks: MARK_V4_ORDER }],
  [5, { blocks: BLOCKS_V5, marks: MARK_V5_ORDER }],
]);

function richRules(version: Budget["version"]) {
  return RICH_RULES.get(version as RichSchemaVersion)!;
}

/** The list items of v4, whose optional `level` (§2.3) ProseMirror writes as `null` when absent. */
export const LIST_ITEM_TYPES: ReadonlySet<string> = new Set(["bulletItem", "orderedItem"]);

/** The blocks of v5 whose optional `layout` (v5 §2.18) ProseMirror writes as `null` when absent. */
export const LAYOUT_BLOCK_TYPES: ReadonlySet<string> = new Set(LAYOUT_BLOCKS);

/** The fields of §2.19 to §2.23 of v5, by block, which ProseMirror likewise writes as `null` when absent. */
export const LIST_AND_SECTION_FIELDS: ReadonlyMap<string, readonly string[]> = new Map([
  ["paragraph", ["definition"]],
  ["heading", ["section", "appendix", "unnumbered"]],
  ["bulletItem", ["checked", "marker"]],
]);

/** The block types of v4 that are atoms (§2): one position, no content. */
export const BLOCK_ATOM_TYPES_V4: ReadonlySet<string> = new Set([
  "table",
  "image",
  "formula",
  "pageBreak",
]);

/** Those of v5: also a music block (v5 §2.28) and a horizontal rule (§2.36). */
export const BLOCK_ATOM_TYPES_V5: ReadonlySet<string> = new Set([
  ...BLOCK_ATOM_TYPES_V4,
  "music",
  "horizontalRule",
]);

/** The attributes of each mark that has any (§3); the rest have none. A v4 reader knows no v5 mark. */
const MARK_ATTRS: ReadonlyMap<string, { required: string[]; optional: string[] }> = new Map([
  ["highlight", { required: ["color"], optional: [] }],
  ["lang", { required: ["lang"], optional: [] }],
  ["link", { required: ["href"], optional: [] }],
  ["paste", { required: ["pasteId"], optional: ["sourceId"] }],
  ["underlineStyle", { required: ["style"], optional: ["color"] }],
  ["textColor", { required: ["color"], optional: [] }],
  ["letterSpacing", { required: ["twips"], optional: [] }],
  ["indexTerm", { required: [], optional: ["term", "sub", "see", "seeAlso"] }],
]);

/** Marks that enter and leave only with their text (§3.1, ✓ B-7, §9 t. 6). */
const PROVENANCE_MARKS: ReadonlySet<string> = new Set(["paste", "imported"]);

// Read in the v5 shapes, which hold every v4 shape; a v4 budget refuses what v5 adds.
type InlineV4 = EditStepInlineV5;
type BlockV4 = EditStepBlockV5;
type SliceV4 = EditStepSliceV5;

function isInlineV4(value: InlineV4 | BlockV4): value is InlineV4 {
  return !BLOCKS_V5.has(value.type);
}

function markV4(value: unknown, path: string, version: Budget["version"]): EditStepMarkV5 {
  const type = isPlainObject(value) && Object.hasOwn(value, "type") ? value.type : undefined;
  if (!(richRules(version).marks as readonly unknown[]).includes(type)) {
    return reject("invalid_mark", `${path}.type`);
  }
  const rule = MARK_ATTRS.get(type as string);
  if (rule === undefined) {
    // A mark without attributes is `{type}` only.
    fields(value, path, ["type"]);
    return { type: type as MarkV5Type };
  }
  // A mark whose attributes are all optional and absent is `{type}` (§9, end).
  if (rule.required.length === 0 && isPlainObject(value) && !Object.hasOwn(value, "attrs")) {
    fields(value, path, ["type"]);
    return { type: type as MarkV5Type };
  }
  const own = fields(value, path, ["attrs", "type"]);
  const attrs = fields(own.attrs, `${path}.attrs`, rule.required, rule.optional);
  for (const [key, attr] of Object.entries(attrs)) {
    if (typeof attr !== (key === "twips" ? "number" : "string"))
      reject("invalid_mark", `${path}.attrs.${key}`);
  }
  return { attrs: sortKeys(attrs) as Record<string, string | number>, type: type as MarkV5Type };
}

/** Non-empty and without repeats; order and the other rules of §3 are the validator's. */
function marksV4(value: unknown, path: string, version: Budget["version"]): EditStepMarkV5[] {
  return items(value, path, "invalid_mark").map((item, i) =>
    markV4(item, `${path}[${i}]`, version),
  );
}

function textV4(value: unknown, path: string, budget: Budget): EditStepTextV5 {
  const own = fields(value, path, ["type", "text"], ["marks"]);
  spend(budget, MIN_OBJECT_BYTES + textBytes(own.text, `${path}.text`), path);
  const parsed: EditStepTextV5 = { text: own.text as string, type: "text" };
  return "marks" in own
    ? { marks: marksV4(own.marks, `${path}.marks`, budget.version), ...parsed }
    : parsed;
}

function inlineV4(value: unknown, path: string, budget: Budget): InlineV4 {
  const type = isPlainObject(value) && Object.hasOwn(value, "type") ? value.type : undefined;
  if (type === "text") return textV4(value, path, budget);
  if (type === "inlineFormula") {
    const own = fields(value, path, ["type", "tex"]);
    if (typeof own.tex !== "string" || own.tex.length > MAX_EDIT_STEP_BYTES) {
      return reject("invalid_value", `${path}.tex`);
    }
    spend(budget, MIN_OBJECT_BYTES + own.tex.length, path);
    return { tex: own.tex, type: "inlineFormula" };
  }
  if (type === "hardBreak" && budget.version === 5) {
    fields(value, path, ["type"]);
    spend(budget, MIN_OBJECT_BYTES, path);
    return { type: "hardBreak" };
  }
  // What v5 adds to the two atoms (§2.33) is read here; the rest is the atom of v3 or v4.
  if (type === "crossReference" && budget.version === 5) {
    const { form, ...rest } = fields(value, path, ["type", "targetId"], ["form"]);
    const reference = crossReference(rest, path, budget);
    if (!Object.hasOwn(value as object, "form")) return reference;
    return isCrossReferenceForm(form)
      ? { form, ...reference }
      : reject("invalid_value", `${path}.form`);
  }
  if (type === "footnote" && budget.version === 5 && Object.hasOwn(value as object, "id")) {
    const { id, ...rest } = value as Record<string, unknown>;
    if (!isStepNodeId(id)) return reject("invalid_node_id", `${path}.id`);
    return sortKeys({ ...(inlineV4(rest, path, budget) as EditStepFootnoteV4), id });
  }
  if (type === "field" && budget.version === 5) {
    const own = fields(value, path, ["type", "field"]);
    const field = FIELD_KINDS.find((kind) => kind === own.field);
    if (field === undefined) return reject("invalid_value", `${path}.field`);
    spend(budget, MIN_OBJECT_BYTES, path);
    return { field, type: "field" };
  }
  if (type === "footnote" && isPlainObject(value) && Object.hasOwn(value, "content")) {
    return footnoteV4(value, path, budget);
  }
  if (ATOM_SINCE.has(type)) return inline(value, path, budget) as InlineV4;
  return reject("invalid_node", `${path}.type`);
}

/**
 * A footnote of v4 with `content`. Read here only for its shape and size: the
 * rules of §3.3 (allowed nodes and marks, the plain form) are judged by
 * `validateDocumentV4` over the slice (`checkSliceFields`).
 */
function footnoteV4(value: unknown, path: string, budget: Budget): EditStepFootnoteV4 {
  const own = fields(value, path, ["type", "text", "content"]);
  const { text: plain } = footnote({ text: own.text, type: "footnote" }, path, budget);
  const content = items(own.content, `${path}.content`, "invalid_value").map((item, i) => {
    const at = `${path}.content[${i}]`;
    const type = isPlainObject(item) && Object.hasOwn(item, "type") ? item.type : undefined;
    if (type === "citation") return citation(item, at, budget);
    if (type !== "text") return reject("invalid_node", `${at}.type`);
    const run = fields(item, at, ["type", "text", "marks"]);
    spend(budget, MIN_OBJECT_BYTES + textBytes(run.text, `${at}.text`), at);
    if (!Array.isArray(run.marks) || run.marks.length > MAX_ITEMS) {
      return reject("invalid_mark", `${at}.marks`);
    }
    const marks = Array.from(run.marks as unknown[]).map((mark, m) => {
      if (typeof mark === "string") {
        spend(budget, mark.length, `${at}.marks[${m}]`);
        return mark;
      }
      const attrs = fields(mark, `${at}.marks[${m}]`, ["type"], ["href"]);
      if (Object.values(attrs).some((attr) => typeof attr !== "string")) {
        return reject("invalid_mark", `${at}.marks[${m}]`);
      }
      spend(budget, MIN_OBJECT_BYTES + String(attrs.href ?? "").length, `${at}.marks[${m}]`);
      return sortKeys({ ...attrs });
    });
    return { marks, text: run.text as string, type: "text" };
  });
  return { content, text: plain, type: "footnote" };
}

function blockV4(value: unknown, path: string, budget: Budget): BlockV4 {
  const type = isPlainObject(value) && Object.hasOwn(value, "type") ? value.type : undefined;
  const rule = richRules(budget.version).blocks.get(type);
  if (rule === undefined) {
    return reject("invalid_node", `${path}.type`);
  }
  // The browser writes every atom of a block (`BLOCK_ATOM_TYPES_V5`) with its
  // attributes flat. Adapt that spelling only for parsing/replay. The original
  // signed bytes stay untouched, and mixed flat/nested fields still fail the
  // closed reader.
  if (rule.content === null && isPlainObject(value) && !Object.hasOwn(value, "attrs")) {
    const { type: atomType, ...atomAttrs } = value;
    value = { type: atomType, attrs: atomAttrs };
  }
  const own = fields(value, path, ["type", "attrs"], rule.content === null ? [] : ["content"]);
  spend(budget, MIN_OBJECT_BYTES, path);
  const attrs = fields(own.attrs, `${path}.attrs`, ["nodeId", ...rule.required], rule.optional);
  const nodeAttrs: BlockV4["attrs"] = {
    ...sortKeys(attrs),
    nodeId: nodeId(attrs.nodeId, `${path}.attrs.nodeId`),
  };
  // Browser defaults for an untitled code block or unspecified language.
  if (type === "codeBlock") {
    if (nodeAttrs.caption === null) delete nodeAttrs.caption;
    if (nodeAttrs.language === null) delete nodeAttrs.language;
    for (const field of ["highlightLines", "origin", "role"]) {
      if (nodeAttrs[field] === null) delete nodeAttrs[field];
    }
  }
  if (type === "box") {
    for (const field of ["title", "numbering"]) {
      if (nodeAttrs[field] === null) delete nodeAttrs[field];
    }
  }
  // Field values are counted here and judged by the validator below.
  spend(budget, JSON.stringify(nodeAttrs)?.length ?? 0, `${path}.attrs`);
  const node: BlockV4 = { attrs: sortKeys(nodeAttrs), type: type as string };
  if (!("content" in own)) return node;
  const raw = items(own.content, `${path}.content`, "invalid_node");
  const content =
    rule.content === "paragraphs"
      ? raw.map((item, i) => {
          const child = blockV4(item, `${path}.content[${i}]`, budget);
          if (child.type !== "paragraph") reject("invalid_node", `${path}.content[${i}].type`);
          return child;
        })
      : raw.map((item, i) => inlineV4(item, `${path}.content[${i}]`, budget));
  return { ...node, content };
}

/** The nodes of the open side of a slice, outermost first, as deep as it is open. */
function openChain(parsed: SliceV4, side: "openStart" | "openEnd"): BlockV4[] | null {
  const depth = parsed[side] ?? 0;
  const chain: BlockV4[] = [];
  let level: readonly (BlockV4 | InlineV4)[] = parsed.content;
  for (let i = 0; i < depth; i += 1) {
    const node = side === "openStart" ? level[0] : level[level.length - 1];
    if (node === undefined || isInlineV4(node)) return null;
    chain.push(node);
    level = node.content ?? [];
  }
  return chain;
}

function sliceV4(value: unknown, path: string, budget: Budget): SliceV4 {
  const own = fields(value, path, ["content"], ["openStart", "openEnd"]);
  const raw = items(own.content, `${path}.content`, "invalid_slice");
  const first = raw[0];
  const isText = isPlainObject(first) && Object.hasOwn(first, "type") && !BLOCKS_V5.has(first.type);
  const content = isText
    ? raw.map((item, i) => inlineV4(item, `${path}.content[${i}]`, budget))
    : raw.map((item, i) => blockV4(item, `${path}.content[${i}]`, budget));
  const parsed = { content } as SliceV4;
  for (const side of ["openEnd", "openStart"] as const) {
    if (side in own) {
      if ((own[side] !== 1 && own[side] !== 2) || isText) {
        reject("invalid_slice", `${path}.${side}`);
      }
      parsed[side] = own[side];
      if (openChain(parsed, side) === null) reject("invalid_slice", `${path}.${side}`);
    }
  }
  // Open on both sides to the same depth through one node at every level: the
  // slice brings only that node's content, which a slice of text writes.
  const depth = parsed.openStart ?? 0;
  if (depth > 0 && depth === parsed.openEnd) {
    let level: readonly (BlockV4 | InlineV4)[] = parsed.content;
    let single = true;
    for (let i = 0; i < depth && single; i += 1) {
      single = level.length === 1;
      level = (level[0] as BlockV4).content ?? [];
    }
    if (single) reject("not_canonical", path);
  }
  checkSliceFields(parsed, path, budget.version as RichSchemaVersion);
  return parsed;
}

/**
 * Owner decision 3, as in v1 to v3: a block the slice makes is new and has no
 * id; only the blocks on an open side continue a block of the document. The
 * one exception is §9 t. 3: a closed slice of exactly one atom of a block,
 * which replaces that atom and carries its id (the replayer checks which).
 */
function newBlocksV4HaveNoId(parsed: SliceV4, path: string): void {
  const onChain = new Set<BlockV4>([
    ...(openChain(parsed, "openStart") ?? []),
    ...(openChain(parsed, "openEnd") ?? []),
  ]);
  const only = parsed.content.length === 1 ? parsed.content[0] : undefined;
  const replacedAtom =
    !("openStart" in parsed) &&
    !("openEnd" in parsed) &&
    only !== undefined &&
    !isInlineV4(only) &&
    BLOCK_ATOM_TYPES_V5.has(only.type);
  const visit = (nodes: readonly (BlockV4 | InlineV4)[], at: string) => {
    nodes.forEach((node, i) => {
      if (isInlineV4(node)) return;
      if (!onChain.has(node) && !replacedAtom && node.attrs.nodeId !== null) {
        reject("new_block_has_id", `${at}[${i}].attrs.nodeId`);
      }
      visit(node.content ?? [], `${at}[${i}].content`);
    });
  };
  visit(parsed.content, `${path}.content`);
}

const NODE_ERROR_CODES: ReadonlySet<ValidationErrorCode> = new Set([
  "NODE_TYPE_INVALID",
  "INLINE_TYPE_INVALID",
  "BOX_CHILDREN_INVALID",
  "CODE_CONTENT_INVALID",
  "CITATION_NOT_ALLOWED",
  "FOOTNOTE_NOT_ALLOWED",
  "CROSS_REFERENCE_NOT_ALLOWED",
  "INLINE_FORMULA_NOT_ALLOWED",
  "FOOTNOTE_CONTENT_INVALID",
]);
const MARK_ERROR_CODES: ReadonlySet<ValidationErrorCode> = new Set([
  "MARK_INVALID",
  "MARK_ATTRIBUTE_INVALID",
  "MARKS_DUPLICATE",
  "MARKS_UNSORTED",
  "MARKS_EXCLUSIVE",
]);

function rejectionOf(code: ValidationErrorCode): EditStepRejection {
  if (NODE_ERROR_CODES.has(code)) return "invalid_node";
  if (MARK_ERROR_CODES.has(code)) return "invalid_mark";
  if (code === "ADJACENT_TEXT_SAME_MARKS") return "not_canonical";
  if (code === "NODE_ID_DUPLICATE") return "invalid_node_id";
  if (code === "UNKNOWN_FIELD") return "unknown_field";
  return "invalid_value";
}

/** A node id no node of the slice holds, for a new block while it is validated. */
function placeholderIds(parsed: SliceV4): () => string {
  const used = new Set<string>();
  const visit = (nodes: readonly (BlockV4 | InlineV4)[]) => {
    for (const node of nodes) {
      if (isInlineV4(node)) {
        if (node.type === "footnote" && node.id !== undefined) used.add(node.id);
        continue;
      }
      if (node.attrs.nodeId !== null) used.add(node.attrs.nodeId);
      visit(node.content ?? []);
    }
  };
  visit(parsed.content);
  let next = 0;
  return () => {
    let id: string;
    do {
      next += 1;
      id = `00000000-0000-4000-8000-${next.toString(16).padStart(12, "0")}`;
    } while (used.has(id));
    return id;
  };
}

function documentMark(mark: EditStepMarkV5): unknown {
  if (mark.attrs !== undefined) return { ...mark.attrs, type: mark.type };
  return MARK_ATTRS.has(mark.type) ? { type: mark.type } : mark.type;
}

function documentInline(node: InlineV4): unknown {
  if (node.type !== "text") return node;
  return { marks: (node.marks ?? []).map(documentMark), text: node.text, type: "text" };
}

/** The document form of a slice block (§2): `nodeId` is the `id`, content the `children`. */
function documentBlock(node: BlockV4, nextId: () => string): unknown {
  const { nodeId: id, ...rest } = node.attrs;
  const block: Record<string, unknown> = { ...rest, id: id ?? nextId(), type: node.type };
  // ProseMirror materializes the optional paragraph variantGroup as null. Omit it only in the document projection.
  if (node.type === "paragraph" && block.variantGroup === null) delete block.variantGroup;
  // Likewise the optional list level (§2.3): `null` is the absent level 0.
  if (LIST_ITEM_TYPES.has(node.type) && block.level === null) delete block.level;
  // And its marker and start of v5 (§2.16, §2.17).
  if (LIST_ITEM_TYPES.has(node.type) && block.listStyle === null) delete block.listStyle;
  if (node.type === "orderedItem" && block.start === null) delete block.start;
  // And a paragraph's `align` and `indent` of v5 (§2.1, §2.2): `null` is absent.
  if (node.type === "paragraph" && block.align === null) delete block.align;
  if (node.type === "paragraph" && block.indent === null) delete block.indent;
  // And its `style` (§2.24).
  if (node.type === "paragraph" && block.style === null) delete block.style;
  // And the `layout` of a text block of v5 (§2.18).
  if (LAYOUT_BLOCK_TYPES.has(node.type) && block.layout === null) delete block.layout;
  for (const field of LIST_AND_SECTION_FIELDS.get(node.type) ?? []) {
    if (block[field] === null) delete block[field];
  }
  const rule = BLOCKS_V5.get(node.type)!;
  if (rule.content === "paragraphs") {
    // A box without content is the wrapper of a `replaceAround`: one empty
    // paragraph stands in for the paragraphs it will hold.
    const children = (node.content ?? []) as BlockV4[];
    block.children =
      children.length > 0
        ? children.map((child) => documentBlock(child, nextId))
        : [{ children: [], id: nextId(), type: "paragraph" }];
  } else if (rule.content !== null) {
    block.children = ((node.content ?? []) as InlineV4[]).map(documentInline);
  }
  return block;
}

/**
 * The value of every field and mark of the slice, judged by the validator of
 * the format's version (`validateRichDocument`) over its document form: text
 * in a paragraph, blocks as they are. The first error is the answer, at the
 * path of the step it came from.
 */
function checkSliceFields(parsed: SliceV4, path: string, version: RichSchemaVersion): void {
  const nextId = placeholderIds(parsed);
  const inlineSlice = isInlineV4(parsed.content[0]!);
  const nodes = inlineSlice
    ? [
        {
          children: (parsed.content as InlineV4[]).map(documentInline),
          id: nextId(),
          type: "paragraph",
        },
      ]
    : (parsed.content as BlockV4[]).map((node) => documentBlock(node, nextId));
  // A slice can carry a code block with only part of its text, or none, so
  // the lines of `highlightLines` are bounded by the resulting document (§2.31).
  const outcome = validateRichDocument({ nodes, schemaVersion: version, sources: [] }, version, {
    partialText: true,
  });
  if (outcome.ok) return;
  const error = outcome.errors[0]!;
  // Only the part inside the slice is rewritten, never the step's own path.
  const prefix = inlineSlice ? "$.nodes[0].children" : "$.nodes";
  reject(rejectionOf(error.code), `${path}.content${stepPathOf(error.path.slice(prefix.length))}`);
}

/** A path of the document form written as the path of the step form. */
function stepPathOf(documentPath: string): string {
  return documentPath
    .replace(/\.children\[/g, ".content[")
    .replace(/\.marks\[(\d+)\]\.(?!type\b)(\w+)/g, ".marks[$1].attrs.$2")
    .replace(/(\])\.(?!content\b|marks\b|type\b|text\b|attrs\b)(\w+)/g, "$1.attrs.$2")
    .replace(/\.attrs\.id\b/g, ".attrs.nodeId");
}

const STRUCTURE_FORMS = ["markup", "wrap", "lift"] as const;

function replaceStepV4(value: unknown, path: string, budget: Budget): EditStepV5 {
  const own = fields(
    value,
    path,
    ["stepType", "from", "to"],
    ["slice", "structure", "removedSha256"],
  );
  const from = position(own.from, `${path}.from`);
  const to = position(own.to, `${path}.to`);
  if (to < from || (to === from && !("slice" in own))) {
    reject("invalid_position", `${path}.to`);
  }
  if ("structure" in own && own.structure !== true) {
    reject("invalid_value", `${path}.structure`);
  }
  const removes = to > from && !("structure" in own);
  if (removes !== "removedSha256" in own) {
    reject(removes ? "missing_field" : "invalid_removed_hash", `${path}.removedSha256`);
  }
  const hash = removes ? removedHash(own.removedSha256, `${path}.removedSha256`) : null;
  const parsed = "slice" in own ? sliceV4(own.slice, `${path}.slice`, budget) : null;
  if (parsed) newBlocksV4HaveNoId(parsed, `${path}.slice`);
  return {
    from,
    ...(hash === null ? {} : { removedSha256: hash }),
    ...(parsed ? { slice: parsed } : {}),
    stepType: "replace",
    ...("structure" in own ? { structure: true as const } : {}),
    to,
  };
}

/**
 * Three forms only (§9 t. 5): a block's type or fields change and its content
 * stays (`markup`, as in v1 to v3); paragraphs are wrapped in a new box
 * (`wrap`, ProseMirror `wrapIn`); a whole box is taken off its paragraphs
 * (`lift`). The slice holds the one new block, without content.
 */
function replaceAroundStepV4(value: unknown, path: string, budget: Budget): EditStepV5 {
  const own = fields(
    value,
    path,
    ["stepType", "from", "to", "gapFrom", "gapTo", "insert", "structure"],
    ["slice"],
  );
  const from = position(own.from, `${path}.from`);
  const to = position(own.to, `${path}.to`);
  const gapFrom = position(own.gapFrom, `${path}.gapFrom`);
  const gapTo = position(own.gapTo, `${path}.gapTo`);
  if (own.structure !== true) reject("invalid_value", `${path}.structure`);
  if (own.insert !== 0 && own.insert !== 1) reject("invalid_value", `${path}.insert`);
  const inner = gapFrom === from + 1 && gapTo === to - 1 && gapTo >= gapFrom;
  const whole = gapFrom === from && gapTo === to && to > from;
  const form: (typeof STRUCTURE_FORMS)[number] | null =
    own.insert === 0 ? (inner ? "lift" : null) : inner ? "markup" : whole ? "wrap" : null;
  if (form === null) reject("invalid_position", `${path}.gapFrom`);
  if (form === "lift") {
    if ("slice" in own) reject("invalid_slice", `${path}.slice`);
    return { from, gapFrom, gapTo, insert: 0, stepType: "replaceAround", structure: true, to };
  }
  if (!("slice" in own)) reject("missing_field", `${path}.slice`);
  const parsed = sliceV4(own.slice, `${path}.slice`, budget);
  const only = parsed.content[0]!;
  if (
    parsed.content.length !== 1 ||
    isInlineV4(only) ||
    "content" in only ||
    "openStart" in parsed ||
    "openEnd" in parsed ||
    BLOCK_ATOM_TYPES_V5.has(only.type) ||
    (form === "wrap" && (only.type !== "box" || only.attrs.nodeId !== null))
  ) {
    reject("invalid_slice", `${path}.slice`);
  }
  return {
    from,
    gapFrom,
    gapTo,
    insert: 1,
    slice: parsed,
    stepType: "replaceAround",
    structure: true,
    to,
  };
}

function markStepV4(
  value: unknown,
  path: string,
  stepType: "addMark" | "removeMark",
  version: RichSchemaVersion,
): EditStepV5 {
  const own = fields(value, path, ["stepType", "from", "to", "mark"]);
  const from = position(own.from, `${path}.from`);
  const to = position(own.to, `${path}.to`);
  if (to <= from) reject("invalid_position", `${path}.to`);
  if (from === 0) reject("invalid_position", `${path}.from`);
  const parsed = markV4(own.mark, `${path}.mark`, version);
  // ✓ B-7: provenance enters and leaves only with its text.
  if (PROVENANCE_MARKS.has(parsed.type)) reject("invalid_mark", `${path}.mark.type`);
  const errors: ValidationError[] = [];
  validateRichDocument(
    {
      nodes: [
        {
          children: [{ marks: [documentMark(parsed)], text: "x", type: "text" }],
          id: "00000000-0000-4000-8000-000000000000",
          type: "paragraph",
        },
      ],
      schemaVersion: version,
      sources: [],
    },
    version,
  ).ok || errors.push({ path: "", code: "MARK_ATTRIBUTE_INVALID" });
  if (errors.length > 0) reject("invalid_mark", `${path}.mark`);
  return { from, mark: parsed, stepType, to };
}

function coverSetStep(value: unknown, path: string, budget: Budget): EditStepV5 {
  const own = fields(value, path, ["stepType"], ["cover", "removedSha256"]);
  const hash =
    "removedSha256" in own ? removedHash(own.removedSha256, `${path}.removedSha256`) : null;
  let cover: DocumentCover | null = null;
  if ("cover" in own) {
    spend(budget, MIN_OBJECT_BYTES, `${path}.cover`);
    const errors: ValidationError[] = [];
    cover = validateCover(own.cover, errors);
    if (errors.length > 0 || cover === null) {
      reject(
        "invalid_value",
        `${path}.cover${(errors[0]?.path ?? "$.cover").slice("$.cover".length)}`,
      );
    }
  }
  return {
    ...(cover === null ? {} : { cover: sortKeys(cover) }),
    ...(hash === null ? {} : { removedSha256: hash }),
    stepType: "coverSet",
  };
}

/** As `coverSetStep`, for the paragraph styles of a document v5. */
function paragraphStylesSetStep(value: unknown, path: string, budget: Budget): EditStepV5 {
  const own = fields(value, path, ["stepType"], ["paragraphStyles", "removedSha256"]);
  const hash =
    "removedSha256" in own ? removedHash(own.removedSha256, `${path}.removedSha256`) : null;
  let paragraphStyles: ParagraphStyle[] | null = null;
  if ("paragraphStyles" in own) {
    spend(budget, MIN_OBJECT_BYTES, `${path}.paragraphStyles`);
    const errors: ValidationError[] = [];
    paragraphStyles = validateParagraphStyles(own.paragraphStyles, errors);
    if (paragraphStyles === null) {
      reject("invalid_value", `${path}${errors[0]!.path.slice("$".length)}`);
    }
  }
  return {
    ...(paragraphStyles === null ? {} : { paragraphStyles }),
    ...(hash === null ? {} : { removedSha256: hash }),
    stepType: "paragraphStylesSet",
  };
}

/** As `coverSetStep`, for the macros of a document v5. */
function formulaMacrosSetStep(value: unknown, path: string, budget: Budget): EditStepV5 {
  const own = fields(value, path, ["stepType"], ["formulaMacros", "removedSha256"]);
  const hash =
    "removedSha256" in own ? removedHash(own.removedSha256, `${path}.removedSha256`) : null;
  let formulaMacros: FormulaMacro[] | null = null;
  if ("formulaMacros" in own) {
    spend(budget, MIN_OBJECT_BYTES, `${path}.formulaMacros`);
    const errors: ValidationError[] = [];
    formulaMacros = validateFormulaMacros(own.formulaMacros, errors);
    if (formulaMacros === null) {
      reject("invalid_value", `${path}${errors[0]!.path.slice("$".length)}`);
    }
  }
  return {
    ...(formulaMacros === null ? {} : { formulaMacros }),
    ...(hash === null ? {} : { removedSha256: hash }),
    stepType: "formulaMacrosSet",
  };
}

/** The value is one, so no hash of the old one stands beside it. */
function bibliographyGroupsSetStep(value: unknown, path: string): EditStepV5 {
  const own = fields(value, path, ["stepType"], ["bibliographyGroups"]);
  if (!("bibliographyGroups" in own)) return { stepType: "bibliographyGroupsSet" };
  if (own.bibliographyGroups !== "sourceType") {
    reject("invalid_value", `${path}.bibliographyGroups`);
  }
  return { bibliographyGroups: own.bibliographyGroups, stepType: "bibliographyGroupsSet" };
}

function stepShapeV4(value: unknown, path: string, budget: Budget): EditStepV5 {
  if (!isPlainObject(value)) {
    reject("not_object", path);
  }
  const stepType = Object.hasOwn(value, "stepType") ? value.stepType : undefined;
  spend(budget, MIN_OBJECT_BYTES, path);
  switch (stepType) {
    case "replace":
      return replaceStepV4(value, path, budget);
    case "replaceAround":
      return replaceAroundStepV4(value, path, budget);
    case "addMark":
    case "removeMark":
      return markStepV4(value, path, stepType, budget.version as RichSchemaVersion);
    case "attr":
      return attrStep(value, path) as EditStepV5;
    case "sourceSet":
      return sourceSetStep(value, path, budget);
    case "sourceRemove":
      return sourceRemoveStep(value, path) as EditStepV5;
    case "coverSet":
      return coverSetStep(value, path, budget);
    case "paragraphStylesSet":
      // v5 §9: v4 has no such field, so no such step either.
      return budget.version === 5
        ? paragraphStylesSetStep(value, path, budget)
        : unknownStep(value, path);
    case "formulaMacrosSet":
      // v5 §9: v4 has no such field, so no such step either.
      return budget.version === 5
        ? formulaMacrosSetStep(value, path, budget)
        : unknownStep(value, path);
    case "bibliographyGroupsSet":
      // v5 §9: v4 has no such field, so no such step either.
      return budget.version === 5
        ? bibliographyGroupsSetStep(value, path)
        : unknownStep(value, path);
    default:
      return unknownStep(value, path);
  }
}

/**
 * Reads the steps of one event of `ductus-edit-steps-v4`. Never throws. The
 * answer is a fresh copy with sorted keys, under the same byte limit as every
 * format (`MAX_EDIT_STEP_BYTES` over the whole array).
 */
export function parseEditStepsV4(steps: unknown): EditStepsV4Result {
  // Under v4 rules every v5 field and mark is refused, so the steps are of v4.
  return parseRichEditSteps(steps, 4) as EditStepsV4Result;
}

/** Reads the steps of one event of `ductus-edit-steps-v5`, as v4 with the rules of v5. */
export function parseEditStepsV5(steps: unknown): EditStepsV5Result {
  return parseRichEditSteps(steps, 5);
}

function parseRichEditSteps(steps: unknown, version: RichSchemaVersion): EditStepsV5Result {
  return guarded(() => {
    if (!Array.isArray(steps)) {
      return reject("steps_not_array", "$");
    }
    const budget: Budget = { floor: 0, exact: 2, version };
    const list = items(steps, "$", "steps_empty");
    return {
      ok: true,
      steps: list.map((item, i) => {
        budget.exact += i === 0 ? 0 : 1;
        const parsed = stepShapeV4(item, `$[${i}]`, budget);
        budget.exact += utf8Length(JSON.stringify(parsed));
        if (budget.exact > MAX_EDIT_STEP_BYTES) {
          reject("too_large", `$[${i}]`);
        }
        return parsed;
      }),
    } as EditStepsV5Result;
  });
}
