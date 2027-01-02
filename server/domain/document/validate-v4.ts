/**
 * Validation of an untrusted document of a rich version: v4
 * (docs/contracts/document-schema-v4.md) and v5 (document-schema-v5.md).
 *
 * The rules of `validate.ts` hold unchanged: nothing is trusted, unknown
 * fields are refused, nothing is repaired, every error is collected and the
 * result is a fresh copy built from known fields only. One reader serves both
 * versions, parameterised by the version it reads by: v5 adds the marks of
 * its §3, paragraph `align` and `indent`, the list level 0 to 8, the
 * optional table and image fields of §2.4 to §2.7, the marker and start of
 * a list (§2.16, §2.17) and the `layout` of a text block (§2.18); under v4
 * each of them is refused exactly as before v5 existed.
 */

import { isPlainObject } from "../json/index.ts";
import { isAllowedMultilineText, isAllowedText, isAllowedTrimmedText } from "./forbidden.ts";
import { validateCodeExtras } from "./validate-code-v5.ts";
import {
  BOX_KINDS,
  BOX_NUMBERINGS,
  BOX_TITLE_MAX,
  CODE_LANGUAGES,
  DOCUMENT_SCHEMA_VERSION_V4,
  DOCUMENT_SCHEMA_VERSION_V5,
  FOOTNOTE_CONTENT_MARKS,
  LIST_STYLES,
  PARAGRAPH_DEFINITIONS,
  isListMarker,
  type ParagraphDefinition,
  MAX_CODE_CAPTION_CODE_POINTS,
  MAX_FOOTNOTE_CONTENT_NODES,
  MAX_FOOTNOTE_TEXT_CODE_POINTS,
  MAX_FORMULA_TEX_CODE_POINTS,
  MAX_MUSIC_CAPTION_CODE_POINTS,
  MAX_MUSIC_SOURCE_CODE_POINTS,
  MUSIC_NOTATIONS,
  MAX_INLINE_FORMULA_TEX_CODE_POINTS,
  isHeadingLevel,
  isListLevelOf,
  isListStart,
  isCrossReferenceForm,
  isNodeId,
  isParagraphAlignment,
  isParagraphIndent,
  footnotePlainText,
  isSourceId,
  markV5Type,
  type BoxKind,
  type BoxNumbering,
  type BulletItemNodeV5,
  type CanonicalDocumentV4,
  type CanonicalDocumentV5,
  type CodeLanguage,
  type DocumentNodeV5,
  type MusicNode,
  type MusicNotation,
  type FootnoteContentNode,
  type CrossReferenceNodeV5,
  type FootnoteNodeV4,
  type FootnoteNodeV5,
  type InlineNodeV5,
  type ListLevelV5,
  type MarkV5,
  type NodeId,
  type OrderedItemNodeV5,
  type ParagraphAlignment,
  type ParagraphIndent,
  type ParagraphNodeV5,
  type RichDocument,
  type RichSchemaVersion,
  type TextNodeV4,
  type TextNodeV5,
  FIELD_KINDS,
} from "./schema.ts";
import { checkUnknownFields, validateSources } from "./validate-sources.ts";
import {
  IMAGE_FIELDS,
  IMAGE_FIELDS_V5,
  validateCover,
  validateImage,
} from "./validate-image-v4.ts";
import { TABLE_FIELDS, TABLE_FIELDS_V5, validateTable } from "./validate-table-v4.ts";
import { validateLayout } from "./validate-layout-v5.ts";
import { validateParagraphStyles } from "./validate-paragraph-styles-v5.ts";
import { validateFormulaMacros } from "./validate-macros-v5.ts";
import { validateSection } from "./validate-section-v5.ts";
import { marksV4Key, validateMarksV4 } from "./validate-marks-v4.ts";
import {
  validateCitation,
  validateCrossReference,
  validateFootnote,
  type ValidationError,
  type ValidationErrorCode,
} from "./validate.ts";

export type V4ValidationOutcome =
  { ok: true; doc: CanonicalDocumentV4 } | { ok: false; errors: ValidationError[] };
export type V5ValidationOutcome =
  { ok: true; doc: CanonicalDocumentV5 } | { ok: false; errors: ValidationError[] };
export type RichValidationOutcome =
  { ok: true; doc: RichDocument } | { ok: false; errors: ValidationError[] };

type Raw = Record<string, unknown>;

