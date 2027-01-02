/**
 * Canonical document model (F1 step F1-2a).
 *
 * Plain TypeScript: no React, no Supabase, no editor library. The canonical
 * document is the academic source of truth; editor state is only a projection
 * of it, never the other way around.
 *
 * F1 node model (dossier §5): text blocks of one level (paragraph, heading 1-3
 * and, from E1, the bullet list item and the quote paragraph) and a single
 * inline type (text with bold/italic marks). Blocks never nest: a list is
 * consecutive list items, a block quote consecutive quote paragraphs. Ids are opaque UUIDs and
 * are part of the canonical identity of a node, not a rendering detail.
 */

import { isWhiteSpaceCodePoint } from "./forbidden.ts";

/** Schema version stamped on every canonical document produced in F1. */
export const DOCUMENT_SCHEMA_VERSION = 1;

/**
 * Document v2: the citation node and the list of sources
 * (docs/contracts/document-schema-v2.md, DAN-619). Accepted by
 * `validateVersionedDocument` only; `validateDocument` and every caller that
 * expects a v1 document still refuse it. A work keeps the version of its
 * revision zero, and a v1 document never changes version on load,
 * normalisation or sync: `schemaVersion` is in the hashed bytes.
 */
export const DOCUMENT_SCHEMA_VERSION_V2 = 2;

/**
 * Document v3: footnote, cross reference and the citation attributes `via`
 * and `rq` (docs/contracts/document-schema-v3.md). Like v2 it is accepted by
 * `validateVersionedDocument` only, and no work changes version.
 */
export const DOCUMENT_SCHEMA_VERSION_V3 = 3;

/**
 * Document v4: rich content, marks with attributes and the cover
 * (docs/contracts/document-schema-v4.md). Accepted by
 * `validateVersionedDocument` only, and no work changes version.
 */
export const DOCUMENT_SCHEMA_VERSION_V4 = 4;

/**
 * Document v5: v4 with the `strike` mark, paragraph `align` and `indent`, the
 * list `level` widened to 0..8, `columnWidths` of a table, and `alt`, `wrap`
 * and `chartSource` of an image (docs/contracts/document-schema-v5.md).
 * Accepted by `validateVersionedDocument` only; no work changes version, and
 * a v4 work stays v4 without conversion.
 */
export const DOCUMENT_SCHEMA_VERSION_V5 = 5;

declare const nodeIdBrand: unique symbol;

/**
 * Opaque node identity. Branded so a raw `string` cannot be passed where a
 * validated node id is expected; at runtime it is just the UUID text.
 */
export type NodeId = string & { readonly [nodeIdBrand]: "NodeId" };

/**
 * RFC 4122 shape: 8-4-4-4-12 hex, version nibble 1-8, variant nibble 8/9/a/b.
 * Case-insensitive on input; ids we mint are lowercase. The nil UUID and
 * other version-0 strings are deliberately rejected: they are never a real
 * identity and would silently collide across documents.
 */
const NODE_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Structural check only: says nothing about whether the id exists anywhere. */
export function isNodeId(value: unknown): value is NodeId {
  return typeof value === "string" && NODE_ID_PATTERN.test(value);
}

/**
 * Mints a new node id. `uuidFn` is injectable so tests and future replay
 * tooling stay deterministic; the default is the platform CSPRNG.
 *
 * Throws if the generator returns something that is not a UUID, because a
 * malformed id would poison the document and every later CAS round-trip.
 */
export function newNodeId(uuidFn: () => string = defaultUuid): NodeId {
  const candidate = uuidFn();
  if (!isNodeId(candidate)) {
    throw new Error(`newNodeId: generator returned a non-UUID value`);
  }
  return candidate;
}

function defaultUuid(): string {
  return crypto.randomUUID();
}

/** Inline formatting available in F1. */
export type Mark = "bold" | "italic";

/** Canonical mark order: bold before italic. Stored arrays are sorted by it. */
export const MARK_ORDER: readonly Mark[] = ["bold", "italic"];

const MARK_RANK: Record<Mark, number> = { bold: 0, italic: 1 };

export function isMark(value: unknown): value is Mark {
  return value === "bold" || value === "italic";
}

/** Sort comparator for the canonical mark order. */
export function compareMarks(a: Mark, b: Mark): number {
  return MARK_RANK[a] - MARK_RANK[b];
}

/** True when `marks` is deduplicated and in canonical order. */
export function marksAreCanonical(marks: readonly Mark[]): boolean {
  for (let i = 1; i < marks.length; i += 1) {
    if (compareMarks(marks[i - 1]!, marks[i]!) >= 0) {
      return false;
    }
  }
  return true;
}

/** Deduplicates and sorts marks into canonical order. Pure. */
export function canonicalMarks(marks: readonly Mark[]): Mark[] {
  return [...new Set(marks)].sort(compareMarks);
}

/** Set equality on two canonical mark arrays. */
export function marksEqual(a: readonly Mark[], b: readonly Mark[]): boolean {
  const left = canonicalMarks(a);
  const right = canonicalMarks(b);
  return left.length === right.length && left.every((mark, i) => mark === right[i]);
}

/** The only inline node in F1. `text` is always non-empty in a valid document. */
export type InlineNode = {
  type: "text";
  text: string;
  marks: Mark[];
};

export type ParagraphNode = {
  type: "paragraph";
  id: NodeId;
  children: InlineNode[];
};

export type HeadingLevel = 1 | 2 | 3;

export type HeadingNode = {
  type: "heading";
  id: NodeId;
  level: HeadingLevel;
  children: InlineNode[];
};

/**
 * One item of a bullet list (E1, #823). A flat text block like a paragraph:
 * consecutive items are shown as one list, and there is no nesting.
 */
export type BulletItemNode = {
  type: "bulletItem";
  id: NodeId;
  children: InlineNode[];
};

/**
 * One paragraph of a block quote (E1, #823). A flat text block like a
 * paragraph: consecutive quote paragraphs are shown as one block quote.
 */
export type QuoteNode = {
  type: "quote";
  id: NodeId;
  children: InlineNode[];
};

export type DocumentNode = ParagraphNode | HeadingNode | BulletItemNode | QuoteNode;

/** Block types whose only fields are `type`, `id` and `children`. */
export const PLAIN_BLOCK_TYPES = ["paragraph", "bulletItem", "quote"] as const;

export type PlainBlockType = (typeof PLAIN_BLOCK_TYPES)[number];

export function isPlainBlockType(value: unknown): value is PlainBlockType {
  return (PLAIN_BLOCK_TYPES as readonly unknown[]).includes(value);
}

/**
 * The block types each accepted document version takes, and the only list of
 * accepted versions. A version is accepted only with its own entry here; a
 * new node joins the version that brings it, never v1.
 */
export const DOCUMENT_BLOCK_TYPES_BY_VERSION: ReadonlyMap<number, ReadonlySet<string>> = new Map([
  [DOCUMENT_SCHEMA_VERSION, new Set<string>(["heading", ...PLAIN_BLOCK_TYPES])],
  [DOCUMENT_SCHEMA_VERSION_V2, new Set<string>(["heading", ...PLAIN_BLOCK_TYPES])],
  [DOCUMENT_SCHEMA_VERSION_V3, new Set<string>(["heading", ...PLAIN_BLOCK_TYPES])],
  [
    DOCUMENT_SCHEMA_VERSION_V4,
    new Set<string>([
      "heading",
      ...PLAIN_BLOCK_TYPES,
      "orderedItem",
      "codeBlock",
      "box",
      "table",
      "image",
      "formula",
      "pageBreak",
    ]),
  ],
  // v5 has the blocks of v4, `music` and `horizontalRule` (contract v5 §1, §2.28 and §2.36).
  [
    DOCUMENT_SCHEMA_VERSION_V5,
    new Set<string>([
      "heading",
      ...PLAIN_BLOCK_TYPES,
      "orderedItem",
      "codeBlock",
      "box",
      "table",
      "image",
      "formula",
      "pageBreak",
      "music",
      "horizontalRule",
    ]),
  ],
]);

