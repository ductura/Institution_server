// Reads a received DOCX into a Ductura document v4, its traces and what it
// left out (UVOZ-DOCX-FUSNOTE-SRV; ADR docs/adr/import-manifest-v2.md §5).
// The same pure function and fixed order as readDocx (read-docx.ts): size,
// format, ZIP container, package rules, XML, the document, then the content
// bound of a segment (L2). The first failure is the answer, a code from the
// contract's closed list. Only the footnotes part is read beyond v2.
import {
  canonicalizeJcs,
  MAX_EVIDENCE_SEGMENT_BYTES,
  validateRichDocument,
  type RichDocument,
} from "../../domain/index.ts";
import type {
  ImportOmittedV2,
  ImportReadLimitsV1,
  ImportReadRejectCode,
  ImportTraceV1,
} from "../../contracts/index.ts";

import type { ImportComments } from "./comments.ts";
import { convertDocumentV4, type ExtractedImage, type ImageAttachment } from "./convert-v4.ts";
import type { FormattingOmitted } from "./formatting.ts";
import { readPackage } from "./package.ts";
import { openZip } from "./zip.ts";

export type DocxReadV4 =
  | {
      readonly ok: true;
      /** Document v4, or v5 when the lists were asked for. */
      readonly content: RichDocument;
      /** JCS of the content: the text whose SHA-256 is `contentSha256`. */
      readonly contentCanonical: string;
      readonly traces: ImportTraceV1[];
      readonly omitted: ImportOmittedV2[];
      /** The formatting the content does not carry; only counted with the lists, else empty. */
      readonly formattingOmitted: FormattingOmitted[];
      /** The comments as points for the student; only read with the lists, else empty. */
      readonly comments: ImportComments;
      /** The distinct PNG and JPEG pictures of the main part within the import bounds. */
      readonly images: readonly ExtractedImage[];
    }
  | { readonly ok: false; readonly code: ImportReadRejectCode };

const ZIP_MAGIC = [0x50, 0x4b, 0x03, 0x04];

export function readDocxV4(
  bytes: Uint8Array,
  limits: ImportReadLimitsV1,
  uuid?: () => string,
  /**
   * UVOZ-SLIKA: `attached` maps the SHA-256 of a picture to the attachment
   * stored for it. Without it (the first pass) the pictures are only gathered and counted
   * as left out; with it each stored picture becomes an image block.
   */
  attached?: ReadonlyMap<string, ImageAttachment>,
  /**
   * Whether the caller stores pictures. Without it (and without `attached`) pictures are only
   * counted as left out: no picture part is read or hashed.
   */
  withImages = false,
  /** ED-POB-120-SRV: read the numbering part and answer document v5 with its lists. */
  withLists = false,
  /** Only the blocks and marks of the two document v4 routes; see convert-v4.ts. */
  basic = false,
  /** Only what the preview-lists and review routes publish; see convert-v4.ts. */
  narrow = false,
  /** ED-POB-34-SRV: read the Zotero and Mendeley citations; see convert-v4.ts. */
  sourceId?: (record: string) => string,
  /** Line breaks, tabs, tab stops and horizontal rules; see convert-v4.ts. */
  lines = false,
): DocxReadV4 {
  if (bytes.length === 0) return { ok: false, code: "FILE_EMPTY" };
  if (bytes.length > limits.maxInputBytes) return { ok: false, code: "FILE_TOO_LARGE" };
  if (!ZIP_MAGIC.every((byte, i) => bytes[i] === byte)) {
    return { ok: false, code: "FORMAT_NOT_ALLOWED" };
  }
  const zip = openZip(bytes, limits);
  if (!zip.ok) return zip;
  const pkg = readPackage(zip.archive, limits, {
    footnotes: true,
    numbering: withLists,
    commentsExtended: withLists,
  });
  if (!pkg.ok) return pkg;
  const found: ExtractedImage[] = [];
  const converted = convertDocumentV4(
    pkg.parts,
    uuid,
    undefined,
    withImages || attached !== undefined
      ? { found, ...(attached === undefined ? {} : { attached }) }
      : undefined,
    withLists,
    basic,
    narrow,
    sourceId,
    lines,
  );
  return finishRead(converted, withLists ? 5 : 4, found);
}

/** The document of what the converter gave, checked and bounded; the ODT reader ends with it too. */
export function finishRead(
  converted: ReturnType<typeof convertDocumentV4>,
  schemaVersion: 4 | 5,
  images: readonly ExtractedImage[],
): DocxReadV4 {
  if (converted === null) return { ok: false, code: "PACKAGE_INVALID" };
  if (converted === "CONTENT_TOO_LARGE") return { ok: false, code: converted };
  const checked = validateRichDocument(
    {
      schemaVersion,
      nodes: converted.nodes,
      ...(converted.paragraphStyles.length === 0
        ? {}
        : { paragraphStyles: converted.paragraphStyles }),
      sources: converted.sources,
    },
    schemaVersion,
  );
  // The converter only builds what the document version takes; a refusal here is a bug, read as a broken package.
  if (!checked.ok) return { ok: false, code: "PACKAGE_INVALID" };
  const content = checked.doc;
  const contentCanonical = canonicalizeJcs(content);
  // L2: too much text for one segment is refused, never cut.
  if (Buffer.byteLength(contentCanonical, "utf8") > MAX_EVIDENCE_SEGMENT_BYTES) {
    return { ok: false, code: "CONTENT_TOO_LARGE" };
  }
  return {
    ok: true,
    content,
    contentCanonical,
    traces: converted.traces,
    omitted: converted.omitted,
    formattingOmitted: converted.formattingOmitted,
    comments: converted.comments,
    images,
  };
}