const DOCUMENT_FIELDS_V4: ReadonlySet<string> = new Set([
  "schemaVersion",
  "nodes",
  "sources",
  "cover",
]);
const DOCUMENT_FIELDS: ReadonlyMap<RichSchemaVersion, ReadonlySet<string>> = new Map([
  [DOCUMENT_SCHEMA_VERSION_V4, DOCUMENT_FIELDS_V4],
  [
    DOCUMENT_SCHEMA_VERSION_V5,
    new Set([...DOCUMENT_FIELDS_V4, "paragraphStyles", "formulaMacros", "bibliographyGroups"]),
  ],
]);
const BLOCK_FIELDS_V4: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ["paragraph", new Set(["type", "id", "children", "variantGroup"])],
  ["heading", new Set(["type", "id", "level", "children"])],
  ["bulletItem", new Set(["type", "id", "level", "children"])],
  ["quote", new Set(["type", "id", "children"])],
  ["orderedItem", new Set(["type", "id", "level", "children"])],
  ["codeBlock", new Set(["type", "id", "children", "language", "caption"])],
  ["box", new Set(["type", "id", "kind", "children"])],
  ["formula", new Set(["type", "id", "tex"])],
  ["pageBreak", new Set(["type", "id"])],
  ["table", TABLE_FIELDS],
  ["image", IMAGE_FIELDS],
]);
/** v5 (§2): the blocks of v4, those with text but code, a table and an image with more optional fields. */
const BLOCK_FIELDS: ReadonlyMap<
  RichSchemaVersion,
  ReadonlyMap<string, ReadonlySet<string>>
> = new Map([
  [DOCUMENT_SCHEMA_VERSION_V4, BLOCK_FIELDS_V4],
  [
    DOCUMENT_SCHEMA_VERSION_V5,
    new Map([
      ...BLOCK_FIELDS_V4,
      ["music", new Set(["type", "id", "notation", "source", "caption"])],
      ["horizontalRule", new Set(["type", "id"])],
      [
        "paragraph",
        new Set([
          "type",
          "id",
          "children",
          "variantGroup",
          "align",
          "indent",
          "layout",
          "definition",
          "style",
        ]),
      ],
      [
        "heading",
        new Set(["type", "id", "level", "layout", "section", "appendix", "unnumbered", "children"]),
      ],
      [
        "bulletItem",
        new Set(["type", "id", "level", "listStyle", "marker", "checked", "layout", "children"]),
      ],
      ["orderedItem", new Set(["type", "id", "level", "listStyle", "start", "layout", "children"])],
      ["quote", new Set(["type", "id", "layout", "children"])],
      ["box", new Set([...BLOCK_FIELDS_V4.get("box")!, "title", "numbering"])],
      ["table", TABLE_FIELDS_V5],
      ["image", IMAGE_FIELDS_V5],
      [
        "codeBlock",
        new Set([...BLOCK_FIELDS_V4.get("codeBlock")!, "highlightLines", "origin", "role"]),
      ],
    ]),
  ],
]);
const TEXT_FIELDS = new Set(["type", "text", "marks"]);
const INLINE_FORMULA_FIELDS = new Set(["type", "tex"]);
const HARD_BREAK_FIELDS = new Set(["type"]);
const FIELD_ATOM_FIELDS = new Set(["type", "field"]);
const FOOTNOTE_FIELDS = new Set(["type", "text", "content"]);

/** The inline atoms of v4 and the code for one in a heading (§3.1 of v3, §4.1). */
const ATOMS: ReadonlyMap<string, ValidationErrorCode> = new Map([
  ["citation", "CITATION_NOT_ALLOWED"],
  ["footnote", "FOOTNOTE_NOT_ALLOWED"],
  ["crossReference", "CROSS_REFERENCE_NOT_ALLOWED"],
  ["inlineFormula", "INLINE_FORMULA_NOT_ALLOWED"],
]);

export function validateDocumentV4(doc: unknown): V4ValidationOutcome {
  return validateRichDocument(doc, DOCUMENT_SCHEMA_VERSION_V4) as V4ValidationOutcome;
}

export function validateDocumentV5(doc: unknown): V5ValidationOutcome {
  return validateRichDocument(doc, DOCUMENT_SCHEMA_VERSION_V5) as V5ValidationOutcome;
}

/**
 * Validates `doc` by the rules of `version`. The version is the reader's,
 * never taken from the document: a document whose `schemaVersion` is not
 * `version` is still read by those rules, so that every error is reported,
 * and refused with SCHEMA_VERSION_INVALID.
 */