export type DocumentSchemaVersion =
  | typeof DOCUMENT_SCHEMA_VERSION
  | typeof DOCUMENT_SCHEMA_VERSION_V2
  | typeof DOCUMENT_SCHEMA_VERSION_V3
  | typeof DOCUMENT_SCHEMA_VERSION_V4
  | typeof DOCUMENT_SCHEMA_VERSION_V5;

/** The versions read by the rich validator (`validateRichDocument`): v4 and v5. */
export type RichSchemaVersion =
  typeof DOCUMENT_SCHEMA_VERSION_V4 | typeof DOCUMENT_SCHEMA_VERSION_V5;

export function isRichSchemaVersion(value: unknown): value is RichSchemaVersion {
  return value === DOCUMENT_SCHEMA_VERSION_V4 || value === DOCUMENT_SCHEMA_VERSION_V5;
}

export function isAcceptedDocumentSchemaVersion(value: unknown): value is DocumentSchemaVersion {
  return typeof value === "number" && DOCUMENT_BLOCK_TYPES_BY_VERSION.has(value);
}

/**
 * A whole document. Always at least one block node: an "empty document" is one
 * paragraph with no children, never an empty `nodes` array.
 */
export type CanonicalDocument = {
  schemaVersion: typeof DOCUMENT_SCHEMA_VERSION;
  nodes: DocumentNode[];
};

export function isHeadingLevel(value: unknown): value is HeadingLevel {
  return value === 1 || value === 2 || value === 3;
}

/** Builder for a text node; marks are canonicalised for the caller. */
export function textNode(text: string, marks: readonly Mark[] = []): InlineNode {
  return { type: "text", text, marks: canonicalMarks(marks) };
}

export function paragraphNode(id: NodeId, children: readonly InlineNode[] = []): ParagraphNode {
  return { type: "paragraph", id, children: [...children] };
}

export function headingNode(
  id: NodeId,
  level: HeadingLevel,
  children: readonly InlineNode[] = [],
): HeadingNode {
  return { type: "heading", id, level, children: [...children] };
}

export function bulletItemNode(id: NodeId, children: readonly InlineNode[] = []): BulletItemNode {
  return { type: "bulletItem", id, children: [...children] };
}

export function quoteNode(id: NodeId, children: readonly InlineNode[] = []): QuoteNode {
  return { type: "quote", id, children: [...children] };
}

// ---------------------------------------------------------------------------
// Document v2 (docs/contracts/document-schema-v2.md §1 to §3)

declare const sourceIdBrand: unique symbol;

/** Id of a source record: a canonical lowercase UUID v4 (contract §2.1). */
export type SourceId = string & { readonly [sourceIdBrand]: "SourceId" };

/** The pattern of `STEP_NODE_ID` (edit-step.ts): lowercase v4, nil refused. */
const SOURCE_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export function isSourceId(value: unknown): value is SourceId {
  return typeof value === "string" && SOURCE_ID_PATTERN.test(value);
}

/** Most sources one document holds (contract §1). */
export const MAX_DOCUMENT_SOURCES = 500;
/** Longest citation locator, in code points (contract §3.1). */
export const MAX_CITATION_LOCATOR_CODE_POINTS = 100;
export const MAX_SOURCE_AUTHORS = 50;
export const MAX_SOURCE_EDITORS = 20;
export const MAX_SOURCE_URL_LENGTH = 2048;

/** Longest value of each text field of a source, in code points (§2.3). */
export const SOURCE_TEXT_FIELD_MAX = {
  title: 1000,
  bookTitle: 1000,
  journal: 500,
  name: 300,
  publisher: 300,
  family: 200,
  given: 200,
  place: 200,
  acronym: 50,
  volume: 50,
  issue: 50,
  pages: 50,
} as const;
/** The same for a source of v5, with its new text fields (v5 §2.12). */
export const SOURCE_TEXT_FIELD_MAX_V5 = {
  ...SOURCE_TEXT_FIELD_MAX,
  edition: 100,
  series: 300,
  institution: 300,
  gazette: 300,
  gazetteIssue: 100,
  court: 300,
  caseNumber: 100,
  archive: 300,
  collection: 300,
  signature: 100,
  standardNumber: 100,
  patentNumber: 100,
  office: 300,
  repository: 300,
  version: 100,
  medium: 200,
  holder: 300,
  duration: 100,
} as const;
/** Longest DOI of a source, in characters (v5 §2.12). */
export const MAX_SOURCE_DOI_LENGTH = 300;

/**
 * Inline atom pointing at a source (D-134, D-226). No marks, no text: it takes
 * one position. `locator`, when present, is 1 to 100 code points.
 */
export type CitationNode = {
  type: "citation";
  sourceId: SourceId;
  locator?: string;
};

export type InlineNodeV2 = InlineNode | CitationNode;

export type ParagraphNodeV2 = { type: "paragraph"; id: NodeId; children: InlineNodeV2[] };
export type BulletItemNodeV2 = { type: "bulletItem"; id: NodeId; children: InlineNodeV2[] };
export type QuoteNodeV2 = { type: "quote"; id: NodeId; children: InlineNodeV2[] };

/** A heading takes no citation (contract §3.1), so it is the v1 heading. */
export type DocumentNodeV2 = ParagraphNodeV2 | HeadingNode | BulletItemNodeV2 | QuoteNodeV2;

export type SourcePerson = { kind: "person"; family: string; given: string };
export type SourceOrganization = { kind: "organization"; name: string; acronym?: string };
export type SourceAuthor = SourcePerson | SourceOrganization;

type DocumentSourceBase = {
  id: SourceId;
  authors: SourceAuthor[];
  year: number;
  title: string;
};

/**
 * A source record as the document stores it (contract §2). The fields of
 * `Source` in `src/domain/citation/types.ts` without `yearSuffix`, which the
 * formatter derives from the whole list, plus the `id` citations point at.
 */
export type DocumentSource =
  | (DocumentSourceBase & { type: "book"; place: string; publisher: string })
  | (DocumentSourceBase & {
      type: "article";
      journal: string;
      volume?: string;
      issue?: string;
      pages?: string;
    })
  | (DocumentSourceBase & {
      type: "chapter";
      editors: SourcePerson[];
      bookTitle: string;
      place: string;
      publisher: string;
      pages?: string;
    })
  | (DocumentSourceBase & { type: "web"; url: string; accessed: string });

export const SOURCE_TYPES = ["book", "article", "chapter", "web"] as const;

export type SourceType = (typeof SOURCE_TYPES)[number];

/** The types only a source of v5 can have (v5 §2.12.1, ED-FAK-04-SRV). */
export const ADDED_SOURCE_TYPES = [
  "thesis",
  "legislation",
  "caseLaw",
  "archival",
  "standard",
  "patent",
  "dataset",
  "software",
  "interview",
  "artwork",
  "audiovisual",
] as const;
export const SOURCE_TYPES_V5 = [...SOURCE_TYPES, ...ADDED_SOURCE_TYPES] as const;

