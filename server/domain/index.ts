export type { AppError, Result } from "./result.ts";
export * from "./json/index.ts";
export * from "./document/index.ts";
export * from "./collaboration/index.ts";
// SRV-ED42-PRIJEDLOZI: a teacher's suggestion applied to the live state on the student's acceptance.
export {
  appliedRange,
  applySuggestion,
  isSuggestionAnchorAt,
  type AppliedRange,
  type Suggestion,
  type SuggestionChange,
} from "./collaboration/suggestions/index.ts";
export * from "./forensics/index.ts";
// PQ-POTPISI: hybrid Ed25519 + ML-DSA-65 signatures and RFC 4998 evidence records.
export * from "./pq/index.ts";
export * from "./evidence/index.ts";
export * from "./settings/index.ts";
// SRV-LEKTA-VEZA: the Lekta rule packages and what format-rules takes from them.
export * from "./lekta/index.ts";
export * from "./jobs/index.ts";
export * from "./assignment/index.ts";
export * from "./profile/index.ts";
export * from "./sync/index.ts";
export * from "./support/index.ts";
export * from "./text/index.ts";
export * from "./assistant/index.ts";
export * from "./declaration/index.ts";
export * from "./export-snapshot/index.ts";
export * from "./provenance-share/index.ts";
// SRV-V19-DNEVNIK-RUTE: the digest and the input checks of the practice journal.
export * from "./practice-journal/index.ts";
export * from "./research-attachments/index.ts";
export * from "./submission-contents/index.ts";
// PRILOG-CRTEZ-VERZIJE-SRV: the file types and bounds of a work's drawings.
export * from "./work-drawings/index.ts";
// SRV-V19-GRUPA-RUTE: order of team members and assembly of the contribution.
export * from "./work-team/index.ts";
// SRV-LEKTA-REFERENCA: the verdict on whether a reference exists in a public catalogue.
export * from "./sources/index.ts";
// SRV-PDF-CITAC: the rules of an annotation on the PDF of a source.
export * from "./source-annotations/index.ts";
// SRV-LIT-UVOZ: import and export of a work's literature (BibTeX, RIS, CSL JSON), duplicates.
export * from "./bibliography-import/index.ts";
// SRV-V19-RECENZIJA-RUTE: the anonymous answers of the peer review.
export * from "./peer-review/index.ts";
// SRV-1230: the deterministic match with an answer of the assistant.
export * from "./assistant-match/index.ts";
// ED-NOV-05-SRV: the places where a work repeats an earlier work of the same student.
export * from "./own-reuse/index.ts";
// SLICNOST-KATEGORIJE-SRV: the categories of a match in a similarity report.
export * from "./similarity-categories/index.ts";
export * from "./calendar/index.ts";
export * from "./retention/index.ts";
// NF-O-ALARMI-SRV: the alarms of the system and the rules of the operator's board.
export * from "./ops/index.ts";
// SRV-GDOCS: the pure rules of the export to Google Docs.
export * from "./gdocs/index.ts";
export { zagrebWall, type ZagrebWall } from "./time/index.ts";
// SRV-V18-UPITNIK-BAZA: the definition, the answers and the export of a questionnaire.
export * from "./questionnaire/index.ts";
// SRV-V18-KODIRANJE-BAZA: the material, the anchors, the codebook and the export of qualitative coding.
export * from "./qualitative-coding/index.ts";
// SRV-V13-UGOVOR-SLAJD: the canonical document of a slides work (docs/contracts/slides-v1.md).
export * from "./slides/index.ts";
// SRV-V15-IZVRSITELJ: the statistical analysis of val 15 (stateless, deterministic).
export * from "./analysis/index.ts";
// SRV-1308: the student data export lists the access log by day, as the student reads it.
export { accessLogDaysOf, type AccessLogDay } from "./privacy/index.ts";
// Both document and evidence name a `SourceId` (Ductus keeps them in separate
// folders): the document's is the source of a citation, the evidence one the
// source of an evidence basis. The explicit exports settle which is which.
export type { SourceId } from "./document/index.ts";
export type { SourceId as EvidenceSourceId } from "./evidence/index.ts";
// SRV-V14-SHEET-CSV: the spreadsheet document and its formula computer, for the CSV export.
export {
  computeSheet,
  formatCellRef,
  parseCellRef,
  roundResult,
  validateSheetDocument,
  type ComputedCell,
  type Sheet,
  type SheetDocument,
} from "./sheet/index.ts";
// SRV-V14-SHEET-XLSX: what the .xlsx export reads beyond the CSV export: the column letter, the digest and the parser.
export { columnLabel } from "./sheet/index.ts";
export { parseFormula, type FormulaNode } from "./sheet/formula/index.ts";
// SRV-V14-SHEET-EVIDENCE: the steps of a spreadsheet work and its snapshot bytes, for the evidence branch.
export {
  MAX_SHEET_SNAPSHOT_BYTES,
  SHEET_REVISION_ZERO_SHA256,
  SHEET_STEP_FORMAT_V1,
  applySheetSteps,
  parseSheetSteps,
  sheetDigest,
  sheetJcsBytes,
  sheetRevisionZeroDocument,
  type SheetStep,
} from "./sheet/index.ts";
// SRV-33B-POTROSACI: the process summary projections, for their tests outside the domain.
export { pasteAndDeletionCounts, projectProcessSummary } from "./projection/index.ts";
// SRV-MENTOR-OPTEREC: the shape of the mentor workload for an administrator.
export * from "./mentor-workload/index.ts";
// SRV-TEMPO-PISANJA: the scope and deadline as words a day, and the words by day from saved versions.
export * from "./task-plan/index.ts";
export * from "./writing-pace/index.ts";
// SRV-PUSH: Web Push (switch, subscription check, RFC 8291 encryption, RFC 8292 VAPID, outcomes).
export * from "./push/index.ts";
// FAK-1-SRV: the faculty behind an AAI@EduHr home organisation.
export * from "./faculty-directory/index.ts";
// FAK-3-SRV: the Lekta profile a faculty has for a kind of work.
export * from "./faculty-profiles/index.ts";

// DAN-1678: what the exports print for the citations of a work, in every style of a faculty.
export {
  SOURCE_TYPES_WITHOUT_STYLE_RULE,
  addedDetails,
  hasCitations,
  kindWordOf,
  uncitedSourceIds,
  isKnownPrintVersion,
  JUSTIFIED_SINCE,
  FACULTY_STYLE_SINCE,
  KNOWN_PRINT_VERSIONS,
  PRINTED_STYLE_IDS,
  RECORDED_PRINT_VERSION,
  printedReferences,
  type CitationWords,
  type CitingDocument,
  type PrintedCitation,
  type PrintedReferences,
  type PrintedStyleId,
} from "./citation/index.ts";
// OC-9 and OC-45: the sum of a teacher's points and the deduction of a late submission.
export {
  latePercent,
  pointsAfter,
  sumPoints,
  type LateDeduction,
  type PointsCriterion,
  type PointsSum,
} from "./points-rule/index.ts";
export { EVIDENCE_READ_AHEAD, orderedReads } from "./ordered-reads.ts";