export function validateRichDocument(
  doc: unknown,
  version: RichSchemaVersion,
  /** `partialText`: the blocks of a slice, whose text does not bound `highlightLines`. */
  { partialText = false }: { partialText?: boolean } = {},
): RichValidationOutcome {
  if (!isPlainObject(doc)) {
    return { ok: false, errors: [{ path: "$", code: "DOCUMENT_NOT_OBJECT" }] };
  }
  const errors: ValidationError[] = [];
  const fields = DOCUMENT_FIELDS.get(version)!;
  checkUnknownFields(doc, fields, "$", errors);
  if (doc.schemaVersion !== version) {
    errors.push({ path: "$.schemaVersion", code: "SCHEMA_VERSION_INVALID" });
  }
  const sources = validateSources(
    Object.hasOwn(doc, "sources") ? doc.sources : undefined,
    errors,
    version,
  );
  const cover = Object.hasOwn(doc, "cover") ? validateCover(doc.cover, errors) : null;
  // v5 §2.32: in v4 the field is UNKNOWN_FIELD above.
  const paragraphStyles =
    fields.has("paragraphStyles") && Object.hasOwn(doc, "paragraphStyles")
      ? validateParagraphStyles(doc.paragraphStyles, errors)
      : null;
  // v5 §2.27: in v4 the field is UNKNOWN_FIELD above.
  const formulaMacros =
    fields.has("formulaMacros") && Object.hasOwn(doc, "formulaMacros")
      ? validateFormulaMacros(doc.formulaMacros, errors)
      : null;
  // v5 §2.38: in v4 the field is UNKNOWN_FIELD above.
  const groups =
    fields.has("bibliographyGroups") && Object.hasOwn(doc, "bibliographyGroups")
      ? { bibliographyGroups: doc.bibliographyGroups }
      : {};
  if ("bibliographyGroups" in groups && groups.bibliographyGroups !== "sourceType") {
    errors.push({ path: "$.bibliographyGroups", code: "BIBLIOGRAPHY_GROUPS_INVALID" });
  }
  if (!Array.isArray(doc.nodes)) {
    errors.push({ path: "$.nodes", code: "NODES_NOT_ARRAY" });
    return { ok: false, errors };
  }
  if (doc.nodes.length === 0) {
    errors.push({ path: "$.nodes", code: "NODES_EMPTY" });
  }
  const seenIds = new Set<string>();
  const nodes: DocumentNodeV5[] = [];
  Array.from(doc.nodes).forEach((raw, index) => {
    const node = validateBlock(raw, `$.nodes[${index}]`, version, seenIds, errors, partialText);
    if (node) nodes.push(node);
  });
  if (errors.length > 0) {
    return { ok: false, errors };
  }
  // Every field and mark of v5 was refused above under v4, so the nodes are of `version`.
  return {
    ok: true,
    doc: {
      schemaVersion: version,
      nodes,
      sources,
      ...(cover ? { cover } : {}),
      ...(paragraphStyles ? { paragraphStyles } : {}),
      ...(formulaMacros ? { formulaMacros } : {}),
      ...groups,
    } as RichDocument,
  };
}