export type SourceTypeV5 = (typeof SOURCE_TYPES_V5)[number];

/**
 * The types of v5 the server reads and prints but does not take in a new state of a work yet. It is
 * empty since the web reads every type (ED-FAK-05-SRV); a type that left it never comes back, as
 * stored works may hold it. A type added later waits here until the web reads it.
 */
export const SOURCE_TYPES_NOT_WRITTEN: readonly SourceTypeV5[] = [];

/**
 * The fields of a source the server reads but does not take in a new state of a work or in the
 * list of sources yet; one leaves the list as a type leaves `SOURCE_TYPES_NOT_WRITTEN`.
 */
export const SOURCE_FIELDS_NOT_WRITTEN = [
  "archiveUrl",
] as const satisfies readonly (keyof DocumentSourceV5)[];

/** What a thesis was written for (v5 §2.12.1). */
export const THESIS_KINDS = ["undergraduate", "graduate", "specialist", "doctoral"] as const;
export type ThesisKind = (typeof THESIS_KINDS)[number];

/**
 * A source record of document v5 (v5 §2.12, ED-POB-26-SRV): only `id`, `type`
 * and `title` must be there. A field its type asks for may be absent, and the
 * source is then incomplete (`missingSourceFields`); nothing is stored about
 * that. Every `DocumentSource` is one, with the same bytes.
 */
export type DocumentSourceV5 = {
  id: SourceId;
  type: SourceTypeV5;
  title: string;
  authors?: SourceAuthor[];
  year?: number;
  /** Of a book and a chapter; the place of a thesis, the publisher of four added types too. */
  place?: string;
  publisher?: string;
  /** Of an article. */
  journal?: string;
  volume?: string;
  issue?: string;
  /** Of a chapter. */
  editors?: SourcePerson[];
  bookTitle?: string;
  /** Of a web page and every added type. */
  url?: string;
  /** The kept copy of what `url` shows, in a web archive; of the types with a `url`. */
  archiveUrl?: string;
  /** Of a thesis. */
  institution?: string;
  thesisKind?: ThesisKind;
  /** Of legislation. */
  gazette?: string;
  gazetteIssue?: string;
  celex?: string;
  eli?: string;
  /** Of case law: only the mark of the case, never the names of its parties. */
  court?: string;
  caseNumber?: string;
  decisionDate?: string;
  ecli?: string;
  /** Of archival material. */
  archive?: string;
  collection?: string;
  signature?: string;
  /** Of a standard and a patent. */
  standardNumber?: string;
  patentNumber?: string;
  office?: string;
  /** Of a dataset and software. */
  repository?: string;
  version?: string;
  /** Of an interview. */
  interviewer?: SourcePerson[];
  interviewDate?: string;
  /** Of an artwork and audiovisual material. */
  medium?: string;
  holder?: string;
  duration?: string;
  /** Of every type. */
  pages?: string;
  accessed?: string;
  doi?: string;
  isbn?: string;
  edition?: string;
  translator?: SourcePerson[];
  series?: string;
};

export type CanonicalDocumentV2 = {
  schemaVersion: typeof DOCUMENT_SCHEMA_VERSION_V2;
  nodes: DocumentNodeV2[];
  sources: DocumentSource[];
};

/** A document of any accepted version. */
export type VersionedDocument =
  | CanonicalDocument
  | CanonicalDocumentV2
  | CanonicalDocumentV3
  | CanonicalDocumentV4
  | CanonicalDocumentV5;

/** A document of a rich version, read by `validateRichDocument`. */
export type RichDocument = CanonicalDocumentV4 | CanonicalDocumentV5;

export function citationNode(sourceId: SourceId, locator?: string): CitationNode {
  return locator === undefined
    ? { type: "citation", sourceId }
    : { type: "citation", sourceId, locator };
}

// ---------------------------------------------------------------------------
// Document v3 (docs/contracts/document-schema-v3.md §1 to §3)

/** Longest `via` of a citation, in code points (contract v3 §3.2). */
export const MAX_CITATION_VIA_CODE_POINTS = 200;
/** Longest text of a footnote, in code points (contract v3 §3.3). */
export const MAX_FOOTNOTE_TEXT_CODE_POINTS = 2000;

declare const requestIdBrand: unique symbol;

/** Id of a "Mentor traži potvrdu" request kept outside the document (§3.2). */
export type RequestId = string & { readonly [requestIdBrand]: "RequestId" };

/** `rq` has the form of `sourceId`: a lowercase UUID v4, nil refused. */
export function isRequestId(value: unknown): value is RequestId {
  return typeof value === "string" && SOURCE_ID_PATTERN.test(value);
}

/**
 * `targetId` of a cross reference (§3): a block id in the form an edit step
 * writes it (lowercase UUID v4), narrower than `isNodeId` on purpose.
 */
export function isCrossReferenceTarget(value: unknown): value is NodeId {
  return typeof value === "string" && SOURCE_ID_PATTERN.test(value);
}

/** The v2 citation with the optional `via` (§3.2) and `rq`. */
export type CitationNodeV3 = CitationNode & { via?: string; rq?: RequestId };

/** What a locator counts, in v5 (v5 §2.13): str., pogl., čl., st., t. */
export const CITATION_LOCATOR_KINDS = ["page", "chapter", "article", "paragraph", "point"] as const;
export type CitationLocatorKind = (typeof CITATION_LOCATOR_KINDS)[number];
/** What a source is cited for, as the student says it (v5 §2.13, R-190). It is never printed. */
export const CITATION_PURPOSES = ["method", "data", "support", "dispute", "background"] as const;
export type CitationPurpose = (typeof CITATION_PURPOSES)[number];
/** Longest `prefix` and `suffix` of a cited source, in code points (v5 §2.13). */
export const MAX_CITATION_AFFIX_CODE_POINTS = 200;
/** Most sources beside the first in one citation (v5 §2.13). */
export const MAX_CITATION_ALSO = 19;

/**
 * One source of a v5 citation (v5 §2.13) and how it is shown. The fields of
 * the first one stand on the citation itself, so a v4 citation is unchanged.
 */
export type CitedSourceV5 = {
  sourceId: SourceId;
  locator?: string;
  locatorKind?: CitationLocatorKind;
  prefix?: string;
  /** Absent means the student did not say. */
  purpose?: CitationPurpose;
  suffix?: string;
  /** The text already names the author; absent means the citation does. */
  suppressAuthor?: true;
  via?: string;
};
export type CitationNodeV5 = CitationNodeV3 & CitedSourceV5 & { also?: CitedSourceV5[] };

/** The optional fields v5 adds to a citation; those of an item of `also` are all but `also`. */
export const CITATION_ADDED_FIELDS_V5 = [
  "also",
  "locatorKind",
  "prefix",
  "purpose",
  "suffix",
  "suppressAuthor",
] as const;

/** Every source a citation names, in its order. A citation up to v4 names one. */
export function citedSourcesOf(citation: CitationNodeV5): readonly CitedSourceV5[] {
  return [citation, ...(citation.also ?? [])];
}

/** Plain text, no marks, one position (§3.3). Its number is derived. */
export type FootnoteNode = { type: "footnote"; text: string };

/**
 * Points at a block by id (§3). A target that is no block, or no heading,
 * is valid and shown as a cross reference without a target.
 */
export type CrossReferenceNode = { type: "crossReference"; targetId: NodeId };

