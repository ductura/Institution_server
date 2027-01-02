import {
  Fragment,
  Schema,
  type MarkSpec,
  type Node as PmNode,
  type NodeSpec,
  type ResolvedPos,
} from "@tiptap/pm/model";
import { Step } from "@tiptap/pm/transform";

import {
  BLOCK_ATOM_TYPES_V4,
  BLOCK_ATOM_TYPES_V5,
  CITATION_ADDED_FIELDS_V5,
  LAYOUT_BLOCKS,
  LAYOUT_BLOCK_TYPES,
  LIST_AND_SECTION_FIELDS,
  LIST_ITEM_TYPES,
  canonicalizeJcs,
  EDIT_STEP_FORMAT_V4,
  EDIT_STEP_FORMAT_V5,
  EvidenceContentNotSupportedV2,
  MARK_V4_ORDER,
  MARK_V5_ORDER,
  MAX_DOCUMENT_SOURCES,
  parseEditSteps,
  validateVersionedDocument,
  type CanonicalDocumentV5,
  type DocumentCover,
  type DocumentNodeV5,
  type DocumentSourceV5,
  type EditStepBlockV5,
  type EditStepInlineV5,
  type EditStepMarkV5,
  type EditStepSliceV5,
  type EditStepV5,
  type EvidenceEventV5,
  type BibliographyGroups,
  type FormulaMacro,
  type ParagraphStyle,
  type InlineNodeV5,
  type JcsJsonValue,
  type MarkV5,
  type RichSchemaVersion,
  TABLE_CELL_ALIGN_FIELDS,
  TABLE_FORMULA_FIELDS,
  TABLE_LOOK_FIELDS,
  TABLE_NOTE_FIELDS,
  TABLE_DECIMAL_FIELDS,
} from "../../domain/index.ts";

import { settleBlocks } from "./edit-steps-block-cache.ts";
import {
  refuse,
  removedRangeCanonical,
  type RemovedRangeClaim,
  type StepBoundary,
} from "./edit-steps-v1-rules.ts";
import { stepWork } from "./edit-steps-work.ts";
import { hasLektaReplacementRange } from "./lekta-range.ts";

/**
 * Rules of the `ductus-edit-steps-v4` replayer (KR-V4-SRV; contract
 * docs/contracts/document-schema-v4.md §9 and §11, "replay v4"), and of
 * `ductus-edit-steps-v5` (ED-OGL-POPISI-SRV-2; docs/contracts/
 * document-schema-v5.md §9), which is v4 with the schema of v5: a paragraph
 * also has `align` and `indent`, a table `columnWidths` and its look, an image `alt`,
 * `wrap` and `chartSource` (ED-POB-64-SRV-2), a citation the fields of §2.13,
 * every text block but code a `layout` (§2.18), and the marks are those of
 * its §3. Each version reads only its own format and its own documents. Shared by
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
 * like a removed range, and the paragraph styles and the macros of v5 only by
 * `paragraphStylesSet` and `formulaMacrosSet` alike, and the groups of the
 * literature by `bibliographyGroupsSet`, without a claim; sources change by `sourceSet`
 * and `sourceRemove` as in v2. Marks never stay on an atom (v2 and v3 §3.1),
 * and a code block takes only `paste` and `imported` (§4.2), which ProseMirror
 * itself enforces.
 */

/** The state a v4 replay carries: the ProseMirror document, the sources, the cover, and the paragraph styles, macros and groups of the literature of v5. */
export type EditStepsV4Document = {
  readonly doc: PmNode;
  readonly sources: readonly DocumentSourceV5[];
  readonly cover: DocumentCover | null;
  readonly paragraphStyles: readonly ParagraphStyle[] | null;
  readonly formulaMacros: readonly FormulaMacro[] | null;
  readonly bibliographyGroups: BibliographyGroups | null;
};

/**
 * The replay of one event: yields every claim in order and after every step on
 * the text its work (`edit-steps-work.ts`), returns the state.
 */
export type EditStepsV4Run = Generator<
  RemovedRangeClaim | StepBoundary | number,
  EditStepsV4Document,
  void
>;

/** The inline atoms of v4 (v3 §3 and §4.1) and their attributes, required first. */
const INLINE_ATOMS: Readonly<Record<string, { required: string[]; optional: string[] }>> = {
  citation: { required: ["sourceId"], optional: ["locator", "rq", "via"] },
  // `content` (v4 §3.3) is an attribute like any other: the run as the document writes it.
  footnote: { required: ["text"], optional: ["content"] },
  crossReference: { required: ["targetId"], optional: [] },
  inlineFormula: { required: ["tex"], optional: [] },
};

// `field` (v5 §2.32) is not one of them: only v5 has it.
const isInlineAtom = (type: unknown): type is string =>
  type === "field" || (typeof type === "string" && Object.hasOwn(INLINE_ATOMS, type));

const required = (names: readonly string[]) => names.map((name) => [name, {}] as const);
const optional = (names: readonly string[]) =>
  names.map((name) => [name, { default: null }] as const);
const attrsOf = (req: readonly string[], opt: readonly string[]) =>
  Object.fromEntries([...required(req), ...optional(["nodeId", ...opt])]);

