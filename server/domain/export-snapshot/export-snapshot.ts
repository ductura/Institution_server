import { createHash } from "node:crypto";
import { hasCitations, uncitedSourceIds, type PrintedStyleId } from "../citation/index.ts";
import type { RichDocument, DocumentNodeV5, InlineNodeV5 } from "../document/index.ts";
import { canonicalizeJcs } from "../forensics/index.ts";

export type ExportCapability = "exported" | "degraded" | "omitted";

export type PageSetup = {
  readonly widthTwips: number;
  readonly heightTwips: number;
  readonly marginTwips: number;
  /** Only print exports carry page counters. */
  readonly layout?: {
    readonly numberStart: "intro" | "all" | "body";
    readonly numberPosition: "right" | "center";
    readonly romanFront: boolean;
  };
  /**
   * ED-PAPIR-WORD-SRV: the margins of each side from the faculty's rules; marginTwips on every
   * side when absent, so an export without the faculty's rules stays byte-equal.
   */
  readonly margins?: {
    readonly top: number;
    readonly right: number;
    readonly bottom: number;
    readonly left: number;
  };
  /** The faculty's body text: a font, a size in half points, a line in 240ths (spacing × 240). */
  readonly text?: {
    readonly font: string;
    readonly halfPoints: number;
    readonly line: number;
  };
  /**
   * NATPIS-SRV: where the faculty wants a caption, only where it differs from the usual place
   * (above a table, below a picture), so a page without such a rule is unchanged.
   */
  readonly captions?: { readonly table?: "below"; readonly figure?: "above" };
  /** TABLICA-WORD-SRV: only where the faculty wants no lines between columns, so other pages stay equal. */
  readonly tableLines?: "three";
  /** TABLICA-CIJELA: only where the faculty wants a table that fits a page whole on it. */
  readonly tableWhole?: true;
  /** IZVOZ-PORAVNANJE-SRV: only where the faculty wants the text justified on both sides. */
  readonly justified?: true;
};

export type ExportCover = {
  readonly institution: string;
  readonly unit: string;
  readonly workType: string;
  readonly student: string;
  readonly mentor: string;
  readonly study?: string;
  readonly place?: string;
  readonly date?: string;
};

/**
 * LEKTA-IZVOZ-STIL (DAN-1678): how an export prints the citations of a work. `styled` is the text of
 * the sheet, in the style of the work. `legacy` is what the exports printed before: nothing up to
 * v4 and "[1]" in v5. There is no default, so an export that leaves the citations out says so.
 */
export type ExportCitations =
  | {
      readonly kind: "styled";
      readonly style: PrintedStyleId;
      /** ED-POB-106: the sources nothing cites that the student lists all the same; none when absent. */
      readonly uncited?: UncitedSources;
      /** FAK-4-SRV: the faculty's citation spec ("hr:<id>") whose templates write the literature. */
      readonly spec?: string;
    }
  | { readonly kind: "legacy" };

/** Every uncited source of the document, or the ones with these ids. */
export type UncitedSources = "all" | readonly string[];

/**
 * What the fields "title" and "mentor" of a work print (v5 §2.32), as the database gives them for
 * the submission the print follows, or for now; mentor null: no name is known.
 */
export type WorkFields = { readonly title: string; readonly mentor: string | null };

type SnapshotFacts = {
  document: RichDocument;
  versionId: string;
  kind: "saved" | "submitted";
  pageSetup: PageSetup;
  cover: ExportCover;
  expiresAt: string;
};

export type ExportSnapshotInput = SnapshotFacts & {
  citations: ExportCitations;
  /** ED-POB-115: "none" prints the text without the colors of the marker; as written when absent. */
  highlights?: "none";
  /** What the fields of the work print; without it a "title" and a "mentor" are empty. */
  fields?: WorkFields;
};

type ExportNode = DocumentNodeV5 | InlineNodeV5;
type CapabilityMap = Record<
  Exclude<ExportNode["type"], "orderedItem" | "hardBreak" | "field" | "music" | "horizontalRule">,
  ExportCapability
> &
  Partial<Record<string, ExportCapability>>;

type DeepReadonly<T> = T extends string ? T : { readonly [Key in keyof T]: DeepReadonly<T[Key]> };

/** `citationStyle` stands only in the snapshot of a work that prints citations or literature in that style. */
type SnapshotPayload = SnapshotFacts & {
  capabilityMap: CapabilityMap;
  citationStyle?: PrintedStyleId;
  /** The faculty's package the literature is written by, beside the style. */
  citationSpec?: string;
  /** Stands only when the student listed a source nothing cites; the order of the document. */
  uncitedSources?: string[];
  /** Stands only when the student asked for no marker colors and the text has one. */
  highlights?: "none";
  /** Only the values the text asks for, so every other export keeps its bytes. */
  fields?: Partial<WorkFields>;
};

