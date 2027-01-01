// The preview of a DOCX import as document v4 (UVOZ-DOCX-FUSNOTE-SRV; ADR
// docs/adr/import-manifest-v2.md §5): the server reads the received bytes,
// builds the manifest `ductus-import-manifest-v2` with its three hashes, the
// traces and what the content left out, and normalises the file name, which
// stays outside every hash (D-292). The manifest is checked with the
// contract's own reader and is exactly its JCS text. Nothing here writes.
import { createHash, randomUUID } from "node:crypto";

import {
  canonicalImportManifestV2,
  checkImportManifestV2,
  IMPORT_MANIFEST_SCHEMA_V2,
  normalizeImportFileName,
  parseImportManifestV2Text,
  type ImportManifestV2,
  type ImportOmittedV2,
  type ImportReadLimitsV1,
  type ImportReadRejectCode,
  type ImportTraceV1,
} from "../../contracts/index.ts";
import type { RichDocument } from "../../domain/index.ts";

import { requestIds } from "../request-ids/index.ts";

import type { ImportComments } from "./comments.ts";
import type { ExtractedImage, ImageAttachment } from "./convert-v4.ts";
import type { FormattingOmitted } from "./formatting.ts";
import { readDocxV4, type DocxReadV4 } from "./read-docx-v4.ts";

export type DocxImportPreviewV4 = {
  readonly importId: string;
  readonly manifest: ImportManifestV2;
  /** The canonical JCS text of the manifest. */
  readonly manifestText: string;
  readonly manifestSha256: string;
  readonly content: RichDocument;
  /** Exact JCS text whose UTF-8 bytes are covered by the manifest's contentSha256. */
  readonly contentCanonical: string;
  readonly traces: readonly ImportTraceV1[];
  readonly omitted: readonly ImportOmittedV2[];
  /** Outside the manifest: only the review shows it; see readDocxV4. */
  readonly formattingOmitted: readonly FormattingOmitted[];
  /** Outside the manifest and never stored: the comments for the student; see readDocxV4. */
  readonly comments: ImportComments;
  readonly rawByteLength: number;
  readonly fileName: string | null;
  /** The pictures of the file (UVOZ-SLIKA); in the first pass none is in the content yet. */
  readonly images: readonly ExtractedImage[];
};

export type DocxImportPreparedV4 =
  | { readonly ok: true; readonly preview: DocxImportPreviewV4 }
  | { readonly ok: false; readonly code: ImportReadRejectCode | "MANIFEST_INVALID" };

const sha256Hex = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");

export function prepareDocxImportV4(input: {
  readonly bytes: Uint8Array;
  readonly documentId: string;
  readonly fileName: string | null;
  readonly limits: ImportReadLimitsV1;
  readonly importId?: string;
  readonly uuid?: () => string;
  /** SHA-256 of a picture to the id of its stored attachment (second pass); see readDocxV4. */
  readonly attached?: ReadonlyMap<string, ImageAttachment>;
  /** Only the route that stores pictures gathers them (first pass); see readDocxV4. */
  readonly withImages?: boolean;
  /** ED-POB-120-SRV: the content as document v5 with the lists of the DOCX; see readDocxV4. */
  readonly withLists?: boolean;
  /** Every form the reader has; without it the answer keeps the shape of the earlier routes. */
  readonly full?: boolean;
  /**
   * ED-POB-34-SRV: the Zotero and Mendeley citations as citation atoms with their sources. The id
   * of a source is read from the work and the record, so the same file gives the same sources.
   */
  readonly cited?: boolean;
  /** ED-POB-101-SRV, ED-POB-121-SRV: line breaks, tabs, tab stops and horizontal rules. */
  readonly lines?: boolean;
}): DocxImportPreparedV4 {
  const read = readDocxV4(
    input.bytes,
    input.limits,
    input.uuid,
    input.attached,
    input.withImages === true,
    input.withLists === true,
    // The routes without lists publish neither the underline nor formula nodes.
    input.withLists !== true,
    // The earlier routes answer in a closed shape without the v5 text marks and paragraph fields.
    input.full !== true,
    input.cited === true
      ? (record) => requestIds(["docx-source", input.documentId], record).id
      : undefined,
    input.lines === true,
  );
  return previewOf(read, input, "docx");
}

/** The preview of a read file with its manifest; the ODT reader shares it. */
export function previewOf(
  read: DocxReadV4,
  input: {
    readonly bytes: Uint8Array;
    readonly documentId: string;
    readonly fileName: string | null;
    readonly importId?: string;
  },
  fileFormat: "docx" | "odt",
): DocxImportPreparedV4 {
  if (!read.ok) return read;
  const importId = input.importId ?? randomUUID();
  const recomputed = {
    rawSha256: sha256Hex(input.bytes),
    rawByteLength: input.bytes.length,
    contentSha256: sha256Hex(read.contentCanonical),
    traces: read.traces,
    omitted: read.omitted,
  };
  const draft = {
    manifestSchema: IMPORT_MANIFEST_SCHEMA_V2,
    importId,
    documentId: input.documentId,
    importKind: "file-upload",
    fileFormat,
    contentSchemaVersion: read.content.schemaVersion,
    ...recomputed,
  };
  // The contract's reader is the gate: a document id it refuses never gets a manifest.
  const manifestText = canonicalImportManifestV2(draft as ImportManifestV2);
  const parsed = parseImportManifestV2Text(manifestText);
  if (!parsed.ok) return { ok: false, code: "MANIFEST_INVALID" };
  const checked = checkImportManifestV2(parsed.manifest, recomputed);
  if (!checked.ok) return { ok: false, code: "MANIFEST_INVALID" };
  return {
    ok: true,
    preview: {
      importId,
      manifest: parsed.manifest,
      manifestText,
      manifestSha256: sha256Hex(manifestText),
      content: read.content,
      contentCanonical: read.contentCanonical,
      traces: read.traces,
      omitted: read.omitted,
      formattingOmitted: read.formattingOmitted,
      comments: read.comments,
      rawByteLength: input.bytes.length,
      fileName: input.fileName === null ? null : normalizeImportFileName(input.fileName),
      images: read.images,
    },
  };
}