/** The optional atom fields v5 has beyond v4 (v5 §2.4 to §2.15), by node type. */
const ADDED_ATOM_FIELDS_V5: Readonly<
  Record<"citation" | "crossReference" | "footnote" | "image" | "table", readonly string[]>
> = {
  citation: CITATION_ADDED_FIELDS_V5,
  crossReference: ["form"],
  footnote: ["id"],
  image: ["alt", "chartSource", "group", "license", "usageRight", "wrap"],
  table: [
    "columnWidths",
    ...TABLE_LOOK_FIELDS,
    ...TABLE_CELL_ALIGN_FIELDS,
    ...TABLE_NOTE_FIELDS,
    ...TABLE_FORMULA_FIELDS,
    ...TABLE_DECIMAL_FIELDS,
  ],
};

/** Fields that came into a client's schema together, all or none. */
type FieldGroup = readonly [types: readonly string[], fields: readonly string[]];
const FOOTNOTE_CONTENT: FieldGroup = [["footnote"], ["content"]];
const ITEM_LEVEL: FieldGroup = [["bulletItem", "orderedItem"], ["level"]];
const IMAGE_ALT: FieldGroup = [["image"], ["alt"]];
const IMAGE_SIDE: FieldGroup = [["image"], ["chartSource", "wrap"]];
const IMAGE_USAGE: FieldGroup = [["image"], ["usageRight"]];
const IMAGE_LICENSE: FieldGroup = [["image"], ["license"]];
const IMAGE_GROUP: FieldGroup = [["image"], ["group"]];
const TABLE_WIDTHS: FieldGroup = [["table"], ["columnWidths"]];
const TABLE_LOOK: FieldGroup = [["table"], TABLE_LOOK_FIELDS];
const TABLE_CELL_ALIGN: FieldGroup = [["table"], TABLE_CELL_ALIGN_FIELDS];
const TABLE_NOTE: FieldGroup = [["table"], TABLE_NOTE_FIELDS];
const TABLE_FORMULA: FieldGroup = [["table"], TABLE_FORMULA_FIELDS];
const TABLE_DECIMAL: FieldGroup = [["table"], TABLE_DECIMAL_FIELDS];
const BULLET_LOOK: FieldGroup = [["bulletItem"], ["listStyle"]];
const ORDERED_LOOK: FieldGroup = [["orderedItem"], ["listStyle", "start"]];
const CITATION_PURPOSE: FieldGroup = [["citation"], ["purpose"]];
const PARAGRAPH_STYLE: FieldGroup = [["paragraph"], ["style"]];
/** The five fields a citation had before `purpose`. */
const CITATION_SOURCES: FieldGroup = [
  ["citation"],
  CITATION_ADDED_FIELDS_V5.filter((field) => field !== "purpose"),
];
const LAYOUT: FieldGroup = [LAYOUT_BLOCKS, ["layout"]];
const LISTS_AND_SECTIONS: readonly FieldGroup[] = [...LIST_AND_SECTION_FIELDS].map(
  ([block, fields]) => [
    [block],
    fields.filter((field) => field !== "appendix" && field !== "unnumbered"),
  ],
);
/** `appendix` of a heading (§2.29) came after all the others. */
const APPENDIX: FieldGroup = [["heading"], ["appendix"]];
/** `unnumbered` of a heading (§2.37): no older schema has it, today's editor writes it only with a value. */
const UNNUMBERED: FieldGroup = [["heading"], ["unnumbered"]];
/**
 * `form` of a cross reference and `id` of a footnote (§2.34): every client signs
 * each, apart from the other, only in a range that has a value of it. So they
 * add no choice to the schemas below: without a value they are in none of the forms.
 */
const SIGNED_WITH_A_VALUE: Readonly<Record<RichSchemaVersion, readonly FieldGroup[]>> = {
  4: [],
  5: [
    [["crossReference"], ["form"]],
    [["footnote"], ["id"]],
    [["box"], ["numbering", "title"]],
  ],
};

const CODE_EXTRAS: FieldGroup = [["codeBlock"], ["highlightLines", "origin", "role"]];

/**
 * What each schema a client has signed with lacks, today's first (v4 §9 t. 4,
 * v5 §11.1 t. 8). The browser's editor has neither `content` of a footnote
 * nor, in v4, `level` of a list item. In v5 its fields came in this order:
 * `alt`; the image's other two with the column widths; the look of a table.
 * The fields of a citation and of cells may come in either order, and those of
 * a list item (all together) before, between or after them. `layout` comes
 * after all of these, and the fields of `LIST_AND_SECTION_FIELDS` (all
 * together) with it or after it: a schema that has them lacks nothing but
 * `content` of a footnote. `purpose` of a citation comes after its other fields
 * and those of cells and lists, and before, between or after `layout` and the
 * fields of lists and sections. The `style` of a paragraph comes after all of these but
 * `purpose`. The lines and the note of a table come after the fields of lists, and before or
 * after any of `layout`, the fields of lists and sections, `style` and `purpose`.
 * A field `group` of an image and `appendix` of a heading came later, each on its own, so
 * each entry also stands with and without them. A field added to v5 after these goes to
 * `OMITTED_WHILE_UNUSED` and `ADDED_LACKED`, not into this list: a choice with every entry
 * would double the forms, and each one tried counts as work.
 */
