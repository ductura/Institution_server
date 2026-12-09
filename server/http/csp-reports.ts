// POST /api/v1/csp-reports and /api/v1/csp-report-uri (SIG-OTPORNOST-SRV): the
// browser reports what the web's Content-Security-Policy blocked or would have
// blocked (Report-Only first). The first takes the Reporting API
// (application/reports+json, an array), the second the older report-uri form
// (application/csp-report, one object). Both are read leniently, as browsers
// differ in the fields they send; only two closed codes are kept from each
// report: the directive and whether it was enforced. No address, sample, policy
// or anything else of the report reaches the log, as those may hold what a
// person typed. The routes read no cookie and decide nothing; the browser sends
// them without a reliable Origin, so the origin layer lets exactly these two
// through (mutation-request.ts, CSP_REPORT_ROUTES). The rate limit is pipeline
// step 4 (per address); on top of it at most CSP_REPORT_LOG_MAX_PER_MINUTE lines
// per process each minute, so a flood fills no disk. Every well-formed body is
// 204, logged or not.
import { CSP_REPORT_DIRECTIVES, ROUTES, type RouteContract } from "../contracts/index.ts";
import { logEvent, type LogEvent } from "../log/index.ts";

import { readBodyWithLimit } from "./mutation-request.ts";
import { sendProblem } from "./problem.ts";
import type { Route } from "./router.ts";
import { refuse } from "./security-headers.ts";

function contractOf(id: string): RouteContract {
  const found = ROUTES.find((route) => route.id === id);
  if (found === undefined) throw new Error(`no contract ${id}`);
  return found;
}

export const CSP_REPORT_TIMEOUT_MS = 5_000;
/** The most report lines this process writes in one minute; the rest are answered and dropped. */
export const CSP_REPORT_LOG_MAX_PER_MINUTE = 120;
/** The most reports read from one Reporting API body. */
const MAX_REPORTS_PER_BODY = 100;

type Underscored<S extends string> = S extends `${infer A}-${infer B}`
  ? `${A}_${Underscored<B>}`
  : S;
/** The log code of a directive: catalog codes take no hyphen, so script-src is script_src. */
export type CspDirective = Underscored<(typeof CSP_REPORT_DIRECTIVES)[number]> | "other";
export type CspDisposition = "enforce" | "report" | "other";
export type CspViolation = {
  readonly directive: CspDirective;
  readonly disposition: CspDisposition;
};

export function cspDirectiveCode(name: (typeof CSP_REPORT_DIRECTIVES)[number]): CspDirective {
  return name.replaceAll("-", "_") as CspDirective;
}

const DIRECTIVES: ReadonlySet<string> = new Set(CSP_REPORT_DIRECTIVES);

function directiveOf(value: unknown): CspDirective {
  if (typeof value !== "string") return "other";
  // violated-directive of older browsers carries the source list after a space.
  // Browsers send the names in lower case; any other spelling is "other".
  const name = value.trim().split(/\s/u)[0] ?? "";
  return DIRECTIVES.has(name)
    ? cspDirectiveCode(name as (typeof CSP_REPORT_DIRECTIVES)[number])
    : "other";
}

function dispositionOf(value: unknown): CspDisposition {
  return value === "enforce" || value === "report" ? value : "other";
}

const record = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

function parseJson(bytes: Uint8Array): { ok: true; value: unknown } | { ok: false } {
  try {
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false };
  }
}

/**
 * The violations of a Reporting API body: an array of reports, of which only
 * those of type csp-violation count. Anything else well formed is no violation.
 */
export function violationsOfReports(value: unknown): CspViolation[] {
  if (!Array.isArray(value)) return [];
  const found: CspViolation[] = [];
  for (const item of value.slice(0, MAX_REPORTS_PER_BODY)) {
    const report = record(item);
    if (report?.type !== "csp-violation") continue;
    const body = record(report.body);
    if (body === undefined) continue;
    found.push({
      directive: directiveOf(body.effectiveDirective),
      disposition: dispositionOf(body.disposition),
    });
  }
  return found;
}

/** The violation of a report-uri body, {"csp-report": {...}}, if it is one. */
export function violationsOfReportUri(value: unknown): CspViolation[] {
  const body = record(record(value)?.["csp-report"]);
  if (body === undefined) return [];
  return [
    {
      directive: directiveOf(body["effective-directive"] ?? body["violated-directive"]),
      disposition: dispositionOf(body.disposition),
    },
  ];
}

/** Content-Type exactly once, with this media type. */
function hasMediaType(values: readonly string[] | undefined, type: string): boolean {
  return values?.length === 1 && values[0]?.split(";")[0]?.trim().toLowerCase() === type;
}

export type CspReportOptions = {
  /** The process log; for tests. */
  readonly line?: LogEvent;
  /** The clock of the per-minute cap; for tests. */
  readonly now?: () => number;
  readonly timeoutMs?: number;
};

/** The two routes, sharing one per-minute cap. */
export function createCspReportRoutes(options: CspReportOptions = {}): Route[] {
  const line = options.line ?? logEvent;
  const now = options.now ?? Date.now;
  const timeoutMs = options.timeoutMs ?? CSP_REPORT_TIMEOUT_MS;
  let windowStart = -Infinity;
  let written = 0;
  const write = (violation: CspViolation) => {
    const at = now();
    if (at - windowStart >= 60_000) {
      windowStart = at;
      written = 0;
    }
    if (written >= CSP_REPORT_LOG_MAX_PER_MINUTE) return;
    written += 1;
    line("warn", "csp.violation_reported", { ...violation });
  };
  const route = (
    id: string,
    mediaType: string,
    violations: (value: unknown) => CspViolation[],
  ): Route => {
    const contract = contractOf(id);
    const maxBytes = contract.request.maxBodyBytes ?? 0;
    return {
      contract,
      async handle(request, response) {
        if (!hasMediaType(request.headersDistinct["content-type"], mediaType)) {
          return refuse(response, 415, "unsupported_media_type");
        }
        const body = await readBodyWithLimit(request, maxBytes, timeoutMs);
        if (!body.ok) return refuse(response, body.status, body.reason);
        const parsed = parseJson(body.bytes);
        if (!parsed.ok) return sendProblem(response, 400, "invalid_json");
        for (const violation of violations(parsed.value)) write(violation);
        response.writeHead(204, { "cache-control": "no-store" });
        response.end();
      },
    };
  };
  return [
    route("csp.reports.post", "application/reports+json", violationsOfReports),
    route("csp.report-uri.post", "application/csp-report", violationsOfReportUri),
  ];
}
