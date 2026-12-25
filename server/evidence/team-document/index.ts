// NF-S-TIM-DOK-SRV-2: the record and the contribution of a team's shared document.
export {
  attributeChain,
  type ChainRevision,
  TEAM_DOCUMENT_NOTICE,
  teamDocumentRecord,
  type TeamDocumentChange,
  type TeamDocumentRecord,
  type TeamDocumentRow,
} from "./team-document.ts";
export { teamDocumentParts, type TeamContributionInput } from "./contribution.ts";
// IP-6: the changes of the shared document after a revision, page by page.
export {
  boundedPayloadReads,
  MAX_TEAM_CHANGES,
  MAX_TEAM_CHANGES_BYTES,
  readTeamChangesPage,
  TEAM_CHANGES_READS_AT_ONCE,
  TEAM_CHANGES_READS_WAITING,
  type TeamChange,
  type TeamChangesPage,
  type TeamChangesResult,
  type TeamChangesUnavailableReason,
} from "./changes-page.ts";