/**
 * Fields of v5 that today's editor writes only where the range holds a value of one (web
 * `withoutUnusedKeptAttrs`), with its schema otherwise whole but for `content` of a footnote.
 */
const ADDED_WHILE_UNUSED = [IMAGE_USAGE, IMAGE_LICENSE, TABLE_FORMULA, CODE_EXTRAS, TABLE_DECIMAL];
const OMITTED_WHILE_UNUSED = [APPENDIX, UNNUMBERED, IMAGE_GROUP, ...ADDED_WHILE_UNUSED];
/**
 * What a schema may lack of `ADDED_WHILE_UNUSED`, in the order the passes over the older
 * schemas are tried: all of them or none, then a schema from between, which has `usageRight`,
 * then `license` too, then also the further fields of a code block. The decimal
 * columns of a table came last: a schema may lack only those, or have them and
 * lack all of the others.
 */
const ADDED_LACKED: readonly (readonly FieldGroup[])[] = [
  ADDED_WHILE_UNUSED,
  [],
  // An editor that writes `decimalColumns` also where it holds no value.
  ADDED_WHILE_UNUSED.slice(0, -1),
  [TABLE_DECIMAL],
  ADDED_WHILE_UNUSED.slice(1),
  ADDED_WHILE_UNUSED.slice(2),
  [TABLE_FORMULA, TABLE_DECIMAL],
];

const LIST_LOOK = [BULLET_LOOK, ORDERED_LOOK];
const NEWEST_V5 = [CITATION_SOURCES, TABLE_CELL_ALIGN];
/** What a schema that has every earlier field may still lack beside `purpose`. */
const WITHOUT_PURPOSE: readonly FieldGroup[][] = [
  [LAYOUT, ...LISTS_AND_SECTIONS],
  [...LISTS_AND_SECTIONS],
  [],
];
export const LACKED_BY_CLIENTS: Readonly<
  Record<RichSchemaVersion, readonly (readonly FieldGroup[])[]>
> = {
  4: [[FOOTNOTE_CONTENT, ITEM_LEVEL], [FOOTNOTE_CONTENT], [ITEM_LEVEL]],
  5: [
    ...[NEWEST_V5, [TABLE_CELL_ALIGN], [CITATION_SOURCES], []].flatMap((lacked) => [
      [...lacked, ...LIST_LOOK],
      lacked,
    ]),
    [...NEWEST_V5, ...LIST_LOOK, TABLE_LOOK],
    [...NEWEST_V5, ...LIST_LOOK, TABLE_LOOK, TABLE_WIDTHS, IMAGE_SIDE],
    [...NEWEST_V5, ...LIST_LOOK, TABLE_LOOK, TABLE_WIDTHS, IMAGE_SIDE, IMAGE_ALT],
  ]
    .map((lacked) => [...lacked, LAYOUT, ...LISTS_AND_SECTIONS])
    .concat([[...LISTS_AND_SECTIONS], []])
    .map((lacked) => [...lacked, CITATION_PURPOSE])
    .concat(WITHOUT_PURPOSE)
    .map((lacked) => [...lacked, PARAGRAPH_STYLE])
    .concat([[CITATION_PURPOSE], []])
    .map((lacked) => [...lacked, TABLE_NOTE])
    .concat(
      [...WITHOUT_PURPOSE.map((lacked) => [...lacked, PARAGRAPH_STYLE]), []].flatMap((lacked) => [
        [...lacked, CITATION_PURPOSE],
        lacked,
      ]),
    )
    .flatMap((lacked) => [[...lacked, IMAGE_GROUP], lacked])
    .flatMap((lacked) => [[FOOTNOTE_CONTENT, ...lacked], lacked])
    .flatMap((lacked) => [[...lacked, APPENDIX], lacked]),
};

const schemas = new Map<RichSchemaVersion, Schema>();

/**
 * The ProseMirror schema of document v4. The editor v4 (WEB-10C) must use a
 * schema that gives the same JSON, or its steps do not replay (§9, end). Mark
 * types are declared in the canonical order of §3, so ProseMirror sorts a
 * text's marks the way the document writes them.
 */
export function editStepsV4Schema(): Schema {
  return richSchema(4);
}

/**
 * The ProseMirror schema of document v5 (v5 §9 t. 1 and 4): that of v4, a
 * paragraph also with `align` and `indent` (default `null`, an absent field),
 * a table, an image and a citation also with their added fields (the same
 * default; §9 t. 5 and 8), a text block but code also with `layout` (§2.18),
 * and the marks of v5 in the order of `MARK_V5_ORDER`. The level
 * of a list item is an attribute as in v4, beside `listStyle` and `start`; their
 * values are the reader's to check.
 */
export function editStepsV5Schema(): Schema {
  return richSchema(5);
}

/** The marks v5 adds, where `MARK_V5_ORDER` has them; `underline` and `underlineStyle` exclude each other (§3). */
const MARKS_V5: Readonly<
  Record<"afterUnderline" | "afterSub" | "afterLink", Record<string, MarkSpec>>