/** How a reference of v5 reads (v5 §2.34); absent is the full name ("Slika 3"). */
export const CROSS_REFERENCE_FORMS = ["short", "number", "page"] as const;
export type CrossReferenceForm = (typeof CROSS_REFERENCE_FORMS)[number];
export function isCrossReferenceForm(value: unknown): value is CrossReferenceForm {
  return (CROSS_REFERENCE_FORMS as readonly unknown[]).includes(value);
}
export type CrossReferenceNodeV5 = CrossReferenceNode & { form?: CrossReferenceForm };

export type InlineNodeV3 = InlineNode | CitationNodeV3 | FootnoteNode | CrossReferenceNode;

export type ParagraphNodeV3 = { type: "paragraph"; id: NodeId; children: InlineNodeV3[] };
export type BulletItemNodeV3 = { type: "bulletItem"; id: NodeId; children: InlineNodeV3[] };
export type QuoteNodeV3 = { type: "quote"; id: NodeId; children: InlineNodeV3[] };

/** A heading takes no atom (§3.1), so it is the v1 heading. */
export type DocumentNodeV3 = ParagraphNodeV3 | HeadingNode | BulletItemNodeV3 | QuoteNodeV3;

export type CanonicalDocumentV3 = {
  schemaVersion: typeof DOCUMENT_SCHEMA_VERSION_V3;
  nodes: DocumentNodeV3[];
  sources: DocumentSource[];
};

export function footnoteNode(text: string): FootnoteNode {
  return { type: "footnote", text };
}

export function crossReferenceNode(targetId: NodeId): CrossReferenceNode {
  return { type: "crossReference", targetId };
}

// ---------------------------------------------------------------------------
// Document v4 (docs/contracts/document-schema-v4.md §1 to §4), read by
// `validateDocumentV4` and, through it, by `validateVersionedDocument`.

/** Longest `tex` of a block formula and of an inline formula (§4.1). */
export const MAX_FORMULA_TEX_CODE_POINTS = 4000;
export const MAX_INLINE_FORMULA_TEX_CODE_POINTS = 1000;
/** Longest `caption` of a code block (§4.2). */
export const MAX_CODE_CAPTION_CODE_POINTS = 300;
/** Longest `href` of a link mark (§3). */
export const MAX_LINK_HREF_LENGTH = 2048;

/**
 * Closed list of code block languages (§4.2), alphabetical. `cpp`, `matlab`,
 * `verilog` and `vhdl` are additive (SHEMA-V4-FORMULA-KOD): a document written
 * before them never carries them, so it stays valid without migration.
 */
export const CODE_LANGUAGES = [
  "assembly",
  "bash",
  "c",
  "cpp",
  "csharp",
  "go",
  "html",
  "java",
  "javascript",
  "julia",
  "kotlin",
  "matlab",
  "php",
  "python",
  "r",
  "rust",
  "sql",
  "swift",
  "typescript",
  "verilog",
  "vhdl",
] as const;
export type CodeLanguage = (typeof CODE_LANGUAGES)[number];

export const BOX_KINDS = [
  "definition",
  "theorem",
  "lemma",
  "corollary",
  "example",
  "remark",
  "proof",
] as const;
export type BoxKind = (typeof BOX_KINDS)[number];

export type HighlightMark = { color: string; type: "highlight" };
export type LangMark = { lang: string; type: "lang" };
export type LinkMark = { href: string; type: "link" };
export type PasteMark = { pasteId: string; sourceId?: SourceId; type: "paste" };

/** A mark without attributes is a string, one with attributes an object (§3). */
export type MarkV4 =
  Mark | "underline" | "sup" | "sub" | "imported" | HighlightMark | LangMark | LinkMark | PasteMark;

/** Canonical order of mark types (§3); each type appears at most once. */
export const MARK_V4_ORDER = [
  "bold",
  "italic",
  "underline",
  "sup",
  "sub",
  "highlight",
  "lang",
  "link",
  "paste",
  "imported",
] as const;
export type MarkV4Type = (typeof MARK_V4_ORDER)[number];

export function markV4Type(mark: MarkV4): MarkV4Type {
  return typeof mark === "string" ? mark : mark.type;
}

export type TextNodeV4 = { type: "text"; text: string; marks: MarkV4[] };
export type InlineFormulaNode = { type: "inlineFormula"; tex: string };

/**
 * Formatted footnote content (v4 §3.3, UGOVOR-FUSNOTA-CONTENT): a flat run of
 * text with `bold`, `italic`, `sup`, `sub` and `link`, and citations. Nothing in it nests,
 * so its depth is one. `text` stays required and is its plain form
 * (`footnotePlainText`); a reader without `content` shows `text`.
 */
export const FOOTNOTE_CONTENT_MARKS = ["bold", "italic", "sup", "sub", "link"] as const;
/** Most nodes of one footnote's `content`. */
export const MAX_FOOTNOTE_CONTENT_NODES = 200;
// The fields v5 adds to a citation are optional; the validator refuses them under v4.
export type FootnoteContentNode = TextNodeV4 | CitationNodeV5;
export type FootnoteNodeV4 = FootnoteNode & { content?: FootnoteContentNode[] };
/** With an `id` a cross reference may point at the footnote (v5 §2.34); it is an id of the document, like a block's. */
export type FootnoteNodeV5 = FootnoteNodeV4 & { id?: NodeId };

/**
 * The plain form of footnote content: its text in order, a citation adding no
 * characters, without white space at either end. A footnote with `content`
 * has exactly this as its `text`.
 */
export function footnotePlainText(content: readonly FootnoteContentNode[]): string {
  const joined = content.map((node) => (node.type === "text" ? node.text : "")).join("");
  // White space by the closed list of the text rules (v2 §2.3), never by \s.
  let start = 0;
  let end = joined.length;
  while (start < end && isWhiteSpaceCodePoint(joined.charCodeAt(start))) start += 1;
  while (end > start && isWhiteSpaceCodePoint(joined.charCodeAt(end - 1))) end -= 1;
  return joined.slice(start, end);
}

export type InlineNodeV4 =
  TextNodeV4 | CitationNodeV3 | FootnoteNodeV4 | CrossReferenceNode | InlineFormulaNode;

export type ParagraphNodeV4 = {
  type: "paragraph";
  id: NodeId;
  children: InlineNodeV4[];
  variantGroup?: string;
};
export type HeadingNodeV4 = {
  type: "heading";
  id: NodeId;
  level: HeadingLevel;
  children: TextNodeV4[];
};
/**
 * Depth of a list item (v4 §2.3): 0 to 2, absent is 0. Optional and additive,
 * so a document written before the field stays valid without migration.
 */
export type ListLevel = 0 | 1 | 2;
/** A JSON integer 0, 1 or 2; `-0` is refused like everywhere in v4 (§1). */
export function isListLevel(value: unknown): value is ListLevel {
  return Object.is(value, 0) || value === 1 || value === 2;
}
export type BulletItemNodeV4 = {
  type: "bulletItem";
  id: NodeId;
  level?: ListLevel;
  children: InlineNodeV4[];
};
export type QuoteNodeV4 = { type: "quote"; id: NodeId; children: InlineNodeV4[] };
/**
 * One item of a numbered list (v4 §2). A flat text block like `bulletItem`,
 * never a wrapper: the number is not stored, it is the position of the item in
 * the run of consecutive `orderedItem` blocks at its `level`, counted at display.
 */
