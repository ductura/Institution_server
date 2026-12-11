import { describe, expect, expectTypeOf, it } from "vitest";
import * as area from "./index.ts";
import type { MetricsService } from "./index.ts";

describe("server/metrics public interface", () => {
  it("exports the empty routes and schemas and the external call pattern (S-1E-c) the collector, the metric_sample writer and the connection source (S-1K.4-b) and the host sampler (SRV-INFRA-METRIKE) and the institution usage (NF-O-POTROSNJA-SRV)", () => {
    expect(Object.keys(area).sort()).toEqual([
      "EXTERNAL_CALL_OUTCOMES",
      "EXTERNAL_SERVICES",
      "HOST_FILES",
      "METRICS_ROUTES",
      "METRICS_SCHEMAS",
      "METRICS_SKIP_REASONS",
      "METRICS_WRITE_DEADLINE_MS",
      "METRIC_SAMPLE_INSERT",
      "USAGE_MAX_PROVIDERS",
      "USAGE_SEAT_ROLES",
      "busyPercent",
      "createConnectionSource",
      "createExternalCaller",
      "createHostSampler",
      "createMetricSampleWriter",
      "createMetricsCollector",
      "parseByteCount",
      "parseCores",
      "parseCpuMax",
      "parseCpuTicks",
      "parseKilobytes",
      "parseLoad",
      "parseUptime",
      "readHost",
      "readHostFile",
      "toInstitutionUsage",
      "usageMonthStart",
    ]);
    expect(area.METRICS_ROUTES).toEqual([]);
    expect(area.METRICS_SCHEMAS).toEqual({});
  });

  it("has a service type without members", () => {
    expectTypeOf<keyof MetricsService>().toEqualTypeOf<string>();
    expectTypeOf<MetricsService[string]>().toEqualTypeOf<never>();
  });
});
