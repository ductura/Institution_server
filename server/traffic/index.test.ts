import { describe, expect, expectTypeOf, it } from "vitest";
import * as area from "./index.ts";
import type { TrafficService } from "./index.ts";

describe("server/traffic public interface", () => {
  it("exports the empty routes and schemas and the client IP, IP rules, rate limit steps and rate limit class the traffic recorder, the traffic tally, the traffic summary, the Cloudflare ranges refresh, the Cloudflare operator guard, the operator IP and the edge IP signing and the limits per person", () => {
    expect(Object.keys(area).sort()).toEqual([
      "CLOUDFLARE_ENTRY",
      "CLOUDFLARE_IPS_URL",
      "CLOUDFLARE_OPERATOR_PROBLEM",
      "DEFAULT_RATE_LIMITS",
      "EDGE_IP_HEADERS",
      "FIXED_RATE_LIMITS",
      "MAX_ALLOWED_NETWORKS",
      "MAX_ALLOWED_NETWORKS_LENGTH",
      "MAX_DURATION_MS",
      "MAX_ENTRIES",
      "MAX_LIMIT",
      "MAX_WINDOW_MINUTES",
      "MIN_LIMIT",
      "NO_ALLOWED_NETWORKS",
      "NO_EDGE_IP_KEYS",
      "NO_TRUSTED_PROXIES",
      "RATE_LIMIT_CLASSES",
      "STATUS_CLOSED_EARLY",
      "TRAFFIC_METHODS",
      "TRAFFIC_ROUTES",
      "TRAFFIC_SCHEMAS",
      "TRAFFIC_SUMMARY_ERROR_CODES",
      "checkRateLimits",
      "classOf",
      "clientIpLayer",
      "clientIpOf",
      "cloudflareOperatorProblems",
      "createPersonLimits",
      "createRateLimiter",
      "createTrafficRecorder",
      "createTrafficSummary",
      "createTrafficTally",
      "edgeIpMessage",
      "isOpsPath",
      "limitsOf",
      "minSettingOf",
      "networkAllows",
      "operatorIpOf",
      "parseAllowedNetworks",
      "parseEdgeIpKeys",
      "parseTrustedProxies",
      "runCloudflareRefresh",
      "signEdgeIp",
    ]);
    expect(area.TRAFFIC_ROUTES).toEqual([]);
    expect(area.TRAFFIC_SCHEMAS).toEqual({});
  });

  it("has a service type without members", () => {
    expectTypeOf<keyof TrafficService>().toEqualTypeOf<string>();
    expectTypeOf<TrafficService[string]>().toEqualTypeOf<never>();
  });
});