export type OrderedItemNode = {
  type: "orderedItem";
  id: NodeId;
  level?: ListLevel;
  children: InlineNodeV4[];
};
/** Text only, every text node with `marks: []` (§4.2). */
export type CodeBlockNode = {
  type: "codeBlock";
  id: NodeId;
  children: TextNodeV4[];
  language?: CodeLanguage;
  caption?: string;
};
/** v5 §2.31: what a code block says about itself besides its text. All optional. */
export const CODE_ROLES = ["output", "before", "after"] as const;
export type CodeRole = (typeof CODE_ROLES)[number];
export const MAX_CODE_HIGHLIGHT_RANGES = 50;
export const MAX_CODE_FILE_NAME_CODE_POINTS = 255;
export const MAX_CODE_ORIGIN_LINE = 1_000_000;
/** Lines of the block, from 1, both included. */
export type CodeLineRange = { from: number; to: number };
/** The lines of the student's file the block was taken from. */
export type CodeOrigin = { fileName?: string; fromLine: number; toLine: number };
export type CodeBlockNodeV5 = CodeBlockNode & {
  highlightLines?: CodeLineRange[];
  origin?: CodeOrigin;
  role?: CodeRole;
};
/** The only nesting of v4: one or more paragraphs (§4.3). */
export type BoxNode = { type: "box"; id: NodeId; kind: BoxKind; children: ParagraphNodeV4[] };
export type FormulaNode = { type: "formula"; id: NodeId; tex: string };
export type PageBreakNode = { type: "pageBreak"; id: NodeId };

export type DocumentNodeV4 =
  | ParagraphNodeV4
  | HeadingNodeV4
  | BulletItemNodeV4
  | OrderedItemNode
  | QuoteNodeV4
  | CodeBlockNode
  | BoxNode
  | FormulaNode
  | PageBreakNode
  | TableNode
  | ImageNode;

export type CanonicalDocumentV4 = {
  schemaVersion: typeof DOCUMENT_SCHEMA_VERSION_V4;
  nodes: DocumentNodeV4[];
  sources: DocumentSource[];
  cover?: DocumentCover;
};

// Document v4, the table, the image and the cover (contract v4 §5 and §7).

/** Most cells of one table, longest cell and longest figure title or source. */
export const MAX_TABLE_CELLS = 3000;
export const MAX_TABLE_CELL_CODE_POINTS = 1000;
export const MAX_FIGURE_TEXT_CODE_POINTS = 500;
/** Longest value of each cover field, in code points (§7). */
export const COVER_FIELD_MAX = { study: 200, place: 100, date: 50 } as const;

export type TableCellFill = { color: string; column: number; row: number };
export type TableMerge = { column: number; columnSpan: number; row: number; rowSpan: number };

export type TableNode = {
  type: "table";
  id: NodeId;
  rows: string[][];
  header: boolean;
  stripes: boolean;
  landscape: boolean;
  headerFill?: string;
  cellFills?: TableCellFill[];
  merges?: TableMerge[];
  title?: string;
  source?: string;
};

export type ImageCrop = { bottom: number; left: number; right: number; top: number };
export const IMAGE_ALIGNS = ["left", "center", "right"] as const;

export type ImageNode = {
  type: "image";
  id: NodeId;
  attachmentId?: string;
  attachmentSha256?: string;
  crop?: ImageCrop;
  widthPercent: number;
  align: (typeof IMAGE_ALIGNS)[number];
  landscape: boolean;
  title?: string;
  source?: string;
};

export type DocumentCover = { study?: string; place?: string; date?: string };

// ---------------------------------------------------------------------------
// Document v5 (docs/contracts/document-schema-v5.md): the types of v4 with the
// marks of §3, paragraph `align` and `indent`, the list level 0..8, `layout`
// of a text block (§2.18), and the optional fields of a table and an image
// (§2.4 to §2.7).

/** Paragraph alignment (v5 §2.1); absent is `left`, and `left` written is kept. */
export const PARAGRAPH_ALIGNMENTS = ["left", "center", "right", "justify"] as const;
export type ParagraphAlignment = (typeof PARAGRAPH_ALIGNMENTS)[number];

export function isParagraphAlignment(value: unknown): value is ParagraphAlignment {
  return (PARAGRAPH_ALIGNMENTS as readonly unknown[]).includes(value);
}

/** Deepest paragraph indent (v5 §2.2); absent is 0, and 0 written is kept. */
export const MAX_PARAGRAPH_INDENT = 5;
export type ParagraphIndent = 0 | 1 | 2 | 3 | 4 | 5;

/** A JSON integer 0 to `MAX_PARAGRAPH_INDENT`; `-0` is refused as everywhere in v4. */
export function isParagraphIndent(value: unknown): value is ParagraphIndent {
  return isSmallInteger(value, MAX_PARAGRAPH_INDENT);
}

/** Number of list levels in v5 (§2.3): `level` 0 to `LIST_LEVELS - 1`, absent is 0. */
export const LIST_LEVELS = 9;
export type ListLevelV5 = ListLevel | 3 | 4 | 5 | 6 | 7 | 8;

/** The list level of `version`: 0 to 2 in v4, 0 to 8 in v5; `-0` refused. */
export function isListLevelOf(version: RichSchemaVersion, value: unknown): value is ListLevelV5 {
  return version === DOCUMENT_SCHEMA_VERSION_V5
    ? isSmallInteger(value, LIST_LEVELS - 1)
    : isListLevel(value);
}

/** The marker of a numbered item (v5 §2.16): 1. 1) a) A. i. I. (i) 1.1; absent is the marker of its level. */
export const ORDERED_LIST_STYLES = [
  "decimalDot",
  "decimalParen",
  "lowerLetterParen",
  "upperLetterDot",
  "lowerRomanDot",
  "upperRomanDot",
  "lowerRomanParens",
  "decimalMultilevel",
] as const;
export type OrderedListStyle = (typeof ORDERED_LIST_STYLES)[number];
/** The marker of a bullet item (v5 §2.16): • ◦ ▪ –; absent is the marker of its level. */
export const BULLET_LIST_STYLES = ["disc", "circle", "square", "dash"] as const;
export type BulletListStyle = (typeof BULLET_LIST_STYLES)[number];

/** The styles of each list item type; an item takes only those of its own type. */
export const LIST_STYLES = {
  bulletItem: BULLET_LIST_STYLES,
  orderedItem: ORDERED_LIST_STYLES,
} as const;

/** The marker an item without `listStyle` shows at a level (v4 §2.3), repeating every three levels. */
export const LEVEL_LIST_STYLES = {
  bulletItem: ["disc", "circle", "square"],
  orderedItem: ["decimalDot", "lowerLetterParen", "lowerRomanDot"],
} as const satisfies {
  bulletItem: readonly BulletListStyle[];
  orderedItem: readonly OrderedListStyle[];
};

/** One visible character, the bullet of the student's own (v5 §2.19): no space, control, combining or private one. */
export function isListMarker(value: unknown): value is string {
  return typeof value === "string" && /^[\p{L}\p{N}\p{P}\p{S}]$/u.test(value);
}

/** The part a paragraph has in a list of definitions (v5 §2.21). */
export const PARAGRAPH_DEFINITIONS = ["term", "description"] as const;
export type ParagraphDefinition = (typeof PARAGRAPH_DEFINITIONS)[number];

