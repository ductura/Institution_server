// Public interface of server/domain/bibliography-import; other folders import only this file.
import { toBibtex } from "./bibtex.ts";
import { toCslJson } from "./csl.ts";
import { toRis } from "./ris.ts";
import type { ExportableSource, ImportFormat } from "./types.ts";

export { NO_PLACE, NO_PUBLISHER, withId } from "./build.ts";
export { judgeCandidate, planImport, type CandidateVerdict, type ImportPlan } from "./plan.ts";
export {
  createDuplicateIndex,
  findDuplicate,
  type Duplicate,
  type KnownSource,
} from "./duplicates.ts";
export { parseBibliography, parseBibliographyEntries, parseBibliographyRecords } from "./read.ts";
export { normalizeDoi, normalizeIsbn, titleKey } from "./text.ts";
export {
  IMPORT_FORMATS,
  MAX_IMPORT_ENTRIES,
  MAX_IMPORT_TEXT_LENGTH,
  type EntryExtras,
  type EntryRejection,
  type ExportableSource,
  type ImportFormat,
  type ImportedEntry,
  type ParsedFile,
  type ParsedRecords,
  type RejectionReason,
  type SourceDraft,
  type SourceRecordDraft,
} from "./types.ts";

/** Writes the sources of a work as one file of the format. */
export function serializeBibliography(
  format: ImportFormat,
  sources: readonly ExportableSource[],
): string {
  switch (format) {
    case "bibtex":
      return toBibtex(sources);
    case "ris":
      return toRis(sources);
    case "csl-json":
      return toCslJson(sources);
  }
}

/** The file name the export suggests, by format. */
export const EXPORT_FILE_NAMES: Readonly<Record<ImportFormat, string>> = {
  bibtex: "literatura.bib",
  ris: "literatura.ris",
  "csl-json": "literatura.json",
};
