// Reads a received ODT into a Ductura document v5 with the forms the DOCX reader keeps (ED-POB-101-SRV,
// 114, 116, 117, 121): the package rules of the v2 reader, the body and the styles as a tree of
// WordprocessingML (to-docx-tree.ts), then the converter and the bounds of the DOCX reader.
// The comments are only counted: for ODT their text and author are never read (ADR
// docs/adr/import-manifest-v2.md §2a).
import { TextOutOfBounds } from "../../domain/index.ts";
import type { ImportReadLimitsV1 } from "../../contracts/index.ts";

import { convertDocumentV4, finishRead, NO_COMMENTS, type DocxReadV4 } from "../docx/index.ts";

import { ContentTooLarge } from "./convert.ts";
import { openOdt, refuse } from "./package.ts";
import { toDocxTree, type OdtTree } from "./to-docx-tree.ts";

export function readOdtV5(
  bytes: Uint8Array,
  limits: ImportReadLimitsV1,
  uuid?: () => string,
): DocxReadV4 {
  const pkg = openOdt(bytes, limits, true);
  if (!pkg.ok) return pkg;
  let tree: OdtTree | null;
  try {
    tree = toDocxTree(pkg.content, pkg.styles);
  } catch (thrown) {
    if (thrown instanceof ContentTooLarge || thrown instanceof TextOutOfBounds)
      return refuse("CONTENT_TOO_LARGE");
    throw thrown;
  }
  if (tree === null) return refuse("PACKAGE_INVALID");
  const { parts, traces } = tree;
  const read = finishRead(
    convertDocumentV4(parts, uuid, undefined, undefined, true, false, false, undefined, true),
    5,
    [],
  );
  return read.ok ? { ...read, traces, comments: NO_COMMENTS } : read;
}