export type ExportSnapshot = DeepReadonly<SnapshotPayload> & {
  readonly canonicalJson: string;
  readonly sha256: string;
};

// DOCX capabilities by node kind. Inline marks and source records are not nodes.
const DOCX_CAPABILITIES = {
  paragraph: "exported",
  heading: "exported",
  bulletItem: "degraded",
  orderedItem: "degraded",
  quote: "exported",
  codeBlock: "degraded",
  box: "degraded",
  formula: "degraded",
  pageBreak: "exported",
  table: "omitted",
  image: "omitted",
  text: "exported",
  inlineFormula: "degraded",
  citation: "omitted",
  footnote: "omitted",
  crossReference: "omitted",
  hardBreak: "exported",
  field: "exported",
  music: "degraded",
  horizontalRule: "exported",
} satisfies Record<ExportNode["type"], ExportCapability>;

// `orderedItem` (v4 §2.2), `hardBreak` (v5 §2.23), `music` (v5 §2.28), `field` (v5 §2.32) and `horizontalRule` (v5 §2.36) are listed only for a document that has one,
// so the frozen bytes and hash of every other export stay as they were.
const {
  orderedItem: ORDERED_ITEM_CAPABILITY,
  hardBreak: HARD_BREAK_CAPABILITY,
  field: FIELD_CAPABILITY,
  music: MUSIC_CAPABILITY,
  horizontalRule: HORIZONTAL_RULE_CAPABILITY,
  ...BASE_CAPABILITIES
} = DOCX_CAPABILITIES;

function capabilityMapFor(document: RichDocument, styledCitations: boolean): CapabilityMap {
  const { nodes, schemaVersion } = document;
  const unknownTypes = new Set<string>();
  let hasOrderedItem = false;
  let hasTable = false;
  let hasImage = false;
  let hasFootnote = false;
  let hasHardBreak = false;
  let hasField = false;
  let hasMusic = false;
  let hasHorizontalRule = false;
  const pending: unknown[] = [...nodes];
  const visited = new WeakSet<object>();
  while (pending.length > 0) {
    const node = pending.pop();
    if (node === null || typeof node !== "object" || visited.has(node)) continue;
    visited.add(node);
    if ("type" in node && node.type === "orderedItem") hasOrderedItem = true;
    if ("type" in node && node.type === "table") hasTable = true;
    if ("type" in node && node.type === "image") hasImage = true;
    if ("type" in node && node.type === "footnote") hasFootnote = true;
    if ("type" in node && node.type === "hardBreak") hasHardBreak = true;
    if ("type" in node && node.type === "field") hasField = true;
    if ("type" in node && node.type === "music") hasMusic = true;
    if ("type" in node && node.type === "horizontalRule") hasHorizontalRule = true;
    if (
      "type" in node &&
      typeof node.type === "string" &&
      !Object.hasOwn(DOCX_CAPABILITIES, node.type)
    ) {
      unknownTypes.add(node.type);
    }
    if ("children" in node && Array.isArray(node.children)) {
      for (const child of node.children) pending.push(child);
    }
  }
  return {
    ...BASE_CAPABILITIES,
    ...(schemaVersion === 5
      ? {
          bulletItem: "exported" as const,
          citation: "degraded" as const,
          crossReference: "degraded" as const,
        }
      : {}),
    ...(styledCitations ? { citation: "exported" as const } : {}),
    ...(hasOrderedItem
      ? { orderedItem: schemaVersion === 5 ? ("exported" as const) : ORDERED_ITEM_CAPABILITY }
      : {}),
    // The writer prints tables and images (SRV-10D). Like the numbered list, the new value
    // applies only to a work that has the node, so the fingerprint of every other export is
    // what it was. An image without usable bytes is printed as unavailable, hence degraded.
    ...(hasTable ? { table: "exported" as const } : {}),
    ...(hasImage ? { image: "degraded" as const } : {}),
    // UGOVOR-FUSNOTA-CONTENT: the writer prints footnotes as Word footnotes, from `content`
    // when there is one (v4 §3.3). Only a work with a footnote gets the new value.
    ...(hasFootnote ? { footnote: "exported" as const } : {}),
    // v5 §2.24: the student's own paragraph styles, beside the nodes; as above, only where there are any.
    ...("paragraphStyles" in document ? { paragraphStyles: "exported" as const } : {}),
    ...(hasHardBreak ? { hardBreak: HARD_BREAK_CAPABILITY } : {}),
    ...(hasField ? { field: FIELD_CAPABILITY } : {}),
    // The notation is printed as its source text, not as a staff.
    ...(hasMusic ? { music: MUSIC_CAPABILITY } : {}),
    ...(hasHorizontalRule ? { horizontalRule: HORIZONTAL_RULE_CAPABILITY } : {}),
    ...Object.fromEntries([...unknownTypes].map((type) => [type, "omitted"] as const)),
  };
}

