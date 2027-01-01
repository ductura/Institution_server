export {
  createResearchAttachments,
  readSubmittedAttachments,
  type ResearchAttachment,
  type ResearchAttachmentAdd,
  type ResearchAttachmentDescribe,
  type ResearchAttachmentInput,
  type ResearchAttachmentList,
  type ResearchAttachmentRead,
  type ResearchAttachmentRecord,
  type ResearchAttachments,
  type ResearchPackage,
  type ResearchPackageItem,
} from "./research-attachments.ts";
// The domain rules the HTTP edge applies before the port (http may not import domain,
// docs/server-map.md §2): the file type from the name and the bytes, the description,
// the reference and the digest of the package manifest.
export {
  bytesMatchMediaType,
  checkResearchAttachmentDescription,
  isResearchAttachmentKind,
  mediaTypeOfFileName,
  RESEARCH_ATTACHMENT_MAX_BYTES,
  researchAttachmentCitation,
  researchAttachmentManifestSha256,
  type ResearchAttachmentDescription,
  type ResearchAttachmentKind,
} from "../../domain/index.ts";
