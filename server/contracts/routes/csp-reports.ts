import { defineRoute, error } from "../schema/index.ts";

import { MUTATION_GUARD } from "./shared.ts";

// SIG-OTPORNOST-SRV: the browser reports what the web's Content-Security-Policy
// blocked or would have blocked (Report-Only first). Two forms: the Reporting
// API (report-to, an array of reports) and the older report-uri (one object).
// The body is not a closed schema: browsers differ in its fields, so it is
// read leniently and only the directive and the disposition are kept, each
// from a closed list (server/http/csp-reports.ts). No address, sample or
// policy is ever stored. The browser sends these without a reliable Origin and
// they read no cookie, so only the body guards of MUTATION_GUARD apply
// (server/http/mutation-request.ts, CSP_REPORT_ROUTES).

/** The directives a report is kept under; any other is "other". */
export const CSP_REPORT_DIRECTIVES = [
  "base-uri",
  "connect-src",
  "default-src",
  "font-src",
  "form-action",
  "frame-ancestors",
  "frame-src",
  "img-src",
  "manifest-src",
  "media-src",
  "object-src",
  "require-trusted-types-for",
  "script-src",
  "script-src-attr",
  "script-src-elem",
  "style-src",
  "style-src-attr",
  "style-src-elem",
  "trusted-types",
  "worker-src",
] as const;

/** A Reporting API upload may carry several reports at once. */
export const CSP_REPORT_MAX_BODY_BYTES = 64 * 1024;

const CSP_BODY_GUARD = MUTATION_GUARD.filter(
  (spec) => !["origin_missing", "origin_mismatch", "cross_site"].includes(spec.code),
);

const CSP_SUMMARY =
  "Works without a login and without Origin, under the rate limit; reads no cookie and decides nothing. Any well-formed JSON body is 204: only the directive and the disposition of each violation are kept, each from a closed list, and only up to a cap of lines per minute; no address, sample or policy is ever stored.";

export const cspReportsPost = defineRoute({
  id: "csp.reports.post",
  method: "POST",
  path: "/api/v1/csp-reports",
  inventory: "app/api/csp-reports/route.ts",
  access: "anyone",
  summary: `The browser's Reporting API upload (report-to) of the web's Content-Security-Policy: an array of reports, of which those of type csp-violation count (SIG-OTPORNOST-SRV). ${CSP_SUMMARY}`,
  request: { contentType: "application/reports+json", maxBodyBytes: CSP_REPORT_MAX_BODY_BYTES },
  responses: [{ status: 204, description: "received" }],
  errors: [...CSP_BODY_GUARD, error(415, "unsupported_media_type"), error(400, "invalid_json")],
});

export const cspReportUriPost = defineRoute({
  id: "csp.report-uri.post",
  method: "POST",
  path: "/api/v1/csp-report-uri",
  inventory: "app/api/csp-report-uri/route.ts",
  access: "anyone",
  summary: `The older report-uri form of the same report, one object {"csp-report": {...}}, for browsers without the Reporting API (SIG-OTPORNOST-SRV). ${CSP_SUMMARY}`,
  request: { contentType: "application/csp-report", maxBodyBytes: CSP_REPORT_MAX_BODY_BYTES },
  responses: [{ status: 204, description: "received" }],
  errors: [...CSP_BODY_GUARD, error(415, "unsupported_media_type"), error(400, "invalid_json")],
});

export const cspReportRoutes = [cspReportsPost, cspReportUriPost] as const;
