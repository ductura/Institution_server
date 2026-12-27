import { createHash } from "node:crypto";

import { parseImportManifestV2Text } from "../../contracts/index.ts";
import {
  canonicalizeJcs,
  MAX_DOCUMENT_SNAPSHOT_BYTES,
  MAX_EVIDENCE_SEGMENT_BYTES,
  isRichSchemaVersion,
  validateRichDocument,
  verifyVersionedDocumentSnapshot,
  type RichDocument,
} from "../../domain/index.ts";

import type { DocxImportPreviewV4 } from "./prepare-v4.ts";

type DocxV4AppendInput = {
  readonly documentId: string;
  readonly importId: string;
  readonly manifestSha256: string;
  readonly base: { readonly contentCanonical: string; readonly sha256: string };
  readonly artifact: Pick<DocxImportPreviewV4, "contentCanonical" | "manifestText">;
};

type DocxV4AppendResult =
  | {
      readonly ok: true;
      readonly document: RichDocument;
      readonly finalDocumentCanonical: string;
      readonly initialDocumentHash: string;
      readonly importedContentHash: string;
      readonly finalDocumentHash: string;
    }
  | {
      readonly ok: false;
      readonly reason:
        "invalid_base" | "base_mismatch" | "invalid_artifact" | "node_id_collision" | "too_large";
    };

const sha256Hex = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");

/**
 * Assemble a snapshot from a prepared DOCX (always v4) and the exact pinned
 * base, a work of v4 or of v5 (ED-OGL-POPISI-SRV-2); the snapshot keeps the
 * base's version, as a v4 fragment is valid v5 (document-schema-v5.md §12).
 * The caller authenticates the pins and uses the initial hash and revision in
 * the commit transaction. This helper does not read or write a work.
 */
export async function appendDocxV4(input: DocxV4AppendInput): Promise<DocxV4AppendResult> {
  const { base, artifact, documentId, importId, manifestSha256 } = input;
  if (
    Buffer.byteLength(base.contentCanonical, "utf8") > MAX_DOCUMENT_SNAPSHOT_BYTES ||
    Buffer.byteLength(artifact.contentCanonical, "utf8") > MAX_EVIDENCE_SEGMENT_BYTES
  ) {
    return { ok: false, reason: "too_large" };
  }
  const parsed = parseImportManifestV2Text(artifact.manifestText);
  if (
    !parsed.ok ||
    parsed.manifest.documentId !== documentId ||
    parsed.manifest.importId !== importId ||
    parsed.manifest.fileFormat !== "docx" ||
    parsed.manifest.importKind !== "file-upload" ||
    // A preview with lists is v5 and is not appended here (ED-POB-120-SRV).
    parsed.manifest.contentSchemaVersion !== 4 ||
    sha256Hex(artifact.manifestText) !== manifestSha256
  ) {
    return { ok: false, reason: "invalid_artifact" };
  }

  const current = await verifyVersionedDocumentSnapshot(Buffer.from(base.contentCanonical, "utf8"));
  if (
    !current.ok ||
    current.text !== base.contentCanonical ||
    !isRichSchemaVersion(current.document.schemaVersion)
  ) {
    return { ok: false, reason: "invalid_base" };
  }
  if (current.sha256 !== base.sha256) return { ok: false, reason: "base_mismatch" };

  const imported = await verifyVersionedDocumentSnapshot(
    Buffer.from(artifact.contentCanonical, "utf8"),
  );
  if (
    !imported.ok ||
    imported.text !== artifact.contentCanonical ||
    imported.sha256 !== parsed.manifest.contentSha256 ||
    imported.document.schemaVersion !== 4 ||
    imported.document.sources.length !== 0 ||
    imported.document.cover !== undefined
  ) {
    return { ok: false, reason: "invalid_artifact" };
  }

  // The document validator also checks case-insensitive collisions in boxes
  // and at the top level. Never rename an ID in a verified import. The work's
  // own version reads the result: a v5 work stays v5, never cut to v4.
  const combined = validateRichDocument(
    {
      ...current.document,
      nodes: [...current.document.nodes, ...imported.document.nodes],
    },
    current.document.schemaVersion,
  );
  if (!combined.ok) {
    return {
      ok: false,
      reason: combined.errors.some(({ code }) => code === "NODE_ID_DUPLICATE")
        ? "node_id_collision"
        : "invalid_artifact",
    };
  }
  const finalDocumentCanonical = canonicalizeJcs(combined.doc);
  if (Buffer.byteLength(finalDocumentCanonical, "utf8") > MAX_DOCUMENT_SNAPSHOT_BYTES) {
    return { ok: false, reason: "too_large" };
  }
  return {
    ok: true,
    document: combined.doc,
    finalDocumentCanonical,
    initialDocumentHash: current.sha256,
    importedContentHash: imported.sha256,
    finalDocumentHash: sha256Hex(finalDocumentCanonical),
  };
}
