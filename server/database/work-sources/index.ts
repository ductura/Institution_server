export {
  BIBLIOGRAPHY_FILE_NAMES,
  BIBLIOGRAPHY_TEXT_LIMIT,
  bibliographyRecordWithId,
  isBibliographyFormat,
  parseBibliographyFile,
  planBibliographyImport,
  serializeBibliography,
  type BibliographyFormat,
} from "./bibliography.ts";
export {
  compareWithCatalogue,
  type CatalogueRecord,
  type SourceDifference,
  type SourceExistence,
  type StoredSource,
} from "./existence.ts";
export {
  createWorkSources,
  isWorkSourceDoi,
  isWorkSourceIsbn,
  type WorkSource,
  type WorkSourceImport,
  type WorkSourceInput,
  type WorkSourceList,
  type WorkSourceRecordList,
  type WorkSourceRecordSave,
  type WorkSourceRecordV5,
  type WorkSourceRemove,
  type WorkSourceRequirement,
  type WorkSourceSave,
  type WorkSources,
} from "./work-sources.ts";
