// PROC-DODATAK-SRV: the origin layer lets exactly the add-in's two routes through without
// Origin (the LibreOffice extension sends none) and keeps checking everything else,
// the student's own add-in routes included (they read the session cookie).
import type { IncomingMessage, ServerResponse } from "node:http";

import { describe, expect, it } from "vitest";

import { addinLinkRoutes, ROUTES } from "../../contracts/index.ts";
import { ADDIN_ROUTES, originLayer, SAFE_METHODS } from "../mutation-request.ts";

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

describe("origin layer and the add-in", () => {
  it("names exactly the add-in's state-changing routes that read no cookie", () => {
    const named = addinLinkRoutes
      .filter((route) => route.access === "anyone" && !SAFE_METHODS.has(route.method))
      .map((route) => `${route.method} ${route.path}`);
    expect(new Set(named)).toEqual(ADDIN_ROUTES);
    // Every entry is a mounted contract path, exact (no parameter).
    for (const entry of ADDIN_ROUTES) {
      expect(entry).not.toMatch(/[{}]/u);
      expect(ROUTES.some((route) => `${route.method} ${route.path}` === entry)).toBe(true);
    }
  });

  it("lets the pairing and the records through without Origin", async () => {
    expect(await withoutOrigin("POST", "/api/v1/addin/pair")).toBe("next");
    expect(await withoutOrigin("POST", "/api/v1/addin/records")).toBe("next");
  });

  it.each([
    ["POST", "/api/v1/student/assignments/6f1d2c3a-4b5e-4f60-8a7b-9c0d1e2f3a4b/addin-link"],
    ["DELETE", "/api/v1/student/assignments/6f1d2c3a-4b5e-4f60-8a7b-9c0d1e2f3a4b/addin-link"],
    ["PUT", "/api/v1/addin/records"],
    ["POST", "/api/v1/addin/records/"],
    ["POST", "/api/v1/addin/pair/x"],
    ["POST", "/api/v1/ADDIN/pair"],
  ])("refuses %s %s without Origin, as any other route", async (method, url) => {
    expect(await withoutOrigin(method, url)).toBe(403);
  });
});