/** The named paragraph styles a student adds to a work (v5 §2.24). */
export const MAX_PARAGRAPH_STYLES = 50;
export const MAX_PARAGRAPH_STYLE_NAME_CODE_POINTS = 60;
/** The marks a style may give its whole paragraph: a closed list, without a font and its size. */
export const PARAGRAPH_STYLE_MARKS = [
  "bold",
  "italic",
  "underline",
  "smallCaps",
  "textColor",
  "letterSpacing",
] as const;
/** A lowercase UUID v4, as the id of a source. */
export type ParagraphStyleId = string;

/** The largest `start` of a numbered item (v5 §2.17), as Word's. */
export const MAX_LIST_START = 32_767;

/** A JSON integer 1 to `MAX_LIST_START`. */
export function isListStart(value: unknown): value is number {
  return value !== 0 && isSmallInteger(value, MAX_LIST_START);
}

function isSmallInteger(value: unknown, max: number): boolean {
  return isIntegerWithin(value, { min: 0, max });
}

/** A JSON integer within `bounds`; `-0` is refused as everywhere in v4. */
export function isIntegerWithin(value: unknown, bounds: { min: number; max: number }): boolean {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    !Object.is(value, -0) &&
    value >= bounds.min &&
    value <= bounds.max
  );
}

/**
 * The named colours of v5 (§2.18, §3): a closed list, never a hex value. The
 * reader's theme picks the shade on the screen; `DOCUMENT_COLOR_HEX` is the
 * shade of Word, PDF and print. Each text shade has a contrast of at least
 * 4.5 : 1 on white and on every fill of the list.
 */
export const DOCUMENT_COLORS = [
  "yellow",
  "orange",
  "red",
  "pink",
  "purple",
  "blue",
  "lightBlue",
  "teal",
  "green",
  "lime",
  "brown",
  "gold",
  "grey",
] as const;
export type DocumentColor = (typeof DOCUMENT_COLORS)[number];
export const DOCUMENT_COLOR_HEX: Readonly<Record<DocumentColor, { text: string; fill: string }>> = {
  yellow: { text: "#655c0b", fill: "#fcf6c5" },
  orange: { text: "#854e0f", fill: "#fce2c5" },
  red: { text: "#b31e14", fill: "#fcc9c5" },
  pink: { text: "#ae1354", fill: "#fcc5dc" },
  purple: { text: "#9215bc", fill: "#eec5fc" },
  blue: { text: "#1849dc", fill: "#c5d3fc" },
  lightBlue: { text: "#0e607c", fill: "#c5eefc" },
  teal: { text: "#0b6559", fill: "#c5fcf5" },
  green: { text: "#0c6a23", fill: "#c5fcd3" },
  lime: { text: "#35650b", fill: "#dffcc5" },
  brown: { text: "#7e4f30", fill: "#fcdbc5" },
  gold: { text: "#6e540c", fill: "#fcedc5" },
  grey: { text: "#595959", fill: "#ebebeb" },
};

export function isDocumentColor(value: unknown): value is DocumentColor {
  return (DOCUMENT_COLORS as readonly unknown[]).includes(value);
}

/**
 * The `layout` of a text block (v5 §2.18): lengths are whole twips (1 pt is
 * 20, 1 cm is 567), `lineSpacing` a whole percent of single spacing and the
 * width of a border whole eighths of a point, all as Word counts them. An
 * absent key is the value of the faculty's profile, never a default of ours.
 */
export const LAYOUT_BOUNDS = {
  lineSpacing: { min: 50, max: 500 },
  spaceBefore: { min: 0, max: 2880 },
  spaceAfter: { min: 0, max: 2880 },
  firstLineIndent: { min: -2835, max: 2835 },
} as const;
export const LAYOUT_FLAGS = [
  "keepTogether",
  "keepWithNext",
  "pageBreakBefore",
  "widowControl",
] as const;
export const BORDER_SIDES = ["top", "right", "bottom", "left"] as const;
export const BORDER_STYLES = ["single", "double", "dotted", "dashed"] as const;
export const BORDER_WIDTH_BOUNDS = { min: 2, max: 48 } as const;

/** `sides` is not empty and follows `BORDER_SIDES`; without `color` the border has that of the text. */
export type BlockBorder = {
  sides: (typeof BORDER_SIDES)[number][];
  style: (typeof BORDER_STYLES)[number];
  width: number;
  color?: DocumentColor;
};
/**
 * The tab stops of a text block (v5 §2.18): the tab itself stays `\t` in the text. Positions are
 * whole twips from the left margin of the page, each above the one before; `decimal` aligns at the
 * decimal comma, and a stop without `leader` leaves the space before the text empty.
 */
export const TAB_STOP_ALIGNMENTS = ["left", "center", "right", "decimal"] as const;
export const TAB_STOP_LEADERS = ["dots", "dashes", "line"] as const;
export const TAB_STOP_POSITION_BOUNDS = { min: 1, max: 31_680 } as const;
export const MAX_TAB_STOPS = 20;
export type TabStop = {
  position: number;
  align: (typeof TAB_STOP_ALIGNMENTS)[number];
  leader?: (typeof TAB_STOP_LEADERS)[number];
};
/** At least one key; the blocks that may hold it are `LAYOUT_BLOCKS`. */
export type BlockLayout = {
  [Key in keyof typeof LAYOUT_BOUNDS]?: number;
} & { [Key in (typeof LAYOUT_FLAGS)[number]]?: boolean } & {
  border?: BlockBorder;
  shading?: DocumentColor;
  tabStops?: TabStop[];
};
export const LAYOUT_BLOCKS = [
  "paragraph",
  "heading",
  "bulletItem",
  "orderedItem",
  "quote",
] as const;

/**
 * The `section` of a heading (v5 §2.22): a part of the document that begins on
 * a new page with this heading and lasts to the next heading with `section`.
 * An absent key goes on from the section before, at the start of the document
 * from the faculty's profile; the server fills in neither.
 */
export const RUNNING_PAGES = ["default", "first", "even"] as const;
export const RUNNING_SLOTS = ["left", "center", "right"] as const;
export const RUNNING_FIELDS = ["chapter", "pageNumber", "pageCount"] as const;
export const MAX_RUNNING_PARTS = 8;
export const MAX_RUNNING_TEXT_CODE_POINTS = 200;
export const PAGE_NUMBER_FORMATS = ["decimal", "lowerRoman", "upperRoman"] as const;
export const PAGE_NUMBER_START_BOUNDS = { min: 1, max: 32_767 } as const;
export const PAGE_ORIENTATIONS = ["portrait", "landscape"] as const;
/** The extra margin for binding in whole twips, to 4 cm. */
export const GUTTER_BOUNDS = { min: 0, max: 2268 } as const;

export type RunningPart =
  { type: "text"; text: string } | { type: (typeof RUNNING_FIELDS)[number] };
export type RunningLine = { [Slot in (typeof RUNNING_SLOTS)[number]]?: RunningPart[] };
/** A header or a footer: `{}` is an empty one; without `first` or `even` those pages have `default`. */
export type RunningPages = { [Page in (typeof RUNNING_PAGES)[number]]?: RunningLine };
/** At least one key. */
export type DocumentSection = {
  headers?: RunningPages;
  footers?: RunningPages;
  pageNumbering?: { format: (typeof PAGE_NUMBER_FORMATS)[number]; start?: number };
  orientation?: (typeof PAGE_ORIENTATIONS)[number];
  gutter?: number;
};

/** Longest alternative text of an image (v5 §2.4), in code points, as a figure's other texts. */
export const MAX_IMAGE_ALT_CODE_POINTS = 500;

