// Public interface of server/support; other areas import only this file.
export {
  createSupportService,
  PROBLEM_REPORT_INVALID_BODY,
  PROBLEM_REPORT_INVALID_JSON,
  SUPPORT_ERRORS,
  type SupportService,
} from "./service.ts";
export {
  PROBLEM_REPORT_RETENTION_DAYS,
  problemReportsCut,
  PURGE_PROBLEM_REPORTS_EVERY_MS,
  PURGE_PROBLEM_REPORTS_JOB,
  purgeProblemReportsJob,
  registerPurgeProblemReports,
  type ProblemReportsPort,
  type PurgeProblemReportsJob,
} from "./purge-problem-reports.ts";
