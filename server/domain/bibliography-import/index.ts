// Public interface of server/domain/bibliography-import; other folders import only this file.
import { parseBibtex, toBibtex } from "./bibtex.ts";
import { parseCslJson, toCslJson } from "./csl.ts";
import { parseRis, toRis } from "./ris.ts";
import {
  MAX_IMPORT_TEXT_LENGTH,
  type ExportableSource,
  type ImportFormat,
  type ParsedFile,
} from "./types.ts";

export { NO_PLACE, NO_PUBLISHER, withId } from "./build.ts";
export { planImport, type ImportPlan } from "./plan.ts";
export {
  createDuplicateIndex,
  findDuplicate,
  type Duplicate,
  type KnownSource,
} from "./duplicates.ts";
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
  type RejectionReason,
  type SourceDraft,
} from "./types.ts";

/** Reads one file of a reference manager. `today` is a calendar date (YYYY-MM-DD). */
export function parseBibliography(format: ImportFormat, text: string, today: string): ParsedFile {
  switch (format) {
    case "bibtex":
      return parseBibtex(text, today);
    case "ris":
      return parseRis(text, today);
    case "csl-json":
      return parseCslJson(text, today);
  }
}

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

/**
 * The export: the file of `serializeBibliography`, or null when it would be longer than `limit`
 * (UTF-16 units; by default what an import takes), so no exported file is too big to import again.
 */
export function exportBibliography(
  format: ImportFormat,
  sources: readonly ExportableSource[],
  limit: number = MAX_IMPORT_TEXT_LENGTH,
): string | null {
  const text = serializeBibliography(format, sources);
  return text.length > limit ? null : text;
}

/** The file name the export suggests, by format. */
export const EXPORT_FILE_NAMES: Readonly<Record<ImportFormat, string>> = {
  bibtex: "literatura.bib",
  ris: "literatura.ris",
  "csl-json": "literatura.json",
};
