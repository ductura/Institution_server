export {
  addedDetails,
  kindWordOf,
  SOURCE_TYPES_WITHOUT_STYLE_RULE,
  type SourceKindWords,
} from "./added-types.ts";
export {
  deriveBibliography,
  formatCitation,
  type Bibliography,
  type BibliographyEntry,
} from "./bibliography.ts";
export {
  assignYearSuffixes,
  formatBibliographyEntry,
  formatCitationInText,
  formatInText,
  formatNumericCitation,
  groupedCitation,
  normalizePages,
  sortBibliography,
  type LocatorWords,
} from "./format.ts";
export type { CitationWords } from "./footnote-notes.ts";
export { formatIeeeBibliographyEntry } from "./ieee.ts";
export { formatNumberedBibliographyEntry } from "./numbered.ts";
export {
  hasCitations,
  uncitedSourceIds,
  printedReferences,
  type CitingDocument,
  type PrintedCitation,
  type LiteratureGroup,
  type PrintedReferences,
} from "./printed.ts";
export {
  isKnownPrintVersion,
  JUSTIFIED_SINCE,
  FACULTY_STYLE_SINCE,
  KNOWN_PRINT_VERSIONS,
  RECORDED_PRINT_VERSION,
} from "./print-version.ts";
export { PRINTED_STYLE_IDS, PRINTED_STYLES, type PrintedStyleId } from "./styles.ts";
export { CitationStyleError, parseCitationStyle, type CitationStyle } from "./style.ts";
export * from "./types.ts";

// A style comes from the record of an institution (src/domain/institution-config,
// M2.12-P02), never from a default here.