function validateBlock(
  raw: unknown,
  path: string,
  version: RichSchemaVersion,
  seenIds: Set<string>,
  errors: ValidationError[],
  partialText = false,
): DocumentNodeV5 | null {
  if (!isPlainObject(raw)) {
    errors.push({ path, code: "NODE_NOT_OBJECT" });
    return null;
  }
  const type = raw.type;
  const fields = typeof type === "string" ? BLOCK_FIELDS.get(version)!.get(type) : undefined;
  if (fields === undefined) {
    errors.push({ path: `${path}.type`, code: "NODE_TYPE_INVALID" });
    return null;
  }
  checkUnknownFields(raw, fields, path, errors);
  const before = errors.length;
  const id = validateId(raw, path, seenIds, errors);

  if (type === "pageBreak" || type === "horizontalRule") {
    return id === null ? null : { type, id };
  }
  if (type === "formula") {
    const tex = optionalText(
      raw,
      "tex",
      path,
      MAX_FORMULA_TEX_CODE_POINTS,
      "FORMULA_TEX_INVALID",
      errors,
      true,
    );
    return id === null || tex === undefined ? null : { type, id, tex };
  }
  if (type === "music") return validateMusic(raw, path, id, errors);
  if (type === "table") return validateTable(raw, path, version, id, errors);
  if (type === "image") return validateImage(raw, path, version, id, errors);
  if (type === "box") {
    return validateBox(raw, path, version, id, seenIds, errors);
  }

  if (!Array.isArray(raw.children)) {
    errors.push({ path: `${path}.children`, code: "CHILDREN_NOT_ARRAY" });
    return null;
  }
  const children = validateInlineChildren(
    raw.children,
    path,
    type as string,
    version,
    seenIds,
    errors,
  );
  if (type === "heading" && !isHeadingLevel(raw.level)) {
    errors.push({ path: `${path}.level`, code: "HEADING_LEVEL_INVALID" });
  }
  // Optional on a list item (§2.3; v5 §2.3): absent is level 0; any other value is refused.
  const isListItem = type === "bulletItem" || type === "orderedItem";
  if (isListItem && Object.hasOwn(raw, "level") && !isListLevelOf(version, raw.level)) {
    errors.push({ path: `${path}.level`, code: "LIST_LEVEL_INVALID" });
  }
  // v5 §2.16 and §2.17: on any other block, and in v4, the fields are UNKNOWN_FIELD above.
  const hasListStyle = isListItem && fields.has("listStyle") && Object.hasOwn(raw, "listStyle");
  if (hasListStyle && !(LIST_STYLES[type] as readonly unknown[]).includes(raw.listStyle)) {
    errors.push({ path: `${path}.listStyle`, code: "LIST_STYLE_INVALID" });
  }
  const hasStart = type === "orderedItem" && fields.has("start") && Object.hasOwn(raw, "start");
  if (hasStart && !isListStart(raw.start)) {
    errors.push({ path: `${path}.start`, code: "LIST_START_INVALID" });
  }
  const language = raw.language;
  if (type === "codeBlock" && Object.hasOwn(raw, "language")) {
    if (!(CODE_LANGUAGES as readonly unknown[]).includes(language)) {
      errors.push({ path: `${path}.language`, code: "CODE_LANGUAGE_INVALID" });
    }
  }
  const caption =
    type === "codeBlock"
      ? optionalText(
          raw,
          "caption",
          path,
          MAX_CODE_CAPTION_CODE_POINTS,
          "CODE_CAPTION_INVALID",
          errors,
        )
      : undefined;
  const variantGroup = raw.variantGroup;
  if (type === "paragraph" && Object.hasOwn(raw, "variantGroup") && !isSourceId(variantGroup)) {
    errors.push({ path: `${path}.variantGroup`, code: "VARIANT_GROUP_INVALID" });
  }
  // v5 §2.1 and §2.2: on any other block, and in v4, the fields are UNKNOWN_FIELD above.
  const hasAlign = type === "paragraph" && fields.has("align") && Object.hasOwn(raw, "align");
  if (hasAlign && !isParagraphAlignment(raw.align)) {
    errors.push({ path: `${path}.align`, code: "PARAGRAPH_ALIGN_INVALID" });
  }
  const hasIndent = type === "paragraph" && fields.has("indent") && Object.hasOwn(raw, "indent");
  if (hasIndent && !isParagraphIndent(raw.indent)) {
    errors.push({ path: `${path}.indent`, code: "PARAGRAPH_INDENT_INVALID" });
  }
  // v5 §2.18: on a block without it, and in v4, the field is UNKNOWN_FIELD above.
  const layout =
    fields.has("layout") && Object.hasOwn(raw, "layout")
      ? validateLayout(raw.layout, `${path}.layout`, errors)
      : undefined;
  const withLayout = layout === undefined ? {} : { layout };
  // v5 §2.19 to §2.22, likewise.
  const has = (key: string) => fields.has(key) && Object.hasOwn(raw, key);
  if (has("marker") && !isListMarker(raw.marker)) {
    errors.push({ path: `${path}.marker`, code: "LIST_MARKER_INVALID" });
  }
  if (has("checked") && typeof raw.checked !== "boolean") {
    errors.push({ path: `${path}.checked`, code: "LIST_CHECKED_INVALID" });
  }
  if (
    has("definition") &&
    !(PARAGRAPH_DEFINITIONS as readonly unknown[]).includes(raw.definition)
  ) {
    errors.push({ path: `${path}.definition`, code: "PARAGRAPH_DEFINITION_INVALID" });
  }
  // v5 §2.24: a style that is gone is no error, but the part of a definition is a style of its own.
  if (has("style") && (!isSourceId(raw.style) || has("definition"))) {
    errors.push({ path: `${path}.style`, code: "PARAGRAPH_STYLE_INVALID" });
  }
  if (has("appendix") && (raw.appendix !== true || raw.level !== 1)) {
    errors.push({ path: `${path}.appendix`, code: "HEADING_APPENDIX_INVALID" });
  }
  if (has("unnumbered") && (raw.unnumbered !== true || raw.level !== 1 || has("appendix"))) {
    errors.push({ path: `${path}.unnumbered`, code: "HEADING_UNNUMBERED_INVALID" });
  }
  const section = has("section")
    ? validateSection(raw.section, `${path}.section`, errors)
    : undefined;
  // v5 §2.31, likewise: in v4 and on another block the fields are UNKNOWN_FIELD above.
  const code =
    type === "codeBlock" && fields.has("role")
      ? validateCodeExtras(
          raw,
          path,
          partialText
            ? Number.MAX_SAFE_INTEGER
            : (children as TextNodeV4[])
                .map((child) => child.text)
                .join("")
                .split("\n").length,
          errors,
        )
      : {};
  if (id === null || errors.length > before) {
    return null;
  }

  switch (type) {
    case "heading":
      return {
        type,
        id,
        level: raw.level as 1 | 2 | 3,
        ...withLayout,
        ...(section === undefined ? {} : { section }),
        ...(has("appendix") ? { appendix: true as const } : {}),
        ...(has("unnumbered") ? { unnumbered: true as const } : {}),
        children: children as TextNodeV5[],
      };
    case "codeBlock":
      return {
        type,
        id,
        children: children as TextNodeV4[],
        ...(Object.hasOwn(raw, "language") ? { language: language as CodeLanguage } : {}),
        ...(caption !== undefined ? { caption } : {}),
        ...code,
      };
    case "paragraph":
      return {
        type,
        id,
        children,
        ...(Object.hasOwn(raw, "variantGroup") ? { variantGroup: variantGroup as string } : {}),
        ...(hasAlign ? { align: raw.align as ParagraphAlignment } : {}),
        ...(hasIndent ? { indent: raw.indent as ParagraphIndent } : {}),
        ...withLayout,
        ...(has("definition") ? { definition: raw.definition as ParagraphDefinition } : {}),
        ...(has("style") ? { style: raw.style as string } : {}),
      };
    case "bulletItem":
    case "orderedItem":
      return {
        type,
        id,
        ...(Object.hasOwn(raw, "level") ? { level: raw.level as ListLevelV5 } : {}),
        ...(hasListStyle ? { listStyle: raw.listStyle } : {}),
        ...(hasStart ? { start: raw.start } : {}),
        ...(has("marker") ? { marker: raw.marker } : {}),
        ...(has("checked") ? { checked: raw.checked } : {}),
        ...withLayout,
        children,
      } as BulletItemNodeV5 | OrderedItemNodeV5;
    default:
      return { type: type as "quote", id, ...withLayout, children };
  }
}

