// The DOCX of one stored version of a work (SRV-1310, plan M8.4): the stored
// text is read as a versioned document, frozen as an export snapshot
// (SRV-1309) and rendered from that snapshot only, so the same version gives
// the same bytes and the same fingerprint. The caller (server/http/work-export)
// has already checked access and read the text.
import {
  freezeExportSnapshot,
  validateVersionedDocument,
  withoutHighlights,
  type ExportCitations,
  type ExportSnapshot,
  type RichDocument,
  type WorkFields,
} from "../../domain/index.ts";
import { abbreviationList, type Abbreviation } from "./abbreviation-list.ts";
import { captionLists, type CaptionListKind } from "./caption-lists.ts";
import type { ExportImages } from "./image.ts";
import { A4_PAGE, renderDocx, type PageSetup } from "./docx.ts";
import { placeComments, type CommentsInput } from "./comments.ts";
import { buildExportModel, type PrintedFacts, type ExportLabels } from "./model.ts";

/** The snapshot of a version stays valid for a day after the version was stored (as the Merlin link, C-16). */
const SNAPSHOT_TTL_MS = 24 * 60 * 60 * 1000;

export type WorkDocxInput = {
  /** The exact stored bytes of the text of the revision. */
  readonly body: string;
  readonly revision: number;
  /** When the version was stored, an ISO instant. */
  readonly savedAt: string;
  /** The names of the assignment are withheld from the caller: the time is not printed. */
  readonly dateHidden?: true | undefined;
  readonly labels: ExportLabels;
  /** ED-PAPIR-WORD-SRV: the page of the faculty's rules (pageSetupOf); A4_PAGE when absent. */
  readonly pageSetup?: PageSetup;
  /** How the citations of the work are printed; there is no default (DAN-1678). */
  readonly citations: ExportCitations;
  /** ED-POB-115: "none" leaves out the colors of the marker. */
  readonly highlights?: "none";
  /** What the fields "title" and "mentor" print, from the reader of the export's format. */
  readonly fields?: WorkFields;
  /**
   * ED-POB-58: the comments to print in Word at their places. They are not in the snapshot, which
   * names the text: with them the same snapshotSha256 may come with other bytes.
   */
  readonly comments?: CommentsInput;
  /** ED-POB-129-SRV: the lists of captions to print; none when absent. */
  readonly lists?: readonly CaptionListKind[];
  /** ED-POB-51-SRV: the abbreviations to print; no list when absent or empty. */
  readonly abbreviations?: readonly Abbreviation[];
  /** ED-POB-53-SRV: the id of a heading; only its chapter is printed, without the cover. */
  readonly chapter?: string;
};

export type WorkDocx =
  | {
      readonly status: "rendered";
      readonly bytes: Uint8Array;
      /** The DOCX for the PDF converter, when asked for. */
      converterBytes?: Uint8Array;
      readonly snapshotSha256: string;
    }
  /**
   * Nothing is printed; the reason is a closed code: the stored text is not a document the export
   * reads, or it has no heading with the id of the chapter asked for (ED-POB-53-SRV).
   */
  | {
      readonly status: "unreadable";
      readonly reason: "body_not_json" | "body_invalid" | "no_chapter";
    };

/** The stored text of a version frozen as an export snapshot; shared by the DOCX and the ODT. */
export function freezeWorkSnapshot(
  input: WorkDocxInput,
):
  | { readonly status: "frozen"; readonly snapshot: ReturnType<typeof freezeExportSnapshot> }
  | { readonly status: "unreadable"; readonly reason: "body_not_json" | "body_invalid" } {
  let stored: unknown;
  try {
    stored = JSON.parse(input.body);
  } catch {
    return { status: "unreadable", reason: "body_not_json" };
  }
  const checked = validateVersionedDocument(stored);
  if (!checked.ok) {
    return { status: "unreadable", reason: "body_invalid" };
  }
  const snapshot = freezeExportSnapshot({
    // A v1 to v3 document has only the blocks of v4 that the export reads (as the Merlin files).
    document: checked.doc as RichDocument,
    versionId: String(input.revision),
    // Always "saved": the kind of a revision changes when it is submitted, and the
    // fingerprint of the same document and versionId must not change with it.
    kind: "saved",
    pageSetup: input.pageSetup ?? A4_PAGE,
    // No name, institution or mentor is read for the cover yet (open item in the PR).
    // Study, place and date are what the student wrote in the document (contract v4 §7).
    cover: {
      institution: "",
      unit: "",
      workType: "",
      student: "",
      mentor: "",
      ...(checked.doc as RichDocument).cover,
    },
    expiresAt: new Date(Date.parse(input.savedAt) + SNAPSHOT_TTL_MS).toISOString(),
    citations: input.citations,
    ...(input.highlights === undefined ? {} : { highlights: input.highlights }),
    ...(input.fields === undefined ? {} : { fields: input.fields }),
  });
  return { status: "frozen", snapshot };
}

