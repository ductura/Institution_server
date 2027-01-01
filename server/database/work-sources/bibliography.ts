// SRV-LIT-UVOZ: the HTTP area reaches the rules of server/domain/bibliography-import through the
// database area, as it does the rules of the source record (docs/server-map.md §2). Only
// re-exports: the rules have no I/O and the file stores nothing.
import { IMPORT_FORMATS, type ImportFormat } from "../../domain/index.ts";

export {
  EXPORT_FILE_NAMES as BIBLIOGRAPHY_FILE_NAMES,
  MAX_IMPORT_TEXT_LENGTH as BIBLIOGRAPHY_TEXT_LIMIT,
  parseBibliography as parseBibliographyFile,
  parseBibliographyEntries as parseBibliographyFileEntries,
  parseBibliographyRecords as parseBibliographyFileRecords,
  planImport as planBibliographyImport,
  serializeBibliography,
  withId as bibliographyRecordWithId,
  type EntryRejection as BibliographyRejection,
  type ImportFormat as BibliographyFormat,
} from "../../domain/index.ts";

/** Whether a value is one of the formats of a reference manager the server reads and writes. */
export const isBibliographyFormat = (value: unknown): value is ImportFormat =>
  typeof value === "string" && (IMPORT_FORMATS as readonly string[]).includes(value);