/**
 * Column widths of a table (v5 §2.5) are integers of one scale: a column of
 * equal width is `COLUMN_WIDTH_UNIT`, the widths add up to that unit times the
 * number of columns, and none is narrower than `MIN_COLUMN_WIDTH`.
 */
export const COLUMN_WIDTH_UNIT = 100;
export const MIN_COLUMN_WIDTH = 10;

/** The look of a v5 table (§2.8 to §2.11): narrower than the text, where it then stands, rows and columns. */
export const MIN_TABLE_WIDTH_PERCENT = 20;
/** The narrowest column of a table with `widthPercent`, in percent of the text width. */
export const MIN_TABLE_COLUMN_PERCENT = 5;
export const TABLE_ALIGNS = ["center", "right"] as const;
export const MAX_ROW_HEIGHT_PT = 400;
export const COLUMN_ALIGNS = ["left", "center", "right"] as const;
export const TABLE_LOOK_FIELDS = ["align", "columnAligns", "rowHeights", "widthPercent"] as const;
/** Where the text of a cell stands (§2.14, §2.15): the whole table, and the cells that differ from it or their column. */
export const CELL_VERTICAL_ALIGNS = ["top", "center", "bottom"] as const;
export const TABLE_VERTICAL_ALIGNS = ["center", "bottom"] as const;
export const TABLE_CELL_ALIGN_FIELDS = ["cellAligns", "verticalAlign"] as const;
/** The lines of a table other than those of every row and column (§2.25), and the text under it (§2.26). */
export const TABLE_LINE_STYLES = ["noVertical", "none", "outer", "three"] as const;
export const MAX_TABLE_NOTE_CODE_POINTS = 1000;
export const TABLE_NOTE_FIELDS = ["lineStyle", "note"] as const;
/** Cells whose text is the value of a formula (§2.30). */
export const TABLE_FORMULA_FIELDS = ["cellFormulas"] as const;
/** `formula` begins with `=`; the text of the cell is what the client computed from it. */
export type TableCellFormula = { row: number; column: number; formula: string };
/** Columns whose numbers stand on their decimal separator (§2.33). */
export const TABLE_DECIMAL_FIELDS = ["decimalColumns"] as const;
/** Citations at the end of the text of a cell (§2.38). */
export const TABLE_CITATION_FIELDS = ["cellCitations"] as const;
/** The citation itself has the fields of an inline one (§2.13), but for `type` and `rq`. */
export type TableCellCitation = { row: number; column: number } & CitedSourceV5 & {
    also?: CitedSourceV5[];
  };
/** At least one of `horizontal` and `vertical`; the absent one follows the column or the table. */
export type TableCellAlign = {
  row: number;
  column: number;
  horizontal?: (typeof COLUMN_ALIGNS)[number];
  vertical?: (typeof CELL_VERTICAL_ALIGNS)[number];
};
export type TableLook = {
  widthPercent?: number;
  align?: (typeof TABLE_ALIGNS)[number];
  rowHeights?: number[];
  columnAligns?: (typeof COLUMN_ALIGNS)[number][];
  verticalAlign?: (typeof TABLE_VERTICAL_ALIGNS)[number];
  cellAligns?: TableCellAlign[];
  lineStyle?: (typeof TABLE_LINE_STYLES)[number];
  note?: string;
  cellFormulas?: TableCellFormula[];
  decimalColumns?: number[];
  cellCitations?: TableCellCitation[];
};

/** The citations of a table's cells as inline ones, in the order of the cells; none in v4. */
export function cellCitationsOf(
  table: object,
): (CitationNodeV5 & { row: number; column: number })[] {
  const { cellCitations = [] } = table as Pick<TableLook, "cellCitations">;
  return cellCitations.map((own) => ({ type: "citation", ...own }));
}

/** The macros of the formulas of a work (v5 §2.27): how many, and the bounds of one. */
export const MAX_FORMULA_MACROS = 100;
export const MAX_FORMULA_MACRO_NAME_LETTERS = 32;
export const MAX_FORMULA_MACRO_ARGS = 9;
export const MAX_FORMULA_MACRO_BODY_CODE_POINTS = 500;
/**
 * The commands no macro may call or be named after: those that define others,
 * change how text is read, or reach a file, an address or the page around the
 * formula. A closed list, without the leading backslash.
 */
export const REFUSED_MACRO_COMMANDS = [
  ...["def", "edef", "gdef", "xdef", "let", "futurelet", "global", "long", "outer"],
  ...["newcommand", "renewcommand", "providecommand", "newenvironment", "renewenvironment"],
  ...["DeclareMathOperator", "DeclareRobustCommand", "DeclarePairedDelimiter"],
  ...["csname", "endcsname", "expandafter", "noexpand", "makeatletter", "makeatother"],
  ...["catcode", "char", "verb", "special", "directlua", "require", "usepackage"],
  ...["input", "include", "immediate", "openin", "openout", "read", "write"],
  ...["href", "url", "includegraphics", "htmlClass", "htmlData", "htmlId", "htmlStyle"],
] as const;
export type FormulaMacro = { name: string; args: number; body: string };
/** §2.7.1: on what right the picture is used, as the student says it. */
export const IMAGE_USAGE_RIGHTS = ["own", "licence", "permission", "publicDomain"] as const;
export type ImageUsageRight = (typeof IMAGE_USAGE_RIGHTS)[number];

/** §2.7.2: the licence of the picture as the student writes it, printed with its source. */
export const MAX_IMAGE_LICENSE_CODE_POINTS = 100;

/** The chart kinds of an image made from a table (v5 §2.7): columns, a line, points and a circle. */
export const CHART_KINDS = ["bar", "line", "scatter", "pie"] as const;
export type ChartKind = (typeof CHART_KINDS)[number];

/**
 * The table an image was drawn from: its block id, the SHA-256 of the JCS of
 * its `{header, rows}` when the chart was drawn, and the kind of chart. A
 * reference like a cross reference: the table may be gone or changed since.
 */
export type ChartSource = {
  kind: ChartKind;
  tableId: NodeId;
  tableSha256: string;
  /** Table columns holding the errors, in series order; bar, line and scatter only. */
  errorColumns?: number[];
  /** A regression line; scatter only. */
  regression?: ChartRegression;
};
export const CHART_REGRESSIONS = ["linear"] as const;
export type ChartRegression = (typeof CHART_REGRESSIONS)[number];

/** The table of v5: that of v4, also with `columnWidths` (§2.5) and its look (§2.8 to §2.11, §2.14, §2.15). */
export type TableNodeV5 = TableNode & { columnWidths?: number[] } & TableLook;
/** The image of v5: that of v4, also with `alt`, `wrap`, `chartSource`, `group`, `usageRight` and `license` (§2.4, §2.6, §2.7, §2.28). */
export type ImageNodeV5 = ImageNode & {
  alt?: string;
  wrap?: true;
  chartSource?: ChartSource;
  usageRight?: ImageUsageRight;
  license?: string;
  group?: ImageGroup;
};

/** The columns a group of images is laid out in: 2x2, or three in a row. */
export const IMAGE_GROUP_COLUMNS = [2, 3] as const;
/**
 * v5 §2.28: consecutive images with the same `id` are one figure, lettered (a),
 * (b), (c) in the order of the document. The first of them gives the columns and
 * the title of the figure; each image keeps its own title and source.
 */
export type ImageGroup = {
  id: SourceId;
  columns: (typeof IMAGE_GROUP_COLUMNS)[number];
  title?: string;
};

