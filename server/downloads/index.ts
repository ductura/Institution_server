// Public interface of server/downloads; other areas import only this file.
export { DOWNLOADS_ROUTES } from "./routes.ts";
export { DOWNLOADS_SCHEMAS } from "./schemas.ts";
export { renderReceiptPdf } from "./receipt-pdf/index.ts";
// SRV-1531: the PDF of the interview preparation of a work (N-14).
export {
  renderInterviewPdf,
  type InterviewPdfInput,
  type InterviewPdfLabels,
} from "./interview-pdf/index.ts";
// SRV-1512: the display-equality test (server/tests) renders a DOCX from an export snapshot.
export {
  A4_PAGE,
  buildExportModel,
  renderDocx,
  renderOdt,
  renderSheetCsv,
  renderSheetCsvOfText,
  renderSheetXlsx,
  XLSX_TYPE,
  renderWorkDocx,
  hasListedSources,
  highlightsOf,
  placeComments,
  styledCitations,
  uncitedOf,
  printOptionsOf,
  PRINT_PAGES_PATTERN,
  type PdfPrintQuery,
  type UncitedSources,
  renderWorkDocxWithImages,
  type WorkImageLoader,
  renderWorkOdt,
  abbreviationList,
  type Abbreviation,
  captionLists,
  captionListsOf,
  type CaptionListKind,
  renderWorkText,
  ODT_TYPE,
  pageSetupOf,
  pageShapeOf,
  texToOmml,
  type ExportLabels,
  type PrintedFacts,
  type SheetCsv,
} from "./export/index.ts";
// SRV-1902: the ZIP of all submissions of an assignment uses the same deterministic writer.
export { writeZip, type ZipEntry } from "./export/index.ts";
// NF-PORTFELJ: the files of the process portfolio, for the route that zips them (http may not import domain).
export {
  buildProcessPortfolioFiles,
  PROCESS_PORTFOLIO_FILENAME,
  PROCESS_PORTFOLIO_FILES,
  verifyProcessPortfolio,
  type PortfolioEntry,
  type PortfolioLabels,
} from "../domain/index.ts";
// OC-83: the files of the record of a published grade, for the route that zips them.
export {
  buildGradeRecordFiles,
  GRADE_RECORD_FILENAME,
  verifyGradeRecord,
  type GradeRecordLabels,
} from "../domain/index.ts";
// SRV-V13-RUTA-IZVOZ: the dev fake server writes the .pptx without the converter.
export { renderSlidesPptx, type ExportImageFile } from "./export/index.ts";
export {
  createSnapshotPdf,
  freezePdfSource,
  localPdfConverter,
  localSlidesPdfConverter,
  PPTX_TYPE,
  renderSlidesExport,
  slidesBodyKind,
  type ConvertDocx,
  type ConvertPptx,
  type SlidesBodyKind,
  type SlidesExport,
  type SlidesExportFormat,
  type SlidesExportInput,
} from "./export/pdf/index.ts";
export {
  createMerlinRosterReader,
  merlinRosterCsv,
  type MerlinLabels,
  type MerlinRosterDeps,
  type MerlinRosterRead,
  type MerlinRosterReader,
  type MerlinRosterRow,
} from "./merlin/roster/index.ts";
export {
  buildMerlinPackageZip,
  createMerlinPackageService,
  MERLIN_PACKAGE_CSV,
  MERLIN_PACKAGE_FINGERPRINTS,
  type MerlinPackageAsk,
  type MerlinPackageService,
  type MerlinPackageServiceDeps,
} from "./merlin/packages/index.ts";
export {
  createDownloadsService,
  DOWNLOADS_ERRORS,
  DOWNLOADS_RELEASES_INVALID,
  DOWNLOADS_RELEASES_ORDER,
  DOWNLOADS_RELEASES_UNREADABLE,
  type DownloadsManifest,
  type DownloadsPackage,
  type DownloadsService,
} from "./service.ts";
// SRV-1312: the portable record of a submission and its offline check (scripts/evidence-verify).
export {
  buildPortableRecord,
  PENDING_DAILY_ROOT,
  PORTABLE_RECORD_FILENAME,
  PORTABLE_RECORD_FILES,
  verifyPortableRecord,
  type DailyRootCheck,
  type PortableDailyRootSource,
  type PortableListSigner,
  type PortableRecordBuild,
  type PortableRecordProblem,
  type PortableRecordSource,
  type PortableRecordVerification,
} from "./portable-record/index.ts";
// SRV-1807: the 24 hour link to the export package and to the confirmation for the registrar.
export {
  buildSubmissionPackage,
  checkPackageLink,
  issuePackageLink,
  PACKAGE_KINDS,
  PACKAGE_LINK_TTL_MS,
  REFERADA_CONFIRMATION_FILENAME,
  type PackageKind,
  type PackageLink,
  type PackageLinkCheck,
  type SubmissionPackageBuild,
} from "./submission-package/index.ts";
// SRV-1308, PRAVO-IZVOZ-STUDENT: the student data export package, its job and
// the worker that runs it (the worker composition in server/http builds it);
// NF-S-IZVOZ-SVE-SRV: the pass of a person's own exports of all their works.
export {
  buildStudentDataExportPackage,
  createStudentDataExportJobWorker,
  runOwnStudentDataExportPass,
  runStudentDataExportPass,
  studentDataExportTokenHash,
  STUDENT_DATA_EXPORT_FILENAME,
  STUDENT_DATA_EXPORT_FORMAT,
  STUDENT_DATA_EXPORT_NOT_CONFIGURED_EVENT,
  STUDENT_DATA_EXPORT_PACKAGE_TTL_MS,
  STUDENT_DATA_EXPORT_PASS_EVENT,
  type PackageContents,
  type StudentDataExportJobPort,
  type StudentDataExportLabels,
  type StudentDataExportLink,
  type StudentDataExportWorker,
  type StudentDataExportWorkerPass,
  type StudentDataExportWorkerStorage,
} from "./student-data-export/index.ts";
export { attachmentOf, exportFileName, type FileNameFacts } from "./export/index.ts";
