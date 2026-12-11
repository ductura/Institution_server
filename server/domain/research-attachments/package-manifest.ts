// The manifest of the research attachments that go with a submission
// (SRV-PRILOZI-ISTR): which files, by their SHA-256, and with which
// description, as the database holds them fixed while the submission
// request is live (institution.research_attachment_package, migration 20261222230000).
// Its digest is the SHA-256 (lower-case hex) of the UTF-8 bytes of the JCS
// (RFC 8785) of the object
//   {format, submittedAt, attachments: [{attachmentId, authors, byteSize,
//    fileName, kind, license, mediaType, sha256, title, version,
//    versionLabel, year}]}
// in the order of the files (oldest first). The same package always gives the
// same digest, so the student, the mentor and a later export can tell they
// name the same files. Nothing here ranks or measures the student.
import { createHash } from "node:crypto";

import { canonicalizeJcs } from "../forensics/index.ts";

import type { ResearchAttachmentKind, ResearchAttachmentMediaType } from "./file-type.ts";

export const RESEARCH_ATTACHMENT_MANIFEST_FORMAT = "ductura-research-attachments-v1";

export type PackagedResearchAttachment = {
  readonly attachmentId: string;
  readonly kind: ResearchAttachmentKind;
  readonly fileName: string;
  readonly mediaType: ResearchAttachmentMediaType;
  readonly byteSize: number;
  readonly sha256: string;
  readonly version: number;
  readonly title: string;
  readonly authors: readonly string[];
  readonly year: number | null;
  readonly versionLabel: string | null;
  readonly license: string | null;
};

/** The digest of the package of a submission requested at `submittedAt` (ISO 8601, UTC). */
export function researchAttachmentManifestSha256(
  submittedAt: string,
  attachments: readonly PackagedResearchAttachment[],
): string {
  const manifest = {
    format: RESEARCH_ATTACHMENT_MANIFEST_FORMAT,
    submittedAt,
    attachments: attachments.map((item) => ({
      attachmentId: item.attachmentId,
      authors: [...item.authors],
      byteSize: item.byteSize,
      fileName: item.fileName,
      kind: item.kind,
      license: item.license,
      mediaType: item.mediaType,
      sha256: item.sha256,
      title: item.title,
      version: item.version,
      versionLabel: item.versionLabel,
      year: item.year,
    })),
  };
  return createHash("sha256").update(canonicalizeJcs(manifest), "utf8").digest("hex");
}