/** Whether `node` is of the same figure as the block right before it. */
export function continuesImageGroup(
  previous: { type: string; group?: ImageGroup } | undefined,
  node: { type: string; group?: ImageGroup },
): boolean {
  return (
    previous?.type === "image" &&
    node.type === "image" &&
    node.group !== undefined &&
    previous.group?.id === node.group.id
  );
}

/** The lines of `underlineStyle` (v5 §3); a plain single line without a colour is `underline`. */
export const UNDERLINE_STYLES = ["single", "double", "dotted", "dashed", "wavy"] as const;
/** The spacing between letters in whole twips (v5 §3); 0 is no mark. */
export const LETTER_SPACING_BOUNDS = { min: -40, max: 200 } as const;

export type UnderlineStyleMark = {
  type: "underlineStyle";
  style: (typeof UNDERLINE_STYLES)[number];
  color?: DocumentColor;
};
export type TextColorMark = { type: "textColor"; color: DocumentColor };
export type LetterSpacingMark = { type: "letterSpacing"; twips: number };
/**
 * The marked text is an entry of the index of terms and names (v5 §3):
 * `term` when it reads otherwise than the text, `sub` for an entry below it.
 */
export type IndexTermMark = {
  type: "indexTerm";
  term?: string;
  sub?: string;
  see?: string;
  seeAlso?: string;
};
export const MAX_INDEX_TERM_CODE_POINTS = 200;

/** The marks of v5: those of v4, `strike`, `smallCaps` and three marks with attributes. */
export type MarkV5 =
  | MarkV4
  | "strike"
  | "smallCaps"
  | UnderlineStyleMark
  | TextColorMark
  | LetterSpacingMark
  | IndexTermMark;

/** Canonical order of mark types in v5 (§3). */
export const MARK_V5_ORDER = [
  "bold",
  "italic",
  "underline",
  "underlineStyle",
  "strike",
  "smallCaps",
  "sup",
  "sub",
  "textColor",
  "letterSpacing",
  "highlight",
  "lang",
  "link",
  "indexTerm",
  "paste",
  "imported",
] as const;
export type MarkV5Type = (typeof MARK_V5_ORDER)[number];

export function markV5Type(mark: MarkV5): MarkV5Type {
  return typeof mark === "string" ? mark : mark.type;
}

export type TextNodeV5 = { type: "text"; text: string; marks: MarkV5[] };
/** A line break inside a block (v5 §2.23): an atom without fields and marks. */
export type HardBreakNode = { type: "hardBreak" };
/** The blocks whose text may hold a `hardBreak`. */
export const HARD_BREAK_BLOCKS = [
  "paragraph",
  "heading",
  "bulletItem",
  "orderedItem",
  "quote",
] as const;
/** A value the printed work fills in (v5 §2.32): an atom with the name of the value only. */
export const FIELD_KINDS = [
  "date",
  "chapter",
  "pageCount",
  "wordCount",
  "title",
  "mentor",
] as const;
export type FieldKind = (typeof FIELD_KINDS)[number];
export type FieldNode = { type: "field"; field: FieldKind };
/** The blocks whose text may hold a `field`. */
export const FIELD_BLOCKS = HARD_BREAK_BLOCKS;
export type InlineNodeV5 =
  | TextNodeV5
  | CitationNodeV5
  | FootnoteNodeV5
  | CrossReferenceNodeV5
  | InlineFormulaNode
  | HardBreakNode
  | FieldNode;

export type ParagraphNodeV5 = {
  type: "paragraph";
  id: NodeId;
  children: InlineNodeV5[];
  variantGroup?: string;
  align?: ParagraphAlignment;
  indent?: ParagraphIndent;
  layout?: BlockLayout;
  definition?: ParagraphDefinition;
  /** The id of one of `paragraphStyles`; when the style is gone, as if absent. Never beside `definition`. */
  style?: ParagraphStyleId;
};
/** What the paragraph itself says about a field wins over its style, and the style over the faculty (§2.24). */
export type ParagraphStyle = {
  id: ParagraphStyleId;
  name: string;
  align?: ParagraphAlignment;
  indent?: ParagraphIndent;
  layout?: BlockLayout;
  marks?: MarkV5[];
};
export type HeadingNodeV5 = {
  type: "heading";
  id: NodeId;
  level: HeadingLevel;
  layout?: BlockLayout;
  section?: DocumentSection;
  /** The chapter is an appendix (v5 §2.29); only on level 1. */
  appendix?: true;
  /** The chapter and its subheadings have no number (v5 §2.37); only on level 1, never an appendix. */
  unnumbered?: true;
  children: (TextNodeV5 | HardBreakNode | FieldNode)[];
};
export type BulletItemNodeV5 = {
  type: "bulletItem";
  id: NodeId;
  level?: ListLevelV5;
  /** Of the three, `checked` is shown before `marker` and `marker` before `listStyle`. */
  listStyle?: BulletListStyle;
  marker?: string;
  checked?: boolean;
  layout?: BlockLayout;
  children: InlineNodeV5[];
};
export type OrderedItemNodeV5 = {
  type: "orderedItem";
  id: NodeId;
  level?: ListLevelV5;
  listStyle?: OrderedListStyle;
  /** A new list begins at this item, with this number (§2.17). */
  start?: number;
  layout?: BlockLayout;
  children: InlineNodeV5[];
};
export type QuoteNodeV5 = {
  type: "quote";
  id: NodeId;
  layout?: BlockLayout;
  children: InlineNodeV5[];
};
/** A box of v5 holds paragraphs of v5, with `align` and `indent` (§2). */
export const BOX_NUMBERINGS = ["shared", "none"] as const;
export type BoxNumbering = (typeof BOX_NUMBERINGS)[number];
export const BOX_TITLE_MAX = 200;
export type BoxNodeV5 = {
  type: "box";
  id: NodeId;
  kind: BoxKind;
  children: ParagraphNodeV5[];
  /** The name of the statement, printed in parentheses after its number. */
  title?: string;
  /** Absent: counted per kind. "shared": one counter of the work. "none": no number. */
  numbering?: BoxNumbering;
};

/** The notations a music block is written in (§2.28). */
export const MUSIC_NOTATIONS = ["abc", "musicxml"] as const;
export type MusicNotation = (typeof MUSIC_NOTATIONS)[number];
export const MAX_MUSIC_SOURCE_CODE_POINTS = 20000;
export const MAX_MUSIC_CAPTION_CODE_POINTS = 500;
/** A music block (§2.28): its source as the student wrote it, never read or changed here. */
export type MusicNode = {
  type: "music";
  id: NodeId;
  notation: MusicNotation;
  source: string;
  caption?: string;
};

/** A line across the text (§2.36), only on the top level of the document; its look is the export's. */
export type HorizontalRuleNode = { type: "horizontalRule"; id: NodeId };

export type DocumentNodeV5 =
  | ParagraphNodeV5
  | HeadingNodeV5
  | BulletItemNodeV5
  | OrderedItemNodeV5
  | QuoteNodeV5
  | CodeBlockNodeV5
  | BoxNodeV5
  | FormulaNode
  | PageBreakNode
  | TableNodeV5
  | ImageNodeV5
  | MusicNode
  | HorizontalRuleNode;

export type CanonicalDocumentV5 = {
  schemaVersion: typeof DOCUMENT_SCHEMA_VERSION_V5;
  nodes: DocumentNodeV5[];
  sources: DocumentSourceV5[];
  cover?: DocumentCover;
  paragraphStyles?: ParagraphStyle[];
  formulaMacros?: FormulaMacro[];
};
