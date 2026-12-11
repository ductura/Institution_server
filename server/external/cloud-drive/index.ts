// Public interface of the cloud-drive port (F4-PM2-R21-SRV, M8.11; D-198 t. 1):
// the saved versions of one picked file in OneDrive, SharePoint and Google
// Drive. Other areas import from here only; http composes it with the real
// fetch, tests with a fake provider.
export {
  APPROVED_PROVIDERS,
  CLOUD_DRIVE_VARIABLES,
  cloudDriveConfigOf,
  cloudDriveProblems,
  DEFAULT_MICROSOFT_TENANT,
  type CloudClient,
  type CloudDriveConfig,
  type CloudProvider,
  type MicrosoftClient,
} from "./config.ts";
export {
  createCloudDrive,
  DOCX_TYPE,
  fileRefParts,
  GOOGLE_DOCUMENT_TYPE,
  GOOGLE_SCOPE,
  MAX_CLOUD_VERSIONS,
  MICROSOFT_SCOPE,
  scopeWithin,
  wholeMinuteOf,
  type CloudDrive,
  type CloudDriveFetch,
  type CloudRefusal,
  type CloudResult,
  type CloudVersion,
} from "./drive.ts";
export {
  IMPORT_SOURCES,
  IMPORT_SOURCES_FILE,
  IMPORT_SOURCES_FORMAT,
  IMPORT_SOURCES_MAX_BYTES,
  institutionImportSourcesOf,
  parseImportSources,
  readInstitutionImportSources,
  type InstitutionImportSources,
} from "./institution-sources.ts";