function validateId(
  raw: Raw,
  path: string,
  seenIds: Set<string>,
  errors: ValidationError[],
): NodeId | null {
  if (!isNodeId(raw.id)) {
    errors.push({ path: `${path}.id`, code: "NODE_ID_INVALID" });
    return null;
  }
  // UUIDs are case-insensitive: the same id in two cases is a duplicate.
  if (seenIds.has(raw.id.toLowerCase())) {
    errors.push({ path: `${path}.id`, code: "NODE_ID_DUPLICATE" });
    return null;
  }
  seenIds.add(raw.id.toLowerCase());
  return raw.id;
}

/** v5 §2.28: the notation is closed, the source is kept as written and the caption is optional. */
function validateMusic(
  raw: Raw,
  path: string,
  id: NodeId | null,
  errors: ValidationError[],
): MusicNode | null {
  const before = errors.length;
  const { notation, source } = raw;
  if (!(MUSIC_NOTATIONS as readonly unknown[]).includes(notation)) {
    errors.push({ path: `${path}.notation`, code: "MUSIC_NOTATION_INVALID" });
  }
  if (!isAllowedMultilineText(source, MAX_MUSIC_SOURCE_CODE_POINTS)) {
    errors.push({ path: `${path}.source`, code: "MUSIC_SOURCE_INVALID" });
  }
  const caption = optionalText(
    raw,
    "caption",
    path,
    MAX_MUSIC_CAPTION_CODE_POINTS,
    "MUSIC_CAPTION_INVALID",
    errors,
  );
  if (id === null || errors.length > before) return null;
  return {
    type: "music",
    id,
    notation: notation as MusicNotation,
    source: source as string,
    ...(caption === undefined ? {} : { caption }),
  };
}