function freezeJson(value: unknown): void {
  if (value === null || typeof value !== "object") return;
  for (const child of Object.values(value)) freezeJson(child);
  Object.freeze(value);
}

/** The uncited sources the export lists; an id that is not one of them changes nothing. */
export function listedUncited(document: RichDocument, citations: ExportCitations): string[] {
  if (citations.kind !== "styled" || citations.uncited === undefined) return [];
  // A v1 text has no list of sources, whatever its type here says.
  if (!Object.hasOwn(document, "sources")) return [];
  const { uncited } = citations;
  const ids = uncitedSourceIds(document);
  return uncited === "all" ? ids : ids.filter((id) => uncited.includes(id));
}

const isHighlight = (mark: unknown): boolean =>
  mark !== null && typeof mark === "object" && "type" in mark && mark.type === "highlight";

/** A copy of the document without marker colors; the text and every other mark stay. */
export function withoutHighlights(document: RichDocument): RichDocument {
  return JSON.parse(JSON.stringify(document), (key, value: unknown) =>
    key === "marks" && Array.isArray(value) ? value.filter((mark) => !isHighlight(mark)) : value,
  ) as RichDocument;
}

function hasHighlight(value: unknown): boolean {
  if (value === null || typeof value !== "object") return false;
  return Object.entries(value).some(
    ([key, child]) =>
      (key === "marks" && Array.isArray(child) && child.some(isHighlight)) || hasHighlight(child),
  );
}

/** Of the known values the ones a field of the document prints; undefined without any. */
function usedFields(document: RichDocument, known: WorkFields | undefined) {
  if (known === undefined) return undefined;
  const asks = (value: unknown, name: string): boolean =>
    value !== null &&
    typeof value === "object" &&
    (("type" in value && value.type === "field" && "field" in value && value.field === name) ||
      Object.values(value).some((child) => asks(child, name)));
  const used = {
    ...(asks(document.nodes, "title") ? { title: known.title } : {}),
    ...(asks(document.nodes, "mentor") ? { mentor: known.mentor } : {}),
  };
  return Object.keys(used).length === 0 ? undefined : used;
}

/** Capture an already selected revision and the export parameters as plain JSON. */
export function freezeExportSnapshot({
  document,
  versionId,
  kind,
  pageSetup,
  cover,
  expiresAt,
  citations,
  highlights,
  fields,
}: ExportSnapshotInput): ExportSnapshot {
  const uncitedSources = listedUncited(document, citations);
  // Without citations and literature the style changes nothing, so the fingerprint does not depend on it.
  const citationStyle =
    citations.kind === "styled" && (hasCitations(document) || uncitedSources.length > 0)
      ? citations.style
      : undefined;
  const printedFields = usedFields(document, fields);
  const canonicalJson = canonicalizeJcs({
    document,
    versionId,
    kind,
    pageSetup,
    cover,
    expiresAt,
    capabilityMap: capabilityMapFor(document, citationStyle !== undefined),
    ...(citationStyle === undefined ? {} : { citationStyle }),
    ...(citationStyle === undefined || citations.kind !== "styled" || citations.spec === undefined
      ? {}
      : { citationSpec: citations.spec }),
    // Only when there are any, so an export without the choice stays byte-equal.
    ...(uncitedSources.length === 0 ? {} : { uncitedSources }),
    // Likewise: nothing changes for a text without marker colors.
    ...(highlights === "none" && hasHighlight(document) ? { highlights } : {}),
    ...(printedFields === undefined ? {} : { fields: printedFields }),
  } satisfies SnapshotPayload);
  // Decode our own JSON to detach the snapshot from every caller-owned object.
  const payload = JSON.parse(canonicalJson) as SnapshotPayload;
  const sha256 = createHash("sha256").update(canonicalJson, "utf8").digest("hex");
  const snapshot = { ...payload, canonicalJson, sha256 };
  freezeJson(snapshot);
  return snapshot;
}
