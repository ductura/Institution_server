import { describe, expect, expectTypeOf, it } from "vitest";
import * as area from "./index.ts";
import type { DownloadsManifest, DownloadsService } from "./index.ts";
import type { Result } from "../domain/index.ts";

describe("server/downloads public interface", () => {
  it("exports the empty routes and schemas, the manifest service and its errors, and the Merlin roster and package, the DOCX export, the student data export and the process portfolio files", () => {
    expect(Object.keys(area).sort()).toEqual([
      "A4_PAGE",
      "DOWNLOADS_ERRORS",
      "DOWNLOADS_RELEASES_INVALID",
      "DOWNLOADS_RELEASES_ORDER",
      "DOWNLOADS_RELEASES_UNREADABLE",
      "DOWNLOADS_ROUTES",
      "DOWNLOADS_SCHEMAS",
      "GRADE_RECORD_FILENAME",
      "MERLIN_PACKAGE_CSV",
      "MERLIN_PACKAGE_FINGERPRINTS",
      "ODT_TYPE",
      "PACKAGE_KINDS",
      "PACKAGE_LINK_TTL_MS",
      "PENDING_DAILY_ROOT",
      "PORTABLE_RECORD_FILENAME",
      "PORTABLE_RECORD_FILES",
      "PPTX_TYPE",
      "PROCESS_PORTFOLIO_FILENAME",
      "PROCESS_PORTFOLIO_FILES",
      "REFERADA_CONFIRMATION_FILENAME",
      "STUDENT_DATA_EXPORT_FILENAME",
      "STUDENT_DATA_EXPORT_FORMAT",
      "STUDENT_DATA_EXPORT_NOT_CONFIGURED_EVENT",
      "STUDENT_DATA_EXPORT_PACKAGE_TTL_MS",
      "STUDENT_DATA_EXPORT_PASS_EVENT",
      "XLSX_TYPE",
      "buildExportModel",
      "buildGradeRecordFiles",
      "buildMerlinPackageZip",
      "buildPortableRecord",
      "buildProcessPortfolioFiles",
      "buildStudentDataExportPackage",
      "buildSubmissionPackage",
      "checkPackageLink",
      "createDownloadsService",
      "createMerlinPackageService",
      "createMerlinRosterReader",
      "createSnapshotPdf",
      "createStudentDataExportJobWorker",
      "freezePdfSource",
      "hasListedSources",
      "highlightsOf",
      "issuePackageLink",
      "localPdfConverter",
      "localSlidesPdfConverter",
      "merlinRosterCsv",
      "pageSetupOf",
      "pageShapeOf",
      "renderDocx",
      "renderInterviewPdf",
      "renderOdt",
      "renderReceiptPdf",
      "renderSheetCsv",
      "renderSheetCsvOfText",
      "renderSheetXlsx",
      "renderSlidesExport",
      "renderSlidesPptx",
      "renderWorkDocx",
      "renderWorkDocxWithImages",
      "renderWorkOdt",
      "renderWorkText",
      "runOwnStudentDataExportPass",
      "runStudentDataExportPass",
      "slidesBodyKind",
      "studentDataExportTokenHash",
      "styledCitations",
      "texToOmml",
      "uncitedOf",
      "verifyGradeRecord",
      "verifyPortableRecord",
      "verifyProcessPortfolio",
      "writeZip",
    ]);
    expect(area.DOWNLOADS_ROUTES).toEqual([]);
    expect(area.DOWNLOADS_SCHEMAS).toEqual({});
  });

  it("has a service that answers the manifest as a result", () => {
    expectTypeOf<DownloadsService["manifest"]>().returns.toEqualTypeOf<Result<DownloadsManifest>>();
  });
});