> = {
  afterUnderline: {
    underlineStyle: {
      attrs: { style: {}, color: { default: null } },
      excludes: "underline underlineStyle",
    },
    strike: {},
    smallCaps: {},
  },
  afterSub: {
    textColor: { attrs: { color: {} } },
    letterSpacing: { attrs: { twips: {} } },
  },
  afterLink: {
    indexTerm: {
      attrs: {
        term: { default: null },
        sub: { default: null },
        see: { default: null },
        seeAlso: { default: null },
      },
    },
  },
};

function richSchema(version: RichSchemaVersion): Schema {
  const cached = schemas.get(version);
  if (cached) return cached;
  const v5 = version === 5;
  const added = (type: keyof typeof ADDED_ATOM_FIELDS_V5) => (v5 ? ADDED_ATOM_FIELDS_V5[type] : []);
  const inlineAtom = (name: string) => ({
    group: "inline",
    inline: true,
    atom: true,
    attrs: Object.fromEntries([
      ...required(INLINE_ATOMS[name]!.required),
      ...optional(INLINE_ATOMS[name]!.optional),
      ...optional(
        name === "inlineFormula" ? [] : added(name as "citation" | "crossReference" | "footnote"),
      ),
    ]),
  });
  // The line break has no attributes and no marks (v5 §2.23).
  const lineBreak: Record<string, NodeSpec> = v5
    ? {
        hardBreak: { group: "inline", inline: true, atom: true },
        field: { group: "inline", inline: true, atom: true, attrs: { field: {} } },
      }
    : {};
  const layout = v5 ? ["layout"] : [];
  const own = (type: string) => (v5 ? (LIST_AND_SECTION_FIELDS.get(type) ?? []) : []);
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
  // The blocks only v5 has (v5 §2.28 and §2.36).
  const atomsV5: Record<string, NodeSpec> = v5
    ? { music: blockAtom(["notation", "source"], ["caption"]), horizontalRule: blockAtom([]) }
    : {};
  const schema = new Schema({
    topNode: "doc",
    nodes: {
      doc: { content: "block+" },
      paragraph: textBlock(
        "inline*",
        v5
          ? ["align", "indent", "variantGroup", ...layout, ...own("paragraph"), "style"]
          : ["variantGroup"],
      ),
      heading: {
        group: "block",
        content: v5 ? "(text | hardBreak | field)*" : "text*",
        attrs: attrsOf(["level"], [...layout, ...own("heading")]),
      },
      bulletItem: textBlock(
        "inline*",
        v5 ? ["level", "listStyle", ...layout, ...own("bulletItem")] : ["level"],
      ),
      orderedItem: textBlock(
        "inline*",
        v5 ? ["level", "listStyle", "start", ...layout] : ["level"],
      ),
      quote: textBlock("inline*", layout),
      codeBlock: {
        ...textBlock("text*", [
          "caption",
          "language",
          ...(v5 ? ["highlightLines", "origin", "role"] : []),
        ]),
        code: true,
        marks: "paste imported",
      },
      box: {
        group: "block",
        content: "paragraph+",
        attrs: attrsOf(["kind"], v5 ? ["title", "numbering"] : []),
      },
      formula: blockAtom(["tex"]),
      pageBreak: blockAtom([]),
      table: blockAtom(
        ["header", "landscape", "rows", "stripes"],
        ["cellFills", "headerFill", "merges", "source", "title", ...added("table")],
      ),
      image: blockAtom(
        ["align", "landscape", "widthPercent"],
        ["attachmentId", "attachmentSha256", "crop", "source", "title", ...added("image")],
      ),
      ...atomsV5,
      text: { group: "inline" },
      citation: inlineAtom("citation"),
      footnote: inlineAtom("footnote"),
      crossReference: inlineAtom("crossReference"),
      inlineFormula: inlineAtom("inlineFormula"),
      ...lineBreak,
    },
    marks: {
      bold: {},
      italic: {},
      underline: v5 ? { excludes: "underline underlineStyle" } : {},
      ...(v5 ? MARKS_V5.afterUnderline : {}),
      sup: { excludes: "sup sub" },
      sub: { excludes: "sup sub" },
      ...(v5 ? MARKS_V5.afterSub : {}),
      highlight: { attrs: { color: {} } },
      lang: { attrs: { lang: {} } },
      link: { attrs: { href: {} } },
      ...(v5 ? MARKS_V5.afterLink : {}),
      paste: { attrs: { pasteId: {}, sourceId: { default: null } } },
      imported: {},
    },
  });
  schemas.set(version, schema);
  return schema;
}

// --- the step form and ProseMirror's JSON -----------------------------------

/** Every attribute of `type` in the schema, `null` where the step leaves it out. */
function filledAttrs(
  spec: Readonly<Record<string, unknown>>,
  given: Readonly<Record<string, unknown>> | undefined,
): Record<string, unknown> {
  return Object.fromEntries(Object.keys(spec).map((name) => [name, given?.[name] ?? null]));
}

function markToPm(schema: Schema, mark: EditStepMarkV5): Record<string, unknown> {
  const spec = schema.marks[mark.type]!.spec.attrs ?? {};
  return Object.keys(spec).length === 0
    ? { type: mark.type }
    : { type: mark.type, attrs: filledAttrs(spec, mark.attrs) };
}

