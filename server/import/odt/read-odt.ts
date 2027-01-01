// Reads a received ODT into a Ductura document v2 and its traces (F4-PM2-R18
// step 3; ADR docs/adr/import-manifest-v2.md §2, §2a and §4 t. 3). One pure
// function over the bytes, the same shape as readDocx and the same read limits
// (B-8 input, ZIP entries, inflated sizes and ratio, XML depth and
// attributes): the ZIP and XML readers are the DOCX ones, so paths with ".."
// or a leading "/", a DTD or an entity declaration and a zip bomb are refused
// the same way. The order is fixed: size, format (mimetype first and exact),
// ZIP container, package (META-INF/manifest.xml), content.xml, the document,
// then the content bound of a segment (L2). meta.xml, styles.xml and
// settings.xml are never read: no author, date or title enters the result.
// An encrypted ODT and active content (Basic and script parts, office:scripts,
// event listeners, embedded objects) refuse the whole import with the codes
// the contract already has (ADR "Otvoreno za review" t. 5); nothing from the
// file is run, opened or fetched.
import {
  type CanonicalDocumentV2,
  canonicalizeJcs,
  MAX_EVIDENCE_SEGMENT_BYTES,
  TextOutOfBounds,
  validateVersionedDocument,
} from "../../domain/index.ts";
import type {
  ImportReadLimitsV1,
  ImportReadRejectCode,
  ImportTraceV1,
} from "../../contracts/index.ts";

import { ContentTooLarge, convertContent } from "./convert.ts";
import { openOdt, refuse } from "./package.ts";

export type OdtRead =
  | {
      readonly ok: true;
      readonly content: CanonicalDocumentV2;
      /** JCS of the content: the text whose SHA-256 is `contentSha256`. */
      readonly contentCanonical: string;
      readonly traces: ImportTraceV1[];
    }
  | { readonly ok: false; readonly code: ImportReadRejectCode };

export function readOdt(
  bytes: Uint8Array,
  limits: ImportReadLimitsV1,
  uuid?: () => string,
): OdtRead {
  const pkg = openOdt(bytes, limits);
  if (!pkg.ok) return pkg;

  let converted;
  try {
    converted = convertContent(pkg.content, uuid);
  } catch (thrown) {
    if (thrown instanceof ContentTooLarge || thrown instanceof TextOutOfBounds)
      return refuse("CONTENT_TOO_LARGE");
    throw thrown;
  }
  if (converted === null) return refuse("PACKAGE_INVALID");
  const content: CanonicalDocumentV2 = { schemaVersion: 2, nodes: converted.nodes, sources: [] };
  // The converter only builds what document v2 takes; a refusal here is a bug, read as a broken package.
  if (!validateVersionedDocument(content).ok) return refuse("PACKAGE_INVALID");
  const contentCanonical = canonicalizeJcs(content);
  // L2: too much text for one segment is refused, never cut.
  if (Buffer.byteLength(contentCanonical, "utf8") > MAX_EVIDENCE_SEGMENT_BYTES) {
    return refuse("CONTENT_TOO_LARGE");
  }
  return { ok: true, content, contentCanonical, traces: converted.traces };
}
