// Public interface of server/domain/research-attachments; other folders import only this file.
export {
  type CitationLanguage,
  type ResearchAttachmentCitation,
  researchAttachmentCitation,
} from "./citation.ts";
export {
  checkResearchAttachmentDescription,
  DESCRIPTION_LIMITS,
  type ResearchAttachmentDescription,
} from "./description.ts";
export {
  bytesMatchMediaType,
  isResearchAttachmentFileName,
  isResearchAttachmentKind,
  isResearchAttachmentMediaType,
  isUtf8,
  mediaTypeOfFileName,
  RESEARCH_ATTACHMENT_KINDS,
  RESEARCH_ATTACHMENT_MAX_BYTES,
  RESEARCH_ATTACHMENT_MAX_FILES,
  RESEARCH_ATTACHMENT_MAX_TOTAL_BYTES,
  RESEARCH_ATTACHMENT_MEDIA_TYPES,
  type ResearchAttachmentKind,
  type ResearchAttachmentMediaType,
  startsWith,
} from "./file-type.ts";
export {
  type PackagedResearchAttachment,
  RESEARCH_ATTACHMENT_MANIFEST_FORMAT,
  researchAttachmentManifestSha256,
} from "./package-manifest.ts";