function inlineToPm(schema: Schema, node: EditStepInlineV5): Record<string, unknown> {
  if (node.type === "text") {
    return node.marks
      ? { type: "text", text: node.text, marks: node.marks.map((mark) => markToPm(schema, mark)) }
      : { type: "text", text: node.text };
  }
  const spec = schema.nodes[node.type]!.spec.attrs ?? {};
  return { type: node.type, attrs: filledAttrs(spec, node as Record<string, unknown>) };
}

function blockToPm(schema: Schema, node: EditStepBlockV5): Record<string, unknown> {
  const spec = schema.nodes[node.type]!.spec.attrs ?? {};
  const json: Record<string, unknown> = { type: node.type, attrs: filledAttrs(spec, node.attrs) };
  if (node.content) {
    json.content = node.content.map((child) =>
      "attrs" in child && !isInlineAtom(child.type)
        ? blockToPm(schema, child as EditStepBlockV5)
        : inlineToPm(schema, child as EditStepInlineV5),
    );
  }
  return json;
}

function sliceToPm(schema: Schema, slice: EditStepSliceV5): Record<string, unknown> {
  const first = slice.content[0]!;
  const blocks = "attrs" in first && !isInlineAtom(first.type);
  return {
    content: blocks
      ? (slice.content as EditStepBlockV5[]).map((block) => blockToPm(schema, block))
      : (slice.content as EditStepInlineV5[]).map((inline) => inlineToPm(schema, inline)),
    ...(slice.openStart ? { openStart: slice.openStart } : {}),
    ...(slice.openEnd ? { openEnd: slice.openEnd } : {}),
  };
}

type ContentStep = Exclude<
  EditStepV5,
  {
    stepType:
      | "sourceSet"
      | "sourceRemove"
      | "coverSet"
      | "paragraphStylesSet"
      | "formulaMacrosSet"
      | "bibliographyGroupsSet";
  }
>;