/**
 * An optional tidy text field: `undefined` when absent or invalid. With
 * `required`, absence is the field's own error code too.
 */
function optionalText(
  raw: Raw,
  key: string,
  path: string,
  max: number,
  code: ValidationErrorCode,
  errors: ValidationError[],
  required = false,
): string | undefined {
  if (!Object.hasOwn(raw, key) && !required) return undefined;
  const value = raw[key];
  if (!isAllowedTrimmedText(value, max)) {
    errors.push({ path: `${path}.${key}`, code });
    return undefined;
  }
  return value;
}

/** §4.3: a kind and one or more paragraphs; no other block, no box in a box. */
function validateBox(
  raw: Raw,
  path: string,
  version: RichSchemaVersion,
  id: NodeId | null,
  seenIds: Set<string>,
  errors: ValidationError[],
): DocumentNodeV5 | null {
  const before = errors.length;
  if (!(BOX_KINDS as readonly unknown[]).includes(raw.kind)) {
    errors.push({ path: `${path}.kind`, code: "BOX_KIND_INVALID" });
  }
  if (!Array.isArray(raw.children)) {
    errors.push({ path: `${path}.children`, code: "CHILDREN_NOT_ARRAY" });
    return null;
  }
  if (raw.children.length === 0) {
    errors.push({ path: `${path}.children`, code: "BOX_CHILDREN_INVALID" });
  }
  const children: ParagraphNodeV5[] = [];
  Array.from(raw.children).forEach((child: unknown, index) => {
    const childPath = `${path}.children[${index}]`;
    if (!isPlainObject(child) || child.type !== "paragraph") {
      errors.push({ path: childPath, code: "BOX_CHILDREN_INVALID" });
      return;
    }
    const node = validateBlock(child, childPath, version, seenIds, errors);
    if (node) children.push(node as ParagraphNodeV5);
  });
  const titled = Object.hasOwn(raw, "title");
  if (version === 5 && titled && !isAllowedTrimmedText(raw.title, BOX_TITLE_MAX)) {
    errors.push({ path: `${path}.title`, code: "BOX_TITLE_INVALID" });
  }
  const numbered = Object.hasOwn(raw, "numbering");
  // A proof has no number to choose.
  if (
    version === 5 &&
    numbered &&
    (raw.kind === "proof" || !(BOX_NUMBERINGS as readonly unknown[]).includes(raw.numbering))
  ) {
    errors.push({ path: `${path}.numbering`, code: "BOX_NUMBERING_INVALID" });
  }
  if (id === null || errors.length > before) return null;
  return {
    type: "box",
    id,
    kind: raw.kind as BoxKind,
    children,
    ...(titled ? { title: raw.title as string } : {}),
    ...(numbered ? { numbering: raw.numbering as BoxNumbering } : {}),
  };
}

/**
 * The inline children of a text block. In a heading each atom but the line
 * break of v5 gets its own NOT_ALLOWED code; in a code block an atom, or a mark other than `paste` and
 * `imported`, is CODE_CONTENT_INVALID.
 */
