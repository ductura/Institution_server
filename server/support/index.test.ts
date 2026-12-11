// DAN-851-2c2: the public interface of server/support (docs/server-map.md).
import { describe, expect, it } from "vitest";
import * as area from "./index.ts";

describe("server/support public interface", () => {
  it("exports the service factory, its errors and the retention job", () => {
    expect(Object.keys(area).sort()).toEqual([
      "PROBLEM_REPORT_INVALID_BODY",
      "PROBLEM_REPORT_INVALID_JSON",
      "PROBLEM_REPORT_RETENTION_DAYS",
      "PURGE_PROBLEM_REPORTS_EVERY_MS",
      "PURGE_PROBLEM_REPORTS_JOB",
      "SUPPORT_ERRORS",
      "createSupportService",
      "problemReportsCut",
      "purgeProblemReportsJob",
      "registerPurgeProblemReports",
    ]);
  });
});