/** The step in ProseMirror's JSON: without `removedSha256`, every attribute written. */
function stepToPm(schema: Schema, step: ContentStep): Record<string, unknown> {
  switch (step.stepType) {
    case "replace":
      return {
        stepType: "replace",
        from: step.from,
        to: step.to,
        ...(step.slice ? { slice: sliceToPm(schema, step.slice) } : {}),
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
        ...(step.slice ? { slice: sliceToPm(schema, step.slice) } : {}),
        structure: true,
      };
    case "addMark":
    case "removeMark":
      return {
        stepType: step.stepType,
        from: step.from,
        to: step.to,
        mark: markToPm(schema, step.mark),
      };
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

// --- removed ranges signed by a schema with fewer fields ---------------------

/**
 * The forms a removed range may have been signed in besides `canonical`
 * (v4 §9 t. 4, v5 §11.1). ProseMirror writes every attribute its schema
 * knows, so where a client's schema lacks an optional field, the range it
 * signed has no such key while this schema writes `null`: `content` of a
 * footnote and, in v4, `level` of a list item in the browser's editor; the
 * added fields of an image, a table and a citation in the older v5 clients.
 *
 * One schema wrote the whole range, so a form leaves out what one client's
 * schema lacked, on every node, and only while it is `null` on all of them: a
 * value the document holds is never dropped from the claim.
 *
 * The forms differ only in the attributes of the nodes that hold a group, so
 * the rest of the range is written once and shared by all of them.
 */
export function* olderRemovedRangeForms(
  version: RichSchemaVersion,
  canonical: string,
): Generator<string, void, void> {
  const range = JSON.parse(canonical) as Record<string, unknown>;
  const nodes: RangeNode[] = [];
  const collect = (content: unknown) => {
    if (!Array.isArray(content)) return;
    for (const node of content as RangeNode[]) {
      nodes.push(node);
      collect(node.content);
    }
  };
  collect(range.content);
  const absent: FieldGroup[] = [];
  const valued = new Set<FieldGroup>();
  const withValue = SIGNED_WITH_A_VALUE[version];
  const omitted = [...(version === 5 ? OMITTED_WHILE_UNUSED : []), ...withValue];
  for (const group of new Set([...LACKED_BY_CLIENTS[version].flat(), ...omitted])) {
    const attrs = nodes.flatMap((node) => attrsWith(group, node));
    if (attrs.length === 0) continue;
    if (attrs.every((own) => group[1].every((field) => own[field] === null))) absent.push(group);
    else valued.add(group);
  }
  // Bit i set: group i of `absent` is left out.
  const bitsOf = (lacked: readonly FieldGroup[]) =>
    absent.reduce((bits, group, i) => (lacked.includes(group) ? bits | (1 << i) : bits), 0);
  const forms = new Set<number>();
  // Today's editor is tried first.
  const unused = bitsOf(omitted);
  if (unused !== 0) forms.add(unused | bitsOf([FOOTNOTE_CONTENT])).add(unused);
  // Right after it, the same editor writing `decimalColumns` also where it holds no value.
  const kept = bitsOf(omitted.filter((group) => group !== TABLE_DECIMAL));
  if (kept !== 0) forms.add(kept | bitsOf([FOOTNOTE_CONTENT])).add(kept);
  // Then each older schema. A schema without a field the range has a value of did not sign it.
  const older = LACKED_BY_CLIENTS[version]
    .filter((lacked) => !lacked.some((group) => valued.has(group)))
    .map(bitsOf);
  for (const added of version === 5 ? ADDED_LACKED : [[]]) {
    const bits = bitsOf([...added, ...withValue, ...(version === 5 ? [UNNUMBERED] : [])]);
    for (const form of older) forms.add(form | bits);
  }
  forms.delete(0);
  if (forms.size === 0) return;
  const parts = rangeParts(range, absent);
  for (const form of forms) {
    yield parts.map((part) => (typeof part === "string" ? part : part(form))).join("");
  }
}

type RangeNode = { type?: unknown; attrs?: Record<string, unknown>; content?: unknown };

/** The attributes of `node` when it is of a type of the group and has all its fields. */
const attrsWith = ([types, fields]: FieldGroup, { type, attrs }: RangeNode) =>
  attrs && types.includes(type as string) && fields.every((field) => Object.hasOwn(attrs, field))
    ? [attrs]
    : [];

/**
 * The canonical JSON of a range in parts: text every form shares, and for the
 * attributes of a node that holds some of `groups` their text in a given form
 * (bit i set: group i is left out), written once for each choice it can show.
 */
function rangeParts(
  range: Record<string, unknown>,
  groups: readonly FieldGroup[],
): (string | ((form: number) => string))[] {
  const parts: (string | ((form: number) => string))[] = [];
  let shared = "";
  const attrsPart = (node: RangeNode, attrs: Record<string, unknown>) => {
    const held = groups.reduce(
      (bits, group, i) => (attrsWith(group, node).length > 0 ? bits | (1 << i) : bits),
      0,
    );
    if (held === 0) {
      shared += jcs(attrs);
      return;
    }
    const written = new Map<number, string>();
    parts.push(shared, (form) => {
      const left = form & held;
      let text = written.get(left);
      if (text === undefined) {
        const own = { ...attrs };
        groups.forEach(([, fields], i) => {
          if (left & (1 << i)) for (const field of fields) delete own[field];
        });
        text = jcs(own);
        written.set(left, text);
      }
      return text;
    });
    shared = "";
  };
  // Keys in UTF-16 order, as JCS writes them.
  const write = (node: Record<string, unknown>) => {
    Object.keys(node)
      .sort()
      .forEach((key, i) => {
        const value = node[key];
        shared += `${i === 0 ? "{" : ","}${jcs(key)}:`;
        if (key === "content" && Array.isArray(value)) {
          shared += "[";
          (value as Record<string, unknown>[]).forEach((child, at) => {
            if (at > 0) shared += ",";
            write(child);
          });
          shared += "]";
        } else if (key === "attrs" && node !== range && value) {
          attrsPart(node, value as Record<string, unknown>);
        } else {
          shared += jcs(value);
        }
      });
    shared += "}";
  };
  write(range);
  parts.push(shared);
  return parts;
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
function sameBlock(written: EditStepBlockV5, node: PmNode): boolean {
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
function chain(slice: EditStepSliceV5, side: "openStart" | "openEnd"): EditStepBlockV5[] {
  const nodes: EditStepBlockV5[] = [];
  let level = slice.content as readonly (EditStepBlockV5 | EditStepInlineV5)[];
  for (let i = 0; i < (slice[side] ?? 0); i += 1) {
    const node = (side === "openStart" ? level[0] : level[level.length - 1]) as EditStepBlockV5;
    nodes.push(node);
    level = node.content ?? [];
  }
  return nodes;
}

function isBlockSlice(slice: EditStepSliceV5): boolean {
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
  const blocks = slice.content as EditStepBlockV5[];
  const only = blocks.length === 1 ? blocks[0]! : null;
  // §9 t. 3: a closed slice of one atom of a block with an id changes that
  // atom; it replaces exactly its one position, and the atom is the same.
  if (
    only !== null &&
    !slice.openStart &&
    !slice.openEnd &&
    BLOCK_ATOM_TYPES_V5.has(only.type) &&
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
  const wrapper = step.slice?.content[0] as EditStepBlockV5 | undefined;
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

/** The block with the marks taken off every inline atom (v2 and v3 §3.1). */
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
  node: EditStepBlockV5 | EditStepInlineV5,
): EditStepBlockV5 | EditStepInlineV5 {
  if (!("attrs" in node)) return node;
  const { variantGroup, level, listStyle, start, align, indent, layout, style, ...attrs } =
    node.attrs;
  const paragraph = node.type === "paragraph";
  const dropVariant = paragraph && variantGroup === null;
  // The optional list level (§2.3) comes back the same way.
  const dropLevel = LIST_ITEM_TYPES.has(node.type) && level === null;
  const dropListStyle = LIST_ITEM_TYPES.has(node.type) && listStyle === null;
  const dropStart = node.type === "orderedItem" && start === null;
  // And so do a v5 paragraph's alignment and indent (v5 §9 t. 1).
  const dropAlign = paragraph && align === null;
  const dropIndent = paragraph && indent === null;
  // And its `style` (v5 §2.24).
  const dropStyle = paragraph && style === null;
  // And the `layout` of a text block (v5 §2.18).
  const dropLayout = LAYOUT_BLOCK_TYPES.has(node.type) && layout === null;
  // And its fields of §2.19 to §2.22.
  for (const field of LIST_AND_SECTION_FIELDS.get(node.type) ?? []) {
    if (attrs[field] === null) delete attrs[field];
  }
  return {
    ...node,
    attrs: {
      ...attrs,
      ...(dropVariant || variantGroup === undefined ? {} : { variantGroup }),
      ...(dropLevel || level === undefined ? {} : { level }),
      ...(dropListStyle || listStyle === undefined ? {} : { listStyle }),
      ...(dropStart || start === undefined ? {} : { start }),
      ...(dropAlign || align === undefined ? {} : { align }),
      ...(dropIndent || indent === undefined ? {} : { indent }),
      ...(dropLayout || layout === undefined ? {} : { layout }),
      ...(dropStyle || style === undefined ? {} : { style }),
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
  schema: Schema,
  document: PmNode,
  step: ContentStep,
): Generator<RemovedRangeClaim, PmNode, void> {
  yield* checkStep(document, step);
  const pmStep = Step.fromJSON(schema, stepToPm(schema, step));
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
  return settleBlocks(result.doc, unmarkAtoms, document);
}

function* applySourceStep(
  sources: readonly DocumentSourceV5[],
  step: Extract<EditStepV5, { stepType: "sourceSet" | "sourceRemove" }>,
): Generator<RemovedRangeClaim, readonly DocumentSourceV5[], void> {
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
 * §9 t. 7, and v5 §9 for the paragraph styles and the macros: the old value (a cover, a
 * list of paragraph styles or of macros) is a claim over its JCS, like a replaced source; a step that changes
 * nothing (the same value, or none removed) is refused.
 */
function* applyWholeValueStep<TValue extends object>(
  current: TValue | null,
  next: TValue | null,
  step: Extract<EditStepV5, { stepType: "coverSet" | "paragraphStylesSet" | "formulaMacrosSet" }>,
): Generator<RemovedRangeClaim, TValue | null, void> {
  if (current === null) {
    if ("removedSha256" in step) refuse("removed_range_record");
    if (next === null) refuse("not_canonical");
    return next;
  }
  if (!("removedSha256" in step)) refuse("removed_range_record");
  const old = jcs(current);
  yield { canonical: old, recorded: step.removedSha256 };
  if (next !== null && jcs(next) === old) refuse("not_canonical");
  return next;
}

const BLOCK_AND_ATOM_TYPES = [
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
];

/** The node and mark types each version knows; a mark of v5 is a later type to v4. */
const KNOWN_TYPES: ReadonlyMap<RichSchemaVersion, ReadonlySet<string>> = new Map([
  [4, new Set([...BLOCK_AND_ATOM_TYPES, ...MARK_V4_ORDER])],
  [
    5,
    new Set([
      ...BLOCK_AND_ATOM_TYPES,
      "hardBreak",
      "music",
      "horizontalRule",
      "field",
      ...MARK_V5_ORDER,
    ]),
  ],
]);

const TYPE_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

/**
 * As in v1 to v3 (F-150): true when the refused steps name a node or mark type
 * this replayer knows nowhere, so the event uses content of a later format.
 * Attribute values, a source record, a cover, the paragraph styles and the macros are skipped.
 */
function namesUnknownType(known: ReadonlySet<string>, steps: unknown): boolean {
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
        key === "paragraphStyles" ||
        key === "formulaMacros" ||
        own === undefined ||
        !("value" in own)
      )
        continue;
      if (key !== "type") pending.push(own.value);
      else if (typeof own.value === "string" && TYPE_NAME.test(own.value) && !known.has(own.value))
        return true;
    }
  }
  return false;
}

/** The steps of `event` applied to `state` in order, one claim per removed range or record. */
export function runEditStepsV4(state: EditStepsV4Document, event: EvidenceEventV5): EditStepsV4Run {
  return runRichEditSteps(4, state, event);
}

/** As `runEditStepsV4`, for `ductus-edit-steps-v5` over a document v5 (v5 §9). */
export function runEditStepsV5(state: EditStepsV4Document, event: EvidenceEventV5): EditStepsV4Run {
  return runRichEditSteps(5, state, event);
}

function* runRichEditSteps(
  version: RichSchemaVersion,
  state: EditStepsV4Document,
  event: EvidenceEventV5,
): EditStepsV4Run {
  const schema = richSchema(version);
  // A state is read only by the replayer of the version that loaded it.
  if (state.doc.type.schema !== schema) {
    refuse("invalid_document");
  }
  const parsed =
    version === 5
      ? parseEditSteps(EDIT_STEP_FORMAT_V5, event.steps)
      : parseEditSteps(EDIT_STEP_FORMAT_V4, event.steps);
  if (!parsed.ok) {
    if (namesUnknownType(KNOWN_TYPES.get(version)!, event.steps)) {
      throw new EvidenceContentNotSupportedV2(parsed.code);
    }
    refuse(parsed.code);
  }
  if (event.source === "lekta" && !hasLektaReplacementRange(state.doc, parsed.steps)) {
    refuse("lekta_range");
  }
  let { doc, sources, cover, paragraphStyles, formulaMacros, bibliographyGroups } = state;
  for (const step of parsed.steps) {
    yield null;
    if (step.stepType === "sourceSet" || step.stepType === "sourceRemove") {
      sources = yield* applySourceStep(sources, step);
    } else if (step.stepType === "coverSet") {
      cover = yield* applyWholeValueStep(cover, step.cover ?? null, step);
    } else if (step.stepType === "paragraphStylesSet") {
      paragraphStyles = yield* applyWholeValueStep(
        paragraphStyles,
        step.paragraphStyles ?? null,
        step,
      );
    } else if (step.stepType === "formulaMacrosSet") {
      formulaMacros = yield* applyWholeValueStep(formulaMacros, step.formulaMacros ?? null, step);
    } else if (step.stepType === "bibliographyGroupsSet") {
      const next = step.bibliographyGroups ?? null;
      if (next === bibliographyGroups) refuse("not_canonical");
      bibliographyGroups = next;
    } else {
      const before = doc;
      doc = yield* applyContentStep(schema, before, step);
      yield stepWork(before, doc, step.stepType);
    }
  }
  return { doc, sources, cover, paragraphStyles, formulaMacros, bibliographyGroups };
}

// --- the document and ProseMirror's document --------------------------------

function documentMarkToPm(schema: Schema, mark: MarkV5): Record<string, unknown> {
  if (typeof mark === "string") return { type: mark };
  const { type, ...attrs } = mark;
  return markToPm(schema, { type, attrs: attrs as Record<string, string | number> });
}

function documentInlineToPm(schema: Schema, child: InlineNodeV5): Record<string, unknown> {
  if (child.type !== "text") return inlineToPm(schema, child as EditStepInlineV5);
  return child.marks.length > 0
    ? {
        type: "text",
        text: child.text,
        marks: child.marks.map((mark) => documentMarkToPm(schema, mark)),
      }
    : { type: "text", text: child.text };
}

function documentBlockToPm(schema: Schema, node: DocumentNodeV5): Record<string, unknown> {
  const { type, id, ...rest } = node as DocumentNodeV5 & { children?: unknown[] };
  const { children, ...fields } = rest as Record<string, unknown> & { children?: unknown[] };
  const spec = schema.nodes[type]!.spec.attrs ?? {};
  const json: Record<string, unknown> = {
    type,
    attrs: filledAttrs(spec, { ...fields, nodeId: id }),
  };
  if (children && children.length > 0) {
    json.content =
      type === "box"
        ? (children as DocumentNodeV5[]).map((child) => documentBlockToPm(schema, child))
        : (children as InlineNodeV5[]).map((child) => documentInlineToPm(schema, child));
  }
  return json;
}

/**
 * `load` of the replayer: reads a canonical document v4, or refuses a
 * document of any other version (§9 t. 9).
 */
export function loadEditStepsV4Document(canonical: JcsJsonValue): EditStepsV4Document {
  return loadRichDocument(4, canonical);
}

/** As `loadEditStepsV4Document`, for a document v5; any other version is refused. */
export function loadEditStepsV5Document(canonical: JcsJsonValue): EditStepsV4Document {
  return loadRichDocument(5, canonical);
}

function loadRichDocument(version: RichSchemaVersion, canonical: JcsJsonValue) {
  const valid = validateVersionedDocument(canonical);
  if (!valid.ok || valid.doc.schemaVersion !== version) {
    refuse("invalid_document");
  }
  const schema = richSchema(version);
  const doc = schema.nodeFromJSON({
    type: "doc",
    content: (valid.doc.nodes as DocumentNodeV5[]).map((node) => documentBlockToPm(schema, node)),
  });
  doc.check();
  const { sources, cover, paragraphStyles, formulaMacros, bibliographyGroups } =
    valid.doc as CanonicalDocumentV5;
  return {
    doc,
    sources,
    cover: cover ?? null,
    paragraphStyles: paragraphStyles ?? null,
    formulaMacros: formulaMacros ?? null,
    bibliographyGroups: bibliographyGroups ?? null,
  };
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
  return richCanonical(4, state);
}

/** `toCanonical` of the v5 replayer: the canonical document v5, or refuses. */
export function editStepsV5Canonical(state: EditStepsV4Document): JcsJsonValue {
  return richCanonical(5, state);
}

function richCanonical(version: RichSchemaVersion, state: EditStepsV4Document): JcsJsonValue {
  if (state.doc.type.schema !== richSchema(version)) {
    refuse("invalid_document");
  }
  const seen = new Set<string>();
  const nodes: unknown[] = [];
  state.doc.forEach((block) => nodes.push(blockToCanonical(block, seen)));
  const valid = validateVersionedDocument({
    schemaVersion: version,
    nodes,
    sources: state.sources,
    ...(state.cover === null ? {} : { cover: state.cover }),
    ...(state.paragraphStyles === null ? {} : { paragraphStyles: state.paragraphStyles }),
    ...(state.formulaMacros === null ? {} : { formulaMacros: state.formulaMacros }),
    ...(state.bibliographyGroups === null ? {} : { bibliographyGroups: state.bibliographyGroups }),
  });
  if (!valid.ok || valid.doc.schemaVersion !== version) {
    refuse("invalid_document");
  }
  return valid.doc as unknown as JcsJsonValue;
}