function validateInlineChildren(
  rawChildren: unknown[],
  path: string,
  blockType: string,
  version: RichSchemaVersion,
  seenIds: Set<string>,
  errors: ValidationError[],
): InlineNodeV5[] {
  const children: InlineNodeV5[] = [];
  // An atom, valid or not, stands between the text runs on either side.
  let previous: TextNodeV5 | null = null;
  Array.from(rawChildren).forEach((raw, index) => {
    const childPath = `${path}.children[${index}]`;
    const atomType = isPlainObject(raw) ? raw.type : undefined;
    if (typeof atomType === "string" && ATOMS.has(atomType)) {
      previous = null;
      if (blockType === "heading") errors.push({ path: childPath, code: ATOMS.get(atomType)! });
      if (blockType === "codeBlock") errors.push({ path: childPath, code: "CODE_CONTENT_INVALID" });
      const atom = validateAtom(raw as Raw, childPath, version, seenIds, errors);
      if (atom) children.push(atom);
      return;
    }
    if (atomType === "hardBreak" && version === DOCUMENT_SCHEMA_VERSION_V5) {
      previous = null;
      if (blockType === "codeBlock") errors.push({ path: childPath, code: "CODE_CONTENT_INVALID" });
      checkUnknownFields(raw as Raw, HARD_BREAK_FIELDS, childPath, errors);
      children.push({ type: "hardBreak" });
      return;
    }
    if (atomType === "field" && version === DOCUMENT_SCHEMA_VERSION_V5) {
      previous = null;
      if (blockType === "codeBlock") errors.push({ path: childPath, code: "CODE_CONTENT_INVALID" });
      checkUnknownFields(raw as Raw, FIELD_ATOM_FIELDS, childPath, errors);
      const field = FIELD_KINDS.find((kind) => kind === (raw as Raw).field);
      if (field === undefined) {
        errors.push({ path: `${childPath}.field`, code: "FIELD_KIND_INVALID" });
      } else children.push({ type: "field", field });
      return;
    }
    const text = validateText(raw, childPath, version, errors);
    if (!text) return;
    if (blockType === "codeBlock" && !text.marks.every(isProvenanceMark)) {
      errors.push({ path: `${childPath}.marks`, code: "CODE_CONTENT_INVALID" });
    }
    if (previous && marksV4Key(previous.marks) === marksV4Key(text.marks)) {
      errors.push({ path: childPath, code: "ADJACENT_TEXT_SAME_MARKS" });
    }
    previous = text;
    children.push(text);
  });
  return children;
}

/** `paste` and `imported`, the only marks a code block takes (contract §4.2). */
function isProvenanceMark(mark: MarkV5): boolean {
  return mark === "imported" || (typeof mark === "object" && mark.type === "paste");
}

function validateAtom(
  raw: Raw,
  path: string,
  version: RichSchemaVersion,
  seenIds: Set<string>,
  errors: ValidationError[],
): InlineNodeV5 | null {
  if (raw.type === "footnote") return validateFootnoteV5(raw, path, version, seenIds, errors);
  if (raw.type === "crossReference") return validateCrossReferenceV5(raw, path, version, errors);
  if (raw.type === "citation") return validateCitation(raw, path, version, errors);
  checkUnknownFields(raw, INLINE_FORMULA_FIELDS, path, errors);
  const tex = optionalText(
    raw,
    "tex",
    path,
    MAX_INLINE_FORMULA_TEX_CODE_POINTS,
    "FORMULA_TEX_INVALID",
    errors,
    true,
  );
  return tex === undefined ? null : { type: "inlineFormula", tex };
}

function validateText(
  raw: unknown,
  path: string,
  version: RichSchemaVersion,
  errors: ValidationError[],
): TextNodeV5 | null {
  if (!isPlainObject(raw)) {
    errors.push({ path, code: "INLINE_NOT_OBJECT" });
    return null;
  }
  if (raw.type !== "text") {
    errors.push({ path: `${path}.type`, code: "INLINE_TYPE_INVALID" });
    return null;
  }
  checkUnknownFields(raw, TEXT_FIELDS, path, errors);
  let ok = true;
  if (typeof raw.text !== "string") {
    errors.push({ path: `${path}.text`, code: "TEXT_NOT_STRING" });
    ok = false;
  } else if (raw.text.length === 0) {
    errors.push({ path: `${path}.text`, code: "TEXT_EMPTY" });
    ok = false;
  }
  if (!Array.isArray(raw.marks)) {
    errors.push({ path: `${path}.marks`, code: "MARKS_NOT_ARRAY" });
    return null;
  }
  const marks = validateMarksV4(raw.marks, `${path}.marks`, errors, version);
  return ok && marks ? { type: "text", text: raw.text as string, marks } : null;
}

/** A cross reference of v5 may also say how it reads (§2.34); in v4 `form` is an unknown field. */
function validateCrossReferenceV5(
  raw: Raw,
  path: string,
  version: RichSchemaVersion,
  errors: ValidationError[],
): CrossReferenceNodeV5 | null {
  if (version !== DOCUMENT_SCHEMA_VERSION_V5 || !Object.hasOwn(raw, "form")) {
    return validateCrossReference(raw, path, errors);
  }
  const { form, ...rest } = raw;
  const reference = validateCrossReference(rest, path, errors);
  if (!isCrossReferenceForm(form)) {
    errors.push({ path: `${path}.form`, code: "CROSS_REFERENCE_FORM_INVALID" });
    return null;
  }
  return reference && { ...reference, form };
}

