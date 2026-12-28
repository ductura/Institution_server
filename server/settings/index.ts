// Public interface of server/settings; other areas import only this file.
export { SETTINGS_ROUTES } from "./routes.ts";
export { SETTINGS_SCHEMAS } from "./schemas.ts";
export type { SettingsService } from "./service.ts";
export {
  DEFAULT_METRICS_INTERVAL_MS,
  METRICS_INTERVAL_MAX_MS,
  METRICS_INTERVAL_MIN_MS,
  metricsIntervalMs,
  metricsIntervalProblems,
} from "./metrics-interval.ts";
export { originSegmentNotes, originSegmentNotesProblems } from "./origin-segment-notes.ts";
export {
  originTypedBound,
  originTypedBoundProblems,
  originTypedBoundUnsetLine,
  type OriginTypedBound,
} from "./origin-typed-bound.ts";
export {
  INSTITUTIONS_ERROR_CODES,
  institutionsProblems,
  loadInstitutions,
} from "./institutions.ts";
export type {
  InstitutionRecord,
  InstitutionsErrorCode,
  InstitutionsResult,
} from "./institutions.ts";
export {
  deploymentProblems,
  DEPLOYMENT_VARIABLE,
  isProductionHost,
  isStagingDeployment,
  PRODUCTION_DOMAIN,
  stagingDeploymentOrigin,
} from "./deployment.ts";
export {
  isLocalHost,
  isNonProductionBuild,
  isPublicHttpsAddress,
  nonProductionAddressProblems,
} from "./non-production.ts";
export { testModeProblems } from "./test-mode.ts";
export { kmsProblems, kmsSettings, type KmsSettings } from "./kms.ts";
export {
  ERROR_REPORT_VARIABLE,
  errorReportEnvironment,
  errorReportProblems,
  errorReportSettings,
  type ErrorReportEnvironment,
  type ErrorReportSettings,
} from "./error-report.ts";
export {
  ALARM_NOTICE_INTERVAL_VARIABLE,
  ALARM_NOTICE_RECIPIENTS_VARIABLE,
  alarmNoticeProblems,
  alarmNoticeSettings,
  DEFAULT_ALARM_NOTICE_INTERVAL_MINUTES,
  type AlarmNoticeSettings,
} from "./alarm-notice.ts";