/**
 * The frozen style is the only one the files print: a snapshot without it has no citations, or was
 * asked for a legacy export.
 */
export function citationsOf({
  citationStyle,
  citationSpec,
  uncitedSources,
}: ExportSnapshot): ExportCitations {
  if (citationStyle === undefined) return { kind: "legacy" };
  return {
    kind: "styled",
    style: citationStyle,
    ...(citationSpec === undefined ? {} : { spec: citationSpec }),
    ...(uncitedSources === undefined ? {} : { uncited: uncitedSources }),
  };
}

export function renderWorkDocx(input: WorkDocxInput): WorkDocx {
  const frozen = freezeWorkSnapshot(input);
  if (frozen.status === "unreadable") return frozen;
  return renderFrozen(
    frozen.snapshot,
    input.labels,
    undefined,
    input.lists,
    undefined,
    input.comments,
    input.abbreviations,
    factsOf(input),
  );
}

/**
 * A hidden date is no fact. All of the fields, not only those the snapshot keeps for the text:
 * without a level 1 heading the cover has the title of the work.
 */
const factsOf = ({ dateHidden, savedAt, fields, chapter }: WorkDocxInput): PrintedFacts => ({
  ...(dateHidden ? {} : { savedAt, ...fields }),
  ...(chapter === undefined ? {} : { chapter }),
});

export type WorkImageLoader = (
  bindings: readonly { id: string; sha256: string }[],
) => Promise<ExportImages>;

export async function renderWorkDocxWithImages(
  input: WorkDocxInput,
  load?: WorkImageLoader,
): Promise<WorkDocx> {
  const frozen = freezeWorkSnapshot(input);
  if (frozen.status === "unreadable") return frozen;
  const wanted = input.chapter?.toLowerCase();
  if (
    wanted !== undefined &&
    !(frozen.snapshot.document as RichDocument).nodes.some(
      (n) => n.type === "heading" && n.id.toLowerCase() === wanted,
    )
  ) {
    return { status: "unreadable", reason: "no_chapter" };
  }
  return renderSnapshotDocx(
    frozen.snapshot,
    input.labels,
    load,
    input.lists,
    undefined,
    input.comments,
    input.abbreviations,
    factsOf(input),
  );
}

/** One validated snapshot and one set of verified bindings for DOCX and PDF. */
export async function renderSnapshotDocx(
  snapshot: ReturnType<typeof freezeExportSnapshot>,
  labels: ExportLabels,
  load?: WorkImageLoader,
  lists?: readonly CaptionListKind[],
  aligns?: "matrix",
  comments?: CommentsInput,
  abbreviations?: readonly Abbreviation[],
  /** What is printed of the work's time, where the end of the snapshot's life does not say it. */
  facts?: PrintedFacts,
): Promise<Extract<WorkDocx, { status: "rendered" }>> {
  const bindings = snapshot.document.nodes.flatMap((n) =>
    n.type === "image" && n.attachmentId && n.attachmentSha256
      ? [{ id: n.attachmentId, sha256: n.attachmentSha256 }]
      : [],
  );
  const images = bindings.length ? await load?.(bindings) : undefined;
  const rendered = renderFrozen(
    snapshot,
    labels,
    images,
    lists,
    undefined,
    comments,
    abbreviations,
    facts,
  );
  if (!aligns) return rendered;
  // The same images and snapshot; only how aligned formulas are written differs.
  const converter = renderFrozen(
    snapshot,
    labels,
    images,
    lists,
    aligns,
    comments,
    abbreviations,
    facts,
  );
  return { ...rendered, converterBytes: converter.bytes };
}

function renderFrozen(
  snapshot: ReturnType<typeof freezeExportSnapshot>,
  labels: ExportLabels,
  images?: ExportImages,
  asked: readonly CaptionListKind[] = [],
  aligns?: "matrix",
  comments?: CommentsInput,
  abbreviations: readonly Abbreviation[] = [],
  facts?: PrintedFacts,
): Extract<WorkDocx, { status: "rendered" }> {
  const stored = snapshot.document as RichDocument;
  const document = snapshot.highlights === "none" ? withoutHighlights(stored) : stored;
  const plain = buildExportModel(
    document,
    labels,
    citationsOf(snapshot),
    snapshot.pageSetup.layout,
    // The stored time of the version, back from the end of the snapshot's life.
    facts ?? {
      savedAt: new Date(Date.parse(snapshot.expiresAt) - SNAPSHOT_TTL_MS).toISOString(),
      ...snapshot.fields,
    },
  );
  const model = comments ? placeComments(plain, document, comments) : plain;
  return {
    status: "rendered",
    bytes: renderDocx(
      model,
      snapshot.cover,
      snapshot.pageSetup,
      images,
      undefined,
      captionLists(model.blocks, asked, labels.lists),
      aligns,
      abbreviationList(abbreviations, labels.abbreviations),
    ),
    snapshotSha256: snapshot.sha256,
  };
}
