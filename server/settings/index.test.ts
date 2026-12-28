import { describe, expect, expectTypeOf, it } from "vitest";
import * as area from "./index.ts";
import type { SettingsService } from "./index.ts";

describe("server/settings public interface", () => {
  it("exports the empty routes and schemas, the metrics interval, the institutions check, the test mode check and the deployment check", () => {
    expect(Object.keys(area).sort()).toEqual([
      "ALARM_NOTICE_INTERVAL_VARIABLE",
      "ALARM_NOTICE_RECIPIENTS_VARIABLE",
      "DEFAULT_ALARM_NOTICE_INTERVAL_MINUTES",
      "DEFAULT_METRICS_INTERVAL_MS",
      "DEPLOYMENT_VARIABLE",
      "ERROR_REPORT_VARIABLE",
      "INSTITUTIONS_ERROR_CODES",
      "METRICS_INTERVAL_MAX_MS",
      "METRICS_INTERVAL_MIN_MS",
      "PRODUCTION_DOMAIN",
      "SETTINGS_ROUTES",
      "SETTINGS_SCHEMAS",
      "alarmNoticeProblems",
      "alarmNoticeSettings",
      "deploymentProblems",
      "errorReportEnvironment",
      "errorReportProblems",
      "errorReportSettings",
      "institutionsProblems",
      "isLocalHost",
      "isNonProductionBuild",
      "isProductionHost",
      "isPublicHttpsAddress",
      "isStagingDeployment",
      "kmsProblems",
      "kmsSettings",
      "loadInstitutions",
      "metricsIntervalMs",
      "metricsIntervalProblems",
      "nonProductionAddressProblems",
      "originSegmentNotes",
      "originSegmentNotesProblems",
      "originTypedBound",
      "originTypedBoundProblems",
      "originTypedBoundUnsetLine",
      "stagingDeploymentOrigin",
      "testModeProblems",
    ]);
    expect(area.SETTINGS_ROUTES).toEqual([]);
    expect(area.SETTINGS_SCHEMAS).toEqual({});
  });

  it("has a service type without members", () => {
    expectTypeOf<keyof SettingsService>().toEqualTypeOf<string>();
    expectTypeOf<SettingsService[string]>().toEqualTypeOf<never>();
  });
});