/** A footnote of v5 may also have an `id` (§2.34), unique among the ids of blocks and footnotes. */
function validateFootnoteV5(
  raw: Raw,
  path: string,
  version: RichSchemaVersion,
  seenIds: Set<string>,
  errors: ValidationError[],
): FootnoteNodeV5 | null {
  if (version !== DOCUMENT_SCHEMA_VERSION_V5 || !Object.hasOwn(raw, "id")) {
    return validateFootnoteV4(raw, path, version, errors);
  }
  const { id: rawId, ...rest } = raw;
  const note = validateFootnoteV4(rest, path, version, errors);
  const id = validateId({ id: rawId }, path, seenIds, errors);
  return note && id !== null ? { ...note, id } : null;
}

/**
 * A footnote of v4 (§3.3): the footnote of v3 and, optionally, `content`, a
 * flat run of 1 to `MAX_FOOTNOTE_CONTENT_NODES` text nodes with `bold`,
 * `italic`, `sup`, `sub` and `link` and citations. Whatever else stands in it (an atom, a
 * node with children, another mark) is FOOTNOTE_CONTENT_INVALID, so content
 * never nests. With `content`, `text` is exactly its plain form
 * (`footnotePlainText`), or FOOTNOTE_TEXT_MISMATCH.
 */
function validateFootnoteV4(
  raw: Raw,
  path: string,
  version: RichSchemaVersion,
  errors: ValidationError[],
): FootnoteNodeV4 | null {
  if (!Object.hasOwn(raw, "content")) return validateFootnote(raw, path, errors);
  checkUnknownFields(raw, FOOTNOTE_FIELDS, path, errors);
  const before = errors.length;
  const text = raw.text;
  if (!isAllowedTrimmedText(text, MAX_FOOTNOTE_TEXT_CODE_POINTS)) {
    errors.push({ path: `${path}.text`, code: "FOOTNOTE_TEXT_INVALID" });
  }
  const content = validateFootnoteContent(raw.content, `${path}.content`, version, errors);
  if (content === null || errors.length > before) return null;
  if (footnotePlainText(content) !== text) {
    errors.push({ path: `${path}.text`, code: "FOOTNOTE_TEXT_MISMATCH" });
    return null;
  }
  return { type: "footnote", text: text as string, content };
}

function validateFootnoteContent(
  raw: unknown,
  path: string,
  version: RichSchemaVersion,
  errors: ValidationError[],
): FootnoteContentNode[] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_FOOTNOTE_CONTENT_NODES) {
    errors.push({ path, code: "FOOTNOTE_CONTENT_INVALID" });
    return null;
  }
  const before = errors.length;
  const content: FootnoteContentNode[] = [];
  let previous: TextNodeV5 | null = null;
  Array.from(raw as unknown[]).forEach((item, index) => {
    const itemPath = `${path}[${index}]`;
    const type = isPlainObject(item) ? item.type : undefined;
    if (type === "citation") {
      previous = null;
      const citation = validateCitation(item as Raw, itemPath, version, errors);
      if (citation) content.push(citation);
      return;
    }
    if (type !== "text") {
      errors.push({ path: itemPath, code: "FOOTNOTE_CONTENT_INVALID" });
      return;
    }
    const text = validateText(item, itemPath, version, errors);
    if (!text) return;
    // The plain form drops white space at the ends, so every run is held to the
    // text rules itself: nothing forbidden may hide where `text` cannot show it.
    if (!isAllowedText(text.text, MAX_FOOTNOTE_TEXT_CODE_POINTS)) {
      errors.push({ path: `${itemPath}.text`, code: "FOOTNOTE_CONTENT_INVALID" });
      return;
    }
    const outside = text.marks.findIndex(
      (mark) => !(FOOTNOTE_CONTENT_MARKS as readonly string[]).includes(markV5Type(mark)),
    );
    if (outside >= 0) {
      errors.push({ path: `${itemPath}.marks[${outside}]`, code: "FOOTNOTE_CONTENT_INVALID" });
      return;
    }
    if (previous && marksV4Key(previous.marks) === marksV4Key(text.marks)) {
      errors.push({ path: itemPath, code: "ADJACENT_TEXT_SAME_MARKS" });
    }
    previous = text;
    // Only `bold`, `italic` and `link` passed above, all marks of v4.
    content.push(text as TextNodeV4);
  });
  return errors.length > before ? null : content;
}
