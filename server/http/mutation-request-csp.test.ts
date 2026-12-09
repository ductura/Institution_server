// SIG-OTPORNOST-SRV: the origin layer lets exactly the two CSP report routes
// through without Origin (the browser sends none it can be held to) and keeps
// checking everything else.
import type { IncomingMessage, ServerResponse } from "node:http";

import { describe, expect, it } from "vitest";

import { ROUTES } from "../contracts/index.ts";
import { cspReportRoutes } from "../contracts/routes/csp-reports.ts";

import { CSP_REPORT_ROUTES, originLayer, SAFE_METHODS } from "./mutation-request.ts";

const ORIGIN = "https://ductura.example.invalid";

async function withoutOrigin(method: string, url: string): Promise<"next" | number> {
  let status = 0;
  const set = new Map<string, string>();
  const response = {
    headersSent: false,
    hasHeader: (key: string) => set.has(key.toLowerCase()),
    setHeader: (key: string, value: string) => set.set(key.toLowerCase(), value),
    getHeaderNames: () => [...set.keys()],
    removeHeader: (key: string) => set.delete(key.toLowerCase()),
    addTrailers: () => undefined,
    writeHead(code: number) {
      status = code;
    },
    end: () => undefined,
  } as unknown as ServerResponse;
  const request = { method, url, headersDistinct: {} } as unknown as IncomingMessage;
  const outcome = await originLayer(ORIGIN)(request, response);
  return outcome === "next" ? "next" : status;
}

describe("origin layer and the CSP reports", () => {
  it("names exactly the report routes, which read no cookie", () => {
    const named = cspReportRoutes
      .filter((route) => route.access === "anyone" && !SAFE_METHODS.has(route.method))
      .map((route) => `${route.method} ${route.path}`);
    expect(new Set(named)).toEqual(CSP_REPORT_ROUTES);
    for (const entry of CSP_REPORT_ROUTES) {
      expect(entry).not.toMatch(/[{}]/u);
      expect(ROUTES.some((route) => `${route.method} ${route.path}` === entry)).toBe(true);
    }
    // Neither contract lists an Origin refusal: none can happen.
    for (const route of cspReportRoutes) {
      const codes = route.errors.map((spec) => spec.code);
      for (const code of ["origin_missing", "origin_mismatch", "cross_site"]) {
        expect(codes).not.toContain(code);
      }
    }
  });

  it("lets both report routes through without Origin", async () => {
    expect(await withoutOrigin("POST", "/api/v1/csp-reports")).toBe("next");
    expect(await withoutOrigin("POST", "/api/v1/csp-report-uri")).toBe("next");
  });

  it.each([
    ["PUT", "/api/v1/csp-reports"],
    ["DELETE", "/api/v1/csp-report-uri"],
    ["POST", "/api/v1/csp-reports/"],
    ["POST", "/api/v1/csp-reports/x"],
    ["POST", "/api/v1/CSP-reports"],
    ["POST", "/api/v1/client-error"],
  ])("refuses %s %s without Origin, as any other route", async (method, url) => {
    expect(await withoutOrigin(method, url)).toBe(403);
  });
});
